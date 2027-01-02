import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { hasCreditInput } from "../../src/ui/review/BreakCreditSections.js";
import {
  addAdoptionCarryforward,
  addAdoptionChild,
  addCasualtyEvent,
  addCasualtyProperty,
  breaksImpact,
  clearSpouseHsaAmounts,
  removeAdoptionCarryforward,
  removeAdoptionChild,
  removeCasualtyProperty,
  setAdoptionChildField,
  setAdoptionMfsException,
  setCasualtyPropertyField,
  setHsaCoverage,
  setHsaField,
  setHsaSpouseCoverage,
  setIraField,
  setSaversField,
  setSectionField,
  validateBreaks,
} from "../../src/ui/review/break-edits.js";
import { removeScheduleCBusiness } from "../../src/ui/review/business-edits.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { TaxBreaksEditor } from "../../src/ui/review/TaxBreaksEditor.js";
import {
  FORM_4684_ANCHOR,
  FORM_5695_ANCHOR,
  HSA_FORM_8889_ANCHOR,
  JSON_BACKED_REVIEW_ANCHORS,
} from "../../src/ui/shared/review-anchor-registry.js";
import { warningAnchor } from "../../src/ui/shared/review-targets.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;
const HSA_SELF_ONLY_2025 = dollars(4_300);
const IRA_LIMIT_2025 = dollars(7_000);
const STUDENT_LOAN_INTEREST_CAP = dollars(2_500);
const WAGES = dollars(50_000);

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "w2-breaks", owner: "primary", employer: "Example", box1WagesCents: WAGES, box2FedWithheldCents: dollars(5_000) }],
};

const BREAK_ANCHORS = [
  "review-section-breaks",
  HSA_FORM_8889_ANCHOR,
  FORM_4684_ANCHOR,
  FORM_5695_ANCHOR,
  "review-section-breaks-educatorExpenses",
  "review-section-breaks-iraDeduction",
  "review-section-breaks-studentLoanInterest",
  "review-section-breaks-seRetirement",
  "review-section-breaks-seHealthInsurance",
  "review-section-breaks-saversCredit",
  "review-section-breaks-adoptionCredit",
];

function withBreaks(hsa: number, ira: number, loan: number): TaxReturnInputDraft {
  const covered = setHsaField(setHsaCoverage(BASE, "self"), "directContributionsCents", hsa);
  const withIra = setIraField(covered, "primary", "traditionalContributionCents", ira);
  return setSectionField(withIra, "studentLoanInterest", "interestPaidCents", loan);
}

function valid(input: TaxReturnInputDraft): TaxReturnInputDraft {
  expect(TaxReturnInputSchema.safeParse(input).success).toBe(true);
  return input;
}

