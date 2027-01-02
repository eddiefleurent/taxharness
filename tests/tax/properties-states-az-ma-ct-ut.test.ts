import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (amount: number): number => amount * 100;

function wages(id: string, owner: "primary" | "spouse", amount: number): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return { id, owner, employer: "Employer", box1WagesCents: dollars(amount), box2FedWithheldCents: 0 };
}

function pension(
  id: string,
  owner: "primary" | "spouse",
  taxable: number,
  ira: boolean,
): NonNullable<TaxReturnInputDraft["form1099Rs"]>[number] {
  return {
    id,
    payer: "Retirement Plan",
    owner,
    box1GrossDistributionCents: dollars(taxable),
    box2aTaxableAmountCents: dollars(taxable),
    box7DistributionCode: "7",
    iraSepSimple: ira,
  };
}

function ctReturn(year: TaxYear, filingStatus: FilingStatus, nonIra: number, ira: number): TaxReturnInputDraft {
  return {
    state: "CT",
    taxYear: year,
    filingStatus,
    roundingMode: "cents",
    primaryAge: 66,
    ...(filingStatus === "mfj" ? { spouseAge: 65 } : {}),
    form1099Rs: [
      ...(nonIra > 0 ? [pension("p", "primary", nonIra, false)] : []),
      ...(ira > 0 ? [pension("i", filingStatus === "mfj" ? "spouse" : "primary", ira, true)] : []),
    ],
  };
}

