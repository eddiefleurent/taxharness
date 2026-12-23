import { describe, expect, it } from "vitest";
import { mapSchedule1AFields, SCHEDULE_1A_FIELDS } from "../../src/export/federal/f1040s1a-fields.js";
import { mapSchedule1A2026Fields, SCHEDULE_1A_2026_FIELDS } from "../../src/export/federal/f1040s1a-fields-2026.js";
import { mapScheduleCFields } from "../../src/export/federal/f1040sc-fields.js";
import { FORM_8863_FIELDS, mapForm8863Fields } from "../../src/export/federal/f8863-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);

function roundLine(cents: number, mode: RoundingMode): number {
  return mode === "wholeDollar" ? Math.round(cents / 100) * 100 : Math.round(cents);
}

function oracleRatio(remainingCents: number, widthCents: number): [string, string] {
  const thousandths = remainingCents >= widthCents ? 1000 : Math.round((remainingCents / widthCents) * 1000);
  return [String(Math.floor(thousandths / 1000)), String(thousandths % 1000).padStart(3, "0")];
}

function oracleTipsDeduction(claimedCents: number, magiCents: number, isMfj: boolean): number {
  const capped = Math.min(claimedCents, d(25_000));
  const threshold = isMfj ? d(300_000) : d(150_000);
  const excess = Math.max(0, magiCents - threshold);
  const steps = Math.floor(excess / d(1_000));
  return Math.max(0, capped - steps * d(100));
}

