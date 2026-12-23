import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapScheduleAFields, SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import { mapScheduleFFields, SCHEDULE_F_FIELDS } from "../../src/export/federal/f1040sf-fields.js";
import { mapScheduleJFields, SCHEDULE_J_FIELDS } from "../../src/export/federal/f1040sj-fields.js";
import { FORM_2106_FIELDS, mapForm2106Fields } from "../../src/export/federal/f2106-fields.js";
import { FORM_3903_FIELDS, mapForm3903Fields } from "../../src/export/federal/f3903-fields.js";
import { FORM_4684_FIELDS, mapForm4684Fields } from "../../src/export/federal/f4684-fields.js";
import { FORM_4797_FIELDS, FORM_4797_PART2_LINE10_ROWS, mapForm4797Fields } from "../../src/export/federal/f4797-fields.js";
import { FORM_8997_FIELDS, mapForm8997Fields } from "../../src/export/federal/f8997-fields.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import {
  ExportReconciliationError,
  reconcileOfficialPdfFields,
  reconcileTransferSheet,
} from "../../src/export/reconcile/runtime-reconcile.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number): number => dollars * 100;

function calc(overrides: Partial<TaxReturnInputDraft>, roundingMode: RoundingMode = "cents") {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode,
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(110_000), box2FedWithheldCents: d(20_000) }],
    ...overrides,
  });
  return { input, result: calculateReturn(input) };
}

function bumpRow(sheet: ReturnType<typeof buildFilingTransferSheet>, form: string, line: string) {
  return sheet.map((row) => (row.form === form && row.line === line ? { ...row, amountCents: row.amountCents + 1 } : row));
}

