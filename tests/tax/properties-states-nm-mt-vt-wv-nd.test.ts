import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { nmChildTaxCreditCents } from "../../src/tax/states/jurisdictions/nm.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const w2 = (id: string, owner: "primary" | "spouse", cents: number) => ({
  id,
  owner,
  employer: "Employer",
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
});

const pensionR = (id: string, owner: "primary" | "spouse", cents: number) => ({
  id,
  payer: "Pension",
  owner,
  box1GrossDistributionCents: cents,
  box2aTaxableAmountCents: cents,
  box7DistributionCode: "7",
  iraSepSimple: false,
});

const scheduleA = (overrides: Partial<NonNullable<TaxReturnInputDraft["scheduleA"]>>) => ({
  stateAndLocalTaxesCents: 0,
  mortgageInterestCents: 0,
  realEstateTaxesCents: 0,
  charitableCashCents: 0,
  charitableNonCashCents: 0,
  medicalExpensesCents: 0,
  otherItemizedCents: 0,
  ...overrides,
});

function draft(state: StateCode, taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { state, taxYear, filingStatus: "single", roundingMode: "cents", ...overrides };
}

function lineOf(result: ReturnType<typeof calculateReturn>, line: string) {
  return result.state.lines.find((row) => row.line === line)?.amountCents;
}

const childDep = (age: number) => ({ age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const });

describe("NM statutory rules", () => {
  it("adds back the itemized state income tax proportion of the capped SALT deduction", () => {
    const result = calculateReturn(
      draft("NM", 2025, {
        w2s: [w2("p", "primary", d(200_000))],
        scheduleA: scheduleA({
          stateAndLocalTaxesCents: d(20_000),
          mortgageInterestCents: d(22_000),
          realEstateTaxesCents: d(9_000),
          charitableCashCents: d(6_000),
        }),
      }),
    );
    expect(lineOf(result, "10")).toBe(d(20_000));
    expect(result.state.taxableIncomeCents).toBe(d(163_000));
    expect(result.state.warnings.some((warning) => String(warning.code) === "NM_ITEMIZED_SALT_ADD_BACK_REVIEW")).toBe(false);
  });

  it("proportions the SALT add-back when the federal SALT cap binds", () => {
    const result = calculateReturn(
      draft("NM", 2025, {
        w2s: [w2("p", "primary", d(250_000))],
        scheduleA: scheduleA({ stateAndLocalTaxesCents: d(30_000), mortgageInterestCents: d(30_000), realEstateTaxesCents: d(20_000) }),
      }),
    );
    expect(lineOf(result, "10")).toBe(d(24_000));
    expect(result.state.taxableIncomeCents).toBe(d(204_000));
  });

  it("does not add back SALT when the federal sales-tax election was used", () => {
    const result = calculateReturn(
      draft("NM", 2025, {
        w2s: [w2("p", "primary", d(200_000))],
        scheduleA: scheduleA({
          stateAndLocalTaxesCents: d(20_000),
          stateAndLocalGeneralSalesTaxCents: d(25_000),
          mortgageInterestCents: d(22_000),
          realEstateTaxesCents: d(9_000),
          charitableCashCents: d(6_000),
        }),
      }),
    );
    expect(lineOf(result, "10")).toBeUndefined();
    expect(result.state.taxableIncomeCents).toBe(d(138_000));
  });

  it("uses the official PIT-RC LICTR table and exemption additions for age 65 and blindness", () => {
    const senior = calculateReturn(draft("NM", 2025, { primaryAge: 67, w2s: [w2("p", "primary", d(10_000))] }));
    expect(lineOf(senior, "24")).toBe(d(390));
    const blind = calculateReturn(draft("NM", 2025, { primaryAge: 40, primaryBlind: true, w2s: [w2("p", "primary", d(10_000))] }));
    expect(lineOf(blind, "24")).toBe(d(287));
    const threeExemptions = calculateReturn(
      draft("NM", 2025, {
        w2s: [w2("p", "primary", d(28_000))],
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(6), childDep(10)] },
      }),
    );
    expect(lineOf(threeExemptions, "24")).toBe(d(114));
  });

  it("indexes the NM child tax credit for 2024 through 2026 by AGI tier", () => {
    expect(nmChildTaxCreditCents(d(25_000), 2024, 1)).toBe(d(622));
    expect(nmChildTaxCreditCents(d(25_001), 2024, 1)).toBe(d(414));
    expect(nmChildTaxCreditCents(d(350_001), 2024, 1)).toBe(d(25));
    expect(nmChildTaxCreditCents(d(25_000), 2026, 1)).toBe(d(656));
    expect(nmChildTaxCreditCents(d(75_001), 2026, 1)).toBe(d(109));
    expect(nmChildTaxCreditCents(d(350_001), 2026, 1)).toBe(d(27));
    expect(nmChildTaxCreditCents(d(20_000), 2022, 2)).toBe(0);
  });

  it("treats a qualifying surviving spouse as one filer for LICTR exemptions and ignores spouse wages", () => {
    const qss = calculateReturn(
      draft("NM", 2025, {
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        primaryAge: 40,
        spouseAge: 67,
        w2s: [w2("p", "primary", d(28_000)), w2("s", "spouse", d(50_000))],
      }),
    );
    expect(qss.federal.agiCents).toBe(d(28_000));
    expect(lineOf(qss, "24")).toBe(d(57));
  });

  it("keeps the 2025 capital gain deduction at $2,500 while the pre-2025 rule used the greater of $1,000 or 40%", () => {
    const withGain = (taxYear: TaxYear) =>
      calculateReturn(
        draft("NM", taxYear, {
          w2s: [w2("p", "primary", d(80_000))],
          capitalLots: [
            {
              id: "lot",
              source: "1099-b",
              broker: "Broker",
              description: "ETF",
              term: "long",
              proceedsCents: d(120_000),
              costBasisCents: d(70_000),
            },
          ],
        }),
      );
    expect(lineOf(withGain(2024), "CG")).toBe(d(20_000));
    expect(lineOf(withGain(2025), "CG")).toBe(d(2_500));
  });
});

