import { describe, expect, it } from "vitest";
import { mapNcD400Fields, mapNcSchedulePnFields, NC_D400_FIELDS, NC_SCHEDULE_PN_FIELDS } from "../../../src/export/states/nc-field-maps.js";
import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { filingReadiness } from "../../../src/tax/filing-readiness.js";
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

const NC_RATE_PER_100K = { 2022: 4_990, 2023: 4_750, 2024: 4_500, 2025: 4_250, 2026: 3_990 } as const;
const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const ncTax = (year: (typeof YEARS)[number], taxableDollars: number) =>
  Math.floor((taxableDollars * NC_RATE_PER_100K[year] + 50_000) / 100_000);

describe("worked answers the NC Department of Revenue published for its 2025 volunteer preparer exercise", () => {
  const retirees: Extra = {
    primaryAge: 68,
    spouseAge: 67,
    w2s: [wage("spouse", "NC", 38_000)],
    form1099Rs: [
      pension(48_400, { governmentRetirementType: "bailey" }),
      pension(12_700, { governmentRetirementType: "other" }),
      pension(17_000, { owner: "spouse", governmentRetirementType: "other" }),
    ],
    form1099Ints: interest(1_500),
    ssa1099s: [{ box5NetBenefitsCents: cents(35_000), recipient: "primary" }],
    ncUseTaxCents: cents(25),
    ...taxedRefund(329),
  };

  it("one-child head of household: $12,853 taxable and $546 tax", () => {
    const result = returnFor("NC", 2025, "hoh", { w2s: [wage("primary", "NC", 34_478)], ...kids(9) });
    expect(dollarsOn(result, "10b")).toBe(2_500);
    expect([taxable(result), tax(result)]).toEqual([12_853, 546]);
  });

  it("retired couple: a Bailey pension, Social Security and the state refund come off on line 9", () => {
    const result = returnFor("NC", 2025, "mfj", retirees);
    expect(dollarsOn(result, "6")).toBe(147_679);
    expect(dollarsOn(result, "9")).toBe(78_479);
    expect([taxable(result), tax(result)]).toEqual([43_700, 1_857]);
  });

  it("couple living in South Carolina with one spouse working in North Carolina: Schedule PN 0.3821 and $1,084 tax", () => {
    const result = returnFor("SC", 2025, "mfj", {
      w2s: [wage("primary", "SC", 56_800), wage("spouse", "NC", 35_250)],
      form1099Ints: interest(212),
      form1099Rs: [pension(62_100, { governmentRetirementType: "uniformed_services" })],
      partYearStates: [residency("SC", "full_year"), residency("NC", "nonresident", 35_250)],
    });
    const row = stateRow(result, "NC");
    const line = (id: string) => (row.lines.find((entry) => entry.line === id)?.amountCents ?? 0) / 100;
    expect([line("6"), line("9"), line("12b")]).toEqual([154_362, 62_100, 66_762]);
    expect(row.apportionmentRatio).toBe(0.3821);
    expect([row.taxableIncomeCents / 100, row.totalTaxCents / 100]).toEqual([25_510, 1_084]);
  });

  it("couple who moved in on July 1: Schedule PN 0.7058 and $2,828 tax", () => {
    const draft: Extra = {
      w2s: [wage("primary", "NC", 115_276)],
      form1099Rs: [pension(24_000, { governmentRetirementType: "bailey" })],
      ncScheduleSAdditionsCents: cents(5_000),
      ...kids(12),
      partYearStates: [residency("NC", "part_year", 84_888)],
    };
    const row = stateRow(returnFor("NC", 2025, "mfj", draft), "NC");
    expect(row.apportionmentRatio).toBe(0.7058);
    expect([row.taxableIncomeCents / 100, row.totalTaxCents / 100]).toEqual([66_540, 2_828]);
  });
});

