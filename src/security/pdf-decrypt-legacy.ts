import type * as PdfLib from "pdf-lib";
import { assertBoundedRawStreamInflation, INGEST_MAX_PDF_INFLATED_BYTES } from "./pdf-preflight.js";

export type PdfLibModule = typeof PdfLib;
export type PdfContextLike = Awaited<ReturnType<PdfLib.PDFParser["parseDocument"]>>;
type BytesTransform = (bytes: Uint8Array) => Promise<Uint8Array>;

export type CapturedObjStm = { stm: PdfLib.PDFRawStream; ref?: PdfLib.PDFRef };
type ResolvedCryptFilter = { method: string; keyLen: number };
export type ResolvedCryptFilters = { str: ResolvedCryptFilter; stm: ResolvedCryptFilter };
export type PasswordAuth = { fileKey: Uint8Array; isOwner: boolean };

export interface LegacyEncryptionParams {
  kind: "legacy";
  revision: 2 | 3 | 4;
  ownerBytes: Uint8Array;
  userBytes: Uint8Array;
  permissionsRaw: number;
  fileId: Uint8Array;
  fileKeyLen: number;
  metadataEncrypted: boolean;
  resolved: ResolvedCryptFilters;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function at<T>(items: ArrayLike<T>, index: number): T {
  const value = items[index];
  if (value === undefined) throw new RangeError(`Index ${index} out of range`);
  return value;
}

export function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

const STANDARD_PASSWORD_PADDING = new Uint8Array([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e,
  0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function encodeLegacyPassword(password: string): Uint8Array {
  const padded = new Uint8Array(32);
  const len = Math.min(password.length, 32);
  for (let i = 0; i < len; i++) padded[i] = password.charCodeAt(i) & 0xff;
  if (len < 32) padded.set(STANDARD_PASSWORD_PADDING.subarray(0, 32 - len), len);
  return padded;
}

function rc4Crypt(key: Uint8Array, data: Uint8Array): Uint8Array {
  const state = Uint8Array.from({ length: 256 }, (_v, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + at(state, i) + at(key, i % key.length)) % 256;
    const si = at(state, i);
    state[i] = at(state, j);
    state[j] = si;
  }
  const out = new Uint8Array(data.length);
  let a = 0;
  let b = 0;
  for (let n = 0; n < data.length; n++) {
    a = (a + 1) % 256;
    b = (b + at(state, a)) % 256;
    const sa = at(state, a);
    state[a] = at(state, b);
    state[b] = sa;
    out[n] = at(data, n) ^ at(state, (at(state, a) + at(state, b)) % 256);
  }
  return out;
}

function md5Digest(data: Uint8Array): Uint8Array {
  const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21].flatMap((_, i, arr) =>
    i % 4 === 0
      ? Array(4)
          .fill(arr.slice(i, i + 4))
          .flat()
      : [],
  );
  const bitLen = data.length * 8;
  const paddedLen = (((data.length + 8) >> 6) + 1) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data, 0);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 4294967296), true);
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  const words = new Uint32Array(16);
  for (let block = 0; block < paddedLen; block += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(block + i * 4, true);
    let [a, b, c, d] = [at(state, 0), at(state, 1), at(state, 2), at(state, 3)];
    for (let i = 0; i < 64; i++) {
      const f = i < 16 ? (b & c) | (~b & d) : i < 32 ? (d & b) | (~d & c) : i < 48 ? b ^ c ^ d : c ^ (b | ~d);
      const g = i < 16 ? i : i < 32 ? (5 * i + 1) % 16 : i < 48 ? (3 * i + 5) % 16 : (7 * i) % 16;
      const k = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
      const sum = (a + f + k + at(words, g)) >>> 0;
      const shift = at(shifts, i);
      const rotated = ((sum << shift) | (sum >>> (32 - shift))) >>> 0;
      [a, d, c, b] = [d, c, b, (b + rotated) >>> 0];
    }
    for (let i = 0; i < 4; i++) state[i] = (at(state, i) + at([a, b, c, d], i)) >>> 0;
  }
  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  for (const [idx, value] of state.entries()) outView.setUint32(idx * 4, value, true);
  return out;
}

