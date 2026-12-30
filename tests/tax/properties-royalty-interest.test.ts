import { expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const baseSingle = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  state: "none" as const,
  roundingMode: "cents" as const,
  w2s: [{ id: "w1", owner: "primary" as const, employer: "Synthetic", box1WagesCents: d(200_000), box2FedWithheldCents: 0 }],
};

it.each([false, true])("property: Line 5 excludes interest and preserves distinct equal royalties (second property %s)", (second) => {
  runProperty({
    name: "Form 4952 royalty property identity and noninterest expenses",
    runs: 12,
    baseSeed: 0x4952_4004,
    generate: (rng) => ({
      gross: d(rng.int(5000, 10000)),
      mortgageInterestCents: d(rng.int(1, 500)),
      otherInterestCents: d(rng.int(1, 500)),
    }),
    check: ({ gross, ...interest }) => {
      const { federal } = calculateReturn(
        TaxReturnInputSchema.parse({
          ...baseSingle,
          investmentInterestExpenseCents: d(25000),
          scheduleEProperties: [
            { id: "a", name: "Patent", isRoyalty: true, royaltiesReceivedCents: gross, ...interest, otherExpensesCents: d(100) },
          ],
          oilGasBreaks: second
            ? {
                properties: [
                  {
                    id: "b",
                    propertyName: "Well",
                    isWorkingInterest: false,
                    grossIncomeCents: gross,
                    operatingExpensesCents: d(200),
                    isIndependentProducer: false,
                  },
                ],
              }
            : undefined,
        }),
      );
      expect(federal.form4952?.portfolioRoyaltiesGrossCents).toBe(second ? 2 * gross : gross);
      expect(federal.form4952?.investmentExpensesCents).toBe(d(second ? 300 : 100));
    },
  });
});
