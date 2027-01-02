import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateReceipt } from "../../src/tax/state-receipt.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const WA_STD_DEDUCTION_DOLLARS: Record<TaxYear, number> = { 2022: 250_000, 2023: 262_000, 2024: 270_000, 2025: 278_000, 2026: 290_000 };

function halfUp(cents: number, num: bigint, den: bigint): number {
  return Number((2n * BigInt(cents) * num + den) / (2n * den));
}

function waStatutoryTaxCents(taxYear: TaxYear, netNonExemptCents: number): number {
  const taxableCents = Math.max(0, netNonExemptCents - d(WA_STD_DEDUCTION_DOLLARS[taxYear]));
  const baseTaxCents = halfUp(taxableCents, 7n, 100n);
  const surtaxCents = taxYear >= 2025 ? halfUp(Math.max(0, taxableCents - d(1_000_000)), 29n, 1_000n) : 0;
  return baseTaxCents + surtaxCents;
}

function ltLot(id: string, gainCents: number) {
  return {
    id,
    source: "1099-b" as const,
    broker: "Broker",
    description: "Long-term capital asset",
    term: "long" as const,
    proceedsCents: Math.max(0, gainCents),
    costBasisCents: Math.max(0, -gainCents),
  };
}

function w2(id: string, state: string, wagesCents: number) {
  return { id, owner: "primary" as const, employer: `${state} Co`, state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 };
}

