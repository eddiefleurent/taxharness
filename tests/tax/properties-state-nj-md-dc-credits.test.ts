import { describe, expect, it } from "vitest";
import { MD_502_FIELDS, mapMd502Fields } from "../../src/export/states/co-az-md-in-field-maps.js";
import type { MdCounty, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/index.js";
import { runProperty } from "../helpers/property-harness.js";

function wageDraft(
  state: FilingStateCode,
  taxYear: TaxYear,
  filingStatus: TaxReturnInputDraft["filingStatus"],
  wagesCents: number,
  childAge?: number,
  withEic = false,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode: "wholeDollar",
    w2s: [
      { id: "w", owner: "primary", employer: "Co", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
    ],
    ...(childAge !== undefined
      ? {
          federalDependentCredits: {
            primaryTin: "work_ssn" as const,
            specialSituations: false,
            dependents: [{ age: childAge, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
          },
        }
      : {}),
    ...(withEic
      ? { earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true } }
      : {}),
  };
}

const lineAmount = (lines: readonly { line: string; amountCents: number }[], line: string) =>
  lines.find((row) => row.line === line)?.amountCents ?? 0;

describe("NJ part-year EITC and Child Tax Credit (2026-12-10 audit P1-7)", () => {
  it("prorates the NJ EITC by resident months for a 6-month part-year resident (40% x $4,089 x 6/12 = $818)", () => {
    const base = wageDraft("NJ", 2025, "hoh", 1_200_000, 6, true);
    const result = calculateReturn({
      ...base,
      partYearStates: [{ state: "NJ", residency: "part_year", residentMonths: 6, stateSourceIncomeCents: 1_200_000 }],
    });
    expect(result.federal.earnedIncomeCreditCents).toBe(408_900);
    const row = result.stateReturns![0]!;
    expect(row.formName).toBe("Form NJ-1040 (Part-Year)");
    expect(lineAmount(row.lines, "58")).toBe(81_800);
    expect(row.refundCents).toBe(81_800);
  });

  it("grants no NJ EITC or Child Tax Credit to a nonresident", () => {
    const base = wageDraft("NJ", 2025, "hoh", 1_200_000, 3, true);
    const row = calculateReturn({ ...base, partYearStates: [{ state: "NJ", residency: "nonresident", stateSourceIncomeCents: 1_200_000 }] })
      .stateReturns![0]!;
    expect(row.formName).toBe("Form NJ-1040NR");
    expect(row.refundableCreditsCents ?? 0).toBe(0);
    expect(lineAmount(row.lines, "58")).toBe(0);
    expect(row.refundCents).toBe(0);
  });

  it("grants the full-year $1,000 NJ Child Tax Credit for a 3-year-old at $25,000 wages (refund $676 after $324 tax)", () => {
    const result = calculateReturn(wageDraft("NJ", 2025, "hoh", 2_500_000, 3));
    expect(result.state.formName).toBe("Form NJ-1040");
    expect(lineAmount(result.state.lines, "65")).toBe(100_000);
    expect(lineAmount(result.state.lines, "43")).toBe(32_400);
    expect(result.state.totalTaxCents).toBe(0);
    expect(result.state.refundCents).toBe(67_600);
  });

  it("prorates the NJ Child Tax Credit by resident months for a part-year resident ($1,000 x 6/12 = $500)", () => {
    const result = calculateReturn({
      ...wageDraft("NJ", 2025, "hoh", 2_500_000, 3),
      partYearStates: [{ state: "NJ", residency: "part_year", residentMonths: 6, stateSourceIncomeCents: 1_250_000 }],
    });
    const row = result.stateReturns![0]!;
    expect(lineAmount(row.lines, "65")).toBe(50_000);
    expect(row.totalTaxCents).toBe(lineAmount(row.lines, "43"));
    expect(row.refundableCreditsCents).toBe(50_000);
    expect(row.refundCents + lineAmount(row.lines, "43")).toBe(50_000);
  });

  it("denies the NJ Child Tax Credit to a child age 6 and above the $80,000 taxable-income tier", () => {
    const older = calculateReturn(wageDraft("NJ", 2025, "hoh", 2_500_000, 6));
    expect(lineAmount(older.state.lines, "65")).toBe(0);
    const highIncome = calculateReturn(wageDraft("NJ", 2025, "hoh", 10_000_000, 3));
    expect(lineAmount(highIncome.state.lines, "65")).toBe(0);
  });

  it("NJ EITC/CTC part-year amounts never exceed the full-year amounts and are $0 for nonresidents (property)", () => {
    runProperty({
      name: "NJ residency-monotone credits",
      runs: 24,
      baseSeed: 0x4e4a_0007,
      generate: (rng) => ({ months: rng.int(1, 12), age: rng.int(0, 10), wagesCents: rng.int(12_000, 30_000) * 100, withEic: rng.bool() }),
      check: ({ months, age, wagesCents, withEic }) => {
        const base = wageDraft("NJ", 2025, "hoh", wagesCents, age, withEic);
        const full = calculateReturn(base).state;
        const partYear = calculateReturn({
          ...base,
          partYearStates: [{ state: "NJ", residency: "part_year", residentMonths: months, stateSourceIncomeCents: wagesCents }],
        }).stateReturns![0]!;
        const nonresident = calculateReturn({
          ...base,
          partYearStates: [{ state: "NJ", residency: "nonresident", stateSourceIncomeCents: wagesCents }],
        }).stateReturns![0]!;
        expect(lineAmount(partYear.lines, "58")).toBeLessThanOrEqual(lineAmount(full.lines, "58"));
        expect(lineAmount(partYear.lines, "65")).toBeLessThanOrEqual(lineAmount(full.lines, "65"));
        if (age > 5) expect(lineAmount(partYear.lines, "65")).toBe(0);
        if (withEic && months === 12) expect(lineAmount(partYear.lines, "58")).toBe(lineAmount(full.lines, "58"));
        expect(nonresident.lines.some((l) => l.label.includes("earned income tax credit"))).toBe(false);
        expect(nonresident.refundableCreditsCents ?? 0).toBe(0);
      },
    });
  });

  it("preserves pre-refundable-credit NJ tax as the Schedule NJ-COJ cap when resident wages were also taxed by NY", () => {
    const result = calculateReturn({
      ...wageDraft("NJ", 2025, "hoh", 2_500_000, 3),
      partYearStates: [
        {
          state: "NJ",
          residency: "part_year",
          residentMonths: 6,
          stateSourceIncomeCents: 1_250_000,
          doubleTaxedIncomeCents: 1_250_000,
          actualOtherStateTaxPaidCents: 20_000,
        },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 1_250_000 },
      ],
    });
    const row = result.stateReturns!.find((r) => r.code === "NJ")!;
    expect(row.apportionedTaxBeforeCreditsCents).toBe(lineAmount(row.lines, "43"));
    expect(row.apportionedTaxBeforeCreditsCents).toBeGreaterThan(0);
    expect(row.otherStateTaxCreditCents).toBe(row.apportionedTaxBeforeCreditsCents);
    expect(row.refundableCreditsCents).toBe(50_000);
    expect(row.totalTaxCents).toBe(0);
  });

  it("selects the NJ CTC tier from full-year NJ taxable income ($82,500 > $80,000 tier => $0, not $500)", () => {
    const result = calculateReturn({
      ...wageDraft("NJ", 2025, "hoh", 8_500_000, 3),
      partYearStates: [{ state: "NJ", residency: "part_year", residentMonths: 6, stateSourceIncomeCents: 2_500_000 }],
    });
    const row = result.stateReturns![0]!;
    expect(lineAmount(row.lines, "65")).toBe(0);
    expect(row.refundableCreditsCents ?? 0).toBe(0);
  });

  it("counts calendar months with at least 15 resident days (Jan 1-Jun 30, 2025 = 6 months => $818 NJ EITC)", () => {
    const result = calculateReturn({
      ...wageDraft("NJ", 2025, "hoh", 1_200_000, 6, true),
      partYearStates: [
        { state: "NJ", residency: "part_year", apportionmentRatio: 181 / 365, startDate: "2025-01-01", endDate: "2025-06-30" },
      ],
    });
    const row = result.stateReturns![0]!;
    expect(lineAmount(row.lines, "58")).toBe(81_800);
    expect(row.refundCents).toBe(81_800);
  });

  it("counts 0 qualifying months for Jan 18–Feb 14 (14 days in each month < 15) => $0 NJ EITC/CTC", () => {
    const result = calculateReturn({
      ...wageDraft("NJ", 2025, "hoh", 1_200_000, 3, true),
      partYearStates: [
        { state: "NJ", residency: "part_year", startDate: "2025-01-18", endDate: "2025-02-14", stateSourceIncomeCents: 100_000 },
      ],
    });
    const row = result.stateReturns![0]!;
    expect(lineAmount(row.lines, "58")).toBe(0);
    expect(lineAmount(row.lines, "65")).toBe(0);
    expect(row.refundableCreditsCents ?? 0).toBe(0);
    expect(row.warnings.some((w) => w.code === "NJ_PART_YEAR_MONTHS_ESTIMATED")).toBe(false);
  });

  it("warns when NJ part-year months are estimated from resident days instead of dates/months", () => {
    const result = calculateReturn({
      ...wageDraft("NJ", 2025, "hoh", 1_200_000, 3, true),
      partYearStates: [{ state: "NJ", residency: "part_year", residentDays: 28, stateSourceIncomeCents: 100_000 }],
    });
    const row = result.stateReturns![0]!;
    expect(row.warnings.some((w) => w.code === "NJ_PART_YEAR_MONTHS_ESTIMATED")).toBe(true);
    expect(row.warnings.some((w) => w.code === "NJ_PART_YEAR_MONTHS_ESTIMATED" && w.message.includes("15 resident days"))).toBe(true);
    expect(lineAmount(row.lines, "58")).toBeGreaterThan(0);
  });

  it("reports full-year NJ estimated payments on line 57", () => {
    const result = calculateReturn({ ...wageDraft("NJ", 2025, "single", 2_500_000), stateEstimatedPaymentsCents: { NJ: 10_000 } });
    expect(lineAmount(result.state.lines, "57")).toBe(10_000);
  });

  it("grants no NJ CTC when the dependent age is unknown (no explicit age or birthYear)", () => {
    const result = calculateReturn({
      ...wageDraft("NJ", 2025, "hoh", 2_500_000),
      federalDependentCredits: {
        primaryTin: "work_ssn" as const,
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
      },
    });
    expect(lineAmount(result.state.lines, "65")).toBe(0);
    expect(lineAmount(result.state.lines, "43")).toBe(32_400);
  });
});

describe("MD part-year residents file Form 502 with prorated EIC (2026-12-10 audit P1-9)", () => {
  it("routes a part-year EIC filer to Form 502 with a $920 prorated refundable EIC (45% x $4,089 x 0.5)", () => {
    const base = wageDraft("MD", 2025, "hoh", 1_200_000, 3, true);
    const result = calculateReturn({ ...base, partYearStates: [{ state: "MD", residency: "part_year", stateSourceIncomeCents: 600_000 }] });
    expect(result.federal.earnedIncomeCreditCents).toBe(408_900);
    const row = result.stateReturns![0]!;
    expect(row.formName).toBe("Form 502");
    expect(lineAmount(row.lines, "44")).toBe(92_000);
    expect(lineAmount(row.lines, "22")).toBe(0);
    expect(lineAmount(row.lines, "45")).toBe(50_000);
    expect(row.refundableCreditsCents).toBe(142_000);
    expect(row.totalTaxCents).toBe(0);
    expect(row.refundCents).toBe(142_000);
  });

  it("keeps nonresidents on Form 505 with no MD EIC, and full-year residents on Form 502", () => {
    const base = wageDraft("MD", 2025, "hoh", 1_200_000, 3, true);
    const nonresident = calculateReturn({
      ...base,
      partYearStates: [{ state: "MD", residency: "nonresident", stateSourceIncomeCents: 600_000 }],
    }).stateReturns![0]!;
    expect(nonresident.formName).toBe("Form 505");
    expect(nonresident.refundableCreditsCents ?? 0).toBe(0);
    expect(nonresident.refundCents).toBe(0);
    expect(calculateReturn(base).state.formName).toBe("Form 502");
  });

  it("MD part-year EIC at ratio 1 has the same net balance as the full-year resident (property)", () => {
    runProperty({
      name: "MD part-year Form 502 endpoints",
      runs: 16,
      baseSeed: 0x4d44_0009,
      generate: (rng) => ({ wagesCents: rng.int(8_000, 20_000) * 100, bp: rng.int(1, 10_000) }),
      check: ({ wagesCents, bp }) => {
        const base = wageDraft("MD", 2025, "hoh", wagesCents, 3, true);
        const sourceCents = Math.round((wagesCents * bp) / 10_000);
        const partYear = calculateReturn({
          ...base,
          partYearStates: [{ state: "MD", residency: "part_year", stateSourceIncomeCents: sourceCents }],
        }).stateReturns![0]!;
        expect(partYear.formName).toBe("Form 502");
        expect(partYear.refundableCreditsCents ?? 0).toBeGreaterThanOrEqual(0);
        expect(partYear.refundCents).toBeGreaterThanOrEqual(0);
        const full = calculateReturn({ ...base, partYearStates: [{ state: "MD", residency: "part_year", apportionmentRatio: 1 }] })
          .stateReturns![0]!;
        const resident = calculateReturn(base).state;
        expect(full.formName).toBe("Form 502");
        expect(full.refundCents - full.amountOwedCents).toBe(resident.refundCents - resident.amountOwedCents);
      },
    });
  });

  it("computes Form 502 line 21 directly from part-year MD taxable income ($26,725 => $1,217, not the Form 505 ratio $1,244)", () => {
    const result = calculateReturn({
      ...wageDraft("MD", 2025, "single", 6_000_000),
      partYearStates: [{ state: "MD", residency: "part_year", stateSourceIncomeCents: 3_000_000 }],
    });
    const row = result.stateReturns![0]!;
    expect(row.taxableIncomeCents).toBe(2_672_500);
    expect(lineAmount(row.lines, "21")).toBe(121_700);
    expect(row.totalTaxCents).toBe(121_700);
  });

  it("does not prorate the MD senior credit on a part-year return (full $1,000 against part-year tax)", () => {
    const result = calculateReturn({
      ...wageDraft("MD", 2025, "single", 6_000_000),
      obbbDeductions: {
        primaryAge65OrOlder: true,
        spouseAge65OrOlder: false,
        qualifiedTipsCents: 0,
        qualifiedOvertimeCents: 0,
        qualifiedAutoLoanInterestCents: 0,
        nonItemizerCharitableCashCents: 0,
      },
      partYearStates: [{ state: "MD", residency: "part_year", stateSourceIncomeCents: 3_000_000 }],
    });
    const row = result.stateReturns![0]!;
    expect(row.totalTaxCents).toBe(lineAmount(row.lines, "21") - 100_000);
  });

  it("uses federal AGI as the MD Worksheet 26A denominator when state-source income is supplied", () => {
    const result = calculateReturn({
      ...wageDraft("MD", 2025, "hoh", 1_200_000, 3, true),
      form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 0, box3UsTreasuryInterestCents: 100_000 }],
      partYearStates: [{ state: "MD", residency: "part_year", stateSourceIncomeCents: 600_000 }],
    });
    expect(result.federal.earnedIncomeCreditCents).toBe(408_900);
    const row = result.stateReturns![0]!;
    expect(lineAmount(row.lines, "16")).toBe(600_000);
    expect(lineAmount(row.lines, "44")).toBe(84_900);
  });

  it("Worksheet 18A/21A: $1,000 prorated EIC against $200 line-21 tax => line 22 $500, line 44 $250", () => {
    const result = calculateReturn({
      ...wageDraft("MD", 2025, "single", 2_850_000, 5, true),
      partYearStates: [{ state: "MD", residency: "part_year", stateSourceIncomeCents: 813_000 }],
    });
    const row = result.stateReturns![0]!;
    expect(lineAmount(row.lines, "21")).toBe(20_000);
    expect(lineAmount(row.lines, "22")).toBe(50_000);
    expect(lineAmount(row.lines, "44")).toBe(25_000);
    expect(lineAmount(row.lines, "27")).toBe(0);
    expect(row.refundableCreditsCents).toBe(25_000);
    expect(row.refundCents).toBe(25_000);
  });

  it("childless EIC: 2025 unmarried is uncapped 100% (line 22 + excess on line 44); the $530 cap applies only in 2022", () => {
    const childless = (taxYear: TaxYear, filingStatus: TaxReturnInputDraft["filingStatus"], wagesCents: number) =>
      calculateReturn({
        taxYear,
        filingStatus,
        state: "MD",
        roundingMode: "wholeDollar",
        w2s: [
          {
            id: "w",
            owner: "primary",
            employer: "Co",
            state: "MD",
            box1WagesCents: wagesCents,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        earnedIncomeCredit: { qualifyingChildrenCount: 0, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      });
    const in2025 = childless(2025, "single", 900_000);
    const fedEic2025 = in2025.federal.earnedIncomeCreditCents ?? 0;
    expect(fedEic2025).toBeGreaterThan(53_000);
    expect(lineAmount(in2025.state.lines, "22")).toBe(fedEic2025);
    expect(lineAmount(in2025.state.lines, "44")).toBe(fedEic2025 - lineAmount(in2025.state.lines, "21"));
    expect(in2025.state.totalTaxCents).toBe(0);
    const in2022 = childless(2022, "single", 900_000);
    const fedEic2022 = in2022.federal.earnedIncomeCreditCents ?? 0;
    expect(lineAmount(in2022.state.lines, "22")).toBe(Math.min(53_000, fedEic2022));
    const married = childless(2025, "mfj", 1_700_000);
    const fedEicMarried = married.federal.earnedIncomeCreditCents ?? 0;
    expect(lineAmount(married.state.lines, "22")).toBe(Math.round((fedEicMarried * 50) / 100 / 100) * 100);
    expect(lineAmount(married.state.lines, "44")).toBe(
      Math.max(0, Math.round((fedEicMarried * 45) / 100 / 100) * 100 - lineAmount(married.state.lines, "21")),
    );
  });

  it("Worksheet 26A factor 30,000/80,000 = 0.375 prorates deductions, exemptions, and EIC (not the 0.500 source/full-MD-AGI ratio)", () => {
    const result = calculateReturn({
      ...wageDraft("MD", 2025, "single", 6_000_000),
      form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 0, box3UsTreasuryInterestCents: 2_000_000 }],
      partYearStates: [{ state: "MD", residency: "part_year", stateSourceIncomeCents: 3_000_000 }],
    });
    expect(result.federal.agiCents).toBe(8_000_000);
    const row = result.stateReturns![0]!;
    expect(lineAmount(row.lines, "16")).toBe(3_000_000);
    expect(lineAmount(row.lines, "17")).toBe(125_600);
    expect(lineAmount(row.lines, "19")).toBe(120_000);
    expect(lineAmount(row.lines, "20")).toBe(2_754_400);
    expect(lineAmount(row.lines, "44")).toBe(0);
  });

  it("uses allowed federal CDCC for Form 502CR Part B and yields $0 MD CDCC when federal tax is $0", () => {
    const mfjZeroFedTax: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "MD",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Co A",
          state: "MD",
          box1WagesCents: 1_500_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
        {
          id: "w2",
          owner: "spouse",
          employer: "Co B",
          state: "MD",
          box1WagesCents: 1_500_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [
          { age: 8, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
      },
      dependentCareExpensesCents: 600_000,
      dependentCareQualifyingPersons: 2,
    };
    const fullYear = calculateReturn(mfjZeroFedTax);
    expect(fullYear.federal.totalTaxCents).toBe(0);
    expect(fullYear.federal.childAndDependentCareCreditCents).toBe(0);
    expect(fullYear.federal.form2441?.tentativeCreditCents).toBe(162_000);
    const mdStateTax = lineAmount(fullYear.state.lines, "21");
    expect(mdStateTax).toBe(10_500);
    expect(fullYear.state.totalTaxCents).toBe(mdStateTax);

    const partYear = calculateReturn({
      ...mfjZeroFedTax,
      partYearStates: [{ state: "MD", residency: "part_year", stateSourceIncomeCents: 1_500_000 }],
    }).stateReturns![0]!;
    expect(partYear.formName).toBe("Form 502");
    expect(partYear.refundableCreditsCents ?? 0).toBe(0);
    expect(partYear.totalTaxCents).toBe(mdStateTax);

    const maxRefundHoh = calculateReturn({
      ...wageDraft("MD", 2025, "hoh", 1_500_000),
      federalDependentCredits: mfjZeroFedTax.federalDependentCredits,
      dependentCareExpensesCents: 600_000,
      dependentCareQualifyingPersons: 2,
    });
    expect(maxRefundHoh.federal.totalTaxCents).toBe(0);
    expect(maxRefundHoh.federal.form2441?.tentativeCreditCents).toBe(210_000);
    expect(maxRefundHoh.state.totalTaxCents).toBe(0);
    expect(maxRefundHoh.state.refundCents).toBe(0);
  });

  it("applies prorated Form 502 Line 29 local EITC and emits Line 33 for part-year residents", () => {
    const input: TaxReturnInputDraft = {
      ...wageDraft("MD", 2025, "hoh", 3_000_000, 8, true),
      mdCounty: "Montgomery",
      partYearStates: [
        { state: "MD", residency: "part_year", startDate: "2025-07-01", endDate: "2025-12-31", stateSourceIncomeCents: 1_500_000 },
      ],
    };
    const result = calculateReturn(input);
    const row = result.stateReturns![0]!;
    const fedEic = result.federal.earnedIncomeCreditCents ?? 0;
    const proratedFedEic = Math.round((fedEic * 0.5) / 100) * 100;
    const grossLocal = lineAmount(row.lines, "28");
    const expectedLocalEitc = Math.min(grossLocal, Math.round((proratedFedEic * 0.32) / 100) * 100);
    expect(grossLocal).toBeGreaterThan(0);
    expect(expectedLocalEitc).toBeGreaterThan(0);
    expect(lineAmount(row.lines, "29")).toBe(expectedLocalEitc);
    expect(lineAmount(row.lines, "30")).toBe(0);
    expect(lineAmount(row.lines, "33")).toBe(grossLocal - expectedLocalEitc);
    expect(row.localTaxCents).toBe(grossLocal - expectedLocalEitc);
    expect(row.totalTaxCents).toBe(lineAmount(row.lines, "27") + (grossLocal - expectedLocalEitc));

    const mapped = mapMd502Fields(input, row, result, input.partYearStates![0]);
    expect(mapped.text[MD_502_FIELDS.localEitc]).toBe(String(expectedLocalEitc / 100));
    expect(mapped.text[MD_502_FIELDS.localAfterCredits]).toBe(String((grossLocal - expectedLocalEitc) / 100));
  });

  it("tests part-year Line 30 local poverty-level credit against full-year income and prorates by Worksheet 26A", () => {
    const eligible = calculateReturn({
      ...wageDraft("MD", 2025, "single", 800_000),
      mdCounty: "Montgomery",
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 700_000, box3UsTreasuryInterestCents: 0 }],
      partYearStates: [{ state: "MD", residency: "part_year", stateSourceIncomeCents: 750_000 }],
    }).stateReturns![0]!;
    const grossLocal = lineAmount(eligible.lines, "28");
    const expectedPoverty = Math.min(grossLocal, Math.round((Math.round((800_000 * 0.032) / 100) * 100 * 0.5) / 100) * 100);
    expect(grossLocal).toBe(13_500);
    expect(expectedPoverty).toBe(12_800);
    expect(lineAmount(eligible.lines, "29")).toBe(0);
    expect(lineAmount(eligible.lines, "30")).toBe(expectedPoverty);
    expect(lineAmount(eligible.lines, "33")).toBe(grossLocal - expectedPoverty);
    expect(eligible.localTaxCents).toBe(grossLocal - expectedPoverty);
    expect(eligible.totalTaxCents).toBe(lineAmount(eligible.lines, "27") + (grossLocal - expectedPoverty));

    const ineligible = calculateReturn({
      ...wageDraft("MD", 2025, "single", 2_400_000),
      mdCounty: "Montgomery",
      partYearStates: [{ state: "MD", residency: "part_year", stateSourceIncomeCents: 1_200_000 }],
    }).stateReturns![0]!;
    expect(lineAmount(ineligible.lines, "28")).toBeGreaterThan(0);
    expect(lineAmount(ineligible.lines, "30")).toBe(0);
    expect(ineligible.localTaxCents).toBe(lineAmount(ineligible.lines, "28"));
  });

  it("matches full-year resident local credits and net tax when mdCounty is set and ratio is 1 (property)", () => {
    const counties: readonly MdCounty[] = ["Montgomery", "Worcester", "Frederick", "Anne Arundel"];
    runProperty({
      name: "MD part-year ratio-1 local credit parity",
      runs: 24,
      baseSeed: 0x4d44_0029,
      generate: (rng) => ({
        wagesCents: rng.int(10_000, 36_000) * 100,
        county: counties[rng.int(0, counties.length - 1)]!,
        withEic: rng.bool(),
      }),
      check: ({ wagesCents, county, withEic }) => {
        const base: TaxReturnInputDraft = {
          ...wageDraft("MD", 2025, withEic ? "hoh" : "single", wagesCents, withEic ? 8 : undefined, withEic),
          mdCounty: county,
        };
        const resident = calculateReturn(base).state;
        const partYearFull = calculateReturn({ ...base, partYearStates: [{ state: "MD", residency: "part_year", apportionmentRatio: 1 }] })
          .stateReturns![0]!;
        const nonresident = calculateReturn({ ...base, partYearStates: [{ state: "MD", residency: "nonresident", apportionmentRatio: 1 }] })
          .stateReturns![0]!;
        expect(partYearFull.formName).toBe("Form 502");
        expect(partYearFull.localTaxCents).toBe(resident.localTaxCents);
        expect(partYearFull.refundCents - partYearFull.amountOwedCents).toBe(resident.refundCents - resident.amountOwedCents);
        for (const line of ["28", "29", "30", "33"]) {
          expect(lineAmount(partYearFull.lines, line)).toBe(lineAmount(resident.lines, line));
        }
        expect(nonresident.formName).toBe("Form 505");
        expect(lineAmount(nonresident.lines, "29")).toBe(0);
        expect(lineAmount(nonresident.lines, "30")).toBe(0);
      },
    });
  });
});

