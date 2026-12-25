import { parseDate } from "../tax/index.js";
import type { PageStatementMeta, StatementLifecycle } from "./types.js";

const CORPORATE_SUFFIXES = new Set([
  "inc",
  "incorporated",
  "corp",
  "corporation",
  "llc",
  "ltd",
  "limited",
  "co",
  "company",
  "lp",
  "llp",
  "na",
  "plc",
]);

const BROKER_ALIASES = new Map<string, string>([
  ["fidelity", "fidelity"],
  ["fidelity investments", "fidelity"],
  ["fidelity brokerage", "fidelity"],
  ["fidelity brokerage services", "fidelity"],
  ["national financial services", "fidelity"],
  ["charles schwab", "schwab"],
  ["schwab", "schwab"],
  ["schwab brokerage", "schwab"],
  ["vanguard", "vanguard"],
  ["vanguard group", "vanguard"],
  ["vanguard brokerage", "vanguard"],
  ["vanguard brokerage services", "vanguard"],
  ["vanguard marketing", "vanguard"],
  ["robinhood", "robinhood"],
  ["robinhood markets", "robinhood"],
  ["robinhood securities", "robinhood"],
  ["robinhood financial", "robinhood"],
  ["robinhood crypto", "robinhood"],
  ["wealthfront", "wealthfront"],
  ["wealthfront brokerage", "wealthfront"],
  ["wealthfront capital market", "wealthfront"],
  ["etrade", "e trade"],
  ["e trade", "e trade"],
  ["e trade securities", "e trade"],
  ["etrade securities", "e trade"],
  ["morgan stanley", "e trade"],
  ["morgan stanley wealth management", "e trade"],
  ["ally invest", "ally invest"],
]);

export function normalizeLifecycleParty(text: string): string {
  const withoutAgent = text.replace(/\s+as agent\b.*$/i, "");
  const base = withoutAgent
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/[^\p{L}\p{N}<>_]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = base.split(" ");
  while (words.length > 1 && CORPORATE_SUFFIXES.has(words.at(-1) ?? "")) words.pop();
  const joined = words.join(" ").replace(/^the /, "");
  const alias = BROKER_ALIASES.get(joined);
  if (alias) return alias;
  if (joined.startsWith("vanguard ")) return "vanguard";
  if (joined.startsWith("robinhood ")) return "robinhood";
  if (joined.startsWith("wealthfront ")) return "wealthfront";
  if (joined.startsWith("fidelity ")) return "fidelity";
  if (joined.startsWith("national financial services")) return "fidelity";
  if (joined.startsWith("charles schwab")) return "schwab";
  if (joined.startsWith("e trade ") || joined.startsWith("etrade ")) return "e trade";
  if (joined.startsWith("morgan stanley")) return "e trade";
  if (joined.startsWith("ally invest")) return "ally invest";
  return joined;
}

export interface ScopeKey {
  party: string;
  owner?: string;
  ownerHint?: string | null;
  account: string | null;
  recipient: string | null;
}

function tokenKind(token: string): string | null {
  return /^<([a-z][a-z0-9_]*)_[a-f0-9]{8}>$/.exec(token)?.[1] ?? null;
}

function recipientsCompatible(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return true;
  const leftKind = tokenKind(left);
  const rightKind = tokenKind(right);
  if (leftKind !== null && rightKind !== null && leftKind !== rightKind) return true;
  return left === right;
}

const EXPLICIT_CONTINUATION_RE = /\(continued\)|\bcontinued\s+from\b|\bpart\s+(?:0*[2-9]\d*|0*[1-9]\d+)\s+of\b/i;
const PAGE_PAGINATION_RE = /\bpage\s+(?:0*[2-9]\d*|0*[1-9]\d+)\s+of\s+\d+\b/i;
const CONTINUATION_PAGE_RE = new RegExp(`${EXPLICIT_CONTINUATION_RE.source}|${PAGE_PAGINATION_RE.source}`, "i");
const STANDALONE_STATEMENT_HEADER_RE = /\bOMB\s+No\.?|\bCopy\s+[BC]\b|Department of the Treasury/i;

