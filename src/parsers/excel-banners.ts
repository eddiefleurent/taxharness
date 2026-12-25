import { parseMoneyOrNull } from "./excel-cell.js";

export type FormContext = "b" | "da" | "div" | "int" | "other";
type SectionTerm = "short" | "long";
type SectionCoverage = "covered" | "noncovered" | "not_reported";

const UNSUPPORTED_1099_RE = /1099[\s-]*(MISC|OID|R|K|NEC|Q|SA|G)\b/;
const EXPLICIT_BOX_RE = /\bbox\s+([A-L])\b/gi;
const NONCOVERED_RE = /\bnon[\s-]*covered\b|\buncovered\b|\bbasis\s+(?:is\s+)?not\s+reported\b/i;
const NONCOVERED_GLOBAL_RE = /\bnon[\s-]*covered\b|\buncovered\b|\bbasis\s+(?:is\s+)?not\s+reported\b/gi;
const COVERED_RE = /\bcovered\b|\bbasis\s+(?:is\s+)?reported\b/i;
const NOT_REPORTED_RE =
  /\bnot\s+reported\s+(?:to\s+(?:the\s+)?irs|on\s+form\s+1099-?(?:b|da))\b|\b1099-?(?:b|da)\s+not\s+(?:received|issued)\b/i;
const DIGITAL_HINT_RE = /\b1099[\s-]*da\b|\bdigital\s+assets?\b|\bcrypto(?:currency)?\b/i;
const BANNER_FOOTNOTE_RE =
  /^(?:\*+|†|‡|(?:important\s+)?(?:note|notes|footnote|disclaimer)\b(?:\s*[:\-–—]|\s+|$)|important\s+notice\b(?:\s*[:\-–—]|\s+|$)|this\s+(?:report|statement|information|spreadsheet)\b|the\s+data\s+and\s+information\b|for\s+tax\s+(?:reporting|purposes)\b|brokerage\s+services\b|cost\s+basis\s+information\b|see\s+(?:form\s+)?1099\b)/i;
const BANNER_TOTAL_RE =
  /^(?:(?:grand|all\s+accounts?|short[\s-]*term|long[\s-]*term|total\s+short[\s-]*term|total\s+long[\s-]*term)\s+)?(?:(?:covered|non[\s-]*covered|uncovered|box\s+[a-l])\s+)?(?:sub[\s-]*)?totals?\b/i;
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

function explicitSectionBox(text: string): string | undefined {
  let found: string | undefined;
  for (const match of text.matchAll(EXPLICIT_BOX_RE)) {
    const letter = match[1]?.toUpperCase();
    if (!letter) continue;
    if (found !== undefined && found !== letter) return undefined;
    found = letter;
  }
  return found;
}

function sectionTermOf(text: string): SectionTerm | undefined {
  const hasShort = /\bshort[\s-]*term\b/i.test(text);
  const hasLong = /\blong[\s-]*term\b/i.test(text);
  if (hasShort && !hasLong) return "short";
  if (hasLong && !hasShort) return "long";
  return undefined;
}

function sectionCoverageOf(text: string): SectionCoverage | undefined {
  const notReported = NOT_REPORTED_RE.test(text) && !/\bbasis\s+(?:is\s+)?not\s+reported\b/i.test(text);
  const noncovered = NONCOVERED_RE.test(text);
  const covered = COVERED_RE.test(text.replace(NONCOVERED_GLOBAL_RE, " "));
  const matches = Number(notReported) + Number(noncovered) + Number(covered);
  if (matches !== 1) return undefined;
  if (notReported) return "not_reported";
  if (noncovered) return "noncovered";
  return "covered";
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
  const explicit = explicitSectionBox(text);
  if (explicit) return explicit;
  const term = sectionTermOf(text);
  if (!term) return undefined;
  const coverage = sectionCoverageOf(text);
  if (!coverage) return undefined;
  const digital = digitalContext || DIGITAL_HINT_RE.test(text);
  return boxFromTermAndCoverage(term, coverage, digital);
}

interface RowBanner {
  context?: FormContext;
  otherForm?: string;
  box?: string;
  term?: SectionTerm;
  coverage?: SectionCoverage;
  digital?: boolean;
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
}

