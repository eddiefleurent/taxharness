import { type AuditedWarningCase, cleanReturn, dollars, nsoLot, w2 } from "./warning-readiness-federal-fixtures.js";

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
