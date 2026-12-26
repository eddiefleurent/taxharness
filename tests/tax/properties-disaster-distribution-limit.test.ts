import { describe, expect, it } from "vitest";
import { FORM_8915F_FIELDS, mapForm8915FFields } from "../../src/export/federal/f8915f-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const LIMIT_DOLLARS = 22_000;
const F = FORM_8915F_FIELDS;

const disasterReturn = (forms: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
  TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    primaryAge: 45,
    form1099Rs: forms.map((form, index) => ({
      id: `d${index}`,
      payer: "Plan",
      box7DistributionCode: "1",
      qualifiedDisasterRecoveryDistribution: true,
      ...form,
    })),
    ...extra,
  });

const shown = (text: Record<string, string>, field: string): number => Number((text[field] ?? "0").replaceAll(",", ""));

describe("Form 8915-F $22,000 limit", () => {
  it("limits the amount paid out, takes the plan cost off line 8, and taxes the rest", () => {
    runProperty({
      name: "plan distribution with after-tax money",
      runs: 80,
      baseSeed: 0x8915_0001,
      generate: (rng) => {
        const paidDollars = rng.pick([rng.int(1, 60) * 300, 22_000, 22_001, rng.int(22_000, 60_000)]);
        return { paidDollars, costDollars: rng.pick([0, rng.int(0, Math.min(paidDollars, LIMIT_DOLLARS) - 1)]), spread: rng.bool() };
      },
      check: ({ paidDollars, costDollars, spread }) => {
        const input = disasterReturn([
          {
            box1GrossDistributionCents: paidDollars * 100,
            box2aTaxableAmountCents: (paidDollars - costDollars) * 100,
            electOutOfThreeYearDisasterSpread: !spread,
          },
        ]);
        const result = calculateReturn(input);
        const { text, divergence } = mapForm8915FFields(input, result);
        expect(divergence).toBeUndefined();
        const line6 = Math.min(paidDollars, LIMIT_DOLLARS);
        const line7 = paidDollars - line6;
        const line10 = line6 - costDollars;
        expect(shown(text, F.line2ColA)).toBe(paidDollars);
        expect(shown(text, F.line2ColB)).toBe(line6);
        expect(shown(text, F.line6TotalQualified)).toBe(line6);
        expect(shown(text, F.line7TaxableExcess)).toBe(line7);
        expect(shown(text, F.line8PlanQualified)).toBe(line6);
        expect(shown(text, F.line9PlanCost)).toBe(costDollars);
        expect(shown(text, F.line10PlanTaxable)).toBe(line10);
        const laterCents = spread ? Math.round((line10 * 200) / 3) : 0;
        expect(Math.abs(result.federal.agiCents - ((line7 + line10) * 100 - laterCents))).toBeLessThanOrEqual(1);
        expect(result.federal.earlyDistributionPenaltyCents).toBe(line7 * 10);
      },
    });
  });

  it("shares one limit across payments for the same disaster by the amount paid out", () => {
    const flood = { disasterId: "DR-4827", electOutOfThreeYearDisasterSpread: true };
    const input = disasterReturn([
      { box1GrossDistributionCents: 2_000_000, box2aTaxableAmountCents: 1_000_000, ...flood },
      { box1GrossDistributionCents: 1_000_000, ...flood },
    ]);
    const { federal } = calculateReturn(input);
    expect(federal.form5329?.totalDisasterDistributionCents).toBe(2_200_000);
    expect(federal.earlyDistributionPenaltyCents).toBe(80_000);
  });

  it("applies the limit before the Form 8606 share, so basis is spread evenly over the IRA payment", () => {
    const input = disasterReturn([{ box1GrossDistributionCents: 4_400_000, iraSepSimple: true, electOutOfThreeYearDisasterSpread: true }], {
      form8606: { priorBasisCents: 2_200_000, yearEndTraditionalIraValueCents: 0 },
    });
    const { federal } = calculateReturn(input);
    expect(federal.taxableIraAndPensionCents).toBe(2_200_000);
    expect(federal.earlyDistributionPenaltyCents).toBe(110_000);
  });

  it("keeps premiums that are out of income off the limit and off line 9", () => {
    const input = disasterReturn([
      { box1GrossDistributionCents: 500_000, retiredPublicSafetyOfficer: true, publicSafetyHealthInsurancePremiumsCents: 100_000 },
    ]);
    const { text } = mapForm8915FFields(input, calculateReturn(input));
    expect(shown(text, F.line2ColA)).toBe(5_000);
    expect(shown(text, F.line8PlanQualified)).toBe(4_000);
    expect(shown(text, F.line9PlanCost)).toBe(0);
    expect(shown(text, F.line10PlanTaxable)).toBe(4_000);
  });
});
