import { createAcquisitionCsvAccumulator } from "./acquisition-csv.js";
import type { CapitalCsvResult, CapitalRowsOptions } from "./broker-csv-checks.js";
import { type ConsolidatedRetry, createConsolidatedCsvAccumulator, isConsolidated1099Csv } from "./broker-csv-consolidated.js";
import { createIbkrCsvAccumulator, isIbkrMultiSectionCsv } from "./broker-csv-ibkr.js";
import { parseCapitalLotRow } from "./broker-csv-lot-row.js";
import { createCsvPrescanner, createCsvSectionProcessor } from "./broker-csv-sections.js";
import { parseCapitalCsvStream } from "./broker-csv-stream.js";
import {
  BASIS_HEADER_SET,
  DA_FORM_HEADERS,
  DESCRIPTION_HEADER_SET,
  DTI_HEADERS,
  normalizeHeader,
  PROCEEDS_HEADER_SET,
} from "./broker-dialects.js";
import { findIbkrOrderCategoriesByHeader } from "./ibkr-cent-total.js";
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

function matchesCapitalHeaderRow(row: string[], allow1099DaWithoutBasis: boolean): boolean {
  let hasDescription = false;
  let hasProceeds = false;
  let hasBasis = false;
  let has1099DaFormHeader = false;
  let hasCurrency = false;
  let hasCurrencyDate = false;
  for (let i = 0; i < row.length; i++) {
    const cell = row[i];
    if (!cell || cell.length < 3) continue;
    const c0 = cell.charCodeAt(0);
    const c1 = cell.charCodeAt(1);
    if (c0 >= 48 && c0 <= 57 && c1 >= 48 && c1 <= 57) continue;
    if (!hasAsciiLetter(cell)) continue;
    const normalized = normalizeHeader(cell);
    if (normalized.length < 3) continue;
    if (!hasDescription && DESCRIPTION_HEADER_SET.has(normalized)) hasDescription = true;
    if (!hasProceeds && PROCEEDS_HEADER_SET.has(normalized)) hasProceeds = true;
    if (!hasBasis && BASIS_HEADER_SET.has(normalized)) hasBasis = true;
    if (allow1099DaWithoutBasis && !has1099DaFormHeader && (DA_FORM_HEADERS.has(normalized) || DTI_HEADERS.has(normalized))) {
      has1099DaFormHeader = true;
    }
    if (!hasDescription) {
      if (normalized === "currency") hasCurrency = true;
      else if (normalized === "datereceived" || normalized === "datedisposed") hasCurrencyDate = true;
      if (hasCurrency && hasCurrencyDate) hasDescription = true;
    }
    if (hasDescription && hasProceeds && (hasBasis || has1099DaFormHeader)) return true;
  }
  return false;
}

export function isCapitalHeaderRow(row: string[]): boolean {
  return matchesCapitalHeaderRow(row, false);
}

export function isCapitalOr1099DaHeaderRow(row: string[]): boolean {
  return matchesCapitalHeaderRow(row, true);
}

export function parseCapitalCsv(input: string, broker: string, filename = "", options: CapitalRowsOptions = {}): CapitalCsvResult {
  return parseCapitalCsvStream(input, broker, filename, options, { isHeaderRow: isCapitalOr1099DaHeaderRow, parseRow: parseCapitalLotRow });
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
  const prescanner = createCsvPrescanner(isCapitalOr1099DaHeaderRow);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row) prescanner.onRow(row, i);
  }
  const prescan = prescanner.result();
  if (prescan.firstHeaderIndex < 0) {
    const acquisitions = createAcquisitionCsvAccumulator(broker, options, filename);
    rows.forEach(acquisitions.onRow);
    const parsed = acquisitions.finalize();
    if (parsed) return parsed;
    const processor = createCsvSectionProcessor(broker, filename, options, isCapitalOr1099DaHeaderRow, parseCapitalLotRow, prescan);
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (row) processor.onRow(row, i);
    }
    const income = processor.finalize();
    if ((income.form1099Ints?.length ?? 0) > 0 || (income.form1099Divs?.length ?? 0) > 0 || processor.hasRecognizedIncome()) {
      return income;
    }
    throw new Error(`${kind} missing required columns (description, proceeds, cost basis)`);
  }

  const processor = createCsvSectionProcessor(broker, filename, options, isCapitalOr1099DaHeaderRow, parseCapitalLotRow, prescan);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row) processor.onRow(row, i);
  }
  return processor.finalize();
}

export const parseBrokerCsv = (input: string, broker = "Brokerage"): CapitalCsvResult => parseCapitalCsv(input, broker);
