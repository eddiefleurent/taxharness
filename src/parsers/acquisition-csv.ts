import { type CapitalAcquisition, CapitalAcquisitionSchema } from "../tax/core/schemas.js";
import { parseDate } from "../tax/index.js";
import { parseMoneyCents, parseQuantity } from "./amount.js";
import { buildDescription, type CapitalCsvResult, type CapitalRowsOptions, cleanSymbol, STOCK_DIALECTS } from "./broker-csv-checks.js";
import { SOLD_ALIASES } from "./broker-dialect-aliases.js";
import { columnsFor, PROCEEDS_HEADER_SET } from "./broker-dialect-columns.js";
import { normalizeHeader } from "./broker-dialect-headers.js";
import type { CapitalColumns } from "./broker-dialect-types.js";
import {
  detectBrokerDialect,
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
const TRANSACTION_ID_HEADERS = [
  "transactionid",
  "txid",
  "orderid",
  "tradeid",
  "executionid",
  "fillid",
  "referenceid",
  "txhash",
  "transactionhash",
  "hash",
  "id",
];
const CRYPTO_HEADER_SET = new Set(["coin", "token", "cryptocurrency", "wallet", "walletname", "txhash", "networkfee", "networkfeeusd"]);
const OFFSET_TZ = /^(?:[A-Z]{2,4})?([+-])(\d{2}):?(\d{2})$/;
const CRYPTO_TYPE = /^(?:crypto(?:currency)?|digitalassets?)$/;
const STOCK_TYPE = /^(?:stocks?|equity|equities|etf)$/;
const CRYPTO_NAME_HINT = /\b(coinbase|kraken|cointracker|koinly|crypto|gemini|btc|eth|1099[\s-]?da)\b/i;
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
  transactionId: number;
  unambiguousCryptoHeaders: boolean;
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
  const transactionId = first(-1, TRANSACTION_ID_HEADERS);
  const unambiguousCryptoHeaders = cols.has1099DaHeaders || headers.some((header) => CRYPTO_HEADER_SET.has(header));
  return {
    base: { ...cols, description: asset, symbol: first(cols.symbol, ASSET_HEADERS) },
    quantity,
    acquired,
    basis,
    broker: broker >= 0 ? broker : wallet,
    wallet: broker >= 0 ? wallet : -1,
    transactionId,
    unambiguousCryptoHeaders,
    width: row.length,
    headers,
  };
}

function isoDate(raw: string): string {
  const parsed = parseDate(normalizeDateCell(raw));
  if (!parsed) throw new Error("Invalid acquisition date");
  return [String(parsed.year).padStart(4, "0"), String(parsed.month).padStart(2, "0"), String(parsed.day).padStart(2, "0")].join("-");
}

function toUtcTimestamp(
  isoDay: string,
  hour: number,
  minute: number,
  second: number,
  fraction: string,
  offsetMinutes: number,
): string | undefined {
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return undefined;
  const parts = isoDay.split("-").map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined || year < 100) return undefined;
  const utc = new Date(Date.UTC(year, month - 1, day, hour, minute, second) - offsetMinutes * 60_000);
  if (Number.isNaN(utc.getTime())) return undefined;
  return `${utc.toISOString().slice(0, 19)}${fraction}Z`;
}

function formatExecutionTimestamp(
  isoDay: string,
  hourRaw: string,
  minuteRaw: string,
  secondRaw: string | undefined,
  fractionRaw: string | undefined,
  meridiem: string | undefined,
  tzRaw: string | undefined,
): string {
  let hour = Number(hourRaw);
  const upperMeridiem = meridiem?.toUpperCase();
  if (upperMeridiem === "AM" && hour === 12) hour = 0;
  else if (upperMeridiem === "PM" && hour < 12) hour += 12;
  const second = secondRaw ?? "00";
  const fraction = fractionRaw ? fractionRaw.replace(/0+$/, "").replace(/\.$/, "") : "";
  const cleanedTz = tzRaw?.trim().replace(/\s+/g, "").toUpperCase() ?? "";
  if (cleanedTz === "Z" || cleanedTz === "UTC" || cleanedTz === "GMT") {
    const utc = toUtcTimestamp(isoDay, hour, Number(minuteRaw), Number(second), fraction, 0);
    if (utc) return utc;
  } else {
    const offsetMatch = OFFSET_TZ.exec(cleanedTz);
    if (offsetMatch) {
      const offsetHours = Number(offsetMatch[2]);
      const offsetMins = Number(offsetMatch[3]);
      if (offsetHours <= 14 && offsetMins <= 59) {
        const sign = offsetMatch[1] === "-" ? -1 : 1;
        const utc = toUtcTimestamp(isoDay, hour, Number(minuteRaw), Number(second), fraction, sign * (offsetHours * 60 + offsetMins));
        if (utc) return utc;
      }
    }
  }
  return `${isoDay}T${String(hour).padStart(2, "0")}:${minuteRaw}:${second}${fraction}${cleanedTz}`;
}

