import type { ExcelImportOptions } from "./excel-labels.js";
import { createExcelWorkbookConsumer, type ExcelImportResult } from "./excel-stream.js";
import { isZip, readWorkbook, streamXlsx } from "./workbook.js";

export { cellText, centsToDollarText, floatDollarsToCents } from "./excel-cell.js";
export {
  DIV_LABELS,
  type ExcelImportOptions,
  type FormContext,
  formContextOf,
  INT_LABELS,
  type IncomeBlock,
  IncomeIdentityCollector,
  labelBox,
  sectionBox,
  sheetIncomeIdentity,
  unsupportedFormLabel,
} from "./excel-labels.js";
export type { ExcelImportResult } from "./excel-stream.js";
export { readWorkbook, type Workbook, WorkbookError } from "./workbook.js";

export async function parseExcel1099(bytes: Uint8Array, options: ExcelImportOptions = {}): Promise<ExcelImportResult> {
  const consumer = createExcelWorkbookConsumer(options);
  if (isZip(bytes)) {
    await streamXlsx(
      bytes,
      { ...(options.rowBudget ? { rowBudget: options.rowBudget } : {}), ...(options.zipBudget ? { zipBudget: options.zipBudget } : {}) },
      consumer,
    );
    return consumer.finish();
  }
  const workbook = await readWorkbook(bytes, {
    ...(options.rowBudget ? { rowBudget: options.rowBudget } : {}),
    ...(options.zipBudget ? { zipBudget: options.zipBudget } : {}),
  });
  for (let sheetIndex = 0; sheetIndex < workbook.sheets.length; sheetIndex++) {
    const sheet = workbook.sheets[sheetIndex];
    if (!sheet) continue;
    consumer.onSheetStart({ name: sheet.name, sheetIndex, date1904: workbook.date1904 });
    for (let r = 0; r < sheet.rows.length; r++) {
      const row = sheet.rows[r];
      if (row) consumer.onRow(r, row);
    }
    consumer.onSheetEnd();
  }
  return consumer.finish();
}
