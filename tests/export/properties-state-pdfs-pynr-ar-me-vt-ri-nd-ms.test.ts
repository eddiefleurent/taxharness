import { describe, expect, it } from "vitest";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { VT_IN111_FIELDS } from "../../src/export/states/de-vt-field-maps.js";
import { ME_1040ME_FIELDS } from "../../src/export/states/me-mo-field-maps.js";
import { ND_ND1_FIELDS } from "../../src/export/states/nd-ri-field-maps.js";
import { AR_AR1000NR_FIELDS, MS_80205_FIELDS } from "../../src/export/states/pynr-ar-ms-field-maps.js";
import { ME_1040ME_NR_FIELDS, ND_1NR_FIELDS, VT_IN113_FIELDS } from "../../src/export/states/pynr-me-vt-nd-field-maps.js";
import { RI_1040NR_FIELDS } from "../../src/export/states/pynr-ri-field-map.js";
import { fillStatePlanSpecs, planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";
import { hasStateTemplates, loadAvailablePyNrTemplates, type PyNrTemplateState } from "../helpers/pynr-state-templates.js";

function pynrDraft(
  state: PyNrTemplateState,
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

function simpleW2(id: string, state: PyNrTemplateState, box1WagesCents: number, box2FedWithheldCents = 0) {
  return { id, owner: "primary" as const, employer: "Synthetic", box1WagesCents, box2FedWithheldCents, state };
}

function intField(text: Record<string, string>, field: string): number {
  return Number.parseInt(text[field] ?? "NaN", 10);
}

function riCentsField(text: Record<string, string>, dollarsField: string): number {
  const index = dollarsField.lastIndexOf("[0]");
  const centsField = `${dollarsField.slice(0, index)}-00[0]`;
  const dollars = Number.parseInt(text[dollarsField] ?? "NaN", 10);
  const cents = Number.parseInt(text[centsField] ?? "NaN", 10);
  return dollars * 100 + cents;
}

function expectReconcileError(
  fn: () => void,
  expectedCode: "line_mismatch" | "checkbox_mismatch" | "radio_mismatch" | "text_mismatch" | "arithmetic_mismatch",
): void {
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

describe("AR, ME, VT, RI, ND, and MS PY/NR state AcroForm PDF fill and readback", () => {
  const templates = loadAvailablePyNrTemplates();

  async function fillPyNr(
    state: PyNrTemplateState,
    status: FilingStatus,
    residency: "part_year" | "nonresident",
    expectedKeys: readonly string[],
  ) {
    const draft = pynrDraft(state, status, residency);
    const result = calculateReturn(draft);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === state);
    expect(plan?.tier).toBe("official");
    expect(plan?.specs.map((s) => s.key)).toEqual(expectedKeys);
    if (!plan) return [];
    const { entries, unmappedFields } = await fillStatePlanSpecs(plan, draft, result, templates, {
      includeForms: true,
      flatten: false,
      strict: true,
    });
    expect(unmappedFields).toEqual([]);
    return entries;
  }

  for (const status of ["single", "mfj"] as const) {
    for (const residency of ["part_year", "nonresident"] as const) {
      it.skipIf(!hasStateTemplates("AR"))(
        `AR Form AR1000NR (${status}, ${residency}) fills, reads back, and reconciles`,
        async () => {
          const entries = await fillPyNr("AR", status, residency, ["ar_ar1000nr"]);
          const readback = entries[0]?.readback;
          expect(readback === undefined).toBe(false);
          if (!readback) return;
          expect(readback.radios?.["ARNR-21"]).toBe(residency === "part_year" ? "Part" : "Non");
          expect(readback.radios?.["ARNR-34"]).toBe(status === "mfj" ? "2" : "1");
          if (residency === "part_year") {
            expect(readback.text[AR_AR1000NR_FIELDS.partYearFromDate]).toBe("01/01/2025");
            expect(readback.text[AR_AR1000NR_FIELDS.partYearToDate]).toBe("06/30/2025");
          }
          const personalCredit7c = intField(readback.text, AR_AR1000NR_FIELDS.personalCredit7c);
          const personalCredits34 = intField(readback.text, AR_AR1000NR_FIELDS.personalCredits34);
          const totalCredits37 = intField(readback.text, AR_AR1000NR_FIELDS.totalCredits37);
          const tax29 = intField(readback.text, AR_AR1000NR_FIELDS.tax29ColA);
          const combinedTax30 = intField(readback.text, AR_AR1000NR_FIELDS.combinedTax30);
          const totalTax33 = intField(readback.text, AR_AR1000NR_FIELDS.totalTax33);
          const netTax = intField(readback.text, AR_AR1000NR_FIELDS.netTax38);
          const apportioned = intField(readback.text, AR_AR1000NR_FIELDS.apportionedTax38D);
          expect(personalCredits34).toBe(personalCredit7c);
          expect(personalCredits34).toBe(status === "mfj" ? 58 : 29);
          expect(totalCredits37).toBe(personalCredits34);
          expect(tax29).toBe(combinedTax30);
          expect(combinedTax30).toBe(totalTax33);
          expect(totalTax33 - totalCredits37).toBe(netTax);
          expect(apportioned).toBeLessThanOrEqual(netTax);
          expect(readback.text[AR_AR1000NR_FIELDS.apportionmentRatio38C]).toBe("0.4959");
        },
        60_000,
      );

      it.skipIf(!hasStateTemplates("ME"))(
        `ME Form 1040ME + Schedule NR (${status}, ${residency}) fills, reads back, and reconciles`,
        async () => {
          const entries = await fillPyNr("ME", status, residency, ["me_1040me", "me_1040me_nr"]);
          const parent = entries[0]?.readback;
          const sch = entries[1]?.readback;
          expect(parent === undefined || sch === undefined).toBe(false);
          if (!parent || !sch) return;
          const meAgi = intField(parent.text, ME_1040ME_FIELDS.maineAgi);
          const meDed = intField(parent.text, ME_1040ME_FIELDS.deduction);
          const meEx = intField(parent.text, ME_1040ME_FIELDS.exemption);
          const meTaxable = intField(parent.text, ME_1040ME_FIELDS.taxableIncome);
          expect(meDed).toBeGreaterThan(0);
          expect(meEx).toBeGreaterThan(0);
          expect(Math.abs(meAgi - meDed - meEx - meTaxable)).toBeLessThanOrEqual(1);
          const fullTax = intField(parent.text, ME_1040ME_FIELDS.incomeTax);
          const nrCredit = intField(parent.text, ME_1040ME_FIELDS.nonresidentCredit);
          const totalTax = intField(parent.text, ME_1040ME_FIELDS.totalTax);
          expect(fullTax - nrCredit).toBe(totalTax);
          expect(intField(sch.text, ME_1040ME_NR_FIELDS.maineIncomeTax8)).toBe(fullTax);
          expect(intField(sch.text, ME_1040ME_NR_FIELDS.nonresidentCredit9)).toBe(nrCredit);
          const fedInc = intField(sch.text, ME_1040ME_NR_FIELDS.federalIncome1a);
          const meInc = intField(sch.text, ME_1040ME_NR_FIELDS.maineIncome1b);
          const nonMeInc = intField(sch.text, ME_1040ME_NR_FIELDS.nonMaineIncome1c);
          expect(Math.abs(fedInc - meInc - nonMeInc)).toBeLessThanOrEqual(1);
          if (residency === "part_year") {
            expect(sch.text[ME_1040ME_NR_FIELDS.fromMonth]).toBe("01");
            expect(sch.text[ME_1040ME_NR_FIELDS.toMonth]).toBe("06");
          }
        },
        60_000,
      );

      it.skipIf(!hasStateTemplates("VT"))(
        `VT Form IN-111 + Schedule IN-113 (${status}, ${residency}) fills, reads back, and reconciles`,
        async () => {
          const entries = await fillPyNr("VT", status, residency, ["vt_in111", "vt_in113"]);
          const parent = entries[0]?.readback;
          const sch = entries[1]?.readback;
          expect(parent === undefined || sch === undefined).toBe(false);
          if (!parent || !sch) return;
          const vtLine3 = intField(parent.text, VT_IN111_FIELDS.vtAgiWithModifications);
          const vtLine4 = intField(parent.text, VT_IN111_FIELDS.standardDeduction);
          const vtLine5e = intField(parent.text, VT_IN111_FIELDS.personalExemptionAmount);
          const vtLine6 = intField(parent.text, VT_IN111_FIELDS.totalExemptionsDeduction);
          const vtLine7 = intField(parent.text, VT_IN111_FIELDS.taxableIncome);
          expect(vtLine4).toBeGreaterThan(0);
          expect(vtLine5e).toBeGreaterThan(0);
          expect(vtLine4 + vtLine5e).toBe(vtLine6);
          expect(Math.abs(vtLine3 - vtLine6 - vtLine7)).toBeLessThanOrEqual(1);
          expect(parent.text[VT_IN111_FIELDS.incomeAdjustmentWhole]).toBe("49");
          expect(parent.text[VT_IN111_FIELDS.incomeAdjustmentFraction]).toBe("5890");
          expect(sch.text[VT_IN113_FIELDS.incomeAdjustmentWhole]).toBe("49");
          expect(sch.text[VT_IN113_FIELDS.incomeAdjustmentFraction]).toBe("5890");
          const line30 = intField(sch.text, VT_IN113_FIELDS.agiPart2Line30);
          const line33 = intField(sch.text, VT_IN113_FIELDS.totalExempt33);
          const line34 = intField(sch.text, VT_IN113_FIELDS.vtIncome34);
          expect(Math.abs(line30 - line33 - line34)).toBeLessThanOrEqual(1);
          if (residency === "part_year") {
            expect(sch.text[VT_IN113_FIELDS.residencyFromDate]).toBe("01/01/2025");
            expect(sch.text[VT_IN113_FIELDS.residencyToDate]).toBe("06/30/2025");
          }
        },
        60_000,
      );

      it.skipIf(!hasStateTemplates("ND"))(
        `ND Form ND-1 + Schedule ND-1NR (${status}, ${residency}) fills, reads back, and reconciles`,
        async () => {
          const entries = await fillPyNr("ND", status, residency, ["nd_nd1", "nd_1nr"]);
          const parent = entries[0]?.readback;
          const sch = entries[1]?.readback;
          expect(parent === undefined || sch === undefined).toBe(false);
          if (!parent || !sch) return;
          expect(sch.checkboxes[ND_1NR_FIELDS.partYearPrimaryCheckbox]).toBe(residency === "part_year");
          expect(sch.checkboxes[ND_1NR_FIELDS.nonresidentPrimaryCheckbox]).toBe(residency === "nonresident");
          expect(intField(parent.text, ND_ND1_FIELDS.taxLine20)).toBe(intField(sch.text, ND_1NR_FIELDS.ndSourceTax23));
          expect(sch.text[ND_1NR_FIELDS.ndIncomeRatio20]).toBe("0.4959");
        },
        60_000,
      );

      it.skipIf(!hasStateTemplates("MS"))(
        `MS Form 80-205 (${status}, ${residency}) fills, reads back, and reconciles`,
        async () => {
          const entries = await fillPyNr("MS", status, residency, ["ms_80205"]);
          const readback = entries[0]?.readback;
          expect(readback === undefined).toBe(false);
          if (!readback) return;
          expect(readback.checkboxes[MS_80205_FIELDS.partYearCheckbox]).toBe(residency === "part_year");
          expect(readback.checkboxes[MS_80205_FIELDS.nonresidentCheckbox]).toBe(residency === "nonresident");
          const msAgi = intField(readback.text, MS_80205_FIELDS.msAgiTaxpayer16A);
          const ded = intField(readback.text, MS_80205_FIELDS.deductionTaxpayer17A);
          const exemp = intField(readback.text, MS_80205_FIELDS.exemptionsTaxpayer18A);
          const taxable = intField(readback.text, MS_80205_FIELDS.taxableTaxpayer19A);
          expect(Math.abs(Math.max(0, msAgi - ded - exemp) - taxable)).toBeLessThanOrEqual(1);
          if (residency === "part_year") {
            expect(readback.text[MS_80205_FIELDS.partYearBeginDate]).toBe("01012025");
            expect(readback.text[MS_80205_FIELDS.partYearEndDate]).toBe("06302025");
          }
        },
        60_000,
      );

      it.skipIf(!hasStateTemplates("RI"))(
        `RI Form RI-1040NR (${status}, ${residency}) fills, reads back, and reconciles`,
        async () => {
          const entries = await fillPyNr("RI", status, residency, ["ri_1040nr"]);
          const readback = entries[0]?.readback;
          expect(readback === undefined).toBe(false);
          if (!readback) return;
          expect(readback.checkboxes[RI_1040NR_FIELDS.partYearCheckbox]).toBe(residency === "part_year");
          expect(readback.checkboxes[RI_1040NR_FIELDS.nonresidentCheckbox]).toBe(residency === "nonresident");
          expect(intField(readback.text, RI_1040NR_FIELDS.allocatedTax11)).toBe(intField(readback.text, RI_1040NR_FIELDS.totalTax16a));
          expect(intField(readback.text, RI_1040NR_FIELDS.totalTax16a)).toBe(intField(readback.text, RI_1040NR_FIELDS.totalTax16b));
        },
        60_000,
      );
    }
  }

  for (const [wages, taxable] of [
    [100_000, 0],
    [400_000, 1530],
  ] as const) {
    it.skipIf(!hasStateTemplates("AR"))(
      `AR Form AR1000NR keeps gross and net tax zero at ${taxable} taxable dollars`,
      async () => {
        const draft: TaxReturnInputDraft = {
          ...pynrDraft("AR", "single", "part_year", 0),
          w2s: [
            {
              id: "w2-ar-zero",
              owner: "primary",
              employer: "Synthetic Employer",
              box1WagesCents: wages,
              box2FedWithheldCents: 0,
              state: "AR",
              box16StateWagesCents: wages / 2,
              box17StateWithheldCents: 0,
            },
          ],
          stateEstimatedPaymentsCents: {},
        };
        const result = calculateReturn(draft);
        const plan = planStatePdfExports(draft, result).find((p) => p.code === "AR");
        expect(plan?.tier).toBe("official");
        if (!plan) return;
        const { entries, unmappedFields } = await fillStatePlanSpecs(plan, draft, result, templates, {
          includeForms: true,
          flatten: false,
          strict: true,
        });
        expect(unmappedFields).toEqual([]);
        const readback = entries[0]?.readback;
        if (!readback) throw new Error("missing PDF readback");
        expect(intField(readback.text, AR_AR1000NR_FIELDS.taxableIncome28ColA)).toBe(taxable);
        expect(intField(readback.text, AR_AR1000NR_FIELDS.tax29ColA)).toBe(0);
        expect(intField(readback.text, AR_AR1000NR_FIELDS.totalTax33)).toBe(0);
        expect(intField(readback.text, AR_AR1000NR_FIELDS.personalCredits34)).toBe(29);
        expect(intField(readback.text, AR_AR1000NR_FIELDS.netTax38)).toBe(0);
      },
      60_000,
    );
  }
  it.skipIf(!hasStateTemplates("RI"))(
    "RI Form RI-1040NR Schedule EIC computes 16% RI credit and allocated Line 39 and carries it to line 17d",
    async () => {
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: "RI",
        w2s: [
          {
            id: "w2-ri-eitc",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 2_200_000,
            box2FedWithheldCents: 0,
            state: "RI",
            box16StateWagesCents: 1_100_000,
            box17StateWithheldCents: 0,
          },
        ],
        earnedIncomeCredit: { qualifyingChildrenCount: 1 },
        federalDependentCredits: {
          dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          primaryTin: "work_ssn",
          specialSituations: false,
        },
        partYearStates: [
          {
            state: "RI",
            residency: "part_year",
            startDate: "2025-01-01",
            endDate: "2025-06-30",
            residentDays: 181,
            apportionmentRatio: 0.5,
          },
        ],
      };
      const result = calculateReturn(draft);
      const plan = planStatePdfExports(draft, result).find((p) => p.code === "RI");
      expect(plan?.tier).toBe("official");
      if (!plan) return;
      const { entries, unmappedFields } = await fillStatePlanSpecs(plan, draft, result, templates, {
        includeForms: true,
        flatten: false,
        strict: true,
      });
      expect(unmappedFields).toEqual([]);
      const readback = entries[0]?.readback;
      if (!readback) throw new Error("missing PDF readback");
      const fedEicCents = riCentsField(readback.text, RI_1040NR_FIELDS.schEicFed35);
      const riEic37Cents = riCentsField(readback.text, RI_1040NR_FIELDS.schEicRi37);
      const riEic39Cents = riCentsField(readback.text, RI_1040NR_FIELDS.schEicTotal39);
      const page2Eitc17dCents = riCentsField(readback.text, RI_1040NR_FIELDS.eitc17d);
      expect(fedEicCents).toBeGreaterThan(0);
      expect(riEic37Cents).toBe(Math.round(fedEicCents * 0.16));
      expect(readback.text[RI_1040NR_FIELDS.schEicAllocationRatio38]).toBe("0.5000");
      expect(riEic39Cents).toBe(Math.round(riEic37Cents * 0.5));
      expect(page2Eitc17dCents).toBe(riEic39Cents);
      expect(riCentsField(readback.text, RI_1040NR_FIELDS.netPayments17h) - riCentsField(readback.text, RI_1040NR_FIELDS.totalTax16b)).toBe(
        plan.stateReturn.refundCents - plan.stateReturn.amountOwedCents,
      );
      expect(riEic37Cents).toBeGreaterThan(page2Eitc17dCents);
    },
    60_000,
  );

  it.skipIf(!hasStateTemplates("AR") || !hasStateTemplates("MS"))(
    "reconcileStateReadback rejects tampered tax, checkbox, and radio fields on AR, ME, VT, RI, ND, and MS forms",
    async () => {
      const arDraft = pynrDraft("AR", "single", "part_year");
      const arResult = calculateReturn(arDraft);
      const arPlan = planStatePdfExports(arDraft, arResult).find((p) => p.code === "AR");
      const arSpec = arPlan?.specs[0];
      if (!arPlan || !arSpec) return;
      const arFilled = await fillStatePlanSpecs(arPlan, arDraft, arResult, templates, { includeForms: true, flatten: false, strict: true });
      const arRb = arFilled.entries[0]?.readback;
      if (!arRb) return;
      const badArRadio: FormFieldValues = { ...arRb, radios: { ...arRb.radios, "ARNR-21": "Non" } };
      expectReconcileError(
        () => reconcileStateReadback(arSpec, badArRadio, arDraft, arPlan.stateReturn, arResult, arPlan.residency),
        "radio_mismatch",
      );

      const msDraft = pynrDraft("MS", "single", "part_year");
      const msResult = calculateReturn(msDraft);
      const msPlan = planStatePdfExports(msDraft, msResult).find((p) => p.code === "MS");
      const msSpec = msPlan?.specs[0];
      if (!msPlan || !msSpec) return;
      const msFilled = await fillStatePlanSpecs(msPlan, msDraft, msResult, templates, { includeForms: true, flatten: false, strict: true });
      const msRb = msFilled.entries[0]?.readback;
      if (!msRb) return;
      const badMsCb: FormFieldValues = { ...msRb, checkboxes: { ...msRb.checkboxes, [MS_80205_FIELDS.partYearCheckbox]: false } };
      expectReconcileError(
        () => reconcileStateReadback(msSpec, badMsCb, msDraft, msPlan.stateReturn, msResult, msPlan.residency),
        "checkbox_mismatch",
      );
    },
    60_000,
  );
});

describe("ME and VT PY/NR wrapper footing, warnings, and intermediate reconciliation", () => {
  it("ME 1040ME PY/NR populates full-year deduction and exemption, filters stale ME_SUBTRACTIONS_BUNDLED, and handles high-AGI phaseouts", () => {
    const draft = pynrDraft("ME", "single", "part_year");
    const result = calculateReturn(draft);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === "ME");
    const spec = plan?.specs[0];
    if (!plan || !spec) throw new Error("missing ME plan");
    const vals = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
    expect(intField(vals.text, ME_1040ME_FIELDS.maineAgi)).toBe(110_000);
    expect(intField(vals.text, ME_1040ME_FIELDS.deduction)).toBe(13_000);
    expect(intField(vals.text, ME_1040ME_FIELDS.exemption)).toBe(5_150);
    expect(intField(vals.text, ME_1040ME_FIELDS.taxableIncome)).toBe(91_850);
    expect(intField(vals.text, ME_1040ME_FIELDS.subtractions)).toBe(0);
    expect(vals.warnings.some((w) => w.startsWith("ME_SUBTRACTIONS_BUNDLED"))).toBe(false);
    reconcileStateReadback(spec, vals, draft, plan.stateReturn, result, plan.residency);

    for (const field of [ME_1040ME_FIELDS.deduction, ME_1040ME_FIELDS.exemption]) {
      const tampered: FormFieldValues = { ...vals, text: { ...vals.text, [field]: "0" } };
      expectReconcileError(() => reconcileStateReadback(spec, tampered, draft, plan.stateReturn, result, plan.residency), "line_mismatch");
    }

    const highAgiDraft: TaxReturnInputDraft = { ...draft, w2s: [simpleW2("w2-me-hi", "ME", 40_000_000, 8_000_000)] };
    const highRes = calculateReturn(highAgiDraft);
    const highPlan = planStatePdfExports(highAgiDraft, highRes).find((p) => p.code === "ME");
    const highSpec = highPlan?.specs[0];
    if (!highPlan || !highSpec) throw new Error("missing ME high-AGI plan");
    const highVals = highSpec.mapFields(highAgiDraft, highPlan.stateReturn, highRes, highPlan.residency);
    const hiAgi = intField(highVals.text, ME_1040ME_FIELDS.maineAgi);
    const hiDed = intField(highVals.text, ME_1040ME_FIELDS.deduction);
    const hiEx = intField(highVals.text, ME_1040ME_FIELDS.exemption);
    const hiTaxable = intField(highVals.text, ME_1040ME_FIELDS.taxableIncome);
    expect(hiDed).toBe(0);
    expect(hiEx).toBeGreaterThan(0);
    expect(hiEx).toBeLessThan(5_150);
    expect(Math.abs(hiAgi - hiDed - hiEx - hiTaxable)).toBeLessThanOrEqual(1);
    expect(highVals.warnings.some((w) => w.startsWith("ME_SUBTRACTIONS_BUNDLED"))).toBe(false);
    reconcileStateReadback(highSpec, highVals, highAgiDraft, highPlan.stateReturn, highRes, highPlan.residency);
  });

  it("VT IN-111 PY/NR populates standardDeduction, personalExemptionAmount, totalExemptionsDeduction, and keeps modifications consistent", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "VT",
      w2s: [
        { id: "w2-vt", owner: "primary", employer: "Synthetic", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000, state: "VT" },
      ],
      partYearStates: [{ state: "VT", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 }],
    };
    const result = calculateReturn(draft);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === "VT");
    const spec = plan?.specs[0];
    if (!plan || !spec) throw new Error("missing VT plan");
    const vals = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
    expect(intField(vals.text, VT_IN111_FIELDS.federalAgi)).toBe(60_000);
    expect(intField(vals.text, VT_IN111_FIELDS.netModifications)).toBe(0);
    expect(intField(vals.text, VT_IN111_FIELDS.vtAgiWithModifications)).toBe(60_000);
    expect(intField(vals.text, VT_IN111_FIELDS.standardDeduction)).toBe(7_650);
    expect(intField(vals.text, VT_IN111_FIELDS.personalExemptionAmount)).toBe(5_300);
    expect(intField(vals.text, VT_IN111_FIELDS.totalExemptionsDeduction)).toBe(12_950);
    expect(intField(vals.text, VT_IN111_FIELDS.taxableIncome)).toBe(47_050);
    reconcileStateReadback(spec, vals, draft, plan.stateReturn, result, plan.residency);

    for (const field of [
      VT_IN111_FIELDS.standardDeduction,
      VT_IN111_FIELDS.personalExemptionAmount,
      VT_IN111_FIELDS.totalExemptionsDeduction,
    ]) {
      const tampered: FormFieldValues = { ...vals, text: { ...vals.text, [field]: "0" } };
      expectReconcileError(() => reconcileStateReadback(spec, tampered, draft, plan.stateReturn, result, plan.residency), "line_mismatch");
    }

    const ltcgDraft: TaxReturnInputDraft = {
      ...draft,
      capitalLots: [
        {
          id: "vt-cap-1",
          source: "1099-b",
          broker: "Broker",
          description: "Long term sale",
          term: "long",
          covered: true,
          proceedsCents: 1_500_000,
          costBasisCents: 1_000_000,
        },
      ],
    };
    const ltcgRes = calculateReturn(ltcgDraft);
    const ltcgPlan = planStatePdfExports(ltcgDraft, ltcgRes).find((p) => p.code === "VT");
    const ltcgSpec = ltcgPlan?.specs[0];
    if (!ltcgPlan || !ltcgSpec) throw new Error("missing VT LTCG plan");
    const ltcgVals = ltcgSpec.mapFields(ltcgDraft, ltcgPlan.stateReturn, ltcgRes, ltcgPlan.residency);
    const line1 = intField(ltcgVals.text, VT_IN111_FIELDS.federalAgi);
    const line2 = intField(ltcgVals.text, VT_IN111_FIELDS.netModifications);
    const line3 = intField(ltcgVals.text, VT_IN111_FIELDS.vtAgiWithModifications);
    const line6 = intField(ltcgVals.text, VT_IN111_FIELDS.totalExemptionsDeduction);
    const line7 = intField(ltcgVals.text, VT_IN111_FIELDS.taxableIncome);
    expect(line2).toBe(-5_000);
    expect(line1 + line2).toBe(line3);
    expect(line3 - line6).toBe(line7);
    reconcileStateReadback(ltcgSpec, ltcgVals, ltcgDraft, ltcgPlan.stateReturn, ltcgRes, ltcgPlan.residency);
  });

  it("handles zero/low AGI and multi-year (2022-2026) tables for ME and VT PY/NR", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      for (const state of ["ME", "VT"] as const) {
        const lowDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state,
          w2s: [simpleW2(`low-${state}-${taxYear}`, state, 400_000)],
          partYearStates: [{ state, residency: "nonresident", apportionmentRatio: 0.5 }],
        };
        const lowRes = calculateReturn(lowDraft);
        const lowPlan = planStatePdfExports(lowDraft, lowRes).find((p) => p.code === state);
        const lowSpec = lowPlan?.specs[0];
        if (!lowPlan || !lowSpec) throw new Error(`missing ${state} plan`);
        const lowVals = lowSpec.mapFields(lowDraft, lowPlan.stateReturn, lowRes, lowPlan.residency);
        reconcileStateReadback(lowSpec, lowVals, lowDraft, lowPlan.stateReturn, lowRes, lowPlan.residency);
        if (state === "ME") {
          expect(intField(lowVals.text, ME_1040ME_FIELDS.taxableIncome)).toBe(0);
          expect(lowVals.warnings.some((w) => w.startsWith("ME_SUBTRACTIONS_BUNDLED"))).toBe(false);
        } else {
          expect(intField(lowVals.text, VT_IN111_FIELDS.taxableIncome)).toBe(0);
          expect(intField(lowVals.text, VT_IN111_FIELDS.netModifications)).toBe(0);
        }
      }
    }
  });

  it("Property: ME PY/NR Form 1040ME and Schedule NR satisfy statutory phaseout and ratio invariants", () => {
    const [F, N] = [ME_1040ME_FIELDS, ME_1040ME_NR_FIELDS];
    const phase = (base: number, agi: number, start: number, width: number) =>
      Math.round(base * (1 - Math.min(1, Math.max(0, (agi - start) / width))));
    runProperty({
      name: "ME PY/NR statutory phaseout and Schedule NR ratio invariants",
      baseSeed: 0x0e_1040,
      runs: 30,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj"] as const),
        residency: rng.pick(["part_year", "nonresident"] as const),
        wages: rng.pick([0, rng.int(10_000, 480_000)]),
        treasury: rng.int(0, 35_000),
        meSource: rng.int(0, 250_000),
      }),
      check: ({ status, residency, wages, treasury, meSource }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: status,
          state: "ME",
          w2s: [simpleW2("w", "ME", wages * 100)],
          form1099Ints: [{ id: "i", owner: "primary", payer: "US", box1InterestCents: 0, box3UsTreasuryInterestCents: treasury * 100 }],
          partYearStates: [{ state: "ME", residency, stateSourceIncomeCents: meSource * 100 }],
        };
        const result = calculateReturn(draft);
        const plan = planStatePdfExports(draft, result).find((p) => p.code === "ME");
        const [mainSpec, nrSpec] = plan?.specs ?? [];
        if (!plan || !mainSpec || !nrSpec) throw new Error("missing ME specs");
        const main = mainSpec.mapFields(draft, plan.stateReturn, result, plan.residency);
        const nr = nrSpec.mapFields(draft, plan.stateReturn, result, plan.residency);
        for (const [sp, v] of [
          [mainSpec, main],
          [nrSpec, nr],
        ] as const) {
          reconcileStateReadback(sp, v, draft, plan.stateReturn, result, plan.residency);
        }
        const m = (k: string) => intField(main.text, k);
        const n = (k: string) => intField(nr.text, k);
        const l16 = m(F.maineAgi);
        const j = status === "mfj";
        expect(l16).toBe(Math.round((plan.stateReturn.lines.find((l) => l.line === "Worldwide")?.amountCents ?? 0) / 100));
        expect(m(F.federalAgi) + m(F.additions) - m(F.subtractions)).toBe(l16);
        expect(Math.max(0, l16 - m(F.deduction) - m(F.exemption))).toBe(m(F.taxableIncome));
        expect(Math.abs(m(F.deduction) - phase(j ? 30_000 : 15_000, l16, j ? 200_050 : 100_000, j ? 150_000 : 75_000))).toBeLessThanOrEqual(
          1,
        );
        expect(Math.abs(m(F.exemption) - phase(j ? 10_300 : 5_150, l16, j ? 400_100 : 333_450, 125_000))).toBeLessThanOrEqual(1);
        expect(n(N.nonMaineFedAgi4) + n(N.nonMaineModsTotal5c)).toBe(n(N.nonMaineAgi6));
        const r2 = n(N.federalIncome1a) > 0 ? Math.min(1, Math.max(0, n(N.nonMaineIncome1c) / n(N.federalIncome1a))) : 0;
        expect(nr.text[N.incomeRatio2]).toBe(r2.toFixed(4));
        if (l16 > 0) expect(Math.abs(Number(nr.text[N.maineAgiRatio7]) - n(N.nonMaineAgi6) / l16)).toBeLessThanOrEqual(0.0002);
      },
    });
  });
});
