import { describe, expect, it } from "vitest";
import { HI_N11_FIELDS } from "../../src/export/states/al-hi-field-maps.js";
import { AZ_140_FIELDS } from "../../src/export/states/co-az-md-in-field-maps.js";
import { MT_FORM2_FIELDS } from "../../src/export/states/mt-form2-field-map.js";
import { NE_1040N_FIELDS } from "../../src/export/states/ne-ky-in-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";

interface Scenario {
  wagesCents: number;
  interest?: { treasuryCents?: number; muniCents?: number };
  extra?: Record<string, unknown>;
}

function draftFor(state: FilingStateCode, scenario: Scenario): TaxReturnInputDraft {
  const { wagesCents, interest, extra } = scenario;
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    w2s:
      wagesCents > 0
        ? [{ id: "w1", owner: "primary", employer: "Acme Corp", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }]
        : [],
    ...(interest
      ? {
          form1099Ints: [
            {
              id: "i1",
              payer: "Broker",
              box1InterestCents: 0,
              box3UsTreasuryInterestCents: interest.treasuryCents ?? 0,
              box8TaxExemptInterestCents: interest.muniCents ?? 0,
              bondIssuerState: "NY",
            },
          ],
        }
      : {}),
    ...extra,
  });
}

function exportAndReconcile(state: FilingStateCode, scenario: Scenario) {
  const draft = draftFor(state, scenario);
  const result = calculateReturn(draft);
  const plan = planStatePdfExports(draft, result).find((p) => p.code === state);
  const spec = plan?.specs[0];
  if (!plan || !spec) throw new Error(`Missing official PDF spec for ${state}`);
  const mapped = spec.mapFields(draft, result.state, result, plan.residency);
  reconcileStateReadback(spec, mapped, draft, result.state, result, plan.residency);
  const dollars = (field: string): number => Number(mapped.text[field] ?? 0);
  return { dollars };
}

describe("state PDF lines stay reconciled when income falls below deductions and subtractions", () => {
  it.each([1_000, 10_000, 16_000])("AZ age 66 with $%i wages floors Arizona AGI only after the age exemption", (wages) => {
    const { dollars } = exportAndReconcile("AZ", { wagesCents: wages * 100, extra: { primaryAge: 66 } });
    expect(dollars(AZ_140_FIELDS.seniorExemption)).toBe(2_100);
    expect(dollars(AZ_140_FIELDS.beforeExemptions)).toBe(wages);
    expect(dollars(AZ_140_FIELDS.azAgi)).toBe(Math.max(0, wages - 2_100));
    expect(dollars(AZ_140_FIELDS.usObligations)).toBe(0);
    expect(dollars(AZ_140_FIELDS.taxableIncome)).toBe(0);
  });

  it("NE $5,000 wages plus $1,000 out-of-state muni carries the unused deduction on line 11", () => {
    const { dollars } = exportAndReconcile("NE", { wagesCents: 500_000, interest: { muniCents: 100_000 } });
    expect(dollars(NE_1040N_FIELDS.federalAgi)).toBe(5_000);
    expect(dollars(NE_1040N_FIELDS.incomeBeforeAdjustments)).toBe(5_000 - 8_600);
    expect(dollars(NE_1040N_FIELDS.adjustmentsIncreasing)).toBe(1_000);
    expect(dollars(NE_1040N_FIELDS.adjustmentsDecreasing)).toBe(0);
    expect(dollars(NE_1040N_FIELDS.taxableIncome)).toBe(0);
  });

  it.each([20_000, 60_000])("MT standard deduction with $%i wages reports muni additions and Treasury subtractions", (wages) => {
    const { dollars } = exportAndReconcile("MT", { wagesCents: wages * 100, interest: { treasuryCents: 800_000, muniCents: 500_000 } });
    const federalTaxable = wages + 8_000 - 15_750;
    expect(dollars(MT_FORM2_FIELDS.startingBase)).toBe(federalTaxable);
    expect(dollars(MT_FORM2_FIELDS.additions)).toBe(5_000);
    expect(dollars(MT_FORM2_FIELDS.subtractions)).toBe(8_000);
    expect(dollars(MT_FORM2_FIELDS.taxableIncome)).toBe(federalTaxable + 5_000 - 8_000);
  });

  it("HI $5,000 exempt pension against a $3,000 capital loss prints a negative Hawaii AGI", () => {
    const { dollars } = exportAndReconcile("HI", {
      wagesCents: 0,
      extra: {
        form1099Rs: [
          {
            id: "r1",
            owner: "primary",
            payer: "Plan",
            box1GrossDistributionCents: 500_000,
            box2aTaxableAmountCents: 500_000,
            box7DistributionCode: "7",
          },
        ],
        capitalLots: [
          {
            id: "b1",
            source: "1099-b",
            broker: "Broker",
            description: "Fund",
            proceedsCents: 100_000,
            costBasisCents: 400_000,
            term: "long",
          },
        ],
      },
    });
    expect(dollars(HI_N11_FIELDS.federalAgi)).toBe(2_000);
    expect(dollars(HI_N11_FIELDS.pensionSubtraction)).toBe(5_000);
    expect(dollars(HI_N11_FIELDS.otherSubtractions)).toBe(0);
    expect(dollars(HI_N11_FIELDS.totalSubtractions)).toBe(5_000);
    expect(dollars(HI_N11_FIELDS.hiAgi)).toBe(-3_000);
  });
});
