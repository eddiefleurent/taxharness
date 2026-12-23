const UNICODE_SPACE_RE = /[^\S\r\n]|\u0085/g;
const UNICODE_DASH_RE = /[\u2010-\u2015\u2212\uFF0D]/g;
const FULL_WIDTH_DOT_RE = /\uFF0E/g;
const FULL_WIDTH_DIGIT_RE = /[\uFF10-\uFF19]/g;
const FULL_WIDTH_ZERO = 0xff10;

export function foldForDetection(text: string): string {
  return text
    .replace(UNICODE_SPACE_RE, " ")
    .replace(UNICODE_DASH_RE, "-")
    .replace(FULL_WIDTH_DOT_RE, ".")
    .replace(FULL_WIDTH_DIGIT_RE, (digit) => String(digit.charCodeAt(0) - FULL_WIDTH_ZERO));
}
