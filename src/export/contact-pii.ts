export const EMAIL_PATTERN = /[\p{L}\p{N}_.%+'-]{1,64}@(?:[\p{L}\p{N}-]{1,63}\.){1,8}[\p{L}\p{N}]{2,24}/giu;

export const PHONE_PATTERNS: readonly RegExp[] = [
  /(?<!\d)(?:\+?1[ \t.-]?)?\(\d{3}\)[ \t.-]*\d{3}[ \t.-]{0,3}\d{4}(?!\d)/gu,
  /(?<!\d)(?:\+?1[ \t.-])?\d{3}[ \t.-]\d{3}[ \t.-]\d{4}(?!\d)/gu,
  /(?<!\d)\+[1-9]\d{0,2}[ \t.-]?(?:\(?\d{2,4}\)?[ \t.-]?){2,4}\d{2,4}(?!\d)/gu,
];

const NUMERIC_PRICE = /^[\d.]+@[\d.]+$/;

export function stripContactPii(value: string, replacement = " "): string {
  return [EMAIL_PATTERN, ...PHONE_PATTERNS].reduce(
    (text, pattern) => text.replace(pattern, (match) => (NUMERIC_PRICE.test(match) ? match : replacement)),
    value,
  );
}
