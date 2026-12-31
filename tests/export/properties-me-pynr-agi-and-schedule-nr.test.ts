import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { ME_1040ME_FIELDS } from "../../src/export/states/me-mo-field-maps.js";
import { ME_1040ME_NR_FIELDS } from "../../src/export/states/pynr-me-vt-nd-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function intField(text: Record<string, string>, field: string): number {
  return Number.parseInt(text[field] ?? "NaN", 10);
}

function expectReconcileError(fn: () => void, expectedCode: "line_mismatch" | "text_mismatch" | "arithmetic_mismatch"): void {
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

function mapAndReconcileMe(draft: TaxReturnInputDraft) {
  const result = calculateReturn(draft);
  const plan = planStatePdfExports(draft, result).find((p) => p.code === "ME");
  const mainSpec = plan?.specs[0];
  const nrSpec = plan?.specs[1];
  if (!plan || !mainSpec) throw new Error("missing ME plan");
  const main = mainSpec.mapFields(draft, plan.stateReturn, result, plan.residency);
  const nr = nrSpec?.mapFields(draft, plan.stateReturn, result, plan.residency);
  reconcileStateReadback(mainSpec, main, draft, plan.stateReturn, result, plan.residency);
  if (nrSpec && nr) reconcileStateReadback(nrSpec, nr, draft, plan.stateReturn, result, plan.residency);
  return { result, plan, mainSpec, nrSpec, main, nr };
}

describe("ME PY/NR Form 1040ME and Schedule NR Maine AGI anchoring and readback checks", () => {
  it("matches engine Maine AGI, phaseouts, and Schedule NR ratios across refund, Treasury, and exemption-phaseout cases", () => {
    const refundDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "ME",
      w2s: [{ id: "me-c1", owner: "primary", employer: "E", box1WagesCents: 12_000_000, box2FedWithheldCents: 0, state: "ME" }],
      form1099Gs: [{ id: "me-g1", payerName: "ME", box2StateLocalRefundCents: 1_000_000, box3RefundYear: 2024 }],
      priorYearItemizedDeductions: true,
      priorYearSaltPaidCents: 1_000_000,
      priorYearSaltCapCents: 1_000_000,
      priorYearItemizedExcessOverStandardCents: 1_000_000,
      partYearStates: [
        { state: "ME", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", stateSourceIncomeCents: 6_000_000 },
      ],
    };
    const refundCase = mapAndReconcileMe(refundDraft);
    expect(intField(refundCase.main.text, ME_1040ME_FIELDS.federalAgi)).toBe(130_000);
    expect(intField(refundCase.main.text, ME_1040ME_FIELDS.additions)).toBe(0);
    expect(intField(refundCase.main.text, ME_1040ME_FIELDS.subtractions)).toBe(10_000);
    expect(intField(refundCase.main.text, ME_1040ME_FIELDS.maineAgi)).toBe(120_000);
    expect(intField(refundCase.main.text, ME_1040ME_FIELDS.deduction)).toBe(11_000);
    expect(intField(refundCase.main.text, ME_1040ME_FIELDS.exemption)).toBe(5_150);
    expect(intField(refundCase.main.text, ME_1040ME_FIELDS.taxableIncome)).toBe(103_850);
    expect(intField(refundCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineIncome1c)).toBe(70_000);
    expect(refundCase.nr!.text[ME_1040ME_NR_FIELDS.incomeRatio2]).toBe("0.5385");
    expect(intField(refundCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineModsTotal5c)).toBe(-10_000);
    expect(intField(refundCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineAgi6)).toBe(60_000);
    expect(refundCase.nr!.text[ME_1040ME_NR_FIELDS.maineAgiRatio7]).toBe("0.5000");

    const treasuryCase = mapAndReconcileMe({
      taxYear: 2025,
      filingStatus: "single",
      state: "ME",
      w2s: [{ id: "me-c2", owner: "primary", employer: "E", box1WagesCents: 11_500_000, box2FedWithheldCents: 0, state: "ME" }],
      form1099Ints: [{ id: "me-i2", owner: "primary", payer: "US", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_500_000 }],
      partYearStates: [{ state: "ME", residency: "nonresident", stateSourceIncomeCents: 6_000_000 }],
    });
    expect(intField(treasuryCase.main.text, ME_1040ME_FIELDS.federalAgi)).toBe(130_000);
    expect(intField(treasuryCase.main.text, ME_1040ME_FIELDS.subtractions)).toBe(15_000);
    expect(intField(treasuryCase.main.text, ME_1040ME_FIELDS.maineAgi)).toBe(115_000);
    expect(intField(treasuryCase.main.text, ME_1040ME_FIELDS.deduction)).toBe(12_000);
    expect(intField(treasuryCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineIncome1c)).toBe(70_000);
    expect(treasuryCase.nr!.text[ME_1040ME_NR_FIELDS.incomeRatio2]).toBe("0.5385");
    expect(intField(treasuryCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineModsTotal5c)).toBe(-15_000);
    expect(intField(treasuryCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineAgi6)).toBe(55_000);
    expect(treasuryCase.nr!.text[ME_1040ME_NR_FIELDS.maineAgiRatio7]).toBe((55_000 / 115_000).toFixed(4));

    const exemptionCase = mapAndReconcileMe({
      taxYear: 2025,
      filingStatus: "single",
      state: "ME",
      w2s: [{ id: "me-c3", owner: "primary", employer: "E", box1WagesCents: 34_000_000, box2FedWithheldCents: 0, state: "ME" }],
      form1099Ints: [{ id: "me-i3", owner: "primary", payer: "US", box1InterestCents: 0, box3UsTreasuryInterestCents: 2_000_000 }],
      partYearStates: [{ state: "ME", residency: "nonresident", stateSourceIncomeCents: 17_000_000 }],
    });
    expect(intField(exemptionCase.main.text, ME_1040ME_FIELDS.federalAgi)).toBe(360_000);
    expect(intField(exemptionCase.main.text, ME_1040ME_FIELDS.subtractions)).toBe(20_000);
    expect(intField(exemptionCase.main.text, ME_1040ME_FIELDS.maineAgi)).toBe(340_000);
    expect(intField(exemptionCase.main.text, ME_1040ME_FIELDS.deduction)).toBe(0);
    expect(intField(exemptionCase.main.text, ME_1040ME_FIELDS.exemption)).toBe(Math.round(5_150 * (1 - (340_000 - 333_450) / 125_000)));
    expect(intField(exemptionCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineModsTotal5c)).toBe(-20_000);
    expect(intField(exemptionCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineAgi6)).toBe(170_000);
    expect(exemptionCase.nr!.text[ME_1040ME_NR_FIELDS.maineAgiRatio7]).toBe("0.5000");

    const { mainSpec, nrSpec, main, nr, plan, result } = refundCase;
    expectReconcileError(
      () =>
        reconcileStateReadback(
          mainSpec,
          { ...main, text: { ...main.text, [ME_1040ME_FIELDS.maineAgi]: "130000" } },
          refundDraft,
          plan.stateReturn,
          result,
          plan.residency,
        ),
      "line_mismatch",
    );
    expectReconcileError(
      () =>
        reconcileStateReadback(
          mainSpec,
          { ...main, text: { ...main.text, [ME_1040ME_FIELDS.subtractions]: "0" } },
          refundDraft,
          plan.stateReturn,
          result,
          plan.residency,
        ),
      "arithmetic_mismatch",
    );
    expectReconcileError(
      () =>
        reconcileStateReadback(
          nrSpec!,
          { ...nr!, text: { ...nr!.text, [ME_1040ME_NR_FIELDS.nonMaineAgi6]: "70000" } },
          refundDraft,
          plan.stateReturn,
          result,
          plan.residency,
        ),
      "line_mismatch",
    );
    expectReconcileError(
      () =>
        reconcileStateReadback(
          nrSpec!,
          { ...nr!, text: { ...nr!.text, [ME_1040ME_NR_FIELDS.incomeRatio2]: "0.5000" } },
          refundDraft,
          plan.stateReturn,
          result,
          plan.residency,
        ),
      "text_mismatch",
    );
    expectReconcileError(
      () =>
        reconcileStateReadback(
          nrSpec!,
          { ...nr!, text: { ...nr!.text, [ME_1040ME_NR_FIELDS.maineAgiRatio7]: "0.5385" } },
          refundDraft,
          plan.stateReturn,
          result,
          plan.residency,
        ),
      "text_mismatch",
    );
  });

  it("handles zero fedAgi, zero maineAgi, meSource > maineAgi, and full-year ME readback without division by zero", () => {
    const zeroCase = mapAndReconcileMe({
      taxYear: 2025,
      filingStatus: "single",
      state: "ME",
      w2s: [],
      partYearStates: [{ state: "ME", residency: "nonresident", stateSourceIncomeCents: 0 }],
    });
    expect(zeroCase.nr!.text[ME_1040ME_NR_FIELDS.incomeRatio2]).toBe("0.0000");
    expect(intField(zeroCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineAgi6)).toBe(0);

    const excessSourceCase = mapAndReconcileMe({
      taxYear: 2025,
      filingStatus: "single",
      state: "ME",
      w2s: [{ id: "me-ex", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, state: "ME" }],
      form1099Ints: [{ id: "me-ex-i", owner: "primary", payer: "US", box1InterestCents: 0, box3UsTreasuryInterestCents: 5_000_000 }],
      partYearStates: [{ state: "ME", residency: "nonresident", stateSourceIncomeCents: 6_000_000 }],
    });
    expect(intField(excessSourceCase.main.text, ME_1040ME_FIELDS.maineAgi)).toBe(50_000);
    expect(intField(excessSourceCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineAgi6)).toBe(0);
    expect(excessSourceCase.nr!.text[ME_1040ME_NR_FIELDS.maineAgiRatio7]).toBe("0.0000");
    expect(
      intField(excessSourceCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineFedAgi4) +
        intField(excessSourceCase.nr!.text, ME_1040ME_NR_FIELDS.nonMaineModsTotal5c),
    ).toBe(0);

    const fullYearDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "ME",
      w2s: [{ id: "me-fy", owner: "primary", employer: "E", box1WagesCents: 11_500_000, box2FedWithheldCents: 0, state: "ME" }],
      form1099Ints: [{ id: "me-fy-i", owner: "primary", payer: "US", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_500_000 }],
    };
    const fy = mapAndReconcileMe(fullYearDraft);
    expect(intField(fy.main.text, ME_1040ME_FIELDS.maineAgi)).toBe(115_000);
    expectReconcileError(
      () =>
        reconcileStateReadback(
          fy.mainSpec,
          { ...fy.main, text: { ...fy.main.text, [ME_1040ME_FIELDS.maineAgi]: "130000" } },
          fullYearDraft,
          fy.plan.stateReturn,
          fy.result,
          fy.plan.residency,
        ),
      "line_mismatch",
    );
  });
});
