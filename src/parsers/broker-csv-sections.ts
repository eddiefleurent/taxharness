import type { CapitalLot } from "../tax/core/schemas.js";
import {
  type ActiveSection,
  allowsSubCentLots,
  type CapitalCsvResult,
  type CapitalLotRowParser,
  type CapitalRowsOptions,
  createActiveSection,
  inferDefaultSource,
} from "./broker-csv-checks.js";
import { createCsvIncomeSectionProcessor } from "./broker-csv-income-section.js";
import {
  type BrokerDialect,
  type CapitalColumns,
  columnsFor,
  detectBrokerDialect,
  isDigitalAssetBox,
  isSplitGainsSummary,
  normalizeHeader,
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
  isDateLikeCell,
  type RowFallbackFill,
  reconcileSectionStateForHeader,
  resolveLotBlockColumns,
  type SectionBannerState,
} from "./excel-banners.js";
import { parseMoneyOrNull } from "./excel-cell.js";
import { classifyIbkrDataDiscriminator, findIbkrAssetCategoryCol, readIbkrAssetCategory } from "./ibkr-cent-total.js";

const YEAR_CELL_RE = /^(?:19|20)\d{2}$/;

interface CsvSectionPrescan {
  digitalBlocks: ReadonlySet<number>;
  ibkrOrderCategoriesByBlock: ReadonlyMap<number, ReadonlySet<string>>;
  firstHeaderIndex: number;
}

function classifyCsvSectionRow(
  row: string[],
  activeCols: CapitalColumns | undefined,
  allowSubCent: boolean,
  sectionState: SectionBannerState,
  activeBlockContext: FormContext | undefined,
  activeIsCrypto: boolean,
  isHeaderRow: (row: string[]) => boolean,
) {
  const filledCells = row.filter((cell) => cell !== "");
  const filledCount = filledCells.length;
  const activeProceedsCell = activeCols && activeCols.proceeds >= 0 ? (row[activeCols.proceeds] ?? "") : "";
  const activeBasisCell = activeCols && activeCols.basis >= 0 ? (row[activeCols.basis] ?? "") : "";
  const activeSoldCell = activeCols && activeCols.sold >= 0 ? (row[activeCols.sold] ?? "") : "";
  const hasNumericProceeds = activeProceedsCell !== "" && typeof parseMoneyOrNull(activeProceedsCell, allowSubCent) === "number";
  const hasNumericBasis = activeBasisCell !== "" && typeof parseMoneyOrNull(activeBasisCell, allowSubCent) === "number";
  const hasSoldDate = activeSoldCell !== "" && isDateLikeCell(activeSoldCell);
  const isHeader = !hasNumericProceeds && isHeaderRow(row);
  const singleTextRow = filledCount === 1 && parseMoneyOrNull(filledCells[0] ?? "") === undefined;
  const skipBanner =
    hasNumericProceeds && filledCount > 1 && (!YEAR_CELL_RE.test(activeProceedsCell.trim()) || hasNumericBasis || hasSoldDate);
  const isDigitalContext =
    sectionState.context === "da" ||
    (sectionState.context !== "b" &&
      ((sectionState.box !== undefined && boxAttributes(sectionState.box).digital) || activeBlockContext === "da" || activeIsCrypto));
  const banner = !isHeader && !skipBanner ? detectBannerRow(filledCells, isDigitalContext, singleTextRow) : undefined;
  const hasBannerUpdate = Boolean(
    banner && (banner.context || banner.box || banner.term || banner.coverage || banner.digital || banner.ambiguous),
  );
  return { isHeader, isDigitalContext, banner, hasBannerUpdate };
}

