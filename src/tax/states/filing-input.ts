import { excludeSpouseW2sAndMiscs, taxParamsFor } from "../core/params.js";
import type { TaxReturnInput } from "../core/schemas.js";

export function stateFilingInput(input: TaxReturnInput): TaxReturnInput {
  if (taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse).includesSpouseWages) return input;
  return {
    ...excludeSpouseW2sAndMiscs(input),
    form1099Rs: input.form1099Rs.filter((form) => form.owner !== "spouse"),
    form1099Necs: input.form1099Necs.filter((form) => form.owner !== "spouse"),
    form1099SAs: input.form1099SAs.filter((form) => form.owner !== "spouse"),
    ssa1099s: input.ssa1099s.filter((form) => form.recipient !== "spouse"),
    ...(input.k1s ? { k1s: input.k1s.filter((k1) => k1.owner !== "spouse") } : {}),
    ...(input.scheduleK1s ? { scheduleK1s: input.scheduleK1s.filter((k1) => k1.owner !== "spouse") } : {}),
  };
}
