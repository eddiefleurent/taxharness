import { describe, expect, it } from "vitest";
import { mapHousehold, mergeExtractedInput } from "../../scripts/eval/taxcalcbench/mapper.js";
import { includeRentalTrades } from "../../scripts/eval/taxcalcbench/rental-qbi.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { FORM_8582_FIELDS, mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const wages = { owner: "primary", id: "a", employer: "Synthetic", box1WagesCents: 30000000, box2FedWithheldCents: 0 };
const base = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar", w2s: [wages] } as const;
const fixture = (data: Record<string, unknown>) => ({ input: { return_data: { irs1040: { filing_status: "single" }, ...data } } });

describe("income sources and document replay", () => {
  it("keeps Alaska dividends on 8g, separate from MISC and earned wages", () => {
    for (const cents of [0, 165000, 165049, 165050]) {
      const { input } = mapHousehold(fixture({ irs1040_schedule1: { alaska_permanent_dividend_tp_input: { value: cents / 100 } } }), "us", {
        documents: { form1099Miscs: [{ id: "other", payer: "Synthetic", box3OtherIncomeCents: 12000 }] },
      });
      const result = calculateReturn(input);
      const sheet = buildFilingTransferSheet(result);
      const fields = mapSchedule1Fields(input, result).text;
      const alaska = sheet.find((row) => row.line === "Sch 1 L8g");
      expect(alaska?.amountCents ?? 0).toBe(cents === 0 ? 0 : cents === 165050 ? 165100 : 165000);
      expect(fields[SCHEDULE_1_FIELDS.line8gAlaskaDividends]).toBe(cents === 0 ? undefined : cents === 165050 ? "1,651" : "1,650");
      expect(fields[SCHEDULE_1_FIELDS.line8zOtherIncome]).toBe("120");
      expect(result.federal.agiCents).toBe(cents === 0 ? 12000 : cents === 165050 ? 177100 : 177000);
      expect(result.federal.wagesCents).toBe(0);
      expect(result.federal.scheduleCNetProfitCents).toBe(0);
    }
  });
  it("keeps cash receipts separate from NEC, W-2 wage limitations and business expenses", () => {
    const q = fixture({
      irs1040_schedulec: [
        {
          who_applies_to: "taxpayer",
          schc_at_risk: true,
          material_participate: true,
          qualified_business: true,
          gross_receipts_cash: 1000,
          wages_paid: 9000,
          office_expense: 200,
          vehicle_info_group: [{ vehicle_standard_mileage: true, vehicle_business_miles: 100, vehicle_commuting_miles: 800 }],
          other_expense_detail: [{ other_expense_detail_amt: 30 }],
          business_home_area: 100,
          total_home_area: 800,
        },
      ],
    });
    const { input } = mapHousehold(q, "us");
    const merged = mergeExtractedInput(
      input,
      TaxReturnInputSchema.parse({ ...base, form1099Necs: [{ id: "job", payer: "Synthetic", box1NonemployeeCompensationCents: 100000 }] }),
    );
    expect(merged.qbiW2WagesCents).toBe(900000);
    expect(calculateReturn(merged).federal.scheduleCNetProfitCents).toBe(120000);
  });
  it("uses net qualifying rental profit after loss limitations and keeps disallowed losses out of QBI", () => {
    const rental = { atRisk: true, propertyType: "Self-rental", qualified_business: true, isQBI: true };
    const q = fixture({
      scherentslist: [
        { ...rental, otherIncome: 2000 },
        { ...rental, otherIncome: 1200, advertising: 9000 },
        { propertyType: "Royalties", royalty_passive_portfolio: "Passive", otherIncome: 800 },
      ],
    });
    const { input } = mapHousehold(q, "us");
    const merged = mergeExtractedInput(input, TaxReturnInputSchema.parse({ ...base, w2s: [{ ...wages, box1WagesCents: 9000000 }] }));
    const result = calculateReturn(includeRentalTrades(merged, q));
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(200000);
    expect(result.federal.passiveLossDisallowedCents).toBe(700000);
    expect(result.federal.qbiDeductionCents).toBe(24000);
  });
  it("recharacterizes only positive net self-rental income, with no investment tax on that amount", () => {
    for (const treatment of [false, true]) {
      const input = TaxReturnInputSchema.parse({
        ...base,
        passiveActivities: [
          { currentIncomeOrLossCents: 1200000, priorSuspendedLossCents: 200000, selfRentalRecharacterization: treatment },
          { currentIncomeOrLossCents: -400000, selfRentalRecharacterization: true },
        ],
      });
      const result = calculateReturn(input);
      expect(result.federal.form8582?.activities.map((a) => a.treatedAsNonPassive)).toEqual([treatment, false]);
      expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(treatment ? 1000000 : 600000);
      expect(result.federal.niitCents).toBe(treatment ? 0 : 22800);
      const form = mapForm8582Fields(input, result);
      expect(form.divergence).toBeUndefined();
      if (treatment) expect(Number(form.text[FORM_8582_FIELDS.line2aOtherIncome] ?? 0)).toBe(0);
    }
  });
});

