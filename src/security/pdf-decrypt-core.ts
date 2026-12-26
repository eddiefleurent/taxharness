import type * as PdfLib from "pdf-lib";
import {
  applyLegacyDecryption,
  authenticateLegacyPassword,
  type CapturedObjStm,
  decryptStringsInObjectWithPdfLib,
  inspectLegacyEncryption,
  type LegacyEncryptionParams,
  type PasswordAuth,
  type PdfContextLike,
  type PdfLibModule,
  toBufferSource,
} from "./pdf-decrypt-legacy.js";
import {
  assertBoundedRawStreamInflation,
  INGEST_MAX_PDF_INFLATED_BYTES,
  INGEST_MAX_PDF_PAGE_TREE_DEPTH,
  INGEST_MAX_PDF_PAGE_TREE_NODES,
} from "./pdf-preflight.js";
import { validatePdfContextContentBudget } from "./pdf-preflight-content-budget.js";

const PERMISSION_MODIFY_BIT = 1 << 3;
const PERMISSION_COPY_BIT = 1 << 4;

interface PdfPermissions {
  copy: boolean;
  modify: boolean;
}

interface Aes256EncryptionParams {
  kind: "aes256";
  revision: 5 | 6;
  uBytes: Uint8Array;
  ueBytes: Uint8Array;
  oBytes?: Uint8Array;
  oeBytes?: Uint8Array;
  skipMetadataStreams: boolean;
  decryptStrings: boolean;
  decryptStreams: boolean;
}

interface ParsedEncryptedPdf {
  kind: "encrypted";
  context: PdfContextLike;
  encryptRef: unknown;
  capturedObjStms: CapturedObjStm[];
  origForStream: typeof PdfLib.PDFObjectStreamParser.forStream;
  remainingInflationBytes: number;
  permissions: PdfPermissions;
  params: LegacyEncryptionParams | Aes256EncryptionParams;
}

type ParseEncryptedPdfResult = { kind: "plain" } | { kind: "unsupported" } | ParsedEncryptedPdf;

let parseLock: Promise<void> = Promise.resolve();

async function shaDigest(alg: "SHA-256" | "SHA-384" | "SHA-512", data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(alg, toBufferSource(data)));
}

async function aes128CbcEncryptNoPad(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey("raw", toBufferSource(key), { name: "AES-CBC" }, false, ["encrypt"]);
  const out = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv: toBufferSource(iv) }, cryptoKey, toBufferSource(data)));
  return out.subarray(0, data.length);
}

async function aes256CbcDecryptNoPad(key: Uint8Array, iv: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const encKey = await crypto.subtle.importKey("raw", toBufferSource(key), { name: "AES-CBC" }, false, ["encrypt"]);
  const lastBlock = data.subarray(data.length - 16);
  const padBlock = new Uint8Array(16).fill(16);
  const encPad = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-CBC", iv: toBufferSource(lastBlock) }, encKey, toBufferSource(padBlock)),
  ).subarray(0, 16);
  const padded = new Uint8Array(data.length + 16);
  padded.set(data, 0);
  padded.set(encPad, data.length);
  const decKey = await crypto.subtle.importKey("raw", toBufferSource(key), { name: "AES-CBC" }, false, ["decrypt"]);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: toBufferSource(iv) }, decKey, toBufferSource(padded)));
}

export async function aes256CbcDecrypt(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  if (data.length < 32 || data.length % 16 !== 0) return data;
  const iv = data.subarray(0, 16);
  const ciphertext = data.subarray(16);
  const decKey = await crypto.subtle.importKey("raw", toBufferSource(key), { name: "AES-CBC" }, false, ["decrypt"]);
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: toBufferSource(iv) }, decKey, toBufferSource(ciphertext)));
}

