import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Extra = Partial<TaxReturnInputDraft>;
type Result = ReturnType<typeof calculateReturn>;

const cents = (dollars: number) => Math.round(dollars * 100);
const halfUp = (value: number) => Math.floor(value + 0.5 + 1e-9);
const fourPlaces = (value: number) => Math.floor(value * 10_000 + 0.5 + 1e-7) / 10_000;

function ny(taxYear: TaxYear, filingStatus: FilingStatus, wagesDollars: number, extra: Extra = {}): Result {
  return calculateReturn({
    taxYear,
    filingStatus,
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: cents(wagesDollars), box2FedWithheldCents: 0 }],
    ...extra,
  });
}

function dollars(result: Result, line: string): number {
  return (result.state.lines.find((row) => row.line === line)?.amountCents ?? 0) / 100;
}

function kids(...ages: number[]): Extra {
  return {
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: ages.map((age) => ({
        age,
        qualifyingChildUnder17: age < 17,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    },
  };
}

const refund = (box2Dollars: number, benefitDollars: number): Extra => ({
  form1099Gs: [{ id: "g", box2StateLocalRefundCents: cents(box2Dollars) }],
  priorYearItemizedDeductions: true,
  priorYearSaltPaidCents: cents(4_000),
  priorYearSaltCapCents: cents(10_000),
  priorYearItemizedExcessOverStandardCents: cents(benefitDollars),
});

describe("IT-201 line 25 and IT-203 line 24: taxable state refunds are subtracted", () => {
  it("taxes a $2,000 refund at zero in New York", () => {
    const withRefund = ny(2025, "single", 80_000, refund(2_000, 5_000));
    expect(withRefund.federal.agiCents).toBe(cents(82_000));
    expect(dollars(withRefund, "25")).toBe(2_000);
    expect(dollars(withRefund, "33")).toBe(80_000);
    expect(dollars(withRefund, "46")).toBe(3_796);
  });

  it("subtracts only the federally taxable part, for residents and nonresidents", () => {
    runProperty({
      name: "NY_STATE_REFUND_SUBTRACTION",
      runs: 25,
      baseSeed: 0x201_0025,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        status: rng.pick(["single", "mfj", "hoh"] as const),
        wages: rng.int(30_000, 150_000),
        box2: rng.int(100, 4_000),
        benefit: rng.int(0, 5_000),
      }),
      check: ({ taxYear, status, wages, box2, benefit }) => {
        const taxablePart = Math.min(box2, benefit);
        const resident = ny(taxYear, status, wages, refund(box2, benefit));
        expect(resident.federal.agiCents).toBe(cents(wages + taxablePart));
        expect(dollars(resident, "33")).toBe(wages);
        const nonresident = ny(taxYear, status, wages, {
          ...refund(box2, benefit),
          partYearStates: [{ state: "NY", residency: "nonresident", apportionmentRatio: 0.5 }],
        });
        expect(nonresident.stateReturns?.[0]?.lines.find((row) => row.line === "31")?.amountCents).toBe(cents(wages));
      },
    });
  });
});

const PUBLISHED_65K_ROWS: Record<2022 | 2023 | 2026, Record<"single" | "mfj" | "hoh", readonly (readonly [number, number, number])[]>> = {
  2022: {
    single: [
      [80_650, 4_504, 0.0625],
      [13_900, 600, 0.0585],
    ],
    mfj: [[27_900, 1_202, 0.0585]],
    hoh: [
      [107_650, 5_976, 0.0625],
      [20_900, 901, 0.0585],
    ],
  },
  2023: {
    single: [
      [80_650, 4_271, 0.06],
      [13_900, 600, 0.055],
    ],
    mfj: [[27_900, 1_202, 0.055]],
    hoh: [
      [107_650, 5_672, 0.06],
      [20_900, 901, 0.055],
    ],
  },
  2026: {
    single: [
      [80_650, 4_191, 0.059],
      [13_900, 586, 0.054],
    ],
    mfj: [[27_900, 1_174, 0.054]],
    hoh: [
      [107_650, 5_564, 0.059],
      [20_900, 879, 0.054],
    ],
  },
};
const STANDARD = { single: 8_000, mfj: 16_050, hoh: 11_200 } as const;

