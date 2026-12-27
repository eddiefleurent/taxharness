import { describe, expect, it } from "vitest";
import type { FilingStatus } from "../../../src/tax/core/schemas.js";
import {
  cents,
  codes,
  dollarsOn,
  type Extra,
  interest,
  kids,
  pension,
  residency,
  returnFor,
  stateRow,
  tax,
  taxable,
  taxedRefund,
  wage,
} from "../../helpers/carolinas-helpers.js";
import { runProperty } from "../../helpers/property-harness.js";

const TAXABLE_INCOME_YEARS = [2022, 2023, 2024, 2025] as const;
const FEDERAL_STANDARD = {
  2022: { single: 12_950, mfs: 12_950, mfj: 25_900, hoh: 19_400 },
  2023: { single: 13_850, mfs: 13_850, mfj: 27_700, hoh: 20_800 },
  2024: { single: 14_600, mfs: 14_600, mfj: 29_200, hoh: 21_900 },
  2025: { single: 15_750, mfs: 15_750, mfj: 31_500, hoh: 23_625 },
} as const;
const FEDERAL_SALT_LIMIT = {
  2022: { single: 10_000, mfs: 5_000, mfj: 10_000, hoh: 10_000 },
  2023: { single: 10_000, mfs: 5_000, mfj: 10_000, hoh: 10_000 },
  2024: { single: 10_000, mfs: 5_000, mfj: 10_000, hoh: 10_000 },
  2025: { single: 40_000, mfs: 20_000, mfj: 40_000, hoh: 40_000 },
} as const;
const NOT_ADOPTED_2025 = { single: 750, mfs: 750, mfj: 1_500, hoh: 1_125 } as const;

const scStandard = (year: (typeof TAXABLE_INCOME_YEARS)[number], status: FilingStatus) =>
  FEDERAL_STANDARD[year][status] - (year === 2025 ? NOT_ADOPTED_2025[status] : 0);

describe("SC1040 line a: state tax addback", () => {
  it("adds back the least of the excess over the standard deduction, the state tax, and the cap left after property tax", () => {
    runProperty({
      name: "SC state tax addback worksheet",
      runs: 150,
      baseSeed: 0x53_4341,
      generate: (rng) => ({
        year: rng.pick(TAXABLE_INCOME_YEARS),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        stateTax: rng.int(0, 12_000),
        propertyTax: rng.int(0, 9_000),
        mortgage: rng.int(5_000, 30_000),
      }),
      check: ({ year, status, stateTax, propertyTax, mortgage }) => {
        const limit = FEDERAL_SALT_LIMIT[year][status];
        const allowedTaxes = Math.min(limit, stateTax + propertyTax);
        const itemized = mortgage + allowedTaxes;
        const standard = FEDERAL_STANDARD[year][status];
        if (itemized <= standard) return;
        const result = returnFor("SC", year, status, {
          w2s: [wage("primary", "SC", 200_000)],
          scheduleA: {
            stateAndLocalTaxesCents: cents(stateTax),
            realEstateTaxesCents: cents(propertyTax),
            mortgageInterestCents: cents(mortgage),
            mortgageAverageBalanceCents: cents(100_000),
          },
        });
        const line1 = itemized - (status === "mfs" ? 0 : standard);
        const line5 = Math.max(0, limit - propertyTax);
        const addback = Math.min(line1, stateTax, line5);
        const extraProperty = year === 2025 && status === "mfs" ? Math.max(0, Math.min(propertyTax, limit) - 5_000) : 0;
        expect(dollarsOn(result, "a")).toBe(addback);
        expect(taxable(result)).toBe(200_000 - itemized + addback + extraProperty);
      },
    });
  });

  it("keeps the 2025 property tax deduction at $10,000 but never below the standard deduction South Carolina uses", () => {
    const at = (mortgage: number) =>
      returnFor("SC", 2025, "mfj", {
        w2s: [wage("primary", "SC", 200_000)],
        scheduleA: { realEstateTaxesCents: cents(25_000), mortgageInterestCents: cents(mortgage) },
      });
    expect(taxable(at(28_000))).toBe(200_000 - 38_000);
    expect(taxable(at(10_000))).toBe(200_000 - 30_000);
  });

  it("starts 2026 from federal AGI with nothing to add back", () => {
    const result = returnFor("SC", 2026, "single", {
      w2s: [wage("primary", "SC", 120_000)],
      scheduleA: { stateAndLocalTaxesCents: cents(9_000), mortgageInterestCents: cents(15_000) },
    });
    expect(dollarsOn(result, "a")).toBe(0);
    expect(taxable(result)).toBe(120_000);
  });
});