describe("tax breaks and credits edits", () => {
  it("adds and clears HSA, IRA, Saver's credit and educator facts without leaving empty objects", () => {
    const input = valid(withBreaks(dollars(3_000), dollars(5_000), dollars(1_200)));
    expect(input.hsa).toEqual({ coverage: "self", directContributionsCents: dollars(3_000) });
    expect(input.iraDeduction).toEqual({ primary: { traditionalContributionCents: dollars(5_000) } });
    expect(setHsaCoverage(input, "none")).not.toHaveProperty("hsa");
    expect(setHsaSpouseCoverage(BASE, "family")).toBe(BASE);
    expect(setIraField(input, "primary", "traditionalContributionCents", undefined)).not.toHaveProperty("iraDeduction");
    expect(setSectionField(input, "studentLoanInterest", "interestPaidCents", undefined)).not.toHaveProperty("studentLoanInterest");
    const savers = valid(setSaversField(BASE, "spouse", "contributionsCents", dollars(1_000)));
    expect(savers.saversCredit).toEqual({ primary: {}, spouse: { contributionsCents: dollars(1_000) } });
    expect(setSaversField(savers, "spouse", "contributionsCents", undefined)).not.toHaveProperty("saversCredit");
    const educator = setSectionField(BASE, "educatorExpenses", "primaryEligibleEducator", false);
    expect(educator.educatorExpenses).toEqual({ primaryEligibleEducator: false });
    expect(setSectionField(educator, "educatorExpenses", "primaryEligibleEducator", undefined)).not.toHaveProperty("educatorExpenses");
  });

  it("adds, edits and removes adoption children, carryforwards and disaster losses", () => {
    const adoption = valid(addAdoptionCarryforward(setAdoptionChildField(addAdoptionChild(BASE), 0, "qualifiedExpensesCents", 900)));
    expect(adoption.adoptionCredit?.children?.[0]?.qualifiedExpensesCents).toBe(900);
    expect(adoption.adoptionCredit?.carryforwards).toEqual([{ originYear: 2024, amountCents: 0 }]);
    expect(removeAdoptionCarryforward(removeAdoptionChild(adoption, 0), 0)).not.toHaveProperty("adoptionCredit");
    const mfsBase: TaxReturnInputDraft = { ...BASE, filingStatus: "mfs" };
    const mfsApart = valid(
      setAdoptionChildField(addAdoptionChild(setAdoptionMfsException(mfsBase, true)), 0, "qualifiedExpensesCents", 900),
    );
    expect(mfsApart.adoptionCredit?.mfsLivedApartException).toBe(true);
    expect(mfsApart.adoptionCredit?.children?.[0]?.qualifiedExpensesCents).toBe(900);
    expect(removeAdoptionChild(mfsApart, 0).adoptionCredit).toEqual({ children: [], carryforwards: [], mfsLivedApartException: true });
    expect(setAdoptionMfsException(removeAdoptionChild(mfsApart, 0), false)).not.toHaveProperty("adoptionCredit");
    const mfsOnlyFlag = setAdoptionMfsException(mfsBase, true);
    expect(hasCreditInput(mfsOnlyFlag)).toBe(true);
    const switchedToSingle: TaxReturnInputDraft = { ...mfsOnlyFlag, filingStatus: "single" };
    expect(hasCreditInput(switchedToSingle)).toBe(false);
    expect(setAdoptionMfsException(switchedToSingle, false)).not.toHaveProperty("adoptionCredit");
    expect(setAdoptionMfsException(BASE, true)).not.toHaveProperty("adoptionCredit");
    const switchedWithChild: TaxReturnInputDraft = { ...mfsApart, filingStatus: "single" };
    expect(setAdoptionMfsException(switchedWithChild, false).adoptionCredit).toEqual({
      children: mfsApart.adoptionCredit?.children,
      carryforwards: [],
    });
    expect(removeAdoptionChild(switchedWithChild, 0)).not.toHaveProperty("adoptionCredit");
    const disaster = valid(setCasualtyPropertyField(addCasualtyProperty(addCasualtyEvent(BASE), 0), 0, 1, "fmvBeforeCents", 500));
    expect(disaster.form4684?.sectionAEvents?.[0]?.properties).toEqual([{}, { fmvBeforeCents: 500 }]);
    const onePropertyLeft = removeCasualtyProperty(disaster, 0, 0);
    expect(onePropertyLeft.form4684?.sectionAEvents?.[0]?.properties).toEqual([{ fmvBeforeCents: 500 }]);
    expect(removeCasualtyProperty(onePropertyLeft, 0, 0)).not.toHaveProperty("form4684");
  });

  it("flags spouse-only amounts on a single return and a value that rises after a disaster", () => {
    const draft = setCasualtyPropertyField(
      setCasualtyPropertyField(
        addCasualtyEvent(setHsaField(setHsaCoverage(BASE, "self"), "spouseDirectContributionsCents", 100)),
        0,
        0,
        "fmvBeforeCents",
        10,
      ),
      0,
      0,
      "fmvAfterCents",
      20,
    );
    expect(validateBreaks(draft)).toEqual([
      "Spouse HSA amounts only count on a joint return.",
      "Disaster 1: the value after the disaster is higher than the value before it.",
    ]);
    expect(validateBreaks(withBreaks(dollars(1_000), 0, 0))).toEqual([]);
  });

  it("preserves spouse, carryover, year-end value, and Part III fields when clearing primary HSA coverage and prunes empty hsa objects", () => {
    const jointBase: TaxReturnInputDraft = { ...BASE, filingStatus: "mfj" };
    const fullHsa: TaxReturnInputDraft = valid({
      ...jointBase,
      hsa: {
        coverage: "family",
        directContributionsCents: dollars(2_000),
        age55OrOlder: true,
        eligibleMonths: 10,
        lastMonthRule: true,
        medicareStartMonth: 11,
        primaryFamilyLimitCents: dollars(4_000),
        priorYearExcessHsaCents: dollars(600),
        yearEndAccountValueCents: dollars(500),
        lastMonthRuleFailureCents: dollars(400),
        qhfdFailureCents: dollars(300),
        spouseCoverage: "family",
        spouseDirectContributionsCents: dollars(3_500),
        spouseAge55OrOlder: true,
        spouseEligibleMonths: 12,
        spouseLastMonthRule: false,
        spousePriorYearExcessHsaCents: dollars(200),
        spouseYearEndAccountValueCents: dollars(150),
        spouseLastMonthRuleFailureCents: dollars(100),
        spouseQhfdFailureCents: dollars(50),
      },
    });
    const clearedPrimary = valid(setHsaCoverage(fullHsa, "none"));
    expect(clearedPrimary.hsa).toEqual({
      priorYearExcessHsaCents: dollars(600),
      yearEndAccountValueCents: dollars(500),
      lastMonthRuleFailureCents: dollars(400),
      qhfdFailureCents: dollars(300),
      spouseCoverage: "family",
      spouseDirectContributionsCents: dollars(3_500),
      spouseAge55OrOlder: true,
      spouseEligibleMonths: 12,
      spouseLastMonthRule: false,
      spousePriorYearExcessHsaCents: dollars(200),
      spouseYearEndAccountValueCents: dollars(150),
      spouseLastMonthRuleFailureCents: dollars(100),
      spouseQhfdFailureCents: dollars(50),
    });
    const result = calculateReturn(clearedPrimary).federal.hsa;
    expect(result?.primary.effectiveEligibleMonths).toBe(0);
    expect(result?.primary.annualLimitCents).toBe(0);
    expect(result?.primary.excessContributionExciseCents).toBe(dollars(30));
    expect(result?.primary.part3TotalIncomeCents).toBe(dollars(700));
    expect(result?.spouse?.annualLimitCents).toBe(dollars(9_550));
    expect(result?.spouse?.deductionCents).toBe(dollars(3_700));

    const spouseOnly = valid(setHsaField(setHsaSpouseCoverage(jointBase, "family"), "spouseDirectContributionsCents", dollars(3_000)));
    expect(spouseOnly.hsa).toEqual({ spouseCoverage: "family", spouseDirectContributionsCents: dollars(3_000) });
    const clearedSpouseWithContrib = valid(setHsaSpouseCoverage(spouseOnly, "none"));
    expect(clearedSpouseWithContrib.hsa).toEqual({ spouseCoverage: "none", spouseDirectContributionsCents: dollars(3_000) });
    expect(setHsaField(clearedSpouseWithContrib, "spouseDirectContributionsCents", undefined)).not.toHaveProperty("hsa");
    expect(setHsaSpouseCoverage(setHsaSpouseCoverage(jointBase, "family"), "none")).not.toHaveProperty("hsa");
    expect(setHsaSpouseCoverage({ ...BASE, filingStatus: "mfs" }, "self")).toEqual({ ...BASE, filingStatus: "mfs" });
    expect(setHsaSpouseCoverage({ ...BASE, filingStatus: "hoh" }, "family")).toEqual({ ...BASE, filingStatus: "hoh" });

    const singleCarryover: TaxReturnInputDraft = valid({ ...BASE, hsa: { priorYearExcessHsaCents: dollars(500) } });
    expect(setHsaField(singleCarryover, "priorYearExcessHsaCents", undefined)).not.toHaveProperty("hsa");

    const staleSpouseOnly: TaxReturnInputDraft = valid({ ...BASE, hsa: { spouseDirectContributionsCents: dollars(400) } });
    expect(clearSpouseHsaAmounts(staleSpouseOnly)).not.toHaveProperty("hsa");
  });

  it("Property: clearing spouse HSA coverage preserves contributions and agreed split while blocking family inheritance", () => {
    runProperty({
      name: "clearing spouse hsa coverage keeps contributions and split while zeroing spouse eligibility",
      runs: 25,
      baseSeed: 0x8889_2026,
      generate: (rng) => ({
        spouseDirect: rng.int(100, dollars(2_000)),
        spousePriorExcess: rng.int(100, dollars(2_000)),
        spouseValue: rng.int(100, dollars(4_000)),
        agreedShare: rng.int(dollars(1_000), dollars(6_000)),
        spouseMonths: rng.pick([0, 6, 12] as const),
      }),
      check: ({ spouseDirect, spousePriorExcess, spouseValue, agreedShare, spouseMonths }) => {
        const draft: TaxReturnInputDraft = {
          ...BASE,
          filingStatus: "mfj",
          hsa: {
            coverage: "family",
            eligibleMonths: 12,
            primaryFamilyLimitCents: agreedShare,
            spouseCoverage: "family",
            spouseEligibleMonths: spouseMonths,
            spouseDirectContributionsCents: spouseDirect,
            spousePriorYearExcessHsaCents: spousePriorExcess,
            spouseYearEndAccountValueCents: spouseValue,
          },
        };
        const cleared = valid(setHsaSpouseCoverage(draft, "none"));
        expect(cleared.hsa?.spouseCoverage).toBe("none");
        expect(cleared.hsa?.spouseDirectContributionsCents).toBe(spouseDirect);
        expect(cleared.hsa?.primaryFamilyLimitCents).toBe(agreedShare);
        expect(cleared.hsa?.spousePriorYearExcessHsaCents).toBe(spousePriorExcess);

        const clearedHsa = calculateReturn(cleared).federal.hsa;
        expect(clearedHsa?.primary.annualLimitCents).toBe(dollars(8_550));
        expect(clearedHsa?.spouse?.effectiveEligibleMonths).toBe(0);
        expect(clearedHsa?.spouse?.annualLimitCents).toBe(0);
        expect(clearedHsa?.spouse?.deductionCents).toBe(0);
        expect(clearedHsa?.spouse?.excessContributionCents).toBe(spouseDirect + spousePriorExcess);

        const html = renderToStaticMarkup(createElement(TaxBreaksEditor, { input: cleared, onChange: () => undefined }));
        expect(html).toContain('id="breaks-hsa-spouse-contributions"');

        const restored = valid(setHsaSpouseCoverage(cleared, "family"));
        expect(restored.hsa?.primaryFamilyLimitCents).toBe(agreedShare);
        const restoredHsa = calculateReturn(restored).federal.hsa;
        expect(restoredHsa?.primary.annualLimitCents).toBe(agreedShare);
      },
    });
  });

  it("exposes uncovered primary direct contributions and conflicting primary age55 flag in Review", () => {
    const uncoveredDirect: TaxReturnInputDraft = valid({ ...BASE, hsa: { directContributionsCents: dollars(2_000) } });
    const directHtml = renderToStaticMarkup(createElement(TaxBreaksEditor, { input: uncoveredDirect, onChange: () => undefined }));
    expect(directHtml).toContain('id="breaks-hsa-primary-contributions"');
    expect(setHsaField(uncoveredDirect, "directContributionsCents", undefined)).not.toHaveProperty("hsa");

    const staleAge: TaxReturnInputDraft = valid({ ...BASE, primaryAge: 54, hsa: { age55OrOlder: true } });
    const ageHtml = renderToStaticMarkup(createElement(TaxBreaksEditor, { input: staleAge, onChange: () => undefined }));
    expect(ageHtml).toContain('data-testid="breaks-hsa-primary-age55"');
    const clearedAge = setHsaField(staleAge, "age55OrOlder", undefined);
    expect(clearedAge).not.toHaveProperty("hsa");
    expect(calculateReturn(clearedAge).warnings.map((w) => w.code)).not.toContain("AGE_FLAG_CONTRADICTS_RETURN_AGE");
  });

  it("Property: clearing primary HSA coverage preserves spouse and carryover fields and leaves zero primary limit", () => {
    runProperty({
      name: "clearing primary hsa coverage preserves non-primary fields and zeros primary limit",
      runs: 25,
      baseSeed: 0x8889_2025,
      generate: (rng) => ({
        primaryDirect: rng.int(0, dollars(4_000)),
        priorExcess: rng.int(100, dollars(2_000)),
        yearEndValue: rng.int(100, dollars(2_000)),
        part3Failure: rng.int(0, dollars(1_500)),
        spouseCoverage: rng.pick(["self", "family"] as const),
        spouseDirect: rng.int(0, dollars(4_000)),
      }),
      check: ({ primaryDirect, priorExcess, yearEndValue, part3Failure, spouseCoverage, spouseDirect }) => {
        const draft: TaxReturnInputDraft = {
          ...BASE,
          filingStatus: "mfj",
          hsa: {
            coverage: "family",
            directContributionsCents: primaryDirect,
            age55OrOlder: true,
            eligibleMonths: 12,
            lastMonthRule: true,
            primaryFamilyLimitCents: dollars(4_000),
            priorYearExcessHsaCents: priorExcess,
            yearEndAccountValueCents: yearEndValue,
            lastMonthRuleFailureCents: part3Failure,
            spouseCoverage,
            spouseDirectContributionsCents: spouseDirect,
          },
        };
        const cleared = valid(setHsaCoverage(draft, "none"));
        expect(cleared.hsa?.coverage).toBeUndefined();
        expect(cleared.hsa?.directContributionsCents).toBeUndefined();
        expect(cleared.hsa?.age55OrOlder).toBeUndefined();
        expect(cleared.hsa?.eligibleMonths).toBeUndefined();
        expect(cleared.hsa?.lastMonthRule).toBeUndefined();
        expect(cleared.hsa?.primaryFamilyLimitCents).toBeUndefined();
        expect(cleared.hsa?.priorYearExcessHsaCents).toBe(priorExcess);
        expect(cleared.hsa?.yearEndAccountValueCents).toBe(yearEndValue);
        expect(cleared.hsa?.lastMonthRuleFailureCents).toBe(part3Failure);
        expect(cleared.hsa?.spouseCoverage).toBe(spouseCoverage);
        expect(cleared.hsa?.spouseDirectContributionsCents).toBe(spouseDirect);
        const hsaResult = calculateReturn(cleared).federal.hsa;
        expect(hsaResult?.primary.effectiveEligibleMonths).toBe(0);
        expect(hsaResult?.primary.annualLimitCents).toBe(0);
        expect(hsaResult?.primary.part3TotalIncomeCents).toBe(part3Failure);
        expect(hsaResult?.spouse?.deductionCents).toBe(spouseDirect);
      },
    });
  });
});

