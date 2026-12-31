import { type CapitalLot, type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../tax/core/schemas.js";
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
  type ConsolidatedDivColumns,
  type ConsolidatedIdentityColumns,
  type ConsolidatedIntColumns,
  cellAt,
  moneyOrZero,
  normalizeState,
  outflowOrZero,
  resolveConsolidatedDivColumns,
  resolveConsolidatedIntColumns,
  resolvePayerAt,
  sameNormalizedHeaders,
} from "./broker-csv-consolidated-cells.js";
import { cappedGainWarning, createConsolidatedWarningTracker, truncateColLabel } from "./broker-csv-consolidated-warnings.js";
import { createIbkrCsvAccumulator } from "./broker-csv-ibkr.js";
import { parseAccountIdCell } from "./broker-dialect-values.js";
import { type BrokerDialect, columnsFor, detectBrokerDialect, isSplitGainsSummary, normalizeHeader } from "./broker-dialects.js";
import { incomeIdentity } from "./income-identity.js";

const CONSOLIDATED_DIV_TAG = "1099div";
const CONSOLIDATED_INT_TAG = "1099int";
const CONSOLIDATED_B_TAG = "1099b";

interface ConsolidatedCsvAccumulator {
  onRow: (row: string[], i: number) => void;
  cryptoRetry: () => ConsolidatedRetry | undefined;
  finalize: () => CapitalCsvResult;
}

export interface ConsolidatedRetry {
  bCryptoHeaders?: ReadonlySet<number> | undefined;
  ibkrCryptoHeaders?: ReadonlySet<number> | undefined;
}

