import { isInheritedDate } from "../tax/core/guards.js";
import { parseDate } from "../tax/index.js";
import { normalizeHeader } from "./broker-dialect-headers.js";
import type { BrokerDialect, CapitalColumns, ReportingBoxLetter } from "./broker-dialect-types.js";

const GENERIC_BROKER_HINTS = new Set([
  "",
  "brokerage",
  "broker",
  "unknown",
  "unknown broker",
  "unknown payer",
  "n/a",
  "na",
  "none",
  "other",
  "generic",
]);

function filenameStem(filename: string): string {
  const base = filename
    .replace(/^.*[\\/]/, "")
    .trim()
    .toLowerCase();
  return base.replace(/\.[a-z0-9]+$/i, "");
}

function normalizedPathStem(pathLike: string): string {
  return pathLike
    .trim()
    .toLowerCase()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\.[a-z0-9]+$/i, "");
}

function looksLikePathFallback(broker: string): boolean {
  if (/\s/.test(broker)) return false;
  if (broker.includes("\\")) return true;
  if (!broker.includes("/")) return false;
  return /(?:^|\/)[^/]*(?:[-_.]|\d{4})[^/]*$/.test(broker);
}

function suppliedBrokerIsFallback(broker: string, filename: string): boolean {
  const trimmed = broker.trim();
  const lower = trimmed.toLowerCase();
  if (GENERIC_BROKER_HINTS.has(lower)) return true;
  if (/\.(?:csv|xlsx?|txf)$/i.test(trimmed)) return true;
  if (/(?:^|[^a-z0-9])1099[\s_-]?da(?:$|[^a-z0-9])/i.test(trimmed)) return true;
  const pathStem = normalizedPathStem(filename);
  if (pathStem !== "" && normalizedPathStem(trimmed) === pathStem) return true;
  const stem = filenameStem(filename);
  if (stem !== "" && (lower === stem || filenameStem(trimmed) === stem)) return true;
  return looksLikePathFallback(trimmed);
}

export function resolveLotBroker(broker: string, filename: string, rawPayer: string): string {
  const payer = rawPayer.trim();
  if (!payer || OPTIONAL_PLACEHOLDER.test(payer)) return broker;
  return suppliedBrokerIsFallback(broker, filename) ? payer : broker;
}

export function detectBrokerDialect(headers: string[], broker: string, filename: string): BrokerDialect {
  const hint = `${broker} ${filename}`.toLowerCase().replace(/[_-]+/g, " ");
  const normalized = new Set(headers.map(normalizeHeader));
  if (/robinhood\s+crypto|rh\s+crypto/.test(hint)) return "robinhood_crypto";
  if (/coinbase/.test(hint)) return "coinbase";
  if (/kraken/.test(hint)) return "kraken";
  if (/fidelity/.test(hint)) return "fidelity";
  if (/schwab/.test(hint)) return "schwab";
  if (/vanguard/.test(hint)) return "vanguard";
  if (/e\*?\s*trade|etrade/.test(hint)) return "etrade";
  if (/interactive\s*brokers|ibkr/.test(hint)) return "ibkr";
  if (/robinhood/.test(hint))
    return normalized.has("1fproceeds") || normalized.has("1acodefordigitalasset") ? "robinhood_crypto" : "robinhood";
  if (
    normalized.has("costbasiscb") ||
    headers.some((h) => /^wash\s*sale\?$/i.test(h.trim())) ||
    (normalized.has("openeddate") && normalized.has("closeddate") && normalized.has("salesproceeds"))
  )
    return "schwab";
  if (normalized.has("capitalgainsstatus") || normalized.has("deferredloss")) return "etrade";
  if (
    normalized.has("ibcommission") ||
    normalized.has("fifopnlrealized") ||
    normalized.has("clientaccountid") ||
    normalized.has("datadiscriminator") ||
    normalized.has("opencloseindicator") ||
    (normalized.has("tprice") && normalized.has("mtmpl")) ||
    normalizeHeader(headers[1] ?? "") === "header"
  )
    return "ibkr";
  if (normalized.has("investmentname") && (normalized.has("costbasisreportedtoirs") || normalized.has("acquisitiondate")))
    return "vanguard";
  if (normalized.has("securitydescription") && (normalized.has("washsalelossdisallowed") || normalized.has("costbasis"))) return "fidelity";
  if (normalized.has("1fproceeds") || normalized.has("1gcostorotherbasis")) return "coinbase";
  if (normalized.has("tradingfeeusd") || (normalized.has("currency") && normalized.has("datereceived"))) return "kraken";
  if (normalized.has("1dproceeds") && normalized.has("form8949category")) return "robinhood";
  return "generic";
}

