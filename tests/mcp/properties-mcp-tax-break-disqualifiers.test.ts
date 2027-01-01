import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { discoverEligibleTaxBreaks, type EligibleTaxBreak } from "../../src/mcp/core/tax-break-discovery.js";
import { educatorExpensesProbePatch, studentLoanProbePatch } from "../../src/mcp/core/tax-break-probes.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (amount: number): number => amount * 100;

function parseAndDiscover(draft: TaxReturnInputDraft): EligibleTaxBreak[] {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  return discoverEligibleTaxBreaks(input, result);
}

function checkGapsBreaks(input: Record<string, unknown>): EligibleTaxBreak[] {
  const res = dispatchReasoningTool("taxharness_check_gaps", { input });
  expect(res.isError).not.toBe(true);
  const payload = JSON.parse(res.content[0]?.text ?? "{}") as { eligibleTaxBreaks?: EligibleTaxBreak[] };
  expect(Array.isArray(payload.eligibleTaxBreaks)).toBe(true);
  return payload.eligibleTaxBreaks ?? [];
}

function byId(breaks: EligibleTaxBreak[]): Map<string, EligibleTaxBreak> {
  return new Map(breaks.map((item) => [item.id, item]));
}

type ReturnProfile = {
  kind: "single" | "mfj" | "qss";
  filingStatus: "single" | "mfj";
  qualifyingSurvivingSpouse: boolean;
  wageRange: { min: number; max: number };
  marginalRatePercent: number;
};

const PROFILES: readonly ReturnProfile[] = [
  {
    kind: "single",
    filingStatus: "single",
    qualifyingSurvivingSpouse: false,
    wageRange: { min: 68_000, max: 80_000 },
    marginalRatePercent: 22,
  },
  {
    kind: "mfj",
    filingStatus: "mfj",
    qualifyingSurvivingSpouse: false,
    wageRange: { min: 135_000, max: 165_000 },
    marginalRatePercent: 22,
  },
  { kind: "qss", filingStatus: "mfj", qualifyingSurvivingSpouse: true, wageRange: { min: 60_000, max: 80_000 }, marginalRatePercent: 12 },
];

function buildBaseReturn(profile: ReturnProfile, wageDollars: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: profile.filingStatus,
    qualifyingSurvivingSpouse: profile.qualifyingSurvivingSpouse,
    state: "TX",
    roundingMode: "cents",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: dollars(wageDollars),
        box2FedWithheldCents: dollars(Math.floor(wageDollars / 5)),
      },
    ],
  };
}

