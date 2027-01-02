import { parseDate, parseHoldingPeriod } from "../tax/index.js";
import { type CapitalColumns, columnsFor, isSummaryLabel, normalizeDateCell } from "./broker-dialects.js";
import { parseMoneyOrNull } from "./excel-cell.js";

export type FormContext = "b" | "da" | "div" | "int" | "other";
type SectionTerm = "short" | "long";
type SectionCoverage = "covered" | "noncovered" | "not_reported";

const UNSUPPORTED_1099_RE = /1099[\s-]*(MISC|OID|R|K|NEC|Q|SA|G)\b/;
const EXPLICIT_BOX_RE = /(?<!adjustment\s)\b(?:box|code|category)[\s:-]+([A-L])\b/gi;
const NONCOVERED_RE = /\bnon[\s-]*covered\b|\buncovered\b|\bbasis\s+(?:is\s+)?not\s+reported\b/i;
const NONCOVERED_GLOBAL_RE = /\bnon[\s-]*covered\b|\buncovered\b|\bbasis\s+(?:is\s+)?not\s+reported\b/gi;
const COVERED_RE = /\bcovered\b|\bbasis\s+(?:is\s+)?reported\b/i;
const NOT_REPORTED_RE =
  /\bnot\s+reported\s+(?:to\s+(?:the\s+)?irs|(?:to\s+you\s+)?on\s+(?:form\s+)?1099[\s-]*(?:b|da))\b|\b(?:form\s+)?1099[\s-]*(?:b|da)\s+not\s+(?:received|issued|reported)\b|\bno\s+(?:form\s+)?1099[\s-]*(?:b|da)\b|\bnon[\s-]*broker\b|\bunreported\b|\bself[\s-]*custod(?:y|ied)\b/i;
