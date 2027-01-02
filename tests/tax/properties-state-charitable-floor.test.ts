import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import type { StateFederalContext, StateFederalScheduleAContext } from "../../src/tax/core/state-types.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateItemizedDeductionCents } from "../../src/tax/states/itemized-deductions.js";

function syntheticFederalContext(
  agiCents: number,
  charitableDeductionCents: number,
  scheduleA?: StateFederalScheduleAContext,
): StateFederalContext {
  return {
    agiCents,
    taxableIncomeCents: 0,
    totalFederalTaxCents: 0,
    federalIncomeTaxCents: 0,
    federalIncomeTaxAfterCreditsCents: 0,
    federalNetInvestmentIncomeTaxCents: 0,
    deductionCents: 0,
    qbiDeductionCents: 0,
    wagesCents: agiCents,
    taxableInterestCents: 0,
    ordinaryDividendsCents: 0,
    usTreasuryInterestCents: 0,
    usTreasuryDividendCents: 0,
    netLongTermGainLossCents: 0,
    netShortTermGainLossCents: 0,
    combinedCapitalGainLossCents: 0,
    earnedIncomeCreditCents: 0,
    childAndDependentCareCreditCents: 0,
    childTaxCreditAndOdcCents: 0,
    additionalChildTaxCreditCents: 0,
    charitableDeductionCents,
    ...(scheduleA ? { scheduleA } : {}),
  };
}

function singleReturn(
  taxYear: TaxYear,
  state: "NY" | "AR" | "HI" | "CA",
  wagesCents: number,
  scheduleA: NonNullable<TaxReturnInputDraft["scheduleA"]>,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        state,
        box17StateWithheldCents: 0,
      },
    ],
    scheduleA,
  };
}

function lineCents(result: ReturnType<typeof calculateReturn>, line: string): number {
  return result.state.lines.find((entry) => entry.line === line)?.amountCents ?? 0;
}

function oracleNoFloorCharitableCents(
  agiCents: number,
  cashCents: number,
  nonCash30Cents: number,
  conservationCents: number,
  farmer: boolean,
): number {
  const cashAllowed = Math.min(cashCents, Math.floor((agiCents * 3 + 2) / 5));
  const halfAgi = Math.floor((agiCents + 1) / 2);
  const thirtyAgi = Math.floor((agiCents * 3 + 5) / 10);
  const remaining50 = Math.max(0, halfAgi - cashAllowed);
  const nonCashAllowed = Math.min(nonCash30Cents, thirtyAgi, remaining50);
  const consCeiling = farmer ? agiCents : halfAgi;
  const consRoom = Math.max(0, consCeiling - cashAllowed - nonCashAllowed);
  const consAllowed = Math.min(conservationCents, consRoom);
  return cashAllowed + nonCashAllowed + consAllowed;
}