describe("D-400 Schedule S Part B", () => {
  it("taking a taxable refund, a Bailey pension or uniformed services retired pay leaves NC tax where it was", () => {
    runProperty({
      name: "NC Schedule S exempt income leaves tax unchanged",
      runs: 60,
      baseSeed: 0x4e_4353,
      generate: (rng) => ({ year: rng.pick(YEARS), wages: rng.int(20_000, 200_000), amount: rng.int(1, 3_000) }),
      check: ({ year, wages, amount }) => {
        const base = returnFor("NC", year, "single", { w2s: [wage("primary", "NC", wages)] });
        expect(tax(base)).toBe(ncTax(year, Math.max(0, wages - 12_750)));
        for (const extra of [
          taxedRefund(amount),
          { form1099Rs: [pension(amount, { governmentRetirementType: "bailey" as const })] },
          { form1099Rs: [pension(amount, { governmentRetirementType: "uniformed_services" as const })] },
        ]) {
          const result = returnFor("NC", year, "single", { w2s: [wage("primary", "NC", wages)], ...extra });
          expect(result.federal.agiCents).toBe(cents(wages + amount));
          expect([taxable(result), tax(result)]).toEqual([taxable(base), tax(base)]);
        }
        const deducted = returnFor("NC", year, "single", {
          w2s: [wage("primary", "NC", wages)],
          ncScheduleSDeductionsCents: cents(amount),
        });
        expect(taxable(deducted)).toBe(Math.max(0, wages - 12_750 - amount));
      },
    });
  });

  it("asks what kind of pension it is until every pension is marked", () => {
    const asked = returnFor("NC", 2025, "single", { form1099Rs: [pension(30_000)] });
    const answered = returnFor("NC", 2025, "single", { form1099Rs: [pension(30_000, { governmentRetirementType: "other" })] });
    expect(codes(asked)).toContain("STATE_GOVERNMENT_RETIREMENT_REVIEW");
    expect(codes(answered)).not.toContain("STATE_GOVERNMENT_RETIREMENT_REVIEW");
    expect(tax(asked)).toBe(tax(answered));
  });

  it("prints every Part B deduction on D-400 line 9, Social Security included", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      w2s: [wage("primary", "NC", 60_000)],
      form1099Ints: interest(0, 1_000),
      ssa1099s: [{ box5NetBenefitsCents: cents(20_000), recipient: "primary" }],
      ...taxedRefund(400),
    };
    const result = returnFor("NC", 2025, "single", draft);
    expect(result.federal.agiCents).toBe(cents(60_000 + 1_000 + 17_000 + 400));
    expect(mapNcD400Fields(draft, result.state, result).text[NC_D400_FIELDS.deductionsFromAgi]).toBe("18400");
  });
});

describe("D-400 Schedule A", () => {
  const itemized = (year: (typeof YEARS)[number], status: "mfj" | "mfs", propertyTax: number, extra: Extra["scheduleA"] = {}) =>
    returnFor("NC", year, status, {
      w2s: [wage("primary", "NC", 150_000)],
      ...(extra.gamblingLossesCents ? { gamblingWinningsCents: cents(9_000) } : {}),
      scheduleA: { mortgageInterestCents: cents(4_000), realEstateTaxesCents: cents(propertyTax), otherItemizedCents: 0, ...extra },
    });

  it.each([
    [2022, "mfs", 9_000, 9_000],
    [2023, "mfs", 9_000, 9_000],
    [2024, "mfs", 9_000, 9_000],
    [2025, "mfs", 9_000, 10_000],
    [2022, "mfj", 14_000, 14_000],
    [2024, "mfj", 14_000, 14_000],
    [2025, "mfj", 14_000, 18_000],
    [2026, "mfj", 14_000, 18_000],
  ] as const)("%i %s with 4,000 dollars of mortgage interest and %i of property tax allows %i", (year, status, propertyTax, allowed) => {
    const result = itemized(year, status, propertyTax, { charitableCashCents: cents(15_000) });
    const charity = year === 2026 ? 15_000 - 750 : 15_000;
    expect(dollarsOn(result, "11")).toBe(allowed + charity);
  });

  it.each([
    [2024, 0],
    [2025, 6_000],
  ] as const)("%i gambling losses of 6,000 dollars add %i", (year, allowed) => {
    const extra = { charitableCashCents: cents(22_000) };
    const without = itemized(year, "mfj", 2_000, extra);
    const withLosses = itemized(year, "mfj", 2_000, { ...extra, gamblingLossesCents: cents(6_000) });
    expect(dollarsOn(withLosses, "11") - dollarsOn(without, "11")).toBe(allowed);
  });

  it("couple itemizing with out-of-state municipal interest: $94,494 taxable and $4,016 tax", () => {
    const result = returnFor("NC", 2025, "mfj", {
      w2s: [wage("primary", "NC", 125_320)],
      form1099Ints: [{ id: "m", payer: "Synthetic Fund", box1InterestCents: 0, box8TaxExemptInterestCents: cents(150), state: "VA" }],
      scheduleA: {
        stateAndLocalTaxesCents: cents(4_000),
        mortgageInterestCents: cents(14_500),
        realEstateTaxesCents: cents(1_650),
        charitableCashCents: cents(5_725),
        medicalExpensesCents: cents(17_500),
      },
      ...kids(10, 14),
    });
    expect(dollarsOn(result, "11")).toBe(29_976);
    expect([taxable(result), tax(result)]).toEqual([94_494, 4_016]);
  });
});

