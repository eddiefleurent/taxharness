import { sumSafeCents } from "../tax/core/money.js";
import type { CapitalAcquisition, CapitalLot, Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { form8949GainLossCents } from "../tax/index.js";
import {
  type BrokerDialect,
  type CapitalColumns,
  detectBrokerDialect,
  isDigitalAssetBox,
  normalizeHeader,
  reportingBox,
} from "./broker-dialects.js";
import { detectIbkrTradeColumns, findIbkrAssetCategoryCol } from "./ibkr-cent-total.js";
import type { IncomeIdentities } from "./income-identity.js";
import type { ParserBounds, RowBudget } from "./row-limit.js";

export {
  buildDescription,
  cleanSymbol,
  cryptoProceedsWarning,
  invalidBox14StateWarning,
  marketDiscountWarning,
  missingCoverageWarning,
  missingCryptoReportingWarning,
  negativeBasisMessage,
  optionalMoney,
  parseAdjustmentCodeFast,
  validateCapitalLotFast,
  washMoney,
} from "./broker-csv-lot-validation.js";

export interface CapitalCsvResult {
  capitalLots: CapitalLot[];
  capitalAcquisitions?: CapitalAcquisition[];
  form1099Ints?: Form1099Int[];
  form1099Divs?: Form1099Div[];
  warnings: string[];
  dialect?: BrokerDialect;
}

export interface CapitalRowsOptions {
  incomeIdentities?: IncomeIdentities;
  rowLabel?: (rowIndex: number) => string;
  lotId?: (source: "1099-b" | "crypto", rowIndex: number) => string;
  kind?: string;
  source?: CapitalLot["source"];
  bounds?: Partial<ParserBounds>;
  rowBudget?: RowBudget;
}

export interface ActiveSection {
  headers: string[];
  normalizedHeaders: string[];
  cols: CapitalColumns;
  isGenericWash: boolean;
  brokerSlug: string;
  filename: string;
  defaultSource: CapitalLot["source"];
  isIbkrTradeLedger: boolean;
  isTagged1099Da?: boolean;
  ibkrTradeCodeCol: number;
  ibkrCodeCol: number;
  ibkrDiscriminatorCol: number;
  ibkrAssetCategoryCol: number;
  ibkrOrderAssetCategories: Set<string>;
}

export type CapitalLotRowParser = (
  row: string[],
  i: number,
  active: ActiveSection,
  broker: string,
  options: CapitalRowsOptions,
  normalizeNegativeBasis: boolean,
  capitalLots: CapitalLot[],
  warnings: string[],
  warnedMissingCoverage: Set<ActiveSection>,
) => void;

export interface StreamBoxTracker {
  sawDaBox: boolean;
  deferredError: unknown;
}

export function createStreamBoxTracker(): StreamBoxTracker {
  return { sawDaBox: false, deferredError: undefined };
}

export function parseTrackedCapitalRow(
  row: string[],
  rowIndex: number,
  section: ActiveSection,
  tracker: StreamBoxTracker,
  broker: string,
  options: CapitalRowsOptions,
  normalizeNegativeBasis: boolean,
  capitalLots: CapitalLot[],
  warnings: string[],
  warnedMissingCoverage: Set<ActiveSection>,
  parseRow: CapitalLotRowParser,
): void {
  const boxIdx = section.cols.box;

  if (boxIdx >= 0 && options.source === undefined && section.defaultSource !== "crypto") {
    const parsedBox = reportingBox(row[boxIdx] ?? "");
    if (parsedBox !== undefined && isDigitalAssetBox(parsedBox)) tracker.sawDaBox = true;
  }
  if (tracker.deferredError !== undefined) return;
  try {
    parseRow(row, rowIndex, section, broker, options, normalizeNegativeBasis, capitalLots, warnings, warnedMissingCoverage);
  } catch (error) {
    tracker.deferredError = error;
  }
}

export function createActiveSection(
  headers: string[],
  cols: CapitalColumns,
  broker: string,
  defaultSource: CapitalLot["source"],
  handledIbkrTradeCodes = false,
  ibkrOrderAssetCategories?: ReadonlySet<string>,
  filename = "",
): ActiveSection {
  const normalizedHeaders = headers.map(normalizeHeader);
  const { isIbkrTradeLedger, tradeCodeCol, ibkrCodeCol, discriminatorCol } = detectIbkrTradeColumns(headers, normalizedHeaders, cols);
  return {
    headers,
    normalizedHeaders,
    cols,
    isGenericWash: cols.wash >= 0 && normalizedHeaders[cols.wash] === "washsale",
    brokerSlug: broker.toLowerCase().replace(/\W+/g, "-"),
    filename,
    defaultSource,
    isIbkrTradeLedger,
    isTagged1099Da: normalizedHeaders[0] === "1099da",
    ibkrTradeCodeCol: handledIbkrTradeCodes ? -1 : tradeCodeCol,
    ibkrCodeCol,
    ibkrDiscriminatorCol: handledIbkrTradeCodes ? -1 : discriminatorCol,
    ibkrAssetCategoryCol: handledIbkrTradeCodes ? -1 : findIbkrAssetCategoryCol(normalizedHeaders),
    ibkrOrderAssetCategories: new Set(ibkrOrderAssetCategories),
  };
}

export const STOCK_DIALECTS = new Set(["fidelity", "schwab", "vanguard", "robinhood", "ibkr", "etrade"]);

export function inferDefaultSource(
  cols: CapitalColumns,
  headers: string[],
  dataRows: readonly (readonly string[])[],
  broker: string,
  filename: string,
  explicitSource: CapitalLot["source"] | undefined,
  startIndex = 0,
): CapitalLot["source"] {
  if (explicitSource) return explicitSource;
  let hasDaBox = false;
  let has1099BBox = false;
  if (cols.box >= 0) {
    for (let i = startIndex; i < dataRows.length; i++) {
      const b = reportingBox(dataRows[i]?.[cols.box] ?? "");
      if (b === undefined) continue;
      if (isDigitalAssetBox(b)) hasDaBox = true;
      else has1099BBox = true;
      if (hasDaBox && has1099BBox) break;
    }
  }
  const brokerageColumns = !cols.has1099DaHeaders && !hasDaBox && (cols.box >= 0 || cols.covered >= 0 || cols.noncovered >= 0);
  const nameHint = /\b(coinbase|kraken|cointracker|koinly|crypto|gemini|btc|eth|1099[\s-]?da)\b/i.test(
    `${filename} ${broker}`.replace(/_/g, " "),
  );
  const stockLayout = STOCK_DIALECTS.has(detectBrokerDialect(headers, broker, filename));
  const hint = nameHint || (cols.crypto && !stockLayout);
  return cols.has1099DaHeaders || hasDaBox || (!brokerageColumns && !has1099BBox && hint) ? "crypto" : "1099-b";
}

const gainDifference = (proceeds: number, basis: number, adjustments: readonly number[], gain: number): number =>
  Math.min(...adjustments.map((adjustment) => Math.abs(gain - form8949GainLossCents(proceeds, basis, adjustment))));

export function acceptedAdjustments(
  adjustmentCents: number | null,
  wash: number,
  hasAdjustmentColumn: boolean,
  adjustmentCode?: string,
): number[] {
  if (adjustmentCents !== null) {
    if (wash > 0 && !adjustmentCode?.includes("W")) {
      return [sumSafeCents([adjustmentCents, wash]), adjustmentCents];
    }
    return [adjustmentCents];
  }
  return hasAdjustmentColumn || wash === 0 ? [wash] : [wash, 0];
}

export function brokerIncludedWashInAdjustment(
  proceeds: number,
  basis: number | null,
  adjustmentCents: number | null,
  wash: number,
  gain: number | null,
  adjustmentCode: string | undefined,
  crypto: boolean,
  gainToleranceCents = 0,
): boolean {
  if (basis === null || gain === null || adjustmentCents === null || adjustmentCents === 0 || wash <= 0) return false;
  if (adjustmentCode?.includes("W")) return false;
  const rawDiff = Math.abs(gain - form8949GainLossCents(proceeds, basis, adjustmentCents));
  const combinedDiff = Math.abs(gain - form8949GainLossCents(proceeds, basis, sumSafeCents([adjustmentCents, wash])));
  return rawDiff < combinedDiff && rawDiff <= (crypto ? 1 : gainToleranceCents);
}

export function resolveProceedsWithFee(
  proceeds: number,
  basis: number | null,
  feeAbs: number,
  proceedsIsNet: boolean,
  gain: number | null,
  adjustments: readonly number[],
  strictGainCheck: boolean,
  gainToleranceCents = 0,
): number {
  const comparable = basis !== null && gain !== null;
  const diff = (p: number) => (comparable ? gainDifference(p, basis, adjustments, gain) : 0);
  const mismatch = () => new Error("Gain differs from proceeds minus cost plus adjustment");
  const verify = (p: number) => {
    if (strictGainCheck && diff(p) > gainToleranceCents) throw mismatch();
    return p;
  };
  if (feeAbs <= 0 || proceedsIsNet) return verify(proceeds);
  const netProceeds = sumSafeCents([proceeds, -feeAbs]);
  if (!comparable) return netProceeds;
  const rawDiff = diff(proceeds);
  const netDiff = diff(netProceeds);
  if (rawDiff === 0) return proceeds;
  if (netDiff === 0) return netProceeds;
  if (gainToleranceCents > 0) {
    if (netDiff <= gainToleranceCents && netDiff <= rawDiff) return netProceeds;
    if (rawDiff <= gainToleranceCents && rawDiff < netDiff) return proceeds;
  }
  if (strictGainCheck) throw mismatch();
  if (rawDiff <= 1 && netDiff > rawDiff) return proceeds;
  if (netDiff <= 1 && rawDiff > netDiff) return netProceeds;
  return netProceeds;
}

export function cryptoGainWarning(
  rowLabel: string,
  proceeds: number,
  basis: number | null,
  adjustments: readonly number[],
  gain: number | null,
): string | null {
  if (basis === null || gain === null || gainDifference(proceeds, basis, adjustments, gain) <= 1) return null;
  return `${rowLabel}: the gain column differs from proceeds minus cost basis. Verify the amounts before filing.`;
}

function matchesStandardGain(
  rawProceeds: number,
  basis: number,
  feeAbs: number,
  proceedsIsNet: boolean,
  gain: number,
  adjustments: readonly number[],
  gainToleranceCents = 0,
): boolean {
  if (gainDifference(rawProceeds, basis, adjustments, gain) <= gainToleranceCents) return true;
  return (
    feeAbs > 0 && !proceedsIsNet && gainDifference(sumSafeCents([rawProceeds, -feeAbs]), basis, adjustments, gain) <= gainToleranceCents
  );
}

export function resolveIbkrShortCover(
  rowLabel: string,
  rawProceeds: number,
  parsedBasis: number,
  feeAbs: number,
  proceedsIsNet: boolean,
  gain: number | null,
  adjustments: readonly number[],
  isIbkrTradeLedger: boolean,
  gainToleranceCents = 0,
): { proceeds: number; basis: number; warning?: string } | null {
  if (rawProceeds > 0) return null;
  if (gain !== null && matchesStandardGain(rawProceeds, parsedBasis, feeAbs, proceedsIsNet, gain, adjustments, gainToleranceCents)) {
    return null;
  }
  const proceeds = parsedBasis;
  const basisNoFee = Math.abs(rawProceeds);
  const basisWithFee = sumSafeCents([basisNoFee, feeAbs]);
  const primaryBasis = feeAbs > 0 && !proceedsIsNet ? basisWithFee : basisNoFee;
  const secondaryBasis = feeAbs > 0 && !proceedsIsNet ? basisNoFee : basisWithFee;

  if (gain !== null) {
    const primaryDiff = gainDifference(proceeds, primaryBasis, adjustments, gain);
    const secondaryDiff = feeAbs > 0 ? gainDifference(proceeds, secondaryBasis, adjustments, gain) : Number.POSITIVE_INFINITY;
    if (primaryDiff === 0) return { proceeds, basis: primaryBasis };
    if (secondaryDiff === 0) return { proceeds, basis: secondaryBasis };
    if (gainToleranceCents > 0) {
      if (primaryDiff <= gainToleranceCents && primaryDiff <= secondaryDiff) return { proceeds, basis: primaryBasis };
      if (secondaryDiff <= gainToleranceCents && secondaryDiff < primaryDiff) return { proceeds, basis: secondaryBasis };
    }
    if (!isIbkrTradeLedger || rawProceeds === 0) return null;
    return {
      proceeds,
      basis: primaryBasis,
      warning: `${rowLabel}: short-cover gain differs from proceeds minus cost basis. Verify the amounts before filing.`,
    };
  }

  if (!isIbkrTradeLedger || rawProceeds === 0) return null;
  return { proceeds, basis: primaryBasis };
}

export function allowsSubCentLots(section: ActiveSection, normalizeNegativeBasis: boolean, isDigitalContext = false): boolean {
  return isDigitalContext || section.defaultSource === "crypto" || (normalizeNegativeBasis && section.isIbkrTradeLedger);
}