describe("DC EITC-with-children rates by year (2026-12-10 audit P1-10)", () => {
  it("pays 100% of the federal EIC in 2025 and 85% in 2026 for filers with qualifying children", () => {
    const in2025 = calculateReturn(wageDraft("DC", 2025, "hoh", 1_200_000, 6, true));
    expect(in2025.federal.earnedIncomeCreditCents).toBe(408_900);
    expect(lineAmount(in2025.state.lines, "27")).toBe(408_900);
    expect(in2025.state.refundCents).toBe(408_900);

    const in2026 = calculateReturn(wageDraft("DC", 2026, "hoh", 1_200_000, 6, true));
    expect(in2026.federal.earnedIncomeCreditCents).toBe(408_900);
    expect(lineAmount(in2026.state.lines, "27")).toBe(347_600);
    expect(in2026.state.refundCents).toBe(447_600);
  });

  it("DC 2025 EITC is never below the 2026 amount for the same filer (property)", () => {
    runProperty({
      name: "DC EITC year ordering",
      runs: 20,
      baseSeed: 0x4443_0010,
      generate: (rng) => ({ wagesCents: rng.int(8_000, 25_000) * 100, age: rng.int(0, 17) }),
      check: ({ wagesCents, age }) => {
        const line = (taxYear: TaxYear) =>
          lineAmount(calculateReturn(wageDraft("DC", taxYear, "hoh", wagesCents, age, true)).state.lines, "27");
        expect(line(2025)).toBeGreaterThanOrEqual(line(2026));
      },
    });
  });

  const dcChildless = (taxYear: TaxYear, wagesCents: number): TaxReturnInputDraft => ({
    ...wageDraft("DC", taxYear, "single", wagesCents),
    primaryAge: 30,
    earnedIncomeCredit: { qualifyingChildrenCount: 0, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
  });
  const dcPy = (base: TaxReturnInputDraft, sourceCents: number, residentDays = 182) =>
    calculateReturn({
      ...base,
      partYearStates: [{ state: "DC", residency: "part_year", stateSourceIncomeCents: sourceCents, residentDays }],
    });

  it("excludes part-year DC residents from DC EITC and refundable credits in 2025 and 2026 while preserving full-year EITC", () => {
    for (const taxYear of [2025, 2026] as const) {
      const child = wageDraft("DC", taxYear, "hoh", 1_200_000, 6, true);
      const explicitFull = calculateReturn({ ...child, partYearStates: [{ state: "DC", residency: "full_year" }] });
      const py = dcPy(child, 600_000);
      expect(py.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
      expect(lineAmount(explicitFull.state.lines, "27")).toBe(lineAmount(calculateReturn(child).state.lines, "27"));
      const pyRow = py.stateReturns![0]!;
      expect(pyRow.formName).toBe("Form D-40 (Part-Year)");
      expect([pyRow.refundableCreditsCents ?? 0, pyRow.refundCents, lineAmount(py.state.lines, "27")]).toEqual([0, 0, 0]);
      const childless = dcChildless(taxYear, 1_000_000);
      const childlessFull = calculateReturn(childless);
      const childlessPy = dcPy(childless, 500_000).stateReturns![0]!;
      expect(lineAmount(childlessFull.state.lines, "27")).toBe(childlessFull.federal.earnedIncomeCreditCents);
      expect([childlessPy.refundableCreditsCents ?? 0, childlessPy.refundCents]).toEqual([0, 0]);
    }
  });

  it("grants $0 DC EITC and $0 refundable credits to part-year DC filers across 2022-2026 (property)", () => {
    const years: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
    runProperty({
      name: "DC part-year EITC exclusion 2022-2026",
      runs: 25,
      baseSeed: 0x4443_0027,
      generate: (rng) => ({
        taxYear: years[rng.int(0, years.length - 1)]!,
        withChild: rng.bool(),
        wagesCents: rng.int(8_000, 14_000) * 100,
        days: rng.int(30, 330),
      }),
      check: ({ taxYear, withChild, wagesCents, days }) => {
        const base = withChild ? wageDraft("DC", taxYear, "hoh", wagesCents, 6, true) : dcChildless(taxYear, wagesCents);
        const py = dcPy(base, Math.floor(wagesCents / 2), days);
        expect([py.stateReturns![0]!.refundableCreditsCents ?? 0, lineAmount(py.state.lines, "27")]).toEqual([0, 0]);
      },
    });
  });
});
