import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { deflateSync } from "node:zlib";
import { PDF } from "@libpdf/core";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFParser,
  PDFRawStream,
  type PDFRef,
  PDFString,
  PDFWriter,
} from "pdf-lib";

const PDF_PADDING = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e,
  0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);

function md5(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("md5").update(data).digest());
}

function sha256(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(data).digest());
}

function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const s = Uint8Array.from({ length: 256 }, (_v, i) => i);
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + (s[i] ?? 0) + (key[i % key.length] ?? 0)) & 0xff;
    const t = s[i] ?? 0;
    s[i] = s[j] ?? 0;
    s[j] = t;
  }
  const out = new Uint8Array(data.length);
  let a = 0;
  let b = 0;
  for (let n = 0; n < data.length; n++) {
    a = (a + 1) & 0xff;
    b = (b + (s[a] ?? 0)) & 0xff;
    const t = s[a] ?? 0;
    s[a] = s[b] ?? 0;
    s[b] = t;
    out[n] = (data[n] ?? 0) ^ (s[((s[a] ?? 0) + (s[b] ?? 0)) & 0xff] ?? 0);
  }
  return out;
}

function padPassword(password: string): Uint8Array {
  const out = new Uint8Array(32);
  const len = Math.min(password.length, 32);
  for (let i = 0; i < len; i++) out[i] = password.charCodeAt(i) & 0xff;
  if (len < 32) out.set(PDF_PADDING.subarray(0, 32 - len), len);
  return out;
}

function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

function encryptStringsIn(obj: unknown, transform: (bytes: Uint8Array) => Uint8Array): void {
  if (obj instanceof PDFDict) {
    for (const [k, v] of obj.entries()) {
      if (v instanceof PDFString || v instanceof PDFHexString) obj.set(k, PDFHexString.of(hex(transform(v.asBytes()))));
      else encryptStringsIn(v, transform);
    }
  } else if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) {
      const v = obj.get(i);
      if (v instanceof PDFString || v instanceof PDFHexString) obj.set(i, PDFHexString.of(hex(transform(v.asBytes()))));
      else encryptStringsIn(v, transform);
    }
  }
}

export function deflateStages(payload: Uint8Array, stages: number): Uint8Array {
  let out: Uint8Array = payload;
  for (let i = 0; i < stages; i++) out = new Uint8Array(deflateSync(out, { level: 9 }));
  return out;
}

export function buildXRefBombPdf(streamBody: Uint8Array, filterExpr: string): Uint8Array {
  const head = new TextEncoder().encode(
    `%PDF-1.7\n1 0 obj\n<< /Type /XRef /Size 3 /W [1 2 1] /Encrypt 2 0 R /Filter ${filterExpr} /Length ${streamBody.length} >>\nstream\n`,
  );
  const tail = new TextEncoder().encode("\nendstream\nendobj\n%%EOF\n");
  const out = new Uint8Array(head.length + streamBody.length + tail.length);
  out.set(head, 0);
  out.set(streamBody, head.length);
  out.set(tail, head.length + streamBody.length);
  return out;
}

export interface BombObjStmSpec {
  contents: Uint8Array;
  filterStages: number;
  passthroughStreams?: boolean;
}

function attachBombObjStm(
  ctx: Awaited<ReturnType<PDFParser["parseDocument"]>>,
  bomb: BombObjStmSpec,
  encryptContents?: (ref: PDFRef, data: Uint8Array) => Uint8Array,
): void {
  const filter =
    bomb.filterStages === 1
      ? PDFName.of("FlateDecode")
      : ctx.obj(Array.from({ length: bomb.filterStages }, () => PDFName.of("FlateDecode")));
  const dict = ctx.obj({
    Type: PDFName.of("ObjStm"),
    N: PDFNumber.of(1),
    First: PDFNumber.of(4),
    Filter: filter,
    Length: PDFNumber.of(bomb.contents.length),
  });
  const ref = ctx.nextRef();
  const body = encryptContents ? encryptContents(ref, bomb.contents) : bomb.contents;
  dict.set(PDFName.of("Length"), PDFNumber.of(body.length));
  ctx.assign(ref, PDFRawStream.of(dict, body));
}