function lineAmount(draft: TaxReturnInputDraft, line: string): number {
  return calculateReturn(draft).state.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

describe("Connecticut pension and IRA subtraction", () => {
  it("exempts pension fully and 75% of IRA for a 2025 single retiree under $75,000 federal AGI", () => {
    const draft: TaxReturnInputDraft = {
      ...ctReturn(2025, "single", 45_000, 15_000),
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: dollars(2_000) }],
    };
    const result = calculateReturn(draft);
    expect(lineAmount(draft, "48b")).toBe(dollars(56_250));
    expect(result.state.totalTaxCents).toBe(0);
  });

  it("phases the 2025 single subtraction to 55% at $80,000 federal AGI", () => {
    const draft = ctReturn(2025, "single", 80_000, 0);
    expect(lineAmount(draft, "48b")).toBe(dollars(44_000));
    expect(lineAmount(draft, "1")).toBe(dollars(36_000));
  });

  it("uses the joint phase-out bands for a 2025 MFJ filer at $110,000 federal AGI", () => {
    const draft = ctReturn(2025, "mfj", 110_000, 0);
    expect(lineAmount(draft, "48b")).toBe(dollars(60_500));
  });

  it("phases IRA income in at 25% in 2023, 50% in 2024, and 100% in 2026 below the threshold", () => {
    expect(lineAmount(ctReturn(2023, "single", 0, 40_000), "48b")).toBe(dollars(10_000));
    expect(lineAmount(ctReturn(2024, "single", 0, 40_000), "48b")).toBe(dollars(20_000));
    expect(lineAmount(ctReturn(2026, "single", 0, 40_000), "48b")).toBe(dollars(40_000));
  });

  it("denies the 2022 pension subtraction at or above the $75,000 threshold", () => {
    expect(lineAmount(ctReturn(2022, "single", 80_000, 0), "48b")).toBe(0);
    expect(lineAmount(ctReturn(2022, "single", 70_000, 0), "48b")).toBe(dollars(70_000));
  });

  it("does not subtract a non-taxable rollover distribution", () => {
    const draft: TaxReturnInputDraft = {
      state: "CT",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      form1099Rs: [
        {
          id: "roll",
          payer: "Plan",
          owner: "primary",
          box1GrossDistributionCents: dollars(45_000),
          box2aTaxableAmountCents: 0,
          box7DistributionCode: "G",
          iraSepSimple: false,
        },
      ],
    };
    expect(lineAmount(draft, "48b")).toBe(0);
  });

  it("applies the $75,000 cliff to Head of Household filers in 2022 and 2023", () => {
    expect(lineAmount(ctReturn(2022, "hoh", 74_999, 0), "48b")).toBe(dollars(74_999));
    expect(lineAmount(ctReturn(2022, "hoh", 75_000, 0), "48b")).toBe(0);
    expect(lineAmount(ctReturn(2023, "hoh", 74_999, 0), "48b")).toBe(dollars(74_999));
    expect(lineAmount(ctReturn(2023, "hoh", 75_000, 0), "48b")).toBe(0);
    expect(lineAmount(ctReturn(2023, "hoh", 34_999, 40_000), "48b")).toBe(dollars(44_999));
    expect(lineAmount(ctReturn(2023, "hoh", 35_000, 40_000), "48b")).toBe(0);
  });

  it("applies the $75,000 to $100,000 phaseout bands to Head of Household filers in 2024 to 2026", () => {
    for (const year of [2024, 2025, 2026] as const) {
      expect(lineAmount(ctReturn(year, "hoh", 74_999, 0), "48b")).toBe(dollars(74_999));
      expect(lineAmount(ctReturn(year, "hoh", 75_000, 0), "48b")).toBe(dollars(63_750));
      expect(lineAmount(ctReturn(year, "hoh", 80_000, 0), "48b")).toBe(dollars(44_000));
      expect(lineAmount(ctReturn(year, "hoh", 95_000, 0), "48b")).toBe(dollars(2_375));
      expect(lineAmount(ctReturn(year, "hoh", 100_000, 0), "48b")).toBe(0);
    }
    expect(lineAmount(ctReturn(2025, "hoh", 110_000, 0), "48b")).toBe(0);
    expect(lineAmount(ctReturn(2026, "hoh", 34_999, 40_000), "48b")).toBe(dollars(74_999));
  });

  it("retains the $100,000 pension threshold for Qualifying Surviving Spouse and $100,000 Social Security limit for Head of Household", () => {
    const qss = (year: TaxYear, nonIra: number): TaxReturnInputDraft => ({
      ...ctReturn(year, "mfj", nonIra, 0),
      qualifyingSurvivingSpouse: true,
    });
    expect(lineAmount(qss(2023, 95_000), "48b")).toBe(dollars(95_000));
    expect(lineAmount(qss(2023, 100_000), "48b")).toBe(0);
    expect(lineAmount(qss(2025, 95_000), "48b")).toBe(dollars(95_000));
    expect(lineAmount(qss(2025, 110_000), "48b")).toBe(dollars(60_500));

    const hohSs = (wagesDollars: number): TaxReturnInputDraft => ({
      state: "CT",
      taxYear: 2025,
      filingStatus: "hoh",
      roundingMode: "cents",
      primaryAge: 66,
      w2s: [wages("w", "primary", wagesDollars)],
      ssa1099s: [{ box5NetBenefitsCents: dollars(20_000), recipient: "primary" }],
    });
    expect(lineAmount(hohSs(70_000), "1s")).toBe(dollars(17_000));
    expect(lineAmount(hohSs(85_000), "1s")).toBe(dollars(12_000));
  });

  it("groups CT taxable income into $50 tax table bands below $102,000 and uses exact brackets at or above $102,000", () => {
    const ctSingle = (wagesDollars: number): ReturnType<typeof calculateReturn> =>
      calculateReturn({
        state: "CT",
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [wages("w", "primary", wagesDollars)],
      });
    const bandLow = ctSingle(28_000);
    const bandHigh = ctSingle(28_049);
    const nextBand = ctSingle(28_050);
    expect(bandLow.state.taxableIncomeCents).toBe(dollars(13_000));
    expect(bandHigh.state.taxableIncomeCents).toBe(dollars(13_049));
    expect(bandLow.state.totalTaxCents).toBe(bandHigh.state.totalTaxCents);
    expect(nextBand.state.totalTaxCents).toBeGreaterThan(bandHigh.state.totalTaxCents);
    const atCeiling = ctSingle(102_000);
    const aboveCeiling = ctSingle(102_001);
    expect(aboveCeiling.state.totalTaxCents).toBeGreaterThan(atCeiling.state.totalTaxCents);
  });
});

