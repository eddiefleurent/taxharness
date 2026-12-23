import { makeZip } from "./import-fixtures.js";

export type FixtureCell =
  | string
  | number
  | null
  | { date: string }
  | { rkCents: number }
  | { label: string }
  | { formulaText: string }
  | { formulaNumber: number }
  | { error: string }
  | { formulaError: string };

export interface FixtureSheet {
  name: string;
  rows: FixtureCell[][];
}

const serial = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000;
};

class Bytes {
  parts: number[] = [];
  u8(v: number) {
    this.parts.push(v & 0xff);
    return this;
  }
  u16(v: number) {
    return this.u8(v).u8(v >>> 8);
  }
  u32(v: number) {
    return this.u16(v & 0xffff).u16(v >>> 16);
  }
  f64(v: number) {
    const b = new DataView(new ArrayBuffer(8));
    b.setFloat64(0, v, true);
    for (let i = 0; i < 8; i++) this.u8(b.getUint8(i));
    return this;
  }
  chars(text: string, wide: boolean) {
    for (const ch of text) wide ? this.u16(ch.charCodeAt(0)) : this.u8(ch.charCodeAt(0));
    return this;
  }
  get length() {
    return this.parts.length;
  }
}

const isWide = (text: string) => [...text].some((ch) => ch.charCodeAt(0) > 0xff);

function record(out: Bytes, type: number, data: number[]) {
  out.u16(type).u16(data.length);
  out.parts.push(...data);
}

function bof(kind: number): number[] {
  return new Bytes().u16(0x0600).u16(kind).u16(0x0dbb).u16(0x07cc).u32(0).u32(0x0006).parts;
}

function sstRecords(out: Bytes, strings: string[], limit: number) {
  const segments: Bytes[] = [new Bytes().u32(strings.length).u32(strings.length)];
  const current = () => segments.at(-1)!;
  for (const text of strings) {
    const wide = isWide(text);
    if (current().length + 4 > limit) segments.push(new Bytes());
    current()
      .u16(text.length)
      .u8(wide ? 1 : 0);
    const chars = [...text];
    let i = 0;
    while (i < chars.length) {
      const room = Math.floor((limit - current().length) / (wide ? 2 : 1));
      if (room <= 0) {
        segments.push(new Bytes().u8(wide ? 1 : 0));
        continue;
      }
      const take = chars.slice(i, i + room).join("");
      current().chars(take, wide);
      i += room;
    }
  }
  segments.forEach((s, i) => {
    record(out, i === 0 ? 0x00fc : 0x003c, s.parts);
  });
}

export interface XlsOptions {
  sstSplitLimit?: number;
  date1904?: boolean;
  minStreamBytes?: number;
}

