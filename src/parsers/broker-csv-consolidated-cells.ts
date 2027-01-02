import { parseMoneyCents } from "./amount.js";
import { ACCOUNT_ID_HEADERS } from "./broker-dialect-headers.js";
import { columnsFor, normalizeHeader, OPTIONAL_PLACEHOLDER } from "./broker-dialects.js";

export const CONSOLIDATED_DIV_TAG = "1099div";
export const CONSOLIDATED_INT_TAG = "1099int";
export const CONSOLIDATED_B_TAG = "1099b";
export const CONSOLIDATED_DA_TAG = "1099da";

const BOX2B_COLS =
  "unrecapsec1250gain unrecap1250gain unrecap1250 unrecapturedsec1250gain unrecapturedsection1250gain box2bunrecapsec1250gain box2bunrecapturedsection1250gain 2bunrecapsec1250gain 2bunrecapturedsection1250gain box2b".split(
    " ",
  );
const BOX2D_COLS =
  "collectibles28 collectibles28gain collectiblesgain collectibles 28rategain box2dcollectiblesgain box2dcollectibles28gain 2dcollectiblesgain 2dcollectibles28gain box2d".split(
    " ",
  );
const BOX3_COLS =
  "nondividenddist nondividenddistributions nondivdist returnofcapital box3nondividenddistributions 3nondividenddistributions box3".split(
    " ",
  );
const INT_BOX3_COLS =
  "intusbonds ustreasuryinterest ussavingsbondsandtreasuryinterest ussavingsbondstreasuryinterest interestonussavingsbondsandtreasuryobligations interestonussavingsbondsandtreasobligations interestonussavingsbondstreasuryobligations interestonussavingsbondstreasobligations ussavingsbondsandtreasuryobligations ussavingsbondsandtreasobligations ussavingsbondstreasuryobligations savingsbondsandtreasuryinterest savingsbondsandtreasuryobligations ustreasuryobligations treasuryinterest treasuryobligations box3ussavingsbondsandtreasuryinterest 3ussavingsbondsandtreasuryinterest box3ussavingsbondstreasuryinterest 3ussavingsbondstreasuryinterest box3interestonussavingsbondsandtreasuryobligations 3interestonussavingsbondsandtreasuryobligations box3interestonussavingsbondsandtreasobligations 3interestonussavingsbondsandtreasobligations box3interestonussavingsbondstreasuryobligations 3interestonussavingsbondstreasuryobligations box3ussavingsbondsandtreasuryobligations 3ussavingsbondsandtreasuryobligations box3ustreasuryinterest 3ustreasuryinterest box3ustreasuryobligations 3ustreasuryobligations box3treasuryinterest 3treasuryinterest box3intusbonds 3intusbonds box3".split(
    " ",
  );
const STATE_WH_COLS = "statetaxwh statetaxwithheld stateincometaxwithheld statewithholding statetaxwh1 statetaxwithheld1".split(" ");
const DIV_STATE_WH_COLS = [...STATE_WH_COLS, "box16statetaxwithheld", "16statetaxwithheld"];
const INT_STATE_WH_COLS = [...STATE_WH_COLS, "box17statetaxwithheld", "17statetaxwithheld"];
const ACCOUNT_COLS = [...ACCOUNT_ID_HEADERS, "acctnumber", "account"];

export interface ConsolidatedIdentityColumns {
  payer1: number;
  payer2: number;
  account: number;
  taxYear: number;
  mappedIndices: ReadonlySet<number>;
}

export interface ConsolidatedDivColumns extends ConsolidatedIdentityColumns {
  box1a: number;
  box1b: number;
  box2a: number;
  box2b: number;
  box2d: number;
  box3: number;
  box4: number;
  sec199a: number;
  box7: number;
  exempt: number;
  box13: number;
  state: number;
  box16: number;
}

export interface ConsolidatedIntColumns extends ConsolidatedIdentityColumns {
  box1: number;
  box2: number;
  box3: number;
  box4: number;
  box6: number;
  box8: number;
  box9: number;
  state: number;
  box17: number;
}

export function moneyOrZero(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return 0;
  const parsed = parseMoneyCents(trimmed, false);
  if (parsed === null) throw new Error(`Invalid dollar amount: ${trimmed}`);
  return parsed;
}

export function outflowOrZero(raw: string): number {
  return Math.abs(moneyOrZero(raw));
}

