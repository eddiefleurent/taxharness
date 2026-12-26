import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const OFFICER_CAP_DOLLARS = 3_000;
const dollarsOn = (text: Record<string, string>, field: string): number => Number((text[field] ?? "0").replaceAll(",", ""));

describe("Form 1040 lines 4 and 5 for retired public safety officers", () => {
  it("takes the IRC 402(l) exclusion off pensions on line 5b and leaves IRA line 4b alone", () => {
    runProperty({
      name: "officer premium exclusion lands on line 5b",
      runs: 60,
      baseSeed: 0x0402_0001,
      generate: (rng) => ({
        pension: rng.int(4_000, 60_000),
        premiums: rng.pick([1, 2_999, 3_000, 3_001, rng.int(1, 9_000)]),
        ira: rng.pick([0, 0, rng.int(1, 20_000)]),
        taxYear: 2025 as const,
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: ({ pension, premiums, ira, taxYear, roundingMode }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode,
          form1099Rs: [
            {
              id: "pension",
              payer: "City Fire Pension",
              box1GrossDistributionCents: pension * 100,
              retiredPublicSafetyOfficer: true,
              publicSafetyHealthInsurancePremiumsCents: premiums * 100,
            },
            ...(ira > 0 ? [{ id: "ira", payer: "Broker IRA", box1GrossDistributionCents: ira * 100, iraSepSimple: true }] : []),
          ],
        });
        const { text } = mapForm1040Fields(input, calculateReturn(input));
        const excluded = Math.min(premiums, OFFICER_CAP_DOLLARS);
        expect(dollarsOn(text, FORM_1040_FIELDS.line4bIraTaxable)).toBe(ira);
        expect(dollarsOn(text, FORM_1040_FIELDS.line5aPensionsAnnuities)).toBe(pension);
        expect(dollarsOn(text, FORM_1040_FIELDS.line5bPensionsTaxable)).toBe(pension - excluded);
      },
    });
  });

  it("spreads only the pension income left after the premiums and keeps the IRA out of it", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      form1099Rs: [
        {
          id: "pension",
          payer: "City Fire Pension",
          box1GrossDistributionCents: 900_000,
          retiredPublicSafetyOfficer: true,
          publicSafetyHealthInsurancePremiumsCents: 300_000,
          qualifiedDisasterRecoveryDistribution: true,
        },
        { id: "ira", payer: "Broker IRA", box1GrossDistributionCents: 100_000, iraSepSimple: true },
      ],
    });
    const { text } = mapForm1040Fields(input, calculateReturn(input));
    expect(dollarsOn(text, FORM_1040_FIELDS.line4bIraTaxable)).toBe(1_000);
    expect(dollarsOn(text, FORM_1040_FIELDS.line5bPensionsTaxable)).toBe(2_000);
  });
});
