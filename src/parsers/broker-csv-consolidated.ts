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

const NON_AMOUNT_METADATA_HEADERS = new Set(
  "1099div 1099int 1099b form formtype recordtype taxyear year payer payername payername1 payername2 payeraddress payercity payerstate payerzip payerzipcode payerpostalcode payercountry payerphone payertin payerein payerfedid payerfederalid payerstateid payerstateno payerstatenumber payerstateid1 payerstateid2 payerstateno1 payerstateno2 recipient recipientname recipientname1 recipientname2 recipientaddress recipientcity recipientstate recipientzip recipientzipcode recipientpostalcode recipienttin recipientssn recipientid recipientaccount recipientaccountnumber account accountid accountno accountnumber acctid acctno acctnumber tin ein ssn fedid federalid stateid stateidno stateidnumber stateidentificationno stateidentificationnumber stateid1 stateid2 stateidno1 stateidno2 state2 statecode2 box14state2 box15state2 box15stateid 15stateid box16stateid 16stateid cusip cusipno cusipnumber symbol ticker corrected void fatca fatcafilingrequirement foreigncountry foreigncountryorpossession foreigncountryoruspossession zip zipcode postalcode phone telephone".split(
    " ",
  ),
);

interface ConsolidatedCsvAccumulator {
  onRow: (row: string[], i: number) => void;
  needsCryptoRetry: () => boolean;
  finalize: () => CapitalCsvResult;
}

function moneyOrZero(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return 0;
  const parsed = parseMoneyCents(trimmed, false);
  if (parsed === null) throw new Error(`Invalid dollar amount: ${trimmed}`);
  return parsed;
}

function normalizeState(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return undefined;
  return trimmed.toUpperCase();
}

