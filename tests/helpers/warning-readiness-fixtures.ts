import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { contradictoryInputHardBlockingCases, droppedInputHardBlockingCases } from "./dropped-input-warning-scenarios.js";

const dollars = (n: number): number => n * 100;

export function cleanReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  const state = overrides.state ?? "NC";
  const w2State = state === "none" ? "" : state;
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state,
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state: w2State,
        box1WagesCents: dollars(75_000),
        box2FedWithheldCents: dollars(20_000),
        box3SsWagesCents: dollars(75_000),
        box16StateWagesCents: dollars(75_000),
        box17StateWithheldCents: state === "none" ? 0 : dollars(2_500),
      },
    ],
    ...overrides,
  };
}

export interface AuditedWarningCase {
  code: string;
  draft: TaxReturnInputDraft;
  expectedConfirmLabel?: string;
}

const w2 = (id: string, owner: "primary" | "spouse", wages: number, box12?: Array<{ code: "D" | "V"; amountCents: number }>) => ({
  id,
  owner,
  employer: owner === "primary" ? "Acme" : "Beta",
  state: "NC",
  box1WagesCents: dollars(wages),
  box2FedWithheldCents: dollars(Math.round(wages * 0.12)),
  box16StateWagesCents: dollars(wages),
  box17StateWithheldCents: dollars(Math.round(wages * 0.03)),
  ...(box12 ? { box12 } : {}),
});

const qbiTrade = (id: string, qbi: number, wages: number, isSstb = false) => ({
  id,
  qbiCents: dollars(qbi),
  w2WagesCents: dollars(wages),
  ubiaCents: 0,
  isSstb,
  materialParticipation: true,
});

const nsoLot = (id: string, costBasis: number) => ({
  id,
  source: "1099-b" as const,
  broker: "Broker",
  description: "ACME",
  quantity: 5,
  term: "short" as const,
  covered: true,
  dateAcquired: "2025-02-01",
  dateSold: "2025-05-01",
  proceedsCents: dollars(600),
  costBasisCents: dollars(costBasis),
  washSaleDisallowedCents: 0,
});

