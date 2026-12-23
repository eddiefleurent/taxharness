import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { MT_FORM2_FIELDS } from "../../src/export/states/mt-form2-field-map.js";
import { NE_1040N_FIELDS } from "../../src/export/states/ne-ky-in-field-maps.js";
import { DE_200_02_FIELDS } from "../../src/export/states/pynr-de-field-map.js";
import { HI_N15_FIELDS, ID_43_FIELDS } from "../../src/export/states/pynr-hi-id-field-maps.js";
import { MT_FORM2_SCH2_FIELDS, NE_1040N_SCH3_FIELDS } from "../../src/export/states/pynr-mt-ne-field-maps.js";
import {
  fillStatePlanSpecs,
  type OfficialStateTemplates,
  planStatePdfExports,
  reconcileStateReadback,
} from "../../src/export/states/state-acroform-registry.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type SupportedState = "ID" | "HI" | "NE" | "MT" | "DE";

const PYNR_TEMPLATE_KEYS: readonly OfficialStateTemplateKey[] = ["id_43", "hi_n15", "ne_1040n", "ne_1040n_sch3", "mt_form2", "de_200_02"];

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025/states");
const hasOfficialTemplates = PYNR_TEMPLATE_KEYS.every((key) => existsSync(resolve(FORMS_DIR, `${key}.pdf`)));

function loadPyNrTemplates(): OfficialStateTemplates {
  const templates: OfficialStateTemplates = {};
  for (const key of PYNR_TEMPLATE_KEYS) {
    templates[key] = readFileSync(resolve(FORMS_DIR, `${key}.pdf`));
  }
  return templates;
}

function pynrDraft(
  state: SupportedState,
  filingStatus: FilingStatus,
  residency: "part_year" | "nonresident",
  withholdingCents = 300_000,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    state,
    w2s: [
      {
        id: `w2-${state.toLowerCase()}`,
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 11_000_000,
        box2FedWithheldCents: 1_500_000,
        state,
        box16StateWagesCents: 5_454_790,
        box17StateWithheldCents: withholdingCents,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: 25_000 },
    partYearStates: [
      {
        state,
        residency,
        ...(residency === "part_year" ? { startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181 } : {}),
        apportionmentRatio: 0.49589,
      },
    ],
  };
}

function intField(text: Record<string, string>, field: string): number {
  return Number.parseInt(text[field] ?? "NaN", 10);
}

function expectReconcileError(fn: () => void, expectedCode: "line_mismatch" | "checkbox_mismatch" | "text_mismatch"): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught instanceof ExportReconciliationError).toBe(true);
  if (caught instanceof ExportReconciliationError) {
    expect(caught.issues.some((issue) => issue.code === expectedCode)).toBe(true);
  }
}

