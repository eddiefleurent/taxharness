import { deflateRawSync } from "node:zlib";
import type { CapitalLot, Form1099Div, Form1099Int } from "../../src/tax/core/schemas.js";
import { form8949AdjustmentCents, form8949GainLossCents } from "../../src/tax/index.js";

export type DialectId = "schwab" | "fidelity" | "vanguard" | "etrade" | "robinhood" | "ibkr" | "1099-da" | "generic";
export type MoneyStyle = "plain" | "currency" | "neg-dollar";

export interface LotSpec {
  key: string;
  description: string;
  symbol: string;
  cusip: string;
  acquired: string;
  sold: string;
  proceedsCents: number;
  basisCents: number | null;
  washCents: number;
  marketDiscountCents: number;
  term: "short" | "long" | "unknown";
  covered: boolean;
  quantity: number;
  isDigital?: boolean;
  reportedOn1099B?: boolean;
}

export interface DialectTable {
  dialect: DialectId;
  broker: string;
  filename: string;
  headers: string[];
  rows: string[][];
}

export interface IncomeSpec {
  payer: string;
  intBox1: number;
  intBox3: number;
  intBox4: number;
  intBox8: number;
  divBox1a: number;
  divBox1b: number;
  divBox2a: number;
  divBox4: number;
  divBox7: number;
}

export const ALL_DIALECTS: readonly DialectId[] = [
  "schwab",
  "fidelity",
  "vanguard",
  "etrade",
  "robinhood",
  "ibkr",
  "1099-da",
  "generic",
];

function mkLot(
  key: string, description: string, symbol: string, acquired: string, sold: string, proceedsCents: number, basisCents: number | null,
  washCents: number, marketDiscountCents: number, term: LotSpec["term"], covered: boolean, quantity: number,
  extra?: Partial<Pick<LotSpec, "cusip" | "isDigital" | "reportedOn1099B">>,
): LotSpec {
  return {
    key, description, symbol, cusip: extra?.cusip ?? "", acquired, sold, proceedsCents, basisCents, washCents, marketDiscountCents, term, covered, quantity,
    ...(extra?.isDigital !== undefined ? { isDigital: extra.isDigital } : {}),
    ...(extra?.reportedOn1099B !== undefined ? { reportedOn1099B: extra.reportedOn1099B } : {}),
  };
}

export const EQUITY_MATRIX_LOTS: readonly LotSpec[] = [
  mkLot("cov-st-wash", "Alpha Corp", "AAA", "01/05/2025", "05/12/2025", 123_456, 150_017, 2_319, 0, "short", true, 10, { cusip: "111111111" }),
  mkLot("uncov-lt-md", "Muni Bond 2030", "BND", "02/10/2022", "06/15/2025", 250_089, 200_011, 0, 4_567, "long", false, 5, { cusip: "222222222" }),
  mkLot("cov-lt-wash-md", "Corp Note 2029", "CRPB", "03/01/2021", "07/20/2025", 80_005, 100_009, 1_234, 567, "long", true, 2, { cusip: "333333333" }),
  mkLot("cov-st-zero", "RSU Vest Lot", "RSU", "04/01/2025", "08/01/2025", 99_999, 0, 0, 0, "short", true, 1, { cusip: "444444444" }),
  mkLot("uncov-st-null", "Transfer Lot", "XFR", "02/15/2025", "08/15/2025", 41_234, null, 0, 0, "short", false, 3, { cusip: "555555555" }),
  mkLot("uncov-lt-neg", "Short Option Close", "OPT", "01/02/2023", "09/10/2025", -123_456, 21_409, 0, 0, "long", false, 1, { cusip: "666666666" }),
  mkLot("cov-unk-term", "Various Acq Lot", "VAR", "Various", "10/01/2025", 33_333, 22_222, 0, 0, "unknown", true, 4, { cusip: "777777777" }),
];

export const DA_MATRIX_LOTS: readonly LotSpec[] = [
  mkLot("da-cov-st-wash", "BTC - Bitcoin", "BTC", "01/10/2025", "04/20/2025", 123_456, 150_000, 1_111, 0, "short", true, 0.25, { isDigital: true, reportedOn1099B: true }),
  mkLot("da-cov-lt-zero", "ETH - Ethereum", "ETH", "01/10/2022", "05/20/2025", 88_888, 0, 0, 0, "long", true, 1.5, { isDigital: true, reportedOn1099B: true }),
  mkLot("da-uncov-st-null", "SOL - Solana", "SOL", "03/01/2025", "06/01/2025", 54_321, null, 0, 0, "short", false, 12.5, { isDigital: true, reportedOn1099B: true }),
  mkLot("da-uncov-lt-neg", "AVAX - Avalanche", "AVAX", "02/01/2023", "07/01/2025", -12_345, 40_000, 0, 0, "long", false, 10, { isDigital: true, reportedOn1099B: true }),
  mkLot("da-nonbroker-unk", "LINK - Chainlink", "LINK", "Various", "08/01/2025", 21_007, 15_003, 0, 0, "unknown", false, 20, { isDigital: true, reportedOn1099B: false }),
];

