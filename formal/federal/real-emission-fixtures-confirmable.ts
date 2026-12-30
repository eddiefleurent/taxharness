import assert from "node:assert/strict";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import {
  EXTRACTION_REVIEW_CODE,
  attachExtractionReviews,
  pendingExtractionReviews,
  withPendingExtractionReviews,
} from "../../src/mcp/core/review-queue.js";
import { activeConfirmableWarnings, withIngestWarnings } from "../../src/mcp/workspace/ingest-warnings.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import type { RealEmissionFixture } from "./real-emission-fixtures-blocking.js";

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

export const REAL_CONFIRMABLE_FIXTURES: readonly RealEmissionFixture[] = [
  {
    code: "CHARITABLE_GIFT_ANNUITY_FORM_1099R_REVIEW",
    label: "Charitable gift annuity on Schedule A",
    draft: baseDraft({
      scheduleA: {
        charitableGiftAnnuity: {
          transferFmvCents: 5_000_000,
          annuityPresentValueCents: 3_000_000,
          adjustedBasisCents: 2_000_000,
        },
      },
    }),
  },
  {
    code: "OIL_GAS_ROYALTY_SCHEDULE_E",
    label: "Standalone oil and gas non-working royalty interest",
    draft: baseDraft({
      oilGasBreaks: {
        properties: [
          {
            id: "og-royalty-1",
            propertyName: "Permian Royalty",
            isWorkingInterest: false,
            grossIncomeCents: 1_000_000,
          },
        ],
      },
    }),
  },
  {
    code: "QOF_DECEMBER_31_2026_INCLUSION",
    label: "2026 QOF beginning holding triggers mandatory Dec 31 2026 inclusion",
    draft: baseDraft({
      taxYear: 2026,
      opportunityZones: {
        beginningHoldings: [
          {
            id: "qof-beg-1",
            qofEin: "12-3456789",
            dateAcquired: "2023-06-01",
            description: "QOF Fund A",
            longTermDeferredGainCents: 1_000_000,
          },
        ],
      },
    }),
  },
  {
    code: "QOF_INCLUSION_REPORT_ON_8949",
    label: "Form 8997 Part III QOF inclusion event",
    draft: baseDraft({
      opportunityZones: {
        inclusionEvents: [
          {
            id: "qof-inc-1",
            qofEin: "12-3456789",
            dateAcquired: "2022-05-01",
            description: "QOF Fund B",
            longTermDeferredGainCents: 500_000,
          },
        ],
      },
    }),
  },
  {
    code: "STATUTORY_EXCLUSION_REPORTED_AS_TAXABLE",
    label: "Statutory exclusion reported as taxable income",
    draft: baseDraft({
      statutoryExclusions: {
        vaDisabilityPayCents: 500_000,
        reportedInTaxableIncome: true,
      },
    }),
  },
  {
    code: "FORM_7203_GUARANTEED_DEBT_EXCLUDED",
    label: "Form 7203 guaranteed shareholder loan excluded from debt basis",
    draft: baseDraft({
      sCorpBases: [
        {
          id: "sc-1",
          entityName: "Acme S Corp",
          beginningStockBasisCents: 1_000_000,
          loans: [
            {
              id: "loan-g1",
              kind: "guarantee",
              beginningBalanceCents: 500_000,
              beginningDebtBasisCents: 0,
            },
          ],
        },
      ],
    }),
  },
  {
    code: "FORM_7203_OPEN_ACCOUNT_AS_NOTE",
    label: "Form 7203 open-account debt over $25,000 treated as written note",
    draft: baseDraft({
      sCorpBases: [
        {
          id: "sc-2",
          entityName: "Beta S Corp",
          beginningStockBasisCents: 1_000_000,
          loans: [
            {
              id: "loan-oa1",
              kind: "open_account",
              beginningBalanceCents: 3_000_000,
              beginningDebtBasisCents: 3_000_000,
            },
          ],
        },
      ],
    }),
  },
  {
    code: "PASS_THROUGH_SECTION_751_REVIEW",
    label: "Partnership distribution exceeding basis triggers section 751 review",
    draft: baseDraft({
      partnershipBases: [
        {
          id: "pb-1",
          entityName: "Gamma Partners LP",
          beginningBasisCents: 1_000_000,
          distributionsCents: 1_500_000,
        },
      ],
    }),
  },
  {
    code: "PASS_THROUGH_BASIS_LOSS_SUSPENDED",
    label: "Partnership loss exceeding basis suspended",
    draft: baseDraft({
      partnershipBases: [
        {
          id: "pb-2",
          entityName: "Delta Partners LP",
          beginningBasisCents: 500_000,
          losses: { ordinaryBusiness: { currentCents: 1_200_000, carryoverCents: 0 } },
        },
      ],
    }),
  },
  {
    code: "FORM_6198_RECAPTURE",
    label: "Form 6198 amount at risk drops below zero causing IRC 465(e) recapture",
    draft: baseDraft({
      atRiskActivities: [
        {
          id: "ar-1",
          activityName: "Epsilon Venture",
          beginningAtRiskCents: 500_000,
          decreasesCents: 800_000,
          priorLossesAllowedCents: 500_000,
        },
      ],
    }),
  },
  {
    code: "AT_RISK_LOSS_LIMITED",
    label: "Form 6198 at-risk limit disallows part of activity loss",
    draft: baseDraft({
      atRiskActivities: [
        {
          id: "ar-2",
          activityName: "Zeta Venture",
          ordinaryIncomeCents: -1_000_000,
          beginningAtRiskCents: 400_000,
        },
      ],
    }),
  },
  {
    code: "PASS_THROUGH_K1_BASIS_UNTRACKED",
    label: "Partnership K-1 with ordinary loss and no basis record",
    draft: baseDraft({
      scheduleK1s: [
        {
          id: "k1-untracked",
          entityName: "Eta Partners LP",
          form: "1065",
          materialParticipation: true,
          ordinaryBusinessCents: -500_000,
        },
      ],
    }),
  },
  {
    code: "PASS_THROUGH_K1_SE_DERIVED",
    label: "Partnership K-1 with guaranteed payments and blank box 14A",
    draft: baseDraft({
      scheduleK1s: [
        {
          id: "k1-se-derived",
          entityName: "Theta Partners LP",
          form: "1065",
          materialParticipation: true,
          guaranteedPaymentsCents: 400_000,
        },
      ],
    }),
  },
  {
    code: "PASS_THROUGH_K1_SE_GP_SPLIT_MISSING",
    label: "Limited partner K-1 with guaranteed payments and missing 4a/4b split",
    draft: baseDraft({
      scheduleK1s: [
        {
          id: "k1-lp-gp",
          entityName: "Iota Partners LP",
          form: "1065",
          limitedPartner: true,
          guaranteedPaymentsCents: 400_000,
        },
      ],
    }),
  },
  {
    code: "PASS_THROUGH_K1_SE_LOSS_REVIEW",
    label: "Partnership K-1 with negative self-employment earnings",
    draft: baseDraft({
      scheduleK1s: [
        {
          id: "k1-se-loss",
          entityName: "Kappa Partners LP",
          form: "1065",
          materialParticipation: true,
          selfEmploymentEarningsCents: -300_000,
        },
      ],
    }),
  },
  {
    code: "PASS_THROUGH_K1_ITEMS_NOT_ROUTED",
    label: "Partnership K-1 with unrouted other deductions",
    draft: baseDraft({
      scheduleK1s: [
        {
          id: "k1-other-ded",
          entityName: "Lambda Partners LP",
          form: "1065",
          materialParticipation: true,
          otherDeductionsCents: 150_000,
        },
      ],
      partnershipBases: [
        {
          id: "pb-lambda",
          entityName: "Lambda Partners LP",
          k1Id: "k1-other-ded",
          beginningBasisCents: 1_000_000,
        },
      ],
    }),
  },
  {
    code: "PASS_THROUGH_K1_PASSIVE_1231_NETTING",
    label: "Passive K-1 section 1231 loss alongside nonpassive K-1 section 1231 gain",
    draft: baseDraft({
      scheduleDRateGainConfirmed: true,
      scheduleK1s: [
        {
          id: "k1-1231-loss",
          entityName: "Mu Partners LP",
          form: "1065",
          materialParticipation: false,
          netSection1231GainCents: -200_000,
          ordinaryBusinessCents: 500_000,
        },
        {
          id: "k1-1231-gain",
          entityName: "Nu Partners LP",
          form: "1065",
          materialParticipation: true,
          netSection1231GainCents: 400_000,
        },
      ],
      partnershipBases: [
        {
          id: "pb-mu",
          entityName: "Mu Partners LP",
          k1Id: "k1-1231-loss",
          beginningBasisCents: 1_000_000,
        },
      ],
    }),
  },
  {
    code: "PASS_THROUGH_K1_CAPITAL_CARRYOVER_TERM_DEFAULTED",
    label: "Prior-year K-1 capital loss carryover routed as long-term",
    draft: baseDraft({
      scheduleK1s: [
        {
          id: "k1-cap-co",
          entityName: "Xi Partners LP",
          form: "1065",
          materialParticipation: true,
          ordinaryBusinessCents: 1_000_000,
        },
      ],
      partnershipBases: [
        {
          id: "pb-xi",
          entityName: "Xi Partners LP",
          k1Id: "k1-cap-co",
          beginningBasisCents: 2_000_000,
          losses: { netCapital: { currentCents: 0, carryoverCents: 300_000 } },
        },
      ],
    }),
  },
  {
    code: "PASS_THROUGH_K1_MIXED_AT_RISK_CARRYOVER_SPLIT",
    label: "Mixed trade and rental K-1 with released prior-year Form 6198 at-risk carryover",
    draft: baseDraft({
      scheduleK1s: [
        {
          id: "k1-mixed-ar",
          entityName: "Omicron Partners LP",
          form: "1065",
          materialParticipation: true,
          ordinaryBusinessCents: -200_000,
          netRentalRealEstateCents: -200_000,
        },
      ],
      partnershipBases: [
        {
          id: "pb-omicron",
          entityName: "Omicron Partners LP",
          k1Id: "k1-mixed-ar",
          beginningBasisCents: 2_000_000,
        },
      ],
      atRiskActivities: [
        {
          id: "ar-omicron",
          activityName: "Omicron Activity",
          k1Id: "k1-mixed-ar",
          ordinaryIncomeCents: -400_000,
          priorYearNondeductibleCents: 200_000,
          beginningAtRiskCents: 1_000_000,
        },
      ],
    }),
  },
  {
    code: "FORM_2555_MAGI_REVIEW",
    label: "Form 2555 exclusion with lump-sum itemized deductions",
    draft: baseDraft({
      itemizedDeductionsCents: 2_000_000,
      foreignEarnedIncome: [
        {
          owner: "primary",
          qualifyingTest: "bona_fide_residence",
          qualifyingDays: 365,
          foreignEarnedWagesCents: 6_000_000,
        },
      ],
    }),
  },
  {
    code: "TERRITORY_EXCLUSION_SOURCE_UNCONFIRMED",
    label: "Possession income exclusion without a Puerto Rico or Form 4563 source on Schedule 1-A",
    draft: baseDraft({
      scheduleA: { possessionIncomeExclusionCents: 1_000_000 },
      obbbDeductions: { qualifiedTipsCents: 100_000 },
    }),
  },
  {
    code: "FOREIGN_FORM_8938_REQUIRED",
    label: "Specified foreign financial assets above Form 8938 threshold",
    draft: baseDraft({
      foreignAssets: { assets: [{ id: "fa-1", countryCode: "GB", maxValueCents: 8_000_000, yearEndValueCents: 6_000_000, incomeCents: 0 }] },
    }),
  },
  {
    code: "FOREIGN_ACCOUNT_COUNTRY_MISSING",
    label: "Foreign account over FBAR threshold missing countryCode",
    draft: baseDraft({
      foreignAssets: { assets: [{ id: "fa-2", maxValueCents: 1_500_000, yearEndValueCents: 1_200_000, incomeCents: 0 }] },
    }),
  },
  {
    code: "FOREIGN_ACCOUNT_INCOME_NOT_ON_RETURN",
    label: "Foreign account income exceeding reported investment income",
    draft: baseDraft({
      foreignAssets: { assets: [{ id: "fa-3", countryCode: "CA", maxValueCents: 500_000, yearEndValueCents: 500_000, incomeCents: 50_000 }] },
    }),
  },
  {
    code: "FORM_8801_ISO_DISPOSITION_ADJUSTMENT",
    label: "ISO shares exercised in prior year and sold in current year",
    draft: baseDraft({
      capitalLots: [{ id: "iso-lot-1", source: "1099-b", broker: "Broker", description: "ACME ISO", quantity: 10, term: "long", covered: true, dateAcquired: "2023-03-01", dateSold: "2025-06-01", proceedsCents: 2_000_000, costBasisCents: 1_000_000, washSaleDisallowedCents: 0 }],
      equityCompFacts: [{ id: "eq-iso-1", lotId: "iso-lot-1", plan: "iso", quantity: 10, acquiredDate: "2023-03-01", actualCostCents: 1_000_000, acquisitionFmvCents: 1_400_000 }],
    }),
  },
  {
    code: "FORM_1098_SCHEDULE_A_MISMATCH",
    label: "Form 1098 mortgage interest differs from explicit Schedule A mortgage interest",
    draft: baseDraft({
      scheduleA: { mortgageInterestCents: 2_000_000 },
      form1098s: [{ id: "f1098-1", lender: "First Mortgage", box1MortgageInterestCents: 1_500_000, box6PointsPaidCents: 0, box10PropertyTaxesCents: 0 }],
    }),
  },
  {
    code: "FORM_1099C_BOX3_INTEREST_REVIEW",
    label: "Form 1099-C with Box 3 interest included and no explicit Form 982 override",
    draft: baseDraft({
      form1099Cs: [{ creditor: "Bank A", box2AmountOfDebtDischargedCents: 1_000_000, box3InterestIncludedCents: 200_000, box5PersonallyLiable: true, box7FairMarketValueOfPropertyCents: 0 }],
    }),
  },
  {
    code: "FORM_1099C_FORM_982_MISMATCH",
    label: "Form 1099-C canceled debt differs from explicit Form 982 canceledDebtCents",
    draft: baseDraft({
      form982: { canceledDebtCents: 1_500_000 },
      form1099Cs: [{ creditor: "Bank A", box2AmountOfDebtDischargedCents: 1_000_000, box3InterestIncludedCents: 0, box5PersonallyLiable: true, box7FairMarketValueOfPropertyCents: 0 }],
    }),
  },
  {
    code: "FORM_1099_LTC_ADB_MISMATCH",
    label: "Form 1099-LTC gross benefits differ from explicit acceleratedDeathBenefits",
    draft: baseDraft({
      acceleratedDeathBenefits: { grossBenefitsReceivedCents: 1_500_000, illnessStatus: "chronically_ill", form1099LtcReceived: true },
      form1099Ltcs: [{ payer: "Insurer A", box1GrossLtcBenefitsCents: 1_000_000, box2AcceleratedDeathBenefitsCents: 0, box3PerDiem: false, box3ReimbursedAmount: false, box4QualifiedContract: true, box5ChronicallyIll: true, box5TerminallyIll: false }],
    }),
  },
];