export function hardBlockingFederalWarningCases(): AuditedWarningCase[] {
  return [
    {
      code: "FORM_1099SA_MSA_FORM_8853_REVIEW",
      draft: cleanReturn({
        form1099SAs: [
          {
            id: "sa1",
            payerName: "MSA Bank",
            owner: "primary",
            accountType: "archerMsa",
            box1GrossDistributionCents: dollars(1_000),
            distributionCode: "1",
          },
        ],
      }),
    },
    {
      code: "FORM_1099SA_DEATH_DISTRIBUTION_REVIEW",
      draft: cleanReturn({
        form1099SAs: [
          {
            id: "sa2",
            payerName: "HSA Bank",
            owner: "primary",
            accountType: "hsa",
            box1GrossDistributionCents: dollars(2_000),
            distributionCode: "6",
          },
        ],
      }),
    },
    {
      code: "ELECTIVE_DEFERRAL_AGE_UNCONFIRMED",
      draft: cleanReturn({ w2s: [w2("w1", "primary", 75_000, [{ code: "D", amountCents: dollars(25_000) }])] }),
    },
    { code: "SPOUSE_INCOME_ON_NON_JOINT_RETURN", draft: cleanReturn({ w2s: [w2("w1", "primary", 75_000), w2("w2", "spouse", 20_000)] }) },
    {
      code: "SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN",
      draft: cleanReturn({
        form1099Rs: [
          {
            id: "r1",
            payer: "Custodian",
            owner: "spouse",
            box1GrossDistributionCents: dollars(5_000),
            box2aTaxableAmountCents: dollars(5_000),
          },
        ],
      }),
    },
    {
      code: "SPOUSE_FORM_5329_ON_NON_JOINT_RETURN",
      draft: cleanReturn({
        form5329: { spouseRmd: { requiredMinimumDistributionCents: dollars(4_000), actualDistributionCents: dollars(1_000) } },
      }),
    },
    { code: "SPOUSE_FORM_8606_ON_NON_JOINT_RETURN", draft: cleanReturn({ spouseForm8606: { priorBasisCents: dollars(5_000) } }) },
    {
      code: "SE_HEALTH_INSURANCE_PTC_CIRCULAR_REVIEW",
      draft: cleanReturn({
        taxYear: 2026,
        scheduleCNetProfitCents: dollars(22_000),
        seHealthInsurance: { premiumsPaidCents: dollars(12_000) },
        form8962: { familySize: 2, annual: { enrollmentPremiumsCents: dollars(12_000), slcspCents: dollars(12_000), aptcCents: 0 } },
      }),
    },
    {
      code: "FORM_982_ATTRIBUTE_REDUCTION_REVIEW",
      draft: cleanReturn({
        form982: {
          canceledDebtCents: dollars(20_000),
          liabilitiesBeforeDischargeCents: dollars(100_000),
          assetsFmvBeforeDischargeCents: dollars(70_000),
          insolvency: true,
        },
      }),
    },
    {
      code: "FORM_4562_BONUS_40_PERCENT_ELECTION_INCONSISTENT",
      draft: cleanReturn({
        scheduleCNetProfitCents: dollars(50_000),
        form4562: {
          assets: [
            {
              activity: "scheduleC",
              costBasisCents: dollars(20_000),
              placedInServiceDate: "2025-03-15",
              acquisitionDate: "2025-02-01",
              bonusElection: "40_percent",
              recoveryPeriodYears: 5,
              bonusEligible: true,
            },
            {
              activity: "scheduleC",
              costBasisCents: dollars(10_000),
              placedInServiceDate: "2025-03-15",
              acquisitionDate: "2025-02-01",
              recoveryPeriodYears: 5,
              bonusEligible: true,
            },
          ],
        },
      }),
    },
    {
      code: "FORM_4562_BONUS_ACQUISITION_DATE_UNCONFIRMED",
      draft: cleanReturn({
        scheduleCNetProfitCents: dollars(50_000),
        form4562: {
          assets: [
            {
              activity: "scheduleC",
              costBasisCents: dollars(20_000),
              placedInServiceDate: "2025-03-15",
              recoveryPeriodYears: 5,
              bonusEligible: true,
            },
          ],
        },
      }),
    },
    {
      code: "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION",
      draft: cleanReturn({
        scheduleEProperties: [
          { name: "Rental A", rentsReceivedCents: dollars(20_000) },
          { name: "Rental B", rentsReceivedCents: dollars(30_000) },
        ],
        form4562: {
          assets: [
            { activity: "scheduleE", costBasisCents: dollars(275_000), placedInServiceDate: "2025-01-15", recoveryPeriodYears: 27.5 },
          ],
        },
      }),
    },
    {
      code: "QBI_AGGREGATION_IGNORED",
      draft: cleanReturn({ qbiTrades: [qbiTrade("t1", 50_000, 20_000)], qbiAggregations: [{ id: "agg1", tradeIds: ["t1", "missing"] }] }),
    },
    {
      code: "QBI_AGGREGATION_SSTB_REJECTED",
      draft: cleanReturn({
        qbiTrades: [qbiTrade("t1", 50_000, 0, true), qbiTrade("t2", 50_000, 50_000)],
        qbiAggregations: [{ id: "agg2", tradeIds: ["t1", "t2"] }],
      }),
    },
    {
      code: "QBI_AGGREGATION_DUPLICATE_TRADE",
      draft: cleanReturn({
        qbiTrades: [qbiTrade("t1", 40_000, 20_000), qbiTrade("t2", 40_000, 20_000), qbiTrade("t3", 40_000, 20_000)],
        qbiAggregations: [
          { id: "agg1", tradeIds: ["t1", "t2"] },
          { id: "agg2", tradeIds: ["t2", "t3"] },
        ],
      }),
    },
    {
      code: "MORTGAGE_BALANCE_SPLIT_AMBIGUOUS_REVIEW",
      draft: cleanReturn({
        scheduleA: {
          mortgageInterestCents: dollars(30_000),
          mortgagePreDec2017Grandfathered: true,
          mortgageAverageBalanceCents: dollars(600_000),
          mortgagePostDec2017AverageBalanceCents: dollars(400_000),
        },
      }),
    },
    {
      code: "FORM_1099C_MIXED_BANKRUPTCY_CODES",
      draft: cleanReturn({
        form1099Cs: [
          {
            creditor: "Bank A",
            box2AmountOfDebtDischargedCents: dollars(10_000),
            box3InterestIncludedCents: 0,
            box5PersonallyLiable: true,
            box6IdentifiableEventCode: "A",
            box7FairMarketValueOfPropertyCents: 0,
          },
          {
            creditor: "Bank B",
            box2AmountOfDebtDischargedCents: dollars(5_000),
            box3InterestIncludedCents: 0,
            box5PersonallyLiable: true,
            box6IdentifiableEventCode: "G",
            box7FairMarketValueOfPropertyCents: 0,
          },
        ],
      }),
    },
    {
      code: "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION",
      draft: cleanReturn({
        form1099Cs: [
          {
            creditor: "Mortgage Co",
            box2AmountOfDebtDischargedCents: dollars(50_000),
            box3InterestIncludedCents: 0,
            box5PersonallyLiable: false,
            box6IdentifiableEventCode: "D",
            box7FairMarketValueOfPropertyCents: dollars(200_000),
          },
        ],
      }),
    },
    {
      code: "FORM_1099C_RECOURSE_PROPERTY_DISPOSITION",
      draft: cleanReturn({
        form1099Cs: [
          {
            creditor: "Mortgage Co",
            box2AmountOfDebtDischargedCents: dollars(50_000),
            box3InterestIncludedCents: 0,
            box5PersonallyLiable: true,
            box6IdentifiableEventCode: "D",
            box7FairMarketValueOfPropertyCents: dollars(200_000),
          },
        ],
      }),
    },
    {
      code: "FORM_1099_LTC_NONQUALIFIED_CONTRACT",
      draft: cleanReturn({
        form1099Ltcs: [
          {
            payer: "Insurer A",
            box1GrossLtcBenefitsCents: dollars(10_000),
            box2AcceleratedDeathBenefitsCents: 0,
            box3PerDiem: false,
            box3ReimbursedAmount: false,
            box4QualifiedContract: false,
            box5ChronicallyIll: true,
            box5TerminallyIll: false,
          },
        ],
      }),
    },
    {
      code: "FORM_1099_LTC_MIXED_ILLNESS_STATUS",
      draft: cleanReturn({
        form1099Ltcs: [
          {
            payer: "Insurer A",
            box1GrossLtcBenefitsCents: dollars(10_000),
            box2AcceleratedDeathBenefitsCents: 0,
            box3PerDiem: false,
            box3ReimbursedAmount: false,
            box4QualifiedContract: true,
            box5ChronicallyIll: true,
            box5TerminallyIll: false,
          },
          {
            payer: "Insurer B",
            box1GrossLtcBenefitsCents: dollars(5_000),
            box2AcceleratedDeathBenefitsCents: 0,
            box3PerDiem: false,
            box3ReimbursedAmount: false,
            box4QualifiedContract: true,
            box5ChronicallyIll: false,
            box5TerminallyIll: true,
          },
        ],
      }),
    },
    {
      code: "FORM_1099_LTC_MIXED_PAYMENT_TYPE",
      draft: cleanReturn({
        form1099Ltcs: [
          {
            payer: "Insurer A",
            box1GrossLtcBenefitsCents: dollars(10_000),
            box2AcceleratedDeathBenefitsCents: 0,
            box3PerDiem: true,
            box3ReimbursedAmount: false,
            box4QualifiedContract: true,
            box5ChronicallyIll: true,
            box5TerminallyIll: false,
          },
          {
            payer: "Insurer B",
            box1GrossLtcBenefitsCents: dollars(5_000),
            box2AcceleratedDeathBenefitsCents: 0,
            box3PerDiem: false,
            box3ReimbursedAmount: true,
            box4QualifiedContract: true,
            box5ChronicallyIll: true,
            box5TerminallyIll: false,
          },
        ],
      }),
    },
    ...droppedInputHardBlockingCases(cleanReturn),
    ...contradictoryInputHardBlockingCases(cleanReturn),
  ];
}