const DIGITAL_HINT_RE = /\b1099[\s-]*da\b|\bdigital\s+assets?\b|\bcrypto(?:currency)?\b/i;
const STANDALONE_DIGITAL_BANNER_RE =
  /^(?:(?:form\s+)?1099[\s-]*da|digital\s+assets?|crypto(?:currency)?)(?:\s+(?:transactions?|sales?|dispositions?|proceeds|gains?(?:\s+and\s+losses?)?|lots?|activity|summary|section|statement|holdings?))?(?:\s*[:\-–—(].*)?$/i;
const PROSE_NOTE_RE =
  /\b(?:held\s+in\s+your|are\s+not\s+reported|not\s+reported\s+on\s+this\s+(?:statement|report|form)|separate\s+statement|consult\s+your\s+tax|please\s+(?:see|refer))\b/i;
const SENTENCE_END_RE = /(?<!\b(?:no|sec|inc|corp|ltd|llc|co|dept|acct|u\.s))[.!?]\s*$/i;
const BANNER_FOOTNOTE_RE =
  /^(?:\*+|†|‡|(?:important\s+)?(?:note|notes|footnote|disclaimer)\b(?:\s*[:\-–—]|\s+|$)|important\s+notice\b(?:\s*[:\-–—]|\s+|$)|this\s+(?:report|statement|information|spreadsheet)\b|the\s+data\s+and\s+information\b|for\s+tax\s+(?:reporting|purposes)\b|brokerage\s+services\b|cost\s+basis\s+information\b|see\s+(?:form\s+)?1099\b)/i;
const METADATA_BANNER_LABEL_RE =
  /^(?:(?:tax|calendar|statement)\s+)?year$|^tin(?:\s+(?:number|no\.?|#))?$|^payer(?:['’]s)?(?:\s+(?:name|tin|id|federal\s+id(?:entification)?(?:\s+number)?|phone|telephone))?$|^recipient(?:['’]s)?(?:\s+(?:name|tin|id|account(?:\s+(?:number|no\.?|id|#))?))?$|^(?:account|acct)(?:\s+(?:number|no\.?|id|#|name|type))?$|^page(?:\s+(?:number|no\.?|#))?$|^section(?:\s+(?:number|no\.?|#))?$/i;
const ACCOUNT_PREFIX_BANNER_RE = /^(?:account|acct|portfolio|section)\s*(?:[:#-]|\s+[a-z0-9])/i;
const DATE_CELL_RE = /^(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/](?:\d{2}|\d{4}))$/;
const YEAR_CELL_RE = /^(?:19|20)\d{2}$/;

export function formContextOf(text: string): FormContext | undefined {
  const t = text.toUpperCase().replace(/\s+/g, " ");
  if (/1099[\s-]*DIV\b|\bDIVIDENDS AND DISTRIBUTIONS\b/.test(t)) return "div";
  if (/1099[\s-]*INT\b/.test(t)) return "int";
  if (/1099[\s-]*DA\b|\bDIGITAL ASSET PROCEEDS\b/.test(t)) return "da";
  if (/1099[\s-]*B\b|\bPROCEEDS FROM BROKER\b|\bFORM 8949\b|\bREALIZED GAIN/.test(t)) return "b";
  if (UNSUPPORTED_1099_RE.test(t)) return "other";
  return undefined;
}

export function unsupportedFormLabel(text: string): string | undefined {
  if (formContextOf(text) !== "other") return undefined;
  const match = UNSUPPORTED_1099_RE.exec(text.toUpperCase().replace(/\s+/g, " "));
  return match?.[1] ? `1099-${match[1]}` : undefined;
}

function analyzeExplicitBoxes(text: string): { box?: string; conflict: boolean } {
  let found: string | undefined;
  for (const match of text.matchAll(EXPLICIT_BOX_RE)) {
    const letter = match[1]?.toUpperCase();
    if (!letter) continue;
    if (found !== undefined && found !== letter) return { conflict: true };
    found = letter;
  }
  return found !== undefined ? { box: found, conflict: false } : { conflict: false };
}

function analyzeSectionTerm(text: string): { term?: SectionTerm; conflict: boolean } {
  const hasShort = /\bshort[\s-]*term\b/i.test(text);
  const hasLong = /\blong[\s-]*term\b/i.test(text);
  if (hasShort && hasLong) return { conflict: true };
  if (hasShort) return { term: "short", conflict: false };
  if (hasLong) return { term: "long", conflict: false };
  return { conflict: false };
}

function analyzeSectionCoverage(text: string): { coverage?: SectionCoverage; conflict: boolean } {
  const notReported = NOT_REPORTED_RE.test(text) && !/\bbasis\s+(?:is\s+)?not\s+reported\b/i.test(text);
  const noncovered = NONCOVERED_RE.test(text);
  const covered = COVERED_RE.test(text.replace(NONCOVERED_GLOBAL_RE, " "));
  const matches = Number(notReported) + Number(noncovered) + Number(covered);
  if (matches > 1) return { conflict: true };
  if (notReported) return { coverage: "not_reported", conflict: false };
  if (noncovered) return { coverage: "noncovered", conflict: false };
  if (covered) return { coverage: "covered", conflict: false };
  return { conflict: false };
}

function boxFromTermAndCoverage(term: SectionTerm, coverage: SectionCoverage, digital: boolean): string {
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

export function sectionBox(text: string, digitalContext = false): string | undefined {
  const explicit = analyzeExplicitBoxes(text);
  if (explicit.conflict) return undefined;
  if (explicit.box) return explicit.box;
  const termInfo = analyzeSectionTerm(text);
  const covInfo = analyzeSectionCoverage(text);
  if (termInfo.conflict || covInfo.conflict || !termInfo.term || !covInfo.coverage) return undefined;
  const digital = digitalContext || DIGITAL_HINT_RE.test(text);
  return boxFromTermAndCoverage(termInfo.term, covInfo.coverage, digital);
}

interface RowBanner {
  context?: FormContext;
  otherForm?: string;
  box?: string;
  term?: SectionTerm;
  coverage?: SectionCoverage;
  digital?: boolean;
  ambiguous?: boolean;
  coverageConflict?: boolean;
}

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

export function resolveLotBlockColumns(row: string[], headerCols: CapitalColumns, state: SectionBannerState): ResolvedLotColumns {
  const coverageColumn = headerCols.box >= 0 || headerCols.covered >= 0 || headerCols.noncovered >= 0;
  const appendBox = state.box && !coverageColumn ? state.box : undefined;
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
  return {
    effectiveHeaders,
    effectiveCols,
    appendValues,
    appendNotReported: appendCoverage === "not_reported",
    fallbackFill: {
      box: appendBox === undefined ? state.box : undefined,
      coverage: appendBox === undefined && appendCoverage === undefined ? state.coverage : undefined,
      term: appendBox === undefined && appendTerm === undefined ? state.term : undefined,
    },
    coverageColumn,
  };
}

function clearLotSection(state: SectionBannerState, preserveOuter = false): void {
  state.box = state.term = state.coverage = undefined;
  if (!preserveOuter) state.outerCoverage = undefined;
  state.coverageHadLots = false;
}

export function initSectionBannerState(sheetName: string): SectionBannerState {
  const context = formContextOf(sheetName);
  const otherForm = context === "other" ? unsupportedFormLabel(sheetName) : undefined;
  const box = sectionBox(sheetName, context === "da");
  const info = box ? boxAttributes(box) : undefined;
  const term = info?.term ?? analyzeSectionTerm(sheetName).term;
  const coverage = info?.coverage ?? analyzeSectionCoverage(sheetName).coverage;
  return {
    context,
    otherForm,
    otherSectionRow: undefined,
    box,
    term,
    coverage,
    outerCoverage: !term && coverage ? coverage : undefined,
    coverageHadLots: false,
    sawFormBanner: false,
  };
}

export function applySectionBanner(state: SectionBannerState, banner: RowBanner, rowIndex: number, digitalContext: boolean): boolean {
  if (banner.ambiguous) {
    clearLotSection(state, !banner.coverageConflict);
    return false;
  }
  const prevContext = state.context;
  if (banner.context !== undefined || banner.box !== undefined) state.sawFormBanner = true;
  const titleContext = banner.context;
  if (titleContext !== undefined) {
    if (titleContext === "other") {
      if (state.context !== "other" || state.otherForm !== banner.otherForm) state.otherSectionRow = rowIndex;
      state.otherForm = banner.otherForm;
    } else {
      state.otherForm = undefined;
      state.otherSectionRow = undefined;
    }
    state.context = titleContext;
    clearLotSection(state);
    if (titleContext === "div" || titleContext === "int" || titleContext === "other") return true;
  }
  const digital =
    titleContext !== undefined
      ? titleContext === "da"
      : banner.box !== undefined
        ? boxAttributes(banner.box).digital
        : Boolean(banner.digital || digitalContext);
  if (titleContext === undefined && banner.digital && banner.box === undefined) {
    const switchingFromOtherForm =
      (state.context !== undefined && state.context !== "da") || (state.box !== undefined && !boxAttributes(state.box).digital);
    if (switchingFromOtherForm) clearLotSection(state);
    state.context = "da";
    state.otherForm = undefined;
    state.otherSectionRow = undefined;
  }
  if (banner.box !== undefined) {
    const info = boxAttributes(banner.box);
    state.box = banner.box;
    state.term = info.term;
    state.coverage = info.coverage;
    state.outerCoverage = undefined;
    state.coverageHadLots = false;
    if (titleContext === undefined) {
      state.context = info.digital ? "da" : "b";
      state.otherForm = undefined;
      state.otherSectionRow = undefined;
    }
  } else if (banner.term !== undefined) {
    const prevTerm = state.term;
    state.term = banner.term;
    if (!banner.coverageConflict && prevTerm === banner.term && state.coverage !== undefined) {
      state.box = boxFromTermAndCoverage(banner.term, state.coverage, digital);
    } else if (!banner.coverageConflict && state.outerCoverage !== undefined) {
      state.coverage = state.outerCoverage;
      state.box = boxFromTermAndCoverage(banner.term, state.outerCoverage, digital);
      state.coverageHadLots = false;
    } else if (!banner.coverageConflict && state.coverage !== undefined && !state.coverageHadLots) {
      state.outerCoverage = state.coverage;
      state.box = boxFromTermAndCoverage(banner.term, state.coverage, digital);
      state.coverageHadLots = false;
    } else {
      state.coverage = undefined;
      if (banner.coverageConflict) state.outerCoverage = undefined;
      state.box = undefined;
      state.coverageHadLots = false;
    }
  } else if (banner.coverage !== undefined) {
    state.coverage = banner.coverage;
    state.coverageHadLots = false;
    if (state.term !== undefined) {
      state.outerCoverage = undefined;
      state.box = boxFromTermAndCoverage(state.term, banner.coverage, digital);
    } else {
      state.outerCoverage = banner.coverage;
      state.box = undefined;
    }
  }
  return titleContext !== undefined || state.context !== prevContext;
}

export function applySectionFallbacksToRow(
  preparedRow: string[],
  cols: { box: number; covered: number; noncovered: number; term: number },
  fallback: RowFallbackFill,
  normalizePlaceholder: (raw: string, column: "box" | "coverage") => string,
): boolean {
  if (fallback.box === undefined && fallback.coverage === undefined && fallback.term === undefined) return false;
  const rawBox = cols.box >= 0 ? normalizePlaceholder(preparedRow[cols.box] ?? "", "box") : "";
  const rawCov = cols.covered >= 0 ? normalizePlaceholder(preparedRow[cols.covered] ?? "", "coverage") : "";
  const rawNoncov = cols.noncovered >= 0 ? normalizePlaceholder(preparedRow[cols.noncovered] ?? "", "coverage") : "";
  const rawTerm = cols.term >= 0 ? normalizePlaceholder(preparedRow[cols.term] ?? "", "box") : "";
  const hasRowCoverageOrBox = rawBox !== "" || rawCov !== "" || rawNoncov !== "";
  let appliedNotReported = false;
  let filledBox = false;
  if (!hasRowCoverageOrBox) {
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
  if (cols.term >= 0 && rawTerm === "" && !filledBox && rawBox === "" && fallback.term !== undefined) {
    preparedRow[cols.term] = fallback.term === "short" ? "Short-Term" : "Long-Term";
  }
  return appliedNotReported;
}

export function isDateLikeCell(cell: string): boolean {
  const trimmed = cell.trim();
  if (!trimmed) return false;
  return DATE_CELL_RE.test(trimmed) || parseDate(normalizeDateCell(trimmed)) !== undefined;
}

export function isBannerFootnoteRow(cells: readonly string[]): boolean {
  if (cells.length === 0) return false;
  const text = cells.join(" ").trim();
  return BANNER_FOOTNOTE_RE.test(text) || isProseNoteText(text);
}

export function isAccountMetadataBannerRow(cells: readonly string[]): boolean {
  if (cells.length === 0 || cells.length > 2) return false;
  const first = (cells[0] ?? "").replace(/\s+/g, " ").trim();
  if (!first) return false;
  const stripped = first.replace(/\s*:$/, "").trim();
  if (METADATA_BANNER_LABEL_RE.test(stripped)) return true;
  if (ACCOUNT_PREFIX_BANNER_RE.test(first)) {
    return cells.every((cell) => parseMoneyOrNull(cell) === undefined && !isDateLikeCell(cell));
  }
  return false;
}

function isProseNoteText(text: string): boolean {
  if (PROSE_NOTE_RE.test(text)) return true;
  return SENTENCE_END_RE.test(text) && text.split(/\s+/).length >= 4;
}

export function detectBannerRow(cells: readonly string[], digitalContext: boolean, singleTextRow: boolean): RowBanner | undefined {
  if (cells.length === 0) return undefined;
  const text = cells.join(" ").trim();
  if (BANNER_FOOTNOTE_RE.test(text) || isSummaryLabel(text) || isProseNoteText(text)) {
    return singleTextRow ? {} : undefined;
  }
  const titleContext = formContextOf(text);
  const boxInfo = analyzeExplicitBoxes(text);
  const termInfo = analyzeSectionTerm(text);
  const covInfo = analyzeSectionCoverage(text);
  const boxTermConflict = boxInfo.box !== undefined && termInfo.term !== undefined && boxAttributes(boxInfo.box).term !== termInfo.term;
  const hasTermConflict = termInfo.conflict || boxTermConflict;
  const hasCoverageConflict = boxInfo.conflict || covInfo.conflict;
  const hasConflict = hasTermConflict || hasCoverageConflict;
  const digitalHint =
    titleContext === undefined &&
    (boxInfo.box !== undefined || termInfo.term !== undefined || covInfo.coverage !== undefined
      ? DIGITAL_HINT_RE.test(text)
      : cells.some((cell) => STANDALONE_DIGITAL_BANNER_RE.test(cell.trim())));
  const digital = titleContext === undefined ? digitalContext || digitalHint : titleContext === "da";
  const titleBox = hasConflict
    ? undefined
    : (boxInfo.box ?? (termInfo.term && covInfo.coverage ? boxFromTermAndCoverage(termInfo.term, covInfo.coverage, digital) : undefined));
  const titleTerm = hasTermConflict || titleBox !== undefined ? undefined : termInfo.term;
  const titleCoverage = hasConflict || titleBox !== undefined ? undefined : covInfo.coverage;
  if (!singleTextRow) {
    if (!titleContext && !titleBox && !titleTerm && !titleCoverage && !digitalHint && !hasConflict) return undefined;
    const hasDataCell = cells.some((cell) => {
      if (isDateLikeCell(cell)) return true;
      if (parseMoneyOrNull(cell) === undefined) return false;
      return !(titleContext !== undefined && YEAR_CELL_RE.test(cell.trim()));
    });
    if (hasDataCell) return undefined;
  }
  if (hasConflict && titleContext === undefined && titleTerm === undefined) {
    const clearsCov = hasCoverageConflict || boxInfo.box !== undefined || covInfo.coverage !== undefined;
    return clearsCov ? { ambiguous: true, coverageConflict: true } : { ambiguous: true };
  }
  const otherForm = titleContext === "other" ? unsupportedFormLabel(text) : undefined;
  return {
    ...(titleContext !== undefined ? { context: titleContext } : {}),
    ...(otherForm !== undefined ? { otherForm } : {}),
    ...(titleBox !== undefined ? { box: titleBox } : {}),
    ...(titleTerm !== undefined ? { term: titleTerm } : {}),
    ...(titleCoverage !== undefined ? { coverage: titleCoverage } : {}),
    ...(digitalHint ? { digital: true } : {}),
    ...(hasCoverageConflict && titleTerm !== undefined ? { coverageConflict: true } : {}),
  };
}
