import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { AdvancedFormsEditor } from "../../src/ui/review/AdvancedFormsEditor.js";
import {
  addPassiveActivity,
  removePassiveActivity,
  safeHarborText,
  setForm2210Field,
  setForm8606Field,
  setMarketplaceAnnual,
  setMarketplaceCoverage,
  setMarketplaceField,
  setPassiveField,
  setPriorYearTax,
  validateAdvanced,
  validateTech,
} from "../../src/ui/review/advanced-edits.js";
import { setReturnField } from "../../src/ui/review/editor-patch.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { TechInvestorEditor } from "../../src/ui/review/TechInvestorEditor.js";
import {
  ADVANCED_FORMS_SECTION_ID,
  FORM_1116_ANCHOR,
  FORM_2210_PENALTY_RESOLUTION_ANCHOR,
  FORM_2210_SCHEDULE_AI_ANCHOR,
  FORM_2210_UNDERPAYMENT_ANCHOR,
  FORM_8582_ANCHOR,
  FORM_8615_ANCHOR,
  FORM_8962_ANCHOR,
  JSON_BACKED_REVIEW_ANCHORS,
  PRIVATE_ACTIVITY_BOND_CONFIRM_ANCHOR,
} from "../../src/ui/shared/review-anchor-registry.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;
const PRIOR_YEAR_SAFE_HARBOR_AGI_CENTS = dollars(150_000);

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w2-tech", owner: "primary", employer: "Tech Co", box1WagesCents: dollars(120_000), box2FedWithheldCents: dollars(8_000) }],
};

const EDITOR_ANCHORS = [
  ADVANCED_FORMS_SECTION_ID,
  FORM_1116_ANCHOR,
  FORM_8582_ANCHOR,
  FORM_8962_ANCHOR,
  "review-section-tech",
  FORM_2210_UNDERPAYMENT_ANCHOR,
  FORM_2210_PENALTY_RESOLUTION_ANCHOR,
  PRIVATE_ACTIVITY_BOND_CONFIRM_ANCHOR,
];

const readiness = (input: TaxReturnInputDraft) => filingReadiness(input, calculateReturn(input)).reasons.map((reason) => reason.code);

function valid(input: TaxReturnInputDraft): TaxReturnInputDraft {
  expect(TaxReturnInputSchema.safeParse(input).success).toBe(true);
  return input;
}

