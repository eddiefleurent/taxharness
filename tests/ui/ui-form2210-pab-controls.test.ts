import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { setForm2210Field } from "../../src/ui/review/advanced-edits.js";
import { TechInvestorEditor } from "../../src/ui/review/TechInvestorEditor.js";
import {
  BLOCKER_FIELD_ANCHORS,
  FORM_2210_PENALTY_RESOLUTION_ANCHOR,
  FORM_2210_UNDERPAYMENT_ANCHOR,
  PRIVATE_ACTIVITY_BOND_CONFIRM_ANCHOR,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";

const UNDERPAID_BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Tech Co", box1WagesCents: 22_000_000, box2FedWithheldCents: 2_000_000 }],
};

const PAB_BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Tech Co", box1WagesCents: 18_000_000, box2FedWithheldCents: 5_000_000 }],
  form1099Ints: [
    {
      id: "int-1",
      payer: "Muni Trust",
      box1InterestCents: 0,
      box8TaxExemptInterestCents: 3_000_000,
      box9PrivateActivityBondInterestCents: 3_000_000,
    },
  ],
};

const readinessCodes = (input: TaxReturnInputDraft) => filingReadiness(input, calculateReturn(input)).reasons.map((r) => r.code);
const exportOk = (input: TaxReturnInputDraft) => evaluateExportGate(TaxReturnInputSchema.parse(input), calculateReturn(input)).ok;

describe("Form 2210 and Private Activity Bond export blockers", () => {
  it("blocks Form 2210 underpayment until IRS billing or dated payments resolve the penalty", () => {
    expect(readinessCodes(UNDERPAID_BASE)).toContain("FORM_2210_UNDERPAYMENT_REVIEW");

    const priorYear: TaxReturnInputDraft = { ...UNDERPAID_BASE, form2210: { priorYearTaxCents: 6_000_000 } };
    expect(readinessCodes(priorYear)).toContain("FORM_2210_PENALTY_UNRESOLVED");

    const irsBilling: TaxReturnInputDraft = { ...UNDERPAID_BASE, form2210: { priorYearTaxCents: 6_000_000, letIrsCalculatePenalty: true } };
    expect(readinessCodes(irsBilling)).not.toContain("FORM_2210_PENALTY_UNRESOLVED");
    expect(exportOk(irsBilling)).toBe(true);

    const dated: TaxReturnInputDraft = {
      ...UNDERPAID_BASE,
      form2210: {
        priorYearTaxCents: 6_000_000,
        penaltyTiming: { asOfDate: "2026-04-15", estimatedPayments: [{ date: "2025-06-15", amountCents: 500_000 }] },
      },
    };
    expect(exportOk(dated)).toBe(true);
  });

  it("clears FORM_2210_UNDERPAYMENT_REVIEW from an empty draft via IRS penalty billing and renders both controls", () => {
    const emptyHtml = renderToStaticMarkup(createElement(TechInvestorEditor, { input: UNDERPAID_BASE, onChange: () => undefined }));
    expect(emptyHtml).toContain('id="tech-prior-year-agi"');
    expect(emptyHtml).toContain('data-testid="tech-irs-penalty"');

    const irsBillingOnly = setForm2210Field(UNDERPAID_BASE, "letIrsCalculatePenalty", true);
    expect(TaxReturnInputSchema.safeParse(irsBillingOnly).success).toBe(true);
    expect(readinessCodes(irsBillingOnly)).not.toContain("FORM_2210_UNDERPAYMENT_REVIEW");
    expect(exportOk(irsBillingOnly)).toBe(true);

    const cleared = setForm2210Field(irsBillingOnly, "letIrsCalculatePenalty", undefined);
    expect(cleared).not.toHaveProperty("form2210");
    expect(TaxReturnInputSchema.safeParse(cleared).success).toBe(true);
    expect(readinessCodes(cleared)).toContain("FORM_2210_UNDERPAYMENT_REVIEW");
  });

  it("applies the PAB exclusion to Form 6251 line 2g and unlocks export on confirm", () => {
    expect(readinessCodes(PAB_BASE)).toContain("FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW");
    const excluded: TaxReturnInputDraft = { ...PAB_BASE, privateActivityBondExcludedCents: 1_000_000 };
    expect(calculateReturn(excluded).federal.form6251?.privateActivityBondInterestCents).toBe(2_000_000);
    const confirmed: TaxReturnInputDraft = { ...excluded, privateActivityBondAmtConfirmed: true };
    expect(readinessCodes(confirmed)).not.toContain("FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW");
    expect(exportOk(confirmed)).toBe(true);
  });

  it("routes all three blocker codes to their review field anchors", () => {
    expect(BLOCKER_FIELD_ANCHORS.FORM_2210_UNDERPAYMENT_REVIEW).toBe(FORM_2210_UNDERPAYMENT_ANCHOR);
    expect(BLOCKER_FIELD_ANCHORS.FORM_2210_PENALTY_UNRESOLVED).toBe(FORM_2210_PENALTY_RESOLUTION_ANCHOR);
    expect(BLOCKER_FIELD_ANCHORS.FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW).toBe(PRIVATE_ACTIVITY_BOND_CONFIRM_ANCHOR);
    expect(warningAnchor("FORM_2210_UNDERPAYMENT_REVIEW", UNDERPAID_BASE)).toBe(FORM_2210_UNDERPAYMENT_ANCHOR);
    expect(warningAnchor("FORM_2210_PENALTY_UNRESOLVED", UNDERPAID_BASE)).toBe(FORM_2210_PENALTY_RESOLUTION_ANCHOR);
    expect(warningAnchor("FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW", PAB_BASE)).toBe(PRIVATE_ACTIVITY_BOND_CONFIRM_ANCHOR);
  });
});
