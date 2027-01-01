const TOKENIZED_ACCOUNT = /^<[a-z0-9_]+_[0-9a-f]+>$/i;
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

export function canonicalMaskedAccount(accountId: string): { accountId: string; masked: boolean } | undefined {
  const trimmed = accountId.trim();
  if (trimmed === "" || TOKENIZED_ACCOUNT.test(trimmed)) return undefined;
  const masked = isMaskedLotAccount(trimmed);
  const visible = masked ? (LABELED_LAST_FOUR_SUFFIX.exec(trimmed)?.[1] ?? trimmed).replace(LEADING_MASK_TOKENS, "") : trimmed;
  const characters = [...visible.replace(/[^\p{L}\p{N}]/gu, "")];
  const suffix = !masked && characters.length <= 4 ? "" : characters.slice(-4).join("").toLowerCase();
  return { accountId: `****${suffix}`, masked };
}