describe("Arizona itemized deductions", () => {
  const itemizedDraft = (stateAndLocalTaxes: number): TaxReturnInputDraft => ({
    state: "AZ",
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    w2s: [wages("w", "primary", 140_000)],
    scheduleA: {
      stateAndLocalTaxesCents: dollars(stateAndLocalTaxes),
      mortgageInterestCents: dollars(22_000),
      realEstateTaxesCents: dollars(9_000),
      charitableCashCents: dollars(6_000),
    },
  });

  it("uses the larger AZ itemized deduction over the standard deduction", () => {
    const result = calculateReturn(itemizedDraft(0));
    expect(result.state.taxableIncomeCents).toBe(dollars(103_000));
    expect(result.state.totalTaxCents).toBe(dollars(2_575));
  });

  it("counts state income taxes, because Arizona Schedule A line 11 starts from the federal total", () => {
    expect(calculateReturn(itemizedDraft(5_000)).state.taxableIncomeCents).toBe(dollars(98_000));
  });

  it("deducts medical expenses in full for Arizona even when federal itemizing fails", () => {
    const result = calculateReturn({
      state: "AZ",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [wages("w", "primary", 100_000)],
      scheduleA: { medicalExpensesCents: dollars(20_000) },
    });
    expect(result.state.taxableIncomeCents).toBe(dollars(80_000));
    expect(result.state.totalTaxCents).toBe(dollars(2_000));
  });

  it("keeps the standard deduction when it exceeds AZ itemized deductions", () => {
    const result = calculateReturn({
      state: "AZ",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [wages("w", "primary", 65_000)],
      scheduleA: { charitableCashCents: dollars(1_000) },
    });
    expect(result.state.taxableIncomeCents).toBe(dollars(48_910));
  });
});

describe("Utah taxpayer and Social Security credits", () => {
  it("bases the taxpayer tax credit on federal itemized deductions in 2025", () => {
    const result = calculateReturn({
      state: "UT",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [wages("w", "primary", 140_000)],
      scheduleA: { mortgageInterestCents: dollars(22_000), realEstateTaxesCents: dollars(9_000), charitableCashCents: dollars(6_000) },
    });
    expect(result.state.totalTaxCents).toBe(dollars(5_663) + 23);
  });

  it("subtracts state income taxes included in itemized deductions from the Utah credit base", () => {
    const result = calculateReturn({
      state: "UT",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [wages("w", "primary", 140_000)],
      scheduleA: {
        stateAndLocalTaxesCents: dollars(10_000),
        mortgageInterestCents: dollars(22_000),
        realEstateTaxesCents: dollars(9_000),
        charitableCashCents: dollars(6_000),
      },
    });
    expect(result.state.totalTaxCents).toBe(dollars(5_663) + 23);
  });

  it("includes the federal age-65 standard deduction amount in the 2025 taxpayer credit", () => {
    const result = calculateReturn({
      state: "UT",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [wages("w", "primary", 30_000)],
      ssa1099s: [{ box5NetBenefitsCents: dollars(28_000), recipient: "primary" }],
    });
    expect(result.state.totalTaxCents).toBe(dollars(607) + 23);
  });

  it("measures the Social Security credit phase-out from Utah taxable income", () => {
    const result = calculateReturn({
      state: "UT",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [wages("w", "primary", 30_000)],
      ssa1099s: [{ box5NetBenefitsCents: dollars(28_000), recipient: "primary" }],
      form1099Ints: [{ id: "t", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: dollars(20_000) }],
    });
    expect(result.state.totalTaxCents).toBe(dollars(747) + 63);
  });
});