describe("Schedule 1-A and Form 8863 engine MAGI export and reconciliation", () => {
  it("exports Schedule 1-A with Form 2555 FEIE add-back and no SCHEDULE_1A_PHASEOUT_REVIEW divergence", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(200_000), box2FedWithheldCents: 0 }],
      foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(100_000) }],
      obbbDeductions: { qualifiedTipsCents: d(10_000) },
    };
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const s1a = mapSchedule1AFields(input, result);

    expect(result.federal.agiCents).toBe(d(100_000));
    expect(result.federal.obbbDeductions?.magiCents).toBe(d(200_000));
    expect(result.federal.obbbDeductions?.form2555ExclusionAddBackCents).toBe(d(100_000));
    expect(result.federal.obbbDeductions?.form2555HousingDeductionAddBackCents).toBe(0);
    expect(result.federal.obbbDeductions?.section911AddBackCents).toBe(d(100_000));
    expect(result.federal.obbbDeductionsCents).toBe(d(5_000));

    expect(s1a.divergence).toBeUndefined();
    expect(s1a.text[SCHEDULE_1A_FIELDS.line1Agi]).toBe("100,000.00");
    expect(s1a.text[SCHEDULE_1A_FIELDS.line2bForm2555Exclusion]).toBe("100,000.00");
    expect(s1a.text[SCHEDULE_1A_FIELDS.line2cForm2555HousingDeduction]).toBeUndefined();
    expect(s1a.text[SCHEDULE_1A_FIELDS.line2eTotalAdjustments]).toBe("100,000.00");
    expect(s1a.text[SCHEDULE_1A_FIELDS.line3Magi]).toBe("200,000.00");
    expect(s1a.text[SCHEDULE_1A_FIELDS.line38Total]).toBe("5,000.00");

    const issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(result, { f1040s1a: s1a }, issues, input);
    expect(issues).toEqual([]);
  });

  it("exports Form 8863 with Form 2555 MAGI and arithmetically consistent phaseout lines", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(185_000), box2FedWithheldCents: 0 }],
      foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(100_000) }],
      form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000), meetsAotcEligibility: true }] },
    };
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const f8863 = mapForm8863Fields(input, result);

    expect(result.federal.agiCents).toBe(d(85_000));
    expect(result.federal.form8863?.magiCents).toBe(d(185_000));
    expect(result.federal.form8863?.section911AddBackCents).toBe(d(100_000));
    expect(result.federal.form8863?.phasedOutAotcCents).toBe(0);

    expect(f8863.text[FORM_8863_FIELDS.line3]).toBe("185,000.00");
    expect(f8863.text[FORM_8863_FIELDS.line4]).toBe("0.00");
    expect(f8863.text[FORM_8863_FIELDS.line6Whole]).toBe("0");
    expect(f8863.text[FORM_8863_FIELDS.line6Frac]).toBe("000");
    expect(f8863.text[FORM_8863_FIELDS.line7]).toBe("0.00");

    const issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(result, { f8863 }, issues, input);
    expect(issues).toEqual([]);
  });

  it("produces identical reconciled Schedule 1-A and Form 8863 outputs for manual form2555 vs structured Form 2555 inputs", () => {
    const structuredDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(170_000), box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: d(40_000),
      foreignEarnedIncome: [
        {
          qualifyingTest: "bona_fide_residence",
          qualifyingDays: 365,
          foreignEarnedWagesCents: d(100_000),
          foreignSelfEmploymentIncomeCents: d(40_000),
          housingExpensesCents: d(30_000),
          electForeignEarnedIncomeExclusion: true,
          electHousingExclusion: false,
        },
      ],
      obbbDeductions: { qualifiedTipsCents: d(10_000) },
      form8863: {
        students: [
          { id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000), meetsAotcEligibility: true },
          { id: "s2", creditType: "llc", qualifiedExpensesCents: d(5_000) },
        ],
      },
    };
    const structuredResult = calculateReturn(structuredDraft);
    const f2555 = structuredResult.federal.form2555;
    if (!f2555) throw new Error("expected form2555 result");

    const manualDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [
        { id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: structuredResult.federal.agiCents, box2FedWithheldCents: 0 },
      ],
      form2555: {
        foreignEarnedIncomeExclusionCents: f2555.foreignEarnedIncomeExclusionCents,
        foreignHousingExclusionCents: f2555.housingExclusionCents,
        foreignHousingDeductionCents: f2555.housingDeductionCents,
        disallowedDeductionsCents: f2555.deductionsAllocableCents,
      },
      obbbDeductions: { qualifiedTipsCents: d(10_000) },
      form8863: structuredDraft.form8863,
    };
    const manualResult = calculateReturn(manualDraft);

    const structuredInput = TaxReturnInputSchema.parse(structuredDraft);
    const manualInput = TaxReturnInputSchema.parse(manualDraft);
    const structuredS1a = mapSchedule1AFields(structuredInput, structuredResult);
    const manualS1a = mapSchedule1AFields(manualInput, manualResult);
    const structured8863 = mapForm8863Fields(structuredInput, structuredResult);
    const manual8863 = mapForm8863Fields(manualInput, manualResult);

    expect(structuredS1a.divergence).toBeUndefined();
    expect(manualS1a.divergence).toBeUndefined();
    expect(manualS1a.text).toEqual(structuredS1a.text);
    expect(manual8863.text).toEqual(structured8863.text);

    const structuredIssues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(
      structuredResult,
      {
        f1040s1a: structuredS1a,
        f1040sc: [mapScheduleCFields(structuredInput, structuredResult)],
        f8863: [structured8863, ...(structured8863.extraCopies?.map((c) => c.values) ?? [])],
      },
      structuredIssues,
      structuredInput,
    );
    expect(structuredIssues).toEqual([]);

    const manualIssues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(
      manualResult,
      { f1040s1a: manualS1a, f8863: [manual8863, ...(manual8863.extraCopies?.map((c) => c.values) ?? [])] },
      manualIssues,
      manualInput,
    );
    expect(manualIssues).toEqual([]);
  });

  it("leaves Schedule 1-A lines 2b, 2c, and 2e blank when there are no Form 2555 exclusions", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", employer: "Domestic Co", owner: "primary", box1WagesCents: d(160_000), box2FedWithheldCents: 0 }],
      obbbDeductions: { qualifiedTipsCents: d(10_000) },
    };
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const s1a = mapSchedule1AFields(input, result);

    expect(s1a.text[SCHEDULE_1A_FIELDS.line1Agi]).toBe("160,000.00");
    expect(s1a.text[SCHEDULE_1A_FIELDS.line2bForm2555Exclusion]).toBeUndefined();
    expect(s1a.text[SCHEDULE_1A_FIELDS.line2cForm2555HousingDeduction]).toBeUndefined();
    expect(s1a.text[SCHEDULE_1A_FIELDS.line2eTotalAdjustments]).toBeUndefined();
    expect(s1a.text[SCHEDULE_1A_FIELDS.line3Magi]).toBe("160,000.00");

    const issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(result, { f1040s1a: s1a }, issues, input);
    expect(issues).toEqual([]);
  });

  it("fails runtime reconciliation if Schedule 1-A Line 3 or Form 8863 Line 3 or Line 14 prints raw AGI instead of MAGI", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: d(170_000), box2FedWithheldCents: 0 }],
      foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(100_000) }],
      obbbDeductions: { qualifiedTipsCents: d(10_000) },
      form8863: {
        students: [
          { id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000), meetsAotcEligibility: true },
          { id: "s2", creditType: "llc", qualifiedExpensesCents: d(5_000) },
        ],
      },
    };
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const rawAgiText = formatIrsDollarString(result.federal.agiCents, "cents");

    const s1a = mapSchedule1AFields(input, result);
    const s1aIssues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(
      result,
      { f1040s1a: { ...s1a, text: { ...s1a.text, [SCHEDULE_1A_FIELDS.line3Magi]: rawAgiText } } },
      s1aIssues,
      input,
    );
    expect(s1aIssues).toContainEqual({ scope: "supporting", code: "line_mismatch", field: SCHEDULE_1A_FIELDS.line3Magi });

    const f8863 = mapForm8863Fields(input, result);
    const extraCopies = f8863.extraCopies?.map((c) => c.values) ?? [];

    const line3Issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(
      result,
      { f8863: [{ ...f8863, text: { ...f8863.text, [FORM_8863_FIELDS.line3]: rawAgiText } }, ...extraCopies] },
      line3Issues,
      input,
    );
    expect(line3Issues).toContainEqual({ scope: "supporting", code: "line_mismatch", field: FORM_8863_FIELDS.line3 });

    const line14Issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(
      result,
      { f8863: [{ ...f8863, text: { ...f8863.text, [FORM_8863_FIELDS.line14]: rawAgiText } }, ...extraCopies] },
      line14Issues,
      input,
    );
    expect(line14Issues).toContainEqual({ scope: "supporting", code: "line_mismatch", field: FORM_8863_FIELDS.line14 });

    const line6Issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(
      result,
      { f8863: [{ ...f8863, text: { ...f8863.text, [FORM_8863_FIELDS.line6Frac]: "999" } }, ...extraCopies] },
      line6Issues,
      input,
    );
    expect(line6Issues).toContainEqual({ scope: "supporting", code: "line_mismatch", field: FORM_8863_FIELDS.line6Frac });
  });

  it("property: Schedule 1-A and Form 8863 PDF lines match independent Section 911 MAGI oracle and reconcile cleanly", () => {
    runProperty({
      name: "Schedule 1-A and Form 8863 Form 2555 MAGI oracle",
      runs: 50,
      baseSeed: 0x911_8863,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        foreignWagesCents: rng.int(d(20_000), d(125_000)),
        domesticWagesCents: rng.int(d(30_000), d(220_000)),
        tipsCents: rng.int(d(1_000), d(20_000)),
        aotcExpensesCents: rng.int(d(1_000), d(4_000)),
        includeLlc: rng.bool(0.5),
      }),
      check: (g) => {
        const draft: TaxReturnInputDraft = {
          taxYear: g.taxYear,
          filingStatus: g.filingStatus,
          roundingMode: g.roundingMode,
          state: "none",
          w2s: [
            {
              id: "w1",
              employer: "Expat Co",
              owner: "primary",
              box1WagesCents: sumSafeCents([g.foreignWagesCents, g.domesticWagesCents]),
              box2FedWithheldCents: 0,
            },
          ],
          foreignEarnedIncome: [
            { qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: g.foreignWagesCents },
          ],
          obbbDeductions: { qualifiedTipsCents: g.tipsCents },
          form8863: {
            students: [
              { id: "s1", creditType: "aotc", qualifiedExpensesCents: g.aotcExpensesCents, meetsAotcEligibility: true },
              ...(g.includeLlc ? [{ id: "s2", creditType: "llc" as const, qualifiedExpensesCents: d(4_000) }] : []),
            ],
          },
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const mode = g.roundingMode;
        const expectedExclusion = roundLine(g.foreignWagesCents, mode);
        const expectedAgi = sumSafeCents([roundLine(sumSafeCents([g.foreignWagesCents, g.domesticWagesCents]), mode), -expectedExclusion]);
        const expectedMagi = sumSafeCents([expectedAgi, expectedExclusion]);
        const expectedTips = oracleTipsDeduction(roundLine(g.tipsCents, mode), expectedMagi, g.filingStatus === "mfj");

        const s1a = g.taxYear >= 2026 ? mapSchedule1A2026Fields(input, result) : mapSchedule1AFields(input, result);
        const s1aFields = g.taxYear >= 2026 ? SCHEDULE_1A_2026_FIELDS : SCHEDULE_1A_FIELDS;
        const s1aTotalField = g.taxYear >= 2026 ? SCHEDULE_1A_2026_FIELDS.line44Total : SCHEDULE_1A_FIELDS.line38Total;

        expect(s1a.divergence).toBeUndefined();
        expect(s1a.text[s1aFields.line1Agi]).toBe(formatIrsDollarString(expectedAgi, mode));
        expect(s1a.text[s1aFields.line2bForm2555Exclusion]).toBe(formatIrsDollarString(expectedExclusion, mode));
        expect(s1a.text[s1aFields.line2eTotalAdjustments]).toBe(formatIrsDollarString(expectedExclusion, mode));
        expect(s1a.text[s1aFields.line3Magi]).toBe(formatIrsDollarString(expectedMagi, mode));
        expect(s1a.text[s1aTotalField]).toBe(formatIrsDollarString(expectedTips, mode));

        const f8863 = mapForm8863Fields(input, result);
        const phaseoutEnd = g.filingStatus === "mfj" ? d(180_000) : d(90_000);
        const phaseoutWidth = g.filingStatus === "mfj" ? d(20_000) : d(10_000);
        const expectedRemaining = Math.max(0, sumSafeCents([phaseoutEnd, -expectedMagi]));
        const [expectedWhole, expectedFrac] = oracleRatio(expectedRemaining, phaseoutWidth);

        expect(f8863.text[FORM_8863_FIELDS.line3]).toBe(formatIrsDollarString(expectedMagi, mode));
        expect(f8863.text[FORM_8863_FIELDS.line4]).toBe(formatIrsDollarString(expectedRemaining, mode));
        expect(f8863.text[FORM_8863_FIELDS.line6Whole]).toBe(expectedWhole);
        expect(f8863.text[FORM_8863_FIELDS.line6Frac]).toBe(expectedFrac);
        if (g.includeLlc) {
          expect(f8863.text[FORM_8863_FIELDS.line14]).toBe(formatIrsDollarString(expectedMagi, mode));
          expect(f8863.text[FORM_8863_FIELDS.line15]).toBe(formatIrsDollarString(expectedRemaining, mode));
          expect(f8863.text[FORM_8863_FIELDS.line17Whole]).toBe(expectedWhole);
          expect(f8863.text[FORM_8863_FIELDS.line17Frac]).toBe(expectedFrac);
        }

        const issues: ExportReconciliationIssue[] = [];
        reconcileSupportingForms(
          result,
          { f1040s1a: s1a, f8863: [f8863, ...(f8863.extraCopies?.map((c) => c.values) ?? [])] },
          issues,
          input,
        );
        expect(issues).toEqual([]);
      },
    });
  });
});
