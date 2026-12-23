import { MAX_STREAM_BYTES, WorkbookError } from "./workbook-core.js";

const END_OF_CHAIN = 0xfffffffe;
const FREE_SECTOR = 0xffffffff;
const MAX_REGULAR_SECTOR = 0xfffffffa;

interface DirEntry {
  name: string;
  type: number;
  start: number;
  size: number;
}

export function readCfbStream(bytes: Uint8Array, wanted: string[]): Uint8Array {
  if (bytes.length < 512) throw new WorkbookError("Truncated compound file header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (o: number) => view.getUint16(o, true);
  const u32 = (o: number) => view.getUint32(o, true);
  if (u16(0x1c) !== 0xfffe) throw new WorkbookError("Invalid compound file byte order");
  const sectorShift = u16(0x1e);
  const miniShift = u16(0x20);
  if ((sectorShift !== 9 && sectorShift !== 12) || miniShift !== 6) {
    throw new WorkbookError("Unsupported compound file sector size");
  }
  const sectorSize = 1 << sectorShift;
  if (bytes.length < sectorSize) throw new WorkbookError("Truncated compound file header");
  const sectorCount = Math.floor((bytes.length - sectorSize) / sectorSize) + (bytes.length % sectorSize ? 1 : 0);
  const sectorOffset = (id: number) => {
    if (id > MAX_REGULAR_SECTOR || id >= sectorCount) throw new WorkbookError("Compound file sector out of range");
    return (id + 1) * sectorSize;
  };
  const sector = (id: number) => {
    const start = sectorOffset(id);
    const out = new Uint8Array(sectorSize);
    out.set(bytes.subarray(start, Math.min(start + sectorSize, bytes.length)));
    return out;
  };
  const sectorView = (id: number) => {
    const s = sector(id);
    return new DataView(s.buffer);
  };

  const entriesPerFatSector = sectorSize / 4;
  const maxFatSectors = Math.ceil((Math.ceil(MAX_STREAM_BYTES / sectorSize) * 2) / entriesPerFatSector) + 4;
  const numFat = u32(0x2c);
  if (numFat > sectorCount || numFat > maxFatSectors) {
    throw new WorkbookError("Compound file FAT exceeds the size limit");
  }
  const fatSectors: number[] = [];
  const seenFat = new Set<number>();
  const pushFatSector = (id: number) => {
    if (seenFat.has(id)) throw new WorkbookError("Compound file contains duplicate FAT sectors");
    seenFat.add(id);
    fatSectors.push(id);
  };
  for (let i = 0; i < 109 && fatSectors.length < numFat; i++) pushFatSector(u32(0x4c + i * 4));
  let difat = u32(0x44);
  const seenDifat = new Set<number>();
  while (fatSectors.length < numFat && difat !== END_OF_CHAIN && difat !== FREE_SECTOR) {
    if (seenDifat.has(difat)) throw new WorkbookError("Compound file DIFAT loop");
    seenDifat.add(difat);
    const v = sectorView(difat);
    const per = entriesPerFatSector - 1;
    for (let i = 0; i < per && fatSectors.length < numFat; i++) pushFatSector(v.getUint32(i * 4, true));
    difat = v.getUint32(per * 4, true);
  }
  if (fatSectors.length < numFat) throw new WorkbookError("Compound file FAT is truncated");

  const fat: number[] = [];
  for (const id of fatSectors) {
    const v = sectorView(id);
    for (let i = 0; i < entriesPerFatSector; i++) fat.push(v.getUint32(i * 4, true));
  }

  const chain = (start: number, table: number[], limit: number, maxSector: number): number[] => {
    const ids: number[] = [];
    const seen = new Set<number>();
    for (let id = start; id !== END_OF_CHAIN; id = table[id] ?? END_OF_CHAIN) {
      if (id === FREE_SECTOR || id >= maxSector || id > MAX_REGULAR_SECTOR || seen.has(id) || ids.length > limit) {
        throw new WorkbookError("Invalid compound file sector chain");
      }
      seen.add(id);
      ids.push(id);
    }
    return ids;
  };
  const readChain = (start: number, size: number): Uint8Array => {
    if (size > MAX_STREAM_BYTES) throw new WorkbookError("Compound file stream exceeds the size limit");
    const ids = chain(start, fat, Math.ceil(MAX_STREAM_BYTES / sectorSize), sectorCount);
    const out = new Uint8Array(ids.length * sectorSize);
    ids.forEach((id, i) => {
      out.set(sector(id), i * sectorSize);
    });
    return out.subarray(0, Math.min(size, out.length));
  };

  const dirBytes = readChain(u32(0x30), MAX_STREAM_BYTES);
  const dir: DirEntry[] = [];
  const dv = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
  for (let o = 0; o + 128 <= dirBytes.length; o += 128) {
    const nameLength = Math.min(64, dv.getUint16(o + 0x40, true));
    let name = "";
    for (let i = 0; i + 2 < nameLength; i += 2) name += String.fromCharCode(dv.getUint16(o + i, true));
    dir.push({ name, type: dv.getUint8(o + 0x42), start: dv.getUint32(o + 0x74, true), size: dv.getUint32(o + 0x78, true) });
  }
  const root = dir[0];
  if (root?.type !== 5) throw new WorkbookError("Compound file has no root entry");
  const entry = wanted.map((w) => dir.find((d) => d.type === 2 && d.name.toLowerCase() === w.toLowerCase())).find((d) => d !== undefined);
  if (!entry) throw new WorkbookError("The .xls file has no BIFF8 Workbook stream");
  if (entry.size > MAX_STREAM_BYTES) throw new WorkbookError("Compound file stream exceeds the size limit");

  const cutoff = u32(0x38);
  if (entry.size >= cutoff) return readChain(entry.start, entry.size);

  const miniFatBytes = readChain(u32(0x3c), u32(0x40) * sectorSize);
  const miniFat: number[] = [];
  const mv = new DataView(miniFatBytes.buffer, miniFatBytes.byteOffset, miniFatBytes.byteLength);
  for (let i = 0; i + 4 <= miniFatBytes.length; i += 4) miniFat.push(mv.getUint32(i, true));
  const miniStream = readChain(root.start, root.size);
  const ids = chain(entry.start, miniFat, Math.ceil(Math.min(cutoff, MAX_STREAM_BYTES) / 64) + 1, Math.floor(miniStream.length / 64));
  const out = new Uint8Array(ids.length * 64);
  ids.forEach((id, i) => {
    if ((id + 1) * 64 > miniStream.length) throw new WorkbookError("Compound file mini sector out of range");
    out.set(miniStream.subarray(id * 64, id * 64 + 64), i * 64);
  });
  return out.subarray(0, entry.size);
}
