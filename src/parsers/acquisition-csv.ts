import { type CapitalAcquisition, CapitalAcquisitionSchema } from "../tax/core/schemas.js";
import { parseDate } from "../tax/index.js";
import { parseMoneyCents, parseQuantity } from "./amount.js";
import { buildDescription, type CapitalCsvResult, type CapitalRowsOptions, cleanSymbol } from "./broker-csv-checks.js";
import { SOLD_ALIASES } from "./broker-dialect-aliases.js";
import { columnsFor, PROCEEDS_HEADER_SET } from "./broker-dialect-columns.js";
import { normalizeHeader } from "./broker-dialect-headers.js";
import type { CapitalColumns } from "./broker-dialect-types.js";
import {
  isBrokerDisclaimerRow,
  isCryptoIncomeType,
  isTotalOrSummaryRow,
  normalizeDateCell,
  OPTIONAL_PLACEHOLDER,
  parseAccountIdCell,
} from "./broker-dialect-values.js";

const GENERIC_TIME_HEADERS = new Set(["datetime", "timestamp", "timestamputc"]);
export const SALE_DATE_HEADERS: ReadonlySet<string> = new Set(SOLD_ALIASES.filter((alias) => !GENERIC_TIME_HEADERS.has(alias)));
const SALE_HEADER = /sold|sale|sell|dispos|proceed/;
const DATE_HEADERS = ["date", "transactiondate", "dateutc", "datetime", "timestamp", "timestamputc"];
const ASSET_HEADERS = ["assetsymbol", "coin", "token"];
const QUANTITY_HEADERS = ["quantityacquired", "quantitypurchased", "unitsacquired", "sharesacquired"];
const COST_HEADERS = ["totalcostusd", "totalcostbasisusd", "purchasecost", "purchasecostusd"];
const EXCHANGE_HEADERS = ["exchange", "exchangename", "platform"];
const WALLET_HEADERS = ["wallet", "walletname"];
const PURCHASE_TYPE =
  /^(?:(?:advanced(?:trade)?|market|limit|recurring)?buy|bought|purchased?|acquired|acquisition|reinvest(?:ed|ment)?|dividendreinvestment)$/;
const ASSET_CLASS_TYPE = /^(?:crypto(?:currency)?|digitalassets?|stocks?|equity|equities|etf|shortterm|longterm|short|long)$/;

interface AcquisitionColumns {
  base: CapitalColumns;
  quantity: number;
  acquired: number;
  basis: number;
  broker: number;
  wallet: number;
  width: number;
  headers: string[];
}

interface AcquisitionAccumulator {
  onRow: (row: string[], rowIndex: number) => void;
  finalize: () => CapitalCsvResult | undefined;
}

function acquisitionColumnsFor(row: string[]): AcquisitionColumns | undefined {
  const headers = row.map(normalizeHeader);
  if (headers.some((header) => SALE_DATE_HEADERS.has(header) || PROCEEDS_HEADER_SET.has(header) || SALE_HEADER.test(header)))
    return undefined;
  const cols = columnsFor(row);
  if (cols.gain >= 0 || cols.splitGains || cols.has1099DaFormHeaders || cols.box >= 0) return undefined;
  const first = (known: number, aliases: readonly string[]) =>
    known >= 0 ? known : headers.findIndex((header) => aliases.includes(header));
  const asset = first(cols.description, ASSET_HEADERS);
  const quantity = first(cols.quantity, QUANTITY_HEADERS);
  const acquired = first(cols.acquired, DATE_HEADERS);
  const basis = first(cols.basis, COST_HEADERS);
  if (asset < 0 || quantity < 0 || acquired < 0 || basis < 0) return undefined;
  const wallet = first(-1, WALLET_HEADERS);
  const broker = first(cols.broker, EXCHANGE_HEADERS);
  return {
    base: { ...cols, description: asset, symbol: first(cols.symbol, ASSET_HEADERS) },
    quantity,
    acquired,
    basis,
    broker: broker >= 0 ? broker : wallet,
    wallet: broker >= 0 ? wallet : -1,
    width: row.length,
    headers,
  };
}

function isoDate(raw: string): string {
  const parsed = parseDate(normalizeDateCell(raw));
  if (!parsed) throw new Error("Invalid acquisition date");
  return [String(parsed.year).padStart(4, "0"), String(parsed.month).padStart(2, "0"), String(parsed.day).padStart(2, "0")].join("-");
}

const presentText = (raw: string): string | undefined => {
  const text = raw.trim();
  return text === "" || OPTIONAL_PLACEHOLDER.test(text) ? undefined : text;
};

