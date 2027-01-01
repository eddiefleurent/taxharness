import { type CapitalLot, CapitalLotSchema } from "../tax/core/schemas.js";
import { isTokenizedAccountId } from "./dedupe-lots.js";
import { isCorrectedDraftRecord } from "./draft-lifecycle-merge.js";

const MASKED_ACCOUNT_PREFIX = /^(?:\*+|•+|#+|…|\.{2,}|x{2,})[\s._-]*[\p{L}\p{N}]{0,4}$/iu;
const MASK_SYMBOLS = /[*•…]|##|\.{2,}|(?<!\p{L})x{2,}(?!\p{L})/iu;
const SHORT_SUFFIX_AFTER_MARK = /(?:(?<![\p{L}\p{N}])x|#)[\s._-]*\d{1,4}$/iu;
const LABELED_LAST_FOUR_SUFFIX = /\b(?:ending\s+in|last[\s-]*(?:4|four))\b(.*)$/i;
const LEADING_MASK_TOKENS = /^(?:[*•#….\s_-]|x{2,}|x(?=[\s._-]|$|[*•#….\d]))+/iu;

function isMaskedLotAccount(accountId: string): boolean {
  if (/^\d{1,4}$/.test(accountId.replace(/[\s._-]/g, ""))) return true;
  const labeled = LABELED_LAST_FOUR_SUFFIX.exec(accountId);
  if (labeled) return /^\d{1,4}$/.test((labeled[1] ?? "").replace(/\D/g, ""));
  if (accountId.replace(/\D/g, "").length > 4) return false;
  return [MASKED_ACCOUNT_PREFIX, MASK_SYMBOLS, SHORT_SUFFIX_AFTER_MARK].some((pattern) => pattern.test(accountId));
}

function canonicalMaskedAccount(accountId: string): { accountId: string; masked: boolean } | undefined {
  const trimmed = accountId.trim();
  if (trimmed === "" || isTokenizedAccountId(trimmed)) return undefined;
  const masked = isMaskedLotAccount(trimmed);
  const visible = masked ? (LABELED_LAST_FOUR_SUFFIX.exec(trimmed)?.[1] ?? trimmed).replace(LEADING_MASK_TOKENS, "") : trimmed;
  const characters = [...visible.replace(/[^\p{L}\p{N}]/gu, "")];
  const suffix = !masked && characters.length <= 4 ? "" : characters.slice(-4).join("").toLowerCase();
  return { accountId: `****${suffix}`, masked };
}

interface LotKeyInfo {
  exactKey: string;
  canonicalKey?: string;
  masked: boolean;
}

export function maskedLotMatcher<T>(
  existing: readonly unknown[],
  incoming: readonly T[],
  keyOf: (lot: CapitalLot) => string,
  fallbackKeyOf: (record: unknown) => string,
): { keyOf: (record: unknown) => string; ambiguityOf: (record: unknown) => { key: string; masked: boolean } | undefined; incoming: T[] } {
  const inspect = (record: unknown): LotKeyInfo => {
    const parsed = CapitalLotSchema.safeParse(record);
    if (!parsed.success) return { exactKey: fallbackKeyOf(record), masked: false };
    const exactKey = keyOf(parsed.data);
    if (isCorrectedDraftRecord(record) || parsed.data.accountId === undefined) return { exactKey, masked: false };
    const canonical = canonicalMaskedAccount(parsed.data.accountId);
    if (canonical === undefined) return { exactKey, masked: false };
    return { exactKey, canonicalKey: keyOf({ ...parsed.data, accountId: canonical.accountId }), masked: canonical.masked };
  };

  const buckets = new Map<string, { hasMasked: boolean; unmaskedExactKeys: Set<string> }>();
  for (const record of [...existing, ...incoming]) {
    const { canonicalKey, exactKey, masked } = inspect(record);
    if (canonicalKey === undefined) continue;
    const bucket = buckets.get(canonicalKey) ?? { hasMasked: false, unmaskedExactKeys: new Set<string>() };
    buckets.set(canonicalKey, bucket);
    if (masked) bucket.hasMasked = true;
    else bucket.unmaskedExactKeys.add(exactKey);
  }
  const foldedKey = ({ canonicalKey, exactKey }: LotKeyInfo): string => {
    const bucket = canonicalKey === undefined ? undefined : buckets.get(canonicalKey);
    return canonicalKey !== undefined && bucket?.hasMasked && bucket.unmaskedExactKeys.size <= 1 ? canonicalKey : exactKey;
  };

  const occurrences = new Map<string, number>();
  const representatives = new Map<string, { index: number; masked: boolean }>();
  for (const [index, record] of incoming.entries()) {
    const info = inspect(record);
    const occurrence = occurrences.get(info.exactKey) ?? 0;
    occurrences.set(info.exactKey, occurrence + 1);
    const slot = JSON.stringify([foldedKey(info), occurrence]);
    const current = representatives.get(slot);
    if (!current || (current.masked && !info.masked)) representatives.set(slot, { index, masked: info.masked });
  }
  const chosen = new Set([...representatives.values()].map(({ index }) => index));

  const ambiguityOf = (record: unknown) => {
    const { canonicalKey, masked } = inspect(record);
    const bucket = canonicalKey === undefined ? undefined : buckets.get(canonicalKey);
    return canonicalKey !== undefined && bucket?.hasMasked && bucket.unmaskedExactKeys.size > 1 ? { key: canonicalKey, masked } : undefined;
  };

  return { keyOf: (record) => foldedKey(inspect(record)), ambiguityOf, incoming: incoming.filter((_, index) => chosen.has(index)) };
}