async function computeR6Hash(password: Uint8Array, salt: Uint8Array, uKey: Uint8Array): Promise<Uint8Array> {
  const initial = new Uint8Array(password.length + salt.length + uKey.length);
  initial.set(password, 0);
  initial.set(salt, password.length);
  initial.set(uKey, password.length + salt.length);
  let k = await shaDigest("SHA-256", initial);
  for (let round = 0; ; round++) {
    const blockLen = password.length + k.length + uKey.length;
    const k1 = new Uint8Array(blockLen * 64);
    for (let i = 0; i < 64; i++) {
      let offset = i * blockLen;
      k1.set(password, offset);
      offset += password.length;
      k1.set(k, offset);
      offset += k.length;
      k1.set(uKey, offset);
    }
    const encrypted = await aes128CbcEncryptNoPad(k.subarray(0, 16), k.subarray(16, 32), k1);
    let mod3 = 0;
    for (const byte of encrypted.subarray(0, 16)) {
      mod3 = (mod3 * 256 + byte) % 3;
    }
    const alg = mod3 === 0 ? "SHA-256" : mod3 === 1 ? "SHA-384" : "SHA-512";
    k = await shaDigest(alg, encrypted);
    const lastByte = encrypted.at(-1);
    if (round >= 63 && lastByte !== undefined && lastByte <= round - 31) break;
  }
  return k.subarray(0, 32);
}

