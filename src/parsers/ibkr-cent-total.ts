import { sumSafeCents } from "../tax/core/money.js";
import { parseMoneyCents } from "./amount.js";
import { type CapitalColumns, isTotalOrSummaryRow, normalizeHeader, OPTIONAL_PLACEHOLDER } from "./broker-dialects.js";

const IBKR_TRADE_LEDGER_HEADERS = new Set([
  "datadiscriminator",
  "opencloseindicator",
  "openclose",
  "tprice",
  "cprice",
  "tradeprice",
  "mtmpl",
  "mtminusd",
  "ibcommission",
  "fifopnlrealized",
]);

export function detectIbkrTradeColumns(
  headers: readonly string[],
  normalizedHeaders: readonly string[],
  cols: CapitalColumns,
): { isIbkrTradeLedger: boolean; tradeCodeCol: number; ibkrCodeCol: number; discriminatorCol: number } {
  const discriminatorCol = normalizedHeaders.indexOf("datadiscriminator");
  const openCloseCol = normalizedHeaders.findIndex((h) => h === "opencloseindicator" || h === "openclose");
  const isIbkrTradeLedger =
    normalizedHeaders.some((h) => IBKR_TRADE_LEDGER_HEADERS.has(h)) ||
    (normalizedHeaders.includes("datetime") &&
      normalizedHeaders.includes("code") &&
      cols.acquired < 0 &&
      cols.adjustment < 0 &&
      cols.box < 0 &&
      cols.covered < 0 &&
      cols.noncovered < 0);
  const ibkrCodeCol = isIbkrTradeLedger && cols.codes >= 0 && normalizeHeader(headers[cols.codes] ?? "") === "code" ? cols.codes : -1;
  const tradeCodeCol = openCloseCol >= 0 ? openCloseCol : ibkrCodeCol;
  return { isIbkrTradeLedger, tradeCodeCol, ibkrCodeCol, discriminatorCol };
}

export function readIbkrTradeCode(row: readonly string[], primaryCol: number, secondaryCol: number): string {
  const first = primaryCol >= 0 ? (row[primaryCol] ?? "").trim() : "";
  const second = secondaryCol >= 0 && secondaryCol !== primaryCol ? (row[secondaryCol] ?? "").trim() : "";
  return first && second ? `${first};${second}` : first || second;
}

export class CentTotal {
  length = 0;
  value = 0;
  private low = 0;
  private high = 0;

  push(amount: number): void {
    this.value = sumSafeCents([this.value, amount]);
    this.low = Math.min(this.low, this.value);
    this.high = Math.max(this.high, this.value);
    this.length++;
  }

  after(base: number): number {
    sumSafeCents([base, this.low]);
    sumSafeCents([base, this.high]);
    return sumSafeCents([base, this.value]);
  }
}

export type SkippedTracker = { label: string; count: number };
export type NonUsdTracker = { sectionName: string; currencies: Set<string>; count: number };

export function recordSkipped(map: Map<string, SkippedTracker>, key: string, label: string): void {
  const existing = map.get(key);
  if (existing) existing.count += 1;
  else map.set(key, { label, count: 1 });
}

export function recordNonUsd(skippedNonUsd: Map<string, NonUsdTracker>, secKey: string, sectionName: string, currencyUpper: string): void {
  const existing = skippedNonUsd.get(secKey);
  if (existing) {
    existing.count += 1;
    existing.currencies.add(currencyUpper);
  } else skippedNonUsd.set(secKey, { sectionName, currencies: new Set([currencyUpper]), count: 1 });
}

export function appendIbkrSkipWarnings(
  sectionWarnings: string[],
  skippedUnsupported: ReadonlyMap<string, SkippedTracker>,
  skippedOpening: ReadonlyMap<string, SkippedTracker>,
  skippedOptionAction: ReadonlyMap<string, SkippedTracker>,
  skippedNonUsd: ReadonlyMap<string, NonUsdTracker>,
  negativeInterestCount: number,
): void {
  for (const tracker of skippedUnsupported.values()) {
    sectionWarnings.push(`${tracker.label}: skipped ${tracker.count} data row(s); review and enter manually if applicable.`);
  }
  for (const tracker of skippedOpening.values()) {
    sectionWarnings.push(
      `IBKR "${tracker.label}" section: skipped ${tracker.count} opening trade row(s) (Code=O; non-taxable acquisitions/short opens).`,
    );
  }
  for (const tracker of skippedOptionAction.values()) {
    sectionWarnings.push(
      `IBKR "${tracker.label}" section: skipped ${tracker.count} option assignment/exercise row(s) (Code=A/Ex with $0 proceeds and $0 realized P/L; premium is reflected in underlying stock basis/proceeds).`,
    );
  }
  for (const tracker of skippedNonUsd.values()) {
    const currencyList = [...tracker.currencies].sort((a, b) => a.localeCompare(b)).join(", ");
    sectionWarnings.push(
      `IBKR "${tracker.sectionName}" section: skipped ${tracker.count} non-USD (${currencyList}) data row(s); convert foreign-currency amounts to USD and enter manually if applicable.`,
    );
  }
  if (negativeInterestCount > 0) {
    sectionWarnings.push(
      `IBKR "Interest" section: skipped ${negativeInterestCount} negative debit interest row(s); review separately as investment interest expense.`,
    );
  }
}

export function classifyIbkrTradeCode(rawCode: string): "open" | "mixed" | "assignment" | "other" {
  const tokens = rawCode.split(/[;,\s]+/).map((t) => t.toUpperCase());
  if (tokens.includes("O")) return tokens.includes("C") ? "mixed" : "open";
  if (tokens.includes("A") || tokens.includes("EX")) return "assignment";
  return "other";
}

export function parseOptionalIbkrAmount(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return null;
  const parsed = parseMoneyCents(trimmed, true);
  if (parsed === null) throw new Error(`Invalid dollar amount: ${trimmed}`);
  return parsed;
}

export function isZeroOptionAssignmentOrExercise(row: readonly string[], cols: CapitalColumns): boolean {
  if (cols.proceeds < 0 || cols.gain < 0) return false;
  try {
    return parseOptionalIbkrAmount(row[cols.proceeds] ?? "") === 0 && parseOptionalIbkrAmount(row[cols.gain] ?? "") === 0;
  } catch {
    return false;
  }
}

export function extractTaxYear(text: string): number | undefined {
  const matches = text.match(/\b(19|20)\d{2}\b/g);
  const last = matches?.[matches.length - 1];
  return last ? Number(last) : undefined;
}

export const isForeignTaxDescription = (description: string): boolean =>
  /\b(?!US\b)[A-Z]{2}\s+Tax\b/.test(description) || /\bforeign\s+tax\b/i.test(description);
export const isInterestWithholdingDescription = (description: string): boolean =>
  /\binterest\b/i.test(description) && !/\bdiv(?:idend)?s?\b/i.test(description);
export const isDividendWithholdingDescription = (description: string): boolean => /\bdiv(?:idend)?s?\b/i.test(description);

export function isIncomeTotalRow(currency: string, description: string, date: string): boolean {
  const trimmedCurrency = currency.trim();
  if (/^(?:sub[\s-]*)?total\b/i.test(trimmedCurrency)) return true;
  if (!trimmedCurrency && !date.trim() && (!description.trim() || /^(?:sub[\s-]*)?total\b/i.test(description.trim()))) return true;
  return isTotalOrSummaryRow(description || trimmedCurrency, "", "", date);
}
