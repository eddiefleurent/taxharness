import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const NON_JOINT_MODES: readonly { filingStatus: FilingStatus; qualifyingSurvivingSpouse?: boolean }[] = [
  { filingStatus: "single" },
  { filingStatus: "mfs" },
  { filingStatus: "hoh" },
  { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
];

interface MissingSpouseCase {
  name: string;
  label: string;
  expectedCount: number;
  stillIncluded?: boolean;
  makeDraft: (amountCents: number) => Partial<TaxReturnInputDraft>;
}

const MISSING_SPOUSE_CASES: readonly MissingSpouseCase[] = [
  {
    name: "form1099SAs",
    label: "Form 1099-SA",
    expectedCount: 2,
    makeDraft: (amountCents) => ({
      form1099SAs: [
        { id: "sa-p", owner: "primary", box1GrossDistributionCents: amountCents },
        { id: "sa-s1", owner: "spouse", box1GrossDistributionCents: amountCents },
        { id: "sa-s2", owner: "spouse", box1GrossDistributionCents: amountCents },
      ],
    }),
  },
  {
    name: "form1099Qs",
    label: "Form 1099-Q",
    expectedCount: 1,
    makeDraft: (amountCents) => ({
      form1099Qs: [{ id: "q-s", owner: "spouse", box1GrossDistributionCents: amountCents, box2EarningsCents: Math.trunc(amountCents / 2) }],
    }),
  },
  {
    name: "form1098Es",
    label: "Form 1098-E",
    expectedCount: 1,
    makeDraft: (amountCents) => ({
      form1098Es: [{ id: "e-s", owner: "spouse", box1StudentLoanInterestCents: Math.min(amountCents, d(2_500)) }],
    }),
  },
  {
    name: "form4137-employers",
    label: "Form 4137",
    expectedCount: 2,
    makeDraft: (amountCents) => ({
      form4137: {
        employers: [
          { employerName: "Bistro P", owner: "primary", cashTipsReceivedCents: amountCents },
          { employerName: "Bistro S1", owner: "spouse", cashTipsReceivedCents: amountCents },
          { employerName: "Bistro S2", owner: "spouse", allocatedTipsCents: d(400) },
        ],
      },
    }),
  },
  {
    name: "form4137-singleton",
    label: "Form 4137",
    expectedCount: 1,
    makeDraft: (amountCents) => ({ form4137: { owner: "spouse", cashTipsReceivedCents: amountCents } }),
  },
  {
    name: "form8919-employers",
    label: "Form 8919",
    expectedCount: 1,
    makeDraft: (amountCents) => ({
      form8919: { employers: [{ employerName: "Firm S", owner: "spouse", reasonCode: "G", totalWagesCents: amountCents }] },
    }),
  },
  {
    name: "form8919-entries",
    label: "Form 8919",
    expectedCount: 1,
    makeDraft: (amountCents) => ({
      form8919: { entries: [{ employerName: "Firm S", owner: "spouse", reasonCode: "A", totalWagesCents: amountCents }] },
    }),
  },
  {
    name: "form8919-singleton",
    label: "Form 8919",
    expectedCount: 1,
    makeDraft: (amountCents) => ({ form8919: { owner: "spouse", reasonCode: "H", totalWagesCents: amountCents } }),
  },
  {
    name: "scheduleF",
    label: "Schedule F",
    expectedCount: 1,
    stillIncluded: true,
    makeDraft: (amountCents) => ({ scheduleF: { owner: "spouse", raisedProductsSalesCents: amountCents } }),
  },
  {
    name: "clergyTax",
    label: "Clergy housing allowance",
    expectedCount: 1,
    stillIncluded: true,
    makeDraft: (amountCents) => ({ clergyTax: { owner: "spouse", housingAllowanceCents: amountCents, housingExpensesCents: amountCents } }),
  },
  {
    name: "form2106",
    label: "Form 2106",
    expectedCount: 1,
    stillIncluded: true,
    makeDraft: (amountCents) => ({
      form2106: { category: "reservist", owner: "spouse", reservistMilesFromHome: 150, travelExpensesCents: amountCents },
    }),
  },
  {
    name: "foreignEarnedIncome",
    label: "Form 2555",
    expectedCount: 1,
    makeDraft: (amountCents) => ({
      foreignEarnedIncome: [
        { owner: "spouse", qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: amountCents },
      ],
    }),
  },
  {
    name: "foreignAssets",
    label: "foreign asset",
    expectedCount: 2,
    makeDraft: (amountCents) => ({
      foreignAssets: {
        assets: [
          { id: "fa-p", owner: "primary", maxValueCents: amountCents, yearEndValueCents: amountCents },
          { id: "fa-j", owner: "joint", maxValueCents: amountCents, yearEndValueCents: amountCents },
          { id: "fa-s1", owner: "spouse", maxValueCents: amountCents, yearEndValueCents: amountCents },
          { id: "fa-s2", owner: "spouse", maxValueCents: amountCents, yearEndValueCents: amountCents },
        ],
      },
    }),
  },
];

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return cleanReturn({ state: "none", ...overrides });
}