describe("MT statutory rules", () => {
  it("adds back state income tax deducted federally from 2024, with 2024 timing before the Form 2 floor", () => {
    const treasury = [{ id: "i", payer: "Bank", box1InterestCents: d(3_000), box3UsTreasuryInterestCents: d(3_000) }];
    const schedule = scheduleA({ stateAndLocalTaxesCents: d(5_000), mortgageInterestCents: d(25_000) });
    const y2024 = calculateReturn(draft("MT", 2024, { w2s: [w2("p", "primary", d(20_000))], form1099Ints: treasury, scheduleA: schedule }));
    const y2025 = calculateReturn(draft("MT", 2025, { w2s: [w2("p", "primary", d(20_000))], form1099Ints: treasury, scheduleA: schedule }));
    expect(lineOf(y2024, "4")).toBe(d(5_000));
    expect(y2024.state.taxableIncomeCents).toBe(d(2_000));
    expect(lineOf(y2025, "4")).toBe(d(5_000));
    expect(y2025.state.taxableIncomeCents).toBe(d(5_000));
  });

  it("does not add back SALT for the sales-tax election or before the 2024 federal-taxable-income base", () => {
    const salesElection = calculateReturn(
      draft("MT", 2025, {
        w2s: [w2("p", "primary", d(200_000))],
        scheduleA: scheduleA({
          stateAndLocalTaxesCents: d(20_000),
          stateAndLocalGeneralSalesTaxCents: d(25_000),
          mortgageInterestCents: d(22_000),
          realEstateTaxesCents: d(9_000),
          charitableCashCents: d(6_000),
        }),
      }),
    );
    expect(lineOf(salesElection, "4")).toBeUndefined();
    const y2023 = calculateReturn(
      draft("MT", 2023, {
        w2s: [w2("p", "primary", d(200_000))],
        scheduleA: scheduleA({ stateAndLocalTaxesCents: d(20_000), mortgageInterestCents: d(22_000) }),
      }),
    );
    expect(lineOf(y2023, "4")).toBeUndefined();
  });

  it("allows the partial pension exemption in 2022-2023, phases it out at twice excess AGI, and repeals it in 2024", () => {
    const single2023 = calculateReturn(
      draft("MT", 2023, { w2s: [w2("p", "primary", d(20_000))], form1099Rs: [pensionR("r", "primary", d(20_000))] }),
    );
    expect(lineOf(single2023, "34")).toBe(d(5_060));
    expect(single2023.state.taxableIncomeCents).toBe(d(26_440));
    const joint2023 = calculateReturn(
      draft("MT", 2023, { filingStatus: "mfj", form1099Rs: [pensionR("r1", "primary", d(20_000)), pensionR("r2", "spouse", d(20_000))] }),
    );
    expect(lineOf(joint2023, "34")).toBe(d(10_120));
    expect(joint2023.state.taxableIncomeCents).toBe(d(15_960));
    const phasedOut = calculateReturn(
      draft("MT", 2023, { w2s: [w2("p", "primary", d(60_000))], form1099Rs: [pensionR("r", "primary", d(20_000))] }),
    );
    expect(lineOf(phasedOut, "34")).toBeUndefined();
    const y2024 = calculateReturn(
      draft("MT", 2024, { w2s: [w2("p", "primary", d(20_000))], form1099Rs: [pensionR("r", "primary", d(20_000))] }),
    );
    expect(lineOf(y2024, "34")).toBeUndefined();
  });

  it("uses the indexed 65-and-older subtraction for each year and counts only the surviving spouse in a QSS return", () => {
    const senior2026 = calculateReturn(draft("MT", 2026, { primaryAge: 67, w2s: [w2("p", "primary", d(60_000))] }));
    expect(lineOf(senior2026, "6")).toBe(d(5_810));
    const qss = calculateReturn(
      draft("MT", 2025, {
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        primaryAge: 40,
        spouseAge: 67,
        w2s: [w2("p", "primary", d(60_000)), w2("s", "spouse", d(40_000))],
      }),
    );
    expect(qss.federal.agiCents).toBe(d(60_000));
    expect(lineOf(qss, "6")).toBeUndefined();
  });

  it("keeps the two-bracket rates and reduced long-term capital gains rates from 2024", () => {
    const lowGain = calculateReturn(
      draft("MT", 2025, {
        w2s: [w2("p", "primary", d(15_000))],
        capitalLots: [
          {
            id: "lot",
            source: "1099-b",
            broker: "Broker",
            description: "ETF",
            term: "long",
            proceedsCents: d(40_000),
            costBasisCents: d(20_000),
          },
        ],
      }),
    );
    const noGain = calculateReturn(draft("MT", 2025, { w2s: [w2("p", "primary", d(15_000))] }));
    expect(lowGain.state.totalTaxCents).toBeGreaterThan(noGain.state.totalTaxCents);
    expect(lowGain.state.totalTaxCents - noGain.state.totalTaxCents).toBeLessThan(d(900));
  });

  it("computes 2022-2023 Schedule III itemized deductions, uncapped property taxes, and federal tax caps", () => {
    const mtSevenBracketOracle = (taxYear: 2022 | 2023, taxableCents: number): number => {
      const edges =
        taxYear === 2022
          ? [330_000, 580_000, 890_000, 1_200_000, 1_540_000, 1_980_000]
          : [360_000, 630_000, 970_000, 1_300_000, 1_680_000, 2_160_000];
      const rates = [10_000n, 20_000n, 30_000n, 40_000n, 50_000n, 60_000n, 67_500n];
      let prev = 0;
      let totalMillionths = 0n;
      for (let i = 0; i < rates.length; i += 1) {
        const cap = edges[i] ?? Number.POSITIVE_INFINITY;
        const slice = Math.max(0, Math.min(taxableCents, cap) - prev);
        totalMillionths += BigInt(slice) * (rates[i] ?? 0n);
        if (taxableCents <= cap) break;
        prev = cap;
      }
      return Number((totalMillionths + 500_000n) / 1_000_000n);
    };
    const exemptionPerFiler: Record<2022 | 2023, number> = { 2022: d(2_710), 2023: d(2_960) };
    for (const taxYear of [2022, 2023] as const) {
      for (const filingStatus of ["single", "mfj"] as const) {
        runProperty({
          name: `MT ${taxYear} ${filingStatus} Schedule III`,
          runs: 12,
          baseSeed: 0x4d54_0000 + taxYear * 17 + filingStatus.charCodeAt(0),
          generate: (rng) => ({
            wagesCents: rng.cents(90_000, 220_000, false),
            mortgageCents: rng.cents(8_000, 22_000, false),
            realEstateCents: rng.cents(11_000, 18_000, false),
            stateTaxCents: rng.cents(4_000, 14_000, false),
            charityCents: rng.cents(1_000, 6_000, false),
          }),
          check: ({ wagesCents, mortgageCents, realEstateCents, stateTaxCents, charityCents }) => {
            const result = calculateReturn(
              draft("MT", taxYear, {
                filingStatus,
                w2s: [w2("p", "primary", wagesCents)],
                scheduleA: scheduleA({
                  stateAndLocalTaxesCents: stateTaxCents,
                  mortgageInterestCents: mortgageCents,
                  realEstateTaxesCents: realEstateCents,
                  charitableCashCents: charityCents,
                }),
              }),
            );
            const fedCapCents = filingStatus === "mfj" ? d(10_000) : d(5_000);
            const fedTaxDedCents = Math.min(fedCapCents, Math.max(0, result.federal.incomeTaxCents));
            const expectedItemizedCents = mortgageCents + realEstateCents + charityCents + fedTaxDedCents;
            const expectedExemptionCents = (filingStatus === "mfj" ? 2 : 1) * exemptionPerFiler[taxYear];
            const expectedTaxableCents = Math.max(0, wagesCents - expectedItemizedCents - expectedExemptionCents);
            const sdLine = result.state.lines.find((row) => row.line === "SD");
            expect(sdLine?.amountCents).toBe(expectedItemizedCents);
            expect(sdLine?.label).toContain("Montana itemized deductions");
            expect(result.state.taxableIncomeCents).toBe(expectedTaxableCents);
            expect(result.state.totalTaxCents).toBe(mtSevenBracketOracle(taxYear, expectedTaxableCents));
          },
        });
      }
    }
  });

  it("counts Schedule III line 18 disaster losses once and identifies unallocated subtotals", () => {
    for (const year of [2022, 2023] as const) {
      const wages = { w2s: [w2("p", "primary", d(150_000))] };
      const subtotal = calculateReturn(draft("MT", year, { ...wages, itemizedDeductionsCents: d(30_000) }));
      expect(subtotal.state.warnings.map((warning) => warning.code)).toContain("MT_SCHEDULE_III_BREAKDOWN_REVIEW");
      const expenses = scheduleA({ mortgageInterestCents: d(20_000), charitableCashCents: d(10_000) });
      expect(lineOf(calculateReturn(draft("MT", year, { ...wages, scheduleA: expenses })), "SD")).toBe(d(35_000));
      for (const loss of [8_000, 21_000]) {
        const base = { ...wages, qualifiedDisasterLossCents: d(loss) };
        const alone = calculateReturn(draft("MT", year, base));
        const detailed = calculateReturn(draft("MT", year, { ...base, scheduleA: scheduleA({ mortgageInterestCents: d(7_000) }) }));
        const lump = calculateReturn(draft("MT", year, { ...base, itemizedDeductionsCents: d(30_000) }));
        expect(lineOf(alone, "SD")).toBe(d(loss + 5_000));
        expect(lineOf(detailed, "SD")).toBe(d(loss + 12_000));
        expect(lineOf(lump, "SD")).toBe(lineOf(alone, "SD"));
        const code = "MT_SCHEDULE_III_BREAKDOWN_REVIEW";
        expect(lump.state.warnings.map((warning) => warning.code)).toContain(code);
        expect(detailed.state.warnings.map((warning) => warning.code)).not.toContain(code);
      }
    }
  });

  it("allows 2022-2023 Montana itemizing for federal standard-deduction filers, caps QSS and HoH at $5,000, and enforces MFS itemizing", () => {
    for (const taxYear of [2022, 2023] as const) {
      const fedStd = calculateReturn(
        draft("MT", taxYear, {
          w2s: [w2("p", "primary", d(60_000))],
          scheduleA: scheduleA({ mortgageInterestCents: d(6_000), realEstateTaxesCents: d(3_000) }),
        }),
      );
      expect(fedStd.federal.deductionUsed).toBe("standard");
      const fedStdCap = Math.min(d(5_000), fedStd.federal.incomeTaxCents);
      expect(lineOf(fedStd, "SD")).toBe(d(9_000) + fedStdCap);
      const qss = calculateReturn(
        draft("MT", taxYear, {
          filingStatus: "mfj",
          qualifyingSurvivingSpouse: true,
          w2s: [w2("p", "primary", d(150_000))],
          scheduleA: scheduleA({ mortgageInterestCents: d(15_000) }),
        }),
      );
      expect(lineOf(qss, "SD")).toBe(d(20_000));
      const hoh = calculateReturn(
        draft("MT", taxYear, {
          filingStatus: "hoh",
          w2s: [w2("p", "primary", d(150_000))],
          scheduleA: scheduleA({ mortgageInterestCents: d(15_000) }),
        }),
      );
      expect(lineOf(hoh, "SD")).toBe(d(20_000));
      const mfsForced = calculateReturn(
        draft("MT", taxYear, { filingStatus: "mfs", spouseItemizes: true, w2s: [w2("p", "primary", d(25_000))] }),
      );
      const mfsLine = mfsForced.state.lines.find((row) => row.line === "SD");
      expect(mfsLine?.label).toBe("Montana itemized deductions (Married filing separately)");
      expect(mfsLine?.amountCents).toBe(Math.min(d(5_000), mfsForced.federal.incomeTaxCents));
      expect(mfsLine?.amountCents ?? 0).toBeLessThan(d(5_000));
    }
  });
});

