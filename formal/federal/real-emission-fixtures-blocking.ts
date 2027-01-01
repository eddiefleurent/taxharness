import assert from "node:assert/strict";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { TaxReturnInputSchema, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { STATE_WARNING_READINESS_POLICY, warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateScheduleJ } from "../../src/tax/farm-schedule.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { taxParamsFor } from "../../src/tax/core/params.js";

export interface RealEmissionFixture {
  readonly code: string;
  readonly label: string;
  readonly draft: TaxReturnInputDraft;
  readonly expectReadyWhenReviewed?: boolean;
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

function stateW2(id: string, state: string, wages: number, fedWh: number, stateWh: number) {
  return { id, owner: "primary" as const, employer: `${state} Employer`, box1WagesCents: wages, box2FedWithheldCents: fedWh, state, box16StateWagesCents: wages, box17StateWithheldCents: stateWh };
}

export const REAL_FEDERAL_BLOCKING_FIXTURES: readonly RealEmissionFixture[] = [
  {
    code: "SE_MULTIPLE_BUSINESSES_REVIEW",
    label: "SE health insurance with Schedule C and partnership K-1 SE earnings",
    draft: baseDraft({
      scheduleCNetProfitCents: 2_000_000,
      scheduleK1s: [
        {
          id: "k1-se-multi",
          entityName: "Multi Biz LP",
          form: "1065",
          materialParticipation: true,
          selfEmploymentEarningsCents: 3_000_000,
        },
      ],
      seHealthInsurance: { owner: "primary", premiumsPaidCents: 600_000 },
    }),
  },
  {
    code: "FORM_1099G_STATE_REFUND_REVIEW",
    label: "Form 1099-G box 2 state refund without worksheet",
    draft: baseDraft({
      form1099Gs: [{ id: "g1", payerName: "NC DOR", box2StateLocalRefundCents: 120_000, box3RefundYear: 2024 }],
    }),
  },
  {
    code: "TERRITORY_EXCLUSION_MAGI_CONFLICT",
    label: "Conflicting IRC 931/933 territory income exclusions across schedules",
    draft: baseDraft({
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [],
        puertoRicoExcludedIncomeCents: 1_000_000,
      },
      scheduleA: { possessionIncomeExclusionCents: 1_500_000 },
    }),
  },
  {
    code: "FORM_2441_QUALIFYING_PERSON_AGE_UNCONFIRMED",
    label: "Form 2441 care expenses with dependent lacking age",
    draft: baseDraft({
      dependentCareExpensesCents: 200_000,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true }],
      },
    }),
  },
  {
    code: "FORM_6781_STRADDLE_ELECTION_UNSUPPORTED",
    label: "Form 6781 mixed straddle election",
    draft: baseDraft({
      form6781: {
        contracts: [{ id: "c1", description: "ES Futures", gainCents: 500_000 }],
        mixedStraddleElection: true,
      },
    }),
  },
  {
    code: "FORM_982_PRINCIPAL_RESIDENCE_EXPIRED_2026",
    label: "Form 982 principal residence exclusion in 2026",
    draft: baseDraft({
      taxYear: 2026,
      form982: { canceledDebtCents: 2_000_000, qualifiedPrincipalResidence: true },
    }),
  },
  {
    code: "FORM_982_UNSUPPORTED_EXCLUSION",
    label: "Form 982 qualified farm indebtedness exclusion",
    draft: baseDraft({
      form982: { canceledDebtCents: 2_000_000, qualifiedFarmIndebtedness: true },
    }),
  },
  {
    code: "W2_CODE_W_HSA_COVERAGE_MISSING",
    label: "W-2 Box 12 Code W without HSA coverage details",
    draft: baseDraft({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 1_000_000,
          state: "NC",
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 200_000,
          box12: [{ code: "W", amountCents: 100_000 }],
        },
      ],
    }),
  },
  {
    code: "RESIDENCE_REMAINDER_APPRAISAL_REQUIRED",
    label: "Unappraised residence remainder charitable gift exceeding $5,000",
    draft: baseDraft({
      scheduleA: {
        stateAndLocalTaxesCents: 1_000_000,
        mortgageInterestCents: 1_200_000,
        residenceRemainder: {
          certifiedRemainderValueCents: 1_500_000,
          propertyFmvCents: 10_000_000,
          adjustedBasisCents: 5_000_000,
          heldLongTerm: true,
          qualifiedAppraisalObtained: false,
        },
      },
    }),
  },
  {
    code: "QOF_DEFERRAL_DETAILS_INCOMPLETE",
    label: "QOF deferral election missing QOF EIN",
    draft: baseDraft({
      capitalLots: [
        {
          id: "qof-lot-1",
          source: "1099-b",
          broker: "Broker",
          description: "ACME Stock",
          term: "long",
          covered: true,
          dateAcquired: "2023-01-10",
          dateSold: "2025-04-01",
          proceedsCents: 2_000_000,
          costBasisCents: 1_000_000,
          qofDeferredGainCents: 500_000,
        },
      ],
    }),
  },
  {
    code: "FORM_1099C_MIXED_BANKRUPTCY_CODES",
    label: "Form 1099-C records mixing Title 11 bankruptcy code A with non-bankruptcy discharge",
    draft: baseDraft({
      form1099Cs: [
        { creditor: "Bank A", box2AmountOfDebtDischargedCents: 1_000_000, box3InterestIncludedCents: 0, box5PersonallyLiable: true, box6IdentifiableEventCode: "A", box7FairMarketValueOfPropertyCents: 0 },
        { creditor: "Bank B", box2AmountOfDebtDischargedCents: 500_000, box3InterestIncludedCents: 0, box5PersonallyLiable: true, box6IdentifiableEventCode: "G", box7FairMarketValueOfPropertyCents: 0 },
      ],
    }),
  },
  {
    code: "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION",
    label: "Form 1099-C nonrecourse property foreclosure with Box 5 unchecked and Box 7 FMV populated",
    draft: baseDraft({
      form1099Cs: [
        { creditor: "Mortgage Co", box2AmountOfDebtDischargedCents: 5_000_000, box3InterestIncludedCents: 0, box5PersonallyLiable: false, box6IdentifiableEventCode: "D", box7FairMarketValueOfPropertyCents: 20_000_000 },
      ],
    }),
  },
  {
    code: "FORM_1099C_RECOURSE_PROPERTY_DISPOSITION",
    label: "Form 1099-C recourse property foreclosure with Box 5 checked and Box 7 FMV populated",
    draft: baseDraft({
      form1099Cs: [
        { creditor: "Mortgage Co", box2AmountOfDebtDischargedCents: 5_000_000, box3InterestIncludedCents: 0, box5PersonallyLiable: true, box6IdentifiableEventCode: "D", box7FairMarketValueOfPropertyCents: 20_000_000 },
      ],
    }),
  },
  {
    code: "FORM_1099_LTC_NONQUALIFIED_CONTRACT",
    label: "Form 1099-LTC Box 1 long-term care payment without Box 4 qualified contract checked",
    draft: baseDraft({
      form1099Ltcs: [
        { payer: "Insurer A", box1GrossLtcBenefitsCents: 1_000_000, box2AcceleratedDeathBenefitsCents: 0, box3PerDiem: false, box3ReimbursedAmount: false, box4QualifiedContract: false, box5ChronicallyIll: true, box5TerminallyIll: false },
      ],
    }),
  },
  {
    code: "FORM_1099_LTC_MIXED_ILLNESS_STATUS",
    label: "Form 1099-LTC records mixing chronically ill and terminally ill checkboxes",
    draft: baseDraft({
      form1099Ltcs: [
        { payer: "Insurer A", box1GrossLtcBenefitsCents: 1_000_000, box2AcceleratedDeathBenefitsCents: 0, box3PerDiem: false, box3ReimbursedAmount: false, box4QualifiedContract: true, box5ChronicallyIll: true, box5TerminallyIll: false },
        { payer: "Insurer B", box1GrossLtcBenefitsCents: 500_000, box2AcceleratedDeathBenefitsCents: 0, box3PerDiem: false, box3ReimbursedAmount: false, box4QualifiedContract: true, box5ChronicallyIll: false, box5TerminallyIll: true },
      ],
    }),
  },
  {
    code: "FORM_1099_LTC_MIXED_PAYMENT_TYPE",
    label: "Form 1099-LTC records mixing per-diem and reimbursed payment types",
    draft: baseDraft({
      form1099Ltcs: [
        { payer: "Insurer A", box1GrossLtcBenefitsCents: 1_000_000, box2AcceleratedDeathBenefitsCents: 0, box3PerDiem: true, box3ReimbursedAmount: false, box4QualifiedContract: true, box5ChronicallyIll: true, box5TerminallyIll: false },
        { payer: "Insurer B", box1GrossLtcBenefitsCents: 500_000, box2AcceleratedDeathBenefitsCents: 0, box3PerDiem: false, box3ReimbursedAmount: true, box4QualifiedContract: true, box5ChronicallyIll: true, box5TerminallyIll: false },
      ],
    }),
  },
];