describe("SC1040 subtractions", () => {
  it("a taxable refund (line f) and military retired pay (line p-4) leave South Carolina tax where it was", () => {
    runProperty({
      name: "SC refund and military retirement leave tax unchanged",
      runs: 60,
      baseSeed: 0x53_4346,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wages: rng.int(110_000, 250_000),
        amount: rng.int(1, 3_000),
      }),
      check: ({ year, wages, amount }) => {
        const w2s = [wage("primary", "SC", wages)];
        const base = returnFor("SC", year, "single", { w2s });
        const refunded = returnFor("SC", year, "single", { w2s, ...taxedRefund(amount) });
        const retired = returnFor("SC", year, "single", {
          w2s,
          form1099Rs: [pension(amount, { governmentRetirementType: "uniformed_services" })],
        });
        expect(refunded.federal.agiCents).toBe(cents(wages + amount));
        expect(taxable(refunded)).toBe(taxable(base));
        expect(taxable(retired)).toBe(taxable(base));
      },
    });
  });

  it.each([
    [40, 18_000, 5_000, 18_000],
    [40, 2_000, 5_000, 3_000],
    [70, 18_000, 29_500, 18_000],
    [70, 4_000, 29_500, 15_000],
    [70, 0, 29_500, 15_000],
  ] as const)("age %i with $%i military and $%i IRA income subtracts $%i in all", (age, military, ira, expected) => {
    const result = returnFor("SC", 2024, "single", {
      primaryAge: age,
      w2s: [wage("primary", "SC", 60_000)],
      form1099Rs: [
        ...(military > 0 ? [pension(military, { governmentRetirementType: "uniformed_services" })] : []),
        pension(ira, { id: "ira", iraSepSimple: true }),
      ],
    });
    const federalTaxable = result.federal.taxableIncomeCents / 100;
    expect(federalTaxable - taxable(result)).toBe(expected);
  });

  it.each([
    [2022, 4_430],
    [2023, 4_610],
    [2024, 4_790],
    [2025, 4_930],
  ] as const)("%i allows $%i per dependent and the same again under age 6", (year, perDependent) => {
    const base = returnFor("SC", year, "mfj", { w2s: [wage("primary", "SC", 100_000)] });
    const result = returnFor("SC", year, "mfj", { w2s: [wage("primary", "SC", 100_000)], ...kids(3, 9) });
    expect(taxable(base) - taxable(result)).toBe(3 * perDependent);
  });

  it("carries a negative federal taxable income into South Carolina additions (line r)", () => {
    const result = returnFor("SC", 2024, "single", {
      w2s: [wage("primary", "SC", 10_000)],
      form1099Ints: [{ id: "m", payer: "Synthetic Fund", box1InterestCents: 0, box8TaxExemptInterestCents: cents(9_000), state: "GA" }],
    });
    expect(result.federal.taxableIncomeCents).toBe(0);
    expect(taxable(result)).toBe(10_000 - 14_600 + 9_000);
  });

  it("asks a resident with a rental whether it is out of state, and takes the income or loss out", () => {
    const rental = (net: number, extra: Extra = {}) =>
      returnFor("SC", 2025, "single", {
        w2s: [wage("primary", "SC", 80_000)],
        scheduleEProperties: [{ id: "p1", rentsReceivedCents: cents(20_000), otherExpensesCents: cents(20_000 - net) }],
        ...extra,
      });
    const inState = returnFor("SC", 2025, "single", { w2s: [wage("primary", "SC", 80_000)] });
    expect(codes(rental(3_000))).toContain("SC_OUT_OF_STATE_PROPERTY_REVIEW");
    const profit = rental(3_000, { scOtherSubtractionsCents: cents(3_000) });
    const loss = rental(-3_000, { scOtherAdditionsCents: cents(3_000) });
    expect([taxable(profit), taxable(loss)]).toEqual([taxable(inState), taxable(inState)]);
    expect(codes(profit)).not.toContain("SC_OUT_OF_STATE_PROPERTY_REVIEW");
    expect(codes(inState)).not.toContain("SC_OUT_OF_STATE_PROPERTY_REVIEW");
  });
});