function concatArrays(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) total += part.length;
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

function standardFileKeyLegacy(
  paddedPassword: Uint8Array,
  ownerBytes: Uint8Array,
  permissions: number,
  fileId: Uint8Array,
  keyLen: number,
  revision: 2 | 3 | 4,
  encryptMetadata: boolean,
): Uint8Array {
  const permBytes = new Uint8Array([0, 1, 2, 3].map((shift) => (permissions >>> (shift * 8)) & 0xff));
  const parts: Uint8Array[] = [paddedPassword, ownerBytes, permBytes, fileId];
  if (revision >= 4 && !encryptMetadata) parts.push(new Uint8Array([0xff, 0xff, 0xff, 0xff]));
  let digest = md5Digest(concatArrays(parts));
  if (revision >= 3) {
    for (let round = 0; round < 50; round++) digest = md5Digest(digest.subarray(0, keyLen));
  }
  return digest.subarray(0, keyLen);
}

function validateUserPasswordLegacy(fileKey: Uint8Array, userBytes: Uint8Array, fileId: Uint8Array, revision: 2 | 3 | 4): boolean {
  if (revision === 2) {
    if (userBytes.length < 32) return false;
    const expected = rc4Crypt(fileKey, STANDARD_PASSWORD_PADDING);
    return expected.every((byte, idx) => byte === userBytes[idx]);
  }
  if (userBytes.length < 16) return false;
  let value = rc4Crypt(fileKey, md5Digest(concatArrays([STANDARD_PASSWORD_PADDING, fileId])));
  for (let round = 1; round <= 19; round++) value = rc4Crypt(new Uint8Array(fileKey.map((byte) => byte ^ round)), value);
  return value.every((byte, idx) => byte === userBytes[idx]);
}

function objectKeyLegacy(fileKey: Uint8Array, ref: PdfLib.PDFRef, aes: boolean): Uint8Array {
  const suffix: number[] = [];
  for (const [value, byteCount] of [
    [ref.objectNumber, 3],
    [ref.generationNumber, 2],
  ] as const)
    for (let shift = 0; shift < byteCount * 8; shift += 8) suffix.push((value >>> shift) & 0xff);
  if (aes) suffix.push(0x73, 0x41, 0x6c, 0x54);
  const material = new Uint8Array(fileKey.length + suffix.length);
  material.set(fileKey, 0);
  material.set(suffix, fileKey.length);
  return md5Digest(material).subarray(0, Math.min(fileKey.length + 5, 16));
}

export async function decryptBytesR4(key: Uint8Array, data: Uint8Array, aes: boolean): Promise<Uint8Array> {
  if (!aes) return rc4Crypt(key, data);
  if (data.length === 0) return data;
  if (data.length < 32 || data.length % 16 !== 0) throw new Error("AESV2 decrypt failed: invalid ciphertext length");
  try {
    const encKey = await crypto.subtle.importKey("raw", toBufferSource(key), { name: "AES-CBC" }, false, ["decrypt"]);
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-CBC", iv: toBufferSource(data.subarray(0, 16)) }, encKey, toBufferSource(data.subarray(16))),
    );
  } catch {
    throw new Error("AESV2 decrypt failed: corrupted ciphertext or padding");
  }
}

const MAX_OBJECT_NESTING_DEPTH = 64;