describe("Property: tax-break discovery honors explicit disqualifiers", () => {
  it("suppresses student_loan_interest when disqualified is true across single, MFJ, and QSS returns", () => {
    fc.assert(
      fc.property(fc.constantFrom(...PROFILES), fc.integer({ min: 0, max: 1_000 }), (profile, offset) => {
        const span = profile.wageRange.max - profile.wageRange.min;
        const wageDollars = profile.wageRange.min + (offset % (span + 1));
        const base = buildBaseReturn(profile, wageDollars);
        const expectedStudentLoanSavingsCents = (dollars(2_500) * profile.marginalRatePercent) / 100;

        const omittedBreaks = byId(parseAndDiscover(base));
        expect(omittedBreaks.get("student_loan_interest")?.maxPotentialBenefitCents).toBe(expectedStudentLoanSavingsCents);
        expect(omittedBreaks.get("student_loan_interest")?.inputField).toBe("studentLoanInterest.interestPaidCents");

        const explicitEligibleDraft: TaxReturnInputDraft = { ...base, studentLoanInterest: { interestPaidCents: 0, disqualified: false } };
        expect(byId(parseAndDiscover(explicitEligibleDraft)).get("student_loan_interest")?.maxPotentialBenefitCents).toBe(
          expectedStudentLoanSavingsCents,
        );

        const disqualifiedDraft: TaxReturnInputDraft = { ...base, studentLoanInterest: { interestPaidCents: 0, disqualified: true } };
        expect(byId(parseAndDiscover(disqualifiedDraft)).has("student_loan_interest")).toBe(false);
        expect(byId(checkGapsBreaks(disqualifiedDraft)).has("student_loan_interest")).toBe(false);
      }),
      { numRuns: 30 },
    );
  });

  it("suppresses educator_expenses when all eligible filers are marked ineligible across single, MFJ, and QSS", () => {
    fc.assert(
      fc.property(fc.constantFrom(...PROFILES), fc.integer({ min: 0, max: 1_000 }), (profile, offset) => {
        const span = profile.wageRange.max - profile.wageRange.min;
        const wageDollars = profile.wageRange.min + (offset % (span + 1));
        const base = buildBaseReturn(profile, wageDollars);
        const singleCapSavingsCents = (dollars(300) * profile.marginalRatePercent) / 100;
        const expectedOmittedSavingsCents = profile.kind === "mfj" ? singleCapSavingsCents * 2 : singleCapSavingsCents;

        const omitted = byId(parseAndDiscover(base)).get("educator_expenses");
        expect(omitted?.maxPotentialBenefitCents).toBe(expectedOmittedSavingsCents);
        expect(omitted?.inputField).toBe("educatorExpenses.primaryExpensesCents");

        const bothFalseDraft: TaxReturnInputDraft = {
          ...base,
          educatorExpenses: {
            primaryExpensesCents: 0,
            spouseExpensesCents: 0,
            primaryEligibleEducator: false,
            spouseEligibleEducator: false,
          },
        };
        expect(byId(parseAndDiscover(bothFalseDraft)).has("educator_expenses")).toBe(false);
        expect(byId(checkGapsBreaks(bothFalseDraft)).has("educator_expenses")).toBe(false);

        if (profile.kind !== "mfj") {
          const primaryFalseSpouseTrueDraft: TaxReturnInputDraft = {
            ...base,
            educatorExpenses: {
              primaryExpensesCents: 0,
              spouseExpensesCents: 0,
              primaryEligibleEducator: false,
              spouseEligibleEducator: true,
            },
          };
          expect(byId(parseAndDiscover(primaryFalseSpouseTrueDraft)).has("educator_expenses")).toBe(false);
          expect(byId(checkGapsBreaks(primaryFalseSpouseTrueDraft)).has("educator_expenses")).toBe(false);
        }
      }),
      { numRuns: 30 },
    );
  });

  it("probes only the eligible spouse on MFJ returns with single-cap savings and matching inputField", () => {
    fc.assert(
      fc.property(fc.integer({ min: 135_000, max: 165_000 }), (wageDollars) => {
        const mfjProfile = PROFILES[1];
        if (!mfjProfile) return;
        const base = buildBaseReturn(mfjProfile, wageDollars);
        const singleCapSavingsCents = (dollars(300) * 22) / 100;
        const dualCapSavingsCents = singleCapSavingsCents * 2;

        const omitted = byId(parseAndDiscover(base)).get("educator_expenses");
        expect(omitted?.maxPotentialBenefitCents).toBe(dualCapSavingsCents);
        expect(omitted?.inputField).toBe("educatorExpenses.primaryExpensesCents");

        const spouseOnlyDraft: TaxReturnInputDraft = {
          ...base,
          educatorExpenses: {
            primaryExpensesCents: 0,
            spouseExpensesCents: 0,
            primaryEligibleEducator: false,
            spouseEligibleEducator: true,
          },
        };
        const spouseOnlyDirect = byId(parseAndDiscover(spouseOnlyDraft)).get("educator_expenses");
        const spouseOnlyMcp = byId(checkGapsBreaks(spouseOnlyDraft)).get("educator_expenses");
        expect(spouseOnlyDirect?.inputField).toBe("educatorExpenses.spouseExpensesCents");
        expect(spouseOnlyDirect?.maxPotentialBenefitCents).toBe(singleCapSavingsCents);
        expect(spouseOnlyMcp?.inputField).toBe("educatorExpenses.spouseExpensesCents");
        expect(spouseOnlyMcp?.maxPotentialBenefitCents).toBe(singleCapSavingsCents);

        const primaryOnlyDraft: TaxReturnInputDraft = {
          ...base,
          educatorExpenses: {
            primaryExpensesCents: 0,
            spouseExpensesCents: 0,
            primaryEligibleEducator: true,
            spouseEligibleEducator: false,
          },
        };
        const primaryOnlyDirect = byId(parseAndDiscover(primaryOnlyDraft)).get("educator_expenses");
        const primaryOnlyMcp = byId(checkGapsBreaks(primaryOnlyDraft)).get("educator_expenses");
        expect(primaryOnlyDirect?.inputField).toBe("educatorExpenses.primaryExpensesCents");
        expect(primaryOnlyDirect?.maxPotentialBenefitCents).toBe(singleCapSavingsCents);
        expect(primaryOnlyMcp?.inputField).toBe("educatorExpenses.primaryExpensesCents");
        expect(primaryOnlyMcp?.maxPotentialBenefitCents).toBe(singleCapSavingsCents);

        const alreadyReportedDraft: TaxReturnInputDraft = {
          ...base,
          educatorExpenses: {
            primaryExpensesCents: dollars(150),
            spouseExpensesCents: 0,
            primaryEligibleEducator: true,
            spouseEligibleEducator: true,
          },
        };
        expect(byId(parseAndDiscover(alreadyReportedDraft)).has("educator_expenses")).toBe(false);
        expect(byId(checkGapsBreaks(alreadyReportedDraft)).has("educator_expenses")).toBe(false);
      }),
      { numRuns: 20 },
    );
  });

  it("preserves explicit disqualifiers inside studentLoanProbePatch and educatorExpensesProbePatch", () => {
    const mfjProfile = PROFILES[1];
    if (!mfjProfile) return;
    const base = buildBaseReturn(mfjProfile, 150_000);

    const slDraft: TaxReturnInputDraft = { ...base, studentLoanInterest: { interestPaidCents: 0, disqualified: true } };
    studentLoanProbePatch(dollars(2_500))(slDraft);
    expect(slDraft.studentLoanInterest?.disqualified).toBe(true);
    const slResult = calculateReturn(slDraft);
    expect(slResult.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(0);

    const eduDraft: TaxReturnInputDraft = {
      ...base,
      educatorExpenses: { primaryExpensesCents: 0, spouseExpensesCents: 0, primaryEligibleEducator: false, spouseEligibleEducator: true },
    };
    educatorExpensesProbePatch(dollars(300), true, true)(eduDraft);
    expect(eduDraft.educatorExpenses?.primaryEligibleEducator).toBe(false);
    expect(eduDraft.educatorExpenses?.primaryExpensesCents).toBe(0);
    expect(eduDraft.educatorExpenses?.spouseEligibleEducator).toBe(true);
    expect(eduDraft.educatorExpenses?.spouseExpensesCents).toBe(dollars(300));
    const eduResult = calculateReturn(eduDraft);
    expect(eduResult.federal.individualBreaks?.educatorExpenses?.primaryDeductionCents).toBe(0);
    expect(eduResult.federal.individualBreaks?.educatorExpenses?.spouseDeductionCents).toBe(dollars(300));
  });
});