export function makeXls(sheets: FixtureSheet[], options: XlsOptions = {}): Uint8Array<ArrayBuffer> {
  const strings: string[] = [];
  const sstIndex = new Map<string, number>();
  const intern = (text: string) => {
    if (!sstIndex.has(text)) {
      sstIndex.set(text, strings.length);
      strings.push(text);
    }
    return sstIndex.get(text)!;
  };
  for (const sheet of sheets) for (const row of sheet.rows) for (const c of row) if (typeof c === "string") intern(c);

  const globals = new Bytes();
  record(globals, 0x0809, bof(0x0005));
  if (options.date1904) record(globals, 0x0022, [1, 0]);
  const fmt = new Bytes().u16(164).u16("mm/dd/yyyy".length).u8(0).chars("mm/dd/yyyy", false);
  record(globals, 0x041e, fmt.parts);
  for (const ifmt of [0, 14, 164, 4]) {
    record(globals, 0x00e0, new Bytes().u16(0).u16(ifmt).u32(0).u32(0).u32(0).u32(0).parts);
  }
  const boundPatch: number[] = [];
  for (const sheet of sheets) {
    boundPatch.push(globals.length + 4);
    const name = new Bytes()
      .u32(0)
      .u8(0)
      .u8(0)
      .u8(sheet.name.length)
      .u8(isWide(sheet.name) ? 1 : 0)
      .chars(sheet.name, isWide(sheet.name));
    record(globals, 0x0085, name.parts);
  }
  sstRecords(globals, strings, options.sstSplitLimit ?? 8224);
  record(globals, 0x000a, []);

  const stream = new Bytes();
  stream.parts.push(...globals.parts);
  sheets.forEach((sheet, s) => {
    const pos = stream.length;
    const patch = boundPatch[s]!;
    stream.parts.splice(patch, 4, pos & 0xff, (pos >>> 8) & 0xff, (pos >>> 16) & 0xff, (pos >>> 24) & 0xff);
    record(stream, 0x0809, bof(0x0010));
    sheet.rows.forEach((row, r) => {
      row.forEach((c, col) => {
        if (c === null) return;
        const head = () => new Bytes().u16(r).u16(col);
        if (typeof c === "string") record(stream, 0x00fd, head().u16(0).u32(sstIndex.get(c)!).parts);
        else if (typeof c === "number") record(stream, 0x0203, head().u16(3).f64(c).parts);
        else if ("date" in c)
          record(
            stream,
            0x0203,
            head()
              .u16(1)
              .f64(serial(c.date) - (options.date1904 ? 1462 : 0)).parts,
          );
        else if ("rkCents" in c)
          record(
            stream,
            0x027e,
            head()
              .u16(0)
              .u32(((c.rkCents << 2) | 3) >>> 0).parts,
          );
        else if ("label" in c) {
          record(
            stream,
            0x0204,
            head()
              .u16(0)
              .u16(c.label.length)
              .u8(isWide(c.label) ? 1 : 0)
              .chars(c.label, isWide(c.label)).parts,
          );
        } else if ("formulaText" in c) {
          record(stream, 0x0006, head().u16(0).u8(0).u8(0).u8(0).u8(0).u8(0).u8(0).u16(0xffff).u16(0).u32(0).u16(0).parts);
          record(stream, 0x0207, new Bytes().u16(c.formulaText.length).u8(0).chars(c.formulaText, false).parts);
        } else if ("error" in c) {
          record(stream, 0x0205, head().u16(0).u8(0x0f).u8(1).parts);
        } else if ("formulaError" in c) {
          record(stream, 0x0006, head().u16(0).u8(2).u8(0).u8(0x07).u8(0).u8(0).u8(0).u16(0xffff).u16(0).u32(0).u16(0).parts);
        } else {
          record(stream, 0x0006, head().u16(0).f64(c.formulaNumber).u16(0).u32(0).u16(0).parts);
        }
      });
    });
    record(stream, 0x000a, []);
  });
  while (stream.length < (options.minStreamBytes ?? 0)) stream.u8(0);
  return cfb(Uint8Array.from(stream.parts));
}

const END = 0xfffffffe;
const FREE = 0xffffffff;
const FATSECT = 0xfffffffd;