describe("Runtime PDF reconciliation for 2025 federal forms", () => {
  it("reconciles f1040sf, f1040sj, f2106, f3903, and Schedule 1 Part II lines 12, 14, 24h, 24i", () => {
    const { input, result } = calc({
      w2s: [{ id: "w1", owner: "primary", employer: "Coop", box1WagesCents: d(20_000), box2FedWithheldCents: d(3_000) }],
      scheduleF: { raisedProductsSalesCents: d(220_000), otherFarmExpensesCents: d(40_000) },
      scheduleJ: {
        electedFarmIncomeCents: d(120_000),
        baseYear1TaxableIncomeCents: d(10_000),
        baseYear1TaxCents: d(1_000),
        baseYear2TaxableIncomeCents: d(12_000),
        baseYear2TaxCents: d(1_220),
        baseYear3TaxableIncomeCents: d(15_000),
        baseYear3TaxCents: d(1_568),
      },
      form2106: {
        category: "reservist",
        occupation: "Reservist",
        travelExpensesCents: d(2_400),
        mealsExpensesCents: d(600),
        reservistMilesFromHome: 180,
      },
      form3903: {
        activeDutyMilitaryOrder: true,
        householdGoodsCents: d(3_200),
        travelAndLodgingCents: d(1_100),
        employerReimbursementsCents: d(500),
      },
      legalFeeAdjustments: {
        discriminationLegalFeesCents: d(4_000),
        discriminationTaxableAwardCents: d(12_000),
        whistleblowerLegalFeesCents: d(1_500),
        whistleblowerTaxableAwardCents: d(5_000),
      },
    });
    expect(result.invariants).toEqual([]);
    const s1 = mapSchedule1Fields(input, result);
    const sf = mapScheduleFFields(input, result);
    const sj = mapScheduleJFields(input, result);
    const f2106 = mapForm2106Fields(input, result);
    const f3903 = mapForm3903Fields(input, result);

    const clean: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040s1: s1, f1040sf: sf, f1040sj: sj, f2106, f3903 }, clean, input);
    expect(clean).toEqual([]);

    for (const field of [
      SCHEDULE_1_FIELDS.line12Form2106,
      SCHEDULE_1_FIELDS.line14MovingExpenses,
      SCHEDULE_1_FIELDS.line24hDiscriminationLegalFees,
      SCHEDULE_1_FIELDS.line24iWhistleblowerLegalFees,
    ]) {
      const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
      reconcileSupportingForms(result, { f1040s1: { ...s1, text: { ...s1.text, [field]: "1.00" } } }, issues);
      expect(issues).toContainEqual({ scope: "supporting", code: "line_mismatch", field });
    }

    const sfIssues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(
      result,
      { f1040sf: { ...sf, text: { ...sf.text, [SCHEDULE_F_FIELDS.line33TotalExpenses]: "1.00" } } },
      sfIssues,
    );
    expect(sfIssues).toContainEqual({ scope: "supporting", code: "line_mismatch", field: SCHEDULE_F_FIELDS.line33TotalExpenses });

    const sjIssues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(
      result,
      { f1040sj: { ...sj, text: { ...sj.text, [SCHEDULE_J_FIELDS.line23ScheduleJTax]: "1.00" } } },
      sjIssues,
    );
    expect(sjIssues).toContainEqual({ scope: "supporting", code: "line_mismatch", field: SCHEDULE_J_FIELDS.line23ScheduleJTax });

    const f2106Issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(
      result,
      { f2106: { ...f2106, text: { ...f2106.text, [FORM_2106_FIELDS.line10TotalExpenses]: "1.00" } } },
      f2106Issues,
    );
    expect(f2106Issues).toContainEqual({ scope: "supporting", code: "line_mismatch", field: FORM_2106_FIELDS.line10TotalExpenses });

    const f3903Issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(
      result,
      { f3903: { ...f3903, text: { ...f3903.text, [FORM_3903_FIELDS.line5Deduction]: "1.00" } } },
      f3903Issues,
    );
    expect(f3903Issues).toContainEqual({ scope: "supporting", code: "line_mismatch", field: FORM_3903_FIELDS.line5Deduction });
  });

  it("reconciles Schedule A line 16 with IRWE, IRC 1341, excess educator, and Form 4684 Section B without misclassifying as disaster", () => {
    const { input, result } = calc({
      taxYear: 2026,
      gamblingWinningsCents: d(4_000),
      scheduleA: { stateAndLocalTaxesCents: d(10_000), mortgageInterestCents: d(12_000), gamblingLossesCents: d(2_000) },
      educatorExpenses: { primaryEligibleEducator: true, primaryExpensesCents: d(1_100) },
      form2106: { category: "impairment_related", occupation: "Analyst", otherBusinessExpensesCents: d(3_500) },
      irc1341Repayment: { repaidAmountCents: d(10_000), priorYearTaxReductionCents: d(1_000) },
      form4684: {
        sectionAEvents: [],
        sectionBEvents: [
          {
            description: "Fraudulent Investment Scheme",
            dateAcquired: "2023-03-01",
            discoveryYear: 2026,
            costOrAdjustedBasisCents: d(12_000),
            insuranceOrReimbursementCents: d(2_000),
            fmvBeforeCents: d(12_000),
            fmvAfterCents: 0,
            isTotalLossOrTheft: true,
            holdingPeriod: "long",
            propertyCategory: "income_producing",
            profitMotivated: true,
          },
        ],
      },
    });
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleA?.impairmentRelatedWorkExpensesCents).toBeGreaterThan(0);
    expect(result.federal.scheduleA?.irc1341DeductionCents).toBeGreaterThan(0);
    expect(result.federal.scheduleA?.excessEducatorExpensesCents).toBeGreaterThan(0);
    expect(result.federal.form4684?.sectionBScheduleALine16LossCents).toBeGreaterThan(0);

    const sa = mapScheduleAFields(input, result);
    const clean: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040sa: sa }, clean, input);
    expect(clean).toEqual([]);

    const mutatedIssues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040sa: { ...sa, text: { ...sa.text, [SCHEDULE_A_FIELDS.line16Other]: "1.00" } } }, mutatedIssues);
    expect(mutatedIssues).toContainEqual({ scope: "supporting", code: "line_mismatch", field: SCHEDULE_A_FIELDS.line16Other });
  });

  it("reconciles Form 4797 and Form 8997 totals and overflow continuations", () => {
    const { input, result } = calc({
      traderMtm: {
        hasSection475Election: true,
        electionDate: "2025-01-01",
        adjustments: [1, 2, 3, 4, 5].map((n) => ({
          description: `MTM Lot ${n}`,
          dateAcquired: "2025-01-10",
          dateSold: "2025-12-31",
          proceedsCents: d(10_000 + n * 100),
          costBasisCents: d(11_000),
        })),
      },
      opportunityZones: {
        beginningHoldings: [
          {
            qofEin: "84-1111111",
            dateAcquired: "2023-02-01",
            description: "QOF Beginning",
            shortTermDeferredGainCents: d(5_000),
            longTermDeferredGainCents: d(20_000),
          },
        ],
        currentYearDeferrals: [1, 2, 3, 4, 5, 6].map((n) => ({
          qofEin: `84-222222${n}`,
          dateAcquired: "2025-06-01",
          description: `QOF Deferral ${n}`,
          shortTermDeferredGainCents: d(1_000),
          longTermDeferredGainCents: d(2_000),
        })),
        inclusionEvents: [
          {
            qofEin: "84-1111111",
            dateAcquired: "2023-02-01",
            description: "QOF Inclusion",
            shortTermDeferredGainCents: d(500),
            longTermDeferredGainCents: d(3_000),
          },
        ],
        endingHoldings: [],
      },
    });
    expect(result.invariants).toEqual([]);
    const f4797 = mapForm4797Fields(input, result);
    const f8997 = mapForm8997Fields(input, result);
    expect(f4797.continuations?.length).toBe(1);
    expect(f8997.continuations?.length).toBeGreaterThanOrEqual(1);

    reconcileOfficialPdfFields(input, result, { supportingForms: { f4797, f8997 } });

    const last4797Row = FORM_4797_PART2_LINE10_ROWS[3];
    const missing4797Cont: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f4797: { ...f4797, continuations: [] } }, missing4797Cont);
    expect(missing4797Cont).toContainEqual({ scope: "supporting", code: "continuation_missing", field: last4797Row.gainLoss });

    const bad4797Total: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f4797: { ...f4797, text: { ...f4797.text, [FORM_4797_FIELDS.line17]: "1.00" } } }, bad4797Total);
    expect(bad4797Total).toContainEqual({ scope: "supporting", code: "line_mismatch", field: FORM_4797_FIELDS.line17 });

    const bad8997Total: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(
      result,
      { f8997: { ...f8997, text: { ...f8997.text, [FORM_8997_FIELDS.part2TotalLongTerm]: "1.00" } } },
      bad8997Total,
    );
    expect(bad8997Total).toContainEqual({ scope: "supporting", code: "line_mismatch", field: FORM_8997_FIELDS.part2TotalLongTerm });
  });

  it("reconciles Form 4797 Part II sum in wholeDollar mode with fractional-cent entries", () => {
    const { input, result } = calc(
      {
        traderMtm: {
          hasSection475Election: true,
          electionDate: "2025-01-01",
          adjustments: [
            { description: "MTM A", dateAcquired: "2025-01-10", dateSold: "2025-12-31", proceedsCents: 10_040, costBasisCents: 0 },
            { description: "MTM B", dateAcquired: "2025-02-10", dateSold: "2025-12-31", proceedsCents: 10_040, costBasisCents: 0 },
          ],
        },
      },
      "wholeDollar",
    );
    expect(result.invariants).toEqual([]);
    const f4797 = mapForm4797Fields(input, result);
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f4797 } })).not.toThrow();
  });
});