function resolveAes256FilterEnabled(
  pdfLib: PdfLibModule,
  context: PdfContextLike,
  encryptDict: PdfLib.PDFDict,
  keyName: string,
): boolean | null {
  const { PDFDict, PDFName } = pdfLib;
  const rawName = encryptDict.lookup(PDFName.of(keyName));
  if (rawName === undefined) return false;
  const filterName = rawName.toString().replace(/^\//, "");
  if (filterName === "Identity" || filterName === "") return false;
  const cf = context.lookup(encryptDict.get(PDFName.of("CF")));
  if (!(cf instanceof PDFDict)) return null;
  const entry = context.lookup(cf.get(PDFName.of(filterName)));
  if (!(entry instanceof PDFDict)) return null;
  const cfm = context.lookup(entry.get(PDFName.of("CFM")))?.toString() ?? "";
  if (cfm === "/Identity" || cfm === "/None" || cfm === "") return false;
  if (cfm === "/AESV3") return true;
  return null;
}

function inspectAes256Encryption(
  pdfLib: PdfLibModule,
  context: PdfContextLike,
  encryptDict: PdfLib.PDFDict,
  revision: 5 | 6,
): Aes256EncryptionParams | null {
  const { PDFBool, PDFHexString, PDFName, PDFString } = pdfLib;
  const readBytes = (key: string): Uint8Array | undefined => {
    const obj = encryptDict.lookup(PDFName.of(key));
    return obj instanceof PDFString || obj instanceof PDFHexString ? obj.asBytes() : undefined;
  };
  const uBytes = readBytes("U");
  const ueBytes = readBytes("UE");
  if (!uBytes || !ueBytes || uBytes.length < 48 || ueBytes.length < 16 || ueBytes.length % 16 !== 0) return null;
  const rawO = readBytes("O");
  const rawOe = readBytes("OE");
  const oBytes = rawO && rawO.length >= 48 ? rawO : undefined;
  const oeBytes = rawOe && rawOe.length >= 16 && rawOe.length % 16 === 0 ? rawOe : undefined;
  const decryptStrings = resolveAes256FilterEnabled(pdfLib, context, encryptDict, "StrF");
  const decryptStreams = resolveAes256FilterEnabled(pdfLib, context, encryptDict, "StmF");
  if (decryptStrings === null || decryptStreams === null) return null;
  const encryptMetadata = encryptDict.lookup(PDFName.of("EncryptMetadata"));
  const skipMetadataStreams = encryptMetadata instanceof PDFBool && !encryptMetadata.asBoolean();
  return { kind: "aes256", revision, uBytes, ueBytes, oBytes, oeBytes, skipMetadataStreams, decryptStrings, decryptStreams };
}

function parsePermissionsRaw(permissionsRaw: number): PdfPermissions {
  return { copy: (permissionsRaw & PERMISSION_COPY_BIT) !== 0, modify: (permissionsRaw & PERMISSION_MODIFY_BIT) !== 0 };
}

export async function parseEncryptedPdfOnce(pdfLib: PdfLibModule, bytes: Uint8Array): Promise<ParseEncryptedPdfResult> {
  const { PDFDict, PDFName, PDFNumber, PDFObjectStreamParser, PDFParser, PDFRef, PDFXRefStreamParser } = pdfLib;
  const capturedObjStms: CapturedObjStm[] = [];
  const capturedXRefStms: PdfLib.PDFRawStream[] = [];
  const origForStream = PDFObjectStreamParser.forStream;
  const origXRefForStream = PDFXRefStreamParser.forStream;
  let context: PdfContextLike;
  const previous = parseLock;
  let release: () => void = () => undefined;
  parseLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  await previous;
  try {
    const parser = PDFParser.forBytesWithOptions(bytes, 100, false, true);
    const decryptContext: unknown = Reflect.get(parser, "context");
    const origParseHeader: unknown = Reflect.get(PDFParser.prototype, "parseIndirectObjectHeader");
    if (typeof origParseHeader !== "function") throw new Error("Missing PDFParser.parseIndirectObjectHeader");
    let currentRef: PdfLib.PDFRef | undefined;
    Reflect.set(PDFParser.prototype, "parseIndirectObjectHeader", function (this: unknown) {
      const ref: unknown = Reflect.apply(origParseHeader, this, []);
      if (this === parser && ref instanceof PDFRef) currentRef = ref;
      return ref;
    });
    Reflect.set(PDFObjectStreamParser, "forStream", (stm: PdfLib.PDFRawStream, shouldWaitForTick?: () => boolean) => {
      if (stm.dict.context !== decryptContext) return origForStream.call(PDFObjectStreamParser, stm, shouldWaitForTick);
      capturedObjStms.push({ stm, ref: currentRef });
      return { parseIntoContext: () => undefined };
    });
    Reflect.set(PDFXRefStreamParser, "forStream", (stm: PdfLib.PDFRawStream) => {
      if (stm.dict.context !== decryptContext) return origXRefForStream.call(PDFXRefStreamParser, stm);
      capturedXRefStms.push(stm);
      return { parseIntoContext: () => [] };
    });
    try {
      context = await parser.parseDocument();
    } finally {
      Reflect.set(PDFXRefStreamParser, "forStream", origXRefForStream);
      Reflect.set(PDFObjectStreamParser, "forStream", origForStream);
      Reflect.set(PDFParser.prototype, "parseIndirectObjectHeader", origParseHeader);
    }
  } finally {
    release();
  }
  let remainingInflationBytes = INGEST_MAX_PDF_INFLATED_BYTES;
  const existingTrailer = { ...context.trailerInfo };
  for (const xrefStm of capturedXRefStms) {
    remainingInflationBytes -= await assertBoundedRawStreamInflation(pdfLib, xrefStm, remainingInflationBytes);
    origXRefForStream.call(PDFXRefStreamParser, xrefStm).parseIntoContext();
  }
  if (capturedXRefStms.length > 0) {
    context.trailerInfo = {
      Root: context.trailerInfo.Root ?? existingTrailer.Root,
      Encrypt: context.trailerInfo.Encrypt ?? existingTrailer.Encrypt,
      Info: context.trailerInfo.Info ?? existingTrailer.Info,
      ID: context.trailerInfo.ID ?? existingTrailer.ID,
    };
  }
  const encryptRef = context.trailerInfo.Encrypt;
  if (!encryptRef) return { kind: "plain" };
  const encryptDict = context.lookup(encryptRef);
  if (!(encryptDict instanceof PDFDict)) return { kind: "unsupported" };
  const filter = encryptDict.lookup(PDFName.of("Filter"));
  if (filter !== undefined && filter.toString() !== "/Standard") return { kind: "unsupported" };
  const permissionsObj = encryptDict.lookup(PDFName.of("P"));
  const permissions = permissionsObj instanceof PDFNumber ? parsePermissionsRaw(permissionsObj.asNumber()) : { copy: false, modify: false };
  const version = encryptDict.lookup(PDFName.of("V"));
  const revision = encryptDict.lookup(PDFName.of("R"));
  const ver = version instanceof PDFNumber ? version.asNumber() : -1;
  const rev = revision instanceof PDFNumber ? revision.asNumber() : -1;
  const params =
    ver === 5 && (rev === 5 || rev === 6)
      ? inspectAes256Encryption(pdfLib, context, encryptDict, rev)
      : inspectLegacyEncryption(pdfLib, context, encryptDict, ver, rev);
  if (!params) return { kind: "unsupported" };
  return { kind: "encrypted", context, encryptRef, capturedObjStms, origForStream, remainingInflationBytes, permissions, params };
}

async function computeAes256Hash(revision: 5 | 6, pwBytes: Uint8Array, salt: Uint8Array, uKey: Uint8Array): Promise<Uint8Array> {
  if (revision === 6) return computeR6Hash(pwBytes, salt, uKey);
  const input = new Uint8Array(pwBytes.length + salt.length + uKey.length);
  input.set(pwBytes, 0);
  input.set(salt, pwBytes.length);
  input.set(uKey, pwBytes.length + salt.length);
  return shaDigest("SHA-256", input);
}

export async function verifyPassword(parsed: ParsedEncryptedPdf, password: string): Promise<PasswordAuth | null> {
  if (parsed.params.kind === "legacy") {
    return authenticateLegacyPassword(parsed.params, password);
  }
  const { revision, uBytes, ueBytes, oBytes, oeBytes } = parsed.params;
  const pwBytes = new TextEncoder().encode(password).subarray(0, 127);
  const empty = new Uint8Array(0);
  const uValHash = await computeAes256Hash(revision, pwBytes, uBytes.subarray(32, 40), empty);
  if (uValHash.every((byte, idx) => byte === uBytes[idx])) {
    const keyHash = await computeAes256Hash(revision, pwBytes, uBytes.subarray(40, 48), empty);
    return { fileKey: await aes256CbcDecryptNoPad(keyHash, new Uint8Array(16), ueBytes), isOwner: false };
  }
  if (oBytes && oeBytes) {
    const uKey = uBytes.subarray(0, 48);
    const oValHash = await computeAes256Hash(revision, pwBytes, oBytes.subarray(32, 40), uKey);
    if (oValHash.every((byte, idx) => byte === oBytes[idx])) {
      const keyHash = await computeAes256Hash(revision, pwBytes, oBytes.subarray(40, 48), uKey);
      return { fileKey: await aes256CbcDecryptNoPad(keyHash, new Uint8Array(16), oeBytes), isOwner: true };
    }
  }
  return null;
}

function countContextPagesBounded(pdfLib: PdfLibModule, context: PdfContextLike, maxPages: number): number | null {
  const { PDFArray, PDFDict, PDFName } = pdfLib;
  const catalog = context.lookup(context.trailerInfo.Root);
  if (!(catalog instanceof PDFDict)) return null;
  const root = catalog.lookup(PDFName.of("Pages"));
  const parentKey = PDFName.of("Parent");
  const typeKey = PDFName.of("Type");
  const pageName = PDFName.of("Page");
  const pagesName = PDFName.of("Pages");
  const kidsKey = PDFName.of("Kids");
  const stack: Array<{ node: unknown; parent: PdfLib.PDFDict | undefined; depth: number }> = [{ node: root, parent: undefined, depth: 1 }];
  const seen = new WeakSet<object>();
  let nodes = 0;
  let pages = 0;
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry) continue;
    const { node, parent, depth } = entry;
    if (depth > INGEST_MAX_PDF_PAGE_TREE_DEPTH) return null;
    if (!(node instanceof PDFDict)) return null;
    if (seen.has(node)) return null;
    seen.add(node);
    const resolvedParent = node.lookup(parentKey);
    if (parent === undefined ? node.has(parentKey) : resolvedParent !== undefined && resolvedParent !== parent) return null;
    nodes += 1;
    if (nodes > INGEST_MAX_PDF_PAGE_TREE_NODES) return null;
    const type = node.lookup(typeKey);
    if (type === pageName) {
      pages += 1;
      if (pages > maxPages) return null;
    } else if (type === pagesName) {
      const kids = node.lookup(kidsKey);
      if (!(kids instanceof PDFArray)) return null;
      if (kids.size() > INGEST_MAX_PDF_PAGE_TREE_NODES - nodes) return null;
      for (let i = 0; i < kids.size(); i++) {
        stack.push({ node: context.lookup(kids.get(i)), parent: node, depth: depth + 1 });
      }
    } else {
      return null;
    }
  }
  return pages > 0 ? pages : null;
}

