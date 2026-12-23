import { describe, expect, it } from "vitest";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { mapScheduleAFields, SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import { FORM_5329_FIELDS, mapForm5329Fields } from "../../src/export/federal/f5329-fields.js";
import { FORM_8606_FIELDS, mapForm8606Fields, mapSpouseForm8606Fields } from "../../src/export/federal/f8606-fields.js";
import { FORM_8889_FIELDS, mapForm8889Fields } from "../../src/export/federal/f8889-fields.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/irs-field-maps.js";
import {
  ExportReconciliationError,
  reconcileOfficialPdfFields,
  reconcileTransferSheet,
} from "../../src/export/reconcile/runtime-reconcile.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

describe("Supporting-form exact-cent reconciliation", () => {
  it("rejects 1-cent mutations of PR #105 transfer-sheet supporting lines (5329, 8606, HSA Part III)", () => {
    const bumpRow = (sheet: ReturnType<typeof buildFilingTransferSheet>, form: string, line: string) =>
      sheet.map((row) => (row.form === form && row.line === line ? { ...row, amountCents: row.amountCents + 1 } : row));
    const expectRowPresent = (sheet: ReturnType<typeof buildFilingTransferSheet>, form: string, line: string) =>
      expect(sheet.some((row) => row.form === form && row.line === line)).toBe(true);

    const penaltyInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 10_000_00 }],
      form1099Rs: [{ id: "r1", owner: "primary", payer: "PlanP", box1GrossDistributionCents: 4_000_00, box7DistributionCode: "1" }],
      hsa: {
        coverage: "self",
        eligibleMonths: 12,
        directContributionsCents: 5_000_00,
        priorYearExcessHsaCents: 2_000_00,
        yearEndAccountValueCents: 5_000_00,
      },
    };
    const penaltyResult = calculateReturn(penaltyInput);
    expect(penaltyResult.federal.earlyDistributionPenaltyCents).toBeGreaterThan(0);
    const penaltySheet = buildFilingTransferSheet(penaltyResult);
    expect(() => reconcileTransferSheet(penaltyResult, penaltySheet)).not.toThrow();
    for (const [form, line] of [
      ["Form 5329", "4 (Sch 2 L8)"],
      ["Form 5329", "49 (Sch 2 L8)"],
      ["Form 5329", "Sch 2 L8"],
      ["Form 1040", "Sch 2 L8"],
    ] as const) {
      expectRowPresent(penaltySheet, form, line);
      expect(() => reconcileTransferSheet(penaltyResult, bumpRow(penaltySheet, form, line))).toThrow(ExportReconciliationError);
    }

    const ownerIra = (owner: "primary" | "spouse") => ({
      form: { nondeductibleBasisCents: 5_000_00, priorBasisCents: 1_000_00, yearEndTraditionalIraValueCents: 20_000_00 },
      rows: [
        {
          id: `${owner}-conv`,
          payer: "Custodian",
          owner,
          box1GrossDistributionCents: 6_000_00,
          iraSepSimple: true,
          isRothConversion: true,
        },
        {
          id: `${owner}-dist`,
          payer: "Custodian",
          owner,
          box1GrossDistributionCents: 1_000_00,
          iraSepSimple: true,
          box7DistributionCode: "7",
        },
      ],
    });
    const primaryIra = ownerIra("primary");
    const spouseIra = ownerIra("spouse");
    const mfj8606Input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [
        { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 10_000_00 },
        { id: "w2", owner: "spouse", employer: "Acme", box1WagesCents: 65_000_00, box2FedWithheldCents: 7_000_00 },
      ],
      form8606: primaryIra.form,
      spouseForm8606: spouseIra.form,
      form1099Rs: [...primaryIra.rows, ...spouseIra.rows],
    };
    const mfj8606Result = calculateReturn(mfj8606Input);
    expect(mfj8606Result.federal.form8606?.remainingBasisCarryforwardCents).toBeGreaterThan(0);
    expect(mfj8606Result.federal.spouseForm8606?.remainingBasisCarryforwardCents).toBeGreaterThan(0);
    const mfjSheet = buildFilingTransferSheet(mfj8606Result);
    expect(() => reconcileTransferSheet(mfj8606Result, mfjSheet)).not.toThrow();
    for (const [form, line] of [
      ["Form 8606", "14"],
      ["Form 8606", "18"],
      ["Form 8606 (Spouse)", "14"],
      ["Form 8606 (Spouse)", "18"],
    ] as const) {
      expectRowPresent(mfjSheet, form, line);
      expect(() => reconcileTransferSheet(mfj8606Result, bumpRow(mfjSheet, form, line))).toThrow(ExportReconciliationError);
    }

    const hsaInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 10_000_00 }],
      hsa: { coverage: "self", eligibleMonths: 12, lastMonthRuleFailureCents: 900_00, qhfdFailureCents: 400_00 },
    };
    const hsaResult = calculateReturn(hsaInput);
    expect(hsaResult.federal.hsa?.part3TotalIncomeCents).toBeGreaterThan(0);
    expect(hsaResult.federal.hsa?.part3AdditionalTaxCents).toBeGreaterThan(0);
    const hsaSheet = buildFilingTransferSheet(hsaResult);
    expect(() => reconcileTransferSheet(hsaResult, hsaSheet)).not.toThrow();
    for (const line of ["20 (Sch 1 L8f)", "21 (Sch 2 L17d)"] as const) {
      expectRowPresent(hsaSheet, "Form 8889", line);
      expect(() => reconcileTransferSheet(hsaResult, bumpRow(hsaSheet, "Form 8889", line))).toThrow(ExportReconciliationError);
    }
  });

  it("rejects 1-cent mutations of Form 1040 retirement lines 4a/4b/5a/5b and supporting-form totals", () => {
    const bump = (text: string) => {
      const cents = Math.round(Number(text.replace(/[$,]/g, "")) * 100) + 1;
      return (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    };

    const qcdInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      primaryAge: 72,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 80_000_00, box2FedWithheldCents: 5_000_00 }],
      form1099Rs: [
        {
          id: "r1",
          payer: "Custodian IRA",
          owner: "primary",
          box1GrossDistributionCents: 30_000_00,
          box2aTaxableAmountCents: 30_000_00,
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
      ],
      iraDeduction: { primary: { traditionalContributionCents: 8_000_00, coveredByWorkplacePlan: true } },
      qcd: { primary: { distributionCents: 30_000_00, age70HalfOrOlder: true } },
    };
    const qcdResult = calculateReturn(qcdInput);
    const qcdFields = mapForm1040Fields(qcdInput, qcdResult);
    expect(typeof qcdFields.text[FORM_1040_FIELDS.line4aIraDistributions]).toBe("string");
    expect(() => reconcileOfficialPdfFields(qcdInput, qcdResult, { form1040: qcdFields })).not.toThrow();
    for (const field of [FORM_1040_FIELDS.line4aIraDistributions, FORM_1040_FIELDS.line4bIraTaxable] as const) {
      const mutated = mapForm1040Fields(qcdInput, qcdResult);
      mutated.text[field] = bump(mutated.text[field]!);
      expect(() => reconcileOfficialPdfFields(qcdInput, qcdResult, { form1040: mutated })).toThrow(ExportReconciliationError);
    }

    const pensionInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 60_000_00, box2FedWithheldCents: 5_000_00 }],
      form1099Rs: [
        {
          id: "p1",
          payer: "Pension Plan",
          owner: "primary",
          box1GrossDistributionCents: 10_000_00,
          box2aTaxableAmountCents: 6_000_00,
          box7DistributionCode: "7",
        },
      ],
    };
    const pensionResult = calculateReturn(pensionInput);
    const pensionFields = mapForm1040Fields(pensionInput, pensionResult);
    expect(typeof pensionFields.text[FORM_1040_FIELDS.line5aPensionsAnnuities]).toBe("string");
    expect(() => reconcileOfficialPdfFields(pensionInput, pensionResult, { form1040: pensionFields })).not.toThrow();
    for (const field of [FORM_1040_FIELDS.line5aPensionsAnnuities, FORM_1040_FIELDS.line5bPensionsTaxable] as const) {
      const mutated = mapForm1040Fields(pensionInput, pensionResult);
      mutated.text[field] = bump(mutated.text[field]!);
      expect(() => reconcileOfficialPdfFields(pensionInput, pensionResult, { form1040: mutated })).toThrow(ExportReconciliationError);
    }

    const penaltyInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 10_000_00 }],
      form1099Rs: [{ id: "r1", owner: "primary", payer: "PlanP", box1GrossDistributionCents: 4_000_00, box7DistributionCode: "1" }],
      hsa: {
        coverage: "self",
        eligibleMonths: 12,
        directContributionsCents: 5_000_00,
        priorYearExcessHsaCents: 2_000_00,
        yearEndAccountValueCents: 5_000_00,
      },
    };
    const penaltyResult = calculateReturn(penaltyInput);
    const parsedPenalty = TaxReturnInputSchema.parse(penaltyInput);
    const f5329 = mapForm5329Fields(parsedPenalty, penaltyResult);
    expect(typeof f5329.text[FORM_5329_FIELDS.line4AdditionalTax]).toBe("string");
    expect(() => reconcileOfficialPdfFields(penaltyInput, penaltyResult, { supportingForms: { f5329: [f5329] } })).not.toThrow();
    const bad5329 = mapForm5329Fields(parsedPenalty, penaltyResult);
    bad5329.text[FORM_5329_FIELDS.line4AdditionalTax] = bump(bad5329.text[FORM_5329_FIELDS.line4AdditionalTax]!);
    expect(() => reconcileOfficialPdfFields(penaltyInput, penaltyResult, { supportingForms: { f5329: [bad5329] } })).toThrow(
      ExportReconciliationError,
    );

    const badS2 = mapSchedule2Fields(parsedPenalty, penaltyResult);
    expect(typeof badS2.text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax]).toBe("string");
    badS2.text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax] = bump(badS2.text[SCHEDULE_2_FIELDS.line8AdditionalRetirementTax]!);
    expect(() => reconcileOfficialPdfFields(penaltyInput, penaltyResult, { supportingForms: { f1040s2: [badS2] } })).toThrow(
      ExportReconciliationError,
    );

    const hsaInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 10_000_00 }],
      hsa: { coverage: "self", eligibleMonths: 12, lastMonthRuleFailureCents: 900_00, qhfdFailureCents: 400_00 },
    };
    const hsaResult = calculateReturn(hsaInput);
    const parsedHsa = TaxReturnInputSchema.parse(hsaInput);
    const f8889 = mapForm8889Fields(parsedHsa, hsaResult);
    expect(typeof f8889.text[FORM_8889_FIELDS.line20TotalIncome]).toBe("string");
    expect(() => reconcileOfficialPdfFields(hsaInput, hsaResult, { supportingForms: { f8889: [f8889] } })).not.toThrow();
    const bad8889 = mapForm8889Fields(parsedHsa, hsaResult);
    bad8889.text[FORM_8889_FIELDS.line20TotalIncome] = bump(bad8889.text[FORM_8889_FIELDS.line20TotalIncome]!);
    expect(() => reconcileOfficialPdfFields(hsaInput, hsaResult, { supportingForms: { f8889: [bad8889] } })).toThrow(
      ExportReconciliationError,
    );

    const mfjInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      w2s: [
        { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 10_000_00 },
        { id: "w2", owner: "spouse", employer: "Acme", box1WagesCents: 65_000_00, box2FedWithheldCents: 7_000_00 },
      ],
      form8606: { nondeductibleBasisCents: 5_000_00, priorBasisCents: 1_000_00, yearEndTraditionalIraValueCents: 20_000_00 },
      spouseForm8606: { nondeductibleBasisCents: 5_000_00, priorBasisCents: 1_000_00, yearEndTraditionalIraValueCents: 20_000_00 },
      form1099Rs: [
        {
          id: "pc",
          payer: "Custodian",
          owner: "primary",
          box1GrossDistributionCents: 6_000_00,
          iraSepSimple: true,
          isRothConversion: true,
        },
        {
          id: "pd",
          payer: "Custodian",
          owner: "primary",
          box1GrossDistributionCents: 1_000_00,
          iraSepSimple: true,
          box7DistributionCode: "7",
        },
        { id: "sc", payer: "Custodian", owner: "spouse", box1GrossDistributionCents: 6_000_00, iraSepSimple: true, isRothConversion: true },
        {
          id: "sd",
          payer: "Custodian",
          owner: "spouse",
          box1GrossDistributionCents: 1_000_00,
          iraSepSimple: true,
          box7DistributionCode: "7",
        },
      ],
    };
    const mfjResult = calculateReturn(mfjInput);
    const parsedMfj = TaxReturnInputSchema.parse(mfjInput);
    const primary8606 = mapForm8606Fields(parsedMfj, mfjResult);
    const spouse8606 = mapSpouseForm8606Fields(parsedMfj, mfjResult);
    expect(typeof primary8606.text[FORM_8606_FIELDS.line14RemainingBasis]).toBe("string");
    expect(typeof spouse8606.text[FORM_8606_FIELDS.line14RemainingBasis]).toBe("string");
    expect(() =>
      reconcileOfficialPdfFields(mfjInput, mfjResult, { supportingForms: { f8606: [primary8606], f8606_spouse: [spouse8606] } }),
    ).not.toThrow();
    const badSpouse8606 = mapSpouseForm8606Fields(parsedMfj, mfjResult);
    badSpouse8606.text[FORM_8606_FIELDS.line14RemainingBasis] = bump(badSpouse8606.text[FORM_8606_FIELDS.line14RemainingBasis]!);
    expect(() =>
      reconcileOfficialPdfFields(mfjInput, mfjResult, {
        supportingForms: { f8606: [mapForm8606Fields(parsedMfj, mfjResult)], f8606_spouse: [badSpouse8606] },
      }),
    ).toThrow(ExportReconciliationError);
  });

  it("itemizes both gambling losses and net qualified disaster loss on Schedule A line 16 and reconciles both", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
      gamblingWinningsCents: 300_000,
      qualifiedDisasterLossCents: 500_000,
      scheduleA: { gamblingLossesCents: 200_000, otherItemizedCents: 2_000_000 },
    };
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(parsed);
    expect(result.invariants).toEqual([]);
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(result.federal.scheduleA?.gamblingLossesCents).toBe(200_000);
    const mapped = mapScheduleAFields(parsed, result);
    expect(mapped.divergence).toBeUndefined();
    const description = mapped.text[SCHEDULE_A_FIELDS.line16OtherDescription] ?? "";
    expect(description).toContain("Gambling losses $2,000.00");
    expect(description).toContain("Net qualified disaster loss $5,000.00");
    expect(mapped.text[SCHEDULE_A_FIELDS.line16Other]).toContain("27,000");
    const clean: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040sa: mapped }, clean);
    expect(clean).toEqual([]);
    const mutated: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(
      result,
      {
        f1040sa: {
          ...mapped,
          text: { ...mapped.text, [SCHEDULE_A_FIELDS.line16OtherDescription]: "Gambling losses and other deductions" },
        },
      },
      mutated,
    );
    expect(mutated.some((issue) => issue.field === SCHEDULE_A_FIELDS.line16OtherDescription)).toBe(true);
  });

  it("independently reconciles Schedule A lines 9, 10 and 16 so dropping one fails even when line 17 is intact", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 400_000 }],
      gamblingWinningsCents: 300_000,
      qualifiedDisasterLossCents: 500_000,
      scheduleA: {
        investmentInterest: { expensesCents: 150_000 },
        mortgageInterestCents: 1_200_000,
        gamblingLossesCents: 200_000,
        otherItemizedCents: 100_000,
      },
    };
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(parsed);
    expect(result.invariants).toEqual([]);
    expect(result.federal.deductionUsed).toBe("itemized");
    const mapped = mapScheduleAFields(parsed, result);
    expect(mapped.text[SCHEDULE_A_FIELDS.line9Interest]).toContain("1,500");
    expect(mapped.text[SCHEDULE_A_FIELDS.line10Interest]).toContain("13,500");
    expect(mapped.text[SCHEDULE_A_FIELDS.line16Other]).toContain("8,000");
    const clean: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040sa: mapped }, clean);
    expect(clean).toEqual([]);
    for (const field of [SCHEDULE_A_FIELDS.line9Interest, SCHEDULE_A_FIELDS.line10Interest, SCHEDULE_A_FIELDS.line16Other]) {
      for (const replacement of ["", "1.00"]) {
        const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
        reconcileSupportingForms(result, { f1040sa: { ...mapped, text: { ...mapped.text, [field]: replacement } } }, issues);
        expect(issues.some((issue) => issue.field === field && issue.code === "line_mismatch")).toBe(true);
        expect(issues.some((issue) => issue.field === SCHEDULE_A_FIELDS.line17Total)).toBe(false);
      }
    }
  });
});