function cfb(workbook: Uint8Array): Uint8Array<ArrayBuffer> {
  const S = 512;
  const mini = workbook.length < 4096;
  const pad = (n: number, unit: number) => Math.ceil(n / unit) * unit;
  const dataStart = mini ? 3 : 2;
  const container = mini ? new Uint8Array(pad(workbook.length, 64)) : workbook;
  if (mini) container.set(workbook);
  const dataSectors = Math.ceil(container.length / S);
  const total = dataStart + dataSectors;
  if (total > 128) throw new Error("fixture too large for one FAT sector");
  const out = new Uint8Array(S * (1 + total));
  const view = new DataView(out.buffer);
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].forEach((b, i) => {
    out[i] = b;
  });
  view.setUint16(0x18, 0x3e, true);
  view.setUint16(0x1a, 3, true);
  view.setUint16(0x1c, 0xfffe, true);
  view.setUint16(0x1e, 9, true);
  view.setUint16(0x20, 6, true);
  view.setUint32(0x2c, 1, true);
  view.setUint32(0x30, 1, true);
  view.setUint32(0x38, 4096, true);
  view.setUint32(0x3c, mini ? 2 : END, true);
  view.setUint32(0x40, mini ? 1 : 0, true);
  view.setUint32(0x44, END, true);
  for (let i = 0; i < 109; i++) view.setUint32(0x4c + i * 4, i === 0 ? 0 : FREE, true);

  const sectorAt = (id: number) => S * (id + 1);
  const fat = Array<number>(128).fill(FREE);
  fat[0] = FATSECT;
  fat[1] = END;
  if (mini) fat[2] = END;
  for (let i = 0; i < dataSectors; i++) fat[dataStart + i] = i === dataSectors - 1 ? END : dataStart + i + 1;
  fat.forEach((v, i) => {
    view.setUint32(sectorAt(0) + i * 4, v, true);
  });
  if (mini) {
    const count = container.length / 64;
    for (let i = 0; i < 128; i++) view.setUint32(sectorAt(2) + i * 4, i < count ? (i === count - 1 ? END : i + 1) : FREE, true);
  }
  const entry = (index: number, name: string, type: number, start: number, size: number, child = FREE) => {
    const o = sectorAt(1) + index * 128;
    for (let i = 0; i < name.length; i++) view.setUint16(o + i * 2, name.charCodeAt(i), true);
    view.setUint16(o + 0x40, (name.length + 1) * 2, true);
    out[o + 0x42] = type;
    out[o + 0x43] = 1;
    view.setUint32(o + 0x44, FREE, true);
    view.setUint32(o + 0x48, FREE, true);
    view.setUint32(o + 0x4c, child, true);
    view.setUint32(o + 0x74, start, true);
    view.setUint32(o + 0x78, size, true);
  };
  entry(0, "Root Entry", 5, mini ? dataStart : END, mini ? container.length : 0, 1);
  entry(1, "Workbook", 2, mini ? 0 : dataStart, workbook.length);
  out.set(container, sectorAt(dataStart));
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function colName(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function makeXlsx(sheets: FixtureSheet[], options: { date1904?: boolean; inlineStrings?: boolean } = {}): Uint8Array<ArrayBuffer> {
  const shared: string[] = [];
  const index = new Map<string, number>();
  const sheetXml = sheets.map((sheet) => {
    const rows = sheet.rows
      .map((row, r) => {
        const cells = row
          .map((c, col) => {
            if (c === null) return "";
            const ref = `${colName(col)}${r + 1}`;
            const text =
              typeof c === "string"
                ? c
                : typeof c === "object" && "label" in c
                  ? c.label
                  : typeof c === "object" && "formulaText" in c
                    ? c.formulaText
                    : undefined;
            if (text !== undefined) {
              if (options.inlineStrings)
                return `<c r="${ref}" t="inlineStr"><is><r><t>${esc(text.slice(0, 2))}</t></r><r><t xml:space="preserve">${esc(text.slice(2))}</t></r></is></c>`;
              if (!index.has(text)) {
                index.set(text, shared.length);
                shared.push(text);
              }
              return `<c r="${ref}" t="s"><v>${index.get(text)}</v></c>`;
            }
            if (typeof c === "number") return `<c r="${ref}" s="2"><v>${c}</v></c>`;
            if (typeof c === "string" || "label" in c || "formulaText" in c) return "";
            if ("date" in c) return `<c r="${ref}" s="1"><v>${serial(c.date) - (options.date1904 ? 1462 : 0)}</v></c>`;
            if ("rkCents" in c) return `<c r="${ref}"><v>${c.rkCents / 100}</v></c>`;
            if ("error" in c) return `<c r="${ref}" t="e"><v>${esc(c.error)}</v></c>`;
            if ("formulaError" in c) return `<c r="${ref}" t="e"><f>1/0</f><v>${esc(c.formulaError)}</v></c>`;
            return `<c r="${ref}"><f>SUM(A1)</f><v>${c.formulaNumber}</v></c>`;
          })
          .join("");
        return `<row r="${r + 1}">${cells}</row>`;
      })
      .join("");
    return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  });
  const workbook = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr${options.date1904 ? ' date1904="1"' : ""}/><sheets>${sheets
    .map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("")}</sheets></workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
    .map(
      (_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
    )
    .join("")}</Relationships>`;
  const styles = `<?xml version="1.0" encoding="UTF-8"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0.00"/></numFmts><cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/><xf numFmtId="164" applyNumberFormat="1"/></cellXfs></styleSheet>`;
  const sst = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared
    .map((s) => `<si><t xml:space="preserve">${esc(s)}</t></si>`)
    .join("")}</sst>`;
  return makeZip([
    { name: "[Content_Types].xml", content: "<Types/>", method: 8 },
    { name: "xl/workbook.xml", content: workbook, method: 8 },
    { name: "xl/_rels/workbook.xml.rels", content: rels, method: 8 },
    { name: "xl/styles.xml", content: styles, method: 8 },
    { name: "xl/sharedStrings.xml", content: sst, method: 8 },
    ...sheetXml.map((content, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, content, method: 8 })),
  ]);
}

export const WEALTHFRONT_HEADER: FixtureCell[] = [
  "Description of property",
  "Date acquired",
  "Date sold",
  "Sales price",
  "Cost",
  "Code(s)",
  "Amount of adjustment",
  "Gain (Loss)",
  "Holding period",
];