export const PERM_TRIPLE_LOTS: readonly LotSpec[] = EQUITY_MATRIX_LOTS.filter((_, i) => i === 0 || i === 1 || i === 5);

export const PRIMARY_INCOME: IncomeSpec = { payer: "Chase Bank", intBox1: 123_456, intBox3: 23_456, intBox4: 12_345, intBox8: 5_432, divBox1a: 234_567, divBox1b: 180_000, divBox2a: 15_000, divBox4: 23_456, divBox7: 3_210 };

export const SAMPLE_INCOME: readonly IncomeSpec[] = [
  PRIMARY_INCOME,
  { payer: "Vanguard Funds", intBox1: 45_678, intBox3: 10_000, intBox4: 4_567, intBox8: 1_234, divBox1a: 87_654, divBox1b: 60_000, divBox2a: 9_876, divBox4: 8_765, divBox7: 1_111 },
];

export const PRIMARY_GENERIC_HEADERS: readonly string[] = [
  "Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed", "Accrued Market Discount", "Covered", "Term",
];

export const HEADER_ALIAS_SETS: readonly (readonly string[])[] = [
  PRIMARY_GENERIC_HEADERS,
  ["Description of Property", "Date Purchased", "Sale Date", "Gross Proceeds", "Cost or Other Basis", "Wash Sale Adjustment", "1f Accrued Market Discount", "Basis Reported to IRS", "Holding Period"],
  ["Security Name", "Acquisition Date", "Disposition Date", "Sales Price", "Adjusted Cost Basis", "Disallowed Loss", "Market Discount", "Covered Status", "Gain/Loss Term"],
];

export function formatMoney(cents: number, style: MoneyStyle): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  if (style === "plain") return `${neg ? "-" : ""}${whole}.${frac}`;
  const withCommas = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (style === "neg-dollar") return `${neg ? "-" : ""}$${withCommas}.${frac}`;
  return neg ? `($${withCommas}.${frac})` : `$${withCommas}.${frac}`;
}

export const formatOptMoney = (cents: number | null, style: MoneyStyle): string => (cents === null ? "" : formatMoney(cents, style));
const csvCell = (cell: string): string => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell);

export function encodeCsv(rows: readonly (readonly string[])[], eol: "\n" | "\r\n" = "\n", bom = false): string {
  return `${bom ? "\uFEFF" : ""}${rows.map((row) => row.map(csvCell).join(",")).join(eol)}${eol}`;
}

function boxForLot(lot: LotSpec): string {
  if (lot.term === "unknown") return "";
  if (lot.isDigital) {
    if (lot.reportedOn1099B === false) return lot.term === "short" ? "I" : "L";
    return lot.covered && lot.basisCents !== null ? (lot.term === "short" ? "G" : "J") : lot.term === "short" ? "H" : "K";
  }
  return lot.covered && lot.basisCents !== null ? (lot.term === "short" ? "A" : "D") : lot.term === "short" ? "B" : "E";
}

const termLabel = (term: LotSpec["term"], short: string, long: string): string => (term === "short" ? short : term === "long" ? long : "");

function gainText(lot: LotSpec): string {
  if (lot.basisCents === null) return "";
  return formatMoney(form8949GainLossCents(lot.proceedsCents, lot.basisCents, lot.washCents - lot.marketDiscountCents), "plain");
}

interface DialectBuilder {
  broker: string;
  filename: string;
  headers: string[];
  row: (l: LotSpec, m: (v: number) => string, om: (v: number | null) => string) => string[];
}