describe("live tax breaks recalculation", () => {
  it("matches the published 2025 HSA, IRA and student loan limits", () => {
    const base = calculateReturn(BASE).federal;
    const result = calculateReturn(withBreaks(dollars(5_000), dollars(9_000), dollars(3_000)));
    expect(result.federal.hsa?.deductionCents).toBe(HSA_SELF_ONLY_2025);
    expect(result.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(IRA_LIMIT_2025);
    expect(result.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(STUDENT_LOAN_INTEREST_CAP);
    expect(base.agiCents - result.federal.agiCents).toBe(HSA_SELF_ONLY_2025 + IRA_LIMIT_2025 + STUDENT_LOAN_INTEREST_CAP);
    const impact = breaksImpact(calculateReturn(withBreaks(dollars(5_000), dollars(9_000), dollars(3_000))));
    expect(impact?.find((row) => row.key === "agi")?.cents).toBe(WAGES - HSA_SELF_ONLY_2025 - IRA_LIMIT_2025 - STUDENT_LOAN_INTEREST_CAP);
    expect(breaksImpact(null)).toBeNull();
  });

  it("Property: every dollar of HSA, IRA or student loan interest under its limit lowers AGI by exactly that dollar", () => {
    runProperty({
      name: "tax breaks lower AGI dollar for dollar under the limits",
      runs: 25,
      baseSeed: 0x7a8b_2025,
      generate: (rng) => ({
        hsa: rng.int(0, HSA_SELF_ONLY_2025),
        ira: rng.int(0, IRA_LIMIT_2025),
        loan: rng.int(0, STUDENT_LOAN_INTEREST_CAP),
      }),
      check: ({ hsa, ira, loan }) => {
        const before = calculateReturn(BASE).federal;
        const after = calculateReturn(withBreaks(hsa, ira, loan)).federal;
        expect(before.agiCents - after.agiCents).toBe(hsa + ira + loan);
        expect(after.totalTaxCents).toBeLessThanOrEqual(before.totalTaxCents);
      },
    });
  });
});

describe("tax breaks editor rendering and routing", () => {
  it("renders every break anchor once in the inspector and stops routing to the JSON fallback", () => {
    const input = withBreaks(dollars(3_000), dollars(2_000), dollars(1_000));
    const result = calculateReturn(input);
    const inspector = renderToStaticMarkup(createElement(QuickEditInspector, { input, result, onChange: () => undefined }));
    for (const anchor of BREAK_ANCHORS) {
      expect(inspector.split(`id="${anchor}"`).length - 1).toBe(1);
      expect(JSON_BACKED_REVIEW_ANCHORS).not.toContain(anchor);
    }
    expect(inspector).toContain(`data-testid="breaks-result-hsa" data-cents="${dollars(3_000)}"`);
    expect(inspector).toContain(`data-testid="breaks-impact-agi" data-cents="${result.federal.agiCents}"`);
    expect(warningAnchor("SCHEDULE_1_LINE_20", input)).toBe("review-section-breaks-iraDeduction");
    expect(warningAnchor("HSA_EXCESS_CONTRIBUTION", input)).toBe(HSA_FORM_8889_ANCHOR);
  });

  it("shows spouse fields only on joint returns and energy costs only through 2025", () => {
    const single = renderToStaticMarkup(createElement(TaxBreaksEditor, { input: setHsaCoverage(BASE, "self"), onChange: () => undefined }));
    expect(single).not.toContain("Spouse&#x27;s HSA coverage");
    expect(single).not.toContain("breaks-adoption-mfs-exception");
    expect(single).toContain("Solar electric property");
    const mfsHtml = renderToStaticMarkup(
      createElement(TaxBreaksEditor, { input: { ...BASE, filingStatus: "mfs" }, onChange: () => undefined }),
    );
    expect(mfsHtml).toContain('data-testid="breaks-adoption-mfs-exception"');
    const staleSingle: TaxReturnInputDraft = { ...setAdoptionMfsException({ ...BASE, filingStatus: "mfs" }, true), filingStatus: "single" };
    const staleSingleHtml = renderToStaticMarkup(
      createElement(TaxBreaksEditor, { input: staleSingle, result: calculateReturn(staleSingle), onChange: () => undefined }),
    );
    expect(staleSingleHtml).not.toContain('data-testid="breaks-adoption-mfs-exception"');
    expect(staleSingleHtml).not.toContain('data-testid="breaks-result-adoption"');
    expect(staleSingleHtml).toContain('<details id="tax-breaks-credits" class="editor-section" data-testid="breaks-group-credits">');
    const joint: TaxReturnInputDraft = { ...setHsaCoverage(BASE, "family"), filingStatus: "mfj", taxYear: 2026 };
    const jointHtml = renderToStaticMarkup(createElement(TaxBreaksEditor, { input: joint, onChange: () => undefined }));
    expect(jointHtml).toContain("Spouse&#x27;s HSA coverage");
    expect(jointHtml).toContain("Spouse&#x27;s traditional IRA contributions");
    expect(jointHtml).not.toContain("Solar electric property");
    expect(jointHtml).toContain("ended for costs paid after 2025");
    const jointNoPrimaryHsa: TaxReturnInputDraft = { ...BASE, filingStatus: "mfj" };
    const jointNoPrimaryHtml = renderToStaticMarkup(
      createElement(TaxBreaksEditor, { input: jointNoPrimaryHsa, onChange: () => undefined }),
    );
    expect(jointNoPrimaryHtml).toContain('data-testid="breaks-hsa-spouse-coverage"');
    expect(jointNoPrimaryHtml).not.toContain("breaks-hsa-primary-contributions");
    expect(jointNoPrimaryHtml).not.toContain('data-testid="breaks-hsa-last-month"');
    const jointSpouseOnlyHsa = setHsaSpouseCoverage(jointNoPrimaryHsa, "family");
    const jointSpouseOnlyHtml = renderToStaticMarkup(
      createElement(TaxBreaksEditor, { input: jointSpouseOnlyHsa, onChange: () => undefined }),
    );
    expect(jointSpouseOnlyHtml).toContain('data-testid="breaks-hsa-spouse-coverage"');
    expect(jointSpouseOnlyHtml).toContain("breaks-hsa-spouse-contributions");
    expect(jointSpouseOnlyHtml).not.toContain("breaks-hsa-primary-contributions");
    expect(jointSpouseOnlyHtml).not.toContain('data-testid="breaks-hsa-last-month"');
  });

  it("checks the IRA workplace-plan box from W-2 box 13 Retirement plan", () => {
    const withBox13: TaxReturnInputDraft = { ...BASE, w2s: [{ ...BASE.w2s![0]!, box13: { retirementPlan: true } }] };
    const html = renderToStaticMarkup(createElement(TaxBreaksEditor, { input: withBox13, onChange: () => undefined }));
    expect(html).toContain("Checked from W-2 Box 13 (Retirement plan).");
    expect(html).toMatch(/<input[^>]*data-testid="breaks-ira-primary-covered"[^>]*checked=""/);
  });

  it("renders the SE retirement sponsoring business selector, routes warnings, and clears deleted business references", () => {
    const withBiz: TaxReturnInputDraft = {
      ...BASE,
      scheduleCBusinesses: [
        { id: "consulting", owner: "primary", businessName: "Consulting", grossReceiptsCents: dollars(10_000) },
        { id: "accounting", owner: "primary", businessName: "Accounting", suppliesCents: dollars(6_000) },
      ],
      seRetirement: { planType: "sep_ira", scheduleCBusinessId: "consulting", employerContributionCents: dollars(1_500) },
    };
    const html = renderToStaticMarkup(createElement(TaxBreaksEditor, { input: withBiz, onChange: () => undefined }));
    expect(html).toContain('data-testid="breaks-se-retirement-business"');
    expect(html).toContain("Sponsoring Schedule C business");
    expect(html).toContain("Consulting");
    expect(html).toContain("Accounting");
    expect(warningAnchor("SE_MULTIPLE_BUSINESSES_REVIEW", withBiz)).toBe("review-section-breaks-seRetirement");
    expect(warningAnchor("SE_RETIREMENT_BUSINESS_NOT_FOUND", withBiz)).toBe("review-section-breaks-seRetirement");
    const afterRemove = removeScheduleCBusiness(withBiz, 0);
    expect(afterRemove.seRetirement?.scheduleCBusinessId).toBeUndefined();
    expect(afterRemove.seRetirement?.employerContributionCents).toBe(dollars(1_500));
  });
});
