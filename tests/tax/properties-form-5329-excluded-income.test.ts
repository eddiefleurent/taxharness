import { describe, expect, it } from "vitest";
import { FORM_8915F_FIELDS, mapForm8915FFields } from "../../src/export/federal/f8915f-fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const WAGES_CENTS = 90_000_00;
const OFFICER_LIMIT_CENTS = 3_000_00;

function evaluate(draft: Partial<TaxReturnInputDraft>) {
  const result = calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: WAGES_CENTS, box2FedWithheldCents: 0 }],
      ...draft,
    }),
  );
  expect(result.invariants).toEqual([]);
  return {
    agiCents: result.federal.agiCents,
    retirementIncomeCents: result.federal.taxableIraAndPensionCents,
    deferredCents: result.federal.form5329?.totalDisasterDeferredIncomeCents ?? 0,
    earlyTaxCents: result.federal.earlyDistributionPenaltyCents,
    totalTaxCents: result.federal.totalTaxCents,
  };
}

describe("Form 5329 and Form 8915-F measure only distributions included in income", () => {
  it("property: IRC 402(l) premiums leave the same tax as a pension that was never paid the premium amount", () => {
    runProperty({
      name: "officer premiums are outside the disaster spread and the 10 percent tax",
      runs: 60,
      baseSeed: 40217,
      generate: (rng) => ({
        premiumsCents: rng.int(1, OFFICER_LIMIT_CENTS),
        keptCents: rng.int(0, 20_000_00),
        disaster: rng.int(0, 1) === 1,
      }),
      check: ({ premiumsCents, keptCents, disaster }) => {
        const grossCents = premiumsCents + keptCents;
        const pension = {
          id: "pension",
          payer: "Police Pension",
          box7DistributionCode: "1",
          iraSepSimple: false,
          qualifiedDisasterRecoveryDistribution: disaster,
        };
        const withPremiums = evaluate({
          primaryAge: 45,
          form1099Rs: [
            {
              ...pension,
              box1GrossDistributionCents: grossCents,
              box2aTaxableAmountCents: grossCents,
              retiredPublicSafetyOfficer: true,
              publicSafetyHealthInsurancePremiumsCents: premiumsCents,
            },
          ],
        });
        const includedOnly = evaluate({
          primaryAge: 45,
          form1099Rs: [{ ...pension, box1GrossDistributionCents: grossCents, box2aTaxableAmountCents: keptCents }],
        });
        expect(withPremiums).toEqual(includedOnly);
        expect(withPremiums.agiCents).toBeGreaterThanOrEqual(WAGES_CENTS);
      },
    });
  });

  it("property: a qualified charitable distribution never adds to a disaster spread", () => {
    runProperty({
      name: "charitable distributions are outside the disaster spread",
      runs: 60,
      baseSeed: 40808,
      generate: (rng) => ({ donatedCents: rng.int(1, 40_000_00), keptCents: rng.int(0, 30_000_00) }),
      check: ({ donatedCents, keptCents }) => {
        const ira = { id: "ira", payer: "IRA", box7DistributionCode: "7", iraSepSimple: true, qualifiedDisasterRecoveryDistribution: true };
        const withGift = evaluate({
          primaryAge: 75,
          form1099Rs: [{ ...ira, box1GrossDistributionCents: donatedCents + keptCents, box2aTaxableAmountCents: donatedCents + keptCents }],
          qcd: { primary: { distributionCents: donatedCents } },
        });
        const keptOnly = evaluate({
          primaryAge: 75,
          form1099Rs: [{ ...ira, box1GrossDistributionCents: keptCents, box2aTaxableAmountCents: keptCents }],
        });
        expect(withGift).toEqual(keptOnly);
        expect(withGift.agiCents).toBeGreaterThanOrEqual(WAGES_CENTS);
      },
    });
  });

  it("keeps a separate disaster distribution whole when the gift came from another IRA", () => {
    const outcome = evaluate({
      primaryAge: 75,
      form1099Rs: [
        {
          id: "gift",
          payer: "IRA A",
          box1GrossDistributionCents: 10_000_00,
          box2aTaxableAmountCents: 10_000_00,
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
        {
          id: "flood",
          payer: "IRA B",
          box1GrossDistributionCents: 6_000_00,
          box2aTaxableAmountCents: 6_000_00,
          box7DistributionCode: "7",
          iraSepSimple: true,
          qualifiedDisasterRecoveryDistribution: true,
        },
      ],
      qcd: { primary: { distributionCents: 10_000_00 } },
    });
    expect(outcome.deferredCents).toBe(4_000_00);
    expect(outcome.retirementIncomeCents).toBe(2_000_00);
    expect(outcome.agiCents).toBe(WAGES_CENTS + 2_000_00);
  });

  it("takes officer premiums out of one distribution when two 1099-R rows share an ID", () => {
    const row = {
      id: "same",
      box1GrossDistributionCents: 8_000_00,
      box2aTaxableAmountCents: 8_000_00,
      box7DistributionCode: "1",
      iraSepSimple: false,
    };
    const outcome = evaluate({
      filingStatus: "mfj",
      primaryAge: 45,
      spouseAge: 45,
      form1099Rs: [
        { ...row, payer: "Police Pension", retiredPublicSafetyOfficer: true, publicSafetyHealthInsurancePremiumsCents: 2_000_00 },
        { ...row, payer: "Union Pension" },
        { ...row, payer: "Spouse Pension", owner: "spouse" },
      ],
    });
    expect(outcome.retirementIncomeCents).toBe(22_000_00);
    expect(outcome.earlyTaxCents).toBe(2_200_00);
  });

  it("reports the full disaster distribution in Form 8915-F column (a) and spreads only the included part", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      primaryAge: 62,
      form1099Rs: [
        {
          id: "flood",
          payer: "Fire Pension",
          box1GrossDistributionCents: 5_000_00,
          box2aTaxableAmountCents: 5_000_00,
          box7DistributionCode: "7",
          qualifiedDisasterRecoveryDistribution: true,
          disasterId: "DR-1",
          retiredPublicSafetyOfficer: true,
          publicSafetyHealthInsurancePremiumsCents: 1_000_00,
        },
      ],
    });
    const mapped = mapForm8915FFields(input, calculateReturn(input));
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_8915F_FIELDS.line2ColA]).toBe("5,000.00");
    expect(mapped.text[FORM_8915F_FIELDS.line2ColB]).toBe("4,000.00");
    expect(mapped.text[FORM_8915F_FIELDS.line11PlanCurrentYear]).toBe("1,333.33");
  });

  it("property: Form 8915-F line 7 reports only the included income above the disaster limit", () => {
    runProperty({
      name: "line 7 leaves out officer premiums",
      runs: 60,
      baseSeed: 89157,
      generate: (rng) => ({ includedDollars: rng.int(1, 40_000), premiumDollars: rng.int(1, 3_000), age: rng.pick([45, 62]) }),
      check: ({ includedDollars, premiumDollars, age }) => {
        const grossCents = (includedDollars + premiumDollars) * 100;
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          primaryAge: age,
          form1099Rs: [
            {
              id: "storm",
              payer: "Fire Pension",
              box1GrossDistributionCents: grossCents,
              box2aTaxableAmountCents: grossCents,
              box7DistributionCode: age < 59 ? "1" : "7",
              qualifiedDisasterRecoveryDistribution: true,
              disasterId: "DR-1",
              retiredPublicSafetyOfficer: true,
              publicSafetyHealthInsurancePremiumsCents: premiumDollars * 100,
            },
          ],
        });
        const mapped = mapForm8915FFields(input, calculateReturn(input));
        const excessDollars = includedDollars > 22_000 ? includedDollars - 22_000 : 0;
        const printed = (mapped.text[FORM_8915F_FIELDS.line7TaxableExcess] ?? "0").replaceAll(",", "");
        expect(Number(printed)).toBe(excessDollars);
      },
    });
  });
});
