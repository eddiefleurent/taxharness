import { sumSafeCents } from "./money.js";
import type { W2 } from "./schemas-info-returns.js";

export const NY_TAXABLE_BOX14_CODES: ReadonlySet<string> = new Set([
  "414H",
  "414HSUB",
  "IRC125S",
  "NYC125TAXABLE",
  "NYCIRC125",
  "NYC125",
  "NY414",
  "NY414H",
]);

function normalizeBox14Segment(segment: string): string {
  return segment
    .trim()
    .toUpperCase()
    .replace(/[_-\s()]+/g, "");
}

export function isNyTaxableBox14Code(code: string): boolean {
  const whole = normalizeBox14Segment(code.replace(/\//g, " ").replace(/,/g, " "));
  if (whole.includes("NOTTAXABLE") || whole.includes("NONTAXABLE")) return false;
  return code
    .split(/[/,]/)
    .map(normalizeBox14Segment)
    .some((segment) => NY_TAXABLE_BOX14_CODES.has(segment) || segment.startsWith("NYC125TAXABLE"));
}

export function isGenericSection125Box14Code(code: string): boolean {
  const normalized = normalizeBox14Segment(code);
  return normalized === "125" || normalized === "IRC125";
}

export function nyBox14PretaxCents(w2: Pick<W2, "box14Items" | "box14NyPretaxCents">): number {
  const items = w2.box14Items ?? [];
  if (items.length > 0) {
    return sumSafeCents(items.filter((item) => isNyTaxableBox14Code(item.code)).map((item) => item.amountCents));
  }
  return w2.box14NyPretaxCents ?? 0;
}