describe("Massachusetts self-employment treatment", () => {
  it("adds back the federal half-SE-tax deduction and deducts SE tax up to $2,000 in 2025", () => {
    const result = calculateReturn({
      state: "MA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      scheduleCNetProfitCents: dollars(95_000),
      scheduleCOwner: "primary",
    });
    expect(result.state.totalTaxCents).toBe(dollars(4_430));
  });

  it("caps the MA FICA and SE deduction per person without transferring excess to a spouse", () => {
    const result = calculateReturn({
      state: "MA",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      scheduleCNetProfitCents: dollars(95_000),
      scheduleCOwner: "primary",
      w2s: [wages("s", "spouse", 10_000)],
    });
    expect(result.state.totalTaxCents).toBe(dollars(4_671) + 75);
  });

  it("does not change MA tax for a wage-only return", () => {
    const result = calculateReturn({
      state: "MA",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [wages("w", "primary", 50_000)],
    });
    expect(result.state.totalTaxCents).toBe(dollars(2_180));
  });
});

describe("Massachusetts Form 1-NR/PY line 15", () => {
  it("uses the Massachusetts share of a multi-state W-2 regardless of the order of its state rows", () => {
    return fc.assert(
      fc.property(fc.integer({ min: 160, max: 220 }), fc.boolean(), (hundreds, allWagesSourced) => {
        const maWages = 100 * hundreds;
        const total = 2 * maWages;
        const source = allWagesSourced ? total : maWages;
        const stateWages = { MA: source, NH: maWages };
        for (const [first, second] of [
          ["MA", "NH"],
          ["NH", "MA"],
        ] as const) {
          const result = calculateReturn({
            taxYear: 2025,
            state: "NH",
            filingStatus: "single",
            roundingMode: "cents",
            w2s: [
              {
                ...wages("mixed", "primary", total),
                state: first,
                box16StateWagesCents: dollars(stateWages[first]),
                socialSecurityTaxWithheldCents: (total * 62) / 10,
                box6MedicareWithheldCents: (total * 145) / 100,
                additionalStates: [{ state: second, incomeCents: dollars(stateWages[second]), withheldCents: 0 }],
              },
              { ...wages("nh", "primary", total), state: "NH" },
            ],
            partYearStates: [
              { state: "NH", residency: "full_year" },
              { state: "MA", residency: "nonresident", stateSourceIncomeCents: dollars(source) },
            ],
          });
          const ma = result.stateReturns?.find(({ code }) => code === "MA");
          const exemption = allWagesSourced ? 220_000 : 110_000;
          const fica = Math.min(200_000, Math.round(source * 6.2) + Math.round(source * 1.45));
          expect(ma?.taxableIncomeCents).toBe(dollars(source) - exemption - fica);
        }
      }),
    );
  });

  it("caps FICA paid on Massachusetts wages, not a prorated cap on all wages", () => {
    return fc.assert(
      fc.property(fc.integer({ min: 35_000, max: 90_000 }), fc.constantFrom("part_year", "nonresident"), (maWages, residency) => {
        const result = calculateReturn({
          taxYear: 2025,
          state: "MA",
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [
            { ...wages("nh", "primary", maWages), state: "NH" },
            { ...wages("ma", "primary", maWages), state: "MA" },
          ],
          partYearStates: [
            { state: "NH", residency: residency === "part_year" ? "part_year" : "full_year", stateSourceIncomeCents: dollars(maWages) },
            { state: "MA", residency, stateSourceIncomeCents: dollars(maWages) },
          ],
        });
        const massachusetts = result.stateReturns?.find(({ code }) => code === "MA");
        expect(massachusetts?.taxableIncomeCents).toBe(dollars(maWages - 2_200 - 2_000));
      }),
      { examples: [[72_000, "part_year"]] },
    );
  });
});