describe("decoupled state charitable floor bypass (NY, AR, HI)", () => {
  it("eliminates the TY2026 0.5% charitable floor overstatement in NY, AR, and HI while leaving CA unchanged", () => {
    const scheduleA = { mortgageInterestCents: d(25_000), realEstateTaxesCents: d(10_000), charitableCashCents: d(20_000) };
    const ny = calculateReturn(singleReturn(2026, "NY", d(400_000), scheduleA));
    const ar = calculateReturn(singleReturn(2026, "AR", d(400_000), scheduleA));
    const hi = calculateReturn(singleReturn(2026, "HI", d(400_000), scheduleA));
    const ca = calculateReturn(singleReturn(2026, "CA", d(400_000), scheduleA));

    expect(ny.federal.deductionCents).toBe(d(53_000));
    expect(ar.state.taxableIncomeCents).toBe(d(345_000));
    expect(ar.state.totalTaxCents).toBe(1_265_250);
    expect(hi.state.taxableIncomeCents).toBe(d(350_852));
    expect(hi.state.totalTaxCents).toBe(2_880_992);
    expect(ny.state.taxableIncomeCents).toBe(35_988_063);
    expect(ny.state.totalTaxCents).toBe(2_465_192);
    expect(ca.state.taxableIncomeCents).toBe(35_335_332);
    expect(ca.state.totalTaxCents).toBe(2_917_942);
  });

  it("matches independent zero-floor charitable deductions in AR across TY2025 and TY2026 for cash, non-cash, and conservation gifts", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2025, 2026),
        fc.integer({ min: 150, max: 600 }).map((k) => d(k * 1_000)),
        fc.integer({ min: 1, max: 40 }).map((k) => d(k * 1_000)),
        fc.integer({ min: 0, max: 25 }).map((k) => d(k * 1_000)),
        fc.integer({ min: 0, max: 25 }).map((k) => d(k * 1_000)),
        fc.boolean(),
        (taxYear, wagesCents, cashCents, nonCashCents, consCents, farmer) => {
          const scheduleA: NonNullable<TaxReturnInputDraft["scheduleA"]> = {
            mortgageInterestCents: d(20_000),
            realEstateTaxesCents: d(10_000),
            charitableCashCents: cashCents,
            charitableNonCashCents: nonCashCents,
            ...(consCents > 0
              ? {
                  conservationEasement: {
                    fairMarketValueCents: consCents,
                    priorYearCarryforwardCents: 0,
                    qualifiedFarmerOrRancher: farmer,
                  },
                }
              : {}),
          };
          const ar = calculateReturn(singleReturn(taxYear, "AR", wagesCents, scheduleA));
          const expectedCharity = oracleNoFloorCharitableCents(wagesCents, cashCents, nonCashCents, consCents, farmer);
          const expectedItemized = d(30_000) + expectedCharity;
          expect(lineCents(ar, "3")).toBe(expectedItemized);
          expect(ar.state.taxableIncomeCents).toBe(Math.max(0, wagesCents - expectedItemized));
        },
      ),
      { numRuns: 40 },
    );
  });

  it("matches independent zero-floor charitable deductions in HI across TY2025 and TY2026 for cash, non-cash, and conservation gifts", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2025, 2026),
        fc.integer({ min: 200, max: 600 }).map((k) => d(k * 1_000)),
        fc.integer({ min: 1, max: 40 }).map((k) => d(k * 1_000)),
        fc.integer({ min: 0, max: 25 }).map((k) => d(k * 1_000)),
        fc.integer({ min: 0, max: 25 }).map((k) => d(k * 1_000)),
        fc.boolean(),
        (taxYear, wagesCents, cashCents, nonCashCents, consCents, farmer) => {
          const scheduleA: NonNullable<TaxReturnInputDraft["scheduleA"]> = {
            mortgageInterestCents: d(20_000),
            realEstateTaxesCents: d(10_000),
            charitableCashCents: cashCents,
            charitableNonCashCents: nonCashCents,
            ...(consCents > 0
              ? {
                  conservationEasement: {
                    fairMarketValueCents: consCents,
                    priorYearCarryforwardCents: 0,
                    qualifiedFarmerOrRancher: farmer,
                  },
                }
              : {}),
          };
          const hi = calculateReturn(singleReturn(taxYear, "HI", wagesCents, scheduleA));
          const expectedCharity = oracleNoFloorCharitableCents(wagesCents, cashCents, nonCashCents, consCents, farmer);
          const rawItemized = d(30_000) + expectedCharity;
          const peaseCut = Math.min(Math.floor((rawItemized * 80 + 50) / 100), Math.floor(((wagesCents - d(166_800)) * 3 + 50) / 100));
          const expectedDeduction = Math.max(0, rawItemized - peaseCut);
          expect(lineCents(hi, "SD")).toBe(expectedDeduction);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("matches independent zero-floor charitable deductions in NY across TY2025 and TY2026 including high-income 50% and 25% caps", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2025, 2026),
        fc.constantFrom(d(250_000), d(1_500_000), d(12_000_000)),
        fc.integer({ min: 20, max: 120 }).map((k) => d(k * 1_000)),
        fc.integer({ min: 0, max: 40 }).map((k) => d(k * 1_000)),
        fc.integer({ min: 0, max: 40 }).map((k) => d(k * 1_000)),
        (taxYear, wagesCents, cashCents, nonCashCents, consCents) => {
          const scheduleA: NonNullable<TaxReturnInputDraft["scheduleA"]> = {
            mortgageInterestCents: d(20_000),
            realEstateTaxesCents: d(10_000),
            charitableCashCents: cashCents,
            charitableNonCashCents: nonCashCents,
            ...(consCents > 0
              ? {
                  conservationEasement: { fairMarketValueCents: consCents, priorYearCarryforwardCents: 0, qualifiedFarmerOrRancher: false },
                }
              : {}),
          };
          const ny = calculateReturn(singleReturn(taxYear, "NY", wagesCents, scheduleA));
          const expectedCharity = oracleNoFloorCharitableCents(wagesCents, cashCents, nonCashCents, consCents, false);
          const rawTotal = d(30_000) + expectedCharity;
          const threshold = taxYear === 2026 ? d(349_750) : d(340_700);
          const excess = Math.max(0, wagesCents - threshold);
          const overallCut = Math.min(Math.floor((rawTotal * 80 + 50) / 100), Math.floor((excess * 3 + 50) / 100));
          const line45 = Math.max(0, rawTotal - overallCut);
          const expectedItemized =
            wagesCents > d(10_000_000)
              ? Math.min(line45, Math.floor((expectedCharity * 25 + 50) / 100))
              : wagesCents > d(1_000_000)
                ? Math.min(line45, Math.floor((expectedCharity * 50 + 50) / 100))
                : line45 - Math.floor((line45 * 25 + 50) / 100);
          const expectedDeduction = Math.max(d(8_000), expectedItemized);
          expect(ny.state.taxableIncomeCents).toBe(Math.max(0, wagesCents - expectedDeduction));
        },
      ),
      { numRuns: 30 },
    );
  });

  it("keeps CA control itemized deduction consistent between TY2025 and TY2026 for identical charitable gifts", () => {
    const scheduleA = {
      mortgageInterestCents: d(25_000),
      realEstateTaxesCents: d(10_000),
      charitableCashCents: d(20_000),
      charitableNonCashCents: d(5_000),
    };
    const ca2025 = calculateReturn(singleReturn(2025, "CA", d(200_000), scheduleA));
    const ca2026 = calculateReturn(singleReturn(2026, "CA", d(200_000), scheduleA));
    expect(ca2025.federal.deductionCents - ca2026.federal.deductionCents).toBe(d(1_000));
    expect(ca2026.state.taxableIncomeCents).toBe(ca2025.state.taxableIncomeCents);
  });

  it("falls back to federal charitableDeductionCents when input.scheduleA is absent and preserves federal mode by default", () => {
    const syntheticInput = TaxReturnInputSchema.parse({ taxYear: 2026, filingStatus: "single", state: "NY" });
    const syntheticScheduleA = {
      grossMedicalCents: 0,
      ltcAllowedCents: 0,
      ltcQualifiedEnteredCents: 0,
      homeImprovementsAllowedCents: 0,
      medicalDeductibleCents: 0,
      mortgageInterestCents: 0,
      mortgageInterestBeforeMccCents: 0,
      mortgageInterestCreditReductionCents: 0,
      secondHomeBoatOrRvQualified: false,
      secondHomeBoatOrRvQualifiedInterestCents: 0,
      secondHomeBoatOrRvAverageBalanceCents: 0,
      investmentInterestCents: d(1_000),
      charitableCashCents: d(20_000),
      charitableNonCashCents: 0,
      charitableVolunteerMileageCents: 0,
      charitableDeductibleCents: d(18_000),
      otherTaxesCents: 0,
      gamblingLossesCents: 0,
      gamblingLossesUncappedBy90PctCents: 0,
      otherItemizedCents: 0,
      qualifiedDisasterLossCents: 0,
      casualtyAndTheftLossCents: 0,
    };
    const fallbackTotal = stateItemizedDeductionCents(syntheticInput, d(400_000), {
      scheduleA: syntheticScheduleA,
      federal: syntheticFederalContext(d(400_000), d(18_000), syntheticScheduleA),
      charitableMode: "noFloor",
    });
    expect(fallbackTotal).toBe(d(19_000));

    const withScheduleA = TaxReturnInputSchema.parse(singleReturn(2026, "NY", d(400_000), { charitableCashCents: d(20_000) }));
    const federalModeTotal = stateItemizedDeductionCents(withScheduleA, d(400_000), {
      federal: syntheticFederalContext(d(400_000), d(18_000)),
    });
    const noFloorModeTotal = stateItemizedDeductionCents(withScheduleA, d(400_000), {
      federal: syntheticFederalContext(d(400_000), d(18_000)),
      charitableMode: "noFloor",
    });
    expect(federalModeTotal).toBe(d(18_000));
    expect(noFloorModeTotal).toBe(d(20_000));
  });
});