function unmappedNonZeroCents(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return null;
  try {
    const parsed = parseMoneyCents(trimmed, true);
    return parsed !== null && parsed !== 0 ? parsed : null;
  } catch {
    return null;
  }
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

function warnUnmappedColumns(
  row: readonly string[],
  activeHeaders: readonly string[],
  activeRawHeaders: readonly string[],
  mappedIndices: ReadonlySet<number>,
  formTag: "DIV" | "INT",
  label: string,
  hasMappedAmount: boolean,
  warnings: string[],
): void {
  const unmappedCols: string[] = [];
  const totalCols = Math.max(activeHeaders.length, row.length);
  for (let col = 1; col < totalCols; col++) {
    if (mappedIndices.has(col)) continue;
    const normalized = activeHeaders[col] ?? "";
    if (normalized && NON_AMOUNT_METADATA_HEADERS.has(normalized)) continue;
    if (unmappedNonZeroCents(row[col] ?? "") === null) continue;
    const colName = (activeRawHeaders[col] ?? "").trim() || normalized || `column ${col + 1}`;
    unmappedCols.push(colName);
    warnings.push(`${label}: unsupported 1099-${formTag} column "${colName}" has non-zero amount and requires review`);
  }
  if (!hasMappedAmount && unmappedCols.length > 0) {
    warnings.push(
      `${label}: skipped 1099-${formTag} row with no mapped non-zero boxes; unmapped columns (${unmappedCols.join(", ")}) require review`,
    );
  }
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
  const cols = columnsFor(row);
  return cols.description >= 0 && cols.proceeds >= 0 && cols.basis >= 0;
}

export function isConsolidated1099Row(row: string[]): boolean {
  if (row.length < 4) return false;
  const tag = normalizeHeader(row[0] ?? "");
  return (
    (tag === CONSOLIDATED_DIV_TAG && isConsolidatedHeader(row, CONSOLIDATED_DIV_TAG)) ||
    (tag === CONSOLIDATED_INT_TAG && isConsolidatedHeader(row, CONSOLIDATED_INT_TAG))
  );
}

export function isConsolidated1099Csv(rows: readonly string[][]): boolean {
  return rows.some(isConsolidated1099Row);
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
  const sectionWarnings: string[] = [];
  const lotWarnings: string[] = [];
  const warnedMissingCoverage = new Set<ActiveSection>();

  let activeKind: "div" | "int" | "b" | "other" | null = null;
  let activeHeaders: string[] = [];
  let activeRawHeaders: string[] = [];
  let bSection: ActiveSection | undefined;
  let sawNonCryptoBSection = false;
  let dialect: BrokerDialect | undefined;
  let preserveNegativeBasis = false;
  const boxTracker = createStreamBoxTracker();
  const warnedOtherSections = new Set<string>();

  const attachIdentity = (record: Form1099Int | Form1099Div, row: string[]): void => {
    const account = row[colIndex(activeHeaders, "accountnumber", "accountid", "account", "acctnumber")] ?? "";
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
    preserveNegativeBasis = dialect === "ibkr";
  };

  const onRow = (row: string[], i: number): void => {
    if (row.every((cell) => !cell)) return;
    const tag = normalizeHeader(row[0] ?? "");
    const label = rowLabel(i);

    if (tag === CONSOLIDATED_DIV_TAG && isConsolidatedHeader(row, CONSOLIDATED_DIV_TAG)) {
      activeKind = "div";
      activeRawHeaders = row;
      activeHeaders = row.map(normalizeHeader);
      return;
    }
    if (tag === CONSOLIDATED_INT_TAG && isConsolidatedHeader(row, CONSOLIDATED_INT_TAG)) {
      activeKind = "int";
      activeRawHeaders = row;
      activeHeaders = row.map(normalizeHeader);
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
        sectionWarnings.push(`${label}: unsupported ${rawTag} section ignored; enter manually if applicable`);
      }
      return;
    }

    if (activeKind === "div") {
      if (tag !== CONSOLIDATED_DIV_TAG || row.length < 4) {
        sectionWarnings.push(`${label}: skipped unrecognized row in 1099-DIV section`);
        return;
      }
      try {
        const mappedIndices = new Set<number>([0]);
        const cell = (...names: string[]) => readMappedCell(row, activeHeaders, mappedIndices, ...names);
        const box1a = moneyOrZero(cell("ordinarydiv", "totalordinarydividends"));
        const box1b = moneyOrZero(cell("qualifieddiv", "qualifieddividends"));
        const box2a = moneyOrZero(cell("totalcapgain", "capitalgaindistributions"));
        const box4 = moneyOrZero(cell("fedtaxwh", "federalincometaxwithheld"));
        const sec199a = moneyOrZero(cell("sec199a", "section199adividends"));
        const box7 = moneyOrZero(cell("fortaxpd", "foreigntaxpaid"));
        const exempt = moneyOrZero(cell("exemptintdiv", "exemptinterestdividends"));
        const box13 = moneyOrZero(cell("pabintdiv", "specifiedprivateactivitybondinterestdividends"));
        const state = normalizeState(cell("state", "state1", "statecode", "box14state", "14state"));
        const box16 = moneyOrZero(
          cell(
            "statetaxwh",
            "statetaxwithheld",
            "stateincometaxwithheld",
            "statewithholding",
            "statetaxwh1",
            "statetaxwithheld1",
            "box16statetaxwithheld",
            "16statetaxwithheld",
          ),
        );
        const hasMappedAmount = Boolean(box1a || box1b || box2a || box4 || sec199a || box7 || exempt || box13 || box16);
        if (hasMappedAmount) {
          const record = Form1099DivSchema.parse({
            id: `csv-div-${i + 1}`,
            payer: resolvePayer(row, activeHeaders, broker),
            box1aOrdinaryDividendsCents: box1a,
            box1bQualifiedDividendsCents: box1b,
            box2aCapitalGainDistCents: box2a,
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
        warnUnmappedColumns(row, activeHeaders, activeRawHeaders, mappedIndices, "DIV", label, hasMappedAmount, sectionWarnings);
      } catch (err) {
        throw new Error(`${label}: ${err instanceof Error ? err.message : "invalid 1099-DIV row"}`, { cause: err });
      }
      return;
    }

    if (activeKind === "int") {
      if (tag !== CONSOLIDATED_INT_TAG || row.length < 4) {
        sectionWarnings.push(`${label}: skipped unrecognized row in 1099-INT section`);
        return;
      }
      try {
        const mappedIndices = new Set<number>([0]);
        const cell = (...names: string[]) => readMappedCell(row, activeHeaders, mappedIndices, ...names);
        const box1 = moneyOrZero(cell("intincome", "interestincome"));
        const box2 = moneyOrZero(cell("earlywithdrawalpenalty", "earlywdpenalty"));
        const box3 = moneyOrZero(cell("intusbonds", "ustreasuryinterest"));
        const box4 = moneyOrZero(cell("fedtaxwh", "federalincometaxwithheld"));
        const box8 = moneyOrZero(cell("taxexpmtint", "taxexemptinterest"));
        const box9 = moneyOrZero(cell("pabint", "specifiedprivateactivitybondinterest"));
        const state = normalizeState(cell("state", "state1", "statecode", "box15state", "15state"));
        const box17 = moneyOrZero(
          cell(
            "statetaxwh",
            "statetaxwithheld",
            "stateincometaxwithheld",
            "statewithholding",
            "statetaxwh1",
            "statetaxwithheld1",
            "box17statetaxwithheld",
            "17statetaxwithheld",
          ),
        );
        const hasMappedAmount = Boolean(box1 || box2 || box3 || box4 || box8 || box9 || box17);
        if (hasMappedAmount) {
          const record = Form1099IntSchema.parse({
            id: `csv-int-${i + 1}`,
            payer: resolvePayer(row, activeHeaders, broker),
            box1InterestCents: box1,
            ...(box2 ? { box2EarlyWithdrawalPenaltyCents: box2 } : {}),
            box3UsTreasuryInterestCents: box3,
            box4FedWithheldCents: box4,
            box8TaxExemptInterestCents: box8,
            ...(box9 ? { box9PrivateActivityBondInterestCents: box9 } : {}),
            ...(box17 ? { box17StateWithholdingCents: box17 } : {}),
            ...(state ? { state } : {}),
          });
          form1099Ints.push(record);
          attachIdentity(record, row);
        }
        warnUnmappedColumns(row, activeHeaders, activeRawHeaders, mappedIndices, "INT", label, hasMappedAmount, sectionWarnings);
      } catch (err) {
        throw new Error(`${label}: ${err instanceof Error ? err.message : "invalid 1099-INT row"}`, { cause: err });
      }
      return;
    }

    if (activeKind === "b") {
      if (tag !== CONSOLIDATED_B_TAG) {
        sectionWarnings.push(`${label}: skipped unrecognized row in 1099-B section`);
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
        preserveNegativeBasis,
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
    if (!bSection) return { capitalLots: [], form1099Ints, form1099Divs, warnings: sectionWarnings, dialect: "robinhood" };
    return { capitalLots, form1099Ints, form1099Divs, warnings: [...sectionWarnings, ...lotWarnings], dialect };
  };

  return { onRow, needsCryptoRetry, finalize };
}