describe("advanced forms and tech edits", () => {
  it("adds and clears Form 2210, Form 8962, Form 8606 and passive activity facts", () => {
    const prior = valid(setForm2210Field(setPriorYearTax(BASE, dollars(9_000)), "letIrsCalculatePenalty", true));
    expect(prior.form2210).toEqual({ priorYearTaxCents: dollars(9_000), letIrsCalculatePenalty: true });
    const billingOnly = valid(setPriorYearTax(prior, undefined));
    expect(billingOnly.form2210).toEqual({ letIrsCalculatePenalty: true });
    expect(valid(setForm2210Field(billingOnly, "letIrsCalculatePenalty", undefined))).not.toHaveProperty("form2210");
    const agiOnly = valid(
      setPriorYearTax(setForm2210Field(setPriorYearTax(BASE, dollars(9_000)), "priorYearAgiCents", dollars(120_000)), undefined),
    );
    expect(agiOnly.form2210).toEqual({ priorYearAgiCents: dollars(120_000) });
    expect(valid(setForm2210Field(agiOnly, "priorYearAgiCents", undefined))).not.toHaveProperty("form2210");
    const dated: TaxReturnInputDraft = {
      ...prior,
      form2210: { priorYearTaxCents: 1, penaltyTiming: { asOfDate: "2026-04-15", estimatedPayments: [] } },
    };
    expect(setPriorYearTax(dated, undefined)).toBe(dated);
    const marketplace = valid(
      setMarketplaceAnnual(setMarketplaceField(setMarketplaceCoverage(BASE, true), "familySize", 3), "slcspCents", 900),
    );
    expect(marketplace.form8962).toEqual({ familySize: 3, annual: { enrollmentPremiumsCents: 0, slcspCents: 900, aptcCents: 0 } });
    expect(setMarketplaceCoverage(marketplace, false)).not.toHaveProperty("form8962");
    const basis = valid(setForm8606Field(BASE, "spouse", "rothConversionCents", 100));
    expect(basis.spouseForm8606).toEqual({ rothConversionCents: 100 });
    expect(setForm8606Field(basis, "spouse", "rothConversionCents", undefined)).not.toHaveProperty("spouseForm8606");
    const passive = valid(setPassiveField(addPassiveActivity(BASE), 0, "currentIncomeOrLossCents", -500));
    expect(passive.passiveActivities?.[0]).toMatchObject({ name: "Activity 1", currentIncomeOrLossCents: -500 });
    expect(removePassiveActivity(passive, 0)).not.toHaveProperty("passiveActivities");
  });

  it("supports Form 2210 edits from an empty draft, prunes zero-only drafts, and preserves imported JSON-only keys", () => {
    const billed = valid(setForm2210Field(BASE, "letIrsCalculatePenalty", true));
    expect(billed.form2210).toEqual({ letIrsCalculatePenalty: true });
    expect(valid(setForm2210Field(billed, "letIrsCalculatePenalty", undefined))).not.toHaveProperty("form2210");
    expect(valid(setForm2210Field(billed, "letIrsCalculatePenalty", false))).not.toHaveProperty("form2210");

    const negativeAgi = valid(setForm2210Field(BASE, "priorYearAgiCents", -dollars(5_000)));
    expect(negativeAgi.form2210).toEqual({ priorYearAgiCents: -dollars(5_000) });
    expect(valid(setForm2210Field(negativeAgi, "priorYearAgiCents", 0))).not.toHaveProperty("form2210");
    expect(valid(setForm2210Field(BASE, "priorYearAgiCents", 0))).not.toHaveProperty("form2210");

    const zeroAgiWithTax = valid(setForm2210Field(setPriorYearTax(BASE, dollars(4_000)), "priorYearAgiCents", 0));
    expect(valid(setPriorYearTax(zeroAgiWithTax, undefined))).not.toHaveProperty("form2210");

    const importedFilingStatus: TaxReturnInputDraft = {
      ...BASE,
      form2210: { priorYearAgiCents: dollars(100_000), priorYearFilingStatus: "mfj" },
    };
    expect(valid(setForm2210Field(importedFilingStatus, "priorYearAgiCents", 0))).not.toHaveProperty("form2210");
    expect(valid(setForm2210Field(importedFilingStatus, "priorYearAgiCents", undefined))).not.toHaveProperty("form2210");
    expect(valid(setPriorYearTax(importedFilingStatus, dollars(5_000))).form2210).toEqual({
      priorYearTaxCents: dollars(5_000),
      priorYearAgiCents: dollars(100_000),
      priorYearFilingStatus: "mfj",
    });

    const rolledForwardZeroAgi: TaxReturnInputDraft = {
      ...BASE,
      form2210: { priorYearTaxCents: dollars(5_000), priorYearAgiCents: 0, priorYearFilingStatus: "mfj" },
    };
    const clearedRolled = valid(setPriorYearTax(rolledForwardZeroAgi, undefined));
    expect(clearedRolled).not.toHaveProperty("form2210");
    expect(calculateReturn(clearedRolled).federal.form2210).toBeUndefined();

    const importedAllocation: TaxReturnInputDraft = {
      ...BASE,
      form2210: { priorYearTaxCents: dollars(5_000), priorYearJointTaxAllocationRatio: 0.5 },
    };
    expect(valid(setPriorYearTax(importedAllocation, undefined))).not.toHaveProperty("form2210");

    const importedSpouseTax: TaxReturnInputDraft = {
      ...BASE,
      form2210: { letIrsCalculatePenalty: true, priorYearSpouseSeparateTaxCents: dollars(2_000) },
    };
    expect(valid(setForm2210Field(importedSpouseTax, "letIrsCalculatePenalty", undefined))).not.toHaveProperty("form2210");
  });

  it("flags 1095-A advance payments without premiums and an oversized bond exclusion", () => {
    const aptcOnly = setMarketplaceAnnual(setMarketplaceCoverage(BASE, true), "aptcCents", 100);
    expect(validateAdvanced(aptcOnly)).toEqual(["Form 1095-A shows advance credit payments but no enrollment premiums."]);
    const bonds = setReturnField(setReturnField(BASE, "privateActivityBondInterestCents", 500), "privateActivityBondExcludedCents", 600);
    expect(validateTech(bonds)).toEqual(["The excluded private activity bond interest is more than the bond interest on this return."]);
    expect(validateTech(setReturnField(bonds, "privateActivityBondExcludedCents", 500))).toEqual([]);
  });
});

