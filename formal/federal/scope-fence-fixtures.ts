import assert from "node:assert/strict";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";

export interface ScopeFenceFixture {
  readonly code: string;
  readonly label: string;
  readonly draft: TaxReturnInputDraft;
}

function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 1_000_000,
        box3SsWagesCents: 6_000_000,
        state: "NC",
        box16StateWagesCents: 6_000_000,
        box17StateWithheldCents: 200_000,
      },
    ],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...overrides,
  };
}

export const SCOPE_FENCE_FIXTURES: readonly ScopeFenceFixture[] = [
  {
    code: "FORM_8863_DETAILS_INCOMPLETE",
    label: "Form 8863 AOTC student missing institution and eligibility details",
    draft: baseDraft({
      form8863: {
        students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: 400_000, meetsAotcEligibility: true }],
      },
    }),
  },
  {
    code: "FORM_8962_PART_IV_V_UNSUPPORTED",
    label: "Form 8962 shared policy allocation flagged without Part IV allocation percentages",
    draft: baseDraft({
      form8962: {
        familySize: 1,
        region: "contiguous",
        sharedPolicyAllocation: true,
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 200_000 },
      },
    }),
  },
  {
    code: "FORM_8962_DETAILS_INCOMPLETE",
    label: "Form 8962 missing annual or monthly Form 1095-A policy amounts",
    draft: baseDraft({
      form8962: { familySize: 1, region: "contiguous" },
    }),
  },
  {
    code: "SCHEDULE_EIC_CHILD_DETAILS_INCOMPLETE",
    label: "Earned Income Credit with qualifying child missing Schedule EIC child details",
    draft: baseDraft({
      w2s: [
        {
          id: "w-eic",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 1_500_000,
          box2FedWithheldCents: 0,
          box3SsWagesCents: 1_500_000,
          state: "NC",
          box16StateWagesCents: 1_500_000,
          box17StateWithheldCents: 0,
        },
      ],
      earnedIncomeCredit: {
        qualifyingChildrenCount: 1,
        meetsAgeAndResidencyRules: true,
        allRequiredSsnsValidForEmployment: true,
      },
    }),
  },
  {
    code: "COMMUNITY_PROPERTY_FORM_8958_REQUIRED",
    label: "MFS return domiciled in community property state without Form 8958 allocation",
    draft: baseDraft({
      filingStatus: "mfs",
      spouseItemizes: false,
      state: "CA",
      w2s: [
        {
          id: "w-ca",
          owner: "primary",
          employer: "CA Employer",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 1_000_000,
          box3SsWagesCents: 6_000_000,
          state: "CA",
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 200_000,
        },
      ],
    }),
  },
  {
    code: "COMMUNITY_PROPERTY_FORM_8958_UNBALANCED",
    label: "MFS community property return with unbalanced Form 8958 wage allocation",
    draft: baseDraft({
      filingStatus: "mfs",
      spouseItemizes: false,
      state: "CA",
      w2s: [
        {
          id: "w-ca",
          owner: "primary",
          employer: "CA Employer",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 1_000_000,
          box3SsWagesCents: 6_000_000,
          state: "CA",
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 200_000,
        },
      ],
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 6_000_000, taxpayerCents: 3_000_000, spouseCents: 2_000_000 },
      },
    }),
  },
  {
    code: "MFS_SPOUSE_ITEMIZING_CHECK",
    label: "MFS standard deduction without spouseItemizes confirmation",
    draft: baseDraft({
      filingStatus: "mfs",
    }),
  },
  {
    code: "MULTI_STATE_APPORTIONMENT_UNSUPPORTED",
    label: "Multi-state W-2s without partYearStates apportionment entries",
    draft: baseDraft({
      w2s: [
        {
          id: "w-nc",
          owner: "primary",
          employer: "NC Employer",
          box1WagesCents: 3_000_000,
          box2FedWithheldCents: 500_000,
          box3SsWagesCents: 3_000_000,
          state: "NC",
          box16StateWagesCents: 3_000_000,
          box17StateWithheldCents: 100_000,
        },
        {
          id: "w-va",
          owner: "primary",
          employer: "VA Employer",
          box1WagesCents: 3_000_000,
          box2FedWithheldCents: 500_000,
          box3SsWagesCents: 3_000_000,
          state: "VA",
          box16StateWagesCents: 3_000_000,
          box17StateWithheldCents: 100_000,
        },
      ],
    }),
  },
  {
    code: "FORM_2210_PENALTY_UNRESOLVED",
    label: "Form 2210 safe harbor not met and estimated-tax penalty unresolved",
    draft: baseDraft({
      w2s: [
        {
          id: "w-2210-pen",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 0,
          box3SsWagesCents: 6_000_000,
          state: "NC",
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 200_000,
        },
      ],
      form2210: { priorYearTaxCents: 5_000_000, priorYearAgiCents: 20_000_000 },
    }),
  },
  {
    code: "FORM_2210_UNDERPAYMENT_REVIEW",
    label: "Balance due at least $1,000 with withholding under 90% of total tax and no Form 2210 input",
    draft: baseDraft({
      w2s: [
        {
          id: "w-2210-rev",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 0,
          box3SsWagesCents: 6_000_000,
          state: "NC",
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 200_000,
        },
      ],
    }),
  },
  {
    code: "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
    label: "Specified private activity bond interest without AMT confirmation",
    draft: baseDraft({
      form1099Ints: [
        {
          id: "int-pab",
          payer: "Muni Bank",
          box1InterestCents: 0,
          box8TaxExemptInterestCents: 500_000,
          box9PrivateActivityBondInterestCents: 200_000,
        },
      ],
    }),
  },
  {
    code: "FORM_2555_MAGI_CONFLICT",
    label: "Conflicting Form 2555 foreign earned income exclusions with net investment income",
    draft: baseDraft({
      form1099Ints: [{ id: "int-2555", payer: "Bank", box1InterestCents: 1_000_000 }],
      scheduleA: { foreignEarnedIncomeExclusionCents: 10_000_000 },
      form8582MagiAdjustments: { foreignEarnedIncomeExclusionCents: 12_000_000 },
    }),
  },
];

export function verifyScopeFenceFixtures(): number {
  let checks = 0;
  for (const fixture of SCOPE_FENCE_FIXTURES) {
    const result = calculateReturn(fixture.draft);
    assert.deepEqual(result.invariants, [], `${fixture.label}: scope fence must never enter invariants`);

    const readiness = filingReadiness(fixture.draft, result);
    assert.equal(readiness.status, "draft", `${fixture.label}: ${fixture.code} must force draft`);
    assert.ok(readiness.reasons.some((r) => r.code === fixture.code), `${fixture.label}: missing readiness reason ${fixture.code}`);
    assert.equal(evaluateExportGate(fixture.draft, result).ok, false, `${fixture.label}: export gate must block`);

    const reviewedDraft: TaxReturnInputDraft = { ...fixture.draft, reviewedWarnings: [fixture.code] };
    const reviewedReadiness = filingReadiness(reviewedDraft, result);
    assert.equal(reviewedReadiness.status, "draft", `${fixture.label}: reviewedWarnings must not bypass ${fixture.code}`);
    assert.ok(
      reviewedReadiness.reasons.some((r) => r.code === fixture.code),
      `${fixture.label}: ${fixture.code} must remain active with reviewedWarnings`,
    );
    assert.equal(
      evaluateExportGate(reviewedDraft, result).ok,
      false,
      `${fixture.label}: export gate must remain blocked with reviewedWarnings`,
    );
    checks++;
  }
  return checks;
}
