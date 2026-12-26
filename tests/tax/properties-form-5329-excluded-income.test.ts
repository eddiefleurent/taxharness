import { describe, expect, it } from "vitest";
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
});