export async function decryptStringsInObjectWithPdfLib(
  pdfLib: PdfLibModule,
  obj: unknown,
  transform: BytesTransform,
  inPerms = false,
  depth = 0,
  seen = new WeakSet<object>(),
): Promise<void> {
  if (depth > MAX_OBJECT_NESTING_DEPTH) throw new Error("PDF object nesting exceeds safe limit");
  if (obj !== null && typeof obj === "object") {
    if (seen.has(obj)) return;
    seen.add(obj);
  }
  const { PDFArray, PDFDict, PDFHexString, PDFName, PDFString } = pdfLib;
  const isSigLike =
    inPerms ||
    (obj instanceof PDFDict &&
      (obj.lookup(PDFName.of("Type"))?.toString() === "/Sig" ||
        obj.lookup(PDFName.of("Type"))?.toString() === "/Perms" ||
        obj.has(PDFName.of("ByteRange")) ||
        obj.has(PDFName.of("UR3")) ||
        obj.has(PDFName.of("DocMDP"))));
  const slots: Array<readonly [unknown, (value: PdfLib.PDFString | PdfLib.PDFHexString) => void, boolean]> =
    obj instanceof PDFDict
      ? [...obj.entries()]
          .filter(([key]) => !(isSigLike && key.toString() === "/Contents"))
          .map(
            ([key, value]) =>
              [
                value,
                (next: PdfLib.PDFString | PdfLib.PDFHexString) => obj.set(key, next),
                inPerms || key.toString() === "/Perms",
              ] as const,
          )
      : obj instanceof PDFArray
        ? Array.from(
            { length: obj.size() },
            (_v, i) => [obj.get(i), (next: PdfLib.PDFString | PdfLib.PDFHexString) => obj.set(i, next), inPerms] as const,
          )
        : [];
  for (const [value, set, nextInPerms] of slots) {
    if (value instanceof PDFString || value instanceof PDFHexString) set(PDFHexString.of(bytesToHex(await transform(value.asBytes()))));
    else await decryptStringsInObjectWithPdfLib(pdfLib, value, transform, nextInPerms, depth + 1, seen);
  }
}

function clampKeyLenBytes(bytes: number): number {
  return Math.min(16, Math.max(5, Math.floor(bytes)));
}