export function normalizeState(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return undefined;
  return trimmed.toUpperCase();
}

function indexHeaderColumns(headers: readonly string[]): Map<string, number> {
  const index = new Map<string, number>();
  for (let col = 0; col < headers.length; col++) {
    const name = headers[col] ?? "";
    if (name && !index.has(name)) index.set(name, col);
  }
  return index;
}

function firstHeaderIndex(headerIndex: ReadonlyMap<string, number>, names: readonly string[]): number {
  for (const name of names) {
    const idx = headerIndex.get(name);
    if (idx !== undefined) return idx;
  }
  return -1;
}

function resolveMappedIndex(headerIndex: ReadonlyMap<string, number>, mappedIndices: Set<number>, names: readonly string[]): number {
  const idx = firstHeaderIndex(headerIndex, names);
  if (idx >= 0) mappedIndices.add(idx);
  return idx;
}

function resolveIdentityColumns(headerIndex: ReadonlyMap<string, number>, mappedIndices: ReadonlySet<number>): ConsolidatedIdentityColumns {
  return {
    payer1: firstHeaderIndex(headerIndex, ["payername1", "payername", "payer"]),
    payer2: firstHeaderIndex(headerIndex, ["payername2"]),
    account: firstHeaderIndex(headerIndex, ACCOUNT_COLS),
    taxYear: firstHeaderIndex(headerIndex, ["taxyear"]),
    mappedIndices,
  };
}

export function resolveConsolidatedDivColumns(headers: readonly string[], tagged = true): ConsolidatedDivColumns {
  const headerIndex = indexHeaderColumns(headers);
  const mappedIndices = tagged ? new Set<number>([0]) : new Set<number>();
  const mapCol = (...names: string[]) => resolveMappedIndex(headerIndex, mappedIndices, names);
  return {
    ...resolveIdentityColumns(headerIndex, mappedIndices),
    box1a: mapCol(
      "ordinarydiv",
      "ordinarydividends",
      "totalordinarydividends",
      "1aordinarydividends",
      "box1aordinarydividends",
      "1atotalordinarydividends",
      "box1atotalordinarydividends",
    ),
    box1b: mapCol("qualifieddiv", "qualifieddividends", "1bqualifieddividends", "box1bqualifieddividends"),
    box2a: mapCol("totalcapgain", "capitalgaindistributions"),
    box2b: resolveMappedIndex(headerIndex, mappedIndices, BOX2B_COLS),
    box2d: resolveMappedIndex(headerIndex, mappedIndices, BOX2D_COLS),
    box3: resolveMappedIndex(headerIndex, mappedIndices, BOX3_COLS),
    box4: mapCol("fedtaxwh", "federalincometaxwithheld"),
    sec199a: mapCol("sec199a", "section199adividends"),
    box7: mapCol("fortaxpd", "foreigntaxpaid"),
    exempt: mapCol("exemptintdiv", "exemptinterestdividends"),
    box13: mapCol("pabintdiv", "specifiedprivateactivitybondinterestdividends"),
    state: mapCol("state", "state1", "statecode", "box14state", "14state"),
    box16: resolveMappedIndex(headerIndex, mappedIndices, DIV_STATE_WH_COLS),
  };
}

export function resolveConsolidatedIntColumns(headers: readonly string[], tagged = true): ConsolidatedIntColumns {
  const headerIndex = indexHeaderColumns(headers);
  const mappedIndices = tagged ? new Set<number>([0]) : new Set<number>();
  const mapCol = (...names: string[]) => resolveMappedIndex(headerIndex, mappedIndices, names);
  return {
    ...resolveIdentityColumns(headerIndex, mappedIndices),
    box1: mapCol("intincome", "interestincome", "taxableinterest", "1interestincome", "box1interestincome"),
    box2: mapCol("earlywithdrawalpenalty", "earlywdpenalty"),
    box3: resolveMappedIndex(headerIndex, mappedIndices, INT_BOX3_COLS),
    box4: mapCol("fedtaxwh", "federalincometaxwithheld"),
    box6: mapCol("fortaxpd", "foreigntaxpaid", "box6foreigntaxpaid", "6foreigntaxpaid", "box6"),
    box8: mapCol("taxexpmtint", "taxexemptinterest"),
    box9: mapCol("pabint", "specifiedprivateactivitybondinterest"),
    state: mapCol("state", "state1", "statecode", "box15state", "15state"),
    box17: resolveMappedIndex(headerIndex, mappedIndices, INT_STATE_WH_COLS),
  };
}