describe("two wage earner credit", () => {
  it("figures 0.7% of the smaller earned income after self-employment tax, SEP and IRA deductions", () => {
    const result = returnFor("SC", 2024, "mfj", {
      w2s: [wage("primary", "SC", 90_000)],
      scheduleCOwner: "spouse",
      scheduleCNetProfitCents: cents(30_000),
    });
    const halfSeTax = Math.floor(Math.floor(30_000 * 0.9235 * 0.153 + 0.5) / 2 + 0.5);
    expect(dollarsOn(result, "CR-WAGE")).toBe(Math.floor((30_000 - halfSeTax) * 0.007 + 0.5));
  });

  it("gives a nonresident couple nothing unless both have South Carolina wages", () => {
    const at = (spouseState: "NC" | "SC", primaryState: "NC" | "SC") =>
      stateRow(
        returnFor("NC", 2025, "mfj", {
          w2s: [wage("primary", primaryState, 64_000), wage("spouse", spouseState, 57_000)],
          partYearStates: [residency("NC", "full_year"), residency("SC", "nonresident", 60_000)],
        }),
        "SC",
      );
    const credits = (row: ReturnType<typeof at>) => (row.lines.find(({ line }) => line === "Credits")?.amountCents ?? 0) / 100;
    expect(credits(at("NC", "NC"))).toBe(0);
    expect(credits(at("NC", "SC"))).toBe(0);
    expect(credits(at("SC", "SC"))).toBe(350);
  });
});

describe("Schedule NR", () => {
  it("nonresident couple with a $7,913 South Carolina rental profit owes $77", () => {
    const result = returnFor("NC", 2025, "mfj", {
      w2s: [wage("primary", "NC", 64_000), wage("spouse", "NC", 57_000)],
      scheduleEProperties: [{ id: "p1", rentsReceivedCents: cents(31_200), otherExpensesCents: cents(23_287) }],
      partYearStates: [residency("NC", "full_year"), residency("SC", "nonresident", 7_913)],
    });
    const row = stateRow(result, "SC");
    expect([row.taxableIncomeCents / 100, row.totalTaxCents / 100]).toEqual([6_113, 77]);
    const home = stateRow(result, "NC");
    expect(home.otherStateTaxCreditCents).toBe(cents(77));
    expect(home.totalTaxCents).toBe(cents(4_318));
  });

  it("allows the whole dependent exemption while only the federal deduction is prorated", () => {
    runProperty({
      name: "SC Schedule NR lines 31 to 48",
      runs: 120,
      baseSeed: 0x53_434e,
      generate: (rng) => ({
        year: rng.pick(TAXABLE_INCOME_YEARS),
        kind: rng.pick(["part_year", "nonresident"] as const),
        scWages: rng.int(1_000, 90_000),
        otherWages: rng.int(1_000, 90_000),
        studentLoan: rng.int(0, 2_500),
        older: rng.int(0, 2),
        younger: rng.int(0, 1),
      }),
      check: ({ year, kind, scWages, otherWages, studentLoan, older, younger }) => {
        const result = returnFor("SC", year, "hoh", {
          w2s: [wage("primary", "SC", scWages), wage("primary", "GA", otherWages)],
          studentLoanInterest: { interestPaidCents: cents(studentLoan) },
          ...kids(...Array(older).fill(9), ...Array(younger).fill(2)),
          partYearStates: [residency("SC", kind, scWages)],
        });
        const gross = scWages + otherWages;
        const agi = result.federal.agiCents / 100;
        const adjustment = Math.floor(((gross - agi) * scWages) / gross + 0.5);
        const scAgi = scWages - adjustment;
        const percent = Math.floor((scAgi / agi) * 100 + 0.5);
        const perDependent = { 2022: 4_430, 2023: 4_610, 2024: 4_790, 2025: 4_930 }[year];
        const exemptions = perDependent * (older + younger + (kind === "part_year" ? younger : 0));
        const deduction = Math.floor((scStandard(year, "hoh") * percent) / 100 + 0.5);
        expect(stateRow(result, "SC").taxableIncomeCents / 100).toBe(Math.max(0, scAgi - exemptions - deduction));
      },
    });
  });

  it("leaves Social Security and Treasury interest out of Column B when only a percentage is entered", () => {
    runProperty({
      name: "SC Schedule NR exempt income with an entered ratio",
      runs: 60,
      baseSeed: 0x53_4352,
      generate: (rng) => ({
        kind: rng.pick(["part_year", "nonresident"] as const),
        wages: rng.int(40_000, 90_000),
        treasury: rng.int(0, 5_000),
        percent: rng.int(5, 95),
      }),
      check: ({ kind, wages, treasury, percent }) => {
        const row = stateRow(
          returnFor("SC", 2024, "single", {
            w2s: [wage("primary", "SC", wages)],
            form1099Ints: interest(0, treasury),
            ssa1099s: [{ box5NetBenefitsCents: cents(20_000), recipient: "primary" }],
            partYearStates: [{ state: "SC", residency: kind, apportionmentRatio: percent / 100 }],
          }),
          "SC",
        );
        const line = (id: string) => (row.lines.find((entry) => entry.line === id)?.amountCents ?? 0) / 100;
        expect(line("NR 31")).toBe(Math.floor((wages * percent + 50) / 100));
      },
    });
  });

  it("part-year resident who paid student loan interest: 53% of the deduction and $1,233 tax, with no credit between the states", () => {
    const result = returnFor("SC", 2025, "single", {
      w2s: [wage("primary", "NC", 36_000), wage("primary", "SC", 40_000)],
      form1099Ints: interest(600),
      studentLoanInterest: { interestPaidCents: cents(2_000) },
      partYearStates: [residency("NC", "part_year", 36_300), residency("SC", "part_year", 40_300)],
    });
    const row = stateRow(result, "SC");
    expect([row.taxableIncomeCents / 100, row.totalTaxCents / 100]).toEqual([31_298, 1_233]);
    expect(stateRow(result, "NC").totalTaxCents).toBe(cents(1_246));
    expect([row.otherStateTaxCreditCents, stateRow(result, "NC").otherStateTaxCreditCents]).toEqual([0, 0]);
    expect(result.warnings.map(({ code }) => code)).not.toContain("STATE_APPORTIONMENT_RATIO_TOTAL");
  });
});