describe("Tax Law section 601(a)-(c) rate schedules and the 2026 New York State tax table", () => {
  it("adds the whole-dollar base amount printed for the bracket", () => {
    expect(dollars(ny(2026, "single", 120_000), "39")).toBe(6_181);
    runProperty({
      name: "NY_RATE_SCHEDULE_PRINTED_BASES",
      runs: 60,
      baseSeed: 0x601_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        status: rng.pick(["single", "mfj", "hoh"] as const),
        room: rng.next(),
      }),
      check: ({ taxYear, status, room }) => {
        const lowest = 65_000 + STANDARD[status];
        const wages = Math.floor(lowest + room * (107_650 - lowest));
        const taxable = wages - STANDARD[status];
        const period = taxYear === 2022 ? 2022 : taxYear === 2026 ? 2026 : 2023;
        const row = PUBLISHED_65K_ROWS[period][status].find(([over]) => taxable > over);
        if (!row) throw new Error("Missing schedule row");
        expect(dollars(ny(taxYear, status, wages), "39")).toBe(halfUp(row[1] + (taxable - row[0]) * row[2]));
      },
    });
  });

  it("matches rows printed in the 2026 tax table", () => {
    const rows: readonly (readonly [keyof typeof STANDARD, number, number])[] = [
      ["single", 8_500, 333],
      ["single", 11_700, 474],
      ["single", 12_000, 490],
      ["single", 13_850, 585],
      ["single", 13_900, 587],
      ["single", 41_950, 2_102],
      ["mfj", 17_150, 670],
      ["mfj", 23_600, 954],
      ["mfj", 23_800, 965],
      ["mfj", 24_150, 983],
      ["mfj", 27_900, 1_175],
      ["mfj", 41_950, 1_934],
      ["hoh", 12_800, 500],
      ["hoh", 17_650, 713],
      ["hoh", 20_900, 880],
      ["hoh", 28_000, 1_264],
      ["hoh", 41_950, 2_017],
    ];
    for (const [status, taxable, tax] of rows) {
      expect([status, taxable, dollars(ny(2026, status, taxable + STANDARD[status]), "39")]).toEqual([status, taxable, tax]);
    }
  });
});

const PRE_2018_THRESHOLD: Record<FilingStatus, number> = { mfj: 110_000, single: 75_000, hoh: 75_000, mfs: 55_000 };

function it213(result: Result, taxYear: 2022 | 2023 | 2024, status: FilingStatus, ages: readonly number[]): number {
  const agi = result.federal.agiCents / 100;
  const line4 = ages.filter((age) => age < 17).length;
  const line5 = ages.filter((age) => age < 17 && (taxYear !== 2022 || age >= 4)).length;
  const over = Math.max(0, agi - PRE_2018_THRESHOLD[status]);
  const worksheetCredit = Math.max(0, 1_000 * line4 - 50 * Math.ceil(over / 1_000));
  const federal = result.federal;
  const claimed = federal.childTaxCreditAndOdcCents + federal.additionalChildTaxCreditCents > 0;
  const taxBeforeChildCredit = (federal.totalTaxCents + federal.childTaxCreditAndOdcCents) / 100;
  const nonrefundable = Math.min(worksheetCredit, taxBeforeChildCredit);
  const refundable = Math.min(worksheetCredit - nonrefundable, halfUp(Math.max(0, agi - 3_000) * 0.15));
  const attributable = taxYear === 2022 ? halfUp((nonrefundable + refundable) / Math.max(1, line4)) * line5 : nonrefundable + refundable;
  const third = claimed ? halfUp(attributable * 0.33) : 0;
  return over > 0 ? third : Math.max(third, 100 * line5);
}

describe("Form IT-213 Empire State child credit, 2022 through 2024 (Tax Law section 606(c-1))", () => {
  it("pays the greater of 33% of the pre-2018 federal credit and $100 a child", () => {
    const credit = (taxYear: TaxYear, status: FilingStatus, wages: number, ...ages: number[]) =>
      dollars(ny(taxYear, status, wages, kids(...ages)), "63");
    expect(credit(2024, "hoh", 4_000, 8)).toBe(100);
    expect(credit(2024, "hoh", 8_000, 8)).toBe(248);
    expect(credit(2024, "hoh", 50_000, 8)).toBe(330);
    expect(credit(2023, "mfj", 125_000, 3, 8, 12)).toBe(743);
    expect(credit(2024, "hoh", 90_000, 8)).toBe(83);
    expect(credit(2022, "mfj", 125_000, 2, 8)).toBe(206);
    expect(credit(2022, "mfj", 60_000, 2, 8)).toBe(330);
    expect(credit(2022, "mfj", 60_000, 2)).toBe(0);
  });

  it("follows the form's worksheets across incomes, statuses and ages", () => {
    runProperty({
      name: "NY_IT213_WORKSHEETS",
      runs: 80,
      baseSeed: 0x213_2024,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024] as const),
        status: rng.pick(["mfj", "hoh", "mfs"] as const),
        wages: rng.bool() ? rng.int(1_000, 30_000) : rng.int(30_000, 160_000),
        ages: Array.from({ length: rng.int(1, 2) }, () => rng.int(0, 17)),
      }),
      check: ({ taxYear, status, wages, ages }) => {
        const result = ny(taxYear, status, wages, kids(...ages));
        expect(dollars(result, "63")).toBe(it213(result, taxYear, status, ages));
      },
    });
  });

  it("gives nothing for a child when the filer can be claimed as a dependent", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      expect(dollars(ny(taxYear, "single", 40_000, { ...kids(8), primaryClaimable: true }), "63")).toBe(0);
    }
  });
});

