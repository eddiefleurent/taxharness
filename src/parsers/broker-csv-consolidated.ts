import { type CapitalLot, type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../tax/core/schemas.js";
import { parseMoneyCents } from "./amount.js";
import {
  type ActiveSection,
  type CapitalCsvResult,
  type CapitalLotRowParser,
  type CapitalRowsOptions,
  createActiveSection,
  createStreamBoxTracker,
  inferDefaultSource,
  parseTrackedCapitalRow,
} from "./broker-csv-checks.js";
import { createConsolidatedWarningTracker, truncateColLabel } from "./broker-csv-consolidated-warnings.js";
import { ACCOUNT_ID_HEADERS } from "./broker-dialect-headers.js";
import { parseAccountIdCell } from "./broker-dialect-values.js";
import {
  type BrokerDialect,
  columnsFor,
  detectBrokerDialect,
  isSplitGainsSummary,
  normalizeHeader,
  OPTIONAL_PLACEHOLDER,
} from "./broker-dialects.js";
import { incomeIdentity } from "./income-identity.js";

const CONSOLIDATED_DIV_TAG = "1099div";
const CONSOLIDATED_INT_TAG = "1099int";
const CONSOLIDATED_B_TAG = "1099b";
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
const STATE_WH_COLS = "statetaxwh statetaxwithheld stateincometaxwithheld statewithholding statetaxwh1 statetaxwithheld1".split(" ");

interface ConsolidatedCsvAccumulator {
  onRow: (row: string[], i: number) => void;
  needsCryptoRetry: () => boolean;
  finalize: () => CapitalCsvResult;
}

interface Consolidated1099Detector {
  onRow: (row: string[]) => boolean;
}

function moneyOrZero(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return 0;
  const parsed = parseMoneyCents(trimmed, false);
  if (parsed === null) throw new Error(`Invalid dollar amount: ${trimmed}`);
  return parsed;
}

function outflowOrZero(raw: string): number {
  return Math.abs(moneyOrZero(raw));
}

function normalizeState(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return undefined;
  return trimmed.toUpperCase();
}

function colIndex(headers: readonly string[], ...names: string[]): number {
  for (const name of names) {
    const idx = headers.indexOf(name);
    if (idx >= 0) return idx;
  }
  return -1;
}

function readMappedCell(row: readonly string[], headers: readonly string[], mappedIndices: Set<number>, ...names: string[]): string {
  const idx = colIndex(headers, ...names);
  if (idx < 0) return "";
  mappedIndices.add(idx);
  return row[idx] ?? "";
}

function resolvePayer(row: readonly string[], headers: readonly string[], fallback: string): string {
  const p1 = colIndex(headers, "payername1", "payername", "payer");
  const p2 = colIndex(headers, "payername2");
  const parts = [p1 >= 0 ? (row[p1] ?? "").trim() : "", p2 >= 0 ? (row[p2] ?? "").trim() : ""].filter(Boolean);
  return parts.join(" ") || fallback;
}

function sameNormalizedHeaders(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((header, index) => header === b[index]);
}

function isConsolidatedHeader(row: string[], tag: string): boolean {
  if (row.length < 4 || normalizeHeader(row[0] ?? "") !== tag) return false;
  const normalized = row.map(normalizeHeader);
  if (tag === CONSOLIDATED_DIV_TAG) {
    return normalized.includes("ordinarydiv") || normalized.includes("totalordinarydividends");
  }
  if (tag === CONSOLIDATED_INT_TAG) {
    return normalized.includes("intincome") || normalized.includes("interestincome");
  }
  if (normalizeHeader(row[1] ?? "") === "header") return false;
  const cols = columnsFor(row);
  return cols.description >= 0 && cols.proceeds >= 0 && cols.basis >= 0;
}

export function createConsolidated1099Detector(): Consolidated1099Detector {
  let detected = false;
  let firstBHeader: string[] | null = null;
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
    if (normalizeHeader(row[1] ?? "") === "header") return false;
    if (tag === CONSOLIDATED_B_TAG && isConsolidatedHeader(row, CONSOLIDATED_B_TAG)) {
      const normalized = row.map(normalizeHeader);
      if (sawOther1099Tag || (firstBHeader !== null && !sameNormalizedHeaders(firstBHeader, normalized))) {
        detected = true;
        return true;
      }
      if (firstBHeader === null) firstBHeader = normalized;
      return false;
    }
    if (/^1099[a-z]+$/.test(tag) && tag !== CONSOLIDATED_DIV_TAG && tag !== CONSOLIDATED_INT_TAG && tag !== CONSOLIDATED_B_TAG) {
      sawOther1099Tag = true;
      if (firstBHeader !== null) {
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

export function createConsolidatedCsvAccumulator(
  broker: string,
  filename: string,
  options: CapitalRowsOptions,
  parseRow: CapitalLotRowParser,
  overrideDefaultSource?: CapitalLot["source"],
): ConsolidatedCsvAccumulator {
  const kind = options.kind ?? "CSV";
  const rowLabel = options.rowLabel ?? ((index: number) => `CSV record ${index + 1}`);
  const incomeIdentities = options.incomeIdentities;
  const bOptions: CapitalRowsOptions = {
    ...options,
    bounds: undefined,
    rowBudget: undefined,
    rowLabel: (idx) => options.rowLabel?.(idx) ?? `${kind} record ${idx + 1}`,
  };

  const form1099Ints: Form1099Int[] = [];
  const form1099Divs: Form1099Div[] = [];
  const capitalLots: CapitalLot[] = [];
  const warningTracker = createConsolidatedWarningTracker();
  const lotWarnings: string[] = [];
  const warnedMissingCoverage = new Set<ActiveSection>();

  let activeKind: "div" | "int" | "b" | "other" | null = null;
  let activeHeaders: string[] = [];
  let activeRawHeaders: string[] = [];
  let bSection: ActiveSection | undefined;
  let sawNonCryptoBSection = false;
  let dialect: BrokerDialect | undefined;
  let normalizeNegativeBasis = false;
  const boxTracker = createStreamBoxTracker();
  const warnedOtherSections = new Set<string>();

  const attachIdentity = (record: Form1099Int | Form1099Div, row: string[]): void => {
    const account = parseAccountIdCell(row[colIndex(activeHeaders, ...ACCOUNT_ID_HEADERS, "acctnumber", "account")] ?? "") ?? "";
    const year = (row[colIndex(activeHeaders, "taxyear")] ?? "").trim();
    if (year && !/^\d{4}$/.test(year)) return;
    const identity = incomeIdentity(account, resolvePayer(row, activeHeaders, ""), year ? Number(year) : undefined);
    if (identity) incomeIdentities?.set(record, identity);
  };

  const activateBSection = (row: string[]): void => {
    activeKind = "b";
    activeRawHeaders = row;
    activeHeaders = row.map(normalizeHeader);

    const bCols = columnsFor(row);
    if (isSplitGainsSummary(bCols)) {
      throw new Error(`${kind} contains position totals. Export the individual tax lots.`);
    }
    const defaultSource = overrideDefaultSource ?? inferDefaultSource(bCols, row, [], broker, filename, options.source);
    if (defaultSource !== "crypto") sawNonCryptoBSection = true;
    bSection = createActiveSection(row, bCols, broker, defaultSource);

    dialect = detectBrokerDialect(row, broker, filename);
    normalizeNegativeBasis = dialect === "ibkr";
  };

  const onRow = (row: string[], i: number): void => {
    if (row.every((cell) => !cell)) return;
    const tag = normalizeHeader(row[0] ?? "");
    const label = rowLabel(i);

    if (tag === CONSOLIDATED_DIV_TAG && isConsolidatedHeader(row, CONSOLIDATED_DIV_TAG)) {
      activeKind = "div";
      activeRawHeaders = row;
      activeHeaders = row.map(normalizeHeader);
      warningTracker.resetSection();
      return;
    }
    if (tag === CONSOLIDATED_INT_TAG && isConsolidatedHeader(row, CONSOLIDATED_INT_TAG)) {
      activeKind = "int";
      activeRawHeaders = row;
      activeHeaders = row.map(normalizeHeader);
      warningTracker.resetSection();
      return;
    }
    if (tag === CONSOLIDATED_B_TAG) {
      if (isConsolidatedHeader(row, CONSOLIDATED_B_TAG)) {
        const normalized = row.map(normalizeHeader);
        if (bSection && sameNormalizedHeaders(normalized, bSection.normalizedHeaders)) {
          activeKind = "b";
          activeRawHeaders = row;
          activeHeaders = normalized;
          return;
        }
        activateBSection(row);
        return;
      }
      if (activeKind !== "b") {
        throw new Error(`${label}: unrecognized 1099-B header or row outside a 1099-B section`);
      }
    } else if (/^1099[a-z]+$/.test(tag) && tag !== CONSOLIDATED_DIV_TAG && tag !== CONSOLIDATED_INT_TAG) {
      activeKind = "other";
      activeRawHeaders = row;
      activeHeaders = row.map(normalizeHeader);
      const rawTag = (row[0] ?? "").trim().toUpperCase();
      if (!warnedOtherSections.has(rawTag)) {
        warnedOtherSections.add(rawTag);
        warningTracker.push(`${label}: unsupported ${truncateColLabel(rawTag)} section ignored; enter manually if applicable`);
      }
      return;
    }

    if (activeKind === "div") {
      if (tag !== CONSOLIDATED_DIV_TAG || row.length < 4) {
        warningTracker.push(`${label}: skipped unrecognized row in 1099-DIV section`);
        return;
      }
      try {
        const mappedIndices = new Set<number>([0]);
        const cell = (...names: string[]) => readMappedCell(row, activeHeaders, mappedIndices, ...names);
        const box1a = moneyOrZero(cell("ordinarydiv", "totalordinarydividends"));
        const box1b = moneyOrZero(cell("qualifieddiv", "qualifieddividends"));
        const box2a = moneyOrZero(cell("totalcapgain", "capitalgaindistributions"));
        const box2b = moneyOrZero(cell(...BOX2B_COLS));
        const box2d = moneyOrZero(cell(...BOX2D_COLS));
        const box3 = moneyOrZero(cell(...BOX3_COLS));
        const box4 = outflowOrZero(cell("fedtaxwh", "federalincometaxwithheld"));
        const sec199a = moneyOrZero(cell("sec199a", "section199adividends"));
        const box7 = outflowOrZero(cell("fortaxpd", "foreigntaxpaid"));
        const exempt = moneyOrZero(cell("exemptintdiv", "exemptinterestdividends"));
        const box13 = moneyOrZero(cell("pabintdiv", "specifiedprivateactivitybondinterestdividends"));
        const state = normalizeState(cell("state", "state1", "statecode", "box14state", "14state"));
        const box16 = outflowOrZero(cell(...STATE_WH_COLS, "box16statetaxwithheld", "16statetaxwithheld"));
        const hasMappedAmount = Boolean(
          box1a || box1b || box2a || box2b || box2d || box3 || box4 || sec199a || box7 || exempt || box13 || box16,
        );
        if (hasMappedAmount) {
          const record = Form1099DivSchema.parse({
            id: `csv-div-${i + 1}`,
            payer: resolvePayer(row, activeHeaders, broker),
            box1aOrdinaryDividendsCents: box1a,
            box1bQualifiedDividendsCents: box1b,
            box2aCapitalGainDistCents: box2a,
            ...(box2b ? { box2bUnrecap1250GainCents: box2b } : {}),
            ...(box2d ? { box2dCollectiblesGainCents: box2d } : {}),
            ...(box3 ? { box3NondividendDistributionsCents: box3 } : {}),
            box4FedWithheldCents: box4,
            section199aDividendsCents: sec199a,
            box7ForeignTaxPaidCents: box7,
            exemptInterestDividendsCents: exempt,
            box13SpecifiedPrivateActivityBondInterestCents: box13,
            ...(box16 ? { box16StateWithholdingCents: box16 } : {}),
            ...(state ? { state } : {}),
          });
          form1099Divs.push(record);
          attachIdentity(record, row);
        }
        warningTracker.warnUnmappedColumns(row, activeHeaders, activeRawHeaders, mappedIndices, "DIV", label, hasMappedAmount);
      } catch (err) {
        throw new Error(`${label}: ${err instanceof Error ? err.message : "invalid 1099-DIV row"}`, { cause: err });
      }
      return;
    }

    if (activeKind === "int") {
      if (tag !== CONSOLIDATED_INT_TAG || row.length < 4) {
        warningTracker.push(`${label}: skipped unrecognized row in 1099-INT section`);
        return;
      }
      try {
        const mappedIndices = new Set<number>([0]);
        const cell = (...names: string[]) => readMappedCell(row, activeHeaders, mappedIndices, ...names);
        const box1 = moneyOrZero(cell("intincome", "interestincome"));
        const box2 = outflowOrZero(cell("earlywithdrawalpenalty", "earlywdpenalty"));
        const box3 = moneyOrZero(cell("intusbonds", "ustreasuryinterest"));
        const box4 = outflowOrZero(cell("fedtaxwh", "federalincometaxwithheld"));
        const box6 = outflowOrZero(cell("fortaxpd", "foreigntaxpaid", "box6foreigntaxpaid", "6foreigntaxpaid", "box6"));
        const box8 = moneyOrZero(cell("taxexpmtint", "taxexemptinterest"));
        const box9 = moneyOrZero(cell("pabint", "specifiedprivateactivitybondinterest"));
        const state = normalizeState(cell("state", "state1", "statecode", "box15state", "15state"));
        const box17 = outflowOrZero(cell(...STATE_WH_COLS, "box17statetaxwithheld", "17statetaxwithheld"));
        const hasMappedAmount = Boolean(box1 || box2 || box3 || box4 || box6 || box8 || box9 || box17);
        if (hasMappedAmount) {
          const record = Form1099IntSchema.parse({
            id: `csv-int-${i + 1}`,
            payer: resolvePayer(row, activeHeaders, broker),
            box1InterestCents: box1,
            ...(box2 ? { box2EarlyWithdrawalPenaltyCents: box2 } : {}),
            box3UsTreasuryInterestCents: box3,
            box4FedWithheldCents: box4,
            ...(box6 ? { box6ForeignTaxPaidCents: box6 } : {}),
            box8TaxExemptInterestCents: box8,
            ...(box9 ? { box9PrivateActivityBondInterestCents: box9 } : {}),
            ...(box17 ? { box17StateWithholdingCents: box17 } : {}),
            ...(state ? { state } : {}),
          });
          form1099Ints.push(record);
          attachIdentity(record, row);
        }
        warningTracker.warnUnmappedColumns(row, activeHeaders, activeRawHeaders, mappedIndices, "INT", label, hasMappedAmount);
      } catch (err) {
        throw new Error(`${label}: ${err instanceof Error ? err.message : "invalid 1099-INT row"}`, { cause: err });
      }
      return;
    }

    if (activeKind === "b") {
      if (tag !== CONSOLIDATED_B_TAG) {
        warningTracker.push(`${label}: skipped unrecognized row in 1099-B section`);
        return;
      }
      if (!bSection) return;
      parseTrackedCapitalRow(
        row,
        i,
        bSection,
        boxTracker,
        broker,
        bOptions,
        normalizeNegativeBasis,
        capitalLots,
        lotWarnings,
        warnedMissingCoverage,
        parseRow,
      );
    }
  };

  const needsCryptoRetry = (): boolean => Boolean(sawNonCryptoBSection && boxTracker.sawDaBox);

  const finalize = (): CapitalCsvResult => {
    if (boxTracker.deferredError !== undefined) throw boxTracker.deferredError;
    const warnings = warningTracker.finalize(bSection ? lotWarnings : undefined);
    if (!bSection) return { capitalLots: [], form1099Ints, form1099Divs, warnings, dialect: "robinhood" };
    return { capitalLots, form1099Ints, form1099Divs, warnings, dialect };
  };

  return { onRow, needsCryptoRetry, finalize };
}
