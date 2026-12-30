import type { CapitalLot, Form1099Div, Form1099Int } from "../tax/core/schemas.js";
import { type ActiveSection, type CapitalRowsOptions, createActiveSection, isCapitalHeaderRow, parseCapitalLotRow } from "./broker-csv.js";
import { allowsSubCentLots, inferDefaultSource } from "./broker-csv-checks.js";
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
import {
  applySectionBanner,
  applySectionFallbacksToRow,
  boxAttributes,
  detectBannerRow,
  type FormContext,
  initSectionBannerState,
  isAccountMetadataBannerRow,
  isBannerFootnoteRow,
  isDateLikeCell,
  type RowFallbackFill,
  resolveLotBlockColumns,
  type SectionBannerState,
} from "./excel-banners.js";
import { cellText, parseMoneyOrNull } from "./excel-cell.js";
import {
  buildIncomeRecord,
  type ExcelImportOptions,
  IncomeIdentityCollector,
  type IncomeSectionAccumulator,
  processIncomeBoxRow,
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
  hasCoverage: boolean;
  appendValues: string[];
  appendNotReported: boolean;
  fallbackFill: RowFallbackFill;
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
  const incomeAcc: IncomeSectionAccumulator = { block: undefined, blocks: [], pendingUnsupported: 0, incomeRowsSeen: 0 };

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
    let hasCrypto = false;
    let has1099B = false;
    for (let i = active.lotStartIndex; i < result.capitalLots.length; i++) {
      const lot = result.capitalLots[i];
      if (!lot) continue;
      if (lot.source === "crypto") hasCrypto = true;
      else if (lot.source === "1099-b") has1099B = true;
      if (hasCrypto && has1099B) break;
    }
    if (!active.hasCoverage && !active.coverageColumn && has1099B && !warnedNoCoverageHeaders.has(active.headerRowIndex)) {
      warnedNoCoverageHeaders.add(active.headerRowIndex);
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
    if (isSplitGainsSummary(headerCols)) {
      throw new Error("Spreadsheet contains position totals. Export the individual tax lots.");
    }
    const resolved = resolveLotBlockColumns(row, headerCols, sectionState);
    const { effectiveHeaders, effectiveCols } = resolved;
    const explicitSource = sectionState.context === "da" ? "crypto" : undefined;
    const defaultSource = inferDefaultSource(effectiveCols, effectiveHeaders, [], broker, filename, explicitSource);
    const section = createActiveSection(effectiveHeaders, effectiveCols, broker, defaultSource, false, undefined, filename);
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
      hasCoverage: Boolean(sectionState.box || sectionState.coverage),
      appendValues: resolved.appendValues,
      appendNotReported: resolved.appendNotReported,
      fallbackFill: resolved.fallbackFill,
      coverageColumn: resolved.coverageColumn,
      section,
      lotOptions,
      normalizeNegativeBasis: detectBrokerDialect(effectiveHeaders, broker, filename) === "ibkr",
      blockContext: sectionState.context,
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
    const activeBasisCell =
      activeLotBlock && activeLotBlock.effectiveCols.basis >= 0 ? (row[activeLotBlock.effectiveCols.basis] ?? "") : "";
    const activeSoldCell = activeLotBlock && activeLotBlock.effectiveCols.sold >= 0 ? (row[activeLotBlock.effectiveCols.sold] ?? "") : "";
    const allowSubCent =
      activeLotBlock !== undefined &&
      allowsSubCentLots(activeLotBlock.section, activeLotBlock.normalizeNegativeBasis, activeLotBlock.blockContext === "da");
    const hasNumericProceeds = activeProceedsCell !== "" && typeof parseMoneyOrNull(activeProceedsCell, allowSubCent) === "number";
    const hasNumericBasis = activeBasisCell !== "" && typeof parseMoneyOrNull(activeBasisCell, allowSubCent) === "number";
    const hasSoldDate = activeSoldCell !== "" && isDateLikeCell(activeSoldCell);
    const isHeader = filledCount >= 3 && !hasNumericProceeds && isCapitalHeaderRow(row);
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
    const hasBannerUpdate = Boolean(banner && (banner.context || banner.box || banner.term || banner.coverage || banner.digital));

    let reopen: { headers: string[]; headerRowIndex: number } | undefined;
    if (activeLotBlock) {
      const isRedundantSameFormBanner =
        banner !== undefined &&
        banner.context === (isDigitalContext ? "da" : "b") &&
        banner.box === undefined &&
        banner.term === undefined &&
        banner.coverage === undefined &&
        !banner.digital;
      if (isHeader) {
        if (row.join("\u0000").toLowerCase() !== activeLotBlock.headerKey) {
          flushLotBlock();
        } else {
          if (result.capitalLots.length === activeLotBlock.lotStartIndex) activeLotBlock.headerRowIndex = rowIndex;
          if (hasError) activeLotBlock.errorRows.push(rowIndex);
          return;
        }
      } else if (isRedundantSameFormBanner || banner?.ambiguous) {
        return;
      } else if (hasBannerUpdate) {
        reopen = { headers: activeLotBlock.rawHeaders, headerRowIndex: activeLotBlock.headerRowIndex };
        flushLotBlock();
      } else {
        if (hasError) activeLotBlock.errorRows.push(rowIndex);
        if (filledCount <= 1) return;
        if (!hasNumericProceeds && !hasNumericBasis && !hasSoldDate && isBannerFootnoteRow(filledCells)) return;
        if (!hasNumericBasis && !hasSoldDate && isAccountMetadataBannerRow(filledCells)) return;
        const active = activeLotBlock;
        const padded =
          row.length < active.rawHeaders.length ? [...row, ...Array<string>(active.rawHeaders.length - row.length).fill("")] : row;
        const preparedRow = active.appendValues.length > 0 ? [...padded, ...active.appendValues] : [...padded];
        const appliedFallbackNotReported = applySectionFallbacksToRow(
          preparedRow,
          active.effectiveCols,
          active.fallbackFill,
          normalizeOptionalPlaceholder,
        );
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
        if (result.capitalLots.length > beforeCount) {
          sectionState.coverageHadLots = true;
          if (active.appendNotReported || appliedFallbackNotReported) {
            const added = result.capitalLots[beforeCount];
            if (added) added.reportedOn1099B = false;
          }
          if (trackBlankBox) {
            const rawNoncovered = noncovIdx >= 0 ? normalizeOptionalPlaceholder(preparedRow[noncovIdx] ?? "", "coverage") : "";
            const coverageFlag = coveredStatus(rawCoverage || rawBox);
            const explicitCryptoCovered =
              rawCoverage || !rawNoncovered ? coverageFlag === true : coveredStatusFromNoncovered(rawNoncovered) === true;
            active.blankLotIndices.push(beforeCount);
            active.blankRowIndices.push(rowIndex);
            active.blankDefaultedCovered.push(explicitCryptoCovered ? 0 : 1);
          }
        }
        return;
      }
    }

    if (filledCount === 0 && !hasError) return;

    if (banner) {
      const titleContext = banner.context;
      if (hasBannerUpdate) {
        if (applySectionBanner(sectionState, banner, rowIndex, isDigitalContext)) {
          incomeAcc.block = undefined;
          incomeAcc.pendingUnsupported = 0;
        }
      }
      if (reopen && (!titleContext || titleContext === "b" || titleContext === "da")) {
        openLotBlock(reopen.headers, reopen.headerRowIndex, false);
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
      incomeAcc.block = undefined;
      incomeAcc.blocks = [];
      incomeAcc.pendingUnsupported = 0;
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
      for (const b of incomeAcc.blocks) {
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
      if (sheetContext && (sheetContext === "div" || sheetContext === "int") && !incomeAcc.blocks.length) {
        result.warnings.push(`${label}: no 1099-${sheetContext.toUpperCase()} box rows recognized`);
      }
    },

    finish(): ExcelImportResult {
      if (!explicitBroker && pendingWorkbookPayerRecords.length > 0) {
        const workbookPayer = workbookIdentityCollector.resolvePayer();
        if (workbookPayer) {
          for (const record of pendingWorkbookPayerRecords) record.payer = workbookPayer;
        }
      }
      if (options.incomeIdentities && pendingWorkbookIdentityRecords.length > 0) {
        const workbookIdentity = workbookIdentityCollector.resolve();
        if (workbookIdentity) {
          for (const record of pendingWorkbookIdentityRecords) options.incomeIdentities.set(record, workbookIdentity);
        }
      }
      if (!result.capitalLots.length && !result.form1099Divs.length && !result.form1099Ints.length && !incomeAcc.incomeRowsSeen) {
        throw new Error("Spreadsheet has no 1099-B lot table and no 1099-DIV or 1099-INT box rows");
      }
      return result;
    },
  };
}