export const REAL_STATE_BLOCKING_FIXTURES: readonly RealEmissionFixture[] = [
  {
    code: "AL_OVERTIME_EXEMPTION_NOT_COMPUTED",
    label: "AL 2025 qualified overtime wages",
    draft: baseDraft({
      state: "AL",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "AL Employer",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 1_000_000,
          state: "AL",
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 200_000,
          qualifiedOvertimeCents: 300_000,
        },
      ],
    }),
  },
  {
    code: "HI_CDCC_QUALIFYING_PERSONS_REQUIRED",
    label: "HI dependent care expenses without qualifying person count or ages",
    draft: baseDraft({
      state: "HI",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "HI Employer",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 1_000_000,
          state: "HI",
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 300_000,
        },
      ],
      dependentCareExpensesCents: 200_000,
    }),
  },
  {
    code: "HI_FOOD_EXCISE_PRESENCE_REQUIRED",
    label: "HI part-year low-income return without residency presence days",
    draft: baseDraft({
      state: "HI",
      partYearStates: [
        { state: "HI", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "TX", residency: "part_year", apportionmentRatio: 0.5 },
      ],
      w2s: [stateW2("w1", "HI", 1_500_000, 100_000, 50_000), stateW2("w2", "TX", 1_500_000, 100_000, 0)],
    }),
  },
  {
    code: "ID_CTC_RESIDENCY_DAYS_REQUIRED",
    label: "ID part-year with qualifying child and missing residentDays",
    draft: baseDraft({
      state: "ID",
      partYearStates: [
        { state: "ID", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "TX", residency: "part_year", apportionmentRatio: 0.5 },
      ],
      w2s: [stateW2("w1", "ID", 3_000_000, 400_000, 100_000), stateW2("w2", "TX", 3_000_000, 400_000, 0)],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ age: 8, tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true }],
      },
    }),
  },
  {
    code: "ID_GROCERY_RESIDENCY_MONTHS_REQUIRED",
    label: "ID part-year missing residency months, dates, and days",
    draft: baseDraft({
      state: "ID",
      partYearStates: [
        { state: "ID", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "TX", residency: "part_year", apportionmentRatio: 0.5 },
      ],
      w2s: [stateW2("w1", "ID", 3_000_000, 400_000, 100_000), stateW2("w2", "TX", 3_000_000, 400_000, 0)],
    }),
  },
  {
    code: "MA_RESIDENCY_DAYS_REQUIRED",
    label: "MA part-year without residentDays",
    draft: baseDraft({
      state: "MA",
      partYearStates: [
        { state: "MA", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "TX", residency: "part_year", apportionmentRatio: 0.5 },
      ],
      w2s: [stateW2("w1", "MA", 3_000_000, 400_000, 150_000), stateW2("w2", "TX", 3_000_000, 400_000, 0)],
    }),
  },
  {
    code: "CO_AMT_SOURCE_REQUIRED",
    label: "CO part-year with ISO AMT preference and missing CO AMT source",
    draft: baseDraft({
      state: "CO",
      partYearStates: [
        { state: "CO", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "TX", residency: "part_year", apportionmentRatio: 0.5 },
      ],
      w2s: [stateW2("w1", "CO", 10_000_000, 2_000_000, 400_000), stateW2("w2", "TX", 10_000_000, 2_000_000, 0)],
      isoBargainElementCents: 25_000_000,
    }),
  },
  {
    code: "NJ_RESIDENCY_MONTHS_REQUIRED",
    label: "NJ part-year without residentMonths",
    draft: baseDraft({
      state: "NJ",
      partYearStates: [
        { state: "NJ", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "TX", residency: "part_year", apportionmentRatio: 0.5 },
      ],
      w2s: [stateW2("w1", "NJ", 3_000_000, 400_000, 100_000), stateW2("w2", "TX", 3_000_000, 400_000, 0)],
    }),
  },
  {
    code: "NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED",
    label: "NYC resident with under-4 and 4-to-12 children missing nycUnder4CareExpensesCents",
    draft: baseDraft({
      state: "NY",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "NY Employer",
          box1WagesCents: 2_500_000,
          box2FedWithheldCents: 200_000,
          state: "NY",
          box16StateWagesCents: 2_500_000,
          box17StateWithheldCents: 100_000,
        },
      ],
      nyLocalResidency: { nycFullYearResident: true },
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [
          { age: 2, tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true },
          { age: 7, tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true },
        ],
      },
    }),
  },
  {
    code: "NY_PART_YEAR_LOCAL_INCOME_REQUIRED",
    label: "NY part-year NYC 0-month short stay missing resident-period taxable income",
    draft: baseDraft({
      state: "NY",
      partYearStates: [
        { state: "NY", residency: "part_year", startDate: "2025-09-20", endDate: "2025-09-30", apportionmentRatio: 0.03 },
        { state: "NJ", residency: "part_year", startDate: "2025-01-01", endDate: "2025-09-19", apportionmentRatio: 0.97, residentMonths: 9 },
      ],
      w2s: [stateW2("w1", "NY", 9_000_000, 1_500_000, 400_000)],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 0 },
    }),
  },
  {
    code: "NY_PART_YEAR_LOCAL_MONTHS_REQUIRED",
    label: "NY part-year NYC and Yonkers missing residency months",
    draft: baseDraft({
      state: "NY",
      w2s: [stateW2("w1", "NY", 9_000_000, 1_500_000, 400_000)],
      nyLocalResidency: { nycPartYearResident: true, yonkersPartYearResident: true },
    }),
  },
  {
    code: "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT",
    label: "NY part-year NYC and Yonkers residency months exceeding 12",
    draft: baseDraft({
      state: "NY",
      w2s: [stateW2("w1", "NY", 9_000_000, 1_500_000, 400_000)],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 7, yonkersPartYearResident: true, yonkersMonthsResident: 7 },
    }),
  },
  {
    code: "STATE_APPORTIONMENT_RATIO_TOTAL",
    label: "Part-year state apportionment ratios summing to 80%",
    draft: baseDraft({
      state: "NC",
      partYearStates: [
        { state: "NC", residency: "part_year", apportionmentRatio: 0.4 },
        { state: "NY", residency: "part_year", apportionmentRatio: 0.4 },
      ],
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "NC Employer",
          box1WagesCents: 3_000_000,
          box2FedWithheldCents: 400_000,
          state: "NC",
          box16StateWagesCents: 3_000_000,
          box17StateWithheldCents: 100_000,
        },
        {
          id: "w2",
          owner: "primary",
          employer: "NY Employer",
          box1WagesCents: 3_000_000,
          box2FedWithheldCents: 400_000,
          state: "NY",
          box16StateWagesCents: 3_000_000,
          box17StateWithheldCents: 100_000,
        },
      ],
    }),
  },
  {
    code: "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
    label: "State estimated payments for inactive state",
    draft: baseDraft({
      state: "NC",
      stateEstimatedPaymentsCents: { CA: 100_000 },
    }),
  },
  {
    code: "STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED",
    label: "State extension payment for unsupported state",
    draft: baseDraft({
      state: "NC",
      stateExtensionPaymentsCents: { NC: 50_000 },
    }),
  },
  {
    code: "VA_RESIDENCY_DAYS_REQUIRED",
    label: "VA part-year without residentDays",
    draft: baseDraft({
      state: "VA",
      partYearStates: [
        { state: "VA", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "TX", residency: "part_year", apportionmentRatio: 0.5 },
      ],
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "VA Employer",
          box1WagesCents: 3_000_000,
          box2FedWithheldCents: 400_000,
          state: "VA",
          box16StateWagesCents: 3_000_000,
          box17StateWithheldCents: 100_000,
        },
        {
          id: "w2",
          owner: "primary",
          employer: "TX Employer",
          box1WagesCents: 3_000_000,
          box2FedWithheldCents: 400_000,
          state: "TX",
          box16StateWagesCents: 3_000_000,
          box17StateWithheldCents: 0,
        },
      ],
    }),
  },
];

