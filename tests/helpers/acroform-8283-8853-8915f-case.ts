import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

export const form4562DepreciationCase = {
  w2s: [{ id: "Day Job", owner: "primary" as const, employer: "Day Job", box1WagesCents: 80_000_00, box2FedWithheldCents: 12_000_00 }],
  scheduleCNetProfitCents: 120_000_00,
  form4562: {
    priorYearSection179CarryforwardCents: 2_000_00,
    assets: [
      {
        description: "CNC Mill",
        activity: "scheduleC" as const,
        costBasisCents: 30_000_00,
        recoveryPeriodYears: 5 as const,
        placedInServiceYear: 2025,
        section179ElectedCents: 15_000_00,
        bonusEligible: true,
      },
      {
        description: "Office Desk",
        activity: "scheduleC" as const,
        costBasisCents: 10_000_00,
        recoveryPeriodYears: 7 as const,
        placedInServiceYear: 2025,
      },
      {
        description: "Prior Laptop",
        activity: "scheduleC" as const,
        costBasisCents: 5_000_00,
        recoveryPeriodYears: 5 as const,
        placedInServiceYear: 2023,
        priorDepreciationCents: 2_600_00,
      },
      {
        description: "Duplex Rental",
        activity: "scheduleE" as const,
        costBasisCents: 275_000_00,
        recoveryPeriodYears: 27.5 as const,
        placedInServiceDate: "2025-04-15",
      },
    ],
  },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const form8283And8853And8915fCase = {
  w2s: [{ id: "f8-w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 120_000_00, box2FedWithheldCents: 24_000_00 }],
  scheduleA: {
    stateAndLocalTaxesCents: 10_000_00,
    mortgageInterestCents: 12_000_00,
    charitableNonCashCents: 2_400_00,
    conservationEasement: { fairMarketValueCents: 12_000_00, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 },
  },
  acceleratedDeathBenefits: {
    grossBenefitsReceivedCents: 50_000_00,
    illnessStatus: "chronically_ill" as const,
    qualifiedLongTermCareCostsCents: 35_000_00,
    reimbursementsCents: 2_000_00,
    certifiedDays: 100,
    isPerDiem: true,
    viaticalSettlementProviderLicensed: true,
    form1099LtcReceived: true,
  },
  form1099Rs: [
    {
      id: "r-dis-c",
      payer: "Employer 401k",
      box1GrossDistributionCents: 18_000_00,
      box2aTaxableAmountCents: 18_000_00,
      box7DistributionCode: "1",
      iraSepSimple: false,
      qualifiedDisasterRecoveryDistribution: true,
      disasterId: "DR-4827-NC",
    },
  ],
} satisfies Omit<TaxReturnInputDraft, "taxYear">;