const REPORTING_BOX_LETTERS: Record<string, ReportingBoxLetter> = {
  A: "A",
  B: "B",
  C: "C",
  D: "D",
  E: "E",
  F: "F",
  G: "G",
  H: "H",
  I: "I",
  J: "J",
  K: "K",
  L: "L",
};

export function reportingBox(raw: string): ReportingBoxLetter | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const prefixed =
    /^(?:(?:(?:form\s+)?8949|1099[\s-]*(?:b|da)|part\s+(?:i{1,2}|[12]))[\s,:-]+)*(?:box[\s:-]*|(?:code|category)[\s:-]+)([a-l])\b/i.exec(
      trimmed,
    );
  if (prefixed) return REPORTING_BOX_LETTERS[(prefixed[1] ?? "").toUpperCase()];
  const compactForm = /^(?:(?:form\s+)?8949|1099[\s-]*(?:b|da))[\s:-]*([a-l])(?:\s*[-–—:(].*|\s*$)/i.exec(trimmed);
  if (compactForm) return REPORTING_BOX_LETTERS[(compactForm[1] ?? "").toUpperCase()];
  const contextual = /(?:^|[\s(:,-])(?:box[\s:-]*|(?:code|category)[\s:-]+)([a-l])(?:\s*[)\],.;:-]|\s*$)/i.exec(trimmed);
  if (contextual) return REPORTING_BOX_LETTERS[(contextual[1] ?? "").toUpperCase()];
  const parenContextual =
    /(?:(?:form\s+)?8949|1099[\s-]*(?:b|da)|part\s+(?:i{1,2}|[12])|box|code|category)[\s,:;-]*\(\s*([a-l])\s*\)(?:\s*$|\s*[-–—:,])/i.exec(
      trimmed,
    );
  if (parenContextual) return REPORTING_BOX_LETTERS[(parenContextual[1] ?? "").toUpperCase()];
  const parenTerm = /\b(?:short|long)[\s-]*term\b[^()]*\(\s*([a-l])\s*\)\s*$/i.exec(trimmed);
  if (parenTerm) return REPORTING_BOX_LETTERS[(parenTerm[1] ?? "").toUpperCase()];
  const bare = /^([a-l])(?:\s*[-–—:(].*|\s+(?:short|long|covered|non[\s-]*covered|basis|not\s+reported|unreported|digital)\b.*|\s*$)/i.exec(
    trimmed,
  );
  return bare ? REPORTING_BOX_LETTERS[(bare[1] ?? "").toUpperCase()] : undefined;
}

export const isDigitalAssetBox = (box: ReportingBoxLetter): boolean => "GHIJKL".includes(box);

const SEMANTIC_COVERED_LABELS = new Set([
  "covered",
  "coveredsecurity",
  "coveredlot",
  "reported",
  "reportedtoirs",
  "reportedtotheirs",
  "basisreported",
  "basisreportedtoirs",
  "basisreportedtotheirs",
  "coveredshortterm",
  "coveredlongterm",
  "shorttermcovered",
  "longtermcovered",
]);

const SEMANTIC_NONCOVERED_LABELS = new Set([
  "noncovered",
  "noncoveredsecurity",
  "noncoveredlot",
  "notcovered",
  "notreported",
  "notreportedtoirs",
  "notreportedtotheirs",
  "basisnotreported",
  "basisnotreportedtoirs",
  "basisnotreportedtotheirs",
  "uncovered",
  "uncoveredsecurity",
  "uncoveredlot",
  "notavailable",
  "unknown",
  "noncoveredshortterm",
  "noncoveredlongterm",
  "shorttermnoncovered",
  "longtermnoncovered",
]);

