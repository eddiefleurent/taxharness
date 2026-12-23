import { describe, expect, it } from "vitest";
import { FORM_8960_FIELDS, form8960Triggered, mapForm8960Fields } from "../../src/export/federal/f8960-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type FilingStatus, type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { resolveForm2555NiitMagi } from "../../src/tax/index.js";
import { scopeFences } from "../../src/tax/scope-fences.js";
import { runProperty } from "../helpers/property-harness.js";

type NiitFilingCase = {
  readonly label: string;
  readonly filingStatus: FilingStatus;
  readonly qualifyingSurvivingSpouse?: boolean;
  readonly thresholdCents: number;
};

const NIIT_FILING_CASES: readonly NiitFilingCase[] = [
  { label: "single", filingStatus: "single", thresholdCents: 20_000_000 },
  { label: "mfj", filingStatus: "mfj", thresholdCents: 25_000_000 },
  { label: "mfs", filingStatus: "mfs", thresholdCents: 12_500_000 },
  { label: "hoh", filingStatus: "hoh", thresholdCents: 20_000_000 },
  { label: "qss", filingStatus: "mfj", qualifyingSurvivingSpouse: true, thresholdCents: 25_000_000 },
];

const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function oracleRoundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return Math.round(cents);
  return Math.round(cents / 100) * 100;
}

function oracleApplyNiitRate(baseCents: number, mode: RoundingMode): number {
  const num = BigInt(baseCents) * 38n;
  if (mode === "wholeDollar") {
    const den = 100_000n;
    const dollars = (num + den / 2n) / den;
    return Number(dollars * 100n);
  }
  const den = 1_000n;
  return Number((num + den / 2n) / den);
}

function oracleForm8960PartIII(params: {
  agiCents: number;
  niiCents: number;
  feieCents: number;
  housingExclCents: number;
  disallowedCents: number;
  thresholdCents: number;
  mode: RoundingMode;
}) {
  const feie = oracleRoundLine(params.feieCents, params.mode);
  const housingExcl = oracleRoundLine(params.housingExclCents, params.mode);
  const disallowed = oracleRoundLine(params.disallowedCents, params.mode);
  const addBack = Math.max(0, feie + housingExcl - disallowed);
  const magiCents = params.agiCents + addBack;
  const excessMagiCents = Math.max(0, magiCents - params.thresholdCents);
  const baseCents = Math.min(Math.max(0, params.niiCents), excessMagiCents);
  const niitCents = oracleApplyNiitRate(baseCents, params.mode);
  return { addBack, magiCents, excessMagiCents, baseCents, niitCents, triggered: magiCents > params.thresholdCents };
}

function checkForm8960Reconciliation(draft: TaxReturnInputDraft) {
  const parsed = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(parsed);
  const triggered = form8960Triggered(parsed, result);
  const mapped = mapForm8960Fields(parsed, result);
  const issues: ExportReconciliationIssue[] = [];
  reconcileSupportingForms(result, { f8960: mapped }, issues, parsed);
  return { parsed, result, triggered, mapped, issues };
}