export async function encryptLegacyFixture(
  password: string,
  spec: { version: 1 | 2 | 4; revision: 2 | 3 | 4; keyLen: 5 | 16; aes: boolean },
  width = 420,
  permissions = -4,
  ownerPassword = "owner-secret-password",
  bombObjStm?: BombObjStmSpec,
): Promise<Uint8Array> {
  const source = await PDFDocument.create();
  source.setTitle("Synthetic Form W-2");
  source.addPage([width, 680]).drawText("Synthetic statement");
  source.addPage([600, 720]);
  const plainBytes = await source.save({ useObjectStreams: false });
  const ctx = await PDFParser.forBytesWithOptions(plainBytes, 100, false, false).parseDocument();
  const fileId = new Uint8Array(randomBytes(16));
  let ownerDigest = md5(padPassword(ownerPassword));
  if (spec.revision >= 3) {
    for (let i = 0; i < 50; i++) ownerDigest = md5(ownerDigest);
  }
  const ownerKey = ownerDigest.subarray(0, spec.revision === 2 ? 5 : spec.keyLen);
  let ownerBytes = rc4(ownerKey, padPassword(password));
  if (spec.revision >= 3) {
    for (let round = 1; round <= 19; round++) {
      ownerBytes = rc4(
        Uint8Array.from(ownerKey, (b) => b ^ round),
        ownerBytes,
      );
    }
  }
  const permBytes = Uint8Array.from([
    permissions & 0xff,
    (permissions >>> 8) & 0xff,
    (permissions >>> 16) & 0xff,
    (permissions >>> 24) & 0xff,
  ]);
  let digest = md5(new Uint8Array([...padPassword(password), ...ownerBytes, ...permBytes, ...fileId]));
  if (spec.revision >= 3) {
    for (let i = 0; i < 50; i++) digest = md5(digest.subarray(0, spec.keyLen));
  }
  const fileKey = digest.subarray(0, spec.keyLen);
  let userBytes: Uint8Array;
  if (spec.revision === 2) {
    userBytes = rc4(fileKey, PDF_PADDING);
  } else {
    let val = rc4(fileKey, md5(new Uint8Array([...PDF_PADDING, ...fileId])));
    for (let round = 1; round <= 19; round++)
      val = rc4(
        Uint8Array.from(fileKey, (b) => b ^ round),
        val,
      );
    userBytes = new Uint8Array(32);
    userBytes.set(val, 0);
  }
  const encObj = (ref: PDFRef, data: Uint8Array): Uint8Array => {
    const suffix = [
      ref.objectNumber & 0xff,
      (ref.objectNumber >>> 8) & 0xff,
      (ref.objectNumber >>> 16) & 0xff,
      ref.generationNumber & 0xff,
      (ref.generationNumber >>> 8) & 0xff,
    ];
    if (spec.aes) suffix.push(0x73, 0x41, 0x6c, 0x54);
    const key = md5(new Uint8Array([...fileKey, ...suffix])).subarray(0, Math.min(fileKey.length + 5, 16));
    if (!spec.aes) return rc4(key, data);
    const iv = new Uint8Array(randomBytes(16));
    const cipher = createCipheriv("aes-128-cbc", key, iv);
    return new Uint8Array([...iv, ...cipher.update(data), ...cipher.final()]);
  };
  const passthrough = bombObjStm?.passthroughStreams === true;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      if (!passthrough) {
        const cipher = encObj(ref, obj.contents);
        obj.dict.set(PDFName.of("Length"), PDFNumber.of(cipher.length));
        encryptStringsIn(obj.dict, (d) => encObj(ref, d));
        ctx.assign(ref, PDFRawStream.of(obj.dict, cipher));
      } else {
        encryptStringsIn(obj.dict, (d) => encObj(ref, d));
      }
    } else {
      encryptStringsIn(obj, (d) => encObj(ref, d));
    }
  }
  if (bombObjStm) attachBombObjStm(ctx, bombObjStm, passthrough ? undefined : encObj);
  const baseEncrypt = {
    Filter: PDFName.of("Standard"),
    V: PDFNumber.of(spec.version),
    R: PDFNumber.of(spec.revision),
    Length: PDFNumber.of(spec.keyLen * 8),
    O: PDFHexString.of(hex(ownerBytes)),
    U: PDFHexString.of(hex(userBytes)),
    P: PDFNumber.of(permissions),
  };
  const encryptDict =
    spec.revision === 4
      ? ctx.obj({
          ...baseEncrypt,
          CF: ctx.obj({ StdCF: ctx.obj({ CFM: PDFName.of(spec.aes ? "AESV2" : "V2"), Length: PDFNumber.of(spec.keyLen) }) }),
          StrF: PDFName.of("StdCF"),
          StmF: PDFName.of(passthrough ? "Identity" : "StdCF"),
        })
      : ctx.obj(baseEncrypt);
  const encryptRef = ctx.register(encryptDict);
  ctx.trailerInfo.Encrypt = encryptRef;
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(hex(fileId)), PDFHexString.of(hex(fileId))]);
  return PDFWriter.forContext(ctx, Number.POSITIVE_INFINITY).serializeToBuffer();
}