const BOOLEAN_TRUE_LABELS = new Set(["yes", "y", "true", "1"]);
const BOOLEAN_FALSE_LABELS = new Set(["no", "n", "false", "0"]);

export function coveredStatus(value: string): boolean | undefined {
  const label = normalizeHeader(value);
  if (SEMANTIC_COVERED_LABELS.has(label) || BOOLEAN_TRUE_LABELS.has(label)) return true;
  if (SEMANTIC_NONCOVERED_LABELS.has(label) || BOOLEAN_FALSE_LABELS.has(label)) return false;
  return undefined;
}

export function coveredStatusFromNoncovered(value: string): boolean | undefined {
  const label = normalizeHeader(value);
  if (SEMANTIC_COVERED_LABELS.has(label) || BOOLEAN_FALSE_LABELS.has(label)) return true;
  if (SEMANTIC_NONCOVERED_LABELS.has(label) || BOOLEAN_TRUE_LABELS.has(label)) return false;
  return undefined;
}

const SEMANTIC_BROKER_REPORTED_LABELS = new Set([
  "broker",
  "brokerreported",
  "reported",
  "reportedon1099da",
  "reportedon1099b",
  "reportedtoirs",
  "1099da",
  "1099b",
  "issued",
  "1099daissued",
  "1099bissued",
  "exchange",
  "custodial",
]);

const SEMANTIC_NON_BROKER_LABELS = new Set([
  "nonbroker",
  "notbroker",
  "notbrokerreported",
  "nonbrokertransaction",
  "notreported",
  "notreportedon1099da",
  "notreportedon1099b",
  "unreported",
  "selfcustody",
  "selfcustodied",
  "defi",
  "wallet",
  "noncustodial",
  "notissued",
  "no1099da",
  "no1099b",
  "p2p",
  "peer2peer",
]);

export function brokerReportedStatus(value: string): boolean | undefined {
  const label = normalizeHeader(value);
  if (SEMANTIC_BROKER_REPORTED_LABELS.has(label) || BOOLEAN_TRUE_LABELS.has(label)) return true;
  if (SEMANTIC_NON_BROKER_LABELS.has(label) || BOOLEAN_FALSE_LABELS.has(label)) return false;
  return undefined;
}

export function brokerReportedStatusFromNonBroker(value: string): boolean | undefined {
  const label = normalizeHeader(value);
  if (SEMANTIC_BROKER_REPORTED_LABELS.has(label) || BOOLEAN_FALSE_LABELS.has(label)) return true;
  if (SEMANTIC_NON_BROKER_LABELS.has(label) || BOOLEAN_TRUE_LABELS.has(label)) return false;
  return undefined;
}

const MONTHS: Record<string, string> = {
  jan: "01",
  feb: "02",
  mar: "03",
  apr: "04",
  may: "05",
  jun: "06",
  jul: "07",
  aug: "08",
  sep: "09",
  oct: "10",
  nov: "11",
  dec: "12",
};

