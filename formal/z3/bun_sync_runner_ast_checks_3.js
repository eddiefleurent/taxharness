import { calculateReturnWithState } from "../../src/tax/core-engine.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function runAstMutationChecks3(input) {
  const extra = input.extraForms ?? {};

  if ((extra.creditWaterfall ?? []).length > 0) {
    const saversBase = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 }],
      saversCredit: { primary: { contributionsCents: 200_000 }, spouse: { contributionsCents: 200_000 } },
    };
    const both18 = calculateReturnWithState(TaxReturnInputSchema.parse({ ...saversBase, primaryAge: 18, spouseAge: 18 }));
    const prim17 = calculateReturnWithState(TaxReturnInputSchema.parse({ ...saversBase, primaryAge: 17, spouseAge: 18 }));
    const sp17 = calculateReturnWithState(TaxReturnInputSchema.parse({ ...saversBase, primaryAge: 18, spouseAge: 17 }));
    const undefAges = calculateReturnWithState(TaxReturnInputSchema.parse(saversBase));
    assertEq(both18.federal.individualBreaks?.saversCredit?.primaryContributionBaseCents, 200_000, "savers age 18 primary eligible");
    assertEq(both18.federal.individualBreaks?.saversCredit?.spouseContributionBaseCents, 200_000, "savers age 18 spouse eligible");
    assertEq(prim17.federal.individualBreaks?.saversCredit?.primaryContributionBaseCents, 0, "savers age 17 primary ineligible");
    assertEq(prim17.federal.individualBreaks?.saversCredit?.spouseContributionBaseCents, 200_000, "savers age 17 primary leaves spouse");
    assertEq(sp17.federal.individualBreaks?.saversCredit?.spouseContributionBaseCents, 0, "savers age 17 spouse ineligible");
    assertEq(undefAges.federal.individualBreaks?.saversCredit?.primaryContributionBaseCents, 200_000, "savers undefined age eligible");
  }
}
