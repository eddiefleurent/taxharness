import { parseHoldingPeriod } from "../tax/index.js";
import { type CapitalColumns, columnsFor, normalizeHeader, reportingBox } from "./broker-dialects.js";

export type FormContext = "b" | "da" | "div" | "int" | "other";
export type SectionTerm = "short" | "long";
export type SectionCoverage = "covered" | "noncovered" | "not_reported";

export interface SectionBannerState {
  context: FormContext | undefined;
  otherForm: string | undefined;
  otherSectionRow: number | undefined;
  box: string | undefined;
  term: SectionTerm | undefined;
  coverage: SectionCoverage | undefined;
  outerCoverage: SectionCoverage | undefined;
  coverageHadLots: boolean;
  sawFormBanner: boolean;
}

export interface RowFallbackFill {
  box: string | undefined;
  coverage: SectionCoverage | undefined;
  term: SectionTerm | undefined;
}

interface ResolvedLotColumns {
  effectiveHeaders: string[];
  effectiveCols: CapitalColumns;
  appendValues: string[];
  appendNotReported: boolean;
  fallbackFill: RowFallbackFill;
  coverageColumn: boolean;
}

const STRONG_1099B_HEADERS = new Set([
  "1adescriptionofproperty",
  "1dproceeds",
  "1dnetproceeds",
  "1ecostorotherbasis",
  "1gwashsalelossdisallowed",
  "cusip",
  "cusipnumber",
]);

export function boxFromTermAndCoverage(term: SectionTerm, coverage: SectionCoverage, digital: boolean): string {
  if (coverage === "not_reported") return digital ? (term === "short" ? "I" : "L") : term === "short" ? "C" : "F";
  if (coverage === "noncovered") return digital ? (term === "short" ? "H" : "K") : term === "short" ? "B" : "E";
  return digital ? (term === "short" ? "G" : "J") : term === "short" ? "A" : "D";
}

export function boxAttributes(box: string): { term: SectionTerm; coverage: SectionCoverage; digital: boolean } {
  const upper = box.toUpperCase();
  const term: SectionTerm = "ABCGHI".includes(upper) ? "short" : "long";
  const coverage: SectionCoverage = "ADGJ".includes(upper) ? "covered" : "BEHK".includes(upper) ? "noncovered" : "not_reported";
  return { term, coverage, digital: "GHIJKL".includes(upper) };
}

export function clearLotSection(state: SectionBannerState, preserveOuter = false): void {
  state.box = state.term = state.coverage = undefined;
  if (!preserveOuter) state.outerCoverage = undefined;
  state.coverageHadLots = false;
}

export function reconcileSectionStateForHeader(row: string[], headerCols: CapitalColumns, state: SectionBannerState): void {
  if (state.context === "div" || state.context === "int" || state.context === "other") {
    clearLotSection(state);
    state.otherForm = undefined;
    state.otherSectionRow = undefined;
    state.context = headerCols.has1099DaHeaders ? "da" : undefined;
    return;
  }
  if (headerCols.has1099DaHeaders) {
    const incompatibleStock = state.context === "b" || (state.box !== undefined && !boxAttributes(state.box).digital);
    if (incompatibleStock) clearLotSection(state);
    state.context = "da";
    return;
  }
  const hasStrong1099B = headerCols.cusip >= 0 || row.some((cell) => STRONG_1099B_HEADERS.has(normalizeHeader(cell)));
  if (hasStrong1099B) {
    const incompatibleCrypto = state.context === "da" || (state.box !== undefined && boxAttributes(state.box).digital);
    if (incompatibleCrypto) clearLotSection(state);
    state.context = "b";
  }
}