describe("Transfer Sheet rows and reconciliation for specialized federal forms", () => {
  it("emits and verifies rows for Schedule 1 Part II, Schedule J, Form 2106, Form 3903, Form 4684, Form 8997, IRC 1341, and Oil & Gas", () => {
    const caseA = calc({
      w2s: [{ id: "w1", owner: "primary", employer: "Coop", box1WagesCents: d(30_000), box2FedWithheldCents: d(4_000) }],
      scheduleF: { raisedProductsSalesCents: d(220_000), otherFarmExpensesCents: d(40_000) },
      scheduleJ: {
        electedFarmIncomeCents: d(120_000),
        baseYear1TaxableIncomeCents: d(10_000),
        baseYear1TaxCents: d(1_000),
        baseYear2TaxableIncomeCents: d(12_000),
        baseYear2TaxCents: d(1_220),
        baseYear3TaxableIncomeCents: d(15_000),
        baseYear3TaxCents: d(1_568),
      },
      form2106: { category: "reservist", occupation: "Reservist", travelExpensesCents: d(2_000), reservistMilesFromHome: 150 },
      form3903: {
        activeDutyMilitaryOrder: true,
        householdGoodsCents: d(2_500),
        travelAndLodgingCents: d(500),
        employerReimbursementsCents: 0,
      },
      legalFeeAdjustments: {
        discriminationLegalFeesCents: d(3_000),
        discriminationTaxableAwardCents: d(10_000),
        whistleblowerLegalFeesCents: d(1_000),
        whistleblowerTaxableAwardCents: d(4_000),
      },
      irc1341Repayment: { repaidAmountCents: d(20_000), priorYearTaxReductionCents: d(7_000) },
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Permian Well #1",
            isWorkingInterest: true,
            grossIncomeCents: d(80_000),
            operatingExpensesCents: d(10_000),
            intangibleDrillingCostsCents: d(25_000),
            costDepletionCents: 0,
          },
        ],
      },
    });
    const sheetA = buildFilingTransferSheet(caseA.result);
    expect(() => reconcileTransferSheet(caseA.result, sheetA)).not.toThrow();
    for (const [form, line] of [
      ["Form 1040", "Sch 1 L12"],
      ["Form 1040", "Sch 1 L14"],
      ["Form 1040", "Sch 1 L24h"],
      ["Form 1040", "Sch 1 L24i"],
      ["Schedule J", "2a"],
      ["Schedule J", "23 (1040 L16)"],
      ["Form 2106", "10"],
      ["Form 2106", "Sch 1 L12"],
      ["Form 3903", "3"],
      ["Form 3903", "5 (Sch 1 L14)"],
      ["IRC 1341", "Sch 3 L13b"],
      ["IRC 1341", "Benefit"],
      ["Oil & Gas", "IDC"],
      ["Oil & Gas", "Depletion"],
    ] as const) {
      expect(
        sheetA.some((row) => row.form === form && row.line === line),
        `${form} ${line}`,
      ).toBe(true);
      expect(() => reconcileTransferSheet(caseA.result, bumpRow(sheetA, form, line))).toThrow(ExportReconciliationError);
    }

    const caseB = calc({
      scheduleA: { stateAndLocalTaxesCents: d(10_000), mortgageInterestCents: d(12_000) },
      form4684: {
        sectionAEvents: [
          {
            description: "Federal Flood Event",
            disasterDate: "2025-06-15",
            femaDisasterCode: "DR-4810-TX",
            federallyDeclaredDisaster: true,
            isQualifiedDisasterLoss: false,
            properties: [
              {
                description: "Primary Residence",
                dateAcquired: "2019-04-01",
                costOrAdjustedBasisCents: d(300_000),
                insuranceOrReimbursementCents: d(10_000),
                fmvBeforeCents: d(320_000),
                fmvAfterCents: d(280_000),
              },
            ],
          },
        ],
        sectionBEvents: [
          {
            description: "Fraudulent Investment Scheme",
            dateAcquired: "2023-03-01",
            discoveryYear: 2025,
            costOrAdjustedBasisCents: d(12_000),
            insuranceOrReimbursementCents: d(2_000),
            fmvBeforeCents: d(12_000),
            fmvAfterCents: 0,
            isTotalLossOrTheft: true,
            holdingPeriod: "long",
            propertyCategory: "income_producing",
            profitMotivated: true,
          },
          {
            description: "Business Equipment Storm Damage",
            dateAcquired: "2022-01-15",
            discoveryYear: 2025,
            costOrAdjustedBasisCents: d(9_000),
            insuranceOrReimbursementCents: d(1_000),
            fmvBeforeCents: d(9_000),
            fmvAfterCents: 0,
            isTotalLossOrTheft: true,
            holdingPeriod: "long",
            propertyCategory: "business",
            profitMotivated: true,
          },
        ],
      },
      opportunityZones: {
        beginningHoldings: [
          {
            qofEin: "84-7654321",
            dateAcquired: "2023-02-01",
            description: "Midwest QOF LP",
            shortTermDeferredGainCents: d(5_000),
            longTermDeferredGainCents: d(40_000),
          },
        ],
        currentYearDeferrals: [
          {
            qofEin: "84-1234567",
            dateAcquired: "2025-06-01",
            description: "Coastal QOF LP",
            shortTermDeferredGainCents: 0,
            longTermDeferredGainCents: d(15_000),
          },
        ],
        inclusionEvents: [
          {
            qofEin: "84-7654321",
            dateAcquired: "2023-02-01",
            description: "Midwest QOF LP",
            shortTermDeferredGainCents: d(1_000),
            longTermDeferredGainCents: d(4_000),
          },
        ],
        endingHoldings: [],
      },
    });
    const sheetB = buildFilingTransferSheet(caseB.result);
    expect(() => reconcileTransferSheet(caseB.result, sheetB)).not.toThrow();
    for (const [form, line] of [
      ["Form 4684", "18 (Sch A L15)"],
      ["Form 4684", "Sec B (Sch A L16)"],
      ["Form 4684", "Sec B (Form 4797 L14)"],
      ["Form 8997", "Part I"],
      ["Form 8997", "Part II"],
      ["Form 8997", "Part III"],
      ["Form 8997", "Part IV"],
    ] as const) {
      expect(
        sheetB.some((row) => row.form === form && row.line === line),
        `${form} ${line}`,
      ).toBe(true);
      expect(() => reconcileTransferSheet(caseB.result, bumpRow(sheetB, form, line))).toThrow(ExportReconciliationError);
    }

    const f4684 = mapForm4684Fields(caseB.input, caseB.result);
    const f4797 = mapForm4797Fields(caseB.input, caseB.result);
    expect(f4684.text[FORM_4684_FIELDS.line18ScheduleALine15]).toMatch(/^\d[\d,]*\.\d{2}$/);
    reconcileOfficialPdfFields(caseB.input, caseB.result, { supportingForms: { f4684, f4797 } });
  });
});

