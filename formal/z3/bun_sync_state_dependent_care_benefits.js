import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { excludedDependentCareBenefitsCents } from "../../src/tax/states/dependent-care-benefits.ts";

const { rows } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of rows) {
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
  const federal =
    vector.fedOverride !== null ? { form2441ExcludedEmployerBenefitsCents: vector.fedOverride } : {};
  const actual = {
    excludedCents: excludedDependentCareBenefitsCents(
      input,
      federal,
      vector.expenses,
      vector.earnedLimit,
      makeLineMath(vector.mode),
    ),
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(
        `State dependent care benefits ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`,
      );
    }
  }
  checked++;
}

console.log(checked);
