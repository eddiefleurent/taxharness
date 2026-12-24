import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { familyFilingReadiness } from "../../src/tax/family-filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

function lowIncomeDraft(extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 1_500_000, box2FedWithheldCents: 0 }],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...extra,
  };
}

function eicReason(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  return { result, reason: familyFilingReadiness(input, result).reasons.find((r) => r.code === "EARNED_INCOME_CREDIT_REVIEW") };
}

describe("EARNED_INCOME_CREDIT_REVIEW eligibility settlement and field guidance", () => {
  it("suppresses EARNED_INCOME_CREDIT_REVIEW when 2025 EIC rules already settle ineligibility", () => {
    runProperty({
      name: "childless single outside age 25-64 is settled ineligible without asking",
      runs: 40,
      baseSeed: 0x2025_0005,
      generate: (rng) => ({ age: rng.bool() ? rng.int(16, 24) : rng.int(65, 95), wagesDollars: rng.int(2_000, 18_500) }),
      check: ({ age, wagesDollars }) => {
        const { result, reason } = eicReason(
          lowIncomeDraft({
            primaryAge: age,
            w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: wagesDollars * 100, box2FedWithheldCents: 0 }],
          }),
        );
        expect(result.federal.earnedIncomeCreditCents).toBe(0);
        expect(reason).toBeUndefined();
      },
    });

    expect(
      eicReason(
        lowIncomeDraft({
          filingStatus: "mfj",
          primaryAge: 68,
          spouseAge: 66,
          federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
        }),
      ).reason,
    ).toBeUndefined();
    expect(
      eicReason(
        lowIncomeDraft({
          filingStatus: "mfj",
          primaryAge: 68,
          spouseAge: 60,
          federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
        }),
      ).reason?.code,
    ).toBe("EARNED_INCOME_CREDIT_REVIEW");

    expect(eicReason(lowIncomeDraft({ primaryAge: 30, primaryClaimable: true })).reason).toBeUndefined();
    expect(
      eicReason(
        lowIncomeDraft({
          primaryAge: 30,
          federalDependentCredits: { primaryTin: "other_timely_tin", specialSituations: false, dependents: [] },
        }),
      ).reason,
    ).toBeUndefined();

    expect(
      eicReason(
        lowIncomeDraft({
          primaryAge: 30,
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 2_500_000, box2FedWithheldCents: 0 }],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents: [{ age: 8, qualifyingChildUnder17: true, tin: "work_ssn", eicDetails: { qualifyingForEic: false } }],
          },
        }),
      ).reason,
    ).toBeUndefined();

    expect(
      eicReason(
        lowIncomeDraft({
          primaryAge: 30,
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 2_500_000, box2FedWithheldCents: 0 }],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents: [{ age: 8, qualifyingChildUnder17: true, tin: "other_timely_tin" }],
          },
        }),
      ).reason,
    ).toBeUndefined();

    expect(
      eicReason(
        lowIncomeDraft({
          primaryAge: 30,
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 2_500_000, box2FedWithheldCents: 0 }],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents: [{ age: 8, qualifyingChildUnder17: true, tin: "work_ssn", eicDetails: { monthsInUs: 4 } }],
          },
        }),
      ).reason,
    ).toBeUndefined();

    expect(
      eicReason(lowIncomeDraft({ primaryAge: 30, form2555: { foreignEarnedIncomeExclusionCents: 1_000_000 } })).reason,
    ).toBeUndefined();
  });

  it("never awards EIC on incomplete facts when only eicDetails.qualifyingForEic is set, and names earnedIncomeCredit in the review message", () => {
    const withChildMarked = lowIncomeDraft({
      primaryAge: 32,
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 2_500_000, box2FedWithheldCents: 0 }],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [
          {
            age: 6,
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn",
            eicDetails: { qualifyingForEic: true, monthsInUs: 12 },
          },
        ],
      },
    });
    const { result, reason } = eicReason(withChildMarked);
    expect(result.federal.earnedIncomeCreditCents).toBe(0);
    expect(reason?.code).toBe("EARNED_INCOME_CREDIT_REVIEW");
    expect(reason?.message ?? "").toContain("earnedIncomeCredit");
    expect(reason?.message ?? "").toContain("qualifyingChildrenCount");
    expect(reason?.message ?? "").toContain("eicDetails.qualifyingForEic");

    const childlessEligibleAge = lowIncomeDraft({ primaryAge: 35 });
    const childless = eicReason(childlessEligibleAge);
    expect(childless.result.federal.earnedIncomeCreditCents).toBe(0);
    expect(childless.reason?.code).toBe("EARNED_INCOME_CREDIT_REVIEW");
    expect(childless.reason?.message ?? "").toContain("earnedIncomeCredit");
    expect(childless.reason?.message ?? "").toContain("meetsAgeAndResidencyRules");
  });
});