describe("non-joint spouse owner guard completeness across all spouse-tagged forms", () => {
  it("property: every spouse-tagged form blocks non-joint returns with exact label and count, and passes MFJ", () => {
    runProperty({
      name: "non-joint-spouse-guards-complete",
      runs: 90,
      baseSeed: 0x5019_2026,
      generate: (rng) => ({
        formCase: rng.pick(MISSING_SPOUSE_CASES),
        mode: rng.pick(NON_JOINT_MODES),
        amountCents: rng.cents(500, 15_000),
      }),
      check: ({ formCase, mode, amountCents }) => {
        const patch = formCase.makeDraft(amountCents);
        const baselineDraft = baseReturn({
          filingStatus: mode.filingStatus,
          ...(mode.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
        });
        const nonJointDraft = baseReturn({ ...baselineDraft, ...patch });
        const baselineResult = calculateReturn(baselineDraft);
        const nonJointResult = calculateReturn(nonJointDraft);
        const spouseWarnings = nonJointResult.warnings.filter((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");
        expect(spouseWarnings).toHaveLength(1);
        const msg = spouseWarnings[0]?.message ?? "";
        expect(msg).toContain(`${formCase.label} (${formCase.expectedCount})`);
        if (formCase.stillIncluded) {
          expect(msg).toContain("Spouse-tagged records still included on this non-joint return:");
          expect(msg).not.toContain("Excluded spouse income");
        } else {
          expect(msg).toContain("Excluded spouse income on this non-joint return:");
          expect(msg).not.toContain("still included");
          expect(nonJointResult.federal.form1099Q).toBeUndefined();
          expect(nonJointResult.federal.hsa?.spouse).toBeUndefined();
          expect(nonJointResult.federal.form2555).toBeUndefined();
          expect(nonJointResult.federal.form4137?.owners.every((o) => o.owner === "primary") ?? true).toBe(true);
          expect(nonJointResult.federal.form8919?.owners.every((o) => o.owner === "primary") ?? true).toBe(true);
          expect(nonJointResult.federal.foreignAssets?.fbar.spouseRequired ?? false).toBe(false);
          if (formCase.name === "form1099Qs") {
            expect(nonJointResult.federal.agiCents).toBe(baselineResult.federal.agiCents);
            expect(nonJointResult.federal.totalTaxCents).toBe(baselineResult.federal.totalTaxCents);
          }
        }
        expect(spouseWarnings[0]?.target).toEqual({ section: "review-section-tech" });

        const readiness = filingReadiness(nonJointDraft, nonJointResult);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.map((r) => r.code)).toContain("SPOUSE_INCOME_ON_NON_JOINT_RETURN");
        expect(evaluateExportGate(nonJointDraft, nonJointResult).ok).toBe(false);

        const mfjDraft = baseReturn({ filingStatus: "mfj", ...patch });
        const mfjResult = calculateReturn(mfjDraft);
        expect(mfjResult.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);
      },
    });
  });

  it("does not emit false positives for empty spouse singletons or joint/primary-only records", () => {
    const clean = baseReturn({
      filingStatus: "single",
      form4137: {
        owner: "spouse",
        cashTipsReceivedCents: 0,
        tipsReportedToEmployerCents: 0,
        tipsUnder20MonthlyCents: 0,
        allocatedTipsCents: 0,
      },
      form8919: { owner: "spouse" },
      foreignAssets: {
        assets: [
          { id: "fa-p", owner: "primary", maxValueCents: d(5_000), yearEndValueCents: d(5_000) },
          { id: "fa-j", owner: "joint", maxValueCents: d(5_000), yearEndValueCents: d(5_000) },
        ],
      },
    });
    const res = calculateReturn(clean);
    expect(res.warnings.some((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN")).toBe(false);
    expect(evaluateExportGate(clean, res).ok).toBe(true);
  });

  it("summarizes multiple spouse-tagged forms with exact counts in a single warning", () => {
    const combined = baseReturn({
      filingStatus: "hoh",
      form1099SAs: [{ owner: "spouse", box1GrossDistributionCents: d(1_000) }],
      form1099Qs: [{ owner: "spouse", box1GrossDistributionCents: d(2_000), box2EarningsCents: d(500) }],
      form1098Es: [{ id: "e-s", owner: "spouse", box1StudentLoanInterestCents: d(1_000) }],
      form4137: { owner: "spouse", cashTipsReceivedCents: d(1_200) },
      form8919: { employers: [{ owner: "spouse", reasonCode: "G", totalWagesCents: d(3_000) }] },
      scheduleF: { owner: "spouse", raisedProductsSalesCents: d(4_000) },
      clergyTax: { owner: "spouse", housingAllowanceCents: d(5_000), housingExpensesCents: d(5_000) },
      form2106: { category: "reservist", owner: "spouse", reservistMilesFromHome: 150, travelExpensesCents: d(600) },
      foreignEarnedIncome: [
        { owner: "spouse", qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: d(10_000) },
      ],
      foreignAssets: { assets: [{ id: "fa-s", owner: "spouse", maxValueCents: d(20_000), yearEndValueCents: d(20_000) }] },
    });
    const res = calculateReturn(combined);
    const warnings = res.warnings.filter((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");
    expect(warnings).toHaveLength(1);
    const msg = warnings[0]?.message ?? "";
    const [excludedClause = "", rest = ""] = msg.split("Spouse-tagged records still included on this non-joint return:");
    for (const label of [
      "Form 1099-SA (1)",
      "Form 1099-Q (1)",
      "Form 1098-E (1)",
      "Form 4137 (1)",
      "Form 8919 (1)",
      "Form 2555 (1)",
      "foreign asset (1)",
    ]) {
      expect(excludedClause).toContain(label);
    }
    for (const label of ["Schedule F (1)", "Clergy housing allowance (1)", "Form 2106 (1)"]) {
      expect(rest).toContain(label);
      expect(excludedClause).not.toContain(label);
    }
  });

  it("warns accurately that spouse Schedule F sales remain included in single farm profit", () => {
    const draft = baseReturn({ filingStatus: "single", scheduleF: { owner: "spouse", raisedProductsSalesCents: d(1_000) } });
    const res = calculateReturn(draft);
    expect(res.federal.scheduleF?.line34NetFarmProfitCents).toBe(d(1_000));
    const warning = res.warnings.find((w) => w.code === "SPOUSE_INCOME_ON_NON_JOINT_RETURN");
    expect(warning?.message).toContain("Spouse-tagged records still included on this non-joint return: Schedule F (1).");
    expect(warning?.message).not.toContain("Excluded spouse income");
  });
});