describe("D-400 Schedule PN", () => {
  it("divides gross income, before any federal adjustment, by gross income", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      w2s: [wage("primary", "NC", 36_000), wage("primary", "SC", 40_000)],
      form1099Ints: interest(600),
      studentLoanInterest: { interestPaidCents: cents(2_000) },
      partYearStates: [residency("NC", "part_year", 36_300)],
    };
    const result = returnFor("NC", 2025, "single", draft);
    const row = stateRow(result, "NC");
    expect(result.federal.agiCents).toBe(cents(74_600));
    expect(row.apportionmentRatio).toBe(0.4739);
    expect([row.taxableIncomeCents / 100, row.totalTaxCents / 100]).toEqual([29_311, 1_246]);
    const pn = mapNcSchedulePnFields(draft, row, result, draft.partYearStates?.[0]).text;
    expect(pn[NC_SCHEDULE_PN_FIELDS.line23AllIncome]).toBe("76600");
  });
});

describe("85% bonus depreciation addback", () => {
  const rental = (additions: number, extra: Extra = {}): Extra => ({
    w2s: [wage("primary", "NC", 80_000)],
    scheduleEProperties: [{ id: "p1", rentsReceivedCents: cents(12_000), activeRentalParticipation: true }],
    form4562: {
      assets: [
        {
          description: "Appliances",
          activity: "scheduleE",
          costBasisCents: cents(2_400),
          placedInServiceDate: "2024-03-20",
          recoveryPeriodYears: 5,
          bonusEligible: true,
        },
      ],
    },
    ncScheduleSAdditionsCents: cents(additions),
    ...extra,
  });

  it("names 85% of the $1,440 bonus and stops once $1,224 is entered or the reader confirms", () => {
    const missing = returnFor("NC", 2024, "single", rental(0));
    const warning = missing.state.warnings.find(({ code }) => code === "NC_BONUS_DEPRECIATION_ADDBACK_REVIEW");
    expect(warning?.message).toContain("$1,224");
    const entered = returnFor("NC", 2024, "single", rental(1_224));
    expect(codes(entered)).not.toContain("NC_BONUS_DEPRECIATION_ADDBACK_REVIEW");
    expect(taxable(entered) - taxable(missing)).toBe(1_224);
    const reasons = (extra: Extra) => {
      const draft: TaxReturnInputDraft = { taxYear: 2024, filingStatus: "single", state: "NC", ...rental(0, extra) };
      return filingReadiness(draft, calculateReturn(draft)).reasons.map(({ code }) => code);
    };
    expect(reasons({})).toContain("NC_BONUS_DEPRECIATION_ADDBACK_REVIEW");
    expect(reasons({ reviewedWarnings: ["NC_BONUS_DEPRECIATION_ADDBACK_REVIEW"] })).not.toContain("NC_BONUS_DEPRECIATION_ADDBACK_REVIEW");
  });
});
