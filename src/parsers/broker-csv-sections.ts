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
  resolveLotBlockColumns,
} from "./excel-banners.js";
import { parseMoneyOrNull } from "./excel-cell.js";
import { classifyIbkrDataDiscriminator, findIbkrAssetCategoryCol, readIbkrAssetCategory } from "./ibkr-cent-total.js";

const YEAR_CELL_RE = /^(?:19|20)\d{2}$/;

interface CsvSectionPrescan {
  digitalHeaders: ReadonlySet<number>;
  ibkrOrderCategoriesByHeader: ReadonlyMap<number, ReadonlySet<string>>;
  firstHeaderIndex: number;
}

export function createCsvPrescanner(isHeaderRow: (row: string[]) => boolean) {
  let firstHeaderIndex = -1;
  let activeHeader = -1;
  let boxIndex = -1;
  let discIndex = -1;
  let assetCatIndex = -1;
  const digitalHeaders = new Set<number>();
  const ibkrOrderCategoriesByHeader = new Map<number, Set<string>>();

  const onRow = (row: string[], index: number): void => {
    if (isHeaderRow(row)) {
      if (firstHeaderIndex < 0) firstHeaderIndex = index;
      activeHeader = index;
      boxIndex = columnsFor(row).box;
      const normalizedHeaders = row.map(normalizeHeader);
      discIndex = normalizedHeaders.indexOf("datadiscriminator");
      assetCatIndex = findIbkrAssetCategoryCol(normalizedHeaders);
      return;
    }
    if (activeHeader < 0) return;
    if (boxIndex >= 0 && !digitalHeaders.has(activeHeader)) {
      const box = reportingBox(row[boxIndex] ?? "");
      if (box !== undefined && isDigitalAssetBox(box)) digitalHeaders.add(activeHeader);
    }
    if (discIndex >= 0 && classifyIbkrDataDiscriminator(row[discIndex] ?? "") === "order") {
      let categories = ibkrOrderCategoriesByHeader.get(activeHeader);
      if (!categories) {
        categories = new Set<string>();
        ibkrOrderCategoriesByHeader.set(activeHeader, categories);
      }
      categories.add(readIbkrAssetCategory(row, assetCatIndex));
    }
  };

  const result = (): CsvSectionPrescan => ({ digitalHeaders, ibkrOrderCategoriesByHeader, firstHeaderIndex });

  return { onRow, result };
}

interface ActiveCsvBlock {
  rawHeaders: string[];
  headerKey: string;
  headerIndex: number;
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
  let activeBlock: ActiveCsvBlock | undefined;
  let firstDialect: BrokerDialect | undefined;

  const openBlock = (rawHeaders: string[], headerIndex: number): void => {
    const rawCols = columnsFor(rawHeaders);
    if (isSplitGainsSummary(rawCols)) throw new Error(`${kind} contains position totals. Export the individual tax lots.`);
    const resolved = resolveLotBlockColumns(rawHeaders, rawCols, sectionState);
    const explicitSource = options.source ?? (sectionState.context === "da" ? "crypto" : undefined);
    const defaultSource =
      explicitSource ??
      (prescan.digitalHeaders.has(headerIndex)
        ? "crypto"
        : inferDefaultSource(resolved.effectiveCols, resolved.effectiveHeaders, [], broker, filename, undefined));
    const orderCats = prescan.ibkrOrderCategoriesByHeader.get(headerIndex);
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
      headerIndex,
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
    const filledCells = row.filter((cell) => cell !== "");
    const filledCount = filledCells.length;
    const activeProceedsCell =
      activeBlock && activeBlock.effectiveCols.proceeds >= 0 ? (row[activeBlock.effectiveCols.proceeds] ?? "") : "";
    const activeBasisCell = activeBlock && activeBlock.effectiveCols.basis >= 0 ? (row[activeBlock.effectiveCols.basis] ?? "") : "";
    const activeSoldCell = activeBlock && activeBlock.effectiveCols.sold >= 0 ? (row[activeBlock.effectiveCols.sold] ?? "") : "";
    const allowSubCent =
      activeBlock !== undefined &&
      allowsSubCentLots(activeBlock.section, activeBlock.normalizeNegativeBasis, activeBlock.blockContext === "da");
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
        ((sectionState.box !== undefined && boxAttributes(sectionState.box).digital) ||
          activeBlock?.blockContext === "da" ||
          activeBlock?.section.defaultSource === "crypto"));
    const banner = !isHeader && !skipBanner ? detectBannerRow(filledCells, isDigitalContext, singleTextRow) : undefined;
    const hasBannerUpdate = Boolean(
      banner && (banner.context || banner.box || banner.term || banner.coverage || banner.digital || banner.ambiguous),
    );

    if (isHeader) {
      if (activeBlock && row.join("\u0000").toLowerCase() === activeBlock.headerKey) return;
      openBlock(row, i);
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
      const prevHeaders = activeBlock ? { headers: activeBlock.rawHeaders, headerIndex: activeBlock.headerIndex } : undefined;
      applySectionBanner(sectionState, banner, i, isDigitalContext);
      if (sectionState.context === "other" && sectionState.otherForm) {
        activeBlock = undefined;
        if (!warnedOtherForms.has(sectionState.otherForm)) {
          warnedOtherForms.add(sectionState.otherForm);
          warnings.push(`${label}: unsupported ${sectionState.otherForm} section ignored; enter manually if applicable`);
        }
        return;
      }
      if (banner.context === "div" || banner.context === "int") {
        activeBlock = undefined;
        return;
      }
      if (prevHeaders && (!banner.context || banner.context === "b" || banner.context === "da")) {
        openBlock(prevHeaders.headers, prevHeaders.headerIndex);
      }
      return;
    }

    if (!activeBlock) return;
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
        if (added) added.reportedOn1099B = false;
      }
    }
  };

  const finalize = (): CapitalCsvResult => ({ capitalLots, warnings, dialect: firstDialect });

  return { onRow, finalize };
}
