import { normalizeParty } from "./multi-account-summary.js";

const GENERIC_PAYER_WORDS: ReadonlySet<string> = new Set(
  "the and inc llc llp ltd corp corporation company services service brokerage securities investments investment financial group bank csv xls xlsx txf tax form forms consolidated export report statement year int div interest dividend dividends income summary account accounts broker data part file sheet workbook document record records upload download import copy final revised updated amended corrected joint individual personal trust ira roth traditional savings checking credit union national federal american first capital holdings partners advisors management wealth asset assets clearing custody global mutual fund funds money market one two three new usa unknown none".split(
    " ",
  ),
);

const PLACEHOLDER_PAYERS: ReadonlySet<string> = new Set(["", "unknown", "unknown payer", "n/a", "na", "none", "-", "brokerage"]);

const payerTokens = (payer: string): ReadonlySet<string> =>
  new Set(
    payer
      .toLowerCase()
      .replace(/[^a-z]+/g, " ")
      .split(" ")
      .filter((w) => w.length >= 3 && !GENERIC_PAYER_WORDS.has(w)),
  );

export function payersCompatible(left: string, right: string): boolean {
  const normLeft = normalizeParty(left);
  const normRight = normalizeParty(right);
  if (normLeft === normRight && !PLACEHOLDER_PAYERS.has(normLeft)) return true;
  const a = payerTokens(left);
  const b = payerTokens(right);
  if (a.size === 0 || b.size === 0) return false;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) if (!large.has(token)) return false;
  return true;
}

type NormalizedAccount = { norm: string; digits: string };
type PositionList = { positions: number[]; head: number };
type TokenSetEntry = { tokens: readonly string[]; tokenSet: ReadonlySet<string>; accounts: AccountIndex; firstPosition: number };
type TokenSetList = { entries: TokenSetEntry[]; head: number };

type MatchContext = {
  scanBudget: number;
  missedSubsets: Map<PayerAccountIndex, Set<string>>;
  missedSupersets: Map<PayerAccountIndex, Set<string>>;
  touchedPositions: PositionList[];
  touchedTokenSets: TokenSetList[];
};

const TOKEN_SEP = "\u0000";
const MAX_SUBSET_ENUM_TOKENS = 12;
const MIN_SCAN_BUDGET = 4_096;
const SCAN_BUDGET_FACTOR = 32;
const compareTokens = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const createMatchContext = (poolSize: number, incomingSize: number): MatchContext => ({
  scanBudget: Math.max(MIN_SCAN_BUDGET, (poolSize + incomingSize) * SCAN_BUDGET_FACTOR),
  missedSubsets: new Map(),
  missedSupersets: new Map(),
  touchedPositions: [],
  touchedTokenSets: [],
});

export function resetMatchContext(ctx: MatchContext): void {
  for (const list of ctx.touchedPositions) list.head = 0;
  for (const list of ctx.touchedTokenSets) list.head = 0;
}

export const normalizeAccount = (account: string | undefined): NormalizedAccount => {
  const norm = account?.trim().toLowerCase() ?? "";
  return { norm, digits: norm === "" ? "" : norm.replace(/\D/g, "") };
};

export function accountsConflict(left: string | undefined, right: string | undefined): boolean {
  const a = normalizeAccount(left);
  const b = normalizeAccount(right);
  if (a.norm === "" || b.norm === "") return false;
  if (a.digits === "" || b.digits === "") return a.norm !== b.norm;
  if (a.digits.length > 4 && b.digits.length > 4) return a.digits !== b.digits;
  const width = Math.min(4, a.digits.length, b.digits.length);
  return a.digits.slice(-width) !== b.digits.slice(-width);
}

