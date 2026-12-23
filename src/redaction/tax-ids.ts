import { foldForDetection } from "./normalize.js";

const RESIDUAL_SSN_UNMASKED =
  /(?<![\p{L}\p{N}])(?<!\d\.)(?:\d{3}\s*[-.]\s*\d{2}\s*[-.]\s*\d{4}|\d{3}[ \t-]+\d{2}[ \t-]+\d{4}|\d{9})(?!\d)/u;
const RESIDUAL_EIN = /(?<!\d)(?<!\d[-/.])\d{2}[ \t]*[-.][ \t]*\d{7}(?!\d|[-/.]\d)/u;
const RESIDUAL_UK_NINO =
  /(?<![\p{L}\p{N}])[A-Z]{2}(?:\d{6}[A-D]|([ \t-])\d{2}\1\d{2}\1\d{2}\1?[A-D]|([ \t-])\d{6}\2[A-D])(?![\p{L}\p{N}])/iu;
const RESIDUAL_TIN_GLOBAL: readonly RegExp[] = [
  new RegExp(RESIDUAL_SSN_UNMASKED.source, "gu"),
  new RegExp(RESIDUAL_EIN.source, "gu"),
  new RegExp(RESIDUAL_UK_NINO.source, "giu"),
];

export function containsUnmaskedTin(text: string): boolean {
  const folded = foldForDetection(text);
  return RESIDUAL_SSN_UNMASKED.test(folded) || RESIDUAL_EIN.test(folded) || RESIDUAL_UK_NINO.test(folded);
}

export function redactUnmaskedTins(text: string, replacement = "[redacted]"): string {
  if (text.length < 9) return text;
  const folded = foldForDetection(text);
  const spans: Array<[number, number]> = [];
  for (const pattern of RESIDUAL_TIN_GLOBAL) {
    for (const match of folded.matchAll(pattern)) {
      if (match.index !== undefined && match[0].length > 0) {
        spans.push([match.index, match.index + match[0].length]);
      }
    }
  }
  if (spans.length === 0) return text;
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let result = "";
  let cursor = 0;
  for (const [start, end] of spans) {
    if (start < cursor) {
      if (end > cursor) cursor = end;
      continue;
    }
    result += text.slice(cursor, start) + replacement;
    cursor = end;
  }
  return result + text.slice(cursor);
}