function verifyWorkspaceConfirmableCodes(): number {
  const cleanDraft = baseDraft();
  const cleanResult = calculateReturn(cleanDraft);

  const rawInput: Record<string, unknown> = { ...cleanDraft };
  const reviewItem = { code: "degraded_legibility", message: "Low-contrast scan on page 1", pathDigest: null, pageNumber: 1 };
  attachExtractionReviews(rawInput, [reviewItem]);
  assert.equal(pendingExtractionReviews(rawInput, cleanDraft).length, 1, "EXTRACTION_NEEDS_REVIEW must be pending before review");
  const baseReadiness: Parameters<typeof withPendingExtractionReviews>[0] = {
    filingReadiness: "ready",
    blockingReasons: [],
    manualSteps: [],
  };
  const draftReport = withPendingExtractionReviews(baseReadiness, pendingExtractionReviews(rawInput, cleanDraft));
  assert.equal(draftReport.filingReadiness, "draft", "EXTRACTION_NEEDS_REVIEW must force draft");
  assert.ok(draftReport.blockingReasons.some((r) => r.code === EXTRACTION_REVIEW_CODE));

  const reviewedExtraction = { ...cleanDraft, reviewedWarnings: [EXTRACTION_REVIEW_CODE] };
  assert.equal(pendingExtractionReviews(rawInput, reviewedExtraction).length, 0, "reviewedWarnings must clear EXTRACTION_NEEDS_REVIEW");

  const sidecar = withIngestWarnings(
    { schemaVersion: 1 },
    [{ filename: "w2.csv", message: "Skipped unrecognized column" }],
    ["w2.csv"],
    1,
  );
  const loadedStub: Parameters<typeof activeConfirmableWarnings>[1] = {
    ref: { id: "synthetic", dir: "/tmp/synthetic" },
    head: { head: 1, redo: [] },
    record: {
      schemaVersion: 1,
      revision: 1,
      parent: null,
      op: "init",
      createdAt: "2025-01-01T00:00:00Z",
      changes: [],
      input: rawInput,
    },
  };
  const emptyReport: Parameters<typeof activeConfirmableWarnings>[3] = {
    filingReadiness: "ready",
    blockingReasons: [],
    manualSteps: [],
    warnings: [],
    invariants: [],
  };
  const unreviewedIngest = activeConfirmableWarnings(sidecar, loadedStub, rawInput, emptyReport);
  assert.ok(unreviewedIngest.includes("INGEST_WARNING"), "INGEST_WARNING must be active before review");
  const reviewedIngest = activeConfirmableWarnings(
    sidecar,
    loadedStub,
    { ...rawInput, reviewedWarnings: ["INGEST_WARNING"] },
    emptyReport,
  );
  assert.ok(!reviewedIngest.includes("INGEST_WARNING"), "reviewedWarnings must clear INGEST_WARNING");

  for (const code of [EXTRACTION_REVIEW_CODE, "INGEST_WARNING"] as const) {
    const policy = warningReadinessPolicy(code);
    assert.equal(policy?.disposition, "confirmable", `${code} must be confirmable`);
    const withWarn = { ...cleanResult, warnings: [{ code, message: `Workspace ${code}` }] };
    assert.equal(filingReadiness(cleanDraft, withWarn).status, "draft");
    assert.equal(filingReadiness({ ...cleanDraft, reviewedWarnings: [code] }, withWarn).status, "ready");
    assert.equal(evaluateExportGate({ ...cleanDraft, reviewedWarnings: [code] }, withWarn).ok, true);
  }
  return 2;
}

