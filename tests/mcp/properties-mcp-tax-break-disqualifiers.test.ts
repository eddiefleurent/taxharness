import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { discoverEligibleTaxBreaks, type EligibleTaxBreak } from "../../src/mcp/core/tax-break-discovery.js";
import { educatorExpensesProbePatch, ilEducatorProbePatch, studentLoanProbePatch } from "../../src/mcp/core/tax-break-probes.js";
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

    const ilEduDraft: TaxReturnInputDraft = {
      ...base,
      state: "IL",
      educatorExpenses: { primaryExpensesCents: 0, spouseExpensesCents: 0, primaryEligibleEducator: false, spouseEligibleEducator: true },
    };
    ilEducatorProbePatch(dollars(500), true, true)(ilEduDraft);
    expect(ilEduDraft.ilCredits?.primaryEducatorCents).toBeUndefined();
    expect(ilEduDraft.ilCredits?.spouseEducatorCents).toBe(dollars(500));
    const ilEduResult = calculateReturn(ilEduDraft);
    expect(ilEduResult.state.lines.find((line) => line.line === "17")?.amountCents).toBe(dollars(500));

    const ilBothFalseDraft: TaxReturnInputDraft = {
      ...base,
      state: "IL",
      educatorExpenses: { primaryExpensesCents: 0, spouseExpensesCents: 0, primaryEligibleEducator: false, spouseEligibleEducator: false },
    };
    ilEducatorProbePatch(dollars(500), true, true)(ilBothFalseDraft);
    expect(ilBothFalseDraft.ilCredits?.primaryEducatorCents).toBeUndefined();
    expect(ilBothFalseDraft.ilCredits?.spouseEducatorCents).toBeUndefined();
    const ilBothFalseResult = calculateReturn(ilBothFalseDraft);
    expect(ilBothFalseResult.state.lines.find((line) => line.line === "17")?.amountCents).toBe(0);
  });

  it("suppresses childless eitc when age 65+ flags block all filers across single, MFJ, and QSS", () => {
    fc.assert(
      fc.property(fc.constantFrom(...PROFILES), fc.integer({ min: 8_600, max: 10_500 }), (profile, wageDollars) => {
        const base = buildBaseReturn(profile, wageDollars);
        const expectedChildlessEitcCents = dollars(649);

        const omitted = byId(parseAndDiscover(base)).get("eitc");
        expect(omitted?.maxPotentialBenefitCents).toBe(expectedChildlessEitcCents);
        expect(omitted?.inputField).toBe("earnedIncomeCredit");

        if (profile.kind !== "mfj") {
          const primaryOver65Draft: TaxReturnInputDraft = {
            ...base,
            obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: false },
          };
          expect(byId(parseAndDiscover(primaryOver65Draft)).has("eitc")).toBe(false);
          expect(byId(checkGapsBreaks(primaryOver65Draft)).has("eitc")).toBe(false);
        } else {
          const bothOver65Draft: TaxReturnInputDraft = { ...base, obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: true } };
          expect(byId(parseAndDiscover(bothOver65Draft)).has("eitc")).toBe(false);
          expect(byId(checkGapsBreaks(bothOver65Draft)).has("eitc")).toBe(false);
        }

        const withChildDraft: TaxReturnInputDraft = {
          ...base,
          obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: true },
          federalDependentCredits: { dependents: [{ age: 8, qualifyingChildUnder17: true }] },
        };
        const withChildBreak = byId(parseAndDiscover(withChildDraft)).get("eitc");
        expect(withChildBreak?.maxPotentialBenefitCents).toBeGreaterThan(0);
        expect(byId(checkGapsBreaks(withChildDraft)).has("eitc")).toBe(true);
      }),
      { numRuns: 30 },
    );
  });

  it("handles mixed MFJ age combinations with age 65+ flags for childless eitc", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 8_600, max: 10_500 }),
        fc.integer({ min: 25, max: 64 }),
        fc.integer({ min: 18, max: 24 }),
        (wageDollars, eligibleAge, under25Age) => {
          const mfjProfile = PROFILES[1];
          if (!mfjProfile) return;
          const base = buildBaseReturn(mfjProfile, wageDollars);
          const expectedChildlessEitcCents = dollars(649);

          const activeDrafts: TaxReturnInputDraft[] = [
            { ...base, spouseAge: eligibleAge, obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: false } },
            { ...base, obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: false } },
            { ...base, primaryAge: eligibleAge, obbbDeductions: { primaryAge65OrOlder: false, spouseAge65OrOlder: true } },
            { ...base, obbbDeductions: { primaryAge65OrOlder: false, spouseAge65OrOlder: true } },
          ];
          for (const draft of activeDrafts) {
            expect(byId(parseAndDiscover(draft)).get("eitc")?.maxPotentialBenefitCents).toBe(expectedChildlessEitcCents);
            expect(byId(checkGapsBreaks(draft)).get("eitc")?.maxPotentialBenefitCents).toBe(expectedChildlessEitcCents);
          }

          const blockedDrafts: TaxReturnInputDraft[] = [
            { ...base, spouseAge: under25Age, obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: false } },
            { ...base, primaryAge: under25Age, obbbDeductions: { primaryAge65OrOlder: false, spouseAge65OrOlder: true } },
          ];
          for (const draft of blockedDrafts) {
            expect(byId(parseAndDiscover(draft)).has("eitc")).toBe(false);
            expect(byId(checkGapsBreaks(draft)).has("eitc")).toBe(false);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("suppresses il_educator_expense_credit when all eligible filers are marked ineligible across single, MFJ, and QSS", () => {
    fc.assert(
      fc.property(fc.constantFrom(...PROFILES), fc.integer({ min: 0, max: 1_000 }), (profile, offset) => {
        const span = profile.wageRange.max - profile.wageRange.min;
        const wageDollars = profile.wageRange.min + (offset % (span + 1));
        const base: TaxReturnInputDraft = { ...buildBaseReturn(profile, wageDollars), state: "IL" };
        const expectedOmittedBenefitCents = profile.kind === "mfj" ? dollars(1_000) : dollars(500);

        const omitted = byId(parseAndDiscover(base)).get("il_educator_expense_credit");
        expect(omitted?.maxPotentialBenefitCents).toBe(expectedOmittedBenefitCents);
        expect(omitted?.inputField).toBe("ilCredits.primaryEducatorCents");

        const bothFalseDraft: TaxReturnInputDraft = {
          ...base,
          educatorExpenses: {
            primaryExpensesCents: 0,
            spouseExpensesCents: 0,
            primaryEligibleEducator: false,
            spouseEligibleEducator: false,
          },
        };
        expect(byId(parseAndDiscover(bothFalseDraft)).has("il_educator_expense_credit")).toBe(false);
        expect(byId(checkGapsBreaks(bothFalseDraft)).has("il_educator_expense_credit")).toBe(false);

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
          expect(byId(parseAndDiscover(primaryFalseSpouseTrueDraft)).has("il_educator_expense_credit")).toBe(false);
          expect(byId(checkGapsBreaks(primaryFalseSpouseTrueDraft)).has("il_educator_expense_credit")).toBe(false);
        }
      }),
      { numRuns: 30 },
    );
  });

  it("scopes il_educator_expense_credit to the eligible spouse on MFJ returns and ignores disallowed federal expenses", () => {
    fc.assert(
      fc.property(fc.integer({ min: 135_000, max: 165_000 }), fc.integer({ min: 0, max: 300 }), (wageDollars, disallowedDollars) => {
        const mfjProfile = PROFILES[1];
        if (!mfjProfile) return;
        const base: TaxReturnInputDraft = { ...buildBaseReturn(mfjProfile, wageDollars), state: "IL" };

        const omitted = byId(parseAndDiscover(base)).get("il_educator_expense_credit");
        expect(omitted?.maxPotentialBenefitCents).toBe(dollars(1_000));
        expect(omitted?.inputField).toBe("ilCredits.primaryEducatorCents");

        const spouseOnlyDraft: TaxReturnInputDraft = {
          ...base,
          educatorExpenses: {
            primaryExpensesCents: dollars(disallowedDollars),
            spouseExpensesCents: 0,
            primaryEligibleEducator: false,
            spouseEligibleEducator: true,
          },
        };
        const spouseOnlyDirect = byId(parseAndDiscover(spouseOnlyDraft)).get("il_educator_expense_credit");
        const spouseOnlyMcp = byId(checkGapsBreaks(spouseOnlyDraft)).get("il_educator_expense_credit");
        expect(spouseOnlyDirect?.inputField).toBe("ilCredits.spouseEducatorCents");
        expect(spouseOnlyDirect?.maxPotentialBenefitCents).toBe(dollars(500));
        expect(spouseOnlyMcp?.inputField).toBe("ilCredits.spouseEducatorCents");
        expect(spouseOnlyMcp?.maxPotentialBenefitCents).toBe(dollars(500));

        const primaryOnlyDraft: TaxReturnInputDraft = {
          ...base,
          educatorExpenses: {
            primaryExpensesCents: 0,
            spouseExpensesCents: dollars(disallowedDollars),
            primaryEligibleEducator: true,
            spouseEligibleEducator: false,
          },
        };
        const primaryOnlyDirect = byId(parseAndDiscover(primaryOnlyDraft)).get("il_educator_expense_credit");
        const primaryOnlyMcp = byId(checkGapsBreaks(primaryOnlyDraft)).get("il_educator_expense_credit");
        expect(primaryOnlyDirect?.inputField).toBe("ilCredits.primaryEducatorCents");
        expect(primaryOnlyDirect?.maxPotentialBenefitCents).toBe(dollars(500));
        expect(primaryOnlyMcp?.inputField).toBe("ilCredits.primaryEducatorCents");
        expect(primaryOnlyMcp?.maxPotentialBenefitCents).toBe(dollars(500));
      }),
      { numRuns: 20 },
    );
  });
});