function normalizeExecutionTimestamp(raw: string, isoDay: string): string | undefined {
  const trimmed = raw.trim();
  const isoTs =
    /^\d{4}[/-]\d{1,2}[/-]\d{1,2}(?:[T\s;,]+)(\d{1,2}):(\d{2})(?::(\d{2}))?(\.\d+)?(?:\s*(Z|[+-]\d{2}:?\d{2}|[A-Z]{2,4}(?:\s*[+-]\d{2}:?\d{2})?))?$/i.exec(
      trimmed,
    );
  if (isoTs) return formatExecutionTimestamp(isoDay, isoTs[1] ?? "0", isoTs[2] ?? "00", isoTs[3], isoTs[4], undefined, isoTs[5]);
  const usTs =
    /^\d{1,2}[/-]\d{1,2}[/-](?:\d{2}|\d{4})[\s,;]+(\d{1,2}):(\d{2})(?::(\d{2}))?(\.\d+)?(?:\s*(AM|PM))?(?:\s*(Z|[+-]\d{2}:?\d{2}|[A-Z]{2,4}(?:\s*[+-]\d{2}:?\d{2})?))?$/i.exec(
      trimmed,
    );
  if (usTs) return formatExecutionTimestamp(isoDay, usTs[1] ?? "0", usTs[2] ?? "00", usTs[3], usTs[4], usTs[5], usTs[6]);
  const compact = /^(?:19|20)\d{2}\d{2}\d{2}[;\sT](\d{2})(\d{2})(\d{2})?(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(trimmed);
  if (compact)
    return formatExecutionTimestamp(isoDay, compact[1] ?? "0", compact[2] ?? "00", compact[3], compact[4], undefined, compact[5]);
  return undefined;
}

export function canonicalExecutionTimestamp(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  const isoDayMatch = /^(\d{4})-(\d{2})-(\d{2})(?=[T\s;,])/.exec(trimmed);
  if (isoDayMatch) {
    const normalized = normalizeExecutionTimestamp(trimmed, `${isoDayMatch[1]}-${isoDayMatch[2]}-${isoDayMatch[3]}`);
    if (normalized) return normalized.toLowerCase();
  }
  return trimmed.replace(/\s+/g, " ").toLowerCase();
}

const presentText = (raw: string): string | undefined => {
  const text = raw.trim();
  return text === "" || OPTIONAL_PLACEHOLDER.test(text) ? undefined : text;
};

export function createAcquisitionCsvAccumulator(broker: string, options: CapitalRowsOptions, filename = ""): AcquisitionAccumulator {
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

  const resolveSource = (
    cols: AcquisitionColumns,
    type: string,
    cusip: string | undefined,
    rowBroker: string,
    wallet: string | undefined,
  ): "1099-b" | "crypto" => {
    if (options.source) return options.source;
    if (isCryptoIncomeType(type) || CRYPTO_TYPE.test(type)) return "crypto";
    if (STOCK_TYPE.test(type)) return "1099-b";
    if (cusip) return "1099-b";
    if (
      cols.unambiguousCryptoHeaders ||
      wallet !== undefined ||
      CRYPTO_NAME_HINT.test(`${filename} ${broker} ${rowBroker}`.replace(/_/g, " "))
    ) {
      return "crypto";
    }
    if (cols.base.crypto && !STOCK_DIALECTS.has(detectBrokerDialect(cols.headers, `${broker} ${rowBroker}`, filename))) {
      return "crypto";
    }
    return "1099-b";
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
    const wallet = presentText(cell(cols.wallet));
    const accountId = parseAccountIdCell(cell(cols.base.accountId >= 0 ? cols.base.accountId : cols.wallet));
    const rowBroker = presentText(cell(cols.broker)) ?? broker;
    const rawDate = cell(cols.acquired);
    const dateAcquired = isoDate(rawDate);
    const acquiredAt = normalizeExecutionTimestamp(rawDate, dateAcquired);
    const transactionId = presentText(cell(cols.transactionId));
    const source = resolveSource(cols, type, cusip, rowBroker, wallet);
    capitalAcquisitions.push(
      CapitalAcquisitionSchema.parse({
        id: `acquisition-${slug}-${rowIndex + 1}`,
        source,
        broker: rowBroker,
        description,
        ...(symbol ? { symbol } : {}),
        ...(cusip ? { cusip } : {}),
        ...(accountId ? { accountId } : {}),
        ...(accountType ? { accountType } : {}),
        quantity,
        dateAcquired,
        ...(acquiredAt ? { acquiredAt } : {}),
        ...(transactionId ? { transactionId } : {}),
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
