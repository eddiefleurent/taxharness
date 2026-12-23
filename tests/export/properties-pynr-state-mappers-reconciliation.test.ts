import { describe, expect, it } from "vitest";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { AL_FORM40_FIELDS } from "../../src/export/states/al-hi-field-maps.js";
import { KS_K40_FIELDS } from "../../src/export/states/ks-k40-fields.js";
import { MO_MO1040_FIELDS } from "../../src/export/states/mo-field-map.js";
import { AL_40NR_FIELDS, LA_IT540B_FIELDS, OK_511NR_FIELDS } from "../../src/export/states/pynr-al-la-ok-field-maps.js";
import { IA_126_FIELDS, MO_NRI_FIELDS } from "../../src/export/states/pynr-ia-ks-mo-field-maps.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { reconcileStateReadback } from "../../src/export/states/state-reconcile.js";
import { IA_1040_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type PyNrState = "LA" | "IA" | "MO" | "KS" | "AL" | "OK";

function pynrDraft(state: PyNrState, filingStatus: FilingStatus, residency: "part_year" | "nonresident"): TaxReturnInputDraft {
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
        box17StateWithheldCents: 300_000,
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

function iaCentsField(text: Record<string, string>, field: string): number {
  const rawD = text[field] ?? "0";
  const neg = rawD.startsWith("-");
  const d = Math.abs(Number.parseInt(rawD, 10));
  const c = Number.parseInt(text[`${field} (cents)`] ?? "0", 10);
  const total = d * 100 + c;
  return neg ? -total : total;
}

function mapPyNr(state: PyNrState, filingStatus: FilingStatus, residency: "part_year" | "nonresident") {
  const draft = pynrDraft(state, filingStatus, residency);
  const result = calculateReturn(draft);
  const plans = planStatePdfExports(draft, result);
  const plan = plans.find((p) => p.code === state);
  if (!plan) throw new Error(`Missing plan for ${state}`);
  const mapped = plan.specs.map((spec) => ({ spec, values: spec.mapFields(draft, plan.stateReturn, result, plan.residency) }));
  return { draft, result, plan, mapped };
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

describe("MO, AL, LA, OK, IA, and KS PY/NR mappers and reconciliation checks", () => {
  for (const status of ["single", "mfj"] as const) {
    for (const residency of ["part_year", "nonresident"] as const) {
      it(`LA IT-540B (${status}, ${residency}) reconciles LAAGI - LASTDED = LANETINC and residency checkboxes`, () => {
        const { draft, result, plan, mapped } = mapPyNr("LA", status, residency);
        const entry = mapped.find((m) => m.spec.key === "la_it540b");
        expect(entry === undefined).toBe(false);
        if (!entry) return;
        const { text, checkboxes } = entry.values;
        expect(checkboxes[LA_IT540B_FIELDS.partYearCheckbox]).toBe(residency === "part_year");
        expect(checkboxes[LA_IT540B_FIELDS.nonresidentCheckbox]).toBe(residency === "nonresident");
        const laAgi = intField(text, LA_IT540B_FIELDS.laAgi);
        const stdDed = intField(text, LA_IT540B_FIELDS.standardDeduction);
        const netInc = intField(text, LA_IT540B_FIELDS.taxableIncome);
        expect(Math.abs(laAgi - stdDed - netInc)).toBeLessThanOrEqual(1);
        reconcileStateReadback(entry.spec, entry.values, draft, plan.stateReturn, result, plan.residency);
      });

      it(`IA 1040 + IA 126 (${status}, ${residency}) reconciles Line 2+3=4, Line 7-11=12, Line 12-13=14, and residency checkboxes`, () => {
        const { draft, result, plan, mapped } = mapPyNr("IA", status, residency);
        const ia1040 = mapped.find((m) => m.spec.key === "ia_1040");
        const ia126 = mapped.find((m) => m.spec.key === "ia_126");
        expect(ia1040 === undefined).toBe(false);
        expect(ia126 === undefined).toBe(false);
        if (!ia1040 || !ia126) return;
        const t = ia1040.values.text;
        expect(iaCentsField(t, IA_1040_FIELDS.fedTaxable) + iaCentsField(t, IA_1040_FIELDS.iaModifications)).toBe(
          iaCentsField(t, IA_1040_FIELDS.iaTaxable),
        );
        expect(iaCentsField(t, IA_1040_FIELDS.totalTax) - iaCentsField(t, IA_1040_FIELDS.totalCredits)).toBe(
          iaCentsField(t, IA_1040_FIELDS.balanceAfterCredits),
        );
        expect(iaCentsField(t, IA_1040_FIELDS.balanceAfterCredits) - iaCentsField(t, IA_1040_FIELDS.partYearCredit)).toBe(
          iaCentsField(t, IA_1040_FIELDS.balanceAfterPartYear),
        );
        expect(ia126.values.checkboxes[IA_126_FIELDS.residencyStatus]).toBe(residency === "part_year" ? "Part#20Year" : "Nonresident");
        reconcileStateReadback(ia1040.spec, ia1040.values, draft, plan.stateReturn, result, plan.residency);
        reconcileStateReadback(ia126.spec, ia126.values, draft, plan.stateReturn, result, plan.residency);
      });

      it(`MO 1040 + MO-NRI (${status}, ${residency}) reconciles Line 27Y = Line 29Y and MO-NRI residency checkboxes`, () => {
        const { draft, result, plan, mapped } = mapPyNr("MO", status, residency);
        const mo1040 = mapped.find((m) => m.spec.key === "mo_1040");
        const moNri = mapped.find((m) => m.spec.key === "mo_nri");
        expect(mo1040 === undefined).toBe(false);
        expect(moNri === undefined).toBe(false);
        if (!mo1040 || !moNri) return;
        const t = mo1040.values.text;
        expect(intField(t, MO_MO1040_FIELDS.allocatedY)).toBe(intField(t, MO_MO1040_FIELDS.taxableY));
        expect(
          Math.abs(
            intField(t, MO_MO1040_FIELDS.moAgiTotal) -
              intField(t, MO_MO1040_FIELDS.totalDeductions) -
              intField(t, MO_MO1040_FIELDS.subtotal),
          ),
        ).toBeLessThanOrEqual(1);
        expect(moNri.values.checkboxes[MO_NRI_FIELDS.partYearCheckbox]).toBe(residency === "part_year");
        expect(moNri.values.checkboxes[MO_NRI_FIELDS.nonresidentCheckbox]).toBe(residency === "nonresident");
        reconcileStateReadback(mo1040.spec, mo1040.values, draft, plan.stateReturn, result, plan.residency);
        reconcileStateReadback(moNri.spec, moNri.values, draft, plan.stateReturn, result, plan.residency);
      });

      it(`KS K-40 + Sch S Part B (${status}, ${residency}) reconciles Line 3 - Line 6 = Line 7 and residency checkboxes`, () => {
        const { draft, result, plan, mapped } = mapPyNr("KS", status, residency);
        const k40 = mapped.find((m) => m.spec.key === "ks_k40");
        expect(k40 === undefined).toBe(false);
        if (!k40) return;
        const t = k40.values.text;
        expect(intField(t, KS_K40_FIELDS.deduction) + intField(t, KS_K40_FIELDS.exemptionAllowance)).toBe(
          intField(t, KS_K40_FIELDS.totalDeductions),
        );
        expect(intField(t, KS_K40_FIELDS.ksAgi) - intField(t, KS_K40_FIELDS.totalDeductions)).toBe(
          intField(t, KS_K40_FIELDS.taxableIncome),
        );
        expect(k40.values.checkboxes[KS_K40_FIELDS.residentCheckbox]).toBe(false);
        expect(k40.values.checkboxes["residency status - part-year resident"]).toBe(residency === "part_year");
        expect(k40.values.checkboxes["residency status - nonresident"]).toBe(residency === "nonresident");
        reconcileStateReadback(k40.spec, k40.values, draft, plan.stateReturn, result, plan.residency);
      });

      it(`OK 511-NR (${status}, ${residency}) reconciles Line 10 + Line 11 = Line 12 and Line 9 - Line 12 = Line 13`, () => {
        const { draft, result, plan, mapped } = mapPyNr("OK", status, residency);
        const ok = mapped.find((m) => m.spec.key === "ok_511nr");
        expect(ok === undefined).toBe(false);
        if (!ok) return;
        const t = ok.values.text;
        expect(intField(t, OK_511NR_FIELDS.line10) + intField(t, OK_511NR_FIELDS.exemptions11)).toBe(
          intField(t, OK_511NR_FIELDS.totalDeductions12),
        );
        expect(intField(t, OK_511NR_FIELDS.line9) - intField(t, OK_511NR_FIELDS.totalDeductions12)).toBe(
          intField(t, OK_511NR_FIELDS.taxableIncome13),
        );
        expect(ok.values.checkboxes[OK_511NR_FIELDS.residencyStatusCheckbox]).toBe(residency === "part_year" ? "partyear" : "noresident");
        reconcileStateReadback(ok.spec, ok.values, draft, plan.stateReturn, result, plan.residency);
      });
    }

    it(`AL Form 40 part-year (${status}) reconciles Lines 11-14 = Line 15, MM/DD/YYYY dates, and checkboxes`, () => {
      const { draft, result, plan, mapped } = mapPyNr("AL", status, "part_year");
      const al40 = mapped.find((m) => m.spec.key === "al_40");
      expect(al40 === undefined).toBe(false);
      if (!al40) return;
      const t = al40.values.text;
      const sum11to14 =
        intField(t, AL_FORM40_FIELDS.deduction) +
        intField(t, AL_FORM40_FIELDS.fedTaxDeduction) +
        intField(t, AL_FORM40_FIELDS.personalExemption) +
        intField(t, AL_FORM40_FIELDS.dependentExemption);
      expect(Math.abs(sum11to14 - intField(t, AL_FORM40_FIELDS.totalDeductions))).toBeLessThanOrEqual(1);
      expect(
        Math.abs(
          intField(t, AL_FORM40_FIELDS.alAgi) - intField(t, AL_FORM40_FIELDS.totalDeductions) - intField(t, AL_FORM40_FIELDS.taxableIncome),
        ),
      ).toBeLessThanOrEqual(1);
      expect(t.PRTYRBEGDATE).toBe("01/01/2025");
      expect(t.PRTYRENDDTE).toBe("06/30/2025");
      expect(al40.values.checkboxes.CHKPRTYRRES).toBe(true);
      expect(al40.values.checkboxes[AL_FORM40_FIELDS.fullYearResidentCheckbox]).toBe(false);
      reconcileStateReadback(al40.spec, al40.values, draft, plan.stateReturn, result, plan.residency);
    });

    it(`AL Form 40NR nonresident (${status}) reconciles Lines 13-16 = Line 17`, () => {
      const { draft, result, plan, mapped } = mapPyNr("AL", status, "nonresident");
      const alNr = mapped.find((m) => m.spec.key === "al_40nr");
      expect(alNr === undefined).toBe(false);
      if (!alNr) return;
      const t = alNr.values.text;
      const sum13to16 =
        intField(t, AL_40NR_FIELDS.deduction13) +
        intField(t, AL_40NR_FIELDS.fedTaxDeduction14) +
        intField(t, AL_40NR_FIELDS.personalExemption15) +
        intField(t, AL_40NR_FIELDS.dependentExemption16);
      expect(Math.abs(sum13to16 - intField(t, AL_40NR_FIELDS.totalDeductions17))).toBeLessThanOrEqual(1);
      expect(
        Math.abs(
          intField(t, AL_40NR_FIELDS.alAgi12c) -
            intField(t, AL_40NR_FIELDS.totalDeductions17) -
            intField(t, AL_40NR_FIELDS.taxableIncome18),
        ),
      ).toBeLessThanOrEqual(1);
      reconcileStateReadback(alNr.spec, alNr.values, draft, plan.stateReturn, result, plan.residency);
    });
  }

  it("reconcileStateReadback rejects all 7 reintroduced PY/NR mapper defects", () => {
    const la = mapPyNr("LA", "single", "part_year");
    const laEntry = la.mapped[0];
    if (!laEntry) throw new Error("missing LA");
    const laMissingCb: FormFieldValues = {
      ...laEntry.values,
      checkboxes: { ...laEntry.values.checkboxes, [LA_IT540B_FIELDS.partYearCheckbox]: false },
    };
    expectReconcileError(
      () => reconcileStateReadback(laEntry.spec, laMissingCb, la.draft, la.plan.stateReturn, la.result, la.plan.residency),
      "checkbox_mismatch",
    );
    const laUnproratedDed: FormFieldValues = {
      ...laEntry.values,
      text: { ...laEntry.values.text, [LA_IT540B_FIELDS.standardDeduction]: "12500" },
    };
    expectReconcileError(
      () => reconcileStateReadback(laEntry.spec, laUnproratedDed, la.draft, la.plan.stateReturn, la.result, la.plan.residency),
      "line_mismatch",
    );

    const ia = mapPyNr("IA", "single", "part_year");
    const ia1040 = ia.mapped.find((m) => m.spec.key === "ia_1040");
    if (!ia1040) throw new Error("missing IA");
    const iaStaleMod: FormFieldValues = {
      ...ia1040.values,
      text: { ...ia1040.values.text, [IA_1040_FIELDS.iaModifications]: "-47512", [`${IA_1040_FIELDS.iaModifications} (cents)`]: "37" },
    };
    expectReconcileError(
      () => reconcileStateReadback(ia1040.spec, iaStaleMod, ia.draft, ia.plan.stateReturn, ia.result, ia.plan.residency),
      "line_mismatch",
    );

    const mo = mapPyNr("MO", "single", "part_year");
    const mo1040 = mo.mapped.find((m) => m.spec.key === "mo_1040");
    if (!mo1040) throw new Error("missing MO");
    const moStale27Y: FormFieldValues = { ...mo1040.values, text: { ...mo1040.values.text, [MO_MO1040_FIELDS.allocatedY]: "46350" } };
    expectReconcileError(
      () => reconcileStateReadback(mo1040.spec, moStale27Y, mo.draft, mo.plan.stateReturn, mo.result, mo.plan.residency),
      "line_mismatch",
    );

    const ks = mapPyNr("KS", "single", "part_year");
    const k40 = ks.mapped.find((m) => m.spec.key === "ks_k40");
    if (!k40) throw new Error("missing KS");
    const ksZeroDed: FormFieldValues = { ...k40.values, text: { ...k40.values.text, [KS_K40_FIELDS.deduction]: "0" } };
    expectReconcileError(
      () => reconcileStateReadback(k40.spec, ksZeroDed, ks.draft, ks.plan.stateReturn, ks.result, ks.plan.residency),
      "line_mismatch",
    );

    const alPy = mapPyNr("AL", "single", "part_year");
    const al40 = alPy.mapped[0];
    if (!al40) throw new Error("missing AL 40");
    const alIsoDate: FormFieldValues = { ...al40.values, text: { ...al40.values.text, PRTYRBEGDATE: "2025-01-01" } };
    expectReconcileError(
      () => reconcileStateReadback(al40.spec, alIsoDate, alPy.draft, alPy.plan.stateReturn, alPy.result, alPy.plan.residency),
      "text_mismatch",
    );
    const alWrongCb: FormFieldValues = { ...al40.values, checkboxes: { ...al40.values.checkboxes, CHKPRTYRRES: false } };
    expectReconcileError(
      () => reconcileStateReadback(al40.spec, alWrongCb, alPy.draft, alPy.plan.stateReturn, alPy.result, alPy.plan.residency),
      "checkbox_mismatch",
    );

    const alNr = mapPyNr("AL", "single", "nonresident");
    const al40Nr = alNr.mapped[0];
    if (!al40Nr) throw new Error("missing AL 40NR");
    const alBlank13: FormFieldValues = { ...al40Nr.values, text: { ...al40Nr.values.text, [AL_40NR_FIELDS.deduction13]: "" } };
    expectReconcileError(
      () => reconcileStateReadback(al40Nr.spec, alBlank13, alNr.draft, alNr.plan.stateReturn, alNr.result, alNr.plan.residency),
      "line_mismatch",
    );

    const ok = mapPyNr("OK", "single", "nonresident");
    const ok511Nr = ok.mapped[0];
    if (!ok511Nr) throw new Error("missing OK 511NR");
    const okBlank11: FormFieldValues = { ...ok511Nr.values, text: { ...ok511Nr.values.text, [OK_511NR_FIELDS.exemptions11]: "" } };
    expectReconcileError(
      () => reconcileStateReadback(ok511Nr.spec, okBlank11, ok.draft, ok.plan.stateReturn, ok.result, ok.plan.residency),
      "line_mismatch",
    );
  });
});