describe.skipIf(!hasOfficialTemplates)("ID, HI, NE, MT, and DE PY/NR state AcroForm PDF fill and readback", () => {
  const templates = hasOfficialTemplates ? loadPyNrTemplates() : {};

  for (const status of ["single", "mfj"] as const) {
    for (const residency of ["part_year", "nonresident"] as const) {
      it(`ID Form 43 (${status}, ${residency}) fills, reads back, and reconciles`, async () => {
        const draft = pynrDraft("ID", status, residency);
        const result = calculateReturn(draft);
        const plan = planStatePdfExports(draft, result).find((p) => p.code === "ID");
        expect(plan?.tier).toBe("official");
        expect(plan?.specs.map((s) => s.key)).toEqual(["id_43"]);
        if (!plan) return;
        const { entries, unmappedFields } = await fillStatePlanSpecs(plan, draft, result, templates, {
          includeForms: true,
          flatten: false,
          strict: true,
        });
        expect(unmappedFields).toEqual([]);
        const readback = entries[0]?.readback;
        expect(readback === undefined).toBe(false);
        if (!readback) return;
        expect(readback.checkboxes[ID_43_FIELDS.yourselfPartYearCheckbox]).toBe(residency === "part_year");
        expect(readback.checkboxes[ID_43_FIELDS.yourselfNonresidentCheckbox]).toBe(residency === "nonresident");
        expect(readback.checkboxes[ID_43_FIELDS.singleCheckbox]).toBe(status === "single");
        expect(readback.checkboxes[ID_43_FIELDS.jointCheckbox]).toBe(status === "mfj");
        const idAgi = intField(readback.text, ID_43_FIELDS.adjustedIncome31B);
        const proratedDed = intField(readback.text, ID_43_FIELDS.proratedDeduction39);
        const taxable = intField(readback.text, ID_43_FIELDS.taxableIncome41);
        expect(Math.abs(idAgi - proratedDed - taxable)).toBeLessThanOrEqual(1);
      }, 60_000);

      it(`HI Form N-15 (${status}, ${residency}) fills, reads back, and reconciles`, async () => {
        const draft = pynrDraft("HI", status, residency);
        const result = calculateReturn(draft);
        const plan = planStatePdfExports(draft, result).find((p) => p.code === "HI");
        expect(plan?.tier).toBe("official");
        expect(plan?.specs.map((s) => s.key)).toEqual(["hi_n15"]);
        if (!plan) return;
        const { entries, unmappedFields } = await fillStatePlanSpecs(plan, draft, result, templates, {
          includeForms: true,
          flatten: false,
          strict: true,
        });
        expect(unmappedFields).toEqual([]);
        const readback = entries[0]?.readback;
        expect(readback === undefined).toBe(false);
        if (!readback) return;
        expect(readback.text[HI_N15_FIELDS.partYearMark] ?? "").toBe(residency === "part_year" ? "X" : "");
        expect(readback.text[HI_N15_FIELDS.nonresidentMark] ?? "").toBe(residency === "nonresident" ? "X" : "");
        expect(readback.text[HI_N15_FIELDS.partYearFromDate] ?? "").toBe(residency === "part_year" ? "010125" : "");
        expect(readback.text[HI_N15_FIELDS.partYearToDate] ?? "").toBe(residency === "part_year" ? "063025" : "");
        expect(readback.text[HI_N15_FIELDS.singleMark] ?? "").toBe(status === "single" ? "X" : "");
        expect(readback.text[HI_N15_FIELDS.mfjMark] ?? "").toBe(status === "mfj" ? "X" : "");
        const hiAgi = intField(readback.text, HI_N15_FIELDS.agiColB);
        const ded = intField(readback.text, HI_N15_FIELDS.standardProrated40b);
        const afterDed = intField(readback.text, HI_N15_FIELDS.afterDeduction41);
        const ex = intField(readback.text, HI_N15_FIELDS.exemptionProrated42b);
        const taxable = intField(readback.text, HI_N15_FIELDS.taxableIncome43);
        expect(Math.abs(hiAgi - ded - afterDed)).toBeLessThanOrEqual(1);
        expect(Math.abs(afterDed - ex - taxable)).toBeLessThanOrEqual(1);
      }, 60_000);

      it(`NE Form 1040N + Schedule III (${status}, ${residency}) fills, reads back, and reconciles`, async () => {
        const draft = pynrDraft("NE", status, residency);
        const result = calculateReturn(draft);
        const plan = planStatePdfExports(draft, result).find((p) => p.code === "NE");
        expect(plan?.tier).toBe("official");
        expect(plan?.specs.map((s) => s.key)).toEqual(["ne_1040n", "ne_1040n_sch3"]);
        if (!plan) return;
        const { entries, unmappedFields } = await fillStatePlanSpecs(plan, draft, result, templates, {
          includeForms: true,
          flatten: false,
          strict: true,
        });
        expect(unmappedFields).toEqual([]);
        const mainRb = entries[0]?.readback;
        const sch3Rb = entries[1]?.readback;
        expect(mainRb === undefined).toBe(false);
        expect(sch3Rb === undefined).toBe(false);
        if (!mainRb || !sch3Rb) return;
        expect(intField(mainRb.text, NE_1040N_FIELDS.taxableIncome)).toBe(intField(sch3Rb.text, NE_1040N_SCH3_FIELDS.neTaxableIncome5));
        expect(intField(mainRb.text, NE_1040N_FIELDS.taxBeforeCredits)).toBe(intField(sch3Rb.text, NE_1040N_SCH3_FIELDS.neIncomeTax9));
        const neFedAgi = intField(mainRb.text, NE_1040N_FIELDS.federalAgi);
        const neDed = intField(mainRb.text, NE_1040N_FIELDS.deduction);
        const neBeforeAdj = intField(mainRb.text, NE_1040N_FIELDS.incomeBeforeAdjustments);
        const neDec = intField(mainRb.text, NE_1040N_FIELDS.adjustmentsDecreasing);
        const neTaxable = intField(mainRb.text, NE_1040N_FIELDS.taxableIncome);
        expect(neDed).toBeGreaterThan(0);
        expect(Math.abs(neFedAgi - neDed - neBeforeAdj)).toBeLessThanOrEqual(1);
        expect(Math.abs(neBeforeAdj - neDec - neTaxable)).toBeLessThanOrEqual(1);
        expect(neDec).toBe(0);
        const tax6 = intField(sch3Rb.text, NE_1040N_SCH3_FIELDS.taxAfterCredits6);
        const cred7 = intField(sch3Rb.text, NE_1040N_SCH3_FIELDS.personalExemptionCredit7);
        const tax8 = intField(sch3Rb.text, NE_1040N_SCH3_FIELDS.taxAfterPersonal8);
        expect(Math.abs(tax6 - cred7 - tax8)).toBeLessThanOrEqual(1);
      }, 60_000);

      it(`MT Form 2 Schedule II (${status}, ${residency}) fills, reads back, and reconciles`, async () => {
        const draft = pynrDraft("MT", status, residency);
        const result = calculateReturn(draft);
        const plan = planStatePdfExports(draft, result).find((p) => p.code === "MT");
        expect(plan?.tier).toBe("official");
        expect(plan?.specs.map((s) => s.key)).toEqual(["mt_form2"]);
        if (!plan) return;
        const { entries, unmappedFields } = await fillStatePlanSpecs(plan, draft, result, templates, {
          includeForms: true,
          flatten: false,
          strict: true,
        });
        expect(unmappedFields).toEqual([]);
        const readback = entries[0]?.readback;
        expect(readback === undefined).toBe(false);
        if (!readback) return;
        expect(readback.checkboxes[MT_FORM2_SCH2_FIELDS.residencyStatusCheckbox]).toBe(
          residency === "part_year" ? "Part-year#20Resident" : "Nonresident",
        );
        expect(readback.checkboxes[MT_FORM2_SCH2_FIELDS.filingStatusCheckbox]).toBe(status === "mfj" ? "2a" : "Single");
        const mtAgi = intField(readback.text, MT_FORM2_FIELDS.federalAgi);
        const mtDed = intField(readback.text, MT_FORM2_FIELDS.deductionPlusQbi);
        const mtBase = intField(readback.text, MT_FORM2_FIELDS.startingBase);
        const mtTaxable = intField(readback.text, MT_FORM2_FIELDS.taxableIncome);
        expect(mtBase).toBeGreaterThan(0);
        expect(Math.abs(mtAgi - mtDed - mtBase)).toBeLessThanOrEqual(1);
        expect(Math.abs(mtBase - mtTaxable)).toBeLessThanOrEqual(1);
        const ordTax = intField(readback.text, MT_FORM2_SCH2_FIELDS.sch2MtOrdTax19);
        const ltcgTax = intField(readback.text, MT_FORM2_SCH2_FIELDS.sch2MtLtcgTax24);
        const total25 = intField(readback.text, MT_FORM2_SCH2_FIELDS.sch2TotalMtTax25);
        expect(Math.abs(ordTax + ltcgTax - total25)).toBeLessThanOrEqual(1);
        expect(intField(readback.text, MT_FORM2_FIELDS.taxBeforeCredits)).toBe(total25);
      }, 60_000);

      it(`DE Form PIT-NON 200-02 (${status}, ${residency}) fills, reads back, and reconciles`, async () => {
        const draft = pynrDraft("DE", status, residency);
        const result = calculateReturn(draft);
        const plan = planStatePdfExports(draft, result).find((p) => p.code === "DE");
        expect(plan?.tier).toBe("official");
        expect(plan?.specs.map((s) => s.key)).toEqual(["de_200_02"]);
        if (!plan) return;
        const { entries, unmappedFields } = await fillStatePlanSpecs(plan, draft, result, templates, {
          includeForms: true,
          flatten: false,
          strict: true,
        });
        expect(unmappedFields).toEqual([]);
        const readback = entries[0]?.readback;
        expect(readback === undefined).toBe(false);
        if (!readback) return;
        expect(readback.checkboxes[DE_200_02_FIELDS.fullYearNonResidentCheckbox]).toBe(residency === "nonresident");
        expect(readback.radios?.filingStatus).toBe(status === "mfj" ? "Choice2" : "Choice1");
        if (residency === "part_year") {
          expect(readback.text[DE_200_02_FIELDS.partYearStart]).toBe("01-01-2025");
          expect(readback.text[DE_200_02_FIELDS.partYearEnd]).toBe("06-30-2025");
        }
        const deAgi38 = intField(readback.text, DE_200_02_FIELDS.deAgi38);
        const ded39 = intField(readback.text, DE_200_02_FIELDS.deduction39);
        const ded41 = intField(readback.text, DE_200_02_FIELDS.totalDeductions41);
        const taxable42 = intField(readback.text, DE_200_02_FIELDS.taxableIncome42);
        const scheduleTax = intField(readback.text, DE_200_02_FIELDS.scheduleTax43);
        const prorationDec = Number.parseFloat(readback.text[DE_200_02_FIELDS.prorationDecimal43] ?? "NaN");
        const grossTax = intField(readback.text, DE_200_02_FIELDS.taxLiability43);
        const credits = intField(readback.text, DE_200_02_FIELDS.totalNonrefCredits47);
        const balance = intField(readback.text, DE_200_02_FIELDS.balance48);
        expect(ded39).toBe(ded41);
        expect(ded39).toBe(status === "mfj" ? 6_500 : 3_250);
        expect(Math.abs(deAgi38 - ded41 - taxable42)).toBeLessThanOrEqual(1);
        expect(Math.abs(Math.round(scheduleTax * prorationDec) - grossTax)).toBeLessThanOrEqual(2);
        expect(Math.abs(grossTax - credits - balance)).toBeLessThanOrEqual(1);
      }, 60_000);
    }
  }

  it("reconcileStateReadback rejects tampered residency markers and tax amounts on ID, HI, NE, MT, and DE forms", () => {
    const idDraft = pynrDraft("ID", "single", "part_year");
    const idRes = calculateReturn(idDraft);
    const idPlan = planStatePdfExports(idDraft, idRes).find((p) => p.code === "ID");
    const idSpec = idPlan?.specs[0];
    if (!idPlan || !idSpec) throw new Error("missing ID plan");
    const idVals = idSpec.mapFields(idDraft, idPlan.stateReturn, idRes, idPlan.residency);
    const badIdCb: FormFieldValues = { ...idVals, checkboxes: { ...idVals.checkboxes, [ID_43_FIELDS.yourselfPartYearCheckbox]: false } };
    expectReconcileError(
      () => reconcileStateReadback(idSpec, badIdCb, idDraft, idPlan.stateReturn, idRes, idPlan.residency),
      "checkbox_mismatch",
    );

    const hiDraft = pynrDraft("HI", "single", "nonresident");
    const hiRes = calculateReturn(hiDraft);
    const hiPlan = planStatePdfExports(hiDraft, hiRes).find((p) => p.code === "HI");
    const hiSpec = hiPlan?.specs[0];
    if (!hiPlan || !hiSpec) throw new Error("missing HI plan");
    const hiVals = hiSpec.mapFields(hiDraft, hiPlan.stateReturn, hiRes, hiPlan.residency);
    const badHiText: FormFieldValues = { ...hiVals, text: { ...hiVals.text, [HI_N15_FIELDS.nonresidentMark]: "" } };
    expectReconcileError(
      () => reconcileStateReadback(hiSpec, badHiText, hiDraft, hiPlan.stateReturn, hiRes, hiPlan.residency),
      "text_mismatch",
    );

    const deDraft = pynrDraft("DE", "single", "nonresident");
    const deRes = calculateReturn(deDraft);
    const dePlan = planStatePdfExports(deDraft, deRes).find((p) => p.code === "DE");
    const deSpec = dePlan?.specs[0];
    if (!dePlan || !deSpec) throw new Error("missing DE plan");
    const deVals = deSpec.mapFields(deDraft, dePlan.stateReturn, deRes, dePlan.residency);
    const badDeTax: FormFieldValues = { ...deVals, text: { ...deVals.text, [DE_200_02_FIELDS.balance48]: "99999" } };
    expectReconcileError(
      () => reconcileStateReadback(deSpec, badDeTax, deDraft, dePlan.stateReturn, deRes, dePlan.residency),
      "line_mismatch",
    );
  });

  it("handles DE zero ratioBps without NaN/Infinity and HI part-year without dates", () => {
    const deZeroDraft: TaxReturnInputDraft = {
      ...pynrDraft("DE", "single", "nonresident", 0),
      partYearStates: [{ state: "DE", residency: "nonresident", apportionmentRatio: 0 }],
    };
    const deZeroRes = calculateReturn(deZeroDraft);
    const deZeroPlan = planStatePdfExports(deZeroDraft, deZeroRes).find((p) => p.code === "DE");
    const deZeroSpec = deZeroPlan?.specs[0];
    if (!deZeroPlan || !deZeroSpec) throw new Error("missing DE plan");
    const deZeroVals = deZeroSpec.mapFields(deZeroDraft, deZeroPlan.stateReturn, deZeroRes, deZeroPlan.residency);
    for (const val of Object.values(deZeroVals.text)) {
      expect(val).not.toContain("NaN");
      expect(val).not.toContain("Infinity");
    }
    expect(intField(deZeroVals.text, DE_200_02_FIELDS.deduction39)).toBe(3250);
    expect(intField(deZeroVals.text, DE_200_02_FIELDS.scheduleTax43)).toBe(0);
    expect(intField(deZeroVals.text, DE_200_02_FIELDS.taxLiability43)).toBe(0);

    const hiNoDatesDraft: TaxReturnInputDraft = {
      ...pynrDraft("HI", "single", "part_year"),
      partYearStates: [{ state: "HI", residency: "part_year", apportionmentRatio: 0.5 }],
    };
    const hiNoDatesRes = calculateReturn(hiNoDatesDraft);
    const hiNoDatesPlan = planStatePdfExports(hiNoDatesDraft, hiNoDatesRes).find((p) => p.code === "HI");
    const hiNoDatesSpec = hiNoDatesPlan?.specs[0];
    if (!hiNoDatesPlan || !hiNoDatesSpec) throw new Error("missing HI plan");
    const hiNoDatesVals = hiNoDatesSpec.mapFields(hiNoDatesDraft, hiNoDatesPlan.stateReturn, hiNoDatesRes, hiNoDatesPlan.residency);
    expect(hiNoDatesVals.text[HI_N15_FIELDS.partYearFromDate] ?? "").toBe("");
    expect(hiNoDatesVals.text[HI_N15_FIELDS.partYearToDate] ?? "").toBe("");
  });
});

