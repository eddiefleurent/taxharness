import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { excludedDependentCareBenefitsCents } from "../../src/tax/states/dependent-care-benefits.ts";

export function evalStateDependentCareBenefitsRow(vector) {
  const input = TaxReturnInputSchema.parse({
    taxYear: vector.year,
    filingStatus: vector.status,
    roundingMode: vector.mode,
    dependentCareMfsException: vector.mfsException ?? false,
    employerDependentCareBenefitsCents: vector.empBenefits,
    w2s: [
      {
        id: "w1",
        employer: "E1",
        owner: "primary",
        box1WagesCents: 1_000_000,
        box2FedWithheldCents: 0,
        box10DependentCareBenefitsCents: vector.w1Box10,
        dependentCareBenefitsIncludedInBox1Cents: vector.w1Box1Incl,
      },
      {
        id: "w2",
        employer: "E2",
        owner: "primary",
        box1WagesCents: 1_000_000,
        box2FedWithheldCents: 0,
        box10DependentCareBenefitsCents: vector.w2Box10,
        dependentCareBenefitsIncludedInBox1Cents: vector.w2Box1Incl,
      },
    ],
  });
  if (vector.sparse) input.w2s = [{ box10DependentCareBenefitsCents: vector.w1Box10 }, {}];
  const federal =
    vector.fedOverride !== null ? { form2441ExcludedEmployerBenefitsCents: vector.fedOverride } : {};
  return {
    excludedCents: excludedDependentCareBenefitsCents(
      input,
      federal,
      vector.expenses,
      vector.earnedLimit,
      makeLineMath(vector.mode),
    ),
  };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateDependentCareBenefitsRow(vector))));
}