describe("VT statutory rules", () => {
  it("charges the self-employed child care contribution at half strength in 2024 and full strength from 2025", () => {
    const selfEmployed = (taxYear: TaxYear) =>
      calculateReturn(draft("VT", taxYear, { scheduleCNetProfitCents: d(95_000), scheduleCOwner: "primary" }));
    expect(lineOf(selfEmployed(2023), "21")).toBeUndefined();
    expect(lineOf(selfEmployed(2024), "21")).toBe(4_825);
    expect(lineOf(selfEmployed(2025), "21")).toBe(9_651);
    expect(lineOf(selfEmployed(2026), "21")).toBe(9_651);
  });

  it("applies the child care contribution to spouse 1099-NEC profit without double counting it", () => {
    const result = calculateReturn(
      draft("VT", 2025, {
        filingStatus: "mfj",
        w2s: [w2("p", "primary", d(50_000))],
        form1099Necs: [{ id: "n", payer: "Client", owner: "spouse", box1NonemployeeCompensationCents: d(95_000), box4FedWithheldCents: 0 }],
      }),
    );
    expect(lineOf(result, "21")).toBe(9_651);
  });

  it("matches 100% of the federal EITC for childless workers from 2025 and 38% with qualifying children", () => {
    const eicInput = (qualifyingChildrenCount: number) => ({
      qualifyingChildrenCount,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
    });
    const childless2025 = calculateReturn(
      draft("VT", 2025, { primaryAge: 40, w2s: [w2("p", "primary", d(15_000))], earnedIncomeCredit: eicInput(0) }),
    );
    expect(childless2025.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    expect(childless2025.state.refundCents).toBe(24_525);
    expect(childless2025.state.refundCents + 6_868).toBe(childless2025.federal.earnedIncomeCreditCents);
    const childless2024 = calculateReturn(
      draft("VT", 2024, { primaryAge: 40, w2s: [w2("p", "primary", d(15_000))], earnedIncomeCredit: eicInput(0) }),
    );
    expect(childless2024.state.refundCents).toBe(2_065);
    expect(childless2024.state.refundCents).toBeLessThan(childless2024.federal.earnedIncomeCreditCents);
  });

  it("bases the Vermont child and dependent care credit on the capped federal credit allowed", () => {
    const result = calculateReturn(
      draft("VT", 2025, {
        filingStatus: "hoh",
        w2s: [w2("p", "primary", d(28_000))],
        dependentCareExpensesCents: d(4_000),
        dependentCareQualifyingPersons: 2,
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(6), childDep(10)] },
        earnedIncomeCredit: {
          qualifyingChildrenCount: 2,
          meetsAgeAndResidencyRules: true,
          allRequiredSsnsValidForEmployment: true,
          mfsSeparatedSpouseException: false,
        },
      }),
    );
    expect(result.federal.childAndDependentCareCreditCents).toBe(d(437.5));
    expect(result.state.refundCents).toBe(363_885);
  });

  it("exempts Social Security in full at the 2025 thresholds and not at all above the phaseout top", () => {
    const ssa = [{ box5NetBenefitsCents: d(28_000), recipient: "primary" as const }];
    const full = calculateReturn(draft("VT", 2025, { w2s: [w2("p", "primary", d(36_200))], ssa1099s: ssa }));
    expect(lineOf(full, "1")).toBe(d(36_200));
    const none = calculateReturn(draft("VT", 2025, { w2s: [w2("p", "primary", d(45_000))], ssa1099s: ssa }));
    expect(lineOf(none, "1")).toBe(none.federal.agiCents);
    const partial = calculateReturn(draft("VT", 2025, { w2s: [w2("p", "primary", d(40_000))], ssa1099s: ssa }));
    const partialVtAgi = lineOf(partial, "1") ?? 0;
    expect(partialVtAgi).toBeGreaterThan(d(40_000));
    expect(partialVtAgi).toBeLessThan(partial.federal.agiCents);
  });
});