export function cellAt(row: readonly string[], idx: number): string {
  return idx >= 0 ? (row[idx] ?? "") : "";
}

export function resolvePayerAt(row: readonly string[], cols: ConsolidatedIdentityColumns, fallback: string): string {
  const p1 = cols.payer1 >= 0 ? (row[cols.payer1] ?? "").trim() : "";
  const p2 = cols.payer2 >= 0 ? (row[cols.payer2] ?? "").trim() : "";
  if (p1 && p2) return `${p1} ${p2}`;
  return p1 || p2 || fallback;
}

export function sameNormalizedHeaders(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((header, index) => header === b[index]);
}

interface Consolidated1099Detector {
  onRow: (row: string[]) => boolean;
}

export function isConsolidatedHeader(row: string[], tag: string): boolean {
  if (row.length < 4 || normalizeHeader(row[0] ?? "") !== tag) return false;
  const normalized = row.map(normalizeHeader);
  if (tag === CONSOLIDATED_DIV_TAG) {
    return normalized.includes("ordinarydiv") || normalized.includes("totalordinarydividends");
  }
  if (tag === CONSOLIDATED_INT_TAG) {
    return normalized.includes("intincome") || normalized.includes("interestincome");
  }
  if (tag === CONSOLIDATED_DA_TAG) {
    if (normalizeHeader(row[1] ?? "") === "header") return false;
    const cols = columnsFor(row);
    return cols.description >= 0 && cols.proceeds >= 0;
  }
  if (normalizeHeader(row[1] ?? "") === "header") return false;
  const cols = columnsFor(row);
  return cols.description >= 0 && cols.proceeds >= 0 && cols.basis >= 0;
}

export function createConsolidated1099Detector(): Consolidated1099Detector {
  let detected = false;
  let firstBHeader: string[] | null = null;
  let sawIbkrBHeader = false;
  let sawIbkrDaHeader = false;
  let sawOther1099Tag = false;

  const onRow = (row: string[]): boolean => {
    if (detected) return true;
    const tag = normalizeHeader(row[0] ?? "");
    if (!tag) return false;
    if (tag === CONSOLIDATED_DIV_TAG && isConsolidatedHeader(row, CONSOLIDATED_DIV_TAG)) {
      detected = true;
      return true;
    }
    if (tag === CONSOLIDATED_INT_TAG && isConsolidatedHeader(row, CONSOLIDATED_INT_TAG)) {
      detected = true;
      return true;
    }
    if (tag === CONSOLIDATED_DA_TAG && isConsolidatedHeader(row, CONSOLIDATED_DA_TAG)) {
      detected = true;
      return true;
    }
    if (normalizeHeader(row[1] ?? "") === "header") {
      if (tag === CONSOLIDATED_B_TAG || tag === CONSOLIDATED_DA_TAG) {
        if (tag === CONSOLIDATED_B_TAG) sawIbkrBHeader = true;
        else sawIbkrDaHeader = true;
        if (firstBHeader !== null || sawOther1099Tag) {
          detected = true;
          return true;
        }
      }
      return false;
    }
    if (tag === CONSOLIDATED_B_TAG && isConsolidatedHeader(row, CONSOLIDATED_B_TAG)) {
      const normalized = row.map(normalizeHeader);
      if (
        sawIbkrBHeader ||
        sawIbkrDaHeader ||
        sawOther1099Tag ||
        (firstBHeader !== null && !sameNormalizedHeaders(firstBHeader, normalized))
      ) {
        detected = true;
        return true;
      }
      if (firstBHeader === null) firstBHeader = normalized;
      return false;
    }
    if (
      /^1099[a-z]+$/.test(tag) &&
      tag !== CONSOLIDATED_DIV_TAG &&
      tag !== CONSOLIDATED_INT_TAG &&
      tag !== CONSOLIDATED_B_TAG &&
      !(tag === CONSOLIDATED_DA_TAG && sawIbkrDaHeader)
    ) {
      sawOther1099Tag = true;
      if (firstBHeader !== null || sawIbkrBHeader) {
        detected = true;
        return true;
      }
    }
    return false;
  };

  return { onRow };
}

export function isConsolidated1099Csv(rows: readonly string[][]): boolean {
  const detector = createConsolidated1099Detector();
  return rows.some((row) => detector.onRow(row));
}