async function applyAes256Decryption(
  pdfLib: PdfLibModule,
  parsed: ParsedEncryptedPdf,
  params: Aes256EncryptionParams,
  fek: Uint8Array,
): Promise<void> {
  const { PDFName, PDFNumber, PDFObjectStreamParser, PDFRawStream, PDFRef } = pdfLib;
  const { context, encryptRef, capturedObjStms, origForStream } = parsed;
  const isEncryptRef = (ref: PdfLib.PDFRef): boolean =>
    encryptRef instanceof PDFRef && ref.objectNumber === encryptRef.objectNumber && ref.generationNumber === encryptRef.generationNumber;
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (isEncryptRef(ref)) continue;
    if (obj instanceof PDFRawStream) {
      if (obj.dict.lookup(PDFName.of("Type")) === PDFName.of("XRef")) continue;
      if (params.skipMetadataStreams && obj.dict.lookup(PDFName.of("Type")) === PDFName.of("Metadata")) continue;
      const plain = params.decryptStreams ? await aes256CbcDecrypt(fek, obj.contents) : obj.contents;
      if (params.decryptStreams) obj.dict.set(PDFName.of("Length"), PDFNumber.of(plain.length));
      if (params.decryptStrings) await decryptStringsInObjectWithPdfLib(pdfLib, obj.dict, (data) => aes256CbcDecrypt(fek, data));
      context.assign(ref, PDFRawStream.of(obj.dict, plain));
    } else if (params.decryptStrings) {
      await decryptStringsInObjectWithPdfLib(pdfLib, obj, (data) => aes256CbcDecrypt(fek, data));
    }
  }
  let remaining = parsed.remainingInflationBytes;
  for (const { stm } of capturedObjStms) {
    let decoded = stm;
    if (params.decryptStreams) {
      const plain = await aes256CbcDecrypt(fek, stm.contents);
      stm.dict.set(PDFName.of("Length"), PDFNumber.of(plain.length));
      decoded = PDFRawStream.of(stm.dict, plain);
    }
    remaining -= await assertBoundedRawStreamInflation(pdfLib, decoded, remaining);
    await origForStream.call(PDFObjectStreamParser, decoded).parseIntoContext();
  }
  parsed.remainingInflationBytes = remaining;
}