export function verifyRealConfirmableEmissionFixtures(): number {
  let checks = 0;
  for (const fixture of REAL_CONFIRMABLE_FIXTURES) {
    const policy = warningReadinessPolicy(fixture.code);
    assert.equal(policy?.disposition, "confirmable", `${fixture.code} must have confirmable disposition`);
    const result = calculateReturn(fixture.draft);
    assert.ok(
      result.warnings.some((w) => w.code === fixture.code),
      `${fixture.label}: calculateReturn must emit ${fixture.code} in result.warnings`,
    );

    const readiness = filingReadiness(fixture.draft, result);
    assert.equal(readiness.status, "draft", `${fixture.label}: ${fixture.code} must force draft by default`);
    assert.ok(readiness.reasons.some((r) => r.code === fixture.code), `${fixture.label}: missing readiness reason ${fixture.code}`);
    assert.equal(evaluateExportGate(fixture.draft, result).ok, false, `${fixture.label}: export gate must block by default`);

    const reviewedDraft: TaxReturnInputDraft = { ...fixture.draft, reviewedWarnings: [fixture.code] };
    const reviewedReadiness = filingReadiness(reviewedDraft, result);
    assert.ok(
      !reviewedReadiness.reasons.some((r) => r.code === fixture.code),
      `${fixture.label}: reviewedWarnings must clear ${fixture.code}`,
    );
    if (fixture.expectReadyWhenReviewed !== false) {
      assert.equal(
        reviewedReadiness.status,
        "ready",
        `${fixture.label}: confirmed ${fixture.code} must reach ready (remaining: ${reviewedReadiness.reasons.map((r) => r.code).join(", ")})`,
      );
      assert.equal(evaluateExportGate(reviewedDraft, result).ok, true, `${fixture.label}: confirmed ${fixture.code} must pass export gate`);
    }
    checks++;
  }
  checks += verifyWorkspaceConfirmableCodes();
  return checks;
}