export function confirmableFederalWarningCases(): AuditedWarningCase[] {
  return [
    {
      code: "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED",
      draft: cleanReturn({
        form1099SAs: [
          {
            id: "sa3",
            payerName: "HSA Bank",
            owner: "primary",
            accountType: "hsa",
            box1GrossDistributionCents: dollars(1_500),
            distributionCode: "1",
          },
        ],
      }),
    },
    {
      code: "SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED",
      draft: cleanReturn({
        form1099Necs: [{ id: "nec1", payer: "Client LLC", owner: "primary", box1NonemployeeCompensationCents: dollars(10_000) }],
        scheduleCNetProfitCents: dollars(20_000),
      }),
    },
    {
      code: "SCHEDULE_C_NEC_LINK_UNMATCHED",
      draft: cleanReturn({
        form1099Necs: [
          {
            id: "nec1",
            payer: "Client LLC",
            owner: "primary",
            box1NonemployeeCompensationCents: dollars(10_000),
            scheduleCBusinessId: "missing",
          },
        ],
      }),
    },
    {
      code: "SCHEDULE_C_BUSINESSES_AND_SCALAR_COMBINED",
      draft: cleanReturn({
        scheduleCBusinesses: [{ id: "biz1", businessName: "Studio", owner: "primary", grossReceiptsCents: dollars(15_000) }],
        scheduleCNetProfitCents: dollars(5_000),
      }),
    },
    {
      code: "EQUITY_COMP_BASIS_MISMATCH",
      draft: cleanReturn({
        w2s: [w2("w1", "primary", 75_000, [{ code: "V", amountCents: dollars(400) }])],
        capitalLots: [nsoLot("nso1", 100)],
        equityCompFacts: [
          { id: "eq1", lotId: "nso1", plan: "nso", quantity: 5, actualCostCents: dollars(100), acquisitionFmvCents: dollars(500) },
        ],
      }),
    },
    {
      code: "EQUITY_COMP_W2_INCOME_UNCONFIRMED",
      draft: cleanReturn({
        capitalLots: [nsoLot("nso2", 500)],
        equityCompFacts: [
          { id: "eq2", lotId: "nso2", plan: "nso", quantity: 5, actualCostCents: dollars(100), acquisitionFmvCents: dollars(500) },
        ],
      }),
    },
    {
      code: "MORTGAGE_MIXED_GRANDFATHERED_DEBT_REVIEW",
      draft: cleanReturn({
        scheduleA: {
          mortgageInterestCents: dollars(35_000),
          mortgagePreDec2017Grandfathered: true,
          mortgageAverageBalanceCents: dollars(900_000),
        },
      }),
    },
    {
      code: "ISO_EXERCISES_BARGAIN_ELEMENT_MISMATCH",
      draft: cleanReturn({
        isoBargainElementCents: dollars(25_000),
        isoExercises: [
          {
            id: "iso-mismatch",
            corporation: "Acme Corp",
            exercisePricePerShareMicros: 10_000_000,
            fmvPerShareAtExerciseMicros: 30_000_000,
            sharesTransferred: 1_000,
            bargainElementCents: dollars(20_000),
          },
        ],
      }),
    },
    {
      code: "ISO_EXERCISES_INCOMPLETE_PRICES",
      draft: cleanReturn({
        isoExercises: [
          {
            id: "iso-incomplete",
            corporation: "Acme Corp",
            exercisePricePerShareMicros: 0,
            fmvPerShareAtExerciseMicros: 0,
            sharesTransferred: 500,
            bargainElementCents: 0,
            pricesIncomplete: true,
          },
        ],
      }),
    },
    {
      code: "W2_BOX3_MISSING_WITH_SE_TAX",
      draft: cleanReturn({
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Acme Corp",
            state: "NC",
            box1WagesCents: dollars(75_000),
            box2FedWithheldCents: dollars(20_000),
            box3SsWagesCents: 0,
            box16StateWagesCents: dollars(75_000),
            box17StateWithheldCents: dollars(2_500),
          },
        ],
        scheduleCNetProfitCents: dollars(20_000),
      }),
    },
    {
      code: "FORM_1098_SCHEDULE_A_MISMATCH",
      draft: cleanReturn({
        scheduleA: { mortgageInterestCents: dollars(20_000) },
        form1098s: [
          {
            id: "f1098-1",
            lender: "First Mortgage",
            box1MortgageInterestCents: dollars(15_000),
            box6PointsPaidCents: 0,
            box10PropertyTaxesCents: 0,
          },
        ],
      }),
    },
    {
      code: "FORM_1099C_BOX3_INTEREST_REVIEW",
      draft: cleanReturn({
        form1099Cs: [
          {
            creditor: "Bank A",
            box2AmountOfDebtDischargedCents: dollars(10_000),
            box3InterestIncludedCents: dollars(2_000),
            box5PersonallyLiable: true,
            box7FairMarketValueOfPropertyCents: 0,
          },
        ],
      }),
    },
    {
      code: "FORM_1099C_FORM_982_MISMATCH",
      draft: cleanReturn({
        form982: { canceledDebtCents: dollars(15_000) },
        form1099Cs: [
          {
            creditor: "Bank A",
            box2AmountOfDebtDischargedCents: dollars(10_000),
            box3InterestIncludedCents: 0,
            box5PersonallyLiable: true,
            box7FairMarketValueOfPropertyCents: 0,
          },
        ],
      }),
    },
    {
      code: "FORM_1099_LTC_ADB_MISMATCH",
      draft: cleanReturn({
        acceleratedDeathBenefits: {
          grossBenefitsReceivedCents: dollars(15_000),
          illnessStatus: "chronically_ill",
          form1099LtcReceived: true,
        },
        form1099Ltcs: [
          {
            payer: "Insurer A",
            box1GrossLtcBenefitsCents: dollars(10_000),
            box2AcceleratedDeathBenefitsCents: 0,
            box3PerDiem: false,
            box3ReimbursedAmount: false,
            box4QualifiedContract: true,
            box5ChronicallyIll: true,
            box5TerminallyIll: false,
          },
        ],
      }),
    },
    {
      code: "FORM_1099K_CLASSIFICATION_REVIEW",
      expectedConfirmLabel: "Confirm as separate business income",
      draft: cleanReturn({ form1099Ks: [{ id: "k1", payerName: "Payment Processor", box1aGrossAmountCents: dollars(8_000) }] }),
    },
    {
      code: "FORM_8606_POTENTIAL_CONVERSION_DOUBLE_COUNT",
      expectedConfirmLabel: "Confirm amounts are separate",
      draft: cleanReturn({
        form8606: {
          priorBasisCents: dollars(2_000),
          yearEndTraditionalIraValueCents: 0,
          traditionalIraDistributionsCents: dollars(1_000),
          rothConversionCents: dollars(7_000),
        },
        form1099Rs: [
          {
            id: "r-unsplit",
            owner: "primary",
            payer: "Custodian",
            box1GrossDistributionCents: dollars(8_000),
            iraSepSimple: true,
            box7DistributionCode: "7",
          },
        ],
      }),
    },
    {
      code: "IRA_WORKPLACE_PLAN_CONFLICT",
      expectedConfirmLabel: "Confirm W-2 Box 13 coverage",
      draft: cleanReturn({
        w2s: [{ ...cleanReturn().w2s![0]!, box13: { retirementPlan: true } }],
        iraDeduction: { primary: { traditionalContributionCents: dollars(5_000), coveredByWorkplacePlan: false } },
      }),
    },
  ];
}