const KNOWN_BROKER_ALIASES: readonly (readonly [alias: string, canonical: string])[] = [
  ["coinbase", "coinbase"],
  ["kraken", "kraken"],
  ["gemini", "gemini"],
  ["binance", "binance"],
  ["bitstamp", "bitstamp"],
  ["webull", "webull"],
  ["fidelity", "fidelity"],
  ["national financial services", "fidelity"],
  ["schwab", "schwab"],
  ["charles schwab", "schwab"],
  ["vanguard", "vanguard"],
  ["robinhood", "robinhood"],
  ["wealthfront", "wealthfront"],
  ["merrill", "merrill"],
  ["ameritrade", "ameritrade"],
  ["ibkr", "ibkr"],
  ["interactive brokers", "ibkr"],
  ["etrade", "etrade"],
  ["e trade", "etrade"],
  ["morgan stanley", "etrade"],
  ["ally invest", "ally invest"],
  ["tastyworks", "tastyworks"],
];

const GENERIC_BROKER_NAMES = new Set([
  "brokerage",
  "broker",
  "unknown",
  "unknown broker",
  "unknown payer",
  "n a",
  "na",
  "none",
  "other",
  "generic",
]);

const BROKER_FILENAME_TOKENS = new Set(["csv", "xls", "xlsx", "txf", "pdf", "txt", "json"]);

