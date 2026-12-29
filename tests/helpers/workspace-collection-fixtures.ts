import type { WorkspaceCollection } from "../../src/workspace/patch.js";

interface CollectionFixture {
  seed?: Record<string, unknown>;
  record?: Record<string, unknown>;
  changes?: Record<string, unknown>;
  value?: string | number | boolean;
  updatedValue?: string | number | boolean;
  id?: string;
}

function qofFixture(id: string): CollectionFixture {
  return { id, record: { id, qofEin: "12-3456789", longTermDeferredGainCents: 10_000 }, changes: { longTermDeferredGainCents: 12_000 } };
}

export const COLLECTION_FIXTURES: Record<WorkspaceCollection, CollectionFixture> = {
  w2s: {
    id: "w2-1",
    record: { id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 100_000, box2FedWithheldCents: 0 },
    changes: { box1WagesCents: 200_000 },
  },
  form1099Ints: { id: "int-1", record: { id: "int-1", payer: "Bank", box1InterestCents: 5_000 }, changes: { box1InterestCents: 7_500 } },
  form1099Divs: {
    id: "div-1",
    record: { id: "div-1", payer: "Broker", box1aOrdinaryDividendsCents: 10_000, box1bQualifiedDividendsCents: 5_000 },
    changes: { box1aOrdinaryDividendsCents: 12_000 },
  },
  form1099Rs: {
    id: "r-1",
    record: { id: "r-1", payer: "IRA", box1GrossDistributionCents: 50_000, box2aTaxableAmountCents: 50_000, box7DistributionCode: "7" },
    changes: { box1GrossDistributionCents: 60_000 },
  },
  form1099Necs: {
    id: "nec-1",
    record: { id: "nec-1", payer: "Client", box1NonemployeeCompensationCents: 80_000 },
    changes: { box1NonemployeeCompensationCents: 90_000 },
  },
  form1099Miscs: {
    id: "misc-1",
    record: { id: "misc-1", payer: "Payer", box3OtherIncomeCents: 10_000 },
    changes: { box3OtherIncomeCents: 15_000 },
  },
  form1099Gs: {
    id: "g-1",
    record: { id: "g-1", payerName: "State", box1UnemploymentCents: 20_000 },
    changes: { box1UnemploymentCents: 25_000 },
  },
  form1099Ks: {
    id: "k-1",
    record: { id: "k-1", payerName: "Processor", box1aGrossAmountCents: 30_000 },
    changes: { box1aGrossAmountCents: 35_000 },
  },
  formW2Gs: {
    id: "w2g-1",
    record: { id: "w2g-1", payerName: "Casino", box1GrossWinningsCents: 120_000 },
    changes: { box1GrossWinningsCents: 140_000 },
  },
  form1098Es: {
    id: "e-1",
    record: { id: "e-1", lenderName: "Servicer", box1StudentLoanInterestCents: 25_000 },
    changes: { box1StudentLoanInterestCents: 30_000 },
  },
  form1098s: {
    id: "1098-1",
    record: {
      id: "1098-1",
      lender: "Mortgage Bank",
      box1MortgageInterestCents: 50_000,
      box6PointsPaidCents: 0,
      box10PropertyTaxesCents: 10_000,
    },
    changes: { box1MortgageInterestCents: 55_000 },
  },
  form1095As: {
    id: "1095a-1",
    record: {
      id: "1095a-1",
      marketplaceIdentifier: "MKT-1",
      policyNumber: "POL-1",
      months: [{ month: 1, enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 40_000 }],
    },
    changes: { policyNumber: "POL-2" },
  },
  form1099SAs: {
    id: "sa-1",
    record: { id: "sa-1", payerName: "HSA Bank", box1GrossDistributionCents: 40_000, qualifiedMedicalExpensesCents: 40_000 },
    changes: { box1GrossDistributionCents: 45_000 },
  },
  form1099Qs: {
    id: "q-1",
    record: { id: "q-1", payerName: "529 Plan", box1GrossDistributionCents: 50_000, box2EarningsCents: 10_000, box3BasisCents: 40_000 },
    changes: { box1GrossDistributionCents: 55_000 },
  },
  form1099Cs: {
    record: { creditor: "Card Bank", box2AmountOfDebtDischargedCents: 100_000 },
    changes: { box2AmountOfDebtDischargedCents: 120_000 },
  },
  form1099Ltcs: {
    record: { payer: "LTC Insurer", box1GrossLtcBenefitsCents: 150_000, box5ChronicallyIll: true },
    changes: { box1GrossLtcBenefitsCents: 175_000 },
  },
  ssa1099s: { record: { box5NetBenefitsCents: 150_000, recipient: "primary" }, changes: { box5NetBenefitsCents: 160_000 } },
  capitalLots: {
    id: "lot-1",
    record: {
      id: "lot-1",
      source: "1099-b",
      broker: "Broker",
      description: "AAPL",
      dateAcquired: "2024-01-10",
      dateSold: "2025-06-15",
      proceedsCents: 100_000,
      costBasisCents: 80_000,
      term: "long",
    },
    changes: { proceedsCents: 110_000 },
  },
  capitalAcquisitions: {
    id: "acq-1",
    record: { id: "acq-1", broker: "Broker", description: "AAPL", dateAcquired: "2025-07-01", quantity: 10, costBasisCents: 80_000 },
    changes: { quantity: 12 },
  },
  equityCompFacts: {
    id: "eq-1",
    record: { id: "eq-1", lotId: "lot-1", plan: "rsu", acquisitionFmvCents: 90_000 },
    changes: { acquisitionFmvCents: 95_000 },
  },
  foreignTaxCreditVintages: { record: { taxYear: 2024, amountCents: 10_000, basket: "passive" }, changes: { amountCents: 15_000 } },
  scheduleCBusinesses: {
    id: "biz-1",
    record: { id: "biz-1", businessName: "Consulting", owner: "primary", grossReceiptsCents: 200_000 },
    changes: { grossReceiptsCents: 250_000 },
  },
  scheduleEProperties: {
    id: "prop-1",
    record: { id: "prop-1", name: "Rental", rentsReceivedCents: 300_000 },
    changes: { rentsReceivedCents: 320_000 },
  },
  k1s: {
    id: "k1-1",
    record: { id: "k1-1", entityName: "Fund LP", entityType: "P", nonpassiveIncomeCents: 50_000 },
    changes: { nonpassiveIncomeCents: 60_000 },
  },
  sCorpBases: {
    id: "s-1",
    record: { id: "s-1", entityName: "Acme S Corp", beginningStockBasisCents: 100_000 },
    changes: { beginningStockBasisCents: 120_000 },
  },
  partnershipBases: {
    id: "p-1",
    record: { id: "p-1", entityName: "Main Street LP", beginningBasisCents: 100_000 },
    changes: { beginningBasisCents: 90_000 },
  },
  atRiskActivities: {
    id: "ar-1",
    record: { id: "ar-1", activityName: "Equipment leasing", ordinaryIncomeCents: -50_000, beginningAtRiskCents: 20_000 },
    changes: { beginningAtRiskCents: 30_000 },
  },
  scheduleK1s: {
    id: "k1d-1",
    record: { id: "k1d-1", entityName: "Fund LP", form: "1065", ordinaryBusinessCents: -40_000 },
    changes: { ordinaryBusinessCents: -30_000 },
  },
  foreignEarnedIncome: {
    record: { owner: "primary", qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: 100_000 },
    changes: { qualifyingDays: 200 },
  },
  foreignAssets: {
    id: "fa-1",
    record: { id: "fa-1", owner: "primary", countryCode: "DE", maxValueCents: 1_500_000, yearEndValueCents: 1_000_000 },
    changes: { yearEndValueCents: 1_200_000 },
  },
  passiveActivities: {
    id: "pa-1",
    record: { id: "pa-1", name: "Rental A", currentIncomeOrLossCents: -20_000 },
    changes: { currentIncomeOrLossCents: -10_000 },
  },
  qbiTrades: { id: "qbi-1", record: { id: "qbi-1", name: "Trade A", qbiCents: 100_000 }, changes: { qbiCents: 120_000 } },
  qbiAggregations: { id: "agg-1", record: { id: "agg-1", name: "Group A", tradeIds: ["qbi-1", "qbi-2"] }, changes: { name: "Group B" } },
  partYearStates: { record: { state: "NC", residency: "part_year", residentDays: 180 }, changes: { residentDays: 200 } },
  reviewedWarnings: { value: "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED", updatedValue: "EQUITY_COMP_BASIS_MISMATCH" },
  unreadPages: { record: { document: 0, page: 1, reason: "timeout" }, changes: { reason: "network" } },
  dependents: { record: { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, age: 8 }, changes: { age: 9 } },
  form8863Students: {
    id: "stu-1",
    record: { id: "stu-1", creditType: "aotc", qualifiedExpensesCents: 200_000 },
    changes: { qualifiedExpensesCents: 250_000 },
  },
  form6781Contracts: {
    id: "c1256-1",
    record: { id: "c1256-1", description: "ES Futures", gainCents: 50_000 },
    changes: { gainCents: 65_000 },
  },
  section1244Losses: {
    id: "s1244-1",
    record: { id: "s1244-1", description: "Startup Co", proceedsCents: 10_000, costBasisCents: 90_000 },
    changes: { proceedsCents: 15_000 },
  },
  worthlessSecurities: {
    id: "ws-1",
    record: { id: "ws-1", description: "Defunct Co", costBasisCents: 50_000 },
    changes: { costBasisCents: 60_000 },
  },
  nonbusinessBadDebts: { id: "bd-1", record: { id: "bd-1", debtorName: "Pat Doe", basisCents: 20_000 }, changes: { basisCents: 25_000 } },
  oilGasProperties: {
    id: "og-1",
    record: { id: "og-1", propertyName: "Well 1", grossIncomeCents: 100_000 },
    changes: { grossIncomeCents: 120_000 },
  },
  opportunityZoneBeginningHoldings: qofFixture("qof-b"),
  opportunityZoneCurrentYearDeferrals: qofFixture("qof-c"),
  opportunityZoneInclusionEvents: qofFixture("qof-i"),
  opportunityZoneEndingHoldings: qofFixture("qof-e"),
  traderMtmAdjustments: {
    id: "mtm-1",
    record: { id: "mtm-1", description: "MTM", proceedsCents: 10_000, costBasisCents: 9_000 },
    changes: { proceedsCents: 11_000 },
  },
  adoptionCreditChildren: {
    id: "adopt-1",
    record: { id: "adopt-1", qualifiedExpensesCents: 500_000 },
    changes: { qualifiedExpensesCents: 600_000 },
  },
  adoptionCreditCarryforwards: { record: { originYear: 2024, amountCents: 100_000 }, changes: { amountCents: 120_000 } },
  form4562Assets: {
    record: { description: "Laptop", costBasisCents: 200_000, recoveryPeriodYears: 5 },
    changes: { costBasisCents: 250_000 },
  },
  form8958OwnershipItems: {
    record: { category: "wages", ownership: "community", amountCents: 100_000 },
    changes: { amountCents: 125_000 },
  },
  form8958OtherItems: {
    record: { label: "Bonus", totalCents: 100_000, taxpayerCents: 50_000, spouseCents: 50_000 },
    changes: { totalCents: 120_000, taxpayerCents: 60_000, spouseCents: 60_000 },
  },
  form8962Months: {
    seed: { form8962: { familySize: 1 } },
    record: { enrollmentPremiumsCents: 50_000, slcspCents: 55_000, aptcCents: 20_000 },
    changes: { aptcCents: 25_000 },
  },
  form8962SharedPolicyAllocations: {
    seed: { form8962: { familySize: 1 } },
    record: { month: 1, taxpayerAllocationBps: 5000 },
    changes: { taxpayerAllocationBps: 6000 },
  },
  form4137Employers: { record: { employerName: "Diner", cashTipsReceivedCents: 40_000 }, changes: { cashTipsReceivedCents: 45_000 } },
  form8919Employers: {
    record: { employerName: "Gig Co", reasonCode: "G", totalWagesCents: 100_000 },
    changes: { totalWagesCents: 120_000 },
  },
  form8919Entries: { record: { employerName: "Gig Co", reasonCode: "H", totalWagesCents: 90_000 }, changes: { totalWagesCents: 95_000 } },
  scheduleHEmployees: { record: { cashWagesCents: 300_000 }, changes: { cashWagesCents: 350_000 } },
  form2210EstimatedPayments: {
    seed: { form2210: { priorYearTaxCents: 0, penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" } } },
    record: { date: "2025-04-15", amountCents: 100_000 },
    changes: { amountCents: 125_000 },
  },
  form2210RatePeriods: {
    seed: { form2210: { priorYearTaxCents: 0, penaltyTiming: { estimatedPayments: [], asOfDate: "2026-04-15" } } },
    record: { startDate: "2025-01-01", annualRateBasisPoints: 700 },
    changes: { annualRateBasisPoints: 800 },
  },
  form5695ExteriorDoorCostsCents: { value: 25_000, updatedValue: 30_000 },
  carryoverLedgerEntries: {
    seed: { carryoverLedger: { version: 1, sourceYear: 2024, provenance: "calculated", entries: [], expectedDocuments: [], warnings: [] } },
    record: { kind: "shortTerm", amountCents: 50_000, provenance: "calculated" },
    changes: { amountCents: 60_000 },
  },
  carryoverLedgerExpectedDocuments: {
    seed: { carryoverLedger: { version: 1, sourceYear: 2024, provenance: "calculated", entries: [], expectedDocuments: [], warnings: [] } },
    record: { form: "primaryW2", issuer: "Acme Corp" },
    changes: { issuer: "Acme LLC" },
  },
  carryoverLedgerWarnings: {
    seed: { carryoverLedger: { version: 1, sourceYear: 2024, provenance: "calculated", entries: [], expectedDocuments: [], warnings: [] } },
    value: "Verify capital loss carryover.",
    updatedValue: "Confirmed capital loss carryover.",
  },
  form4684SectionAEvents: {
    record: {
      description: "Hurricane damage",
      federallyDeclaredDisaster: true,
      properties: [{ description: "Roof", costOrAdjustedBasisCents: 2_000_000, fmvBeforeCents: 2_000_000, fmvAfterCents: 1_500_000 }],
    },
    changes: { description: "Severe storm damage" },
  },
  form4684SectionBEvents: {
    record: { description: "Investment theft", costOrAdjustedBasisCents: 1_000_000, isTotalLossOrTheft: true, profitMotivated: true },
    changes: { costOrAdjustedBasisCents: 1_200_000 },
  },
  scheduleALongTermCarePremiums: {
    record: { owner: "primary", premiumsPaidCents: 180_000, insuredAge: 62, qualifiedContract: true },
    changes: { premiumsPaidCents: 200_000 },
  },
  scheduleAMedicalHomeImprovements: {
    record: { description: "Entry ramp", costCents: 500_000, homeValueIncreaseCents: 100_000, disabilityAccessibility: true },
    changes: { costCents: 550_000 },
  },
  isoExercises: {
    id: "iso-1",
    record: {
      id: "iso-1",
      corporation: "Acme",
      exercisePricePerShareMicros: 10_000_000,
      fmvPerShareAtExerciseMicros: 35_000_000,
      sharesTransferred: 100,
      bargainElementCents: 250_000,
    },
    changes: { sharesTransferred: 120 },
  },
  form2106Vehicles: {
    seed: {
      form2106: {
        category: "reservist",
        vehicleExpenses: {
          availableForPersonalUseOffDuty: false,
          anotherVehicleAvailableForPersonalUse: true,
          hasEvidenceToSupportDeduction: true,
          vehicles: [],
        },
      },
    },
    record: { datePlacedInService: "2024-01-15", method: "standard_mileage", totalMiles: 12_000, businessMiles: 6_000 },
    changes: { businessMiles: 7_500 },
  },
  ga529Contributions: { record: { beneficiaryName: "Alex", amountCents: 300_000 }, changes: { amountCents: 400_000 } },
};