it("counts a self-supporting qualifying child for EIC without making the child a dependent", () => {
  const { input } = mapHousehold(
    {
      input: {
        return_data: {
          has_ssn: true,
          irs1040: {
            filing_status: "single",
            tp_date_of_birth: "1980-10-20",
            dependent_detail: [
              {
                dependent_date_of_birth: "2005-04-15",
                dependent_us_citizen_national_or_resident_alien: true,
                dependent_months_lived_in_us: 12,
                dependent_student_for_5_plus_months: true,
                dependent_supported_themselves: true,
                dependent_supported_by_tp: false,
              },
            ],
          },
        },
      },
    },
    "us",
    { documents: { w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 1500000, box2FedWithheldCents: 0 }] } },
  );
  expect(input.earnedIncomeCredit?.qualifyingChildrenCount).toBe(1);
  expect(input.federalDependentCredits?.dependents ?? []).toEqual([]);
  const result = calculateReturn(input);
  expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
  expect(result.federal.childTaxCreditAndOdcCents).toBe(0);
  expect(result.invariants).toEqual([]);
});

it("surfaces the disability retirement assumption to the interview, computation and filing gate", async () => {
  const { filingReadiness } = await import("../../src/tax/filing-readiness.js");
  const { planInterview } = await import("../../src/tax/interview/plan.js");
  for (const [code, ira, expected] of [
    ["3", false, true],
    [" 3D ", false, true],
    ["3", true, false],
    ["7", false, false],
  ] as const) {
    const distribution = {
      id: "r",
      payer: "Synthetic",
      box1GrossDistributionCents: 120000,
      box2aTaxableAmountCents: 120000,
      box7DistributionCode: code,
      iraSepSimple: ira,
    };
    const draft = { ...base, w2s: [], form1099Rs: [distribution, { ...distribution, id: "s" }] };
    const result = calculateReturn(draft);
    const reasons = filingReadiness(draft, result);
    expect(result.warnings.filter((w) => w.code === "DISABILITY_PENSION_REVIEW")).toHaveLength(expected ? 1 : 0);
    expect(reasons.reasons.some((w) => w.code === "DISABILITY_PENSION_REVIEW")).toBe(expected);
    if (expected) expect(reasons.status).toBe("draft");
    expect(planInterview(draft).review.some((message) => message.includes("minimum retirement age"))).toBe(expected);
  }
});

it("resolves NYC under-4 care expenses through kept dependent rows when the first dependent row is skipped", () => {
  const dependent = (dob: string, extra: Record<string, unknown> = {}) => ({
    dependent_date_of_birth: dob,
    dependent_us_citizen_national_or_resident_alien: true,
    dependent_months_lived_in_us: 12,
    dependent_supported_by_tp: true,
    ...extra,
  });
  const { input } = mapHousehold(
    {
      input: {
        return_data: {
          has_ssn: true,
          irs1040: {
            filing_status: "head_of_household",
            tp_date_of_birth: "1980-10-20",
            dependent_detail: [dependent("2000-04-15", { dependent_married: true }), dependent("2023-06-15")],
          },
          irs2441: {
            qualifying_person_grp: [
              { person: "dependent_detail#dependent_1", qualifying_expenses_paid: 999 },
              { person: "dependent_detail#dependent_2", qualifying_expenses_paid: 2450 },
            ],
          },
        },
        ny_tax_return: {
          ny_return_data: {
            ny_process_bo: { ny_composition: { ny_composition_forms: { form_IT201: { tp_full_year_nyc_resident: "yes" } } } },
          },
        },
      },
    },
    "ny",
    { documents: { w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 2000000, box2FedWithheldCents: 0 }] } },
  );
  expect(input.federalDependentCredits?.dependents ?? []).toHaveLength(1);
  expect(input.nyLocalResidency?.nycUnder4CareExpensesCents).toBe(245000);
  expect(calculateReturn(input).invariants).toEqual([]);
});

it("nets recognized casualty gains against qualified disaster losses after the per-event $500 floor", () => {
  const lossAsset = { cost: 10000, beforeFMV: 10000, afterFMV: 0, insurance: 0, casualtyInstance: "1", propertyUse: "P" };
  const gainAsset = (insurance: number) => ({
    cost: 1000,
    beforeFMV: 1000,
    afterFMV: 1000,
    insurance,
    casualtyInstance: "1",
    propertyUse: "P",
  });
  const run = (insurance: number) =>
    mapHousehold(
      fixture({ f4684caslist: [{ lossType: "Q", FEMADisasterDecNum: "synthetic" }], f4684list: [lossAsset, gainAsset(insurance)] }),
      "us",
    );
  const mixed = run(5000);
  expect(mixed.input.qualifiedDisasterLossCents).toBe(550000);
  expect(mixed.warnings.some((warning) => warning.includes("excess gain"))).toBe(false);
  const equal = run(10500);
  expect(equal.input.qualifiedDisasterLossCents).toBe(0);
  expect(equal.warnings.some((warning) => warning.includes("excess gain"))).toBe(false);
  const excess = run(20000);
  expect(excess.input.qualifiedDisasterLossCents).toBe(0);
  expect(excess.warnings.some((warning) => warning.includes("excess gain"))).toBe(true);
});