export function normalizeDateCell(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || /^various$/i.test(trimmed) || isInheritedDate(trimmed)) return trimmed;
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(trimmed) || /^\d{1,2}[/-]\d{1,2}[/-](?:\d{2}|\d{4})$/.test(trimmed)) {
    return trimmed;
  }
  const isoTs =
    /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})(?:[T\s;,]+)\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s*(?:Z|[+-]\d{2}:?\d{2})|\s*[A-Z]{2,4}(?:\s*[+-]\d{2}:?\d{2})?)?$/i.exec(
      trimmed,
    );
  if (isoTs) {
    const candidate = `${isoTs[1]}-${(isoTs[2] ?? "").padStart(2, "0")}-${(isoTs[3] ?? "").padStart(2, "0")}`;
    if (parseDate(candidate)) return candidate;
  }
  const isoSlash = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(trimmed);
  if (isoSlash) {
    const candidate = `${isoSlash[1]}-${(isoSlash[2] ?? "").padStart(2, "0")}-${(isoSlash[3] ?? "").padStart(2, "0")}`;
    if (parseDate(candidate)) return candidate;
  }
  const isoDot = /^(\d{4})\.(\d{1,2})\.(\d{1,2})$/.exec(trimmed);
  if (isoDot) {
    const candidate = `${isoDot[1]}-${(isoDot[2] ?? "").padStart(2, "0")}-${(isoDot[3] ?? "").padStart(2, "0")}`;
    if (parseDate(candidate)) return candidate;
  }
  const usTs =
    /^(\d{1,2}[/-]\d{1,2}[/-](?:\d{2}|\d{4}))[\s,;]+\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s*(?:AM|PM))?(?:\s*[A-Z]{2,4}(?:\s*[+-]\d{2}:?\d{2})?)?$/i.exec(
      trimmed,
    );
  if (usTs) return usTs[1] ?? "";
  const compact = /^((?:19|20)\d{2})(\d{2})(\d{2})(?:[;\sT]\d{4,6}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(trimmed);
  if (compact) {
    const candidate = `${compact[1]}-${compact[2]}-${compact[3]}`;
    if (parseDate(candidate)) return candidate;
  }
  const expandTwoDigitYear = (yearText: string): string => {
    if (yearText.length === 4) return yearText;
    const n = Number(yearText);
    return String(n < 70 ? 2000 + n : 1900 + n);
  };
  const dmyWord =
    /^(\d{1,2})[\s-]+([A-Za-z]{3})[A-Za-z]*[\s,-]+(\d{2}|\d{4})(?:[\s,;]+\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s*(?:AM|PM))?(?:\s*(?:Z|[+-]\d{2}:?\d{2}|[A-Z]{2,4}))?)?$/i.exec(
      trimmed,
    );
  if (dmyWord) {
    const month = MONTHS[(dmyWord[2] ?? "").toLowerCase()];
    if (month) {
      const candidate = `${expandTwoDigitYear(dmyWord[3] ?? "")}-${month}-${(dmyWord[1] ?? "").padStart(2, "0")}`;
      if (parseDate(candidate)) return candidate;
    }
  }
  const mdyWord =
    /^([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),?\s+(\d{2}|\d{4})(?:[\s,;]+\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s*(?:AM|PM))?(?:\s*(?:Z|[+-]\d{2}:?\d{2}|[A-Z]{2,4}))?)?$/i.exec(
      trimmed,
    );
  if (mdyWord) {
    const month = MONTHS[(mdyWord[1] ?? "").toLowerCase()];
    if (month) {
      const candidate = `${expandTwoDigitYear(mdyWord[3] ?? "")}-${month}-${(mdyWord[2] ?? "").padStart(2, "0")}`;
      if (parseDate(candidate)) return candidate;
    }
  }
  return trimmed;
}

const SUMMARY_PREFIX_TOTAL =
  /^(?:grand\s+|sub[\s-]*)?totals?(?:$|\s*[:\-–—(]|\s+(?:for|of|all|short|long|st|lt|covered|non[\s-]*covered|uncovered|non[\s-]*broker|box|code|category|1099|digital|crypto|realized|gain|proceeds|cost(?:\s+basis)?|basis|transactions?|lots?|sales?|dispositions?|disposals?|dividends?|interest)\b)/i;
const CAPITAL_TOTAL_ROW =
  /^(?:(?:grand|all\s+accounts?|short[\s-]*term|long[\s-]*term|total\s+short[\s-]*term|total\s+long[\s-]*term)\s+)?(?:(?:covered|non[\s-]*covered|uncovered|box\s+[a-l])\s+)?(?:sub[\s-]*)?totals?\b/i;
const SUMMARY_SUFFIX_RE = /(?:^|\s+)(?:sub[\s-]*)?(?:totals?|summary)$/i;
const SUMMARY_QUALIFIER_WORDS = new Set(
  "grand net overall report statement account accounts all section category short long term shortterm longterm st lt covered noncovered uncovered non broker nonbroker 1099 1099b 1099da 1099div 1099int form 8949 b da div int digital asset assets crypto cryptocurrency realized gain gains loss losses and or box code a c d e f g h i j k l total totals sub subtotal summary transactions lots sales dispositions securities holdings dividends interest".split(
    " ",
  ),
);

export function isSummaryLabel(raw: string): boolean {
  const trimmed = raw.trim().replace(/\s*:\s*$/, "");
  if (!trimmed || trimmed.length > 120) return false;
  if (SUMMARY_PREFIX_TOTAL.test(trimmed)) return true;
  const base = trimmed.replace(/\s*\([^)]{1,32}\)\s*$/, "").trim();
  if (!SUMMARY_SUFFIX_RE.test(base)) return false;
  const prefix = base.replace(SUMMARY_SUFFIX_RE, "").trim();
  if (!prefix) return true;
  const tokens = prefix
    .toLowerCase()
    .split(/[\s/,:;\-–—()]+/)
    .filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => SUMMARY_QUALIFIER_WORDS.has(token) || /^\d{4}$/.test(token));
}