describe("Form 8283 manual attachment gating in filing plans", () => {
  const itemizedBase = (nonCashDollars: number) =>
    calc({
      scheduleA: { stateAndLocalTaxesCents: d(10_000), mortgageInterestCents: d(12_000), charitableNonCashCents: d(nonCashDollars) },
    });

  it("omits Form 8283 manual attachment at or below $500", () => {
    const { input, result } = itemizedBase(500);
    const plan = buildFilingPlan(input, result);
    expect(plan.paperPacket.requiredAttachments.some((a) => a.includes("Form 8283"))).toBe(false);
  });

  it("includes Form 8283 in federal packet for non-cash gifts between $501 and $5,000 without appraisal notice", () => {
    const { input, result } = itemizedBase(1_500);
    expect(result.warnings.map((w) => w.code)).toContain("CHARITABLE_FORM_8283_SECTION_A_REVIEW");
    const plan = buildFilingPlan(input, result);
    const entries = plan.paperPacket.requiredAttachments.filter((a) => a.includes("Form 8283"));
    expect(entries.some((entry) => entry.includes("included in Federal packet"))).toBe(true);
    expect(entries.some((entry) => entry.includes("qualified appraisal"))).toBe(false);
  });

  it("includes Form 8283 and emits Section B qualified appraisal notice above $5,000", () => {
    const { input, result } = itemizedBase(7_500);
    expect(result.warnings.map((w) => w.code)).toContain("CHARITABLE_FORM_8283_APPRAISAL_REVIEW");
    const plan = buildFilingPlan(input, result);
    const entries = plan.paperPacket.requiredAttachments.filter((a) => a.includes("Form 8283"));
    expect(entries.some((entry) => entry.includes("included in Federal packet"))).toBe(true);
    expect(entries.some((entry) => entry.includes("Section B") && entry.includes("qualified appraisal"))).toBe(true);
  });

  it("omits Form 8283 manual attachment when standard deduction is used", () => {
    const { input, result } = calc({ scheduleA: { charitableNonCashCents: d(1_500) } });
    expect(result.federal.deductionUsed).toBe("standard");
    const plan = buildFilingPlan(input, result);
    expect(plan.paperPacket.requiredAttachments.some((a) => a.includes("Form 8283"))).toBe(false);
  });
});
