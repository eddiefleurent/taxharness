import type { CapitalLot, Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { type ActiveSection, type CapitalRowsOptions, createActiveSection, isCapitalHeaderRow, parseCapitalLotRow } from "./broker-csv.js";
import { inferDefaultSource } from "./broker-csv-checks.js";
import {
  type CapitalColumns,
  columnsFor,
  coveredStatus,
  coveredStatusFromNoncovered,
  detectBrokerDialect,
  isDigitalAssetBox,
  isSplitGainsSummary,
  normalizeOptionalPlaceholder,
  reportingBox,
} from "./broker-dialects.js";
import { cellText, incomeRow, parseMoneyOrNull } from "./excel-cell.js";
import {
  buildIncomeRecord,
  DIV_LABELS,
  detectBannerRow,
  type ExcelImportOptions,
  type FormContext,
  formContextOf,
  INT_LABELS,
  type IncomeBlock,
  IncomeIdentityCollector,
  isIgnoredIncomeLabel,
  labelBox,
  sectionBox,
  unsupportedFormLabel,
} from "./excel-labels.js";
import type { Cell } from "./workbook.js";
export interface ExcelImportResult {
  capitalLots: CapitalLot[];
  form1099Ints: Form1099Int[];
  form1099Divs: Form1099Div[];
  warnings: string[];
}

const YEAR_CELL_RE = /^(?:19|20)\d{2}$/;

interface ActiveLotBlock {
  headerRowIndex: number;
  headerKey: string;
  rawHeaders: string[];
  effectiveCols: CapitalColumns;
  hasBox: boolean;
  appendBox: string | undefined;
  coverageColumn: boolean;
  section: ActiveSection;
  lotOptions: CapitalRowsOptions;
  normalizeNegativeBasis: boolean;
  blockContext: FormContext | undefined;
  lotStartIndex: number;
  errorRows: number[];
  warnings: string[];
  warnedMissingCoverage: Set<ActiveSection>;
  sawDaBox: boolean;
  blankLotIndices: number[];
  blankRowIndices: number[];
  blankDefaultedCovered: number[];
}

export function createExcelWorkbookConsumer(options: ExcelImportOptions = {}) {
  const explicitBroker = options.broker?.trim() || undefined;
  const broker = explicitBroker ?? "Brokerage";
  const filename = options.filename ?? "";
  const result: ExcelImportResult = { capitalLots: [], form1099Ints: [], form1099Divs: [], warnings: [] };
  const workbookIdentityCollector = new IncomeIdentityCollector();
  const pendingWorkbookIdentityRecords: object[] = [];
  const pendingWorkbookPayerRecords: Array<Form1099Div | Form1099Int> = [];
  let incomeRowsSeen = 0;

  let sheetIndex = 0;
  let label = "Sheet 1";
  let date1904 = false;
  let sheetContext: FormContext | undefined;
  let context: FormContext | undefined;
  let otherForm: string | undefined;
  let otherSectionRow: number | undefined;
  let warnedOtherForms = new Set<string>();
  let box: string | undefined;
  let block: IncomeBlock | undefined;
  let blocks: IncomeBlock[] = [];
  let pendingUnsupported = 0;
  let sheetIdentityCollector = new IncomeIdentityCollector();
  let activeLotBlock: ActiveLotBlock | undefined;

  const flushLotBlock = (): void => {
    const active = activeLotBlock;
    if (!active) return;
    activeLotBlock = undefined;
    let hasCrypto = false;
    let has1099B = false;
    for (let i = active.lotStartIndex; i < result.capitalLots.length; i++) {
      const lot = result.capitalLots[i];
      if (!lot) continue;
      if (lot.source === "crypto") hasCrypto = true;
      else if (lot.source === "1099-b") has1099B = true;
      if (hasCrypto && has1099B) break;
    }
    if (!active.hasBox && !active.coverageColumn && has1099B) {
      active.warnings.unshift(
        `${label} row ${active.headerRowIndex + 1}: no coverage column; lots use covered (Form 8949 box A or D). Check the 1099-B box.`,
      );
    }
    const lotForm = active.blockContext === "da" || hasCrypto ? "1099-DA" : "1099-B";
    for (const errRow of active.errorRows) {
      result.warnings.push(`${label} row ${errRow + 1}: spreadsheet formula error cell in ${lotForm} row; verify amounts manually`);
    }
    for (const warning of active.warnings) result.warnings.push(warning);
  };

  const openLotBlock = (row: string[], headerRowIndex: number, hasError: boolean): void => {
    const headerCols = columnsFor(row);
    if (isSplitGainsSummary(headerCols)) throw new Error("Spreadsheet contains position totals. Export the individual tax lots.");
    const coverageColumn = headerCols.box >= 0 || headerCols.covered >= 0 || headerCols.noncovered >= 0;
    const appendBox = box && !coverageColumn ? box : undefined;
    const effectiveHeaders = appendBox !== undefined ? [...row, "Form 8949 Box"] : row;
    const effectiveCols = appendBox !== undefined ? columnsFor(effectiveHeaders) : headerCols;
    const explicitSource = context === "da" ? "crypto" : undefined;
    const defaultSource = inferDefaultSource(effectiveCols, effectiveHeaders, [], broker, filename, explicitSource);
    const section = createActiveSection(effectiveHeaders, effectiveCols, broker, defaultSource);
    const currentSheetIndex = sheetIndex;
    const currentLabel = label;
    const lotOptions: CapitalRowsOptions = {
      kind: "Spreadsheet",
      ...(explicitSource ? { source: explicitSource } : {}),
      rowLabel: (r) => `${currentLabel} row ${r + 1}`,
      lotId: (source, r) => `xls-${source === "crypto" ? "crypto" : "lot"}-${currentSheetIndex + 1}-${r + 1}`,
    };
    activeLotBlock = {
      headerRowIndex,
      headerKey: row.join("\u0000").toLowerCase(),
      rawHeaders: row,
      effectiveCols,
      hasBox: Boolean(box),
      appendBox,
      coverageColumn,
      section,
      lotOptions,
      normalizeNegativeBasis: detectBrokerDialect(effectiveHeaders, broker, filename) === "ibkr",
      blockContext: context,
      lotStartIndex: result.capitalLots.length,
      errorRows: hasError ? [headerRowIndex] : [],
      warnings: [],
      warnedMissingCoverage: new Set<ActiveSection>(),
      sawDaBox: false,
      blankLotIndices: [],
      blankRowIndices: [],
      blankDefaultedCovered: [],
    };
  };

  const processTextRow = (rowIndex: number, row: string[], hasError: boolean): void => {
    sheetIdentityCollector.observeRow(row);
    workbookIdentityCollector.observeRow(row);
    const filledCells = row.filter((cell) => cell !== "");
    const filledCount = filledCells.length;
    const firstFilled = filledCells[0] ?? "";
    const activeProceedsCell =
      activeLotBlock && activeLotBlock.effectiveCols.proceeds >= 0 ? (row[activeLotBlock.effectiveCols.proceeds] ?? "") : "";
    const hasNumericProceeds = activeProceedsCell !== "" && typeof parseMoneyOrNull(activeProceedsCell) === "number";
    const isHeader = filledCount >= 3 && !hasNumericProceeds && isCapitalHeaderRow(row);
    const singleTextRow = !hasError && filledCount === 1 && parseMoneyOrNull(firstFilled) === undefined;
    const skipBanner = hasNumericProceeds && filledCount > 1 && !YEAR_CELL_RE.test(activeProceedsCell.trim());
    const banner = !hasError && !isHeader && !skipBanner ? detectBannerRow(filledCells, context === "da", singleTextRow) : undefined;

    let reopen: { headers: string[]; headerRowIndex: number } | undefined;
    if (activeLotBlock) {
      if (isHeader) {
        if (row.join("\u0000").toLowerCase() !== activeLotBlock.headerKey) {
          flushLotBlock();
        } else {
          if (hasError) activeLotBlock.errorRows.push(rowIndex);
          return;
        }
      } else if (banner && (banner.context || banner.box)) {
        reopen = { headers: activeLotBlock.rawHeaders, headerRowIndex: activeLotBlock.headerRowIndex };
        flushLotBlock();
      } else {
        if (hasError) activeLotBlock.errorRows.push(rowIndex);
        if (filledCount <= 1) return;
        const active = activeLotBlock;
        const padded =
          row.length < active.rawHeaders.length ? [...row, ...Array<string>(active.rawHeaders.length - row.length).fill("")] : row;
        const preparedRow = active.appendBox !== undefined ? [...padded, active.appendBox] : padded;
        const { box: boxIdx, covered: covIdx, noncovered: noncovIdx } = active.effectiveCols;
        const rawBox = boxIdx >= 0 ? normalizeOptionalPlaceholder(preparedRow[boxIdx] ?? "", "box") : "";
        const rawCoverage = covIdx >= 0 ? normalizeOptionalPlaceholder(preparedRow[covIdx] ?? "", "coverage") : "";
        const parsedBox = boxIdx >= 0 ? reportingBox(rawBox) : undefined;
        if (parsedBox !== undefined && isDigitalAssetBox(parsedBox)) {
          active.sawDaBox = true;
          if (active.section.defaultSource !== "crypto") {
            active.section.defaultSource = "crypto";
            for (let k = 0; k < active.blankLotIndices.length; k++) {
              const lotIdx = active.blankLotIndices[k];
              const blankRowIdx = active.blankRowIndices[k];
              const lot = lotIdx !== undefined ? result.capitalLots[lotIdx] : undefined;
              if (!lot || blankRowIdx === undefined) continue;
              lot.source = "crypto";
              lot.id = active.lotOptions.lotId?.("crypto", blankRowIdx) ?? lot.id;
              if (active.blankDefaultedCovered[k] === 1) lot.covered = false;
            }
            active.blankLotIndices.length = active.blankRowIndices.length = active.blankDefaultedCovered.length = 0;
          }
        }
        const trackBlankBox =
          boxIdx >= 0 &&
          !active.sawDaBox &&
          active.section.defaultSource !== "crypto" &&
          parsedBox === undefined &&
          (covIdx < 0 || reportingBox(rawCoverage) === undefined);
        const beforeCount = result.capitalLots.length;
        parseCapitalLotRow(
          preparedRow,
          rowIndex,
          active.section,
          broker,
          active.lotOptions,
          active.normalizeNegativeBasis,
          result.capitalLots,
          active.warnings,
          active.warnedMissingCoverage,
        );
        if (trackBlankBox && result.capitalLots.length > beforeCount) {
          const rawNoncovered = noncovIdx >= 0 ? normalizeOptionalPlaceholder(preparedRow[noncovIdx] ?? "", "coverage") : "";
          const coverageFlag = coveredStatus(rawCoverage || rawBox);
          const explicitCryptoCovered =
            rawCoverage || !rawNoncovered ? coverageFlag === true : coveredStatusFromNoncovered(rawNoncovered) === true;
          active.blankLotIndices.push(beforeCount);
          active.blankRowIndices.push(rowIndex);
          active.blankDefaultedCovered.push(explicitCryptoCovered ? 0 : 1);
        }
        return;
      }
    }

    if (filledCount === 0 && !hasError) return;

    if (banner) {
      const titleContext = banner.context;
      if (titleContext) {
        if (titleContext === "other") {
          const nextForm = banner.otherForm;
          if (context !== "other" || otherForm !== nextForm) otherSectionRow = rowIndex;
          otherForm = nextForm;
        } else {
          otherForm = undefined;
          otherSectionRow = undefined;
        }
        context = titleContext;
        box = undefined;
        block = undefined;
        pendingUnsupported = 0;
      }
      if (banner.box) box = banner.box;
      if (reopen && (!titleContext || titleContext === "b" || titleContext === "da"))
        openLotBlock(reopen.headers, reopen.headerRowIndex, false);
      return;
    }

    if (isHeader) {
      openLotBlock(row, rowIndex, hasError);
      return;
    }

    if (context === "other" && otherForm) {
      if (!warnedOtherForms.has(otherForm)) {
        warnedOtherForms.add(otherForm);
        const prefix = otherSectionRow === undefined ? label : `${label} row ${otherSectionRow + 1}`;
        const scope = otherSectionRow === undefined ? "sheet" : "section";
        result.warnings.push(`${prefix}: unsupported ${otherForm} ${scope} ignored; enter manually if applicable`);
      }
      return;
    }

    if (context === "div" || context === "int") {
      if (hasError)
        result.warnings.push(
          `${label} row ${rowIndex + 1}: spreadsheet formula error cell in 1099-${context.toUpperCase()} row; verify amounts manually`,
        );
      const income = incomeRow(row);
      if (!income) return;
      const target = labelBox(income.label, context === "div" ? DIV_LABELS : INT_LABELS);
      if (!target) {
        if (!isIgnoredIncomeLabel(income.label)) {
          const cents = parseMoneyOrNull(income.amount);
          if (typeof cents === "number" && cents !== 0) {
            if (block?.context === context) block.unsupported++;
            else pendingUnsupported++;
            result.warnings.push(`${label} row ${rowIndex + 1}: unrecognized 1099-${context.toUpperCase()} box requires review`);
          }
        }
        return;
      }
      incomeRowsSeen++;
      if (!block || block.context !== context) {
        block = { context, title: rowIndex, boxes: new Map(), unsupported: pendingUnsupported };
        pendingUnsupported = 0;
        blocks.push(block);
      }
      const cents = parseMoneyOrNull(income.amount);
      if (cents === undefined) throw new Error(`${label} row ${rowIndex + 1}: invalid dollar amount`);
      if (cents === null) return;
      if (target === "unsupported") {
        if (cents !== 0) {
          block.unsupported++;
          result.warnings.push(`${label} row ${rowIndex + 1}: unsupported 1099-${context.toUpperCase()} box requires review`);
        }
        return;
      }
      if (block.boxes.has(target)) {
        if (target === "stateWithheld") {
          if (cents !== 0) {
            block.unsupported++;
            result.warnings.push(`${label} row ${rowIndex + 1}: unsupported 1099-${context.toUpperCase()} box requires review`);
          }
          return;
        }
        throw new Error(`${label} row ${rowIndex + 1}: duplicate 1099-${context.toUpperCase()} box`);
      }
      block.boxes.set(target, cents);
    }
  };

  return {
    onSheetStart(sheet: { name: string; sheetIndex: number; date1904: boolean }): void {
      sheetIndex = sheet.sheetIndex;
      label = `Sheet ${sheet.sheetIndex + 1}`;
      date1904 = sheet.date1904;
      sheetContext = formContextOf(sheet.name);
      context = sheetContext;
      otherForm = sheetContext === "other" ? unsupportedFormLabel(sheet.name) : undefined;
      otherSectionRow = undefined;
      warnedOtherForms = new Set<string>();
      box = sectionBox(sheet.name, context === "da");
      block = undefined;
      blocks = [];
      pendingUnsupported = 0;
      sheetIdentityCollector = new IncomeIdentityCollector();
      activeLotBlock = undefined;
    },

    onRow(rowIndex: number, cells: readonly (Cell | undefined)[]): void {
      const row: string[] = [];
      const quantityCol = activeLotBlock?.effectiveCols.quantity ?? -1;
      let hasError = false;
      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        if (cell?.kind === "error") hasError = true;
        try {
          row.push(cellText(cell, date1904, c === quantityCol));
        } catch (error) {
          throw new Error(`${label} row ${rowIndex + 1}: ${error instanceof Error ? error.message : "invalid cell"}`, { cause: error });
        }
      }
      while (row.length > 0 && row[row.length - 1] === "") row.pop();
      processTextRow(rowIndex, row, hasError);
    },

    onSheetEnd(): void {
      flushLotBlock();
      const sheetIdentity = options.incomeIdentities ? sheetIdentityCollector.resolve() : undefined;
      const sheetPayer = explicitBroker ? undefined : sheetIdentityCollector.resolvePayer();
      const formPayer = explicitBroker ?? sheetPayer ?? broker;
      for (const b of blocks) {
        const id = `xls-${b.context}-${sheetIndex + 1}-${b.title + 1}`;
        const record = buildIncomeRecord(b, id, formPayer, label);
        if (b.context === "div" && "box1aOrdinaryDividendsCents" in record) {
          result.form1099Divs.push(record);
        } else if (b.context === "int" && "box1InterestCents" in record) {
          result.form1099Ints.push(record);
        }
        if (!explicitBroker && !sheetPayer) pendingWorkbookPayerRecords.push(record);
        if (b.unsupported === 0 && options.incomeIdentities) {
          if (sheetIdentity) options.incomeIdentities.set(record, sheetIdentity);
          else pendingWorkbookIdentityRecords.push(record);
        }
      }
      if (sheetContext && (sheetContext === "div" || sheetContext === "int") && !blocks.length) {
        result.warnings.push(`${label}: no 1099-${sheetContext.toUpperCase()} box rows recognized`);
      }
    },

    finish(): ExcelImportResult {
      if (!explicitBroker && pendingWorkbookPayerRecords.length > 0) {
        const workbookPayer = workbookIdentityCollector.resolvePayer();
        if (workbookPayer) for (const record of pendingWorkbookPayerRecords) record.payer = workbookPayer;
      }
      if (options.incomeIdentities && pendingWorkbookIdentityRecords.length > 0) {
        const workbookIdentity = workbookIdentityCollector.resolve();
        if (workbookIdentity) for (const record of pendingWorkbookIdentityRecords) options.incomeIdentities.set(record, workbookIdentity);
      }
      if (!result.capitalLots.length && !result.form1099Divs.length && !result.form1099Ints.length && !incomeRowsSeen) {
        throw new Error("Spreadsheet has no 1099-B lot table and no 1099-DIV or 1099-INT box rows");
      }
      return result;
    },
  };
}
