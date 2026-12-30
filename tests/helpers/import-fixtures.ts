import { deflateRawSync } from "node:zlib";

export function txfRecord(code: number, fields: string[], type = "D"): string {
  return [`T${type}`, `N${code}`, "C1", "L1", ...fields, "^"].join("\n");
}

export function txfFile(records: string[], newline = "\n"): string {
  return ["V042", "ATest Brokerage", "D12/31/2025", "^", ...records, ""].join("\n").replaceAll("\n", newline);
}

export interface ZipFixtureEntry {
  name: string;
  content: string | Uint8Array;
  method?: number;
  declaredSize?: number;
  descriptor?: "signed" | "unsigned";
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let value = i;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
    table[i] = value >>> 0;
  }
  return table;
})();

function zipCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function makeZip(entries: ZipFixtureEntry[], comment = ""): Uint8Array<ArrayBuffer> {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const body =
      typeof entry.content === "string"
        ? Buffer.from(entry.content)
        : Buffer.from(entry.content.buffer, entry.content.byteOffset, entry.content.byteLength);
    const method = entry.method ?? 0;
    const data = method === 8 ? deflateRawSync(body) : body;
    const crc = zipCrc32(body);
    const size = entry.declaredSize ?? body.length;
    const flags = 0x800 | (entry.descriptor ? 8 : 0);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(name.length, 26);
    if (!entry.descriptor) {
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(data.length, 18);
      local.writeUInt32LE(size, 22);
    }
    const descriptor = Buffer.alloc(entry.descriptor === "signed" ? 16 : entry.descriptor ? 12 : 0);
    if (entry.descriptor) {
      const signatureLength = entry.descriptor === "signed" ? 4 : 0;
      if (signatureLength) descriptor.writeUInt32LE(0x08074b50);
      descriptor.writeUInt32LE(crc, signatureLength);
      descriptor.writeUInt32LE(data.length, signatureLength + 4);
      descriptor.writeUInt32LE(size, signatureLength + 8);
    }
    locals.push(local, name, data, descriptor);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    directory.push(central, name);
    offset += local.length + name.length + data.length + descriptor.length;
  }

  const commentBytes = Buffer.from(comment);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(
    directory.reduce((total, part) => total + part.length, 0),
    12,
  );
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(commentBytes.length, 20);
  return new Uint8Array(Buffer.concat([...locals, ...directory, end, commentBytes]));
}