const ACCOUNT_ID_RE =
  /\b(?:account|acct\.?)(?:\s+(?:number|no\.?|#))?(\s+ending\s+in)?\s*[:#-]?\s*(<[A-Z][A-Z0-9_]*_[a-f0-9]{8}>|(?:[A-Za-z0-9*X-]*\d[A-Za-z0-9*X-]*))/i;
const ACCOUNT_ID_GLOBAL_RE = new RegExp(ACCOUNT_ID_RE.source, "gi");
const RECIPIENT_TOKEN_RE = /\brecipient(?:'|\u2019)?s?(?:\s+(?:name|tin|ssn))?\s*[:#-]?\s*(<(?:NAME|SSN)_[a-f0-9]{8}>)/i;
const PII_ACCOUNT_TOKEN_RE = /^<[a-z][a-z0-9_]*_[a-f0-9]{8}>$/;
const FOUR_DIGIT_YEAR_RE = /^(?:19|20)\d{2}$/;
const IRS_FORM_ACCOUNT_RE = /^(?:109[89](?:-[a-z]+)?|1040(?:-[a-z]+)?|w-?2c?|392[12]|8949|8606|6251|2441)$/;

function isContinuationPage(page: string): boolean {
  return CONTINUATION_PAGE_RE.test(page);
}

function isExplicitContinuationPage(page: string): boolean {
  return EXPLICIT_CONTINUATION_RE.test(page);
}

function hasStandaloneStatementHeader(page: string): boolean {
  return STANDALONE_STATEMENT_HEADER_RE.test(page);
}

export function recipientsConflict(left: string | null, right: string | null): boolean {
  return left !== null && right !== null && !recipientsCompatible(left, right);
}

export function explicitKindsCompatible(prevKind: string | null, currentKind: string | null): boolean {
  return prevKind === null || currentKind === null || prevKind === currentKind;
}

export function knownFormKindsMatch(
  prevKind: string | null,
  prevPageKind: string | null,
  currentKind: string | null,
  pageKind: string | null,
): boolean {
  return prevKind !== null && currentKind !== null && prevKind === currentKind && pageKind !== null && prevPageKind === pageKind;
}

const PAGE_FORM_KIND_PATTERNS: readonly [string, RegExp][] = [
  ["w2", /\bform\s+w-?2c?\b/i],
  ["1099_int", /\b(?:form\s+)?1099-int\b/i],
  ["1099_div", /\b(?:form\s+)?1099-div\b/i],
  ["1099_r", /\b(?:form\s+)?1099-r\b/i],
  ["1099_nec", /\b(?:form\s+)?1099-nec\b/i],
  ["1099_misc", /\b(?:form\s+)?1099-misc\b/i],
  ["1099_da", /\b(?:form\s+)?1099-da\b/i],
  ["1099_b", /\b(?:form\s+)?1099-b\b/i],
  ["form_3921", /\b(?:form\s+)?3921\b/i],
  ["form_3922", /\b(?:form\s+)?3922\b/i],
  ["form_1098", /\b(?:form\s+)?1098\b/i],
];

function detectPageFormKind(page: string): string | null {
  let matched: string | null = null;
  for (const [kind, re] of PAGE_FORM_KIND_PATTERNS) {
    if (!re.test(page)) continue;
    if (matched !== null && matched !== kind) return null;
    matched = kind;
  }
  return matched;
}

function canonicalAccount(value: string): string {
  const trimmed = value.trim();
  return /^<[A-Za-z]+_[a-f0-9]{8}>$/i.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

function accountValue(match: RegExpExecArray): string | null {
  const raw = match[2];
  if (!raw) return null;
  const value = canonicalAccount(raw);
  if (match[1] && !/[x*]/.test(value.toLowerCase())) return `xxxx${value.replace(/\D/g, "") || value.toLowerCase()}`;
  return value;
}

export function extractPageAccount(page: string): string | null {
  const match = ACCOUNT_ID_RE.exec(page);
  return match ? accountValue(match) : null;
}

function isPlausibleAccountId(value: string): boolean {
  if (PII_ACCOUNT_TOKEN_RE.test(value)) return true;
  if (FOUR_DIGIT_YEAR_RE.test(value) || IRS_FORM_ACCOUNT_RE.test(value)) return false;
  const digits = value.replace(/\D/g, "");
  return digits.length >= 4;
}

export function extractUniquePageAccount(page: string): string | null {
  const accounts = new Map<string, string>();
  for (const match of page.matchAll(ACCOUNT_ID_GLOBAL_RE)) {
    const value = accountValue(match);
    if (value && isPlausibleAccountId(value)) {
      const key = value.toLowerCase();
      if (!accounts.has(key)) accounts.set(key, value);
    }
  }
  return accounts.size === 1 ? ([...accounts.values()][0] ?? null) : null;
}

export function extractPageRecipient(page: string): string | null {
  const match = RECIPIENT_TOKEN_RE.exec(page);
  return match?.[1] ? match[1].trim().toLowerCase() : null;
}

export function partyOwnerKey(scope: ScopeKey): string {
  return `${scope.party}\u0000${scope.owner ?? ""}`;
}

function isMaskedOrLast4(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return digits.length === 4 || (digits.length >= 4 && /[x*]/i.test(value));
}

export function accountsCompatible(left: string | null, right: string | null): boolean {
  if (left === null || right === null) return true;
  if (left === right || left.toLowerCase() === right.toLowerCase()) return true;
  if (PII_ACCOUNT_TOKEN_RE.test(left.toLowerCase()) || PII_ACCOUNT_TOKEN_RE.test(right.toLowerCase())) return false;
  const leftDigits = left.replace(/\D/g, "");
  const rightDigits = right.replace(/\D/g, "");
  if (leftDigits.length >= 4 && rightDigits.length >= 4 && (isMaskedOrLast4(left) || isMaskedOrLast4(right))) {
    return leftDigits.slice(-4) === rightDigits.slice(-4);
  }
  return false;
}

export function ownerHintsCompatible(left: string | null | undefined, right: string | null | undefined): boolean {
  return !left || !right || left === right;
}

export function scopesCompatible(original: ScopeKey, corrected: ScopeKey): boolean {
  if (!original.party || !corrected.party || original.party !== corrected.party) return false;
  if (original.owner !== undefined && corrected.owner !== undefined && original.owner !== corrected.owner) {
    return false;
  }
  return (
    accountsCompatible(original.account, corrected.account) &&
    recipientsCompatible(original.recipient, corrected.recipient) &&
    ownerHintsCompatible(original.ownerHint, corrected.ownerHint)
  );
}

export function scopesStronglyMatch(original: ScopeKey, corrected: ScopeKey): boolean {
  if (!scopesCompatible(original, corrected)) return false;
  const matchedAccount = original.account !== null && corrected.account !== null && accountsCompatible(original.account, corrected.account);
  const matchedRecipient =
    original.recipient !== null &&
    corrected.recipient !== null &&
    original.recipient === corrected.recipient &&
    original.account === null &&
    corrected.account === null;
  return matchedAccount || matchedRecipient;
}

export function identifiesAnyOriginal(corrected: ScopeKey, originals: readonly ScopeKey[]): boolean {
  return originals.some((original) => scopesStronglyMatch(original, corrected));
}

export function canUnambiguouslySupersede(original: ScopeKey, corrected: ScopeKey): boolean {
  return scopesCompatible(original, corrected) && (original.account !== null || corrected.account === null);
}

export interface EventDateKey {
  dateGranted?: string;
  dateExercised?: string;
}

const SLASH_ISO_DATE = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/;

export function canonicalIsoDate(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const slashIso = SLASH_ISO_DATE.exec(trimmed);
  const parsed = parseDate(slashIso ? `${slashIso[1]}-${slashIso[2]}-${slashIso[3]}` : trimmed);
  if (!parsed) return trimmed;
  return `${String(parsed.year).padStart(4, "0")}-${String(parsed.month).padStart(2, "0")}-${String(parsed.day).padStart(2, "0")}`;
}

export function form3921DatesCompatible(original: EventDateKey, corrected: EventDateKey): boolean {
  const sameOrMissing = (a: string | undefined, b: string | undefined) => a === undefined || b === undefined || a === b;
  return (
    sameOrMissing(canonicalIsoDate(original.dateGranted), canonicalIsoDate(corrected.dateGranted)) &&
    sameOrMissing(canonicalIsoDate(original.dateExercised), canonicalIsoDate(corrected.dateExercised))
  );
}

export interface EventScopedCandidate<T> {
  record: T;
  scope: ScopeKey;
  dates: EventDateKey;
  matched: boolean;
}

export function resolveEventScopedSupersession<T>(
  normals: readonly EventScopedCandidate<T>[],
  corrected: readonly EventScopedCandidate<T>[],
): { superseded: Set<T>; accountScopedAmbiguous: Set<T>; multiMatchAmbiguous: Set<T> } {
  const superseded = new Set<T>();
  const accountScopedAmbiguous = new Set<T>();
  const multiMatchAmbiguous = new Set<T>();
  const flagCandidate = (orig: EventScopedCandidate<T>, corr: EventScopedCandidate<T>) => {
    (orig.scope.account === null && corr.scope.account !== null ? accountScopedAmbiguous : multiMatchAmbiguous).add(orig.record);
  };
  for (const corr of corrected) {
    const compat = normals.filter((orig) => scopesCompatible(orig.scope, corr.scope) && form3921DatesCompatible(orig.dates, corr.dates));
    if (compat.length === 0) continue;
    if (corr.matched) {
      for (const orig of compat) flagCandidate(orig, corr);
      continue;
    }
    const strong = compat.filter((orig) => scopesStronglyMatch(orig.scope, corr.scope));
    const pool = strong.length > 0 ? strong : compat;
    const poolSet = new Set(pool);
    for (const orig of compat) if (!poolSet.has(orig)) flagCandidate(orig, corr);
    const [singlePool] = pool;
    if (pool.length === 1 && singlePool) {
      if (scopesStronglyMatch(singlePool.scope, corr.scope) || canUnambiguouslySupersede(singlePool.scope, corr.scope)) {
        superseded.add(singlePool.record);
      } else {
        accountScopedAmbiguous.add(singlePool.record);
      }
      continue;
    }
    for (const orig of pool) multiMatchAmbiguous.add(orig.record);
  }
  for (const record of superseded) {
    accountScopedAmbiguous.delete(record);
    multiMatchAmbiguous.delete(record);
  }
  return { superseded, accountScopedAmbiguous, multiMatchAmbiguous };
}

const SUPERSEDED_ORIGINAL_MARKERS: readonly RegExp[] = [
  /\bsuperseded\s+by\s+(?:a\s+|the\s+)?(?:later\s+)?corrected\b/i,
  /\boriginal\s+statement\b[^\n]*\bsuperseded\b/i,
  /\bdo\s+not\s+(?:file|report)\s+this\s+superseded\s+original\b/i,
  /\breplaced\s+by\s+(?:a\s+|the\s+)?(?:later\s+)?corrected\s+(?:statement|form)\b/i,
];

const CORRECTED_STATEMENT_MARKERS: readonly RegExp[] = [
  /(?:\[\s*[xX✓✔]\s*\]|\(\s*[xX✓✔]\s*\)|[☑☒✓✔■])\s*CORRECTED\b/i,
  /(?:^|\n)[ \t]*CORRECTED\s+(?:STATEMENT|FORM\s+(?:W-?2|1099(?:-[A-Z]+)?|1098|392[12])|W-?2|1099(?:-[A-Z]+)?|1098|392[12])\b/i,
  /(?<!\b(?:by|later|the|a|for|of|see)\s+)CORRECTED\s+STATEMENT\b/i,
  /\bFORM\s+(?:W-?2C|W-?2\s+CORRECTED|1099(?:-[A-Z]+)?\s+CORRECTED|1098\s+CORRECTED|392[12]\s+CORRECTED)\b/i,
];

export function inferRecordKind(records: readonly object[]): string | null {
  const first = records[0];
  if (!first) return null;
  if ("box1WagesCents" in first) return "w2";
  if ("box1InterestCents" in first) return "1099_int";
  if ("box1aOrdinaryDividendsCents" in first) return "1099_div";
  if ("box2EarningsOnExcessCents" in first) return "1099_sa";
  if ("box1GrossDistributionCents" in first) return "1099_r";
  if ("box1NonemployeeCompensationCents" in first) return "1099_nec";
  if ("box1RentsCents" in first) return "1099_misc";
  if ("exercisePricePerShareMicros" in first) return "form_3921";
  if ("purchasePricePerShareMicros" in first) return "form_3922";
  if ("box1MortgageInterestCents" in first) return "form_1098";
  if ("box1UnemploymentCents" in first) return "1099_g";
  if ("box1aGrossAmountCents" in first) return "1099_k";
  if ("box1GrossWinningsCents" in first) return "w2_g";
  if ("box1StudentLoanInterestCents" in first) return "form_1098e";
  if ("proceedsCents" in first) return "source" in first && first.source === "crypto" ? "1099_da" : "1099_b";
  return null;
}

function isSupersededOriginalPage(page: string): boolean {
  return SUPERSEDED_ORIGINAL_MARKERS.some((re) => re.test(page));
}
export function isCorrectedStatementPage(page: string): boolean {
  if (isSupersededOriginalPage(page)) return false;
  return CORRECTED_STATEMENT_MARKERS.some((re) => re.test(page));
}

function pageStatementLifecycle(page: string): StatementLifecycle {
  if (isSupersededOriginalPage(page)) return "superseded_original";
  if (isCorrectedStatementPage(page)) return "corrected";
  return "normal";
}
export function pageStatementMeta(page: string): PageStatementMeta {
  return {
    lifecycle: pageStatementLifecycle(page),
    account: extractPageAccount(page),
    uniqueAccount: extractUniquePageAccount(page),
    recipient: extractPageRecipient(page),
    continuation: isContinuationPage(page),
    explicitContinuation: isExplicitContinuationPage(page),
    standaloneHeader: hasStandaloneStatementHeader(page),
    formKind: detectPageFormKind(page),
  };
}