export function createCsvPrescanner(isHeaderRow: (row: string[]) => boolean) {
  const sectionState = initSectionBannerState("");
  let firstHeaderIndex = -1;
  let nextBlockId = 0;
  let activeBlockId = -1;
  let activeHeaderKey = "";
  let activeCols: CapitalColumns | undefined;
  let activeBlockContext: FormContext | undefined;
  let activeIsCrypto = false;
  let activeIsIbkr = false;
  let boxIndex = -1;
  let discIndex = -1;
  let assetCatIndex = -1;
  const digitalBlocks = new Set<number>();
  const ibkrOrderCategoriesByBlock = new Map<number, Set<string>>();

  const onRow = (row: string[], index: number): void => {
    if (row.every((field) => !field)) return;
    const { isHeader, isDigitalContext, banner, hasBannerUpdate } = classifyCsvSectionRow(
      row,
      activeCols,
      activeIsCrypto || activeIsIbkr,
      sectionState,
      activeBlockContext,
      activeIsCrypto,
      isHeaderRow,
    );
    if (isHeader) {
      const key = row.join("\u0000").toLowerCase();
      if (activeBlockId >= 0 && key === activeHeaderKey) return;
      if (firstHeaderIndex < 0) firstHeaderIndex = index;
      const cols = columnsFor(row);
      reconcileSectionStateForHeader(row, cols, sectionState);
      activeBlockId = nextBlockId++;
      activeHeaderKey = key;
      activeCols = cols;
      activeBlockContext = sectionState.context;
      activeIsCrypto = sectionState.context === "da" || cols.has1099DaHeaders;
      activeIsIbkr = detectBrokerDialect(row, "", "") === "ibkr";
      boxIndex = cols.box;
      const normalizedHeaders = row.map(normalizeHeader);
      discIndex = normalizedHeaders.indexOf("datadiscriminator");
      assetCatIndex = findIbkrAssetCategoryCol(normalizedHeaders);
      return;
    }
    if (hasBannerUpdate && banner) {
      const isRedundantSameFormBanner =
        activeBlockId >= 0 &&
        banner.context === (isDigitalContext ? "da" : "b") &&
        !banner.box &&
        !banner.term &&
        !banner.coverage &&
        !banner.digital &&
        !banner.ambiguous;
      if (isRedundantSameFormBanner) return;
      const hadActive = activeBlockId >= 0;
      applySectionBanner(sectionState, banner, index, isDigitalContext);
      if (sectionState.context === "other" || banner.context === "div" || banner.context === "int") {
        activeBlockId = -1;
        activeHeaderKey = "";
        activeCols = undefined;
        activeBlockContext = undefined;
        activeIsCrypto = false;
        activeIsIbkr = false;
        return;
      }
      if (hadActive && (!banner.context || banner.context === "b" || banner.context === "da")) {
        activeBlockId = nextBlockId++;
        activeBlockContext = sectionState.context;
        activeIsCrypto = sectionState.context === "da" || Boolean(activeCols?.has1099DaHeaders);
      }
      return;
    }
    if (activeBlockId < 0) return;
    if (boxIndex >= 0 && !digitalBlocks.has(activeBlockId)) {
      const box = reportingBox(row[boxIndex] ?? "");
      if (box !== undefined && isDigitalAssetBox(box)) digitalBlocks.add(activeBlockId);
    }
    if (discIndex >= 0 && classifyIbkrDataDiscriminator(row[discIndex] ?? "") === "order") {
      let categories = ibkrOrderCategoriesByBlock.get(activeBlockId);
      if (!categories) {
        categories = new Set<string>();
        ibkrOrderCategoriesByBlock.set(activeBlockId, categories);
      }
      categories.add(readIbkrAssetCategory(row, assetCatIndex));
    }
  };

  const result = (): CsvSectionPrescan => ({ digitalBlocks, ibkrOrderCategoriesByBlock, firstHeaderIndex });

  return { onRow, result };
}

interface ActiveCsvBlock {
  rawHeaders: string[];
  headerKey: string;
  rawCols: CapitalColumns;
  effectiveCols: CapitalColumns;
  appendValues: string[];
  appendNotReported: boolean;
  fallbackFill: RowFallbackFill;
  section: ActiveSection;
  normalizeNegativeBasis: boolean;
  blockContext: FormContext | undefined;
}

