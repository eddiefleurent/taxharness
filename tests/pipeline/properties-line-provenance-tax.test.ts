import { describe, expect, it } from "vitest";
import { type FilingStatus, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("Form 1040 line 16 preferential-rate provenance", () => {
  it("property: distinguishes 0%-bracket preferential income from no preferential-rate income on line 16", () => {
    runProperty({
      name: "line-16-zero-percent-preferential-provenance",
      runs: 50,
      baseSeed: 0x1040_1601,
      generate: (rng) => ({
        taxYear: rng.pick<TaxYear>(TAX_YEARS),
        filingStatus: rng.pick<FilingStatus>(["single", "mfj", "hoh", "mfs"]),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.cents(36_000, 44_000),
        qualDivCents: rng.cents(200, 2_000),
        ltcgCents: rng.bool() ? rng.cents(100, 2_000) : 0,
      }),
      check: ({ taxYear, filingStatus, roundingMode, wagesCents, qualDivCents, ltcgCents }) => {
        const zeroBracketInput = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          form1099Divs: [
            {
              id: "d1",
              payer: "Fund",
              box1aOrdinaryDividendsCents: qualDivCents,
              box1bQualifiedDividendsCents: qualDivCents,
              box2aCapitalGainDistCents: ltcgCents,
            },
          ],
        });
        const zeroBracketRes = calculateReturn(zeroBracketInput);
        expect(zeroBracketRes.invariants).toEqual([]);
        expect(zeroBracketRes.federal.taxableIncomeCents).toBeGreaterThan(0);
        expect(zeroBracketRes.federal.preferentialTaxCents).toBe(0);
        expect(zeroBracketRes.federal.taxEvaluatedPreferentialWorksheet).toBe(true);
        const line16 = buildReturnProvenance(zeroBracketInput, zeroBracketRes).federal.find(
          (l) => l.form === "Form 1040" && l.line === "16",
        );
        expect(line16).not.toBeUndefined();
        expect(line16!.amountCents).toBe(zeroBracketRes.federal.incomeTaxCents);
        expect(line16!.assumed.some((a) => a.statement.includes("No preferential-rate income"))).toBe(false);
        const prefStep = line16!.steps.find((s) => s.ruleId === "1040.16.preferential");
        expect(prefStep).not.toBeUndefined();
        expect(prefStep!.amountCents).toBe(0);
        expect(prefStep!.citation).toContain("Qualified Dividends and Capital Gain Tax Worksheet");
        expect(prefStep!.statement).toContain("0%");

        const ordinaryOnlyInput = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        });
        const ordinaryOnlyRes = calculateReturn(ordinaryOnlyInput);
        const ordLine16 = buildReturnProvenance(ordinaryOnlyInput, ordinaryOnlyRes).federal.find(
          (l) => l.form === "Form 1040" && l.line === "16",
        );
        expect(ordLine16!.assumed.some((a) => a.statement === "No preferential-rate income -> $0")).toBe(true);
      },
    });
  });

  it("reports positive preferential-rate tax step when preferential income exceeds the 0% bracket", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 100_000_00, box2FedWithheldCents: 0 }],
      form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 5_000_00, box1bQualifiedDividendsCents: 5_000_00 }],
    });
    const res = calculateReturn(input);
    expect(res.federal.preferentialTaxCents).toBe(750_00);
    const line16 = buildReturnProvenance(input, res).federal.find((l) => l.form === "Form 1040" && l.line === "16")!;
    const prefStep = line16.steps.find((s) => s.ruleId === "1040.16.preferential")!;
    expect(prefStep.amountCents).toBe(750_00);
    expect(line16.assumed).toEqual([]);
  });
});