const CROSS_STATE_TOP_LEVEL_CODES = new Set([
  "STATE_APPORTIONMENT_RATIO_TOTAL",
  "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
  "STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED",
]);

function verifyScheduleJClampedBaseYearFixture(): number {
  const draft = baseDraft({
    taxYear: 2022,
    scheduleJ: {
      electedFarmIncomeCents: 6_000_000,
      baseYear1TaxableIncomeCents: 2_000_000,
      baseYear1TaxCents: 220_000,
      baseYear2TaxableIncomeCents: 2_000_000,
      baseYear2TaxCents: 220_000,
      baseYear3TaxableIncomeCents: 2_000_000,
      baseYear3TaxCents: 220_000,
    },
  });
  const parsed = TaxReturnInputSchema.parse(draft);
  const baseResult = calculateReturn(parsed);
  const clampedParams = { ...taxParamsFor(2022, "single", false), taxYear: 2021 };
  const evalClamped = calculateScheduleJ(
    parsed.scheduleJ,
    baseResult.federal.taxableIncomeCents,
    baseResult.federal.incomeTaxCents,
    clampedParams,
    "wholeDollar",
    makeLineMath("wholeDollar"),
  );
  assert.ok(evalClamped !== undefined, "Expected Schedule J evaluation");
  assert.ok(
    evalClamped.warnings.some((w) => w.code === "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED"),
    "calculateScheduleJ with pre-2022 base year must emit SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED",
  );
  const clampedResult = { ...baseResult, warnings: [...baseResult.warnings, ...evalClamped.warnings] };
  const readiness = filingReadiness(draft, clampedResult);
  assert.equal(readiness.status, "draft", "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED must force draft");
  assert.ok(readiness.reasons.some((r) => r.code === "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED"));
  assert.equal(evaluateExportGate(draft, clampedResult).ok, false);
  const reviewedDraft: TaxReturnInputDraft = { ...draft, reviewedWarnings: ["SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED"] };
  assert.equal(filingReadiness(reviewedDraft, clampedResult).status, "draft");
  assert.equal(evaluateExportGate(reviewedDraft, clampedResult).ok, false);
  return 1;
}

