import { describe, expect, it } from "vitest";
import { discoverEligibleTaxBreaks } from "../../src/mcp/core/tax-break-discovery.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (amount: number) => Math.round(amount * 100);

describe("Medicare-enrolled primary with HSA-eligible spouse patchHint", () => {
  it("requires eligibleMonths so applying the patchHint yields the full $8,550 spouse deduction and $0 Form 5329 excise tax", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 67,
      spouseAge: 50,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: dollars(24_000) }],
      w2s: [{ id: "w-spouse", owner: "spouse", employer: "Acme", box1WagesCents: dollars(80_000), box2FedWithheldCents: dollars(8_000) }],
    };

    const parsedDraft = TaxReturnInputSchema.parse(draft);
    const baseline = calculateReturn(parsedDraft);
    const hsaBreak = discoverEligibleTaxBreaks(parsedDraft, baseline).find((entry) => entry.id === "hsa_contribution");
    expect(hsaBreak?.inputField).toBe("hsa");
    expect(hsaBreak?.patchHint?.required).toEqual(["coverage", "eligibleMonths", "spouseCoverage", "spouseDirectContributionsCents"]);
    expect(hsaBreak?.question).toContain("hsa.eligibleMonths");

    const hsaPatch: Record<string, unknown> = {};
    for (const key of hsaBreak!.patchHint!.required) {
      if (key === "spouseDirectContributionsCents") hsaPatch[key] = dollars(8_550);
      else if (key === "eligibleMonths") hsaPatch[key] = 0;
      else hsaPatch[key] = "family";
    }

    const parsed = TaxReturnInputSchema.parse({ ...draft, hsa: hsaPatch });
    const result = calculateReturn(parsed);

    expect(result.federal.hsa?.spouse?.deductionCents ?? 0).toBe(dollars(8_550));
    expect(result.federal.hsa?.primary?.excessContributionExciseCents ?? 0).toBe(0);
    expect(result.federal.hsa?.spouse?.excessContributionExciseCents ?? 0).toBe(0);
    expect(result.federal.totalTaxCents).toBeLessThan(baseline.federal.totalTaxCents);
  });
});