describe("invented households worked by hand from the 2025 forms", () => {
  it("retired soldier, 71, with an IRA, Social Security, a stock sale and Treasury interest owes $489", () => {
    const result = returnFor("SC", 2025, "single", {
      primaryAge: 71,
      form1099Rs: [pension(18_000, { governmentRetirementType: "uniformed_services" }), pension(29_500, { iraSepSimple: true })],
      ssa1099s: [{ box5NetBenefitsCents: cents(25_200), recipient: "primary" }],
      form1099Ints: interest(410, 1_240),
      form1099Divs: [
        { id: "d", payer: "Synthetic Fund", box1aOrdinaryDividendsCents: cents(1_500), box1bQualifiedDividendsCents: cents(1_350) },
      ],
      capitalLots: [
        {
          id: "lot",
          source: "1099-b",
          broker: "Synthetic Broker",
          owner: "primary",
          term: "long",
          description: "300 shares",
          dateAcquired: "2015-03-02",
          dateSold: "2025-09-15",
          proceedsCents: cents(21_000),
          costBasisCents: cents(13_000),
        },
      ],
    });
    expect(result.federal.taxableIncomeCents).toBe(cents(56_624));
    expect([taxable(result), tax(result)]).toEqual([18_890, 489]);
  });

  it("itemizing couple with one spouse working in North Carolina: $67,880 taxable and a $1,500 state tax addback", () => {
    const result = returnFor("SC", 2025, "mfj", {
      w2s: [wage("primary", "NC", 68_000), wage("spouse", "SC", 41_000)],
      form1099Ints: interest(240),
      scheduleA: {
        stateAndLocalTaxesCents: cents(4_300),
        realEstateTaxesCents: cents(3_200),
        mortgageInterestCents: cents(19_000),
        mortgageAverageBalanceCents: cents(310_000),
        charitableCashCents: cents(6_500),
      },
      ...kids(4),
      partYearStates: [residency("SC", "full_year"), residency("NC", "nonresident", 68_000)],
    });
    const home = stateRow(result, "SC");
    expect(home.lines.find(({ line }) => line === "a")?.amountCents).toBe(cents(1_500));
    expect(home.taxableIncomeCents).toBe(cents(67_880));
    expect(home.apportionedTaxBeforeCreditsCents).toBe(cents(3_429 - 287));
    expect([home.otherStateTaxCreditCents / 100, home.totalTaxCents / 100]).toEqual([2_163, 979]);
    const away = stateRow(result, "NC");
    expect([away.taxableIncomeCents / 100, away.totalTaxCents / 100]).toEqual([50_883, 2_163]);
  });
});
