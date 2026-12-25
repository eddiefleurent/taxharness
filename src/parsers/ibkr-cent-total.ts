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

type SkippedTracker = { label: string; count: number };
type NonUsdTracker = { sectionName: string; currencies: Set<string>; count: number };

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

interface IbkrSkipTrackers {
  unsupported: Map<string, SkippedTracker>;
  opening: Map<string, SkippedTracker>;
  optionAction: Map<string, SkippedTracker>;
  nestedTrade: Map<string, SkippedTracker>;
  closedLot: Map<string, SkippedTracker>;
  washSale: Map<string, SkippedTracker>;
  nonUsd: Map<string, NonUsdTracker>;
}

export function createIbkrSkipTrackers(): IbkrSkipTrackers {
  return {
    unsupported: new Map(),
    opening: new Map(),
    optionAction: new Map(),
    nestedTrade: new Map(),
    closedLot: new Map(),
    washSale: new Map(),
    nonUsd: new Map(),
  };
}

type IbkrDataDiscriminatorKind = "order" | "trade" | "closedlot" | "washsale" | "total" | "other";

export function classifyIbkrDataDiscriminator(raw: string): IbkrDataDiscriminatorKind {
  const normalized = normalizeHeader(raw);
  if (normalized === "order") return "order";
  if (normalized === "trade") return "trade";
  if (normalized === "closedlot") return "closedlot";
  if (normalized === "washsale") return "washsale";
  if (
    normalized === "total" ||
    normalized === "totals" ||
    normalized === "subtotal" ||
    normalized === "subtotals" ||
    normalized === "grandtotal"
  ) {
    return "total";
  }
  return "other";
}

function ibkrDiscriminatorRowWarning(rowLabel: string, discKind: IbkrDataDiscriminatorKind, sawOrder: boolean): string | null {
  if (discKind === "total") return `${rowLabel}: skipped a total row`;
  if (discKind === "closedlot") {
    return `${rowLabel}: skipped IBKR ClosedLot detail row (DataDiscriminator=ClosedLot); verify holding period and cost basis against your official Form 1099-B before filing.`;
  }
  if (discKind === "washsale") {
    return `${rowLabel}: skipped IBKR WashSale detail row (DataDiscriminator=WashSale); verify wash sale adjustments against your official Form 1099-B before filing.`;
  }
  if (discKind === "trade" && sawOrder) {
    return `${rowLabel}: skipped nested IBKR Trade execution row (DataDiscriminator=Trade; already aggregated in Order rows).`;
  }
  return null;
}

export function findIbkrAssetCategoryCol(normalizedHeaders: readonly string[]): number {
  const categoryCol = normalizedHeaders.indexOf("assetcategory");
  return categoryCol >= 0 ? categoryCol : normalizedHeaders.indexOf("assetclass");
}

export function readIbkrAssetCategory(row: readonly string[], assetCategoryCol: number): string {
  return assetCategoryCol >= 0 ? normalizeHeader(row[assetCategoryCol] ?? "") : "";
}

export function filterIbkrDiscriminatorRow(
  rowLabel: string,
  row: readonly string[],
  active: { ibkrDiscriminatorCol: number; ibkrAssetCategoryCol: number; ibkrOrderAssetCategories: Set<string> },
  warnings: string[],
): boolean {
  const discKind = classifyIbkrDataDiscriminator(row[active.ibkrDiscriminatorCol] ?? "");
  const assetCategory = readIbkrAssetCategory(row, active.ibkrAssetCategoryCol);
  if (discKind === "order") {
    active.ibkrOrderAssetCategories.add(assetCategory);
    return false;
  }
  const warning = ibkrDiscriminatorRowWarning(rowLabel, discKind, active.ibkrOrderAssetCategories.has(assetCategory));
  if (!warning) return false;
  warnings.push(warning);
  return true;
}