export function verifyRealBlockingEmissionFixtures(): number {
  let checks = 0;
  for (const fixture of [...REAL_FEDERAL_BLOCKING_FIXTURES, ...REAL_STATE_BLOCKING_FIXTURES]) {
    const policy = warningReadinessPolicy(fixture.code);
    assert.equal(policy?.disposition, "blocking", `${fixture.code} must have blocking disposition`);
    const result = calculateReturn(fixture.draft);
    const isState = Object.hasOwn(STATE_WARNING_READINESS_POLICY, fixture.code);
    if (isState && !CROSS_STATE_TOP_LEVEL_CODES.has(fixture.code)) {
      const stateWarnings = [
        ...result.state.warnings,
        ...(result.stateReturns ?? []).flatMap((entry) => entry.warnings),
      ];
      assert.ok(
        stateWarnings.some((w) => w.code === fixture.code),
        `${fixture.label}: calculateReturn must emit ${fixture.code} in state warnings`,
      );
    } else {
      assert.ok(
        result.warnings.some((w) => w.code === fixture.code),
        `${fixture.label}: calculateReturn must emit ${fixture.code} in result.warnings`,
      );
    }

    const readiness = filingReadiness(fixture.draft, result);
    assert.equal(readiness.status, "draft", `${fixture.label}: ${fixture.code} must force draft`);
    assert.ok(readiness.reasons.some((r) => r.code === fixture.code), `${fixture.label}: missing readiness reason ${fixture.code}`);
    assert.equal(evaluateExportGate(fixture.draft, result).ok, false, `${fixture.label}: export gate must block`);

    const reviewedDraft: TaxReturnInputDraft = { ...fixture.draft, reviewedWarnings: [fixture.code] };
    const reviewedReadiness = filingReadiness(reviewedDraft, result);
    assert.equal(reviewedReadiness.status, "draft", `${fixture.label}: reviewedWarnings must not bypass blocking ${fixture.code}`);
    assert.ok(reviewedReadiness.reasons.some((r) => r.code === fixture.code), `${fixture.label}: ${fixture.code} must remain active`);
    assert.equal(evaluateExportGate(reviewedDraft, result).ok, false, `${fixture.label}: export gate must stay blocked`);
    checks++;
  }
  checks += verifyScheduleJClampedBaseYearFixture();
  return checks;
}
