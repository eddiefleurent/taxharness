import { sumSafeCents } from "../tax/core/money.js";
import type { CapitalAcquisition } from "../tax/core/schemas.js";
import { CapitalAdjustmentCodeSchema, type CapitalLot, CapitalLotSchema, type Form1099Div, type Form1099Int } from "../tax/core/schemas.js";
import { form8949GainLossCents } from "../tax/index.js";
import { parseMoneyCents } from "./amount.js";
import {
  type BrokerDialect,
  type CapitalColumns,
  detectBrokerDialect,
  isDigitalAssetBox,
  normalizeHeader,
  OPTIONAL_PLACEHOLDER,
  reportingBox,
} from "./broker-dialects.js";
import { detectIbkrTradeColumns, findIbkrAssetCategoryCol } from "./ibkr-cent-total.js";
import type { IncomeIdentities } from "./income-identity.js";
import type { ParserBounds, RowBudget } from "./row-limit.js";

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
    ibkrTradeCodeCol: handledIbkrTradeCodes ? -1 : tradeCodeCol,
    ibkrCodeCol,
    ibkrDiscriminatorCol: handledIbkrTradeCodes ? -1 : discriminatorCol,
    ibkrAssetCategoryCol: handledIbkrTradeCodes ? -1 : findIbkrAssetCategoryCol(normalizedHeaders),
    ibkrOrderAssetCategories: new Set(ibkrOrderAssetCategories),
  };
}

const STOCK_DIALECTS = new Set(["fidelity", "schwab", "vanguard", "robinhood", "ibkr", "etrade"]);
const MAX_LOT_TEXT_LENGTH = 500;
const ADJUSTMENT_CODE_RE = /^[A-Z](?:[ ,]*[A-Z])*$/;

export function parseAdjustmentCodeFast(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (!ADJUSTMENT_CODE_RE.test(upper)) return CapitalAdjustmentCodeSchema.parse(raw);
  if (upper.length === 1) return upper;
  return [...new Set(upper.replace(/[ ,]/g, ""))].sort().join("");
}

const isValidNonEmpty = (value: string): boolean => value.length >= 1 && value.length <= MAX_LOT_TEXT_LENGTH;
const isOptNonNegCents = (value: number | undefined): boolean => value === undefined || (Number.isSafeInteger(value) && value >= 0);

function isValidOptText(value: string | undefined): boolean {
  if (value === undefined) return true;
  if (value.length > MAX_LOT_TEXT_LENGTH) return false;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed === value;
}

export function validateCapitalLotFast(lot: CapitalLot): CapitalLot {
  if (
    isValidNonEmpty(lot.id) &&
    isValidNonEmpty(lot.broker) &&
    isValidNonEmpty(lot.description) &&
    isValidOptText(lot.symbol) &&
    isValidOptText(lot.cusip) &&
    isValidOptText(lot.accountId) &&
    isValidOptText(lot.accountType) &&
    (lot.quantity === undefined || (Number.isFinite(lot.quantity) && lot.quantity > 0)) &&
    Number.isSafeInteger(lot.proceedsCents) &&
    Number.isSafeInteger(lot.costBasisCents) &&
    isOptNonNegCents(lot.washSaleDisallowedCents) &&
    (lot.adjustmentCents === undefined || Number.isSafeInteger(lot.adjustmentCents)) &&
    (lot.adjustmentCode === undefined || ADJUSTMENT_CODE_RE.test(lot.adjustmentCode)) &&
    isOptNonNegCents(lot.box4FedWithheldCents) &&
    isOptNonNegCents(lot.box16StateWithholdingCents)
  ) {
    return lot;
  }
  return CapitalLotSchema.parse(lot);
}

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

export function cryptoProceedsWarning(rowLabel: string): string {
  return `${rowLabel}: blank proceeds. Uses $0 until you supply the sale proceeds. Verify before filing.`;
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

export function optionalMoney(raw: string, roundFractional: boolean): number | null {
  const trimmed = raw.trim();
  return !trimmed || OPTIONAL_PLACEHOLDER.test(trimmed) ? null : parseMoneyCents(trimmed, roundFractional);
}

export function washMoney(raw: string, roundFractional: boolean, genericWashColumn: boolean): number | null {
  const trimmed = raw.trim();
  if (genericWashColumn && /^(?:no|false)$/i.test(trimmed)) return null;
  return optionalMoney(trimmed, roundFractional);
}

export function cleanSymbol(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 24 || /[\s,]/.test(trimmed)) return undefined;
  return trimmed;
}

export function buildDescription(cols: CapitalColumns, cell: (index: number) => string): string {
  const primary = cell(cols.description);
  const symbol = cols.symbol >= 0 ? cell(cols.symbol) : "";
  const assetName = cols.assetName >= 0 ? cell(cols.assetName) : "";
  if (cols.has1099DaHeaders && symbol && assetName && normalizeHeader(symbol) !== normalizeHeader(assetName)) {
    if (cols.description === cols.symbol || cols.description === cols.assetName) {
      return `${symbol} - ${assetName}`;
    }
  }
  return primary || assetName || symbol || "Unknown asset";
}

export function negativeBasisMessage(rowLabel: string, normalized = false): string {
  return normalized
    ? `${rowLabel}: negative cost basis was converted to a positive value. Verify the cost basis before filing.`
    : `${rowLabel}: negative cost basis was set to $0. Verify the cost basis before filing.`;
}

export function missingCoverageWarning(rowLabel: string): string {
  return (
    `${rowLabel}: no coverage column found, so lots default to covered (basis reported to the IRS). ` +
    "Verify covered versus noncovered status before filing."
  );
}

export function missingCryptoReportingWarning(rowLabel: string, missingSymbol: boolean, missingQuantity: boolean): string {
  const missing = [...(missingSymbol ? ["symbol"] : []), ...(missingQuantity ? ["quantity"] : [])];
  const walletNote = missing.length ? ` Missing ${missing.join(" and ")}; provide symbol/quantity for wallet-basis matching.` : "";
  return (
    `${rowLabel}: no 1099-DA/1099-B reporting or coverage column found, so lots defaulted to reportedOn1099B: false (Form 8949 Box I/L). ` +
    `Confirm whether the exchange issued Form 1099-DA (Box H/K) before filing.${walletNote}`
  );
}