export function createIbkrOrderScanner(): {
  onRow: (row: readonly string[], index: number) => void;
  orderCategoriesByHeader: Map<number, Set<string>>;
} {
  const activeBySection = new Map<string, { headerIndex: number; discriminatorCol: number; assetCategoryCol: number }>();
  const orderCategoriesByHeader = new Map<number, Set<string>>();
  return {
    orderCategoriesByHeader,
    onRow(row, index) {
      if (row.every((field) => !field)) return;
      const secKey = normalizeHeader(row[0] ?? "");
      const rowType = normalizeHeader(row[1] ?? "");
      if (rowType === "header") {
        if (!secKey) return;
        const normalizedHeaders = row.map(normalizeHeader);
        activeBySection.set(secKey, {
          headerIndex: index,
          discriminatorCol: normalizedHeaders.indexOf("datadiscriminator"),
          assetCategoryCol: findIbkrAssetCategoryCol(normalizedHeaders),
        });
        return;
      }
      if (rowType !== "data") return;
      const active = activeBySection.get(secKey);
      if (active && active.discriminatorCol >= 0 && classifyIbkrDataDiscriminator(row[active.discriminatorCol] ?? "") === "order") {
        let categories = orderCategoriesByHeader.get(active.headerIndex);
        if (!categories) {
          categories = new Set<string>();
          orderCategoriesByHeader.set(active.headerIndex, categories);
        }
        categories.add(readIbkrAssetCategory(row, active.assetCategoryCol));
      }
    },
  };
}

export function findIbkrOrderCategoriesByHeader(rows: readonly (readonly string[])[]): Map<number, Set<string>> {
  const scanner = createIbkrOrderScanner();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row) scanner.onRow(row, i);
  }
  return scanner.orderCategoriesByHeader;
}

export function findIbkrOrderAssetCategories(
  rows: readonly (readonly string[])[],
  startIndex: number,
  headers: readonly string[],
): Set<string> {
  const categories = new Set<string>();
  const normalizedHeaders = headers.map(normalizeHeader);
  const discriminatorCol = normalizedHeaders.indexOf("datadiscriminator");
  if (discriminatorCol < 0) return categories;
  const assetCategoryCol = findIbkrAssetCategoryCol(normalizedHeaders);
  for (let i = startIndex; i < rows.length; i++) {
    const row = rows[i];
    if (row && classifyIbkrDataDiscriminator(row[discriminatorCol] ?? "") === "order") {
      categories.add(readIbkrAssetCategory(row, assetCategoryCol));
    }
  }
  return categories;
}

export function appendIbkrSkipWarnings(sectionWarnings: string[], trackers: IbkrSkipTrackers, negativeInterestCount: number): void {
  for (const tracker of trackers.unsupported.values()) {
    sectionWarnings.push(`${tracker.label}: skipped ${tracker.count} data row(s); review and enter manually if applicable.`);
  }
  for (const tracker of trackers.opening.values()) {
    sectionWarnings.push(
      `IBKR "${tracker.label}" section: skipped ${tracker.count} opening trade row(s) (Code=O; non-taxable acquisitions/short opens).`,
    );
  }
  for (const tracker of trackers.optionAction.values()) {
    sectionWarnings.push(
      `IBKR "${tracker.label}" section: skipped ${tracker.count} option assignment/exercise row(s) (Code=A/Ex with $0 proceeds and $0 realized P/L; premium is reflected in underlying stock basis/proceeds).`,
    );
  }
  for (const tracker of trackers.nestedTrade.values()) {
    sectionWarnings.push(
      `IBKR "${tracker.label}" section: skipped ${tracker.count} nested Trade execution row(s) (DataDiscriminator=Trade; already aggregated in Order rows).`,
    );
  }
  for (const tracker of trackers.closedLot.values()) {
    sectionWarnings.push(
      `IBKR "${tracker.label}" section: skipped ${tracker.count} ClosedLot detail row(s) (DataDiscriminator=ClosedLot); verify holding periods and cost basis against your official Form 1099-B before filing.`,
    );
  }
  for (const tracker of trackers.washSale.values()) {
    sectionWarnings.push(
      `IBKR "${tracker.label}" section: skipped ${tracker.count} WashSale detail row(s) (DataDiscriminator=WashSale); verify wash sale adjustments against your official Form 1099-B before filing.`,
    );
  }
  for (const tracker of trackers.nonUsd.values()) {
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