export function createAcquisitionCsvAccumulator(broker: string, options: CapitalRowsOptions): AcquisitionAccumulator {
  let columns: AcquisitionColumns | undefined;
  const capitalAcquisitions: CapitalAcquisition[] = [];
  const warnings: string[] = [];
  const slug = broker.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase();
  let warnedFee = false;

  const skipReason = (type: string, rawQuantity: string): string | undefined => {
    if (type !== "" && !PURCHASE_TYPE.test(type) && !ASSET_CLASS_TYPE.test(type) && !isCryptoIncomeType(type)) {
      return "the transaction type is not a purchase. Enter it separately if it is a sale or a transfer";
    }
    return /^\s*[-(]/.test(rawQuantity) ? "the quantity is negative, so it is not a purchase" : undefined;
  };

  const parseRow = (row: string[], cols: AcquisitionColumns, rowIndex: number, rowLabel: string): void => {
    const cell = (index: number) => (index >= 0 ? (row[index] ?? "") : "");
    if (row.slice(cols.width).some((value) => value.trim() !== "")) throw new Error("unexpected column count");
    const type = normalizeHeader(cell(cols.base.transactionType));
    const skipped = skipReason(type, cell(cols.quantity));
    if (skipped) {
      warnings.push(`${rowLabel}: skipped because ${skipped}.`);
      return;
    }
    const description = presentText(buildDescription(cols.base, cell));
    if (!description || description === "Unknown asset") throw new Error("Missing asset name");
    const quantity = parseQuantity(cell(cols.quantity));
    if (quantity === undefined) throw new Error("Missing or invalid quantity");
    const costBasisCents = parseMoneyCents(presentText(cell(cols.basis)) ?? "", true);
    if (costBasisCents !== null && costBasisCents < 0) throw new Error("Cost basis cannot be negative");
    if (costBasisCents === null) warnings.push(`${rowLabel}: missing cost basis. Supply the acquisition cost before matching it to sales.`);
    if (isCryptoIncomeType(type)) warnings.push(`${rowLabel}: acquired as crypto income. Review and report that income separately.`);
    const fee = presentText(cell(cols.base.fee));
    if (!warnedFee && fee !== undefined && parseMoneyCents(fee, true) !== 0) {
      warnedFee = true;
      warnings.push(`${rowLabel}: the file lists fees. Uses the cost column as printed; confirm that it already includes them.`);
    }
    const symbol = cleanSymbol(presentText(cell(cols.base.symbol)) ?? "");
    const cusip = presentText(cell(cols.base.cusip));
    const accountType = presentText(cell(cols.base.accountType));
    const accountId = parseAccountIdCell(cell(cols.base.accountId >= 0 ? cols.base.accountId : cols.wallet));
    capitalAcquisitions.push(
      CapitalAcquisitionSchema.parse({
        id: `acquisition-${slug}-${rowIndex + 1}`,
        broker: presentText(cell(cols.broker)) ?? broker,
        description,
        ...(symbol ? { symbol } : {}),
        ...(cusip ? { cusip } : {}),
        ...(accountId ? { accountId } : {}),
        ...(accountType ? { accountType } : {}),
        quantity,
        dateAcquired: isoDate(cell(cols.acquired)),
        ...(costBasisCents !== null ? { costBasisCents } : {}),
      }),
    );
  };

  return {
    onRow(row, rowIndex) {
      if (!columns) {
        columns = acquisitionColumnsFor(row);
        return;
      }
      const cols = columns;
      if (row.every((value) => !value.trim()) || isBrokerDisclaimerRow(row, cols.base)) return;
      if (row.length === cols.width && row.every((value, index) => normalizeHeader(value) === cols.headers[index])) return;
      const rowLabel = options.rowLabel?.(rowIndex) ?? `CSV record ${rowIndex + 1}`;
      const label = row[cols.base.description] || row[0] || "";
      if (isTotalOrSummaryRow(label, row[cols.base.transactionType] ?? "", row[cols.acquired] ?? "", "")) {
        warnings.push(`${rowLabel}: skipped a total row`);
        return;
      }
      try {
        parseRow(row, cols, rowIndex, rowLabel);
      } catch (err) {
        throw new Error(`${rowLabel}: ${err instanceof Error ? err.message : "invalid acquisition"}`, { cause: err });
      }
    },
    finalize: () => (columns ? { capitalLots: [], capitalAcquisitions, warnings } : undefined),
  };
}
