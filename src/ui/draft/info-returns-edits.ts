import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";

export function emptyInfoReturns(): Pick<
  TaxReturnInputDraft,
  "form1099Gs" | "form1099Ks" | "formW2Gs" | "form1098Es" | "form1099SAs" | "ssa1099s"
> {
  return { form1099Gs: [], form1099Ks: [], formW2Gs: [], form1098Es: [], form1099SAs: [], ssa1099s: [] };
}
