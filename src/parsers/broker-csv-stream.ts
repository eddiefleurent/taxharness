import { createAcquisitionCsvAccumulator } from "./acquisition-csv.js";
import type { CapitalCsvResult, CapitalLotRowParser, CapitalRowsOptions } from "./broker-csv-checks.js";
import { type ConsolidatedRetry, createConsolidated1099Detector, createConsolidatedCsvAccumulator } from "./broker-csv-consolidated.js";
import { createIbkrCsvAccumulator, isIbkrMultiSectionRow } from "./broker-csv-ibkr.js";
import { createCsvPrescanner, createCsvSectionProcessor } from "./broker-csv-sections.js";
import { type ReadCsvOptions, streamCsv } from "./csv-reader.js";
import { createIbkrOrderScanner } from "./ibkr-cent-total.js";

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
  const prescanner = createCsvPrescanner(callbacks.isHeaderRow);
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
    } else {
      prescanner.onRow(row, index);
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
  const prescan = prescanner.result();
  if (prescan.firstHeaderIndex < 0) {
    const acquisitions = createAcquisitionCsvAccumulator(broker, options, filename);
    streamCsv(input, pass2CsvOptions, acquisitions.onRow);
    const parsed = acquisitions.finalize();
    if (parsed) return parsed;
    const processor = createCsvSectionProcessor(broker, filename, options, callbacks.isHeaderRow, callbacks.parseRow, prescan);
    streamCsv(input, pass2CsvOptions, (row, index) => processor.onRow(row, index));
    const income = processor.finalize();
    if ((income.form1099Ints?.length ?? 0) > 0 || (income.form1099Divs?.length ?? 0) > 0 || processor.hasRecognizedIncome()) {
      return income;
    }
    throw new Error(`${kind} missing required columns (description, proceeds, cost basis)`);
  }
  const processor = createCsvSectionProcessor(broker, filename, options, callbacks.isHeaderRow, callbacks.parseRow, prescan);
  streamCsv(input, pass2CsvOptions, (row, index) => processor.onRow(row, index));
  return processor.finalize();
}