describe("WV statutory rules", () => {
  it("excludes low-income earned income up to the AGI limit and stops at the limit", () => {
    const wages = calculateReturn(draft("WV", 2025, { w2s: [w2("p", "primary", d(9_000))] }));
    expect(lineOf(wages, "5")).toBe(d(9_000));
    expect(wages.state.taxableIncomeCents).toBe(0);
    const selfEmployed = calculateReturn(draft("WV", 2025, { scheduleCNetProfitCents: d(9_000), scheduleCOwner: "primary" }));
    expect(lineOf(selfEmployed, "5")).toBe(selfEmployed.federal.agiCents);
    const mfsEligible = calculateReturn(draft("WV", 2025, { filingStatus: "mfs", w2s: [w2("p", "primary", d(4_500))] }));
    expect(lineOf(mfsEligible, "5")).toBe(d(4_500));
    const mfsIneligible = calculateReturn(draft("WV", 2025, { filingStatus: "mfs", w2s: [w2("p", "primary", d(5_500))] }));
    expect(lineOf(mfsIneligible, "5")).toBeUndefined();
    expect(mfsIneligible.state.taxableIncomeCents).toBe(d(3_500));
    const pensionOnly = calculateReturn(draft("WV", 2025, { form1099Rs: [pensionR("r", "primary", d(9_000))] }));
    expect(lineOf(pensionOnly, "5")).toBeUndefined();
  });

  it("computes the family tax credit on the pre-credit tax after the child care credit", () => {
    const result = calculateReturn(
      draft("WV", 2025, {
        filingStatus: "single",
        w2s: [w2("p", "primary", d(28_000))],
        dependentCareExpensesCents: d(4_000),
        dependentCareQualifyingPersons: 2,
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(6), childDep(10)] },
      }),
    );
    expect(lineOf(result, "9")).toBe(d(560));
    expect(lineOf(result, "10")).toBe(d(17.2));
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("grants the $8,000 senior modification per senior spouse net of that spouse's Social Security modification", () => {
    const result = calculateReturn(
      draft("WV", 2025, {
        filingStatus: "mfj",
        primaryAge: 67,
        spouseAge: 67,
        w2s: [w2("p", "primary", d(30_000)), w2("s", "spouse", d(30_000))],
        ssa1099s: [{ box5NetBenefitsCents: d(28_000), recipient: "primary" }],
      }),
    );
    expect(lineOf(result, "3s")).toBe(d(23_800));
    expect(lineOf(result, "M")).toBe(d(8_000));
    const partial = calculateReturn(
      draft("WV", 2025, {
        primaryAge: 68,
        w2s: [w2("p", "primary", d(20_000))],
        ssa1099s: [{ box5NetBenefitsCents: d(20_000), recipient: "primary" }],
      }),
    );
    expect(lineOf(partial, "M")).toBe(d(5_500));
  });

  it("phases in the above-threshold Social Security exemption at 35% in 2024, 65% in 2025, and 100% in 2026", () => {
    const wages = [w2("p", "primary", d(60_000))];
    const ssa = [{ box5NetBenefitsCents: d(20_000), recipient: "primary" as const }];
    const y2022 = calculateReturn(draft("WV", 2022, { w2s: wages, ssa1099s: ssa }));
    const y2024 = calculateReturn(draft("WV", 2024, { w2s: wages, ssa1099s: ssa }));
    const y2025 = calculateReturn(draft("WV", 2025, { w2s: wages, ssa1099s: ssa }));
    const y2026 = calculateReturn(draft("WV", 2026, { w2s: wages, ssa1099s: ssa }));
    expect(lineOf(y2022, "3s")).toBeUndefined();
    expect(lineOf(y2024, "3s")).toBe(595_000);
    expect(lineOf(y2025, "3s")).toBe(1_105_000);
    expect(lineOf(y2026, "3s")).toBe(1_700_000);
  });

  it("never lets the family tax credit percentage or amount go negative at high income", () => {
    runProperty({
      name: "WV FTC bounds",
      runs: 10,
      baseSeed: 0x5756_4654,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), wagesCents: rng.cents(30_000, 80_000, false) }),
      check: ({ taxYear, wagesCents }) => {
        const result = calculateReturn(draft("WV", taxYear, { w2s: [w2("p", "primary", wagesCents)] }));
        expect(result.state.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(lineOf(result, "10") ?? 0).toBeGreaterThanOrEqual(0);
      },
    });
  });
});

