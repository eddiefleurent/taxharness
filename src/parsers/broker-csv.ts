import type { CapitalLot } from "../tax/core/schemas.js";
import { createAcquisitionCsvAccumulator } from "./acquisition-csv.js";
import {
  type ActiveSection,
  type CapitalCsvResult,
  type CapitalRowsOptions,
  createActiveSection,
  inferDefaultSource,
} from "./broker-csv-checks.js";
import { type ConsolidatedRetry, createConsolidatedCsvAccumulator, isConsolidated1099Csv } from "./broker-csv-consolidated.js";
import { createIbkrCsvAccumulator, isIbkrMultiSectionCsv } from "./broker-csv-ibkr.js";
import { parseCapitalLotRow } from "./broker-csv-lot-row.js";
import { parseCapitalCsvStream } from "./broker-csv-stream.js";
import {
  BASIS_HEADER_SET,
  columnsFor,
  DESCRIPTION_HEADER_SET,
  detectBrokerDialect,
  isSplitGainsSummary,
  normalizeHeader,
  PROCEEDS_HEADER_SET,
} from "./broker-dialects.js";
import { findIbkrOrderAssetCategories, findIbkrOrderCategoriesByHeader } from "./ibkr-cent-total.js";
import { enforceRowsBounds, resolveParserBounds } from "./row-limit.js";

export { type ActiveSection, type CapitalCsvResult, type CapitalRowsOptions, createActiveSection } from "./broker-csv-checks.js";
export { parseCapitalLotRow } from "./broker-csv-lot-row.js";
export { type BrokerDialect, detectBrokerDialect } from "./broker-dialects.js";
export { type ReadCsvOptions, readCsv } from "./csv-reader.js";

function hasAsciiLetter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) return true;
  }
  return false;
}

export function isCapitalHeaderRow(row: string[]): boolean {
  let hasDescription = false;
  let hasProceeds = false;
  let hasBasis = false;
  let hasCurrency = false;
  let hasCurrencyDate = false;
  for (let i = 0; i < row.length; i++) {
    const cell = row[i];
    if (!cell || cell.length < 4) continue;
    const c0 = cell.charCodeAt(0);
    const c1 = cell.charCodeAt(1);
    if (c0 >= 48 && c0 <= 57 && c1 >= 48 && c1 <= 57) continue;
    if (!hasAsciiLetter(cell)) continue;
    const normalized = normalizeHeader(cell);
    if (normalized.length < 4) continue;
    if (!hasDescription && DESCRIPTION_HEADER_SET.has(normalized)) hasDescription = true;
    if (!hasProceeds && PROCEEDS_HEADER_SET.has(normalized)) hasProceeds = true;
    if (!hasBasis && BASIS_HEADER_SET.has(normalized)) hasBasis = true;
    if (!hasDescription) {
      if (normalized === "currency") hasCurrency = true;
      else if (normalized === "datereceived" || normalized === "datedisposed") hasCurrencyDate = true;
      if (hasCurrency && hasCurrencyDate) hasDescription = true;
    }
    if (hasDescription && hasProceeds && hasBasis) return true;
  }
  return false;
}

export function parseCapitalCsv(input: string, broker: string, filename = "", options: CapitalRowsOptions = {}): CapitalCsvResult {
  return parseCapitalCsvStream(input, broker, filename, options, { isHeaderRow: isCapitalHeaderRow, parseRow: parseCapitalLotRow });
}

export function parseCapitalRows(rows: string[][], broker: string, filename = "", options: CapitalRowsOptions = {}): CapitalCsvResult {
  if (options.bounds || options.rowBudget) {
    enforceRowsBounds(rows, resolveParserBounds(options.bounds), options.rowBudget);
  }
  const kind = options.kind ?? "CSV";
  if (isConsolidated1099Csv(rows)) {
    const orderCategories = findIbkrOrderCategoriesByHeader(rows);
    const feed = (retry?: ConsolidatedRetry) => {
      const acc = createConsolidatedCsvAccumulator(broker, filename, options, parseCapitalLotRow, retry, orderCategories);
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (row) acc.onRow(row, i);
      }
      return acc;
    };
    const first = feed();
    const retry = first.cryptoRetry();
    return retry ? feed(retry).finalize() : first.finalize();
  }
  if (isIbkrMultiSectionCsv(rows)) {
    const orderCategoriesByHeader = findIbkrOrderCategoriesByHeader(rows);
    const feed = (cryptoHeaderIndices?: ReadonlySet<number>) => {
      const acc = createIbkrCsvAccumulator(broker, filename, options, parseCapitalLotRow, cryptoHeaderIndices, orderCategoriesByHeader);
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (row) acc.onRow(row, i);
      }
      return acc;
    };
    const first = feed();
    const retryHeaders = first.retryCryptoHeaders();
    return retryHeaders.size > 0 ? feed(retryHeaders).finalize() : first.finalize();
  }
  const header = rows.findIndex(isCapitalHeaderRow);
  if (header < 0) {
    const acquisitions = createAcquisitionCsvAccumulator(broker, options, filename);
    rows.forEach(acquisitions.onRow);
    const parsed = acquisitions.finalize();
    if (parsed) return parsed;
    throw new Error(`${kind} missing required columns (description, proceeds, cost basis)`);
  }

  const firstHeaders = rows[header] ?? [];
  const firstCols = columnsFor(firstHeaders);
  if (isSplitGainsSummary(firstCols)) throw new Error(`${kind} contains position totals. Export the individual tax lots.`);

  const orderAssetCategories = findIbkrOrderAssetCategories(rows, header + 1, firstHeaders);
  const primarySection = createActiveSection(
    firstHeaders,
    firstCols,
    broker,
    inferDefaultSource(firstCols, firstHeaders, rows, broker, filename, options.source, header + 1),
    false,
    orderAssetCategories,
    filename,
  );
  const dialect = detectBrokerDialect(firstHeaders, broker, filename);
  const capitalLots: CapitalLot[] = [];
  const warnings: string[] = [];
  const warnedMissingCoverage = new Set<ActiveSection>();

  const normalizeNegativeBasis = dialect === "ibkr";
  for (let i = header + 1; i < rows.length; i++) {
    const row = rows[i] ?? [];
    if (row.every((field) => !field)) continue;
    parseCapitalLotRow(row, i, primarySection, broker, options, normalizeNegativeBasis, capitalLots, warnings, warnedMissingCoverage);
  }

  return { capitalLots, warnings, dialect };
}

export const parseBrokerCsv = (input: string, broker = "Brokerage"): CapitalCsvResult => parseCapitalCsv(input, broker);
