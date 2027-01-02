import { CapitalAdjustmentCodeSchema, type CapitalLot, CapitalLotSchema } from "../tax/core/schemas.js";
import { parseMoneyCents } from "./amount.js";
import { type CapitalColumns, normalizeHeader, OPTIONAL_PLACEHOLDER } from "./broker-dialects.js";

const MAX_LOT_TEXT_LENGTH = 500;
const ADJUSTMENT_CODE_RE = /^[A-Z](?:[ ,]*[A-Z])*$/;
const MAX_ADDITIONAL_STATES = 4;

export function parseAdjustmentCodeFast(raw: string): string {
  const upper = raw.trim().toUpperCase();
  if (!ADJUSTMENT_CODE_RE.test(upper)) return CapitalAdjustmentCodeSchema.parse(raw);
  if (upper.length === 1) return upper;
  return [...new Set(upper.replace(/[ ,]/g, ""))].sort().join("");
}

function isValidNonEmpty(value: string): boolean {
  return value.length >= 1 && value.length <= MAX_LOT_TEXT_LENGTH;
}

function isOptNonNegCents(value: number | undefined): boolean {
  return value === undefined || (Number.isSafeInteger(value) && value >= 0);
}

function isValidOptText(value: string | undefined): boolean {
  if (value === undefined) return true;
  if (value.length > MAX_LOT_TEXT_LENGTH) return false;
  const trimmed = value.trim();
  return trimmed.length >= 1 && trimmed === value;
}

function isValidAdditionalStates(rows: CapitalLot["additionalStates"]): boolean {
  if (rows === undefined) return true;
  if (rows.length > MAX_ADDITIONAL_STATES) return false;
  return rows.every((row) => isOptNonNegCents(row.withheldCents) && isOptNonNegCents(row.incomeCents));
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
    isOptNonNegCents(lot.box16StateWithholdingCents) &&
    isValidAdditionalStates(lot.additionalStates)
  ) {
    return lot;
  }
  return CapitalLotSchema.parse(lot);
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

export function cryptoProceedsWarning(rowLabel: string): string {
  return `${rowLabel}: blank proceeds. Uses $0 until you supply the sale proceeds. Verify before filing.`;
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

export function invalidBox14StateWarning(rowLabel: string, state: string | undefined, secondary = false): string {
  const prefix = secondary ? "second Box 16 state tax withheld" : "Box 16 state tax withheld";
  if (!state) {
    return `${rowLabel}: ${prefix} without a Box 14 state code; specify a 2-letter state code to credit it.`;
  }
  return `${rowLabel}: ${prefix} has invalid Box 14 state code "${state}"; specify a 2-letter state code to credit it.`;
}

export function marketDiscountWarning(rowLabel: string, marketDiscountCents: number): string {
  const dollars = (marketDiscountCents / 100).toFixed(2);
  return `${rowLabel}: Box 1f accrued market discount ($${dollars}) applied as Form 8949 code D adjustment; confirm it is also reported as ordinary interest income (Schedule B / Form 1099-INT).`;
}
