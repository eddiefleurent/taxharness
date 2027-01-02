import type { CapitalLot } from "../tax/core/schemas.js";
import { type ActiveSection, type CapitalRowsOptions, createActiveSection, parseCapitalLotRow } from "./broker-csv.js";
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
import {
  applySectionFallbacksToRow,
  type FormContext,
  isAccountMetadataBannerRow,
  isBannerFootnoteRow,
  type RowFallbackFill,
  reconcileSectionStateForHeader,
  resolveLotBlockColumns,
  type SectionBannerState,
} from "./excel-banners.js";

export interface ActiveLotBlock {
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

export function createActiveLotBlock(
  row: string[],
  headerRowIndex: number,
  hasError: boolean,
  sectionState: SectionBannerState,
  broker: string,
  filename: string,
  sheetIndex: number,
  label: string,
  lotStartIndex: number,
  reconcileHeader = true,
): ActiveLotBlock {
  const headerCols = columnsFor(row);
  if (isSplitGainsSummary(headerCols)) {
    throw new Error("Spreadsheet contains position totals. Export the individual tax lots.");
  }
  if (reconcileHeader) reconcileSectionStateForHeader(row, headerCols, sectionState);
  const resolved = resolveLotBlockColumns(row, headerCols, sectionState);
  const { effectiveHeaders, effectiveCols } = resolved;
  const explicitSource = sectionState.context === "da" ? "crypto" : undefined;
  const defaultSource = inferDefaultSource(effectiveCols, effectiveHeaders, [], broker, filename, explicitSource);
  const section = createActiveSection(effectiveHeaders, effectiveCols, broker, defaultSource, false, undefined, filename);
  const lotOptions: CapitalRowsOptions = {
    kind: "Spreadsheet",
    ...(explicitSource ? { source: explicitSource } : {}),
    rowLabel: (r) => `${label} row ${r + 1}`,
    lotId: (source, r) => `xls-${source === "crypto" ? "crypto" : "lot"}-${sheetIndex + 1}-${r + 1}`,
  };
  return {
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
    lotStartIndex,
    errorRows: hasError ? [headerRowIndex] : [],
    warnings: [],
    warnedMissingCoverage: new Set<ActiveSection>(),
    sawDaBox: false,
    blankLotIndices: [],
    blankRowIndices: [],
    blankDefaultedCovered: [],
  };
}

export function flushActiveLotBlock(
  active: ActiveLotBlock,
  capitalLots: readonly CapitalLot[],
  warnings: string[],
  label: string,
  warnedNoCoverageHeaders: Set<number>,
): void {
  let hasCrypto = false;
  let has1099B = false;
  for (let i = active.lotStartIndex; i < capitalLots.length; i++) {
    const lot = capitalLots[i];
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
    warnings.push(`${label} row ${errRow + 1}: spreadsheet formula error cell in ${lotForm} row; verify amounts manually`);
  }
  for (const warning of active.warnings) warnings.push(warning);
}

export function appendLotBlockRow(
  active: ActiveLotBlock,
  row: string[],
  rowIndex: number,
  filledCells: string[],
  hasError: boolean,
  hasNumericProceeds: boolean,
  hasNumericBasis: boolean,
  hasSoldDate: boolean,
  broker: string,
  sectionState: SectionBannerState,
  capitalLots: CapitalLot[],
): void {
  if (hasError) active.errorRows.push(rowIndex);
  if (filledCells.length <= 1) return;
  if (!hasNumericProceeds && !hasNumericBasis && !hasSoldDate && isBannerFootnoteRow(filledCells)) return;
  if (!hasNumericBasis && !hasSoldDate && isAccountMetadataBannerRow(filledCells)) return;
  const padded = row.length < active.rawHeaders.length ? [...row, ...Array<string>(active.rawHeaders.length - row.length).fill("")] : row;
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
        const lot = lotIdx !== undefined ? capitalLots[lotIdx] : undefined;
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
  const beforeCount = capitalLots.length;
  parseCapitalLotRow(
    preparedRow,
    rowIndex,
    active.section,
    broker,
    active.lotOptions,
    active.normalizeNegativeBasis,
    capitalLots,
    active.warnings,
    active.warnedMissingCoverage,
  );
  if (capitalLots.length > beforeCount) {
    sectionState.coverageHadLots = true;
    if (active.appendNotReported || appliedFallbackNotReported) {
      const added = capitalLots[beforeCount];
      if (added) {
        added.reportedOn1099B = false;
        added.covered = false;
      }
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
}