describe("WA capital gains credit for taxes paid to another taxing jurisdiction (RCW 82.87.100(2)(a))", () => {
  it("eliminates TY2025 and TY2026 WA tax on $500,000 and $1,500,000 Oregon capital gains and cites RCW 82.87.100(2)", () => {
    const cases: ReadonlyArray<readonly [TaxYear, number, number]> = [
      [2025, 500_000, 15_540],
      [2026, 500_000, 14_700],
      [2025, 1_500_000, 91_978],
      [2026, 1_500_000, 90_790],
    ];
    for (const [taxYear, gainDollars, expectedTaxDollars] of cases) {
      const gainCents = d(gainDollars);
      const expectedCents = d(expectedTaxDollars);
      const draft: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "WA",
        roundingMode: "cents",
        waCapitalGainsConfirmed: true,
        capitalLots: [ltLot("or-gain", gainCents)],
        partYearStates: [
          { state: "WA", residency: "full_year" },
          { state: "OR", residency: "nonresident", stateSourceIncomeCents: gainCents, doubleTaxedIncomeCents: gainCents },
        ],
      };
      const res = calculateReturn(draft);
      expect(res.invariants).toEqual([]);
      const waRet = res.stateReturns?.find((r) => r.code === "WA");
      const orRet = res.stateReturns?.find((r) => r.code === "OR");
      expect(waRet?.status).toBe("calculated");
      expect(orRet?.status).toBe("calculated");
      expect(waRet?.apportionedTaxBeforeCreditsCents).toBe(expectedCents);
      expect(waRet?.ostcEligibleTaxCents).toBe(expectedCents);
      expect(waRet?.otherStateTaxCreditCents).toBe(expectedCents);
      expect(waRet?.totalTaxCents).toBe(0);
      expect(waRet?.refundCents).toBe(0);
      expect(waRet?.otherStateTaxCredits).toHaveLength(1);
      expect(waRet?.otherStateTaxCredits[0]?.otherState).toBe("OR");
      expect(waRet?.otherStateTaxCredits[0]?.creditCents).toBe(expectedCents);

      if (waRet) {
        const receipt = stateReceipt(waRet, draft);
        const creditStep = receipt.steps.find((step) => step.label === "Subtract credit for tax paid to other states");
        expect(creditStep?.amountCents).toBe(-expectedCents);
        expect(creditStep?.statute).toBe("Wash. Rev. Code § 82.87.100(2)");
      }
    }
  });

  it("applies proportional cap on mixed WA/OR gains, enforces nonrefundability, and supports part-year WA residents", () => {
    const mixedDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      capitalLots: [ltLot("or-lot", d(200_000)), ltLot("wa-lot", d(300_000))],
      partYearStates: [
        { state: "WA", residency: "full_year", otherStateCredits: [{ otherState: "OR", doubleTaxedIncomeCents: d(200_000) }] },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: d(200_000) },
      ],
    };
    const mixedRes = calculateReturn(mixedDraft);
    expect(mixedRes.invariants).toEqual([]);
    const waMixed = mixedRes.stateReturns?.find((r) => r.code === "WA");
    const waTaxBeforeCredit = d(15_540);
    const expectedProportionalCredit = halfUp(waTaxBeforeCredit, 200_000n, 500_000n);
    expect(waMixed?.apportionedTaxBeforeCreditsCents).toBe(waTaxBeforeCredit);
    expect(waMixed?.otherStateTaxCreditCents).toBe(expectedProportionalCredit);
    expect(waMixed?.totalTaxCents).toBe(waTaxBeforeCredit - expectedProportionalCredit);

    const lowOtherTaxRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      capitalLots: [ltLot("or-lot", d(500_000))],
      partYearStates: [
        {
          state: "WA",
          residency: "full_year",
          otherStateCredits: [{ otherState: "OR", doubleTaxedIncomeCents: d(500_000), actualOtherStateTaxPaidCents: d(5_000) }],
        },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: d(500_000) },
      ],
    });
    expect(lowOtherTaxRes.invariants).toEqual([]);
    const waLow = lowOtherTaxRes.stateReturns?.find((r) => r.code === "WA");
    expect(waLow?.otherStateTaxCreditCents).toBe(d(5_000));
    expect(waLow?.totalTaxCents).toBe(d(10_540));

    const partYearTopLevelRes = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      capitalLots: [ltLot("or-lot", d(500_000))],
      partYearStates: [
        { state: "OR", residency: "part_year", stateSourceIncomeCents: d(500_000) },
        { state: "WA", residency: "part_year", stateSourceLongTermCapitalGainCents: d(500_000), doubleTaxedIncomeCents: d(500_000) },
      ],
    });
    expect(partYearTopLevelRes.invariants).toEqual([]);
    const waPartYear = partYearTopLevelRes.stateReturns?.find((r) => r.code === "WA");
    expect(waPartYear?.ostcEligibleTaxCents).toBe(d(15_540));
    expect(waPartYear?.otherStateTaxCreditCents).toBe(d(15_540));
    expect(waPartYear?.totalTaxCents).toBe(0);
    expect(waPartYear?.refundCents).toBe(0);
  });

  it("never applies AGI ratio-overlap to WA residents with out-of-state wages only and keeps CA/WA source exclusion intact", () => {
    const wagesOnlyOutOfState = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      w2s: [w2("w-or", "OR", d(150_000))],
      capitalLots: [ltLot("wa-lot", d(400_000))],
      partYearStates: [
        { state: "WA", residency: "full_year" },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: d(150_000) },
      ],
    });
    expect(wagesOnlyOutOfState.invariants).toEqual([]);
    const waWagesOnly = wagesOnlyOutOfState.stateReturns?.find((r) => r.code === "WA");
    expect(waWagesOnly?.apportionedTaxBeforeCreditsCents).toBe(d(8_540));
    expect(waWagesOnly?.otherStateTaxCreditCents).toBe(0);
    expect(waWagesOnly?.totalTaxCents).toBe(d(8_540));

    const caResidentWaSource = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      w2s: [w2("w-ca", "CA", d(150_000))],
      capitalLots: [ltLot("wa-tangible", d(500_000))],
      partYearStates: [
        {
          state: "CA",
          residency: "full_year",
          otherStateCredits: [{ otherState: "WA", doubleTaxedIncomeCents: d(500_000), actualOtherStateTaxPaidCents: d(15_540) }],
        },
        { state: "WA", residency: "nonresident", stateSourceLongTermCapitalGainCents: d(500_000) },
      ],
    });
    expect(caResidentWaSource.invariants).toEqual([]);
    const caRet = caResidentWaSource.stateReturns?.find((r) => r.code === "CA");
    const waNr = caResidentWaSource.stateReturns?.find((r) => r.code === "WA");
    expect(caRet?.otherStateTaxCreditCents).toBe(0);
    expect(waNr?.ostcEligibleTaxCents).toBe(0);
    expect(waNr?.totalTaxCents).toBe(d(15_540));
  });

  it("property: WA resident credit matches RCW 82.87.100(2)(a) proportional cap, is nonrefundable, and never exceeds tax paid", () => {
    runProperty({
      name: "wa-capgains-ostc-independent-oracle",
      runs: 60,
      baseSeed: 0x2026_8287,
      generate: (rng) => ({
        taxYear: rng.pick<TaxYear>([2025, 2026]),
        filingStatus: rng.pick<FilingStatus>(["single", "mfj"]),
        orGainDollars: rng.pick([100_000, 300_000, 500_000, 900_000, 1_500_000]),
        waGainDollars: rng.pick([0, 150_000, 400_000]),
        partYear: rng.bool(),
        explicitPaidDollars: rng.pick([undefined, 2_000, 25_000, 200_000]),
      }),
      check: ({ taxYear, filingStatus, orGainDollars, waGainDollars, partYear, explicitPaidDollars }) => {
        const orGainCents = d(orGainDollars);
        const waGainCents = d(waGainDollars);
        const totalGainCents = orGainCents + waGainCents;
        const expectedWaTaxCents = waStatutoryTaxCents(taxYear, totalGainCents);
        const expectedWaCapCents =
          totalGainCents > 0 ? Math.min(expectedWaTaxCents, halfUp(expectedWaTaxCents, BigInt(orGainCents), BigInt(totalGainCents))) : 0;

        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "WA",
          roundingMode: "cents",
          waCapitalGainsConfirmed: true,
          capitalLots: [ltLot("or-gain", orGainCents), ...(waGainCents > 0 ? [ltLot("wa-gain", waGainCents)] : [])],
          partYearStates: partYear
            ? [
                { state: "OR", residency: "part_year", stateSourceIncomeCents: orGainCents },
                {
                  state: "WA",
                  residency: "part_year",
                  stateSourceLongTermCapitalGainCents: totalGainCents,
                  otherStateCredits: [
                    {
                      otherState: "OR",
                      doubleTaxedIncomeCents: orGainCents,
                      ...(explicitPaidDollars !== undefined ? { actualOtherStateTaxPaidCents: d(explicitPaidDollars) } : {}),
                    },
                  ],
                },
              ]
            : [
                { state: "WA", residency: "full_year" },
                {
                  state: "OR",
                  residency: "nonresident",
                  stateSourceIncomeCents: orGainCents,
                  doubleTaxedIncomeCents: orGainCents,
                  ...(explicitPaidDollars !== undefined ? { actualOtherStateTaxPaidCents: d(explicitPaidDollars) } : {}),
                },
              ],
        };

        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        const waRet = res.stateReturns?.find((r) => r.code === "WA");
        const orRet = res.stateReturns?.find((r) => r.code === "OR");
        expect(waRet?.status).toBe(expectedWaTaxCents > 0 ? "calculated" : "no_income_tax");
        expect(orRet?.status).toBe("calculated");
        expect(waRet?.apportionedTaxBeforeCreditsCents).toBe(expectedWaTaxCents);
        expect(waRet?.ostcEligibleTaxCents).toBe(expectedWaTaxCents);

        const otherTaxCapCents =
          explicitPaidDollars !== undefined ? d(explicitPaidDollars) : (orRet?.apportionedTaxBeforeCreditsCents ?? 0);
        const expectedCreditCents = Math.max(0, Math.min(expectedWaCapCents, otherTaxCapCents, expectedWaTaxCents));
        expect(waRet?.otherStateTaxCreditCents).toBe(expectedCreditCents);
        expect(waRet?.totalTaxCents).toBe(expectedWaTaxCents - expectedCreditCents);
        expect(waRet?.refundCents).toBe(0);
      },
    });
  });
});
