import type { CapitalLot, Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { isCapitalOr1099DaHeaderRow } from "./broker-csv.js";
import { allowsSubCentLots } from "./broker-csv-checks.js";
import {
  applySectionBanner,
  boxAttributes,
  detectBannerRow,
  type FormContext,
  initSectionBannerState,
  isDateLikeCell,
  type SectionBannerState,
} from "./excel-banners.js";
import { cellText, parseMoneyOrNull } from "./excel-cell.js";
import { finalizeSheetIncomeBlocks, finalizeWorkbookIncomeIdentities } from "./excel-income-finalize.js";
import {
  closeIncomeBlock,
  createIncomeSectionAccumulator,
  type ExcelImportOptions,
  IncomeIdentityCollector,
  observeIncomeBlockIdentity,
  type PendingWorkbookIdentity,
  processIncomeBoxRow,
  resetIncomeSectionSheet,
  resetPendingIncomeIdentity,
} from "./excel-labels.js";
import { type ActiveLotBlock, appendLotBlockRow, createActiveLotBlock, flushActiveLotBlock } from "./excel-lot-block.js";
import type { Cell } from "./workbook.js";

export interface ExcelImportResult {
  capitalLots: CapitalLot[];
  form1099Ints: Form1099Int[];
  form1099Divs: Form1099Div[];
  warnings: string[];
}

const YEAR_CELL_RE = /^(?:19|20)\d{2}$/;

export function createExcelWorkbookConsumer(options: ExcelImportOptions = {}) {
  const explicitBroker = options.broker?.trim() || undefined;
  const broker = explicitBroker ?? "Brokerage";
  const filename = options.filename ?? "";
  const result: ExcelImportResult = { capitalLots: [], form1099Ints: [], form1099Divs: [], warnings: [] };
  const workbookIdentityCollector = new IncomeIdentityCollector();
  const pendingWorkbookIdentityRecords: PendingWorkbookIdentity[] = [];
  const pendingWorkbookPayerRecords: Array<Form1099Div | Form1099Int> = [];
  const incomeAcc = createIncomeSectionAccumulator();

  let sheetIndex = 0;
  let label = "Sheet 1";
  let date1904 = false;
  let sheetContext: FormContext | undefined;
  let sectionState: SectionBannerState = initSectionBannerState("");
  let warnedOtherForms = new Set<string>();
  let warnedNoCoverageHeaders = new Set<number>();
  let sheetIdentityCollector = new IncomeIdentityCollector();
  let activeLotBlock: ActiveLotBlock | undefined;

  const flushLotBlock = (): void => {
    const active = activeLotBlock;
    if (!active) return;
    activeLotBlock = undefined;
    flushActiveLotBlock(active, result.capitalLots, result.warnings, label, warnedNoCoverageHeaders);
  };

  const openLotBlock = (row: string[], headerRowIndex: number, hasError: boolean, reconcileHeader = true): void => {
    resetPendingIncomeIdentity(incomeAcc);
    activeLotBlock = createActiveLotBlock(
      row,
      headerRowIndex,
      hasError,
      sectionState,
      broker,
      filename,
      sheetIndex,
      label,
      result.capitalLots.length,
      reconcileHeader,
    );
  };

  const processTextRow = (rowIndex: number, row: string[], hasError: boolean): void => {
    sheetIdentityCollector.observeRow(row);
    workbookIdentityCollector.observeRow(row);
    if (!activeLotBlock && (sectionState.context === undefined || sectionState.context === "div" || sectionState.context === "int")) {
      observeIncomeBlockIdentity(incomeAcc, row);
    }
    const filledCells = row.filter((cell) => cell !== "");
    const filledCount = filledCells.length;
    const firstFilled = filledCells[0] ?? "";
    const activeProceedsCell =
      activeLotBlock && activeLotBlock.effectiveCols.proceeds >= 0 ? (row[activeLotBlock.effectiveCols.proceeds] ?? "") : "";
    const activeBasisCell =
      activeLotBlock && activeLotBlock.effectiveCols.basis >= 0 ? (row[activeLotBlock.effectiveCols.basis] ?? "") : "";
    const activeSoldCell = activeLotBlock && activeLotBlock.effectiveCols.sold >= 0 ? (row[activeLotBlock.effectiveCols.sold] ?? "") : "";
    const allowSubCent =
      activeLotBlock !== undefined &&
      allowsSubCentLots(activeLotBlock.section, activeLotBlock.normalizeNegativeBasis, activeLotBlock.blockContext === "da");
    const hasNumericProceeds = activeProceedsCell !== "" && typeof parseMoneyOrNull(activeProceedsCell, allowSubCent) === "number";
    const hasNumericBasis = activeBasisCell !== "" && typeof parseMoneyOrNull(activeBasisCell, allowSubCent) === "number";
    const hasSoldDate = activeSoldCell !== "" && isDateLikeCell(activeSoldCell);
    const isHeader = filledCount >= 3 && !hasNumericProceeds && isCapitalOr1099DaHeaderRow(row);
    const singleTextRow = !hasError && filledCount === 1 && parseMoneyOrNull(firstFilled) === undefined;
    const skipBanner =
      hasNumericProceeds && filledCount > 1 && (!YEAR_CELL_RE.test(activeProceedsCell.trim()) || hasNumericBasis || hasSoldDate);
    const isDigitalContext =
      sectionState.context === "da" ||
      (sectionState.context !== "b" &&
        ((sectionState.box !== undefined && boxAttributes(sectionState.box).digital) ||
          activeLotBlock?.blockContext === "da" ||
          activeLotBlock?.sawDaBox === true ||
          activeLotBlock?.section.defaultSource === "crypto"));
    const banner = !hasError && !isHeader && !skipBanner ? detectBannerRow(filledCells, isDigitalContext, singleTextRow) : undefined;
    const hasBannerUpdate = Boolean(
      banner && (banner.context || banner.box || banner.term || banner.coverage || banner.digital || banner.ambiguous),
    );

    let reopen: { headers: string[]; headerRowIndex: number } | undefined;
    if (activeLotBlock) {
      const isRedundantSameFormBanner =
        banner?.context === (isDigitalContext ? "da" : "b") && !banner.box && !banner.term && !banner.coverage && !banner.digital;
      if (isHeader) {
        if (row.join("\u0000").toLowerCase() !== activeLotBlock.headerKey) {
          flushLotBlock();
        } else {
          if (result.capitalLots.length === activeLotBlock.lotStartIndex) activeLotBlock.headerRowIndex = rowIndex;
          if (hasError) activeLotBlock.errorRows.push(rowIndex);
          return;
        }
      } else if (isRedundantSameFormBanner) {
        return;
      } else if (hasBannerUpdate) {
        reopen = { headers: activeLotBlock.rawHeaders, headerRowIndex: activeLotBlock.headerRowIndex };
        flushLotBlock();
      } else {
        appendLotBlockRow(
          activeLotBlock,
          row,
          rowIndex,
          filledCells,
          hasError,
          hasNumericProceeds,
          hasNumericBasis,
          hasSoldDate,
          broker,
          sectionState,
          result.capitalLots,
        );
        return;
      }
    }

    if (filledCount === 0 && !hasError) return;
    if (banner) {
      const titleContext = banner.context;
      if (hasBannerUpdate) {
        const resetPending = sectionState.sawFormBanner;
        if (applySectionBanner(sectionState, banner, rowIndex, isDigitalContext)) {
          const enteringNonIncome = sectionState.context !== undefined && sectionState.context !== "div" && sectionState.context !== "int";
          const preservePreBanner = !resetPending && !enteringNonIncome && (banner.context !== undefined || banner.box !== undefined);
          closeIncomeBlock(incomeAcc, resetPending || enteringNonIncome, preservePreBanner);
        }
      }
      if (reopen && (!titleContext || titleContext === "b" || titleContext === "da")) {
        openLotBlock(reopen.headers, reopen.headerRowIndex, false, false);
      }
      return;
    }

    if (isHeader) {
      openLotBlock(row, rowIndex, hasError);
      return;
    }

    const context = sectionState.context;
    if (context === "other" && sectionState.otherForm) {
      if (!warnedOtherForms.has(sectionState.otherForm)) {
        warnedOtherForms.add(sectionState.otherForm);
        const prefix = sectionState.otherSectionRow === undefined ? label : `${label} row ${sectionState.otherSectionRow + 1}`;
        const scope = sectionState.otherSectionRow === undefined ? "sheet" : "section";
        result.warnings.push(`${prefix}: unsupported ${sectionState.otherForm} ${scope} ignored; enter manually if applicable`);
      }
      return;
    }

    if (context === "div" || context === "int") {
      processIncomeBoxRow(incomeAcc, context, rowIndex, row, hasError, label, result.warnings);
    }
  };

  return {
    onSheetStart(sheet: { name: string; sheetIndex: number; date1904: boolean }): void {
      sheetIndex = sheet.sheetIndex;
      label = `Sheet ${sheet.sheetIndex + 1}`;
      date1904 = sheet.date1904;
      sectionState = initSectionBannerState(sheet.name);
      sheetContext = sectionState.context;
      warnedOtherForms = new Set<string>();
      warnedNoCoverageHeaders = new Set<number>();
      resetIncomeSectionSheet(incomeAcc);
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
      finalizeSheetIncomeBlocks(
        incomeAcc.blocks,
        sheetIndex,
        label,
        explicitBroker,
        broker,
        sheetIdentityCollector,
        options.incomeIdentities,
        result.form1099Divs,
        result.form1099Ints,
        pendingWorkbookPayerRecords,
        pendingWorkbookIdentityRecords,
        result.warnings,
      );
      if (sheetContext && (sheetContext === "div" || sheetContext === "int") && !incomeAcc.blocks.length) {
        result.warnings.push(`${label}: no 1099-${sheetContext.toUpperCase()} box rows recognized`);
      }
    },

    finish(): ExcelImportResult {
      finalizeWorkbookIncomeIdentities(
        explicitBroker,
        workbookIdentityCollector,
        options.incomeIdentities,
        pendingWorkbookPayerRecords,
        pendingWorkbookIdentityRecords,
      );
      if (!result.capitalLots.length && !result.form1099Divs.length && !result.form1099Ints.length && !incomeAcc.incomeRowsSeen) {
        const detail = incomeAcc.malformedWarnings.length > 0 ? `; ${incomeAcc.malformedWarnings.join("; ")}` : "";
        throw new Error(`Spreadsheet has no 1099-B lot table and no 1099-DIV or 1099-INT box rows${detail}`);
      }
      return result;
    },
  };
}