describe("live Form 2210, Form 1116, Form 8606 and Form 6251 recalculation", () => {
  it("Property: with prior-year AGI at or under $150,000 the required payment is the smaller of 90% of this year's tax and last year's tax", () => {
    runProperty({
      name: "Form 2210 required annual payment",
      runs: 20,
      baseSeed: 0x2210_2025,
      generate: (rng) => ({ prior: rng.int(dollars(1_000), dollars(40_000)) }),
      check: ({ prior }) => {
        const input = setForm2210Field(setPriorYearTax(BASE, prior), "priorYearAgiCents", PRIOR_YEAR_SAFE_HARBOR_AGI_CENTS);
        const form = calculateReturn(input).federal.form2210;
        if (!form) throw new Error("expected Form 2210");
        expect(Math.abs(form.requiredAnnualPaymentCents - Math.min(form.currentYearTaxCents * 0.9, prior))).toBeLessThanOrEqual(50);
        expect(form.safeHarborMet).toBe(form.totalPaidCents >= form.requiredAnnualPaymentCents || form.deMinimisExempt);
      },
    });
  });

  it("resolves the penalty and private activity bond blockers from the editor actions", () => {
    const prior = setPriorYearTax(BASE, dollars(20_000));
    expect(readiness(prior)).toContain("FORM_2210_PENALTY_UNRESOLVED");
    expect(safeHarborText(calculateReturn(prior))).toContain("Choose IRS billing below");
    const billed = setForm2210Field(prior, "letIrsCalculatePenalty", true);
    expect(readiness(billed)).not.toContain("FORM_2210_PENALTY_UNRESOLVED");
    expect(safeHarborText(calculateReturn(billed))).toBe("Safe harbor not met. The IRS will figure the penalty and send a bill.");
    const bonds = setReturnField(BASE, "privateActivityBondInterestCents", dollars(1_000));
    expect(readiness(bonds)).toContain("FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW");
    expect(readiness(setReturnField(bonds, "privateActivityBondAmtConfirmed", true))).not.toContain(
      "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
    );
  });

  it("applies the Form 8606 pro rata rule and a general-category foreign tax credit", () => {
    const conversion = dollars(7_000);
    const basis = setForm8606Field(
      setForm8606Field(BASE, "primary", "nondeductibleBasisCents", conversion),
      "primary",
      "rothConversionCents",
      conversion,
    );
    expect(calculateReturn(basis).federal.form8606?.taxableConversionCents).toBe(0);
    const otherIra = dollars(21_000);
    const proRata = calculateReturn(setForm8606Field(basis, "primary", "yearEndTraditionalIraValueCents", otherIra)).federal.form8606;
    const nontaxableOracle = (conversion * conversion) / (otherIra + conversion);
    expect(Math.abs((proRata?.taxableConversionCents ?? 0) - (conversion - nontaxableOracle))).toBeLessThanOrEqual(1);
    const foreign = setReturnField(
      setReturnField(BASE, "foreignGeneralIncomeCents", dollars(10_000)),
      "foreignGeneralTaxPaidCents",
      dollars(500),
    );
    expect(calculateReturn(foreign).federal.foreignTaxCreditCents - calculateReturn(BASE).federal.foreignTaxCreditCents).toBe(dollars(500));
  });

  it("offers expense fields next to the foreign income they reduce and routes edits to the foreign tax credit group", () => {
    const html = renderToStaticMarkup(createElement(AdvancedFormsEditor, { input: BASE, onChange: () => undefined }));
    const order = ["foreignPassiveIncomeCents", "foreignPassiveExpensesCents", "foreignGeneralIncomeCents", "foreignGeneralExpensesCents"];
    const positions = order.map((field) => html.indexOf(`id="advanced-ftc-${field}"`));
    expect(positions.every((position) => position > 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(html).toContain("before other expenses");
    const income = setReturnField(
      setReturnField(BASE, "foreignGeneralIncomeCents", dollars(10_000)),
      "foreignGeneralTaxPaidCents",
      dollars(5_000),
    );
    const limitation = (input: typeof BASE) => calculateReturn(input).federal.form1116General?.limitationCents ?? 0;
    expect(limitation(setReturnField(income, "foreignGeneralExpensesCents", dollars(4_000)))).toBeLessThan(limitation(income));
  });
});

describe("advanced forms and tech editor rendering and routing", () => {
  it("renders the editor anchors once and keeps unsupported advanced anchors on the JSON fallback", () => {
    const input = setPriorYearTax(BASE, dollars(10_000));
    const result = calculateReturn(input);
    const inspector = renderToStaticMarkup(createElement(QuickEditInspector, { input, result, onChange: () => undefined }));
    for (const anchor of EDITOR_ANCHORS) {
      expect(inspector.split(`id="${anchor}"`).length - 1).toBe(1);
      expect(JSON_BACKED_REVIEW_ANCHORS).not.toContain(anchor);
    }
    for (const anchor of [FORM_8615_ANCHOR, FORM_2210_SCHEDULE_AI_ANCHOR]) {
      expect(JSON_BACKED_REVIEW_ANCHORS).toContain(anchor);
      expect(inspector).toContain(`id="${anchor}" data-focus-target="json-inspector-text"`);
    }
    expect(inspector).toContain(`data-testid="tech-impact-total-tax" data-cents="${result.federal.totalTaxCents}"`);
    expect(inspector).toContain(`data-testid="tech-result-required" data-cents="${result.federal.form2210?.requiredAnnualPaymentCents}"`);
  });

  it("renders prior-year AGI and IRS penalty billing controls even when form2210 is undefined", () => {
    const emptyHtml = renderToStaticMarkup(createElement(TechInvestorEditor, { input: BASE, onChange: () => undefined }));
    expect(emptyHtml).toContain('id="tech-prior-year-agi"');
    expect(emptyHtml).toContain('data-testid="tech-irs-penalty"');
    expect(emptyHtml).toContain("Enter last year&#x27;s tax to check the safe harbor or choose IRS penalty billing.");

    const billedOnly = setForm2210Field(BASE, "letIrsCalculatePenalty", true);
    const billedHtml = renderToStaticMarkup(createElement(TechInvestorEditor, { input: billedOnly, onChange: () => undefined }));
    expect(billedHtml).toContain('id="tech-prior-year-agi"');
    expect(billedHtml).toContain('data-testid="tech-irs-penalty"');
    expect(billedHtml).not.toContain("Enter last year&#x27;s tax to check the safe harbor or choose IRS penalty billing.");

    const withPriorTax = setPriorYearTax(BASE, dollars(10_000));
    const priorTaxHtml = renderToStaticMarkup(createElement(TechInvestorEditor, { input: withPriorTax, onChange: () => undefined }));
    expect(priorTaxHtml).not.toContain("Enter last year&#x27;s tax to check the safe harbor or choose IRS penalty billing.");
  });

  it("shows spouse IRA basis only on joint returns and the bond confirmation only when bonds exist", () => {
    const single = renderToStaticMarkup(createElement(TechInvestorEditor, { input: BASE, onChange: () => undefined }));
    expect(single).not.toContain("Spouse&#x27;s Roth conversion");
    expect(single).not.toContain("tech-pab-confirm");
    const joint = setReturnField({ ...BASE, filingStatus: "mfj" }, "privateActivityBondInterestCents", dollars(1_000));
    const jointHtml = renderToStaticMarkup(createElement(TechInvestorEditor, { input: joint, onChange: () => undefined }));
    expect(jointHtml).toContain("Spouse&#x27;s Roth conversion");
    expect(jointHtml).toContain("Include $1,000.00 of private activity bond interest in AMT");
    const advanced = renderToStaticMarkup(
      createElement(AdvancedFormsEditor, { input: setMarketplaceCoverage(BASE, true), onChange: () => undefined }),
    );
    expect(advanced).toContain("Second-lowest cost silver plan");
  });
});