export async function encryptR5Fixture(password: string, width = 420, permissions = -4, bombObjStm?: BombObjStmSpec): Promise<Uint8Array> {
  const source = await PDFDocument.create();
  source.setTitle("Synthetic Form W-2");
  source.addPage([width, 680]).drawText("Synthetic statement");
  source.addPage([600, 720]);
  const plainBytes = await source.save({ useObjectStreams: false });
  const ctx = await PDFParser.forBytesWithOptions(plainBytes, 100, false, false).parseDocument();
  const fek = new Uint8Array(randomBytes(32));
  const pwBytes = new TextEncoder().encode(password).subarray(0, 127);
  const valSalt = new Uint8Array(randomBytes(8));
  const keySalt = new Uint8Array(randomBytes(8));
  const uHash = sha256(new Uint8Array([...pwBytes, ...valSalt]));
  const uBytes = new Uint8Array([...uHash, ...valSalt, ...keySalt]);
  const keyHash = sha256(new Uint8Array([...pwBytes, ...keySalt]));
  const ueCipher = createCipheriv("aes-256-cbc", keyHash, new Uint8Array(16));
  ueCipher.setAutoPadding(false);
  const ueBytes = new Uint8Array([...ueCipher.update(fek), ...ueCipher.final()]);
  const encAes256 = (data: Uint8Array): Uint8Array => {
    const iv = new Uint8Array(randomBytes(16));
    const cipher = createCipheriv("aes-256-cbc", fek, iv);
    return new Uint8Array([...iv, ...cipher.update(data), ...cipher.final()]);
  };
  const passthrough = bombObjStm?.passthroughStreams === true;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) {
      if (!passthrough) {
        const cipher = encAes256(obj.contents);
        obj.dict.set(PDFName.of("Length"), PDFNumber.of(cipher.length));
        encryptStringsIn(obj.dict, encAes256);
        ctx.assign(ref, PDFRawStream.of(obj.dict, cipher));
      } else {
        encryptStringsIn(obj.dict, encAes256);
      }
    } else {
      encryptStringsIn(obj, encAes256);
    }
  }
  if (bombObjStm) attachBombObjStm(ctx, bombObjStm, passthrough ? undefined : (_ref, data) => encAes256(data));
  const permsPlain = Uint8Array.from([
    permissions & 0xff,
    (permissions >>> 8) & 0xff,
    (permissions >>> 16) & 0xff,
    (permissions >>> 24) & 0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0x54,
    0x61,
    0x64,
    0x62,
    0x00,
    0x00,
    0x00,
    0x00,
  ]);
  const permsCipher = createCipheriv("aes-256-ecb", fek, null);
  permsCipher.setAutoPadding(false);
  const permsBytes = new Uint8Array([...permsCipher.update(permsPlain), ...permsCipher.final()]);
  const encryptRef = ctx.register(
    ctx.obj({
      Filter: PDFName.of("Standard"),
      V: PDFNumber.of(5),
      R: PDFNumber.of(5),
      Length: PDFNumber.of(256),
      O: PDFHexString.of(hex(new Uint8Array(48))),
      OE: PDFHexString.of(hex(new Uint8Array(32))),
      U: PDFHexString.of(hex(uBytes)),
      UE: PDFHexString.of(hex(ueBytes)),
      Perms: PDFHexString.of(hex(permsBytes)),
      P: PDFNumber.of(permissions),
      CF: ctx.obj({ StdCF: ctx.obj({ CFM: PDFName.of("AESV3"), Length: PDFNumber.of(32) }) }),
      StrF: PDFName.of("StdCF"),
      StmF: PDFName.of(passthrough ? "Identity" : "StdCF"),
    }),
  );
  const r5Id = hex(new Uint8Array(randomBytes(16)));
  ctx.trailerInfo.Encrypt = encryptRef;
  ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(r5Id), PDFHexString.of(r5Id)]);
  return PDFWriter.forContext(ctx, Number.POSITIVE_INFINITY).serializeToBuffer();
}

export async function fixture(password: string, width = 420, copy = true, modify = true, ownerPassword: string = crypto.randomUUID()) {
  const source = await PDFDocument.create();
  source.setTitle("Synthetic Form W-2");
  source.addPage([width, 680]).drawText("Synthetic statement");
  source.addPage([600, 720]);
  const original = await source.save();
  const encrypted = await PDF.load(original);
  encrypted.setProtection({ algorithm: "AES-256", userPassword: password, ownerPassword, permissions: { copy, modify } });
  const locked = new Uint8Array(await encrypted.save());
  return { original, locked, ownerPassword, file: new File([locked], "sample.pdf", { type: "application/pdf" }) };
}
