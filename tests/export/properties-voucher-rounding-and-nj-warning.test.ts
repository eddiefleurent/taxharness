import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeQuarterlyEstimatedTax, FORM_1040ES_VOUCHER_FIELDS, mapForm1040ESFields } from "../../src/export/federal/f1040es-fields.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const baseResult = calculateReturn(
  TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 50_000_000, box2FedWithheldCents: 0 }],
  }),
);

const njInput = TaxReturnInputSchema.parse({
  taxYear: 2025,
  filingStatus: "single",
  state: "NJ",
  w2s: [
    {
      id: "w1",
      owner: "primary",
      employer: "Synthetic Employer",
      box1WagesCents: 9_000_000,
      box2FedWithheldCents: 1_000_000,
      state: "NJ",
      box16StateWagesCents: 9_000_000,
      box17StateWithheldCents: 300_000,
    },
  ],
});
const njResult = calculateReturn(njInput);
const njPlan =
  planStatePdfExports(njInput, njResult).find((plan) => plan.code === "NJ") ??
  (() => {
    throw new Error("Missing NJ export plan");
  })();

function printedCents(text: string | undefined): number {
  if (!text) throw new Error("Missing printed voucher amount");
  return Number(text.replace(/,/g, "")) * 100;
}

function njCreditWarning(creditCents: number): string {
  const credited = { ...njPlan.stateReturn, otherStateTaxCreditCents: creditCents };
  const warnings = njPlan.specs.flatMap((spec) => spec.mapFields(njInput, credited, njResult, njPlan.residency).warnings);
  const warning = warnings.find((entry) => entry.includes("NJ_OTHER_STATE_CREDIT_ATTACHMENT_REQUIRED"));
  if (!warning) throw new Error("Missing NJ other-state credit warning");
  return warning;
}

describe("Form 1040-ES whole-dollar rounding and NJ credit warning formatting", () => {
  it("returns whole-dollar Form 1040-ES totals and quarterly amounts in wholeDollar mode", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2_000_000, max: 15_000_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        fc.integer({ min: 100_000_00, max: 300_000_00 }),
        async (priorYearFederalTaxCents, expectedWithholdingCents, priorYearAgiCents) => {
          const options = { priorYearFederalTaxCents, priorYearAgiCents, expectedWithholdingCents };
          const estimate = computeQuarterlyEstimatedTax(baseResult, options);
          expect(estimate.thresholdMet).toBe(true);
          expect(estimate.totalEstimatedTaxCents % 100).toBe(0);
          expect(estimate.quarterlyAmountsCents.every((amount) => amount % 100 === 0)).toBe(true);
          expect(estimate.quarterlyAmountsCents.reduce((sum, amount) => sum + amount, 0)).toBe(estimate.totalEstimatedTaxCents);
          const fields = mapForm1040ESFields(baseResult, undefined, options);
          if (!fields) throw new Error("Missing Form 1040-ES fields");
          for (const [index, voucher] of FORM_1040ES_VOUCHER_FIELDS.entries()) {
            const amount = printedCents(fields.text[voucher.amount]);
            expect(amount).toBe(estimate.quarterlyAmountsCents[index]);
            expect(amount % 100).toBe(0);
          }
        },
      ),
    );
  });

  it("rounds the reported total to whole dollars when the split would otherwise carry cents", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(
          {
            priorYearFederalTaxCents: 4_398_930,
            expectedWithholdingCents: 0,
            rounded: 4_398_900,
            quarters: [1_099_800, 1_099_700, 1_099_700, 1_099_700] as const,
          },
          {
            priorYearFederalTaxCents: 28_970,
            expectedWithholdingCents: 0,
            rounded: 29_000,
            quarters: [7_400, 7_200, 7_200, 7_200] as const,
          },
        ),
        (scenario) => {
          const estimate = computeQuarterlyEstimatedTax(baseResult, {
            priorYearFederalTaxCents: scenario.priorYearFederalTaxCents,
            priorYearAgiCents: 100_000_00,
            expectedWithholdingCents: scenario.expectedWithholdingCents,
          });
          expect(estimate.totalEstimatedTaxCents).toBe(scenario.rounded);
          expect(estimate.thresholdMet).toBe(true);
          expect(estimate.quarterlyAmountsCents).toEqual(scenario.quarters);
        },
      ),
    );
  });

  it("formats NJ other-state credit warnings of at least $1,000 with thousands commas", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100_000, max: 50_000_000 }), async (creditCents) => {
        const warning = njCreditWarning(creditCents);
        const dollars = Math.round(creditCents / 100).toLocaleString("en-US");
        expect(warning).toContain(`$${dollars} `);
      }),
    );
    await fc.assert(
      fc.property(fc.constant(885_800), (creditCents) => {
        expect(njCreditWarning(creditCents)).toContain("$8,858");
      }),
    );
  });
});
