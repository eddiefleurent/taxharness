import type { NormalizedPage } from "./native-pdf-money.js";
import { RECORD_ARRAY_KEYS, RECORDLESS_PAGE_KINDS } from "./native-pdf-schema.js";

export const TAX_BEARING_PAGE_KINDS: ReadonlySet<unknown> = new Set(["tax_form", "continuation", "summary"]);

export function nativePageHasRecords(page: NormalizedPage): boolean {
  return RECORD_ARRAY_KEYS.some((key) => (page[key]?.length ?? 0) > 0) || page.priorYearForm1040 !== undefined;
}

export function pageKindConflict(a: NormalizedPage, b: NormalizedPage): boolean {
  if (nativePageHasRecords(a) || nativePageHasRecords(b)) return false;
  return (
    (TAX_BEARING_PAGE_KINDS.has(a.pageKind) && RECORDLESS_PAGE_KINDS.has(b.pageKind)) ||
    (TAX_BEARING_PAGE_KINDS.has(b.pageKind) && RECORDLESS_PAGE_KINDS.has(a.pageKind))
  );
}
