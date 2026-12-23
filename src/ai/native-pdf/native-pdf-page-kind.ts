import type { NormalizedPage } from "./native-pdf-money.js";
import { RECORD_ARRAY_KEYS, RECORDLESS_PAGE_KINDS } from "./native-pdf-schema.js";

export const FORM_TYPE_LABELS: Record<(typeof RECORD_ARRAY_KEYS)[number], string> = {
  w2s: "W-2",
  form1099Ints: "1099-INT",
  form1099Divs: "1099-DIV",
  form1099BSummaries: "1099-B",
  capitalLots: "1099-B",
  form1099Gs: "1099-G",
  form1098Ts: "1098-T",
  form1099Rs: "1099-R",
  form1099Necs: "1099-NEC",
  form1099Miscs: "1099-MISC",
  form3921s: "3921",
  form3922s: "3922",
  form1098s: "1098",
  form1099Ks: "1099-K",
  formW2Gs: "W-2G",
  form1098Es: "1098-E",
  form1099Qs: "1099-Q",
  form1099SAs: "1099-SA",
  form1095As: "1095-A",
  ssa1099s: "SSA-1099",
  form1099Ltcs: "1099-LTC",
  form1099Cs: "1099-C",
  scheduleK1s: "Schedule K-1",
};

export function promoteRecordPageKind(page: NormalizedPage): NormalizedPage {
  if (page.pageKind === "unsupported" || page.pageKind === "instructions") return page;
  if (!RECORDLESS_PAGE_KINDS.has(page.pageKind)) return page;
  const populated = RECORD_ARRAY_KEYS.filter((key) => (page[key]?.length ?? 0) > 0);
  if (populated.length === 0 && (page.priorYearForm1040 === undefined || page.pageKind === "prior_year_return")) return page;
  const labels = populated.map((key) => FORM_TYPE_LABELS[key]);
  const formTypes = [...new Set([...(page.formTypes ?? []), ...labels])].slice(0, 12);
  return { ...page, pageKind: populated.length > 0 ? "tax_form" : "prior_year_return", ...(formTypes.length > 0 ? { formTypes } : {}) };
}

export function fallbackUnsupportedFormTypes(base: NormalizedPage, other: NormalizedPage): { formTypes?: string[] } {
  if (base.pageKind !== "unsupported") return {};
  if (base.formTypes?.some((label) => label.trim())) return {};
  return other.formTypes?.some((label) => label.trim()) ? { formTypes: other.formTypes } : {};
}