export function initSectionBannerState(sheetName: string): SectionBannerState {
  const context = formContextOf(sheetName);
  const otherForm = context === "other" ? unsupportedFormLabel(sheetName) : undefined;
  const box = sectionBox(sheetName, context === "da");
  const info = box ? boxAttributes(box) : undefined;
  const term = info?.term ?? sectionTermOf(sheetName);
  const coverage = info?.coverage ?? sectionCoverageOf(sheetName);
  return {
    context,
    otherForm,
    otherSectionRow: undefined,
    box,
    term,
    coverage,
    outerCoverage: !term && coverage ? coverage : undefined,
    coverageHadLots: false,
  };
}

export function applySectionBanner(state: SectionBannerState, banner: RowBanner, rowIndex: number, digitalContext: boolean): boolean {
  const prevContext = state.context;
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
    state.box = undefined;
    state.term = undefined;
    state.coverage = undefined;
    state.outerCoverage = undefined;
    state.coverageHadLots = false;
    if (titleContext === "div" || titleContext === "int" || titleContext === "other") return true;
  }
  const digital =
    titleContext !== undefined
      ? titleContext === "da"
      : banner.box !== undefined
        ? boxAttributes(banner.box).digital
        : Boolean(banner.digital || digitalContext);
  if (titleContext === undefined && banner.digital && banner.box === undefined) {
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
    state.term = banner.term;
    if (state.outerCoverage !== undefined) {
      state.coverage = state.outerCoverage;
      state.box = boxFromTermAndCoverage(banner.term, state.outerCoverage, digital);
    } else if (state.coverage !== undefined && !state.coverageHadLots) {
      state.outerCoverage = state.coverage;
      state.box = boxFromTermAndCoverage(banner.term, state.coverage, digital);
    } else {
      state.coverage = undefined;
      state.box = undefined;
    }
    state.coverageHadLots = false;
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

export function isDateLikeCell(cell: string): boolean {
  return DATE_CELL_RE.test(cell.trim());
}

export function isBannerFootnoteRow(cells: readonly string[]): boolean {
  return cells.length > 0 && BANNER_FOOTNOTE_RE.test(cells.join(" ").trim());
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

export function detectBannerRow(cells: readonly string[], digitalContext: boolean, singleTextRow: boolean): RowBanner | undefined {
  if (cells.length === 0) return undefined;
  const text = cells.join(" ").trim();
  if (BANNER_FOOTNOTE_RE.test(text) || BANNER_TOTAL_RE.test(text)) {
    return singleTextRow ? {} : undefined;
  }
  const titleContext = formContextOf(text);
  const digitalHint = titleContext === undefined && DIGITAL_HINT_RE.test(text);
  const digital = titleContext === undefined ? digitalContext || digitalHint : titleContext === "da";
  const titleBox = sectionBox(text, digital);
  const titleTerm = titleBox === undefined ? sectionTermOf(text) : undefined;
  const titleCoverage = titleBox === undefined ? sectionCoverageOf(text) : undefined;
  if (!singleTextRow) {
    if (titleContext === undefined && titleBox === undefined && titleTerm === undefined && titleCoverage === undefined) return undefined;
    const hasDataCell = cells.some((cell) => {
      if (isDateLikeCell(cell)) return true;
      if (parseMoneyOrNull(cell) === undefined) return false;
      if (titleContext !== undefined && YEAR_CELL_RE.test(cell.trim())) return false;
      return true;
    });
    if (hasDataCell) return undefined;
  }
  const otherForm = titleContext === "other" ? unsupportedFormLabel(text) : undefined;
  return {
    ...(titleContext !== undefined ? { context: titleContext } : {}),
    ...(otherForm !== undefined ? { otherForm } : {}),
    ...(titleBox !== undefined ? { box: titleBox } : {}),
    ...(titleTerm !== undefined ? { term: titleTerm } : {}),
    ...(titleCoverage !== undefined ? { coverage: titleCoverage } : {}),
    ...(digitalHint ? { digital: true } : {}),
  };
}