const students = (...tuitionDollars: number[]): Extra => ({
  form8863: {
    students: tuitionDollars.map((amount, index) => ({
      id: `s${index}`,
      creditType: "aotc" as const,
      qualifiedExpensesCents: cents(amount),
      nyQualifiedTuitionCents: cents(amount),
    })),
  },
});

describe("Form IT-272 college tuition credit (Tax Law section 606(t)(4))", () => {
  it("tests the $5,000 line against all students together", () => {
    const credit = (status: FilingStatus, extra: Extra) => dollars(ny(2025, status, 60_000, extra), "68");
    expect(credit("single", students(3_000, 3_000))).toBe(240);
    expect(credit("single", students(150))).toBe(150);
    expect(credit("single", students(2_000, 2_999))).toBe(200);
    expect(credit("single", students(12_000, 1_000))).toBe(440);
    expect(credit("mfs", students(6_000))).toBe(240);
    expect(credit("single", { ...students(6_000), primaryClaimable: true })).toBe(0);
  });

  it("depends only on the total of each student's first $10,000", () => {
    runProperty({
      name: "NY_IT272_TOTAL",
      runs: 40,
      baseSeed: 0x272_2025,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        tuition: Array.from({ length: rng.int(1, 3) }, () => rng.int(1, 13_000)),
      }),
      check: ({ taxYear, status, tuition }) => {
        const total = tuition.reduce((sum, amount) => sum + Math.min(10_000, amount), 0);
        const expected = total < 5_000 ? Math.min(200, total) : halfUp(total * 0.04);
        expect(dollars(ny(taxYear, status, 60_000, students(...tuition)), "68")).toBe(expected);
      },
    });
  });
});

describe("Yonkers surcharge worksheet and Form IT-360.1 line 61: the real property tax credit comes off first", () => {
  it("bills 16.75% of the state tax left after the IT-214 credit", () => {
    const result = ny(2025, "single", 12_000, {
      nyLocalResidency: { yonkersFullYearResident: true },
      nyRealPropertyTaxCredit: { tenure: "renter", rentPaidCents: cents(5_400), monthsRentPaid: 12 },
    });
    expect(dollars(result, "46")).toBe(116);
    expect(dollars(result, "67")).toBe(60);
    expect(dollars(result, "55")).toBe(9);
  });
});

const PEASE: Record<TaxYear, Record<"mfj" | "hoh" | "single" | "mfs", number>> = {
  2022: { mfj: 349_000, hoh: 319_950, single: 290_850, mfs: 174_500 },
  2023: { mfj: 375_850, hoh: 344_500, single: 313_200, mfs: 187_900 },
  2024: { mfj: 396_250, hoh: 363_250, single: 330_200, mfs: 198_100 },
  2025: { mfj: 408_850, hoh: 374_800, single: 340_700, mfs: 204_400 },
  2026: { mfj: 419_700, hoh: 384_750, single: 349_750, mfs: 209_850 },
};

describe("Form IT-196 lines 40, 41 and 46", () => {
  const scheduleA = (salt: number, property: number, mortgage: number, extra: object = {}): Extra => ({
    primaryAge: 66,
    scheduleA: {
      stateAndLocalTaxesCents: cents(salt),
      medicalExpensesCents: 0,
      realEstateTaxesCents: cents(property),
      mortgageInterestCents: cents(mortgage),
      charitableCashCents: 0,
      ...extra,
    },
  });

  it("cuts deductions by 3% of income over the pre-2018 threshold", () => {
    const result = ny(2025, "single", 440_700, scheduleA(30_000, 25_000, 15_000));
    expect(dollars(result, "34")).toBe(28_715);
  });

  it("takes federally deducted long-term care premiums back out", () => {
    const premiums = {
      medicalExpensesCents: cents(16_000),
      longTermCarePremiums: [{ id: "l", owner: "primary", premiumsPaidCents: cents(4_000), qualifiedContract: true }],
    };
    const result = ny(2025, "single", 100_000, scheduleA(0, 10_000, 10_000, premiums));
    expect(dollars(result, "34")).toBe(27_500);
  });

  it("matches the worksheets for every status and year between the threshold and $475,000", () => {
    runProperty({
      name: "NY_IT196_OVERALL_LIMIT",
      runs: 60,
      baseSeed: 0x196_0040,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        wages: rng.int(260_000, 470_000),
        salt: rng.int(0, 45_000),
        property: rng.int(10_000, 40_000),
        mortgage: rng.int(15_000, 40_000),
      }),
      check: ({ taxYear, status, wages, salt, property, mortgage }) => {
        const all = salt + property + mortgage;
        const over = Math.max(0, wages - PEASE[taxYear][status]);
        const cut = Math.min(halfUp(all * 0.8), halfUp(over * 0.03));
        const stateTaxBack = salt - halfUp(salt * fourPlaces(cut / all));
        const allowed = all - cut - stateTaxBack;
        const actual = dollars(ny(taxYear, status, wages, { ...scheduleA(salt, property, mortgage), electItemized: true }), "34");
        expect(Math.abs(actual - allowed * 0.75)).toBeLessThanOrEqual(0.5);
      },
    });
  });
});