export function resolveCryptFiltersWithPdfLib(
  pdfLib: PdfLibModule,
  context: PdfContextLike,
  encryptDict: PdfLib.PDFDict,
): ResolvedCryptFilters {
  const { PDFDict, PDFName, PDFNumber } = pdfLib;
  const encryptLength = encryptDict.lookup(PDFName.of("Length"));
  const fallbackKeyLen = encryptLength instanceof PDFNumber ? clampKeyLenBytes(encryptLength.asNumber() / 8) : 16;
  const resolveOne = (keyName: string): ResolvedCryptFilter => {
    const rawName = encryptDict.lookup(PDFName.of(keyName));
    if (rawName === undefined) return { method: "/None", keyLen: fallbackKeyLen };
    const filterName = rawName.toString().replace(/^\//, "");
    if (filterName === "Identity" || filterName === "") return { method: "/None", keyLen: fallbackKeyLen };
    const cf = context.lookup(encryptDict.get(PDFName.of("CF")));
    if (!(cf instanceof PDFDict)) throw new Error(`Unsupported crypt filter: missing /CF for ${filterName}`);
    const entry = context.lookup(cf.get(PDFName.of(filterName)));
    if (!(entry instanceof PDFDict)) throw new Error(`Unsupported crypt filter: ${filterName}`);
    const cfm = context.lookup(entry.get(PDFName.of("CFM")))?.toString() ?? "";
    if (cfm !== "/V2" && cfm !== "/AESV2" && cfm !== "/Identity" && cfm !== "/None") {
      throw new Error(`Unsupported crypt filter method: ${cfm || filterName}`);
    }
    const lenObj = context.lookup(entry.get(PDFName.of("Length")));
    const keyLen = lenObj instanceof PDFNumber ? clampKeyLenBytes(lenObj.asNumber()) : fallbackKeyLen;
    return { method: cfm, keyLen };
  };
  return { str: resolveOne("StrF"), stm: resolveOne("StmF") };
}

export function inspectLegacyEncryption(
  pdfLib: PdfLibModule,
  context: PdfContextLike,
  encryptDict: PdfLib.PDFDict,
  version: number,
  revision: number,
): LegacyEncryptionParams | null {
  const { PDFArray, PDFBool, PDFHexString, PDFName, PDFNumber, PDFString } = pdfLib;
  let rev: 2 | 3 | 4;
  if ((version === 1 || version === 2) && revision === 2) rev = 2;
  else if (version === 2 && revision === 3) rev = 3;
  else if (version === 4 && revision === 4) rev = 4;
  else return null;
  const stringBytes = (name: string): Uint8Array | undefined => {
    const value = encryptDict.lookup(PDFName.of(name));
    return value instanceof PDFString || value instanceof PDFHexString ? value.asBytes() : undefined;
  };
  const ownerBytes = stringBytes("O");
  const userBytes = stringBytes("U");
  if (!ownerBytes || !userBytes || ownerBytes.length < 32 || userBytes.length < (rev === 2 ? 32 : 16)) return null;
  const permissions = encryptDict.lookup(PDFName.of("P"));
  if (!(permissions instanceof PDFNumber)) return null;
  const trailerInfo: unknown = Reflect.get(context, "trailerInfo");
  const trailerId: unknown = trailerInfo !== null && typeof trailerInfo === "object" ? Reflect.get(trailerInfo, "ID") : undefined;
  const idFirst = trailerId instanceof PDFArray ? trailerId.get(0) : undefined;
  const fileId = idFirst instanceof PDFString || idFirst instanceof PDFHexString ? idFirst.asBytes() : rev === 4 ? null : new Uint8Array(0);
  if (!fileId) return null;
  const encryptMetadata = encryptDict.lookup(PDFName.of("EncryptMetadata"));
  const metadataEncrypted = rev < 4 || !(encryptMetadata instanceof PDFBool && !encryptMetadata.asBoolean());
  let resolved: ResolvedCryptFilters;
  let fileKeyLen: number;
  if (rev === 4) {
    resolved = resolveCryptFiltersWithPdfLib(pdfLib, context, encryptDict);
    fileKeyLen = Math.min(resolved.str.keyLen, resolved.stm.keyLen);
  } else {
    const encryptLength = encryptDict.lookup(PDFName.of("Length"));
    fileKeyLen = rev === 2 ? 5 : encryptLength instanceof PDFNumber ? clampKeyLenBytes(encryptLength.asNumber() / 8) : 5;
    resolved = { str: { method: "/V2", keyLen: fileKeyLen }, stm: { method: "/V2", keyLen: fileKeyLen } };
  }
  return {
    kind: "legacy",
    revision: rev,
    ownerBytes,
    userBytes,
    permissionsRaw: permissions.asNumber(),
    fileId,
    fileKeyLen,
    metadataEncrypted,
    resolved,
  };
}

export function authenticateLegacyPassword(params: LegacyEncryptionParams, password: string): PasswordAuth | null {
  const { ownerBytes, userBytes, permissionsRaw, fileId, fileKeyLen, revision, metadataEncrypted } = params;
  const padded = encodeLegacyPassword(password);
  const userKey = standardFileKeyLegacy(padded, ownerBytes, permissionsRaw, fileId, fileKeyLen, revision, metadataEncrypted);
  if (validateUserPasswordLegacy(userKey, userBytes, fileId, revision)) return { fileKey: userKey, isOwner: false };
  let ownerDigest = md5Digest(padded);
  if (revision >= 3) {
    for (let round = 0; round < 50; round++) ownerDigest = md5Digest(ownerDigest);
  }
  const ownerKey = ownerDigest.subarray(0, revision === 2 ? 5 : fileKeyLen);
  let recovered = ownerBytes.subarray(0, 32);
  if (revision === 2) recovered = rc4Crypt(ownerKey, recovered);
  else {
    for (let round = 19; round >= 0; round--) recovered = rc4Crypt(new Uint8Array(ownerKey.map((b) => b ^ round)), recovered);
  }
  const ownerFileKey = standardFileKeyLegacy(recovered, ownerBytes, permissionsRaw, fileId, fileKeyLen, revision, metadataEncrypted);
  return validateUserPasswordLegacy(ownerFileKey, userBytes, fileId, revision) ? { fileKey: ownerFileKey, isOwner: true } : null;
}

export async function applyLegacyDecryption(
  pdfLib: PdfLibModule,
  context: PdfContextLike,
  encryptRef: unknown,
  capturedObjStms: readonly CapturedObjStm[],
  origForStream: typeof PdfLib.PDFObjectStreamParser.forStream,
  params: LegacyEncryptionParams,
  fileKey: Uint8Array,
  remainingInflationBytes: number = INGEST_MAX_PDF_INFLATED_BYTES,
): Promise<void> {
  const { PDFDict, PDFName, PDFNumber, PDFObjectStreamParser, PDFRawStream, PDFRef } = pdfLib;
  const { str, stm } = params.resolved;
  const noCrypt = (method: string): boolean => method === "/None" || method === "/Identity";
  const decryptFor = async (ref: PdfLib.PDFRef, data: Uint8Array, aes: boolean, filterKeyLen: number): Promise<Uint8Array> =>
    decryptBytesR4(objectKeyLegacy(fileKey.subarray(0, Math.min(fileKey.length, filterKeyLen)), ref, aes), data, aes);
  const isEncryptRef = (ref: PdfLib.PDFRef): boolean =>
    encryptRef instanceof PDFRef && ref.objectNumber === encryptRef.objectNumber && ref.generationNumber === encryptRef.generationNumber;
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (isEncryptRef(ref)) continue;
    if (
      obj instanceof PDFDict &&
      obj.lookup(PDFName.of("Filter"))?.toString() === "/Standard" &&
      obj.has(PDFName.of("O")) &&
      obj.has(PDFName.of("U"))
    )
      continue;
    const strAes = str.method === "/AESV2";
    const decryptStrings = async (target: unknown): Promise<void> => {
      if (!noCrypt(str.method)) await decryptStringsInObjectWithPdfLib(pdfLib, target, (data) => decryptFor(ref, data, strAes, str.keyLen));
    };
    if (obj instanceof PDFRawStream) {
      if (obj.dict.lookup(PDFName.of("Type")) === PDFName.of("XRef")) continue;
      if (!params.metadataEncrypted && obj.dict.lookup(PDFName.of("Type")) === PDFName.of("Metadata")) continue;
      if (noCrypt(stm.method)) {
        await decryptStrings(obj.dict);
        continue;
      }
      const plain = await decryptFor(ref, obj.contents, stm.method === "/AESV2", stm.keyLen);
      obj.dict.set(PDFName.of("Length"), PDFNumber.of(plain.length));
      await decryptStrings(obj.dict);
      context.assign(ref, PDFRawStream.of(obj.dict, plain));
    } else {
      await decryptStrings(obj);
    }
  }
  let remaining = remainingInflationBytes;
  for (const { stm: objStm, ref } of capturedObjStms) {
    if (!ref) continue;
    let decoded = objStm;
    if (!noCrypt(stm.method)) {
      const plain = await decryptFor(ref, objStm.contents, stm.method === "/AESV2", stm.keyLen);
      objStm.dict.set(PDFName.of("Length"), PDFNumber.of(plain.length));
      decoded = PDFRawStream.of(objStm.dict, plain);
    }
    remaining -= await assertBoundedRawStreamInflation(pdfLib, decoded, remaining);
    await origForStream.call(PDFObjectStreamParser, decoded).parseIntoContext();
  }
}
