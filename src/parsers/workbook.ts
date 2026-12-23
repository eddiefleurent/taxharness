import type { RowBudget } from "./row-limit.js";
import { type Workbook, type WorkbookBudget, WorkbookError } from "./workbook-core.js";
import { readXls } from "./xls-biff8.js";
import { readXlsx } from "./xlsx.js";
import type { ZipBudget } from "./zip.js";

export {
  type Cell,
  createWorkbookBudget,
  excelSerialToIso,
  isDateFormat,
  MAX_CELL_CHARS,
  MAX_WORKBOOK_CHARS,
  normalizedCellText,
  type Sheet,
  type Workbook,
  type WorkbookBudget,
  WorkbookError,
} from "./workbook-core.js";
export { decodeXmlText, streamXlsx, type XlsxReadOptions, type XlsxStreamHandlers } from "./xlsx.js";

const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function isCfb(bytes: Uint8Array): boolean {
  return bytes.length >= 512 && CFB_SIGNATURE.every((b, i) => bytes[i] === b);
}

export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

export async function readWorkbook(
  bytes: Uint8Array,
  options: { rowBudget?: RowBudget; zipBudget?: ZipBudget; workbookBudget?: WorkbookBudget } = {},
): Promise<Workbook> {
  if (isCfb(bytes)) return readXls(bytes, options);
  if (isZip(bytes)) return readXlsx(bytes, options);
  throw new WorkbookError("Unrecognized spreadsheet format. Save it as .xls or .xlsx.");
}