describe("NE and MT PY/NR wrapper footing, warnings, and intermediate reconciliation", () => {
  it("NE 1040N PY/NR foots intermediate lines and omits NE_SCHEDULE_I_BUNDLED when decreasing adjustments are zero", () => {
    const draft = pynrDraft("NE", "single", "part_year");
    const result = calculateReturn(draft);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === "NE");
    const spec = plan?.specs[0];
    if (!plan || !spec) throw new Error("missing NE plan");
    const vals = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
    expect(intField(vals.text, NE_1040N_FIELDS.federalAgi)).toBe(110_000);
    expect(intField(vals.text, NE_1040N_FIELDS.deduction)).toBe(8_600);
    expect(intField(vals.text, NE_1040N_FIELDS.incomeBeforeAdjustments)).toBe(101_400);
    expect(intField(vals.text, NE_1040N_FIELDS.adjustmentsDecreasing)).toBe(0);
    expect(intField(vals.text, NE_1040N_FIELDS.taxableIncome)).toBe(101_400);
    expect(vals.warnings.some((w) => w.startsWith("NE_SCHEDULE_I_BUNDLED"))).toBe(false);
    reconcileStateReadback(spec, vals, draft, plan.stateReturn, result, plan.residency);
    for (const field of [NE_1040N_FIELDS.deduction, NE_1040N_FIELDS.incomeBeforeAdjustments, NE_1040N_FIELDS.adjustmentsDecreasing]) {
      const tampered: FormFieldValues = { ...vals, text: { ...vals.text, [field]: "99999" } };
      expectReconcileError(() => reconcileStateReadback(spec, tampered, draft, plan.stateReturn, result, plan.residency), "line_mismatch");
    }
  });

  it("NE 1040N PY/NR re-emits NE_SCHEDULE_I_BUNDLED with recomputed full-year decreasing amount when Treasury interest is present", () => {
    const draft: TaxReturnInputDraft = {
      ...pynrDraft("NE", "single", "part_year"),
      form1099Ints: [{ id: "int-1", payer: "TreasuryDirect", box1InterestCents: 500_000, box3UsTreasuryInterestCents: 500_000 }],
    };
    const result = calculateReturn(draft);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === "NE");
    const spec = plan?.specs[0];
    if (!plan || !spec) throw new Error("missing NE plan");
    const vals = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
    expect(intField(vals.text, NE_1040N_FIELDS.adjustmentsDecreasing)).toBe(5_000);
    const schI = vals.warnings.find((w) => w.startsWith("NE_SCHEDULE_I_BUNDLED"));
    expect(schI === undefined).toBe(false);
    expect(schI ?? "").toContain("$5000");
    reconcileStateReadback(spec, vals, draft, plan.stateReturn, result, plan.residency);
  });

  it("MT Form 2 PY/NR foots Page 1 lines and Page 2 LTCG tax lines cleanly for above-threshold and straddling LTCG", () => {
    const aboveDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "MT",
      w2s: [
        { id: "w2-mt", owner: "primary", employer: "Synthetic", box1WagesCents: 6_000_000, box2FedWithheldCents: 800_000, state: "MT" },
      ],
      capitalLots: [
        {
          id: "cap-1",
          source: "1099-b",
          broker: "Broker",
          description: "Long term sale",
          term: "long",
          covered: true,
          proceedsCents: 6_000_000,
          costBasisCents: 2_000_000,
        },
      ],
      partYearStates: [{ state: "MT", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 }],
    };
    const aboveRes = calculateReturn(aboveDraft);
    const abovePlan = planStatePdfExports(aboveDraft, aboveRes).find((p) => p.code === "MT");
    const aboveSpec = abovePlan?.specs[0];
    if (!abovePlan || !aboveSpec) throw new Error("missing MT plan");
    const aboveVals = aboveSpec.mapFields(aboveDraft, abovePlan.stateReturn, aboveRes, abovePlan.residency);
    expect(intField(aboveVals.text, MT_FORM2_FIELDS.federalAgi)).toBe(100_000);
    expect(intField(aboveVals.text, MT_FORM2_FIELDS.deductionPlusQbi)).toBe(15_750);
    expect(intField(aboveVals.text, MT_FORM2_FIELDS.startingBase)).toBe(84_250);
    expect(intField(aboveVals.text, MT_FORM2_FIELDS.subtractions)).toBe(0);
    expect(intField(aboveVals.text, MT_FORM2_FIELDS.taxableIncome)).toBe(84_250);
    expect(intField(aboveVals.text, MT_FORM2_FIELDS.p2LtcgLowerBase)).toBe(0);
    expect(intField(aboveVals.text, MT_FORM2_FIELDS.p2LtcgLowerTax)).toBe(0);
    expect(intField(aboveVals.text, MT_FORM2_FIELDS.p2LtcgUpperBase)).toBe(40_000);
    expect(intField(aboveVals.text, MT_FORM2_FIELDS.p2LtcgUpperTax)).toBe(1_640);
    expect(intField(aboveVals.text, MT_FORM2_FIELDS.p2LtcgTax)).toBe(1_640);
    expect(aboveVals.warnings.some((w) => w.startsWith("MT_SUBTRACTIONS_BUNDLED"))).toBe(false);
    reconcileStateReadback(aboveSpec, aboveVals, aboveDraft, abovePlan.stateReturn, aboveRes, abovePlan.residency);

    for (const field of [
      MT_FORM2_FIELDS.deductionPlusQbi,
      MT_FORM2_FIELDS.startingBase,
      MT_FORM2_FIELDS.p2LtcgLowerTax,
      MT_FORM2_FIELDS.p2LtcgUpperTax,
    ]) {
      const tampered: FormFieldValues = { ...aboveVals, text: { ...aboveVals.text, [field]: "99999" } };
      expectReconcileError(
        () => reconcileStateReadback(aboveSpec, tampered, aboveDraft, abovePlan.stateReturn, aboveRes, abovePlan.residency),
        "line_mismatch",
      );
    }

    const straddleDraft: TaxReturnInputDraft = {
      ...aboveDraft,
      w2s: [
        { id: "w2-mt2", owner: "primary", employer: "Synthetic", box1WagesCents: 2_575_000, box2FedWithheldCents: 200_000, state: "MT" },
      ],
      capitalLots: [
        {
          id: "cap-2",
          source: "1099-b",
          broker: "Broker",
          description: "Straddle LTCG",
          term: "long",
          covered: true,
          proceedsCents: 5_000_000,
          costBasisCents: 2_000_000,
        },
      ],
    };
    const straddleRes = calculateReturn(straddleDraft);
    const straddlePlan = planStatePdfExports(straddleDraft, straddleRes).find((p) => p.code === "MT");
    const straddleSpec = straddlePlan?.specs[0];
    if (!straddlePlan || !straddleSpec) throw new Error("missing MT straddle plan");
    const straddleVals = straddleSpec.mapFields(straddleDraft, straddlePlan.stateReturn, straddleRes, straddlePlan.residency);
    const lowerTax = intField(straddleVals.text, MT_FORM2_FIELDS.p2LtcgLowerTax);
    const upperTax = intField(straddleVals.text, MT_FORM2_FIELDS.p2LtcgUpperTax);
    const totalLtcgTax = intField(straddleVals.text, MT_FORM2_FIELDS.p2LtcgTax);
    expect(lowerTax).toBeGreaterThan(0);
    expect(upperTax).toBeGreaterThan(0);
    expect(Math.abs(lowerTax + upperTax - totalLtcgTax)).toBeLessThanOrEqual(1);
    reconcileStateReadback(straddleSpec, straddleVals, straddleDraft, straddlePlan.stateReturn, straddleRes, straddlePlan.residency);
  });

  it("handles zero/low AGI and multi-year (2022-2026) tables for NE and MT PY/NR", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      for (const state of ["NE", "MT"] as const) {
        const lowDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state,
          w2s: [
            {
              id: `low-${state}-${taxYear}`,
              owner: "primary",
              employer: "Synthetic",
              box1WagesCents: 400_000,
              box2FedWithheldCents: 0,
              state,
            },
          ],
          partYearStates: [{ state, residency: "nonresident", apportionmentRatio: 0.5 }],
        };
        const lowRes = calculateReturn(lowDraft);
        const lowPlan = planStatePdfExports(lowDraft, lowRes).find((p) => p.code === state);
        const lowSpec = lowPlan?.specs[0];
        if (!lowPlan || !lowSpec) throw new Error(`missing ${state} plan`);
        const lowVals = lowSpec.mapFields(lowDraft, lowPlan.stateReturn, lowRes, lowPlan.residency);
        reconcileStateReadback(lowSpec, lowVals, lowDraft, lowPlan.stateReturn, lowRes, lowPlan.residency);
        if (state === "NE") {
          expect(intField(lowVals.text, NE_1040N_FIELDS.taxableIncome)).toBe(0);
          expect(lowVals.warnings.some((w) => w.startsWith("NE_SCHEDULE_I_BUNDLED"))).toBe(false);
        } else {
          expect(intField(lowVals.text, MT_FORM2_FIELDS.taxableIncome)).toBe(0);
          expect(intField(lowVals.text, MT_FORM2_FIELDS.additions)).toBe(0);
          expect(lowVals.warnings.some((w) => w.startsWith("MT_SUBTRACTIONS_BUNDLED"))).toBe(taxYear <= 2023);
        }
      }
    }
  });
});
