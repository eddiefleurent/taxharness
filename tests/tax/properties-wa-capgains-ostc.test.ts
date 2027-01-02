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
      expect(waRet?.lines.some((l) => l.line === "wa-base")).toBe(true);
      expect(waRet?.lines.some((l) => l.line === "wa-total")).toBe(true);
      if (gainDollars > 1_000_000 + WA_STD_DEDUCTION_DOLLARS[taxYear]) {
        expect(waRet?.lines.some((l) => l.line === "wa-surtax")).toBe(true);
      }
      expect(waRet?.lines.some((l) => l.line === "Credit")).toBe(true);
      expect(waRet?.lines.some((l) => l.line === "Net Tax")).toBe(true);

      if (waRet) {
        const receipt = stateReceipt(waRet, draft);
        const creditStep = receipt.steps.find((step) => step.label === "Subtract credit for tax paid to other states");
        expect(creditStep?.amountCents).toBe(-expectedCents);
        expect(creditStep?.statute).toBe("Wash. Rev. Code § 82.87.100(2)");
      }
    }
  });

  it("caps mixed-gain credit at WA total liability, prorates other-state liability over gross income (DOR Example 1), and credits part-year gains offset by out-of-state losses", () => {
    const mixedPartialOtherTax = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      capitalLots: [ltLot("or-lot", d(100_000)), ltLot("wa-lot", d(400_000))],
      partYearStates: [
        {
          state: "WA",
          residency: "full_year",
          otherStateCredits: [{ otherState: "OR", doubleTaxedIncomeCents: d(100_000), actualOtherStateTaxPaidCents: d(8_000) }],
        },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: d(100_000) },
      ],
    });
    expect(mixedPartialOtherTax.invariants).toEqual([]);
    const waMixedPartial = mixedPartialOtherTax.stateReturns?.find((r) => r.code === "WA");
    expect(waMixedPartial?.apportionedTaxBeforeCreditsCents).toBe(d(15_540));
    expect(waMixedPartial?.otherStateTaxCreditCents).toBe(d(8_000));
    expect(waMixedPartial?.totalTaxCents).toBe(d(7_540));

    const dorExample1 = calculateReturn({
      taxYear: 2022,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      w2s: [w2("w-or", "OR", d(90_000))],
      capitalLots: [ltLot("or-gain", d(10_000)), ltLot("wa-gain", d(290_000))],
      partYearStates: [
        {
          state: "WA",
          residency: "full_year",
          otherStateCredits: [{ otherState: "OR", doubleTaxedIncomeCents: d(10_000), actualOtherStateTaxPaidCents: 812_715 }],
        },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: d(100_000) },
      ],
    });
    expect(dorExample1.invariants).toEqual([]);
    const waDor1 = dorExample1.stateReturns?.find((r) => r.code === "WA");
    expect(waDor1?.apportionedTaxBeforeCreditsCents).toBe(d(3_500));
    expect(waDor1?.otherStateTaxCreditCents).toBe(81_272);
    expect(waDor1?.totalTaxCents).toBe(d(3_500) - 81_272);

    const otherStateWagesAndGains = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      w2s: [w2("w-or", "OR", d(500_000))],
      capitalLots: [ltLot("or-gain", d(500_000))],
      partYearStates: [
        {
          state: "WA",
          residency: "full_year",
          otherStateCredits: [{ otherState: "OR", doubleTaxedIncomeCents: d(500_000), actualOtherStateTaxPaidCents: d(20_000) }],
        },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: d(1_000_000) },
      ],
    });
    expect(otherStateWagesAndGains.invariants).toEqual([]);
    const waWagesGains = otherStateWagesAndGains.stateReturns?.find((r) => r.code === "WA");
    expect(waWagesGains?.apportionedTaxBeforeCreditsCents).toBe(d(15_540));
    expect(waWagesGains?.otherStateTaxCreditCents).toBe(d(10_000));
    expect(waWagesGains?.totalTaxCents).toBe(d(5_540));

    const partYearLossWithOrCredit = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      w2s: [w2("w-ca", "CA", d(100_000)), w2("w-wa", "WA", d(100_000))],
      capitalLots: [ltLot("ca-loss", -d(200_000)), ltLot("wa-gain", d(350_000))],
      partYearStates: [
        { state: "CA", residency: "part_year", stateSourceIncomeCents: d(100_000) },
        {
          state: "WA",
          residency: "part_year",
          stateSourceLongTermCapitalGainCents: d(350_000),
          otherStateCredits: [{ otherState: "OR", doubleTaxedIncomeCents: d(350_000), actualOtherStateTaxPaidCents: d(4_000) }],
        },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: d(350_000) },
      ],
    });
    expect(partYearLossWithOrCredit.invariants).toEqual([]);
    const waLossPy = partYearLossWithOrCredit.stateReturns?.find((r) => r.code === "WA");
    expect(waLossPy?.status).toBe("calculated");
    expect(waLossPy?.apportionedTaxBeforeCreditsCents).toBe(d(5_040));
    expect(waLossPy?.otherStateTaxCreditCents).toBe(d(4_000));
    expect(waLossPy?.totalTaxCents).toBe(d(1_040));

    const partYearLossZeroNetTax = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      w2s: [w2("w-ca", "CA", d(100_000)), w2("w-wa", "WA", d(100_000))],
      capitalLots: [ltLot("ca-loss", -d(200_000)), ltLot("wa-gain", d(350_000))],
      partYearStates: [
        { state: "CA", residency: "part_year", stateSourceIncomeCents: d(100_000) },
        {
          state: "WA",
          residency: "part_year",
          stateSourceLongTermCapitalGainCents: d(350_000),
          otherStateCredits: [{ otherState: "OR", doubleTaxedIncomeCents: d(350_000), actualOtherStateTaxPaidCents: d(6_000) }],
        },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: d(350_000) },
      ],
    });
    expect(partYearLossZeroNetTax.invariants).toEqual([]);
    const waLossZero = partYearLossZeroNetTax.stateReturns?.find((r) => r.code === "WA");
    expect(waLossZero?.status).toBe("calculated");
    expect(waLossZero?.apportionedTaxBeforeCreditsCents).toBe(d(5_040));
    expect(waLossZero?.otherStateTaxCreditCents).toBe(d(5_040));
    expect(waLossZero?.totalTaxCents).toBe(0);
  });

  it("caps mixed WA/OR gains at total WA liability, enforces nonrefundability, and supports part-year WA residents", () => {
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
    const orMixed = mixedRes.stateReturns?.find((r) => r.code === "OR");
    const waTaxBeforeCredit = d(15_540);
    expect(orMixed?.apportionedTaxBeforeCreditsCents).toBeGreaterThan(waTaxBeforeCredit);
    expect(waMixed?.apportionedTaxBeforeCreditsCents).toBe(waTaxBeforeCredit);
    expect(waMixed?.otherStateTaxCreditCents).toBe(waTaxBeforeCredit);
    expect(waMixed?.totalTaxCents).toBe(0);
    expect(waMixed?.refundCents).toBe(0);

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

  it("property: WA resident credit matches RCW 82.87.100(2) and WA DOR proration, preserves WA form lines, and works across part-year out-of-state losses", () => {
    runProperty({
      name: "wa-capgains-ostc-independent-oracle",
      runs: 80,
      baseSeed: 0x2026_8287,
      generate: (rng) => ({
        taxYear: rng.pick<TaxYear>([2022, 2025, 2026]),
        filingStatus: rng.pick<FilingStatus>(["single", "mfj"]),
        orGainDollars: rng.pick([10_000, 100_000, 300_000, 500_000, 1_500_000]),
        waGainDollars: rng.pick([0, 150_000, 400_000]),
        orWagesDollars: rng.pick([0, 90_000, 500_000]),
        partYear: rng.bool(),
        caLossDollars: rng.pick([0, 200_000, 600_000]),
        explicitPaidDollars: rng.pick([undefined, 2_000, 8_000, 20_000, 200_000]),
      }),
      check: ({ taxYear, filingStatus, orGainDollars, waGainDollars, orWagesDollars, partYear, caLossDollars, explicitPaidDollars }) => {
        const orGainCents = d(orGainDollars);
        const waGainCents = d(waGainDollars);
        const orWagesCents = d(orWagesDollars);
        const totalWaGainCents = orGainCents + waGainCents;
        const otherGrossCents = orGainCents + orWagesCents;
        const expectedWaTaxCents = waStatutoryTaxCents(taxYear, totalWaGainCents);
        const includeCaLoss = partYear && caLossDollars > 0;

        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "WA",
          roundingMode: "cents",
          waCapitalGainsConfirmed: true,
          w2s: [...(orWagesCents > 0 ? [w2("w-or", "OR", orWagesCents)] : []), ...(includeCaLoss ? [w2("w-ca", "CA", d(100_000))] : [])],
          capitalLots: [
            ltLot("or-gain", orGainCents),
            ...(waGainCents > 0 ? [ltLot("wa-gain", waGainCents)] : []),
            ...(includeCaLoss ? [ltLot("ca-loss", -d(caLossDollars))] : []),
          ],
          partYearStates: includeCaLoss
            ? [
                { state: "CA", residency: "part_year", stateSourceIncomeCents: d(100_000) },
                {
                  state: "WA",
                  residency: "part_year",
                  stateSourceLongTermCapitalGainCents: totalWaGainCents,
                  otherStateCredits: [
                    {
                      otherState: "OR",
                      doubleTaxedIncomeCents: orGainCents,
                      ...(explicitPaidDollars !== undefined ? { actualOtherStateTaxPaidCents: d(explicitPaidDollars) } : {}),
                    },
                  ],
                },
                { state: "OR", residency: "nonresident", stateSourceIncomeCents: otherGrossCents },
              ]
            : partYear
              ? [
                  { state: "OR", residency: "part_year", stateSourceIncomeCents: otherGrossCents },
                  {
                    state: "WA",
                    residency: "part_year",
                    stateSourceLongTermCapitalGainCents: totalWaGainCents,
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
                    stateSourceIncomeCents: otherGrossCents,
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

        const otherTotalTaxCents =
          explicitPaidDollars !== undefined ? d(explicitPaidDollars) : (orRet?.apportionedTaxBeforeCreditsCents ?? 0);
        const attributableOtherTaxCents =
          otherGrossCents > 0
            ? Math.min(
                otherTotalTaxCents,
                halfUp(otherTotalTaxCents, BigInt(Math.min(orGainCents, otherGrossCents)), BigInt(otherGrossCents)),
              )
            : 0;
        const otherLedgerCapCents = explicitPaidDollars !== undefined ? otherTotalTaxCents : (orRet?.totalTaxCents ?? 0);
        const expectedCreditCents =
          expectedWaTaxCents > 0 && orGainCents > 0 ? Math.min(expectedWaTaxCents, attributableOtherTaxCents, otherLedgerCapCents) : 0;
        expect(waRet?.otherStateTaxCreditCents).toBe(expectedCreditCents);
        expect(waRet?.totalTaxCents).toBe(expectedWaTaxCents - expectedCreditCents);
        expect(waRet?.refundCents).toBe(0);

        if (expectedCreditCents > 0) {
          expect(waRet?.lines.some((l) => l.line === "wa-base")).toBe(true);
          expect(waRet?.lines.some((l) => l.line === "wa-total")).toBe(true);
          expect(waRet?.lines.some((l) => l.line === "Credit")).toBe(true);
          expect(waRet?.lines.some((l) => l.line === "Net Tax")).toBe(true);
          if (taxYear >= 2025 && totalWaGainCents - d(WA_STD_DEDUCTION_DOLLARS[taxYear]) > d(1_000_000)) {
            expect(waRet?.lines.some((l) => l.line === "wa-surtax")).toBe(true);
          }
        }
      },
    });
  });
});