export function isCapitalSummaryLabel(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 120) return false;
  return CAPITAL_TOTAL_ROW.test(trimmed) || isSummaryLabel(trimmed);
}

const SUMMARY_RECORD_TYPE = /^(?:total|totals|subtotal|grandtotal|summary)$/;
export const OPTIONAL_PLACEHOLDER = /^(?:--?|—|–|n\/?a|none|unknown|not available)$/i;
const UNASSIGNED_ACCOUNT_CELL = /^(?:redacted|missing|unassigned)$/i;
const BARE_LAST_FOUR = /^[#\s._-]*(\d{4})$/;
export function parseAccountIdCell(raw: string): string | undefined {
  const value = raw.trim();
  const placeholder = !/[\p{L}\p{N}]/u.test(value) || OPTIONAL_PLACEHOLDER.test(value) || UNASSIGNED_ACCOUNT_CELL.test(value);
  if (placeholder) return undefined;
  const lastFour = BARE_LAST_FOUR.exec(value)?.[1];
  return lastFour ? `****${lastFour}` : value;
}
export function normalizeOptionalPlaceholder(raw: string, column: "box" | "coverage"): string {
  if (column === "coverage" && coveredStatus(raw) !== undefined) return raw;
  return OPTIONAL_PLACEHOLDER.test(raw.trim()) ? "" : raw;
}
export const hasDateCell = (value: string): boolean => value.trim() !== "" && !OPTIONAL_PLACEHOLDER.test(value.trim());

export function isTotalOrSummaryRow(description: string, recordType: string, acquired: string, sold: string): boolean {
  if (SUMMARY_RECORD_TYPE.test(normalizeHeader(recordType)) && !hasDateCell(acquired) && !hasDateCell(sold)) return true;
  return isCapitalSummaryLabel(description) && !hasDateCell(acquired) && !hasDateCell(sold);
}

const CRYPTO_INCOME_TYPE =
  /^(?:staking(?:rewards?|income)?|(?:learning)?rewards?(?:income)?|coinbaseearn|airdrops?|interest(?:income|rewards?)?|mining(?:rewards?|income)?|(?:ordinary|crypto)?income|earn(?:rewards?)?)$/;

export const isCryptoIncomeType = (rawType: string): boolean => CRYPTO_INCOME_TYPE.test(normalizeHeader(rawType));

const DISCLAIMER_ROW =
  /^(?:\*+|note:|disclaimer\b|the data and information|this (?:report|statement|information|spreadsheet)|brokerage services|for tax (?:reporting|purposes)|cost basis information)/i;

export function isBrokerDisclaimerRow(row: string[], cols: CapitalColumns): boolean {
  const nonEmpty = row.filter((cell) => cell.trim() !== "");
  if (nonEmpty.length !== 1) return false;
  if ((row[cols.proceeds] ?? "").trim() !== "" || (row[cols.basis] ?? "").trim() !== "") return false;
  return DISCLAIMER_ROW.test((nonEmpty[0] ?? "").trim());
}