function brokerWords(broker: string): string[] {
  return broker
    .toLowerCase()
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

export function knownBrokerIdentity(broker: string): string {
  const padded = ` ${brokerWords(broker).join(" ")} `;
  for (const [alias, canonical] of KNOWN_BROKER_ALIASES) {
    if (padded.includes(` ${alias} `)) return canonical;
  }
  return "";
}

export function canonicalBrokerKey(broker: string | undefined): string {
  const raw = broker?.trim() ?? "";
  if (raw === "") return "";
  const known = knownBrokerIdentity(raw);
  if (known !== "") return known;
  const words = brokerWords(raw);
  if (words.length === 0) return "";
  const joined = words.join(" ");
  if (GENERIC_BROKER_NAMES.has(joined) || words.some((word) => BROKER_FILENAME_TOKENS.has(word))) return "";
  return joined;
}

export function brokersConflict(left: string | undefined, right: string | undefined): boolean {
  const a = knownBrokerIdentity(left ?? "");
  const b = knownBrokerIdentity(right ?? "");
  return a !== "" && b !== "" && a !== b;
}

export function getOrInit<K, V>(map: Map<K, V>, key: K, init: () => V): V {
  const existing = map.get(key);
  if (existing !== undefined) return existing;
  const created = init();
  map.set(key, created);
  return created;
}

const appendPosition = (map: Map<string, PositionList>, key: string, position: number): void => {
  getOrInit(map, key, () => ({ positions: [], head: 0 })).positions.push(position);
};

function nextUnclaimed(list: PositionList | undefined, claimed: Uint8Array, touched?: PositionList[]): number {
  if (!list) return -1;
  while (list.head < list.positions.length) {
    const pos = list.positions[list.head];
    if (pos === undefined) return -1;
    if (claimed[pos] === 0) return pos;
    if (touched && list.head === 0) touched.push(list);
    list.head++;
  }
  return -1;
}

export const minPos = (current: number, candidate: number): number =>
  candidate < 0 ? current : current < 0 || candidate < current ? candidate : current;

const subsetKey = (tokens: readonly string[], mask: number): string => tokens.filter((_, i) => (mask & (1 << i)) !== 0).join(TOKEN_SEP);

const hasAllTokens = (container: ReadonlySet<string>, required: readonly string[]): boolean => required.every((t) => container.has(t));

export class AccountIndex {
  private readonly all: PositionList = { positions: [], head: 0 };
  private readonly empty: PositionList = { positions: [], head: 0 };
  private readonly byNonDigit = new Map<string, PositionList>();
  private readonly byFullDigits = new Map<string, PositionList>();
  private readonly byShortDigits = new Map<string, PositionList>();
  private readonly byDigitSuffix = new Map<string, PositionList>();

  add(account: NormalizedAccount, position: number): void {
    this.all.positions.push(position);
    if (account.norm === "") this.empty.positions.push(position);
    else if (account.digits === "") appendPosition(this.byNonDigit, account.norm, position);
    else {
      const d = account.digits;
      appendPosition(d.length > 4 ? this.byFullDigits : this.byShortDigits, d, position);
      for (let w = 1, max = Math.min(4, d.length); w <= max; w++) appendPosition(this.byDigitSuffix, d.slice(-w), position);
    }
  }

  isExhausted = (claimed: Uint8Array, touched?: PositionList[]): boolean => nextUnclaimed(this.all, claimed, touched) < 0;

  firstUnclaimed(account: NormalizedAccount, claimed: Uint8Array, touched?: PositionList[]): number {
    if (account.norm === "") return nextUnclaimed(this.all, claimed, touched);
    let best = nextUnclaimed(this.empty, claimed, touched);
    const { digits } = account;
    if (digits === "") return minPos(best, nextUnclaimed(this.byNonDigit.get(account.norm), claimed, touched));
    if (digits.length > 4) {
      best = minPos(best, nextUnclaimed(this.byFullDigits.get(digits), claimed, touched));
      for (let w = 1; w <= 4; w++) best = minPos(best, nextUnclaimed(this.byShortDigits.get(digits.slice(-w)), claimed, touched));
      return best;
    }
    best = minPos(best, nextUnclaimed(this.byDigitSuffix.get(digits), claimed, touched));
    for (let w = 1; w < digits.length; w++) best = minPos(best, nextUnclaimed(this.byShortDigits.get(digits.slice(-w)), claimed, touched));
    return best;
  }
}

type ScanResult = { best: number; matched: boolean; complete: boolean };

function scanTokenSetList(
  list: TokenSetList | undefined,
  account: NormalizedAccount,
  claimed: Uint8Array,
  best: number,
  matches: (candidate: TokenSetEntry) => boolean,
  ctx: MatchContext,
): ScanResult {
  if (!list) return { best, matched: false, complete: true };
  if (ctx.scanBudget <= 0) return { best, matched: false, complete: false };
  while (list.head < list.entries.length && list.entries[list.head]?.accounts.isExhausted(claimed, ctx.touchedPositions)) {
    if (list.head === 0) ctx.touchedTokenSets.push(list);
    list.head++;
  }
  let matched = false;
  for (let i = list.head; i < list.entries.length; i++) {
    const candidate = list.entries[i];
    if (!candidate) break;
    if (best >= 0 && candidate.firstPosition >= best) return { best, matched, complete: false };
    if (ctx.scanBudget <= 0) return { best, matched, complete: false };
    ctx.scanBudget--;
    if (matches(candidate)) {
      matched = true;
      best = minPos(best, candidate.accounts.firstUnclaimed(account, claimed, ctx.touchedPositions));
    }
  }
  return { best, matched, complete: true };
}

export class PayerAccountIndex {
  private readonly byNormPayer = new Map<string, AccountIndex>();
  private readonly byTokenSet = new Map<string, TokenSetEntry>();
  private readonly tokenToTokenSets = new Map<string, TokenSetList>();
  private readonly tokenToAccounts = new Map<string, AccountIndex>();

  add(payer: string, account: NormalizedAccount, position: number): void {
    const normPayer = normalizeParty(payer);
    if (!PLACEHOLDER_PAYERS.has(normPayer)) getOrInit(this.byNormPayer, normPayer, () => new AccountIndex()).add(account, position);
    const tokens = [...payerTokens(payer)].sort(compareTokens);
    if (tokens.length === 0) return;
    const fuzzy = tokens.length <= MAX_SUBSET_ENUM_TOKENS;
    if (fuzzy) {
      for (const token of tokens) getOrInit(this.tokenToAccounts, token, () => new AccountIndex()).add(account, position);
    }
    const key = tokens.join(TOKEN_SEP);
    let entry = this.byTokenSet.get(key);
    if (!entry) {
      entry = { tokens, tokenSet: new Set(tokens), accounts: new AccountIndex(), firstPosition: position };
      this.byTokenSet.set(key, entry);
      if (fuzzy) {
        for (const token of tokens) getOrInit(this.tokenToTokenSets, token, () => ({ entries: [], head: 0 })).entries.push(entry);
      }
    }
    entry.accounts.add(account, position);
  }

  firstUnclaimed(payer: string, account: NormalizedAccount, claimed: Uint8Array, ctx: MatchContext): number {
    const normPayer = normalizeParty(payer);
    let best = PLACEHOLDER_PAYERS.has(normPayer)
      ? -1
      : (this.byNormPayer.get(normPayer)?.firstUnclaimed(account, claimed, ctx.touchedPositions) ?? -1);
    const tokens = [...payerTokens(payer)].sort(compareTokens);
    if (tokens.length === 0) return best;
    const key = tokens.join(TOKEN_SEP);
    const exact = this.byTokenSet.get(key);
    if (exact) best = minPos(best, exact.accounts.firstUnclaimed(account, claimed, ctx.touchedPositions));
    if (tokens.length > MAX_SUBSET_ENUM_TOKENS) return best;
    if (!ctx.missedSubsets.get(this)?.has(key) && ctx.scanBudget > 0) {
      best = this.matchSubsets(tokens, key, account, claimed, best, ctx);
    }
    if (ctx.missedSupersets.get(this)?.has(key) || ctx.scanBudget <= 0) return best;
    let rarestToken = "";
    let rarest: TokenSetList | undefined;
    for (const token of tokens) {
      const list = this.tokenToTokenSets.get(token);
      if (!list) {
        getOrInit(ctx.missedSupersets, this, () => new Set<string>()).add(key);
        return best;
      }
      if (!rarest || list.entries.length - list.head < rarest.entries.length - rarest.head) {
        rarest = list;
        rarestToken = token;
      }
    }
    const acctPos = this.tokenToAccounts.get(rarestToken)?.firstUnclaimed(account, claimed, ctx.touchedPositions) ?? -1;
    if (acctPos < 0 || (best >= 0 && acctPos >= best)) return best;
    const sup = scanTokenSetList(
      rarest,
      account,
      claimed,
      best,
      (c) => c.tokens.length > tokens.length && hasAllTokens(c.tokenSet, tokens),
      ctx,
    );
    if (sup.complete && !sup.matched) getOrInit(ctx.missedSupersets, this, () => new Set<string>()).add(key);
    return sup.best;
  }

  private matchSubsets(
    tokens: readonly string[],
    key: string,
    account: NormalizedAccount,
    claimed: Uint8Array,
    best: number,
    ctx: MatchContext,
  ): number {
    let matched = false;
    let complete = true;
    if (1 << tokens.length <= Math.max(64, this.byTokenSet.size)) {
      for (let mask = 1, limit = (1 << tokens.length) - 1; mask < limit; mask++) {
        if (ctx.scanBudget <= 0) {
          complete = false;
          break;
        }
        ctx.scanBudget--;
        const sub = this.byTokenSet.get(subsetKey(tokens, mask));
        if (sub) {
          matched = true;
          best = minPos(best, sub.accounts.firstUnclaimed(account, claimed, ctx.touchedPositions));
        }
      }
    } else {
      const tokenSet = new Set(tokens);
      const seen = new Set<TokenSetEntry>();
      for (const token of tokens) {
        const acctPos = this.tokenToAccounts.get(token)?.firstUnclaimed(account, claimed, ctx.touchedPositions) ?? -1;
        if (acctPos < 0 || (best >= 0 && acctPos >= best)) {
          complete = false;
          continue;
        }
        const res = scanTokenSetList(
          this.tokenToTokenSets.get(token),
          account,
          claimed,
          best,
          (candidate) => {
            if (candidate.tokens.length >= tokens.length || seen.has(candidate)) return false;
            seen.add(candidate);
            return hasAllTokens(tokenSet, candidate.tokens);
          },
          ctx,
        );
        best = res.best;
        if (res.matched) matched = true;
        if (!res.complete) complete = false;
        if (ctx.scanBudget <= 0) {
          complete = false;
          break;
        }
      }
    }
    if (complete && !matched) getOrInit(ctx.missedSubsets, this, () => new Set<string>()).add(key);
    return best;
  }
}