describe("ND statutory rules", () => {
  it("allows the marriage penalty credit only above both indexed thresholds and caps it by year", () => {
    const dual = calculateReturn(
      draft("ND", 2025, { filingStatus: "mfj", w2s: [w2("p", "primary", d(100_000)), w2("s", "spouse", d(60_000))] }),
    );
    expect(lineOf(dual, "22")).toBe(22_913);
    const lesserTooLow = calculateReturn(
      draft("ND", 2025, { filingStatus: "mfj", w2s: [w2("p", "primary", d(120_000)), w2("s", "spouse", d(40_000))] }),
    );
    expect(lineOf(lesserTooLow, "22")).toBeUndefined();
    expect(lesserTooLow.state.totalTaxCents).toBe(d(926.74));
    const taxableTooLow = calculateReturn(
      draft("ND", 2025, { filingStatus: "mfj", w2s: [w2("p", "primary", d(50_000)), w2("s", "spouse", d(50_000))] }),
    );
    expect(lineOf(taxableTooLow, "22")).toBeUndefined();
    const capped2022 = calculateReturn(
      draft("ND", 2022, { filingStatus: "mfj", w2s: [w2("p", "primary", d(200_000)), w2("s", "spouse", d(100_000))] }),
    );
    expect(lineOf(capped2022, "22")).toBe(d(208));
  });

  it("counts taxable pensions as spouse qualified income and denies the credit to a qualifying surviving spouse", () => {
    const pensionSpouse = calculateReturn(
      draft("ND", 2025, { filingStatus: "mfj", w2s: [w2("p", "primary", d(100_000))], form1099Rs: [pensionR("r", "spouse", d(60_000))] }),
    );
    expect(lineOf(pensionSpouse, "22")).toBe(22_913);
    const qss = calculateReturn(
      draft("ND", 2025, {
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        w2s: [w2("p", "primary", d(100_000)), w2("s", "spouse", d(60_000))],
      }),
    );
    expect(lineOf(qss, "22")).toBeUndefined();
  });

  it("keeps the 2022 tax relief credit and full Social Security subtraction", () => {
    const relief = calculateReturn(draft("ND", 2022, { w2s: [w2("p", "primary", d(20_000))] }));
    expect(lineOf(relief, "20")).toBe(7_755);
    expect(relief.state.totalTaxCents).toBe(0);
    const senior = calculateReturn(
      draft("ND", 2025, {
        primaryAge: 67,
        w2s: [w2("p", "primary", d(30_000))],
        ssa1099s: [{ box5NetBenefitsCents: d(28_000), recipient: "primary" }],
      }),
    );
    expect(senior.state.taxableIncomeCents).toBe(
      Math.max(0, senior.federal.taxableIncomeCents - (senior.federal.socialSecurityTaxableCents ?? 0)),
    );
  });

  it("never exceeds the yearly marriage penalty cap for dual-earner joint returns", () => {
    const caps: Record<TaxYear, number> = { 2022: d(208), 2023: d(287), 2024: d(303), 2025: d(312), 2026: d(319) };
    runProperty({
      name: "ND MPC cap",
      runs: 12,
      baseSeed: 0x4e44_4d50,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        primaryWagesCents: rng.cents(60_000, 180_000, false),
        spouseWagesCents: rng.cents(20_000, 120_000, false),
      }),
      check: ({ taxYear, primaryWagesCents, spouseWagesCents }) => {
        const result = calculateReturn(
          draft("ND", taxYear, { filingStatus: "mfj", w2s: [w2("p", "primary", primaryWagesCents), w2("s", "spouse", spouseWagesCents)] }),
        );
        expect(lineOf(result, "22") ?? 0).toBeLessThanOrEqual(caps[taxYear]);
        expect(result.state.totalTaxCents).toBeGreaterThanOrEqual(0);
      },
    });
  });
});
