import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FORM_8839_FIELDS, mapForm8839Fields } from "../../src/export/federal/f8839-fields.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const LINE_2_MAXIMUM_DOLLARS = 17_280;
const LINE_11B_CAP_DOLLARS = 5_000;

const printedDollars = (value: string | undefined): number => Number((value ?? "0").replaceAll(",", ""));

describe("Form 8839 export per-child refundable cap", () => {
  it("attaches every multi-child form with lines 11b, 11c, 13, and 14 matching the printed 2025 form", async () => {
    await fc.assert(
      fc.property(fc.array(fc.integer({ min: 1, max: 25_000 }), { minLength: 1, maxLength: 7 }), (expenseDollars) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          adoptionCredit: {
            children: expenseDollars.map((dollars, index) => ({ id: `Child ${index + 1}`, qualifiedExpensesCents: dollars * 100 })),
          },
        });
        const result = calculateReturn(input);
        const mapped = mapForm8839Fields(input, result);
        expect(mapped.divergence).toBeUndefined();

        const copies = [mapped, ...(mapped.extraCopies ?? []).map((copy) => copy.values)];
        const line11a = expenseDollars.map((dollars) => Math.min(dollars, LINE_2_MAXIMUM_DOLLARS));
        const line11b = line11a.map((dollars) => Math.min(dollars, LINE_11B_CAP_DOLLARS));
        const line11c = line11b.reduce((total, dollars) => total + dollars, 0);
        const line12 = line11a.reduce((total, dollars) => total + dollars, 0);
        const printed11b = copies.flatMap((copy) =>
          FORM_8839_FIELDS.line11bRefundablePerChild.map((field) => printedDollars(copy.text[field])),
        );
        expect(printed11b.slice(0, line11b.length)).toEqual(line11b);
        expect(printedDollars(mapped.text[FORM_8839_FIELDS.line11cRefundableTotal])).toBe(line11c);
        expect(printedDollars(mapped.text[FORM_8839_FIELDS.line13RefundableCredit])).toBe(line11c);
        expect(printedDollars(mapped.text[FORM_8839_FIELDS.line14NonrefundableCurrentYear])).toBe(line12 - line11c);
        expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f8839: copies } })).not.toThrow();
      }),
      { numRuns: 60 },
    );
  });
});
