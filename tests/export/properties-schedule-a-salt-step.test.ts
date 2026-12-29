import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapScheduleAFields, SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = fc.integer({ min: 0, max: 30_000 });
const printed = (value: string | undefined): number => Number((value ?? "0").replace(/,/g, ""));

describe("Schedule A SALT manual step", () => {
  it("fills 5a-5d from the entered taxes and never asks the filer to split line 5d", async () => {
    await fc.assert(
      fc.asyncProperty(dollars, dollars, dollars, dollars, async (income, sales, realEstate, personal) => {
        fc.pre(Math.max(income, sales) + realEstate + personal > 0);
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "TX",
          electItemized: true,
          w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: 15_000_000, box2FedWithheldCents: 2_000_000 }],
          scheduleA: {
            stateAndLocalTaxesCents: income * 100,
            stateAndLocalGeneralSalesTaxCents: sales * 100,
            realEstateTaxesCents: realEstate * 100,
            personalPropertyTaxesCents: personal * 100,
          },
        });
        const mapped = mapScheduleAFields(input, calculateReturn(input));
        const line5a = printed(mapped.text[SCHEDULE_A_FIELDS.line5aIncomeOrSalesTaxes]);
        const line5b = printed(mapped.text[SCHEDULE_A_FIELDS.line5bRealEstateTaxes]);
        const line5c = printed(mapped.text[SCHEDULE_A_FIELDS.line5cPersonalPropertyTaxes]);
        expect([line5a, line5b, line5c]).toEqual([Math.max(income, sales), realEstate, personal]);
        expect(printed(mapped.text[SCHEDULE_A_FIELDS.line5dStateAndLocalTaxes])).toBe(line5a + line5b + line5c);
        expect(mapped.manualSteps.map((step) => step.code)).not.toContain("SCHEDULE_A_SALT_DETAIL");
      }),
      { numRuns: 40 },
    );
  });
});