interface Consolidated1099Detector {
  onRow: (row: string[]) => boolean;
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
  let sawIbkrBHeader = false;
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
    if (normalizeHeader(row[1] ?? "") === "header") {
      if (tag === CONSOLIDATED_B_TAG) {
        sawIbkrBHeader = true;
        if (firstBHeader !== null || sawOther1099Tag) {
          detected = true;
          return true;
        }
      }
      return false;
    }
    if (tag === CONSOLIDATED_B_TAG && isConsolidatedHeader(row, CONSOLIDATED_B_TAG)) {
      const normalized = row.map(normalizeHeader);
      if (sawIbkrBHeader || sawOther1099Tag || (firstBHeader !== null && !sameNormalizedHeaders(firstBHeader, normalized))) {
        detected = true;
        return true;
      }
      if (firstBHeader === null) firstBHeader = normalized;
      return false;
    }
    if (/^1099[a-z]+$/.test(tag) && tag !== CONSOLIDATED_DIV_TAG && tag !== CONSOLIDATED_INT_TAG && tag !== CONSOLIDATED_B_TAG) {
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

export function createConsolidatedCsvAccumulator(
  broker: string,
  filename: string,
  options: CapitalRowsOptions,
  parseRow: CapitalLotRowParser,
  retry: ConsolidatedRetry = {},
  orderCategoriesByHeader?: ReadonlyMap<number, ReadonlySet<string>>,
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

  let activeKind: "div" | "int" | "b" | "ibkr" | "other" | null = null;
  let ibkr: ReturnType<typeof createIbkrCsvAccumulator> | undefined;
  let activeHeaders: string[] = [];
  let activeRawHeaders: string[] = [];
  let activeDivCols: ConsolidatedDivColumns | undefined;
  let activeIntCols: ConsolidatedIntColumns | undefined;
  let bSection: ActiveSection | undefined;
  let bHeaderIndex = -1;
  let bBoxTracker = createStreamBoxTracker();
  const bCryptoHeaders = new Set<number>();
  let firstBError: unknown;
  let dialect: BrokerDialect | undefined;
  let normalizeNegativeBasis = false;
  const warnedOtherSections = new Set<string>();

  const attachIdentity = (record: Form1099Int | Form1099Div, row: string[], cols: ConsolidatedIdentityColumns): void => {
    const account = parseAccountIdCell(cellAt(row, cols.account)) ?? "";
    const year = cellAt(row, cols.taxYear).trim();
    if (year && !/^\d{4}$/.test(year)) return;
    const identity = incomeIdentity(account, resolvePayerAt(row, cols, ""), year ? Number(year) : undefined);
    if (identity) incomeIdentities?.set(record, identity);
  };

  const activateBSection = (row: string[], headerIndex: number): void => {
    activeKind = "b";
    activeRawHeaders = row;
    activeHeaders = row.map(normalizeHeader);

    const bCols = columnsFor(row);
    if (isSplitGainsSummary(bCols)) {
      throw new Error(`${kind} contains position totals. Export the individual tax lots.`);
    }
    const defaultSource = retry.bCryptoHeaders?.has(headerIndex)
      ? "crypto"
      : inferDefaultSource(bCols, row, [], broker, filename, options.source);
    bSection = createActiveSection(row, bCols, broker, defaultSource, false, undefined, filename);
    bHeaderIndex = headerIndex;
    bBoxTracker = createStreamBoxTracker();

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
      activeDivCols = resolveConsolidatedDivColumns(activeHeaders);
      activeIntCols = undefined;
      warningTracker.resetSection();
      return;
    }
    if (tag === CONSOLIDATED_INT_TAG && isConsolidatedHeader(row, CONSOLIDATED_INT_TAG)) {
      activeKind = "int";
      activeRawHeaders = row;
      activeHeaders = row.map(normalizeHeader);
      activeIntCols = resolveConsolidatedIntColumns(activeHeaders);
      activeDivCols = undefined;
      warningTracker.resetSection();
      return;
    }
    if (tag === CONSOLIDATED_B_TAG) {
      if (normalizeHeader(row[1] ?? "") === "header") {
        ibkr ??= createIbkrCsvAccumulator(broker, filename, bOptions, parseRow, retry.ibkrCryptoHeaders, orderCategoriesByHeader);
        activeKind = "ibkr";
        ibkr.onRow(row, i);
        return;
      }
      if (isConsolidatedHeader(row, CONSOLIDATED_B_TAG)) {
        const normalized = row.map(normalizeHeader);
        if (bSection && sameNormalizedHeaders(normalized, bSection.normalizedHeaders)) {
          activeKind = "b";
          activeRawHeaders = row;
          activeHeaders = normalized;
          return;
        }
        activateBSection(row, i);
        return;
      }
      if (activeKind === "ibkr") {
        ibkr?.onRow(row, i);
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

    if (activeKind === "div" && activeDivCols) {
      if (tag !== CONSOLIDATED_DIV_TAG || row.length < 4) {
        warningTracker.push(`${label}: skipped unrecognized row in 1099-DIV section`);
        return;
      }
      try {
        const cols = activeDivCols;
        const box1a = moneyOrZero(cellAt(row, cols.box1a));
        const box1b = moneyOrZero(cellAt(row, cols.box1b));
        const box2a = moneyOrZero(cellAt(row, cols.box2a));
        const box2b = moneyOrZero(cellAt(row, cols.box2b));
        const box2d = moneyOrZero(cellAt(row, cols.box2d));
        const box3 = moneyOrZero(cellAt(row, cols.box3));
        const box4 = outflowOrZero(cellAt(row, cols.box4));
        const sec199a = moneyOrZero(cellAt(row, cols.sec199a));
        const box7 = outflowOrZero(cellAt(row, cols.box7));
        const exempt = moneyOrZero(cellAt(row, cols.exempt));
        const box13 = moneyOrZero(cellAt(row, cols.box13));
        const state = normalizeState(cellAt(row, cols.state));
        const box16 = outflowOrZero(cellAt(row, cols.box16));
        const hasMappedAmount = Boolean(
          box1a || box1b || box2a || box2b || box2d || box3 || box4 || sec199a || box7 || exempt || box13 || box16,
        );
        if (hasMappedAmount) {
          const record = Form1099DivSchema.parse({
            id: `csv-div-${i + 1}`,
            payer: resolvePayerAt(row, cols, broker),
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
          attachIdentity(record, row, cols);
          const capped = cappedGainWarning(label, box2a, box2b, box2d);
          if (capped) warningTracker.push(capped);
        }
        warningTracker.warnUnmappedColumns(row, activeHeaders, activeRawHeaders, cols.mappedIndices, "DIV", label, hasMappedAmount);
      } catch (err) {
        throw new Error(`${label}: ${err instanceof Error ? err.message : "invalid 1099-DIV row"}`, { cause: err });
      }
      return;
    }

    if (activeKind === "int" && activeIntCols) {
      if (tag !== CONSOLIDATED_INT_TAG || row.length < 4) {
        warningTracker.push(`${label}: skipped unrecognized row in 1099-INT section`);
        return;
      }
      try {
        const cols = activeIntCols;
        const box1 = moneyOrZero(cellAt(row, cols.box1));
        const box2 = outflowOrZero(cellAt(row, cols.box2));
        const box3 = moneyOrZero(cellAt(row, cols.box3));
        const box4 = outflowOrZero(cellAt(row, cols.box4));
        const box6 = outflowOrZero(cellAt(row, cols.box6));
        const box8 = moneyOrZero(cellAt(row, cols.box8));
        const box9 = moneyOrZero(cellAt(row, cols.box9));
        const state = normalizeState(cellAt(row, cols.state));
        const box17 = outflowOrZero(cellAt(row, cols.box17));
        const hasMappedAmount = Boolean(box1 || box2 || box3 || box4 || box6 || box8 || box9 || box17);
        if (hasMappedAmount) {
          const record = Form1099IntSchema.parse({
            id: `csv-int-${i + 1}`,
            payer: resolvePayerAt(row, cols, broker),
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
          attachIdentity(record, row, cols);
        }
        warningTracker.warnUnmappedColumns(row, activeHeaders, activeRawHeaders, cols.mappedIndices, "INT", label, hasMappedAmount);
      } catch (err) {
        throw new Error(`${label}: ${err instanceof Error ? err.message : "invalid 1099-INT row"}`, { cause: err });
      }
      return;
    }

    if (activeKind === "b" || activeKind === "ibkr") {
      if (tag !== CONSOLIDATED_B_TAG) {
        warningTracker.push(`${label}: skipped unrecognized row in 1099-B section`);
        return;
      }
      if (!bSection) return;
      parseTrackedCapitalRow(
        row,
        i,
        bSection,
        bBoxTracker,
        broker,
        bOptions,
        normalizeNegativeBasis,
        capitalLots,
        lotWarnings,
        warnedMissingCoverage,
        parseRow,
      );
      if (bBoxTracker.sawDaBox && bHeaderIndex >= 0) bCryptoHeaders.add(bHeaderIndex);
      firstBError ??= bBoxTracker.deferredError;
    }
  };

  const cryptoRetry = (): ConsolidatedRetry | undefined => {
    const ibkrCryptoHeaders = ibkr?.retryCryptoHeaders();
    if (!bCryptoHeaders.size && !ibkrCryptoHeaders?.size) return undefined;
    return { ...(bCryptoHeaders.size ? { bCryptoHeaders } : {}), ...(ibkrCryptoHeaders?.size ? { ibkrCryptoHeaders } : {}) };
  };

  const finalize = (): CapitalCsvResult => {
    if (firstBError !== undefined) throw firstBError;
    const ibkrResult = ibkr?.finalize();
    const warnings = warningTracker.finalize([...(bSection ? lotWarnings : []), ...(ibkrResult?.warnings ?? [])]);
    return {
      capitalLots: [...capitalLots, ...(ibkrResult?.capitalLots ?? [])],
      form1099Ints,
      form1099Divs,
      warnings,
      dialect: bSection ? dialect : (ibkrResult?.dialect ?? "robinhood"),
    };
  };

  return { onRow, cryptoRetry, finalize };
}
