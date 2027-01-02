import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function wages(state: StateCode, taxYear: TaxYear, amount: number): TaxReturnInputDraft {
  return {
    state,
    taxYear,
    filingStatus: "single",
    roundingMode: "cents",
    w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: amount, box2FedWithheldCents: 0 }],
  };
}

describe("Western and Midwestern statutory adjustments", () => {
  it("applies Colorado's high-income standard deduction limit only above its threshold", () => {
    runProperty({
      name: "Colorado deduction addback",
      runs: 30,
      baseSeed: 302,
      generate: (rng) => ({ year: rng.pick([2023, 2024, 2025, 2026] as const), excess: rng.int(1, 1_000_000) }),
      check: ({ year, excess }) => {
        const result = calculateReturn(wages("CO", year, 30_000_000 + excess));
        const limit = year === 2026 ? 100_000 : 1_200_000;
        expect(result.state.taxableIncomeCents - result.federal.taxableIncomeCents).toBe(
          Math.max(0, result.federal.deductionCents - limit),
        );
        expect(calculateReturn(wages("CO", year, 30_000_000)).state.lines.some((line) => line.label === "Federal deduction addback")).toBe(
          true,
        );
        expect(calculateReturn(wages("CO", year, 29_999_900)).state.lines.some((line) => line.label === "Federal deduction addback")).toBe(
          false,
        );
      },
    });
  });

  it("uses Minnesota's published head-of-household deductions", () => {
    for (const [year, deduction] of [
      [2025, 2_250_000],
      [2026, 2_300_000],
    ] as const) {
      runProperty({
        name: "Minnesota HOH deduction",
        runs: 20,
        baseSeed: year,
        generate: (rng) => rng.int(3_000_000, 10_000_000),
        check: (amount) => {
          const result = calculateReturn({ ...wages("MN", year, amount), filingStatus: "hoh" });
          expect(result.state.lines.find((line) => line.label === "Minnesota standard deduction")?.amountCents).toBe(deduction);
        },
      });
    }
  });

  it("uses Oregon's rate for the year and the age of a dependent", () => {
    const OR_EITC_RATE_ORACLE = [
      { year: 2022, age: 2, pct: 12n },
      { year: 2024, age: 5, pct: 9n },
      { year: 2026, age: 1, pct: 17n },
      { year: 2026, age: 7, pct: 14n },
    ] as const;
    for (const { year, age, pct } of OR_EITC_RATE_ORACLE) {
      const result = calculateReturn({
        ...wages("OR", year, 1_200_000),
        federalDependentCredits: {
          dependents: [{ age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        },
        earnedIncomeCredit: {
          qualifyingChildrenCount: 1,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          mfsSeparatedSpouseException: false,
          electNontaxableCombatPay: false,
        },
      });
      const credit = result.state.lines.find((line) => line.line === "34")?.amountCents ?? 0;
      const expected = Number((BigInt(result.federal.earnedIncomeCreditCents) * pct + 50n) / 100n);
      expect(credit).toBe(expected);
    }
    runProperty({
      name: "Oregon EITC age and 2026 monotonicity",
      runs: 20,
      baseSeed: 310,
      generate: (rng) => ({ year: rng.pick([2022, 2023, 2024, 2025] as const), amount: rng.int(800_000, 1_500_000) }),
      check: ({ year, amount }) => {
        const makeOr = (y: TaxYear, age: number) =>
          calculateReturn({
            ...wages("OR", y, amount),
            federalDependentCredits: {
              dependents: [{ age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
            },
            earnedIncomeCredit: {
              qualifyingChildrenCount: 1,
              meetsAgeAndResidencyRules: true,
              allRequiredSsnsValidForEmployment: true,
              mfsSeparatedSpouseException: false,
              electNontaxableCombatPay: false,
            },
          }).state.lines.find((line) => line.line === "34")?.amountCents ?? 0;
        expect(makeOr(year, 2)).toBeGreaterThan(makeOr(year, 5));
        expect(makeOr(2026, 2)).toBeGreaterThan(makeOr(year, 2));
      },
    });
  });

  it("subtracts the federal QBI deduction from Idaho taxable income", () => {
    runProperty({
      name: "Idaho QBI deduction",
      runs: 30,
      baseSeed: 311,
      generate: (rng) => rng.int(4_000_000, 12_000_000),
      check: (profit) => {
        const result = calculateReturn({ ...wages("ID", 2024, 0), scheduleCNetProfitCents: profit });
        expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
        expect(result.state.taxableIncomeCents).toBe(result.federal.taxableIncomeCents);
      },
    });
  });

  it("uses the pre-OBBBA Wisconsin dependent care rate on expanded expenses in 2026", () => {
    runProperty({
      name: "Wisconsin 2026 care credit",
      runs: 20,
      baseSeed: 312,
      generate: (rng) => rng.int(400_000, 500_000),
      check: (expenses) => {
        const base = wages("WI", 2026, 6_000_000);
        const without = calculateReturn(base);
        const withCare = calculateReturn({ ...base, dependentCareExpensesCents: expenses, dependentCareQualifyingPersons: 1 });
        expect(without.state.totalTaxCents - withCare.state.totalTaxCents).toBe(Math.round(expenses * 0.2));
      },
    });
  });

  it("increases Minnesota's 2026 child credit by $1,800 per child", () => {
    runProperty({
      name: "Minnesota 2026 child credit",
      runs: 20,
      baseSeed: 313,
      generate: (rng) => rng.int(1, 4),
      check: (count) => {
        const base = wages("MN", 2026, 1_000_000);
        const without = calculateReturn(base);
        const withChildren = calculateReturn({
          ...base,
          federalDependentCredits: { dependents: Array.from({ length: count }, () => ({ qualifyingChildUnder17: true })) },
        });
        expect(withChildren.state.refundCents - without.state.refundCents).toBe(count * 180_000);
      },
    });
  });

  it("applies Colorado's 2022 itemized-only addback above $400,000", () => {
    runProperty({
      name: "Colorado 2022 itemized addback",
      runs: 25,
      baseSeed: 314,
      generate: (rng) => ({ filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const), excess: rng.int(100_000, 2_000_000) }),
      check: ({ filingStatus, excess }) => {
        const std = calculateReturn({ ...wages("CO", 2022, 45_000_000), filingStatus });
        expect(std.state.taxableIncomeCents).toBe(std.federal.taxableIncomeCents);
        const limit = { single: d(30_000), mfj: d(60_000), hoh: d(30_000), mfs: d(30_000) }[filingStatus];
        const itemized = limit + excess;
        const item = calculateReturn({ ...wages("CO", 2022, 45_000_000), filingStatus, itemizedDeductionsCents: itemized });
        expect(item.state.taxableIncomeCents - item.federal.taxableIncomeCents).toBe(excess);
      },
    });
  });

  it("applies Arizona's excise tax credit and 2025-2026 OBBBA subtractions", () => {
    const AZ_EXCISE_ORACLE = [
      { filingStatus: "single", deps: 0, limitCents: d(12_500), expectedCents: d(25) },
      { filingStatus: "single", deps: 4, limitCents: d(12_500), expectedCents: d(100) },
      { filingStatus: "mfs", deps: 2, limitCents: d(12_500), expectedCents: d(75) },
      { filingStatus: "hoh", deps: 1, limitCents: d(25_000), expectedCents: d(50) },
      { filingStatus: "mfj", deps: 2, limitCents: d(25_000), expectedCents: d(100) },
      { filingStatus: "mfj", deps: 5, limitCents: d(25_000), expectedCents: d(100) },
    ] as const;
    for (const { filingStatus, deps, limitCents, expectedCents } of AZ_EXCISE_ORACLE) {
      const dependents = Array.from({ length: deps }, () => ({ qualifyingChildUnder17: true }));
      const eligible = calculateReturn({ ...wages("AZ", 2025, limitCents), filingStatus, federalDependentCredits: { dependents } });
      expect(eligible.state.lines.find((l) => l.line === "56")?.amountCents).toBe(expectedCents);
      const ineligible = calculateReturn({ ...wages("AZ", 2025, limitCents + 100), filingStatus, federalDependentCredits: { dependents } });
      expect(ineligible.state.lines.find((l) => l.line === "56")).toBeUndefined();
    }

    runProperty({
      name: "Arizona OBBBA subtractions",
      runs: 15,
      baseSeed: 316,
      generate: (rng) => ({ year: rng.pick([2025, 2026] as const), tips: rng.int(100_000, 500_000) }),
      check: ({ year, tips }) => {
        const base = calculateReturn(wages("AZ", year, 5_000_000));
        const withTips = calculateReturn({ ...wages("AZ", year, 5_000_000), obbbDeductions: { qualifiedTipsCents: tips } });
        expect(base.state.taxableIncomeCents - withTips.state.taxableIncomeCents).toBe(withTips.federal.obbbDeductionsCents ?? 0);
      },
    });
  });

  it("uses California's two-stage CalEITC phaseout and FTB 3514 numeric oracle", () => {
    const caStage1 = calculateReturn({
      ...wages("CA", 2024, d(8_000)),
      federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }] },
    });
    expect(caStage1.state.lines.find((l) => l.line === "75")?.amountCents).toBe(d(1_622));

    const caStage2 = calculateReturn({
      ...wages("CA", 2024, d(20_000)),
      federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }] },
    });
    expect(caStage2.state.lines.find((l) => l.line === "75")?.amountCents).toBe(d(360));

    const caHighAgiLowEarned = calculateReturn({
      ...wages("CA", 2024, d(1_500)),
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(4_500) }],
      federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }] },
    });
    expect(caHighAgiLowEarned.state.lines.find((l) => l.line === "75")?.amountCents).toBe(d(426));

    runProperty({
      name: "California CalEITC two-stage phaseout",
      runs: 25,
      baseSeed: 317,
      generate: (rng) => ({ year: rng.pick([2022, 2023, 2024, 2025, 2026] as const), incomeDollars: rng.int(8_000, 10_000) }),
      check: ({ year, incomeDollars }) => {
        const res = calculateReturn({
          ...wages("CA", year, d(incomeDollars)),
          federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }] },
        });
        const eitc = res.state.lines.find((l) => l.line === "75")?.amountCents ?? 0;
        const plateau = { 2022: d(578), 2023: d(598), 2024: d(617), 2025: d(635), 2026: d(653) }[year];
        expect(eitc).toBeGreaterThanOrEqual(plateau);
        const higher = calculateReturn({
          ...wages("CA", year, d(20_000)),
          federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }] },
        });
        const higherEitc = higher.state.lines.find((l) => l.line === "75")?.amountCents ?? 0;
        expect(higherEitc).toBeGreaterThan(0);
        expect(higherEitc).toBeLessThan(plateau);
      },
    });
  });

  it("applies Idaho dependent care deduction, OBBBA conformity, and 2026 zero-bracket edge", () => {
    runProperty({
      name: "Idaho care deduction and OBBBA",
      runs: 20,
      baseSeed: 318,
      generate: (rng) => ({ care: rng.int(200_000, 1_500_000), tips: rng.int(100_000, 400_000) }),
      check: ({ care, tips }) => {
        const base = calculateReturn(wages("ID", 2025, 6_000_000));
        const withCare = calculateReturn({
          ...wages("ID", 2025, 6_000_000),
          dependentCareExpensesCents: care,
          dependentCareQualifyingPersons: 1,
        });
        expect(base.state.taxableIncomeCents - withCare.state.taxableIncomeCents).toBe(Math.min(care, d(12_000)));
        const withTips = calculateReturn({ ...wages("ID", 2025, 6_000_000), obbbDeductions: { qualifiedTipsCents: tips } });
        expect(base.state.taxableIncomeCents - withTips.state.taxableIncomeCents).toBe(withTips.federal.obbbDeductionsCents ?? 0);
      },
    });

    const id2026AtEdge = calculateReturn(wages("ID", 2026, d(16_100 + 4_938)));
    expect(id2026AtEdge.state.taxableIncomeCents).toBe(d(4_938));
    expect(id2026AtEdge.state.lines.find((l) => l.line === "4")?.amountCents).toBe(0);
    const id2026AboveEdge = calculateReturn(wages("ID", 2026, d(16_100 + 5_938)));
    expect(id2026AboveEdge.state.lines.find((l) => l.line === "4")?.amountCents).toBe(d(53));
  });

  it("applies Minnesota age 65+ M1STD and CDCC cap/phaseout/decoupling", () => {
    for (const [year, singleAdd, marriedAdd] of [
      [2024, d(1_950), d(1_550)],
      [2025, d(2_000), d(1_550)],
      [2026, d(2_000), d(1_600)],
    ] as const) {
      const baseSingle = calculateReturn(wages("MN", year, 5_000_000));
      const seniorSingle = calculateReturn({ ...wages("MN", year, 5_000_000), obbbDeductions: { primaryAge65OrOlder: true } });
      expect(
        (seniorSingle.state.lines.find((l) => l.line === "4")?.amountCents ?? 0) -
          (baseSingle.state.lines.find((l) => l.line === "4")?.amountCents ?? 0),
      ).toBe(singleAdd);

      const baseMfj = calculateReturn({ ...wages("MN", year, 5_000_000), filingStatus: "mfj" });
      const seniorMfj = calculateReturn({
        ...wages("MN", year, 5_000_000),
        filingStatus: "mfj",
        obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: true },
      });
      expect(
        (seniorMfj.state.lines.find((l) => l.line === "4")?.amountCents ?? 0) -
          (baseMfj.state.lines.find((l) => l.line === "4")?.amountCents ?? 0),
      ).toBe(marriedAdd * 2);
    }

    const mn2026Base = calculateReturn(wages("MN", 2026, d(30_000)));
    const mn2026Care = calculateReturn({
      ...wages("MN", 2026, d(30_000)),
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    });
    expect(
      mn2026Base.state.totalTaxCents - mn2026Care.state.totalTaxCents + (mn2026Care.state.refundCents - mn2026Base.state.refundCents),
    ).toBe(d(810));
    const mn2025PhasedOut = calculateReturn({
      ...wages("MN", 2025, d(76_150)),
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    });
    const mn2025Base = calculateReturn(wages("MN", 2025, d(76_150)));
    expect(mn2025PhasedOut.state.totalTaxCents).toBe(mn2025Base.state.totalTaxCents);
  });

  it("applies New Mexico LICTR, residency/MGI gates, certain dependents deduction, and MFS 50% halving", () => {
    const nmLow = calculateReturn(wages("NM", 2025, d(10_000)));
    const nmLictr = nmLow.state.lines.find((l) => l.line === "24")?.amountCents ?? 0;
    expect(nmLictr).toBeGreaterThan(0);
    expect(nmLow.state.refundCents).toBe(nmLictr);
    expect(nmLow.state.warnings.some((w) => w.code === "NM_LICTR_MGI_NONTAXABLE_INCOME_REVIEW")).toBe(true);

    const nmHigh = calculateReturn(wages("NM", 2025, d(37_000)));
    expect(nmHigh.state.lines.find((l) => l.line === "24")).toBeUndefined();

    const nmHighTaxExemptMgi = calculateReturn({
      ...wages("NM", 2025, d(10_000)),
      form1099Ints: [{ id: "i1", payer: "Muni", box1InterestCents: 0, box8TaxExemptInterestCents: d(27_000) }],
    });
    expect(nmHighTaxExemptMgi.state.lines.find((l) => l.line === "24")).toBeUndefined();

    const nmNonresident = calculateReturn({
      ...wages("NM", 2025, d(10_000)),
      state: "none",
      partYearStates: [{ state: "NM", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    const nmNrState = nmNonresident.stateReturns?.find((s) => s.code === "NM");
    expect(nmNrState?.lines.find((l) => l.line === "24")).toBeUndefined();
    expect(nmNrState?.refundCents).toBe(0);

    const nmShortPartYear = calculateReturn({
      ...wages("NM", 2025, d(10_000)),
      state: "none",
      partYearStates: [{ state: "NM", residency: "part_year", residentDays: 180, apportionmentRatio: 0.5 }],
    });
    expect(nmShortPartYear.stateReturns?.find((s) => s.code === "NM")?.lines.find((l) => l.line === "24")).toBeUndefined();

    runProperty({
      name: "NM MFS gets no deduction for certain dependents while HoH gets $4,000 each past the first",
      runs: 10,
      baseSeed: 319,
      generate: (rng) => rng.int(1, 5),
      check: (deps) => {
        const dependents = Array.from({ length: deps }, () => ({ qualifyingChildUnder17: true }));
        const mfs = calculateReturn({ ...wages("NM", 2025, d(60_000)), filingStatus: "mfs", federalDependentCredits: { dependents } });
        const hoh = calculateReturn({ ...wages("NM", 2025, d(60_000)), filingStatus: "hoh", federalDependentCredits: { dependents } });
        expect(mfs.state.lines.find((l) => l.line === "13")?.amountCents ?? 0).toBe(0);
        expect(hoh.state.lines.find((l) => l.line === "13")?.amountCents ?? 0).toBe((deps - 1) * d(4_000));
      },
    });

    const nmSingleLtcg = calculateReturn({
      ...wages("NM", 2025, d(40_000)),
      capitalLots: [
        { id: "c1", source: "1099-b", broker: "B", description: "S", term: "long", proceedsCents: d(4_000), costBasisCents: 0 },
      ],
    });
    const nmMfsLtcg = calculateReturn({
      ...wages("NM", 2025, d(40_000)),
      filingStatus: "mfs",
      capitalLots: [
        { id: "c1", source: "1099-b", broker: "B", description: "S", term: "long", proceedsCents: d(4_000), costBasisCents: 0 },
      ],
    });
    expect(nmSingleLtcg.state.lines.find((l) => l.line === "CG")?.amountCents).toBe(d(2_500));
    expect(nmMfsLtcg.state.lines.find((l) => l.line === "CG")?.amountCents).toBe(d(1_250));
  });

  it("applies West Virginia's Low-Income Family Tax Credit, MFS 50% FPG, modified AGI, and residency gate", () => {
    const wvAtFpg = calculateReturn(wages("WV", 2025, d(15_650)));
    expect(wvAtFpg.state.totalTaxCents).toBe(0);
    expect(wvAtFpg.state.lines.find((l) => l.line === "10")?.label).toContain("100%");

    const wvOneStep = calculateReturn(wages("WV", 2025, d(15_900)));
    expect(wvOneStep.state.lines.find((l) => l.line === "10")?.label).toContain("90%");
    expect(wvOneStep.state.totalTaxCents).toBeGreaterThan(0);

    const wvPhasedOut = calculateReturn(wages("WV", 2025, d(18_500)));
    expect(wvPhasedOut.state.lines.find((l) => l.line === "10")).toBeUndefined();

    const wvMfsAt50Fpg = calculateReturn({ ...wages("WV", 2025, d(7_825)), filingStatus: "mfs" });
    expect(wvMfsAt50Fpg.state.lines.find((l) => l.line === "10")?.label).toContain("100%");

    const wvMfsOneStep = calculateReturn({ ...wages("WV", 2025, d(7_826)), filingStatus: "mfs" });
    expect(wvMfsOneStep.state.lines.find((l) => l.line === "10")?.label).toContain("90%");

    const wvMfsLastStep = calculateReturn({ ...wages("WV", 2025, d(9_175)), filingStatus: "mfs" });
    expect(wvMfsLastStep.state.lines.find((l) => l.line === "10")?.label).toContain("10%");

    const wvMfsOver = calculateReturn({ ...wages("WV", 2025, d(9_176)), filingStatus: "mfs" });
    expect(wvMfsOver.state.lines.find((l) => l.line === "10")).toBeUndefined();

    const wvModifiedAgi = calculateReturn({
      ...wages("WV", 2025, d(15_000)),
      form1099Ints: [{ id: "i1", payer: "Muni", box1InterestCents: 0, box8TaxExemptInterestCents: d(2_000) }],
    });
    expect(wvModifiedAgi.state.lines.find((l) => l.line === "10")?.label).toContain("50%");

    const wvNonresident = calculateReturn({
      ...wages("WV", 2025, d(10_000)),
      state: "none",
      partYearStates: [{ state: "WV", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    expect(wvNonresident.stateReturns?.find((s) => s.code === "WV")?.lines.find((l) => l.line === "10")).toBeUndefined();
  });
});