export function resolveLotBlockColumns(row: string[], headerCols: CapitalColumns, state: SectionBannerState): ResolvedLotColumns {
  const coverageColumn = headerCols.box >= 0 || headerCols.covered >= 0 || headerCols.noncovered >= 0;
  const reportingColumn = coverageColumn || headerCols.brokerReported >= 0 || headerCols.nonBroker >= 0;
  const appendBox = state.box && !reportingColumn ? state.box : undefined;
  const appendCoverage = !appendBox && !coverageColumn && state.coverage ? state.coverage : undefined;
  const appendTerm = !appendBox && headerCols.box < 0 && headerCols.term < 0 && state.term ? state.term : undefined;
  const effectiveHeaders = [...row];
  const appendValues: string[] = [];
  if (appendBox !== undefined) {
    effectiveHeaders.push("Form 8949 Box");
    appendValues.push(appendBox);
  }
  if (appendCoverage !== undefined) {
    effectiveHeaders.push("Covered");
    appendValues.push(appendCoverage === "covered" ? "Covered" : "Noncovered");
  }
  if (appendTerm !== undefined) {
    effectiveHeaders.push("Term");
    appendValues.push(appendTerm === "short" ? "Short-Term" : "Long-Term");
  }
  const effectiveCols = appendValues.length > 0 ? columnsFor(effectiveHeaders) : headerCols;
  const appendNotReported =
    (appendCoverage === "not_reported" && !reportingColumn) ||
    (appendBox !== undefined && boxAttributes(appendBox).coverage === "not_reported");
  return {
    effectiveHeaders,
    effectiveCols,
    appendValues,
    appendNotReported,
    fallbackFill: {
      box: appendBox === undefined ? state.box : undefined,
      coverage:
        appendBox === undefined && (appendCoverage === undefined || (appendCoverage === "not_reported" && reportingColumn))
          ? state.coverage
          : undefined,
      term: appendBox === undefined && appendTerm === undefined ? state.term : undefined,
    },
    coverageColumn,
  };
}

export function applySectionFallbacksToRow(
  preparedRow: string[],
  cols: { box: number; covered: number; noncovered: number; term: number; brokerReported?: number; nonBroker?: number },
  fallback: RowFallbackFill,
  normalizePlaceholder: (raw: string, column: "box" | "coverage") => string,
): boolean {
  if (fallback.box === undefined && fallback.coverage === undefined && fallback.term === undefined) return false;
  const rawBox = cols.box >= 0 ? normalizePlaceholder(preparedRow[cols.box] ?? "", "box") : "";
  const rawCov = cols.covered >= 0 ? normalizePlaceholder(preparedRow[cols.covered] ?? "", "coverage") : "";
  const rawNoncov = cols.noncovered >= 0 ? normalizePlaceholder(preparedRow[cols.noncovered] ?? "", "coverage") : "";
  const rawBrokerReported =
    cols.brokerReported !== undefined && cols.brokerReported >= 0
      ? normalizePlaceholder(preparedRow[cols.brokerReported] ?? "", "box")
      : "";
  const rawNonBroker =
    cols.nonBroker !== undefined && cols.nonBroker >= 0 ? normalizePlaceholder(preparedRow[cols.nonBroker] ?? "", "box") : "";
  const rawTerm = cols.term >= 0 ? normalizePlaceholder(preparedRow[cols.term] ?? "", "box") : "";
  const hasRowCoverageOrBox = rawBox !== "" || rawCov !== "" || rawNoncov !== "";
  const hasExplicitReporting =
    rawBrokerReported !== "" || rawNonBroker !== "" || reportingBox(rawBox) !== undefined || reportingBox(rawCov) !== undefined;
  const fallbackNotReported =
    fallback.coverage === "not_reported" || (fallback.box !== undefined && boxAttributes(fallback.box).coverage === "not_reported");
  let appliedNotReported = false;
  let filledBox = false;
  if (!hasRowCoverageOrBox && !(hasExplicitReporting && fallbackNotReported)) {
    const explicitRowTerm = rawTerm !== "" ? parseHoldingPeriod(rawTerm) : undefined;
    if (cols.box >= 0) {
      if (fallback.box !== undefined) {
        const info = boxAttributes(fallback.box);
        preparedRow[cols.box] =
          explicitRowTerm !== undefined && explicitRowTerm !== info.term
            ? boxFromTermAndCoverage(explicitRowTerm, info.coverage, info.digital)
            : fallback.box;
        filledBox = true;
      } else if (fallback.coverage !== undefined) {
        preparedRow[cols.box] = fallback.coverage === "covered" ? "Covered" : "Noncovered";
        if (fallback.coverage === "not_reported") appliedNotReported = true;
      }
    } else if (fallback.coverage !== undefined) {
      if (cols.covered >= 0) {
        preparedRow[cols.covered] = fallback.coverage === "covered" ? "Covered" : "Noncovered";
        if (fallback.coverage === "not_reported") appliedNotReported = true;
      } else if (cols.noncovered >= 0) {
        preparedRow[cols.noncovered] = fallback.coverage === "covered" ? "No" : "Yes";
        if (fallback.coverage === "not_reported") appliedNotReported = true;
      }
    }
  }
  if (fallbackNotReported && !hasExplicitReporting) {
    appliedNotReported = true;
  }
  if (cols.term >= 0 && rawTerm === "" && !filledBox && rawBox === "" && fallback.term !== undefined) {
    preparedRow[cols.term] = fallback.term === "short" ? "Short-Term" : "Long-Term";
  }
  return appliedNotReported;
}