export async function decryptAndSerialize(
  pdfLib: PdfLibModule,
  parsed: ParsedEncryptedPdf,
  fileKey: Uint8Array,
  maxPages?: number,
): Promise<{ bytes: Uint8Array; pages: number } | null> {
  const { PDFRef, PDFWriter } = pdfLib;
  if (parsed.params.kind === "legacy") {
    await applyLegacyDecryption(
      pdfLib,
      parsed.context,
      parsed.encryptRef,
      parsed.capturedObjStms,
      parsed.origForStream,
      parsed.params,
      fileKey,
      parsed.remainingInflationBytes,
    );
  } else {
    await applyAes256Decryption(pdfLib, parsed, parsed.params, fileKey);
  }
  if (parsed.encryptRef instanceof PDFRef) {
    parsed.context.delete(parsed.encryptRef);
  }
  delete parsed.context.trailerInfo.Encrypt;
  let pages = 0;
  if (maxPages !== undefined) {
    const counted = countContextPagesBounded(pdfLib, parsed.context, maxPages);
    if (counted === null || !Number.isSafeInteger(counted) || counted < 1 || counted > maxPages) return null;
    pages = counted;
  }
  await validatePdfContextContentBudget(pdfLib, parsed.context, (reason) => {
    throw new Error(reason);
  });
  const bytes = await PDFWriter.forContext(parsed.context, Number.POSITIVE_INFINITY).serializeToBuffer();
  return { bytes, pages };
}