describe("Form 2555 NIIT MAGI resolver and Form 8960 Part III parity", () => {
  it("computes exact IRC 1411(d) NIIT and triggers Form 8960 when raw AGI is below threshold", () => {
    const { result, triggered, mapped, issues } = checkForm8960Reconciliation({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 15_000_000 }],
      form2555: { foreignEarnedIncomeExclusionCents: 12_000_000 },
    });
    expect(result.federal.agiCents).toBe(15_000_000);
    expect(result.federal.niitMagiCents).toBe(27_000_000);
    expect(result.federal.niitCents).toBe(266_000);
    expect(triggered).toBe(true);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_8960_FIELDS.line13Magi]).toBe("270,000");
    expect(mapped.text[FORM_8960_FIELDS.line14Threshold]).toBe("200,000");
    expect(mapped.text[FORM_8960_FIELDS.line15Excess]).toBe("70,000");
    expect(mapped.text[FORM_8960_FIELDS.line16Base]).toBe("70,000");
    expect(mapped.text[FORM_8960_FIELDS.line17Tax]).toBe("2,660");
    expect(issues).toEqual([]);
  });

  it("computes $5,700 NIIT when FEIE plus housing exclusion pushes excess MAGI above full NII", () => {
    const { result, triggered, mapped, issues } = checkForm8960Reconciliation({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 15_000_000 }],
      form2555: { foreignEarnedIncomeExclusionCents: 15_000_000, foreignHousingExclusionCents: 5_000_000 },
    });
    expect(result.federal.agiCents).toBe(15_000_000);
    expect(result.federal.niitMagiCents).toBe(35_000_000);
    expect(result.federal.niitCents).toBe(570_000);
    expect(triggered).toBe(true);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_8960_FIELDS.line13Magi]).toBe("350,000");
    expect(mapped.text[FORM_8960_FIELDS.line17Tax]).toBe("5,700");
    expect(issues).toEqual([]);
  });

  it("nets IRC 911(d)(6) disallowed deductions, floors add-back at zero, and excludes IRC 911(c)(3) housing deductions", () => {
    const netted = checkForm8960Reconciliation({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 15_000_000 }],
      form2555: {
        foreignEarnedIncomeExclusionCents: 10_000_000,
        foreignHousingExclusionCents: 2_000_000,
        disallowedDeductionsCents: 3_000_000,
      },
      scheduleA: { foreignHousingDeductionCents: 4_000_000 },
    });
    expect(netted.result.federal.niitMagiCents).toBe(24_000_000);
    expect(netted.result.federal.niitCents).toBe(152_000);
    expect(netted.triggered).toBe(true);
    expect(netted.mapped.text[FORM_8960_FIELDS.line13Magi]).toBe("240,000");
    expect(netted.issues).toEqual([]);

    const floored = checkForm8960Reconciliation({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 15_000_000 }],
      form2555: { foreignEarnedIncomeExclusionCents: 2_000_000, disallowedDeductionsCents: 5_000_000 },
    });
    expect(floored.result.federal.niitMagiCents).toBe(15_000_000);
    expect(floored.result.federal.niitCents).toBe(0);
    expect(floored.triggered).toBe(false);
    expect(floored.issues).toEqual([]);
  });

  it("resolves Form 2555 exclusions from all existing sub-schemas without double-counting", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 15_000_000 }],
    };
    const subSchemaCases: readonly TaxReturnInputDraft[] = [
      { ...base, scheduleA: { foreignEarnedIncomeExclusionCents: 12_000_000 } },
      { ...base, form8582MagiAdjustments: { foreignEarnedIncomeExclusionCents: 12_000_000 } },
      { ...base, iraDeduction: { foreignEarnedIncomeExclusionCents: 12_000_000 } },
      { ...base, form8815: { foreignEarnedIncomeExclusionCents: 12_000_000 } },
      { ...base, federalDependentCredits: { form2555ExclusionCents: 12_000_000 } },
      {
        ...base,
        form2555: { foreignEarnedIncomeExclusionCents: 10_000_000, foreignHousingExclusionCents: 2_000_000 },
        scheduleA: {
          foreignEarnedIncomeExclusionCents: 10_000_000,
          foreignHousingExclusionCents: 2_000_000,
          foreignHousingDeductionCents: 3_000_000,
        },
        form8582MagiAdjustments: {
          foreignEarnedIncomeExclusionCents: 10_000_000,
          foreignHousingExclusionCents: 2_000_000,
          foreignHousingDeductionCents: 3_000_000,
        },
        iraDeduction: { foreignEarnedIncomeExclusionCents: 10_000_000 },
        form8815: { foreignEarnedIncomeExclusionCents: 10_000_000 },
        federalDependentCredits: { form2555ExclusionCents: 15_000_000 },
      },
    ];
    for (const draft of subSchemaCases) {
      const { parsed, result, triggered, mapped, issues } = checkForm8960Reconciliation(draft);
      expect(result.federal.niitMagiCents).toBe(27_000_000);
      expect(result.federal.niitCents).toBe(266_000);
      expect(triggered).toBe(true);
      expect(mapped.divergence).toBeUndefined();
      expect(mapped.text[FORM_8960_FIELDS.line13Magi]).toBe("270,000");
      expect(issues).toEqual([]);
      expect(scopeFences(parsed, result).reasons.some((r) => r.code === "FORM_2555_MAGI_CONFLICT")).toBe(false);
    }
  });

  it("matches an independent IRS Form 8960 Part III oracle across all five filing statuses and both rounding modes", () => {
    runProperty({
      name: "Form 8960 Part III IRC 1411(d) oracle parity",
      runs: 120,
      baseSeed: 0x2555_8960,
      generate: (rng) => ({
        filingCase: rng.pick(NIIT_FILING_CASES),
        mode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.int(0, 12_000_000),
        interestCents: rng.int(0, 22_000_000),
        feieCents: rng.pick([0, rng.int(1, 13_000_000)]),
        housingExclCents: rng.pick([0, rng.int(1, 4_000_000)]),
        housingDedCents: rng.pick([0, rng.int(1, 3_000_000)]),
        disallowedCents: rng.pick([0, rng.int(1, 5_000_000)]),
      }),
      check: ({ filingCase, mode, wagesCents, interestCents, feieCents, housingExclCents, housingDedCents, disallowedCents }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: filingCase.filingStatus,
          ...(filingCase.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
          roundingMode: mode,
          state: "none",
          w2s:
            wagesCents > 0
              ? [{ id: "w1", employer: "Expat Corp", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }]
              : [],
          form1099Ints: interestCents > 0 ? [{ id: "int1", payer: "Bank", box1InterestCents: interestCents }] : [],
          form2555: {
            foreignEarnedIncomeExclusionCents: feieCents,
            foreignHousingExclusionCents: housingExclCents,
            disallowedDeductionsCents: disallowedCents,
          },
          scheduleA: housingDedCents > 0 ? { foreignHousingDeductionCents: housingDedCents } : undefined,
        };
        const { parsed, result, triggered, mapped, issues } = checkForm8960Reconciliation(draft);
        const expected = oracleForm8960PartIII({
          agiCents: result.federal.agiCents,
          niiCents: result.federal.taxableInterestCents,
          feieCents,
          housingExclCents,
          disallowedCents,
          thresholdCents: filingCase.thresholdCents,
          mode,
        });
        expect(result.federal.niitMagiCents).toBe(expected.magiCents);
        expect(result.federal.niitCents).toBe(expected.niitCents);
        expect(triggered).toBe(expected.triggered);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.text[FORM_8960_FIELDS.line13Magi]).toBe(formatIrsDollarString(expected.magiCents, mode));
        expect(mapped.text[FORM_8960_FIELDS.line14Threshold]).toBe(formatIrsDollarString(filingCase.thresholdCents, mode));
        expect(mapped.text[FORM_8960_FIELDS.line15Excess]).toBe(formatIrsDollarString(expected.excessMagiCents, mode));
        expect(mapped.text[FORM_8960_FIELDS.line16Base]).toBe(formatIrsDollarString(expected.baseCents, mode));
        expect(mapped.text[FORM_8960_FIELDS.line17Tax]).toBe(formatIrsDollarString(expected.niitCents, mode));
        expect(issues).toEqual([]);
        expect(scopeFences(parsed, result).reasons.some((r) => r.code === "FORM_2555_MAGI_CONFLICT")).toBe(false);
      },
    });
  });

  it("detects Line 13 MAGI tampering in runtime reconciliation", () => {
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 15_000_000 }],
      form2555: { foreignEarnedIncomeExclusionCents: 12_000_000 },
    });
    const result = calculateReturn(parsed);
    const mapped = mapForm8960Fields(parsed, result);
    const tampered = { ...mapped.text, [FORM_8960_FIELDS.line13Magi]: "150,000" };
    const issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(result, { f8960: { ...mapped, text: tampered } }, issues, parsed);
    expect(issues.some((issue) => issue.field === FORM_8960_FIELDS.line13Magi)).toBe(true);
  });

  it("emits FORM_2555_MAGI_CONFLICT when conflicting Form 2555 exclusions appear with net investment income", () => {
    const conflictingDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 15_000_000 }],
      scheduleA: { foreignEarnedIncomeExclusionCents: 10_000_000 },
      form8582MagiAdjustments: { foreignEarnedIncomeExclusionCents: 12_000_000 },
      federalDependentCredits: { dependents: [] },
    };
    const parsedConflict = TaxReturnInputSchema.parse(conflictingDraft);
    const conflictResult = calculateReturn(parsedConflict);
    expect(resolveForm2555NiitMagi(parsedConflict, { line: (v) => v }).hasConflict).toBe(true);
    expect(scopeFences(parsedConflict, conflictResult).reasons.some((r) => r.code === "FORM_2555_MAGI_CONFLICT")).toBe(true);
    const readiness = filingReadiness(parsedConflict, conflictResult);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "FORM_2555_MAGI_CONFLICT")).toBe(true);

    const noNiiDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", employer: "Expat Corp", owner: "primary", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
      scheduleA: { foreignEarnedIncomeExclusionCents: 10_000_000 },
      form8582MagiAdjustments: { foreignEarnedIncomeExclusionCents: 12_000_000 },
      federalDependentCredits: { dependents: [] },
    };
    const parsedNoNii = TaxReturnInputSchema.parse(noNiiDraft);
    const noNiiResult = calculateReturn(parsedNoNii);
    expect(scopeFences(parsedNoNii, noNiiResult).reasons.some((r) => r.code === "FORM_2555_MAGI_CONFLICT")).toBe(false);
  });

  it("preserves exact backward compatibility when Form 2555 fields are omitted", () => {
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 15_000_000 }],
    });
    const result = calculateReturn(parsed);
    expect(result.federal.niitMagiCents).toBe(result.federal.agiCents);
    expect(result.federal.niitCents).toBe(0);
    expect(form8960Triggered(parsed, result)).toBe(false);
  });
});