const DIALECT_BUILDERS: Record<DialectId, DialectBuilder> = {
  schwab: {
    broker: "Charles Schwab",
    filename: "schwab-1099b.csv",
    headers: ["Symbol", "Name", "Opened Date", "Closed Date", "Proceeds", "Cost Basis (CB)", "Wash Sale?", "Disallowed Loss", "Accrued Market Discount", "Term", "8949 Code", "Covered", "Quantity"],
    row: (l, m, om) => [l.symbol, l.description, l.acquired, l.sold, m(l.proceedsCents), om(l.basisCents), l.washCents > 0 ? "Yes" : "No", m(l.washCents), m(l.marketDiscountCents), termLabel(l.term, "Short Term", "Long Term"), boxForLot(l) ? `Box ${boxForLot(l)}` : "", l.covered ? "Yes" : "No", String(l.quantity)],
  },
  fidelity: {
    broker: "Fidelity",
    filename: "fidelity-1099b.csv",
    headers: ["Account", "Security Description", "Symbol", "CUSIP", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed", "1f Accrued Market Discount", "Term", "Covered", "Quantity"],
    row: (l, m, om) => ["Z12-345678", l.description, l.symbol, l.cusip, l.acquired, l.sold, m(l.proceedsCents), om(l.basisCents), m(l.washCents), m(l.marketDiscountCents), termLabel(l.term, "Short", "Long"), l.covered ? "Yes" : "No", String(l.quantity)],
  },
  vanguard: {
    broker: "Vanguard",
    filename: "vanguard-1099b.csv",
    headers: ["Investment Name", "Symbol", "Acquisition Date", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed", "Market Discount", "Holding Period", "Cost Basis Reported to IRS", "Quantity"],
    row: (l, m, om) => [l.description, l.symbol, l.acquired, l.sold, m(l.proceedsCents), om(l.basisCents), m(l.washCents), m(l.marketDiscountCents), termLabel(l.term, "Short-Term", "Long-Term"), l.covered ? "Covered" : "Noncovered", String(l.quantity)],
  },
  etrade: {
    broker: "E*TRADE",
    filename: "etrade-1099b.csv",
    headers: ["Description", "Symbol", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Deferred Loss", "Box 1f Accrued Market Discount", "Capital Gains Status", "Covered", "Quantity"],
    row: (l, m, om) => [l.description, l.symbol, l.acquired, l.sold, m(l.proceedsCents), om(l.basisCents), m(l.washCents), m(l.marketDiscountCents), termLabel(l.term, "Short Term", "Long Term"), l.covered ? "Yes" : "No", String(l.quantity)],
  },
  robinhood: {
    broker: "Robinhood",
    filename: "robinhood-1099b.csv",
    headers: ["1a Description of Property", "1b Date Acquired", "1c Date Sold or Disposed", "1d Proceeds", "1e Cost or Other Basis", "1f Accrued Market Discount", "1g Wash Sale Loss Disallowed", "Form 8949 Category", "Covered", "Quantity"],
    row: (l, m, om) => [l.description, l.acquired, l.sold, m(l.proceedsCents), om(l.basisCents), m(l.marketDiscountCents), m(l.washCents), boxForLot(l), l.covered ? "Yes" : "No", String(l.quantity)],
  },
  ibkr: {
    broker: "Interactive Brokers",
    filename: "ibkr-1099b.csv",
    headers: ["ClientAccountID", "Symbol", "Description", "CUSIP", "Open DateTime", "Close DateTime", "Proceeds", "Cost Basis", "Comm/Fee", "Wash Sale Disallowed", "Accrued Market Discount", "Realized P/L", "Term", "Box", "Covered", "Quantity"],
    row: (l, m, om) => ["U123456", l.symbol, l.description, l.cusip, l.acquired, l.sold, m(l.proceedsCents), om(l.basisCents), m(0), m(l.washCents), m(l.marketDiscountCents), gainText(l), termLabel(l.term, "ST", "LT"), boxForLot(l), l.covered ? "Yes" : "No", String(l.quantity)],
  },
  "1099-da": {
    broker: "Coinbase",
    filename: "coinbase-1099-da.csv",
    headers: ["1a Code for Digital Asset", "1b Name of Digital Asset", "1c Number of Units", "1d Date Acquired", "1e Date Sold or Disposed", "1f Proceeds", "1g Cost or Other Basis", "1i Wash Sale Loss Disallowed", "2 Basis Reported to IRS", "Form 8949 Box", "Broker Reported"],
    row: (l, m, om) => [l.symbol, l.description.split(" - ")[1] ?? l.description, String(l.quantity), l.acquired, l.sold, m(l.proceedsCents), om(l.basisCents), m(l.washCents), l.covered ? "Yes" : "No", boxForLot(l), l.reportedOn1099B === false ? "Non-Broker" : "Broker"],
  },
  generic: {
    broker: "Brokerage",
    filename: "generic-1099b.csv",
    headers: ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale Loss Disallowed", "Accrued Market Discount", "Covered", "Term", "Quantity"],
    row: (l, m, om) => [l.description, l.acquired, l.sold, m(l.proceedsCents), om(l.basisCents), m(l.washCents), m(l.marketDiscountCents), l.covered ? "Yes" : "No", termLabel(l.term, "Short", "Long"), String(l.quantity)],
  },
};

export function buildDialectTable(dialect: DialectId, lots: readonly LotSpec[], style: MoneyStyle): DialectTable {
  const b = DIALECT_BUILDERS[dialect];
  const m = (v: number) => formatMoney(v, style);
  const om = (v: number | null) => formatOptMoney(v, style);
  return { dialect, broker: b.broker, filename: b.filename, headers: b.headers, rows: lots.map((l) => b.row(l, m, om)) };
}

const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, i) => {
  let v = i;
  for (let b = 0; b < 8; b++) v = v & 1 ? (v >>> 1) ^ 0xedb88320 : v >>> 1;
  return v >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    c = (CRC32_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const escXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function colLetters(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export type XlsxCell = string | number | { error: string };
export interface XlsxSheet {
  name: string;
  rows: readonly (readonly XlsxCell[])[];
}

export function buildXlsx(sheets: readonly XlsxSheet[], compress = false): Uint8Array {
  const shared: string[] = [];
  const sharedMap = new Map<string, number>();
  const intern = (s: string) => {
    const existing = sharedMap.get(s);
    if (existing !== undefined) return existing;
    sharedMap.set(s, shared.length);
    shared.push(s);
    return shared.length - 1;
  };
  const sheetXmls = sheets.map((sheet) => {
    const rowsXml = sheet.rows
      .map((row, r) => {
        const cells = row
          .map((cell, c) => {
            const ref = `${colLetters(c)}${r + 1}`;
            if (typeof cell === "string") return `<c r="${ref}" t="s"><v>${intern(cell)}</v></c>`;
            if (typeof cell === "number") return `<c r="${ref}"><v>${cell}</v></c>`;
            return `<c r="${ref}" t="e"><v>${escXml(cell.error)}</v></c>`;
          })
          .join("");
        return `<row r="${r + 1}">${cells}</row>`;
      })
      .join("");
    return `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`;
  });
  const wb = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
    .map((s, i) => `<sheet name="${escXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join("")}</sheets></workbook>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join("")}</Relationships>`;
  const sst = `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${shared.length}" uniqueCount="${shared.length}">${shared
    .map((s) => `<si><t xml:space="preserve">${escXml(s)}</t></si>`)
    .join("")}</sst>`;
  const entries: Array<[string, string]> = [
    ["[Content_Types].xml", "<Types/>"],
    ["xl/workbook.xml", wb],
    ["xl/_rels/workbook.xml.rels", rels],
    ["xl/sharedStrings.xml", sst],
    ...sheetXmls.map((xml, i): [string, string] => [`xl/worksheets/sheet${i + 1}.xml`, xml]),
  ];
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const method = compress ? 8 : 0;
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name);
    const body = Buffer.from(content);
    const data = compress ? deflateRawSync(body) : body;
    const sum = crc32(body);
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0);
    loc.writeUInt16LE(20, 4);
    loc.writeUInt16LE(0x800, 6);
    loc.writeUInt16LE(method, 8);
    loc.writeUInt32LE(sum, 14);
    loc.writeUInt32LE(data.length, 18);
    loc.writeUInt32LE(body.length, 22);
    loc.writeUInt16LE(nameBuf.length, 26);
    locals.push(loc, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x800, 8);
    cen.writeUInt16LE(method, 10);
    cen.writeUInt32LE(sum, 16);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(body.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += loc.length + nameBuf.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.reduce((a, b) => a + b.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, ...central, end]));
}

export function buildTxfFile(records: readonly string[], eol: "\n" | "\r\n" = "\n", bom = false, broker = "Test Broker"): string {
  return `${bom ? "\uFEFF" : ""}${["V042", `A${broker}`, "D12/31/2025", "^", ...records, ""].join(eol)}`;
}

export function buildTxfRecord(code: number, fields: readonly string[], copy = 1, line = 1, type = "D"): string {
  return [`T${type}`, `N${code}`, `C${copy}`, `L${line}`, ...fields, "^"].join("\n");
}

export const txfMoneyLine = (cents: number, style: MoneyStyle): string =>
  style === "plain" ? `$${formatMoney(cents, "plain")}` : formatMoney(cents, style);

export function perms<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((x, i) => perms(items.filter((_, j) => j !== i)).map((rest) => [x, ...rest]));
}

export function canonicalLots(lots: readonly CapitalLot[]): string {
  return JSON.stringify(
    lots
      .map((l) => [
        l.source,
        l.description,
        l.term,
        l.covered,
        l.reportedOn1099B ?? null,
        l.proceedsCents,
        l.costBasisCents,
        l.washSaleDisallowedCents,
        l.adjustmentCents ?? null,
        l.adjustmentCode ?? null,
        form8949AdjustmentCents(l),
      ])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}

export function canonicalInts(rows: readonly Form1099Int[]): string {
  return JSON.stringify(
    rows
      .map((r) => [r.payer, r.box1InterestCents, r.box3UsTreasuryInterestCents ?? 0, r.box4FedWithheldCents ?? 0, r.box8TaxExemptInterestCents ?? 0])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}

export function canonicalDivs(rows: readonly Form1099Div[]): string {
  return JSON.stringify(
    rows
      .map((r) => [r.payer, r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents ?? 0, r.box2aCapitalGainDistCents ?? 0, r.box4FedWithheldCents ?? 0, r.box7ForeignTaxPaidCents ?? 0])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}
