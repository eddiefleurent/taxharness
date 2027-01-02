import type { CapitalLot } from "../tax/core/schemas.js";
import { createAcquisitionCsvAccumulator } from "./acquisition-csv.js";
import {
  type ActiveSection,
  type CapitalCsvResult,
  type CapitalLotRowParser,
  type CapitalRowsOptions,
  createActiveSection,
  inferDefaultSource,
} from "./broker-csv-checks.js";
import { type ConsolidatedRetry, createConsolidated1099Detector, createConsolidatedCsvAccumulator } from "./broker-csv-consolidated.js";
import { createIbkrCsvAccumulator, isIbkrMultiSectionRow } from "./broker-csv-ibkr.js";
import {
  type BrokerDialect,
  columnsFor,
  detectBrokerDialect,
  isDigitalAssetBox,
  isSplitGainsSummary,
  normalizeHeader,
  reportingBox,
} from "./broker-dialects.js";
import { type ReadCsvOptions, streamCsv } from "./csv-reader.js";
import {
  classifyIbkrDataDiscriminator,
  createIbkrOrderScanner,
  findIbkrAssetCategoryCol,
  readIbkrAssetCategory,
} from "./ibkr-cent-total.js";

interface CapitalCsvStreamCallbacks {
  isHeaderRow: (row: string[]) => boolean;
  parseRow: CapitalLotRowParser;
}

export function parseCapitalCsvStream(
  input: string,
  broker: string,
  filename: string,
  options: CapitalRowsOptions,
  callbacks: CapitalCsvStreamCallbacks,
): CapitalCsvResult {
  const csvOptions: ReadCsvOptions = {
    ...(options.bounds ? { bounds: options.bounds } : {}),
    ...(options.rowBudget ? { rowBudget: options.rowBudget } : {}),
  };
  const pass2CsvOptions: ReadCsvOptions = options.bounds ? { bounds: options.bounds } : {};
  const kind = options.kind ?? "CSV";
  const format = { consolidated: false, ibkr: false };
  const consolidatedDetector = createConsolidated1099Detector();
  const ibkrOrders = createIbkrOrderScanner();
  let headerIndex = -1;
  let boxIndex = -1;
  let discIndex = -1;
  let assetCatIndex = -1;
  let digital = false;
  const ibkrOrderAssetCategories = new Set<string>();
  streamCsv(input, csvOptions, (row, index) => {
    if (format.consolidated) {
      ibkrOrders.onRow(row, index);
      return;
    }
    if (consolidatedDetector.onRow(row)) {
      format.consolidated = true;
      ibkrOrders.onRow(row, index);
    } else if (format.ibkr || isIbkrMultiSectionRow(row)) {
      format.ibkr = true;
      ibkrOrders.onRow(row, index);
    } else if (headerIndex < 0) {
      if (!callbacks.isHeaderRow(row)) return;
      headerIndex = index;
      boxIndex = columnsFor(row).box;
      const normalizedHeaders = row.map(normalizeHeader);
      discIndex = normalizedHeaders.indexOf("datadiscriminator");
      assetCatIndex = findIbkrAssetCategoryCol(normalizedHeaders);
    } else {
      if (boxIndex >= 0 && !digital) {
        const box = reportingBox(row[boxIndex] ?? "");
        digital = box !== undefined && isDigitalAssetBox(box);
      }
      if (discIndex >= 0 && classifyIbkrDataDiscriminator(row[discIndex] ?? "") === "order") {
        ibkrOrderAssetCategories.add(readIbkrAssetCategory(row, assetCatIndex));
      }
    }
  });

  const runIbkrPass = (cryptoHeaderIndices?: ReadonlySet<number>): CapitalCsvResult => {
    const acc = createIbkrCsvAccumulator(
      broker,
      filename,
      options,
      callbacks.parseRow,
      cryptoHeaderIndices,
      ibkrOrders.orderCategoriesByHeader,
    );
    streamCsv(input, pass2CsvOptions, (row, rowIndex) => acc.onRow(row, rowIndex));
    if (!cryptoHeaderIndices) {
      const retryHeaders = acc.retryCryptoHeaders();
      if (retryHeaders.size > 0) return runIbkrPass(retryHeaders);
    }
    return acc.finalize();
  };

  const runConsolidatedPass = (retry?: ConsolidatedRetry): CapitalCsvResult => {
    const acc = createConsolidatedCsvAccumulator(broker, filename, options, callbacks.parseRow, retry, ibkrOrders.orderCategoriesByHeader);
    streamCsv(input, pass2CsvOptions, (row, rowIndex) => acc.onRow(row, rowIndex));
    const next = retry ? undefined : acc.cryptoRetry();
    return next ? runConsolidatedPass(next) : acc.finalize();
  };

  if (format.consolidated) return runConsolidatedPass();
  if (format.ibkr) return runIbkrPass();
  if (headerIndex < 0) {
    const acquisitions = createAcquisitionCsvAccumulator(broker, options, filename);
    streamCsv(input, pass2CsvOptions, acquisitions.onRow);
    const parsed = acquisitions.finalize();
    if (parsed) return parsed;
    throw new Error(`${kind} missing required columns (description, proceeds, cost basis)`);
  }
  let section: ActiveSection | undefined;
  let dialect: BrokerDialect | undefined;
  const capitalLots: CapitalLot[] = [];
  const warnings: string[] = [];
  const warned = new Set<ActiveSection>();
  streamCsv(input, pass2CsvOptions, (row, index) => {
    if (index === headerIndex) {
      const cols = columnsFor(row);
      if (isSplitGainsSummary(cols)) throw new Error(`${kind} contains position totals. Export the individual tax lots.`);
      const source = options.source ?? (digital ? "crypto" : inferDefaultSource(cols, row, [], broker, filename, undefined));
      section = createActiveSection(row, cols, broker, source, false, ibkrOrderAssetCategories, filename);
      dialect = detectBrokerDialect(row, broker, filename);
    } else if (section && row.some(Boolean)) {
      callbacks.parseRow(row, index, section, broker, options, dialect === "ibkr", capitalLots, warnings, warned);
    }
  });
  return { capitalLots, warnings, dialect };
}
