import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const w2 = (id: string, owner: "primary" | "spouse", cents: number) => ({
  id,
  owner,
  employer: "Employer",
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
});

const pensionR = (id: string, owner: "primary" | "spouse", cents: number, ira = false, code = "7") => ({
  id,
  payer: "Pension",
  owner,
  box1GrossDistributionCents: cents,
  box2aTaxableAmountCents: cents,
  box7DistributionCode: code,
  iraSepSimple: ira,
});

const childDep = (age: number) => ({ age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const });

function draft(state: StateCode, taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { state, taxYear, filingStatus: "single", roundingMode: "cents", ...overrides };
}

function lineOf(result: ReturnType<typeof calculateReturn>, line: string) {
  return result.state.lines.find((row) => row.line === line)?.amountCents;
}

describe("KS statutory rules", () => {
  it("2023 keeps the $75,000 AGI Social Security cliff and 2024 exempts Social Security in full", () => {
    const ssa = [{ box5NetBenefitsCents: 2_800_000, recipient: "primary" as const }];
    const high2023 = calculateReturn(draft("KS", 2023, { primaryAge: 67, w2s: [w2("p", "primary", 6_000_000)], ssa1099s: ssa }));
    expect(lineOf(high2023, "2s")).toBe(0);
    const low2023 = calculateReturn(draft("KS", 2023, { primaryAge: 67, w2s: [w2("p", "primary", 4_000_000)], ssa1099s: ssa }));
    expect(lineOf(low2023, "2s")).toBe(2_150_000);
    const high2024 = calculateReturn(draft("KS", 2024, { primaryAge: 67, w2s: [w2("p", "primary", 6_000_000)], ssa1099s: ssa }));
    expect(lineOf(high2024, "2s")).toBe(2_380_000);
  });

  it("itemized deductions deduct all real estate and personal property taxes without the federal SALT cap", () => {
    const result = calculateReturn(
      draft("KS", 2025, {
        w2s: [w2("p", "primary", 10_000_000)],
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          mortgageInterestCents: 1_000_000,
          realEstateTaxesCents: 3_000_000,
          personalPropertyTaxesCents: 500_000,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(lineOf(result, "3")).toBe(4_500_000);
    expect(result.state.taxableIncomeCents).toBe(4_584_000);
  });

  it("qualifying surviving spouse is taxed as head of household and spouse wages are ignored", () => {
    const overrides: Partial<TaxReturnInputDraft> = {
      primaryAge: 40,
      spouseAge: 67,
      w2s: [w2("p", "primary", 5_000_000), w2("s", "spouse", 2_000_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(8)] },
    };
    const qss = calculateReturn(draft("KS", 2025, { filingStatus: "mfj", qualifyingSurvivingSpouse: true, ...overrides }));
    const hoh = calculateReturn(
      draft("KS", 2025, {
        filingStatus: "hoh",
        primaryAge: 40,
        w2s: [w2("p", "primary", 5_000_000)],
        federalDependentCredits: overrides.federalDependentCredits,
      }),
    );
    expect(qss.federal.agiCents).toBe(5_000_000);
    expect(qss.state.totalTaxCents).toBe(hoh.state.totalTaxCents);
    expect(lineOf(qss, "4")).toBe(1_380_000);
  });

  it("food sales tax credit applies in 2024 and is gone in 2025", () => {
    const base = { primaryAge: 55, w2s: [w2("p", "primary", 2_000_000)] };
    expect(calculateReturn(draft("KS", 2024, base)).state.totalTaxCents).toBe(25_122);
    expect(calculateReturn(draft("KS", 2025, base)).state.totalTaxCents).toBe(37_622);
  });

  it("two-bracket MFJ schedule scales the single bracket edge from 2024", () => {
    const single = calculateReturn(draft("KS", 2025, { w2s: [w2("p", "primary", 8_000_000)] }));
    const mfj = calculateReturn(
      draft("KS", 2025, { filingStatus: "mfj", w2s: [w2("p", "primary", 8_000_000), w2("s", "spouse", 4_000_000)] }),
    );
    expect(single.state.totalTaxCents).toBeGreaterThan(0);
    expect(mfj.state.totalTaxCents).toBeLessThan(single.state.totalTaxCents + d(30_000));
    expect(lineOf(mfj, "4")).toBe(1_832_000);
  });
});

describe("NE statutory rules", () => {
  it("itemized deductions equal the federal itemized total minus state and local income taxes when federally itemizing", () => {
    const rich = calculateReturn(
      draft("NE", 2025, {
        w2s: [w2("p", "primary", 14_000_000)],
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          mortgageInterestCents: 2_200_000,
          realEstateTaxesCents: 900_000,
          charitableCashCents: 600_000,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(lineOf(rich, "3")).toBe(3_700_000);
    expect(rich.state.taxableIncomeCents).toBe(10_300_000);
    expect(rich.state.totalTaxCents).toBe(470_704);
    const withStateTax = calculateReturn(
      draft("NE", 2025, {
        w2s: [w2("p", "primary", 15_000_000)],
        scheduleA: {
          stateAndLocalTaxesCents: 1_500_000,
          mortgageInterestCents: 3_000_000,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(lineOf(withStateTax, "3")).toBe(3_000_000);
    const saltCapped2024 = calculateReturn(
      draft("NE", 2024, {
        w2s: [w2("p", "primary", 20_000_000)],
        scheduleA: {
          stateAndLocalTaxesCents: 2_000_000,
          mortgageInterestCents: 3_000_000,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(lineOf(saltCapped2024, "3")).toBe(2_000_000);
    const salesTaxElected = calculateReturn(
      draft("NE", 2025, {
        w2s: [w2("p", "primary", 15_000_000)],
        scheduleA: {
          stateAndLocalTaxesCents: 500_000,
          stateAndLocalGeneralSalesTaxCents: 1_200_000,
          mortgageInterestCents: 3_000_000,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(lineOf(salesTaxElected, "3")).toBe(4_200_000);
  });

  it("uses the Nebraska standard deduction when the federal return does not itemize", () => {
    const result = calculateReturn(
      draft("NE", 2025, {
        w2s: [w2("p", "primary", 10_000_000)],
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          mortgageInterestCents: 500_000,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    expect(lineOf(result, "3")).toBe(860_000);
  });

  it("Social Security is partly exempt over the 2023 threshold and fully exempt from 2024", () => {
    const ssa = [{ box5NetBenefitsCents: 2_800_000, recipient: "primary" as const }];
    const wages = [w2("p", "primary", 3_620_000)];
    expect(calculateReturn(draft("NE", 2023, { w2s: wages, ssa1099s: ssa })).state.taxableIncomeCents).toBe(3_560_800);
    expect(calculateReturn(draft("NE", 2024, { w2s: wages, ssa1099s: ssa })).state.taxableIncomeCents).toBe(2_785_000);
  });

  it("married filing separately gets the married senior standard deduction addition", () => {
    const result = calculateReturn(
      draft("NE", 2025, {
        filingStatus: "mfs",
        primaryAge: 67,
        w2s: [w2("p", "primary", 3_000_000)],
        ssa1099s: [{ box5NetBenefitsCents: 2_800_000, recipient: "primary" }],
      }),
    );
    expect(lineOf(result, "3")).toBe(1_025_000);
    expect(result.state.totalTaxCents).toBe(47_991);
  });

  it("personal exemption credit is $171 per exemption in 2025", () => {
    const none = calculateReturn(draft("NE", 2025, { w2s: [w2("p", "primary", 8_000_000)] }));
    const oneDep = calculateReturn(
      draft("NE", 2025, {
        w2s: [w2("p", "primary", 8_000_000)],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(8)] },
      }),
    );
    expect(lineOf(none, "8")).toBe(17_100);
    expect(lineOf(oneDep, "8")).toBe(34_200);
  });
});

describe("DC statutory rules", () => {
  it("married separate computation allocates the deduction to minimize combined tax", () => {
    const dual = calculateReturn(
      draft("DC", 2025, { filingStatus: "mfj", w2s: [w2("p", "primary", 6_500_000), w2("s", "spouse", 4_500_000)] }),
    );
    const singleEarner = calculateReturn(draft("DC", 2025, { filingStatus: "mfj", w2s: [w2("p", "primary", 11_000_000)] }));
    expect(dual.state.totalTaxCents).toBe(440_000);
    expect(singleEarner.state.totalTaxCents).toBe(520_000);
    const investor = calculateReturn(
      draft("DC", 2025, {
        filingStatus: "mfj",
        w2s: [w2("p", "primary", 8_500_000), w2("s", "spouse", 4_000_000)],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 300_000 }],
        form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 1_200_000, box1bQualifiedDividendsCents: 1_000_000 }],
        capitalLots: [
          {
            id: "l",
            source: "1099-b",
            broker: "Broker",
            description: "ETF",
            term: "long",
            proceedsCents: 12_000_000,
            costBasisCents: 7_000_000,
          },
        ],
      }),
    );
    expect(investor.state.totalTaxCents).toBe(1_080_000);
  });

  it("dual-earner married tax never exceeds the single-earner tax on the same total wages", () => {
    runProperty({
      name: "DC_DE_DUAL_EARNER_NOT_WORSE",
      runs: 16,
      baseSeed: 0xdcde_2025,
      generate: (rng: SeededRng) => ({
        state: rng.pick(["DC", "DE"] as const),
        taxYear: rng.pick(TAX_YEARS),
        primaryCents: rng.int(35_000, 140_000) * 100,
        spouseCents: rng.int(20_000, 100_000) * 100,
      }),
      check: ({ state, taxYear, primaryCents, spouseCents }) => {
        const dual = calculateReturn(
          draft(state, taxYear, { filingStatus: "mfj", w2s: [w2("p", "primary", primaryCents), w2("s", "spouse", spouseCents)] }),
        );
        const single = calculateReturn(
          draft(state, taxYear, { filingStatus: "mfj", w2s: [w2("p", "primary", primaryCents + spouseCents)] }),
        );
        expect(dual.state.totalTaxCents).toBeLessThanOrEqual(single.state.totalTaxCents);
      },
    });
  });

  it("child and dependent care credit is 32% of the tentative federal credit from Form 2441 line 9c", () => {
    const result = calculateReturn(
      draft("DC", 2025, {
        filingStatus: "hoh",
        w2s: [w2("p", "primary", 2_800_000)],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(6), childDep(10)] },
        dependentCareExpensesCents: 400_000,
        dependentCareQualifyingPersons: 2,
        earnedIncomeCredit: {
          qualifyingChildrenCount: 2,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          mfsSeparatedSpouseException: false,
        },
      }),
    );
    expect(result.federal.childAndDependentCareCreditCents).toBe(43_750);
    expect(lineOf(result, "22")).toBe(22_000);
  });

  it("qualifying surviving spouse gets the joint standard deduction and no separate computation", () => {
    const result = calculateReturn(
      draft("DC", 2025, {
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        primaryAge: 40,
        spouseAge: 67,
        w2s: [w2("p", "primary", 11_000_000), w2("s", "spouse", 5_000_000)],
      }),
    );
    expect(result.federal.agiCents).toBe(11_000_000);
    expect(result.state.totalTaxCents).toBe(520_000);
    expect(lineOf(result, "2")).toBe(3_000_000);
  });

  it("retiree and senior Social Security married returns match the separate computation", () => {
    const retiree = calculateReturn(
      draft("DC", 2025, {
        filingStatus: "mfj",
        primaryAge: 66,
        spouseAge: 65,
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 200_000 }],
        form1099Rs: [pensionR("p", "primary", 4_500_000), pensionR("s", "spouse", 1_500_000, true)],
      }),
    );
    expect(retiree.state.totalTaxCents).toBe(132_800);
    const senior = calculateReturn(
      draft("DC", 2025, {
        filingStatus: "mfj",
        primaryAge: 67,
        spouseAge: 67,
        w2s: [w2("p", "primary", 3_000_000), w2("s", "spouse", 1_500_000)],
        ssa1099s: [
          { box5NetBenefitsCents: 2_800_000, recipient: "primary" },
          { box5NetBenefitsCents: 1_800_000, recipient: "spouse" },
        ],
      }),
    );
    expect(senior.state.totalTaxCents).toBe(47_200);
    expect(lineOf(senior, "1")).toBe(4_500_000);
  });
});

describe("DE statutory rules", () => {
  it("under-60 pension exclusion is $2,000 and the age-60 exclusion is $12,500", () => {
    const base = { w2s: [w2("p", "primary", 2_000_000)], form1099Rs: [pensionR("r", "primary", 2_500_000)] };
    const at59 = calculateReturn(draft("DE", 2025, { ...base, primaryAge: 59 }));
    const at60 = calculateReturn(draft("DE", 2025, { ...base, primaryAge: 60 }));
    expect(lineOf(at59, "1")).toBe(4_300_000);
    expect(lineOf(at60, "1")).toBe(3_250_000);
  });

  it("age-60 exclusion includes interest, dividends, and pension income", () => {
    const result = calculateReturn(
      draft("DE", 2025, {
        primaryAge: 60,
        w2s: [w2("p", "primary", 1_000_000)],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 300_000 }],
        form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 200_000, box1bQualifiedDividendsCents: 0 }],
        form1099Rs: [pensionR("r", "primary", 500_000)],
      }),
    );
    expect(lineOf(result, "1")).toBe(1_000_000);
  });

  it("early distributions with code 1 do not qualify for the pension exclusion", () => {
    const result = calculateReturn(
      draft("DE", 2025, {
        primaryAge: 70,
        w2s: [w2("p", "primary", 2_000_000)],
        form1099Rs: [pensionR("r", "primary", 2_500_000, false, "1")],
      }),
    );
    expect(lineOf(result, "1")).toBe(4_500_000);
  });

  it("blank box 2a follows federal taxable 1099-R fallback while nontaxable rollovers never receive an exclusion", () => {
    const taxableFallback = calculateReturn(
      draft("DE", 2025, {
        primaryAge: 59,
        w2s: [w2("p", "primary", 2_000_000)],
        form1099Rs: [
          {
            id: "r",
            payer: "Pension",
            owner: "primary",
            box1GrossDistributionCents: 2_500_000,
            box7DistributionCode: "7",
            iraSepSimple: false,
          },
        ],
      }),
    );
    expect(lineOf(taxableFallback, "1")).toBe(4_300_000);

    const rollover = calculateReturn(
      draft("DE", 2025, {
        primaryAge: 59,
        w2s: [w2("p", "primary", 2_000_000)],
        form1099Rs: [
          {
            id: "r",
            payer: "Pension",
            owner: "primary",
            box1GrossDistributionCents: 2_500_000,
            box7DistributionCode: "G",
            iraSepSimple: false,
          },
        ],
      }),
    );
    expect(lineOf(rollover, "1")).toBe(2_000_000);
  });

  it("additional personal credit applies at age 60, not only at 65", () => {
    const wages = [w2("p", "primary", 6_000_000)];
    expect(lineOf(calculateReturn(draft("DE", 2025, { primaryAge: 59, w2s: wages })), "27")).toBe(11_000);
    expect(lineOf(calculateReturn(draft("DE", 2025, { primaryAge: 60, w2s: wages })), "27")).toBe(22_000);
  });

  it("qualifying surviving spouse gets no spouse age-60 credit or exemption", () => {
    const wages = [w2("p", "primary", 8_000_000), w2("s", "spouse", 2_000_000)];
    const qss = calculateReturn(
      draft("DE", 2025, { filingStatus: "mfj", qualifyingSurvivingSpouse: true, primaryAge: 59, spouseAge: 70, w2s: wages }),
    );
    const mfj = calculateReturn(draft("DE", 2025, { filingStatus: "mfj", primaryAge: 59, spouseAge: 70, w2s: wages }));
    expect(lineOf(qss, "27")).toBe(11_000);
    expect(lineOf(mfj, "27")).toBe(33_000);
  });

  it("investor married return uses each spouse own income in the combined separate computation", () => {
    const result = calculateReturn(
      draft("DE", 2025, {
        filingStatus: "mfj",
        w2s: [w2("p", "primary", 8_500_000), w2("s", "spouse", 4_000_000)],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 300_000 }],
        form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 1_200_000, box1bQualifiedDividendsCents: 1_000_000 }],
        capitalLots: [
          {
            id: "l",
            source: "1099-b",
            broker: "Broker",
            description: "ETF",
            term: "long",
            proceedsCents: 12_000_000,
            costBasisCents: 7_000_000,
          },
        ],
      }),
    );
    expect(result.state.totalTaxCents).toBe(1_010_213);
  });
});

describe("RI statutory rules", () => {
  it("pension modification caps are $15,000 in 2022, $20,000 in 2023-2024, and $50,000 from 2025", () => {
    const expected: Record<number, number> = { 2022: 1_500_000, 2023: 2_000_000, 2024: 2_000_000, 2025: 5_000_000, 2026: 5_000_000 };
    for (const taxYear of TAX_YEARS) {
      const result = calculateReturn(draft("RI", taxYear, { primaryAge: 67, form1099Rs: [pensionR("r", "primary", 6_000_000)] }));
      expect(lineOf(result, "1r")).toBe(expected[taxYear]);
    }
  });

  it("IRA distributions do not qualify for the pension modification", () => {
    const result = calculateReturn(draft("RI", 2025, { primaryAge: 67, form1099Rs: [pensionR("r", "primary", 6_000_000, true)] }));
    expect(lineOf(result, "1r")).toBeUndefined();
    expect(lineOf(result, "1")).toBe(6_000_000);
  });

  it("joint filers get a per-spouse pension cap and qualifying surviving spouse gets only the primary cap", () => {
    const joint = calculateReturn(
      draft("RI", 2025, {
        filingStatus: "mfj",
        primaryAge: 67,
        spouseAge: 67,
        form1099Rs: [pensionR("p", "primary", 4_500_000), pensionR("s", "spouse", 1_500_000)],
      }),
    );
    expect(lineOf(joint, "1r")).toBe(6_000_000);
    expect(lineOf(joint, "1")).toBe(0);
    const qss = calculateReturn(
      draft("RI", 2025, {
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        primaryAge: 67,
        spouseAge: 67,
        form1099Rs: [pensionR("p", "primary", 2_000_000), pensionR("s", "spouse", 2_000_000)],
      }),
    );
    expect(lineOf(qss, "1r")).toBe(2_000_000);
  });

  it("pension modification requires full retirement age and AGI below the threshold", () => {
    const age66 = calculateReturn(draft("RI", 2025, { primaryAge: 66, form1099Rs: [pensionR("r", "primary", 4_500_000)] }));
    expect(lineOf(age66, "1r")).toBeUndefined();
    expect(age66.state.warnings.some((w) => w.code === "RI_PENSION_FRA_REVIEW")).toBe(true);
    const overThreshold = calculateReturn(
      draft("RI", 2025, { primaryAge: 67, w2s: [w2("p", "primary", 5_000_000)], form1099Rs: [pensionR("r", "primary", 6_000_000)] }),
    );
    expect(lineOf(overThreshold, "1r")).toBeUndefined();
    expect(lineOf(overThreshold, "1")).toBe(11_000_000);
    const age67 = calculateReturn(draft("RI", 2025, { primaryAge: 67, form1099Rs: [pensionR("r", "primary", 4_500_000)] }));
    expect(age67.state.warnings.some((w) => w.code === "RI_PENSION_FRA_REVIEW")).toBe(false);
  });

  it("2024 married filing separately Social Security threshold is $104,225", () => {
    const result = calculateReturn(
      draft("RI", 2024, {
        filingStatus: "mfs",
        primaryAge: 67,
        w2s: [w2("p", "primary", 7_871_000)],
        ssa1099s: [{ box5NetBenefitsCents: 3_000_000, recipient: "primary" }],
      }),
    );
    expect(result.federal.agiCents).toBe(10_421_000);
    expect(lineOf(result, "1s")).toBe(2_550_000);
  });

  it("tax table governs income at or below $100,000", () => {
    const result = calculateReturn(
      draft("RI", 2025, {
        filingStatus: "hoh",
        w2s: [w2("p", "primary", 6_500_000)],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(10)] },
      }),
    );
    expect(result.state.taxableIncomeCents).toBe(3_845_000);
    expect(result.state.totalTaxCents).toBe(144_300);
  });
});