export function createCsvSectionProcessor(
  broker: string,
  filename: string,
  options: CapitalRowsOptions,
  isHeaderRow: (row: string[]) => boolean,
  parseRow: CapitalLotRowParser,
  prescan: CsvSectionPrescan,
) {
  const kind = options.kind ?? "CSV";
  const sectionState = initSectionBannerState("");
  const capitalLots: CapitalLot[] = [];
  const warnings: string[] = [];
  const warnedMissingCoverage = new Set<ActiveSection>();
  const warnedOtherForms = new Set<string>();
  const incomeProcessor = createCsvIncomeSectionProcessor(broker, options);
  let nextBlockId = 0;
  let activeBlock: ActiveCsvBlock | undefined;
  let firstDialect: BrokerDialect | undefined;

  const openBlock = (rawHeaders: string[], blockId: number, reconcileHeader: boolean): void => {
    const rawCols = columnsFor(rawHeaders);
    if (isSplitGainsSummary(rawCols)) throw new Error(`${kind} contains position totals. Export the individual tax lots.`);
    if (reconcileHeader) reconcileSectionStateForHeader(rawHeaders, rawCols, sectionState);
    const resolved = resolveLotBlockColumns(rawHeaders, rawCols, sectionState);
    const explicitSource =
      options.source ?? (sectionState.context === "da" ? "crypto" : sectionState.context === "b" ? "1099-b" : undefined);
    const defaultSource =
      explicitSource ??
      (prescan.digitalBlocks.has(blockId)
        ? "crypto"
        : inferDefaultSource(resolved.effectiveCols, resolved.effectiveHeaders, [], broker, filename, undefined));
    const orderCats = prescan.ibkrOrderCategoriesByBlock.get(blockId);
    const section = createActiveSection(
      resolved.effectiveHeaders,
      resolved.effectiveCols,
      broker,
      defaultSource,
      false,
      orderCats,
      filename,
    );
    const blockDialect = detectBrokerDialect(resolved.effectiveHeaders, broker, filename);
    firstDialect ??= blockDialect;
    activeBlock = {
      rawHeaders,
      headerKey: rawHeaders.join("\u0000").toLowerCase(),
      rawCols,
      effectiveCols: resolved.effectiveCols,
      appendValues: resolved.appendValues,
      appendNotReported: resolved.appendNotReported,
      fallbackFill: resolved.fallbackFill,
      section,
      normalizeNegativeBasis: blockDialect === "ibkr",
      blockContext: sectionState.context,
    };
  };

  const prepareRow = (block: ActiveCsvBlock, row: string[]): { preparedRow: string[]; appliedFallbackNotReported: boolean } => {
    const minCols = Math.max(block.rawCols.proceeds, block.rawCols.basis);
    let preparedRow: string[];
    if (block.appendValues.length === 0) {
      const hasFallback = Boolean(block.fallbackFill.box || block.fallbackFill.coverage || block.fallbackFill.term);
      preparedRow = hasFallback && row.length > minCols ? [...row] : row;
    } else if (row.length <= minCols) {
      preparedRow = row;
    } else if (row.length < block.rawHeaders.length) {
      preparedRow = [...row, ...Array<string>(block.rawHeaders.length - row.length).fill(""), ...block.appendValues];
    } else if (row.length === block.rawHeaders.length) {
      preparedRow = [...row, ...block.appendValues];
    } else {
      const extra = row.slice(block.rawHeaders.length);
      const hasExtraNonEmpty = extra.some((cell) => cell.trim() !== "");
      preparedRow = hasExtraNonEmpty
        ? [...row.slice(0, block.rawHeaders.length), ...block.appendValues, ...extra]
        : [...row.slice(0, block.rawHeaders.length), ...block.appendValues];
    }
    const appliedFallbackNotReported =
      preparedRow.length > minCols
        ? applySectionFallbacksToRow(preparedRow, block.effectiveCols, block.fallbackFill, normalizeOptionalPlaceholder)
        : false;
    return { preparedRow, appliedFallbackNotReported };
  };

  const onRow = (row: string[], i: number): void => {
    if (row.every((field) => !field)) return;
    const allowSubCent =
      activeBlock !== undefined &&
      allowsSubCentLots(activeBlock.section, activeBlock.normalizeNegativeBasis, activeBlock.blockContext === "da");
    const { isHeader, isDigitalContext, banner, hasBannerUpdate } = classifyCsvSectionRow(
      row,
      activeBlock?.effectiveCols,
      allowSubCent,
      sectionState,
      activeBlock?.blockContext,
      activeBlock?.section.defaultSource === "crypto",
      isHeaderRow,
    );

    if (isHeader) {
      if (activeBlock && row.join("\u0000").toLowerCase() === activeBlock.headerKey) return;
      incomeProcessor.closeSection();
      openBlock(row, nextBlockId++, true);
      return;
    }

    if (hasBannerUpdate && banner) {
      const isRedundantSameFormBanner =
        activeBlock !== undefined &&
        banner.context === (isDigitalContext ? "da" : "b") &&
        !banner.box &&
        !banner.term &&
        !banner.coverage &&
        !banner.digital &&
        !banner.ambiguous;
      if (isRedundantSameFormBanner) return;
      const label = options.rowLabel?.(i) ?? `CSV record ${i + 1}`;
      if (banner.ambiguous) {
        warnings.push(
          `${label}: ambiguous section banner cleared active reporting box/coverage; verify holding period and covered status before filing`,
        );
      }
      const prevHeaders = activeBlock?.rawHeaders;
      applySectionBanner(sectionState, banner, i, isDigitalContext);
      if (sectionState.context === "other" && sectionState.otherForm) {
        activeBlock = undefined;
        incomeProcessor.closeSection();
        if (!warnedOtherForms.has(sectionState.otherForm)) {
          warnedOtherForms.add(sectionState.otherForm);
          warnings.push(`${label}: unsupported ${sectionState.otherForm} section ignored; enter manually if applicable`);
        }
        return;
      }
      if (banner.context === "div" || banner.context === "int") {
        activeBlock = undefined;
        incomeProcessor.openSection(banner.context, row, label);
        return;
      }
      incomeProcessor.closeSection();
      if (prevHeaders && (!banner.context || banner.context === "b" || banner.context === "da")) {
        openBlock(prevHeaders, nextBlockId++, false);
      }
      return;
    }

    if (!activeBlock) {
      if (sectionState.context !== "other") incomeProcessor.onRow(row, i);
      return;
    }
    const { preparedRow, appliedFallbackNotReported } = prepareRow(activeBlock, row);
    const beforeCount = capitalLots.length;
    parseRow(
      preparedRow,
      i,
      activeBlock.section,
      broker,
      options,
      activeBlock.normalizeNegativeBasis,
      capitalLots,
      warnings,
      warnedMissingCoverage,
    );
    if (capitalLots.length > beforeCount) {
      sectionState.coverageHadLots = true;
      if (activeBlock.appendNotReported || appliedFallbackNotReported) {
        const added = capitalLots[beforeCount];
        if (added) {
          added.reportedOn1099B = false;
          added.covered = false;
        }
      }
    }
  };

  const finalize = (): CapitalCsvResult => {
    const income = incomeProcessor.finalize();
    return {
      capitalLots,
      ...(income.form1099Ints.length > 0 ? { form1099Ints: income.form1099Ints } : {}),
      ...(income.form1099Divs.length > 0 ? { form1099Divs: income.form1099Divs } : {}),
      warnings: [...warnings, ...income.warnings],
      dialect: firstDialect,
    };
  };

  return { onRow, finalize, hasRecognizedIncome: incomeProcessor.hasRecognizedIncome };
}
