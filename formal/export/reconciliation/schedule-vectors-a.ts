import type { SupportingIrsFormKey } from "../../../src/export/federal/supporting-forms.js";
import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import type { TaxCalculationResult } from "../../../src/tax/engine.js";

export interface ScheduleVector {
  label: string;
  draft: TaxReturnInputDraft;
  attach: readonly SupportingIrsFormKey[];
  pin?: (result: TaxCalculationResult) => boolean;
}

export const SCHEDULE_VECTORS_PART_A: ScheduleVector[] = [
  {
    label: "investor-amt",
    attach: ["f1040s1", "f1040s2", "f1040s3", "f1040sa", "f1040sc", "f1040sse", "f2441", "f5329", "f6251", "f8606", "f8889", "f8959", "f8960", "f8995"],
    draft: {
      taxYear: 2025, filingStatus: "mfj", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        { id: "a", owner: "primary", employer: "A", box1WagesCents: 260_000_37, box2FedWithheldCents: 50_000_00, box3SsWagesCents: 176_100_00,
          socialSecurityTaxWithheldCents: 10_918_20, box5MedicareWagesCents: 260_000_37, box6MedicareWithheldCents: 4_310_49 },
        { id: "b", owner: "spouse", employer: "B", box1WagesCents: 120_000_51, box2FedWithheldCents: 20_000_00, box3SsWagesCents: 120_000_51,
          socialSecurityTaxWithheldCents: 7_440_03, box6MedicareWithheldCents: 1_740_01 },
      ],
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 15_000_49, box2EarlyWithdrawalPenaltyCents: 120_51 }],
      form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 20_000_50, box1bQualifiedDividendsCents: 18_000_49, box7ForeignTaxPaidCents: 300_49 }],
      form1099Necs: [{ id: "n", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 30_000_50 }],
      form1099Rs: [{ id: "r", payer: "Plan", box1GrossDistributionCents: 5_000_50, box7DistributionCode: "1" }],
      isoBargainElementCents: 300_000_49,
      scheduleA: { stateAndLocalTaxesCents: 45_000_50, mortgageInterestCents: 25_000_49, charitableCashCents: 5_000_51 },
      hsa: { coverage: "family", directContributionsCents: 3_000_50 },
      adjustmentsToIncomeCents: 1_000_49,
      form8606: { nondeductibleBasisCents: 7_000_00, rothConversionCents: 7_000_50, yearEndTraditionalIraValueCents: 0 },
      dependentCareExpensesCents: 4_000_49, dependentCareQualifyingPersons: 1,
    },
  },
  {
    label: "obbb-excess-ss",
    attach: ["f1040s1a", "f1040s3", "f2441"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [1, 2].map((i) => ({
        id: `w${i}`, owner: "primary" as const, employer: `E${i}`, box1WagesCents: 50_000_49 + i, box2FedWithheldCents: 4_000_00,
        box3SsWagesCents: 50_000_49 + i, socialSecurityTaxWithheldCents: 6_200_51,
      })),
      dependentCareExpensesCents: 2_500_51, dependentCareQualifyingPersons: 1,
      obbbDeductions: { qualifiedTipsCents: 8_000_49, qualifiedOvertimeCents: 4_000_51, primaryAge65OrOlder: true, qualifiedAutoLoanInterestCents: 2_500_50 },
    },
  },
  {
    label: "self-employed-niit",
    attach: ["f1040s1", "f1040s2", "f1040sc", "f1040se", "f1040sse", "f8959", "f8960"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 190_000_49, box2FedWithheldCents: 30_000_00, box6MedicareWithheldCents: 2_755_01 }],
      form1099Necs: [{ id: "n", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 60_000_51 }],
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 9_000_49 }],
      scheduleEOrdinaryIncomeCents: 12_000_51,
    },
  },
  {
    label: "hsa-dist-excess",
    attach: ["f1040s1", "f1040s2", "f5329", "f8889"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{
        id: "w", owner: "primary", employer: "E", box1WagesCents: 95_000_49, box2FedWithheldCents: 14_000_00,
        box12: [{ code: "W", amountCents: 3_000_00 }],
      }],
      hsa: { coverage: "self", eligibleMonths: 6, directContributionsCents: 1_500_50, yearEndAccountValueCents: 2_000_00 },
      form1099SAs: [{ box1GrossDistributionCents: 1_200_50, qualifiedMedicalExpensesCents: 300_00 }],
    },
  },
  {
    label: "hsa-part3-recapture-joint",
    attach: ["f1040s1", "f1040s2", "f8889"],
    draft: {
      taxYear: 2025, filingStatus: "mfj", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 120_000_49, box2FedWithheldCents: 18_000_00 }],
      hsa: {
        coverage: "self", eligibleMonths: 12, lastMonthRuleFailureCents: 1_234_56, qhfdFailureCents: 345_67,
        spouseCoverage: "self", spouseEligibleMonths: 12, spouseLastMonthRuleFailureCents: 789_51,
      },
      form1099SAs: [{ box1GrossDistributionCents: 1_200_50, qualifiedMedicalExpensesCents: 300_00 }],
    },
  },
  {
    label: "f2210-quarterly-penalty",
    attach: ["f2210"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 110_000_49, box2FedWithheldCents: 2_000_00 }],
      form2210: {
        priorYearTaxCents: 18_000_50,
        priorYearAgiCents: 160_000_00,
        penaltyTiming: {
          installmentDueDates: ["2025-04-15", "2025-06-16", "2025-09-15", "2026-01-15"],
          estimatedPayments: [{ date: "2025-09-15", amountCents: 1_500_50 }],
          ratePeriods: [{ startDate: "2025-04-01", annualRateBasisPoints: 700 }],
          asOfDate: "2026-04-15",
        },
      },
    },
  },
  {
    label: "f2210-box-d-penalty",
    attach: ["f2210"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 110_000_49, box2FedWithheldCents: 2_000_00 }],
      form2210: {
        priorYearTaxCents: 18_000_50,
        priorYearAgiCents: 160_000_00,
        quarterlyWithholdingCents: [2_000_00, 0, 0, 0],
        penaltyTiming: {
          installmentDueDates: ["2025-04-15", "2025-06-16", "2025-09-15", "2026-01-15"],
          estimatedPayments: [{ date: "2025-09-15", amountCents: 1_500_50 }],
          ratePeriods: [{ startDate: "2025-04-01", annualRateBasisPoints: 700 }],
          asOfDate: "2026-04-15",
        },
      },
    },
  },
  {
    label: "f2210-annualized-ai",
    attach: ["f1040s1", "f1040s2", "f1040sc", "f1040sse", "f2210", "f8995"],
    draft: {
      taxYear: 2025, filingStatus: "mfj", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 140_000_49, box2FedWithheldCents: 8_000_00 }],
      form1099Necs: [{ id: "n", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 40_000_51 }],
      form2210: {
        priorYearTaxCents: 30_000_00,
        priorYearAgiCents: 170_000_00,
        quarterlyEstimatedPaymentsCents: [0, 0, 5_000_00, 12_000_00],
        quarterlyWithholdingCents: [2_000_00, 2_000_00, 2_000_00, 2_000_00],
        annualizedTaxCents: [4_000_00, 8_000_00, 18_000_00, 28_000_00],
      },
    },
  },
  {
    label: "f8889-mfj-two-spouse",
    attach: ["f1040s1", "f1040s2", "f5329", "f8889"],
    draft: {
      taxYear: 2025, filingStatus: "mfj", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        { id: "p", owner: "primary", employer: "P", box1WagesCents: 90_000_49, box2FedWithheldCents: 12_000_00, box12: [{ code: "W", amountCents: 1_500_00 }] },
        { id: "s", owner: "spouse", employer: "S", box1WagesCents: 70_000_51, box2FedWithheldCents: 9_000_00, box12: [{ code: "W", amountCents: 1_000_00 }] },
      ],
      hsa: {
        coverage: "family",
        eligibleMonths: 12,
        age55OrOlder: true,
        directContributionsCents: 2_000_50,
        priorYearExcessHsaCents: 300_00,
        spouseCoverage: "family",
        spouseEligibleMonths: 12,
        spouseAge55OrOlder: true,
        spouseDirectContributionsCents: 1_800_49,
        primaryFamilyLimitCents: 5_000_00,
      },
      form1099SAs: [
        { owner: "primary", box1GrossDistributionCents: 1_400_50, rolloverCents: 200_00, qualifiedMedicalExpensesCents: 500_00 },
        { owner: "spouse", box1GrossDistributionCents: 900_49, qualifiedMedicalExpensesCents: 400_00 },
      ],
    },
  },
  {
    label: "low-reg-ftc-amt",
    attach: ["f1040s2", "f1040s3", "f6251"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 18_000_49, box2FedWithheldCents: 2_000_00 }],
      form1099Divs: [{ id: "d", payer: "IntlFund", box1aOrdinaryDividendsCents: 4_000_50, box1bQualifiedDividendsCents: 4_000_50, box7ForeignTaxPaidCents: 280_49 }],
      isoBargainElementCents: 180_000_50,
    },
  },
  {
    label: "pass-through-k1-waterfall",
    attach: ["f1040s1", "f1040se", "f8582"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 160_000_49, box2FedWithheldCents: 30_000_00 }],
      sCorpBases: [{ id: "b", entityName: "Acme S Corp", k1Id: "k", beginningStockBasisCents: 10_000_49 }],
      atRiskActivities: [{ id: "a", activityName: "Acme S Corp", k1Id: "k", beginningAtRiskCents: 10_000_00 }],
      partnershipBases: [{ id: "p", entityName: "Fund LP", k1Id: "q", beginningBasisCents: 2_000_50 }],
      scheduleK1s: [
        { id: "k", entityName: "Acme S Corp", form: "1120S", materialParticipation: true, ordinaryBusinessCents: -25_000_50, interestCents: 500_49, netLongTermCapitalGainCents: 3_000_50 },
        { id: "q", entityName: "Fund LP", form: "1065", ordinaryBusinessCents: -4_000_49, ordinaryDividendsCents: 700_00, qualifiedDividendsCents: 600_00 },
      ],
    },
  },
  {
    label: "form8801-credit-use",
    attach: ["f1040s3", "f8801"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 160_000_49, box2FedWithheldCents: 30_000_00 }],
      priorYearAmtCreditCents: 9_000_49,
    },
  },
  {
    label: "dependent-box10",
    attach: ["f1040s1", "f1040s2", "f1040s3", "f1040sc", "f1040sse", "f2441", "f8995"],
    draft: {
      taxYear: 2025, filingStatus: "mfj", state: "none",
      federalDependentCredits: {
        primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false,
        dependents: [
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
      },
      w2s: [
        { id: "p", owner: "primary", employer: "P", box1WagesCents: 26_000_49, box2FedWithheldCents: 1_200_00, box10DependentCareBenefitsCents: 3_500_50 },
        { id: "s", owner: "spouse", employer: "S", box1WagesCents: 18_000_51, box2FedWithheldCents: 800_00 },
      ],
      form1099Ints: [{ id: "i", payer: "MuniBank", box1InterestCents: 1_200_49, box8TaxExemptInterestCents: 450_51 }],
      form1099Necs: [{ id: "n", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 4_500_50 }],
      fedEstimatedPaymentsCents: 500_49,
      dependentCareExpensesCents: 5_200_49,
      dependentCareQualifyingPersons: 2,
    },
  },
  {
    label: "pab-only-amt",
    attach: ["f1040s2", "f6251"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 90_000_49, box2FedWithheldCents: 12_000_00 }],
      form1099Ints: [{ id: "muni", payer: "MuniPab", box1InterestCents: 0, box8TaxExemptInterestCents: 200_000_50, box9PrivateActivityBondInterestCents: 200_000_50 }],
    },
  },
  {
    label: "f5329-mfj-two-spouse",
    attach: ["f1040s1", "f1040s2", "f5329", "f8889"],
    draft: {
      taxYear: 2025, filingStatus: "mfj", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        { id: "p", owner: "primary", employer: "P", box1WagesCents: 95_000_00, box2FedWithheldCents: 14_000_00, box12: [{ code: "W", amountCents: 2_000_00 }] },
        { id: "s", owner: "spouse", employer: "S", box1WagesCents: 65_000_00, box2FedWithheldCents: 8_000_00, box12: [{ code: "W", amountCents: 3_500_00 }] },
      ],
      form1099Rs: [
        { id: "r1", owner: "primary", payer: "PlanP", box1GrossDistributionCents: 4_000_00, box7DistributionCode: "1" },
        { id: "r2", owner: "spouse", payer: "PlanS", box1GrossDistributionCents: 2_500_00, box7DistributionCode: "1" },
      ],
      hsa: {
        coverage: "self",
        eligibleMonths: 12,
        directContributionsCents: 1_500_00,
        priorYearExcessHsaCents: 2_000_00,
        yearEndAccountValueCents: 5_000_00,
        spouseCoverage: "self",
        spouseEligibleMonths: 6,
        spouseDirectContributionsCents: 1_000_00,
        spouseYearEndAccountValueCents: 1_800_00,
      },
      form1099SAs: [
        { owner: "primary", box1GrossDistributionCents: 900_00, qualifiedMedicalExpensesCents: 200_00 },
      ],
    },
  },
  {
    label: "f1116-passive-plain",
    attach: ["f1040s3", "f1116"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 85_000_49, box2FedWithheldCents: 14_000_00 }],
      form1099Divs: [{
        id: "d", payer: "IntlOrdFund",
        box1aOrdinaryDividendsCents: 12_000_50,
        box1bQualifiedDividendsCents: 0,
        box7ForeignTaxPaidCents: 1_200_49,
        foreignPassiveIncomeCents: 12_000_50,
      }],
    },
  },
  {
    label: "f1116-passive-qdcg",
    attach: ["f1040s2", "f1040s3", "f1116", "f8959", "f8960"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{
        id: "w", owner: "primary", employer: "E", box1WagesCents: 480_000_49, box2FedWithheldCents: 140_000_00,
        box5MedicareWagesCents: 480_000_49, box6MedicareWithheldCents: 6_960_00,
      }],
      form1099Divs: [{
        id: "d", payer: "IntlQualFund",
        box1aOrdinaryDividendsCents: 90_000_50,
        box1bQualifiedDividendsCents: 80_000_49,
        box7ForeignTaxPaidCents: 22_000_50,
        foreignPassiveIncomeCents: 90_000_50,
        foreignQualifiedDividendsAndLtcgCents: 80_000_49,
      }],
    },
  },
  {
    label: "f1116-general-only",
    attach: ["f1040s3", "f1116"],
    pin: (r) => r.federal.form1116 === undefined && r.federal.form1116General !== undefined,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 85_000_49, box2FedWithheldCents: 14_000_00 }],
      foreignGeneralIncomeCents: 12_000_50,
      foreignGeneralTaxPaidCents: 1_200_49,
    },
  },
  {
    label: "f1116-two-basket",
    attach: ["f1040s3", "f1116"],
    pin: (r) => r.federal.form1116 !== undefined && r.federal.form1116General !== undefined &&
      r.federal.foreignTaxCreditCents === r.federal.form1116.allowedCreditCents + r.federal.form1116General.allowedCreditCents,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 85_000_49, box2FedWithheldCents: 14_000_00 }],
      form1099Divs: [{
        id: "d", payer: "IntlOrdFund",
        box1aOrdinaryDividendsCents: 12_000_50,
        box1bQualifiedDividendsCents: 0,
        box7ForeignTaxPaidCents: 1_200_49,
        foreignPassiveIncomeCents: 12_000_50,
      }],
      foreignGeneralIncomeCents: 9_000_50,
      foreignGeneralTaxPaidCents: 1_500_49,
    },
  },
  {
    label: "f1116-prior-carryforward-basket",
    attach: ["f1040s3", "f1116"],
    pin: (r) => {
      const passive = r.federal.form1116;
      const general = r.federal.form1116General;
      return !!passive && !!general &&
        passive.foreignTaxPaidCents === 0 &&
        passive.priorCarryforwardCents > 0 &&
        passive.carryforwardOutCents === 0 &&
        passive.allowedCreditCents === passive.priorCarryforwardCents &&
        general.foreignTaxPaidCents > 0 &&
        r.federal.foreignTaxCreditCents === passive.allowedCreditCents + general.allowedCreditCents;
    },
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 85_000_49, box2FedWithheldCents: 14_000_00 }],
      form1099Divs: [{
        id: "d", payer: "IntlOrdFund",
        box1aOrdinaryDividendsCents: 12_000_50,
        box1bQualifiedDividendsCents: 0,
        box7ForeignTaxPaidCents: 0,
        foreignPassiveIncomeCents: 12_000_50,
      }],
      priorForeignTaxCreditCarryforwardCents: 300_00,
      foreignGeneralIncomeCents: 9_000_50,
      foreignGeneralTaxPaidCents: 1_500_49,
    },
  },
  {
    label: "f8582-active-phaseout",
    attach: ["f1040s1", "f1040se", "f8582"],
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 120_000_49, box2FedWithheldCents: 22_000_00 }],
      scheduleEOrdinaryIncomeCents: -22_000_50,
      priorYearSuspendedPassiveLossCents: 6_000_49,
      scheduleEActiveRentalParticipation: true,
    },
  },
  {
    label: "f8582-activities-disposition",
    attach: ["f1040s1", "f1040se", "f8582"],
    draft: {
      taxYear: 2025, filingStatus: "mfj", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 130_000_49, box2FedWithheldCents: 18_000_00 }],
      passiveActivities: [
        { id: "r1", name: "Oak St Rental", currentIncomeOrLossCents: -18_000_50, priorSuspendedLossCents: 4_000_49, activeRentalParticipation: true },
        { id: "lp1", name: "Limited Partnership", currentIncomeOrLossCents: -7_000_50, priorSuspendedLossCents: 3_000_00, activeRentalParticipation: false },
        { id: "sold", name: "Disposed Duplex", currentIncomeOrLossCents: -5_000_00, priorSuspendedLossCents: 8_000_00, activeRentalParticipation: true, disposedInFull: true },
      ],
    },
  },
  {
    label: "f2210-box-e",
    attach: ["f2210"],
    draft: {
      taxYear: 2025, filingStatus: "mfs", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 120_000_49, box2FedWithheldCents: 14_000_00 }],
      form2210: {
        priorYearFilingStatus: "mfj",
        priorYearTaxCents: 26_000_00,
        priorYearAgiCents: 140_000_00,
        priorYearJointTaxAllocationRatio: 0.5,
      },
    },
  },

];
