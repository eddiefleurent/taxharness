import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { form4562DepreciationCase, form8283And8853And8915fCase } from "./acroform-8283-8853-8915f-case.js";

export const deferralAndCreditsCase = {
  w2s: [
    { id: "example-job", owner: "primary" as const, employer: "Example Job", box1WagesCents: 25_000_00, box2FedWithheldCents: 2_000_00 },
  ],
  form1099Ints: [{ id: "int-8815", payer: "Example Bank", box1InterestCents: 3_000_00 }],
  form6252: {
    description: "Example land contract",
    sellingPriceCents: 100_000_00,
    mortgagesAssumedCents: 50_000_00,
    adjustedBasisCents: 30_000_00,
    sellingExpensesCents: 2_000_00,
    depreciationRecaptureCents: 5_000_00,
    paymentsReceivedCurrentYearCents: 10_000_00,
    isYearOfSale: true,
    term: "long" as const,
  },
  form8824: {
    relinquishedBasisCents: 50_000_00,
    likeKindFmvReceivedCents: 80_000_00,
    cashBootReceivedCents: 10_000_00,
    bootPaidCents: 5_000_00,
    liabilitiesRelievedCents: 20_000_00,
    liabilitiesAssumedCents: 8_000_00,
    exchangeExpensesCents: 2_000_00,
    depreciationRecaptureCents: 3_000_00,
    unrecapturedSection1250GainCents: 4_000_00,
    isRealProperty: true,
  },
  form8396: {
    mortgageInterestPaidCents: 10_000_00,
    certificateCreditRatePercent: 20,
    carryforwardFromThreeYearsAgoCents: 1_000_00,
    carryforwardFromTwoYearsAgoCents: 2_000_00,
    carryforwardFromOneYearAgoCents: 3_000_00,
  },
  form8815: {
    totalProceedsCents: 10_000_00,
    interestRedeemedCents: 1_000_00,
    qualifiedHigherEducationExpensesCents: 12_000_00,
    ownerAge24BeforeIssue: true,
  },
  adoptionCredit: {
    children: [
      { id: "Kid One", qualifiedExpensesCents: 10_000_00 },
      { id: "Kid Two", specialNeedsFinalized: true, qualifiedExpensesCents: 8_000_00, priorYearExpensesCents: 1_000_00 },
    ],
    carryforwards: [{ originYear: 2023, amountCents: 500_00 }],
  },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const form8815PhaseoutCase = {
  w2s: [
    {
      id: "example-job-8815",
      owner: "primary" as const,
      employer: "Example Job",
      box1WagesCents: 105_000_00,
      box2FedWithheldCents: 18_000_00,
    },
  ],
  form1099Ints: [{ id: "int-8815-po", payer: "Example Bank", box1InterestCents: 3_000_00 }],
  form8815: {
    totalProceedsCents: 10_000_00,
    interestRedeemedCents: 1_000_00,
    qualifiedHigherEducationExpensesCents: 12_000_00,
    nontaxableEducationalBenefitsCents: 500_00,
    ownerAge24BeforeIssue: true,
  },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const businessK1And8801Case = {
  w2s: [
    { id: "exec-8801", owner: "primary" as const, employer: "Example Corp", box1WagesCents: 200_000_00, box2FedWithheldCents: 36_000_00 },
  ],
  priorYearAmtCreditCents: 6_000_00,
  scheduleCBusinesses: [
    {
      owner: "primary" as const,
      principalBusiness: "Design Studio",
      businessCode: "541430",
      businessName: "Design Co",
      ein: "12-3456789",
      businessAddress: "100 Main St",
      businessCityStateZip: "Raleigh, NC 27601",
      accountingMethod: "accrual" as const,
      startedOrAcquiredInYear: true,
      requiredToFile1099: true,
      filed1099: true,
      grossReceiptsCents: 90_000_00,
      returnsAndAllowancesCents: 1_000_00,
      costOfGoodsSoldCents: 5_000_00,
      otherIncomeCents: 500_00,
      advertisingCents: 800_00,
      carAndTruckCents: 900_00,
      commissionsAndFeesCents: 400_00,
      contractLaborCents: 5_000_00,
      depletionCents: 100_00,
      depreciationCents: 1_200_00,
      employeeBenefitProgramsCents: 300_00,
      insuranceCents: 700_00,
      interestMortgageCents: 500_00,
      interestOtherCents: 200_00,
      legalAndProfessionalCents: 1_000_00,
      officeExpenseCents: 600_00,
      pensionAndProfitSharingCents: 500_00,
      rentVehiclesMachineryCents: 350_00,
      rentOtherPropertyCents: 2_400_00,
      repairsAndMaintenanceCents: 250_00,
      suppliesCents: 450_00,
      taxesAndLicensesCents: 650_00,
      travelCents: 1_100_00,
      deductibleMealsCents: 400_00,
      utilitiesCents: 850_00,
      wagesCents: 2_000_00,
      energyEfficientBuildingsCents: 150_00,
      otherExpenses: [
        { description: "Hosting", amountCents: 900_00 },
        { description: "Software", amountCents: 600_00 },
      ],
      homeOfficeCents: 1_000_00,
      homeTotalSquareFeet: 1800,
      homeBusinessSquareFeet: 200,
    },
  ],
  scheduleEProperties: [
    {
      address: "10 Elm St, Raleigh, NC 27601",
      propertyType: "1" as const,
      fairRentalDays: 365,
      personalUseDays: 0,
      rentsReceivedCents: 24_000_00,
      advertisingCents: 200_00,
      autoAndTravelCents: 300_00,
      cleaningAndMaintenanceCents: 500_00,
      commissionsCents: 400_00,
      insuranceCents: 1_200_00,
      legalAndProfessionalCents: 350_00,
      managementFeesCents: 1_500_00,
      mortgageInterestCents: 6_000_00,
      otherInterestCents: 150_00,
      repairsCents: 800_00,
      suppliesCents: 250_00,
      taxesCents: 2_200_00,
      utilitiesCents: 900_00,
      depreciationCents: 3_000_00,
      otherExpenseDescription: "HOA",
      otherExpensesCents: 600_00,
    },
  ],
  k1s: [
    {
      entityName: "Oak Ventures LP",
      entityType: "P" as const,
      ein: "98-7654321",
      passiveIncomeCents: 8_000_00,
      nonpassiveIncomeCents: 15_000_00,
      section179Cents: 2_000_00,
      basisComputationRequired: true,
    },
  ],
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const scheduleRCase = {
  primaryAge: 60,
  form1099Rs: [
    {
      id: "r-dis-1",
      payer: "Disability Pension Trust",
      box1GrossDistributionCents: 16_500_00,
      box2aTaxableAmountCents: 16_500_00,
      box7DistributionCode: "3",
      disabilityBeforeMinimumRetirementAge: true,
    },
  ],
  scheduleR: { primaryDisabled: true, nontaxablePensionAndDisabilityCents: 100_00 },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const qbiAboveThresholdCase = {
  w2s: [{ id: "exec-job", owner: "primary" as const, employer: "Exec Job", box1WagesCents: 230_000_00, box2FedWithheldCents: 48_000_00 }],
  form1099Divs: [{ id: "d-reit", payer: "REIT Fund", box1aOrdinaryDividendsCents: 4_000_00, section199aDividendsCents: 4_000_00 }],
  qbiTrades: [
    { id: "t1", name: "Shop A", qbiCents: 25_000_00, w2WagesCents: 6_000_00, ubiaCents: 20_000_00, isSstb: false },
    { id: "t2", name: "Shop B", qbiCents: 15_000_00, w2WagesCents: 4_000_00, ubiaCents: 10_000_00, isSstb: false },
  ],
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const form8958Case = {
  filingStatus: "mfs" as const,
  state: "TX" as const,
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w-cp", owner: "primary" as const, employer: "Acme West", box1WagesCents: 60_000_00, box2FedWithheldCents: 9_000_00 }],
  form8958: {
    spouseAllocationConfirmed: true,
    wages: { label: "Acme West", totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
    interest: { label: "Pacific Bank", totalCents: 2_000_00, taxpayerCents: 1_000_00, spouseCents: 1_000_00 },
    dividends: { label: "Index Fund", totalCents: 4_000_00, taxpayerCents: 2_000_00, spouseCents: 2_000_00 },
    stateTaxRefund: { label: "State Refund", totalCents: 800_00, taxpayerCents: 400_00, spouseCents: 400_00 },
    selfEmployment: { label: "Consulting", totalCents: 20_000_00, taxpayerCents: 10_000_00, spouseCents: 10_000_00 },
    capitalGains: { label: "Brokerage", totalCents: 6_000_00, taxpayerCents: 3_000_00, spouseCents: 3_000_00 },
    pension: { label: "Pension Plan", totalCents: 12_000_00, taxpayerCents: 6_000_00, spouseCents: 6_000_00 },
    rentsRoyalties: { label: "Rental Duplex", totalCents: 10_000_00, taxpayerCents: 5_000_00, spouseCents: 5_000_00 },
    seTaxDeduction: { label: "Half SE Tax", totalCents: 1_412_00, taxpayerCents: 706_00, spouseCents: 706_00 },
    seTax: { label: "SE Tax", totalCents: 2_824_00, taxpayerCents: 1_412_00, spouseCents: 1_412_00 },
    taxesWithheld: { label: "Federal Withholding", totalCents: 18_000_00, taxpayerCents: 9_000_00, spouseCents: 9_000_00 },
    otherItems: [
      { label: "Estimated Tax Payments", totalCents: 4_000_00, taxpayerCents: 2_000_00, spouseCents: 2_000_00 },
      { label: "Unemployment Compensation", totalCents: 3_000_00, taxpayerCents: 1_500_00, spouseCents: 1_500_00 },
    ],
  },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const scheduleHAnd8615Cases = {
  "household employment schedule h": {
    w2s: [
      {
        id: "example-job-sch-h",
        owner: "primary" as const,
        employer: "Example Job",
        box1WagesCents: 30_000_00,
        box2FedWithheldCents: 2_000_00,
      },
    ],
    scheduleH: {
      cashWagesCents: 10_000_00,
      federalIncomeTaxWithheldCents: 500_00,
      socialSecurityMedicareWithheldCents: 1_530_00,
      futaWagesCents: 7_000_00,
      futaApplies: true,
      employees: [{ cashWagesCents: 10_000_00, futaWagesCents: 7_000_00, futaApplies: true }],
    },
  },
  "child subject to kiddie tax form 8615": {
    w2s: [
      {
        id: "example-job-8615",
        owner: "primary" as const,
        employer: "Example Job",
        box1WagesCents: 30_000_00,
        box2FedWithheldCents: 2_000_00,
      },
    ],
    form1099Ints: [{ id: "int-8615", payer: "Example Bank", box1InterestCents: 20_000_00 }],
    form8615: {
      childSubjectToKiddieTax: true,
      parentFilingStatus: "mfj" as const,
      parentTaxableIncomeCents: 100_000_00,
      otherChildrenNetUnearnedIncomeCents: 12_300_00,
    },
  },
} satisfies Record<string, Omit<TaxReturnInputDraft, "taxYear">>;

export const mfsLivedApartCase = {
  filingStatus: "mfs" as const,
  mfsLivedApartAllYear: true,
  w2s: [
    { id: "example-job", owner: "primary" as const, employer: "Example Job", box1WagesCents: 30_000_00, box2FedWithheldCents: 3_000_00 },
  ],
  ssa1099s: [{ box5NetBenefitsCents: 24_000_00, box6FederalTaxWithheldCents: 1_200_00 }],
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const childCreditBelowFloorCase = {
  w2s: [{ id: "example-job", owner: "primary" as const, employer: "Example Job", box1WagesCents: 2_000_00, box2FedWithheldCents: 0 }],
  federalDependentCredits: {
    primaryTin: "work_ssn",
    specialSituations: false,
    dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
  },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const form4137And8919Case = {
  filingStatus: "mfj" as const,
  w2s: [
    {
      id: "tips-job",
      owner: "primary" as const,
      employer: "Cafe",
      box1WagesCents: 90_000_00,
      box2FedWithheldCents: 12_000_00,
      box3SsWagesCents: 90_000_00,
      box7SocialSecurityTipsCents: 4_000_00,
      box5MedicareWagesCents: 94_000_00,
      box6MedicareWithheldCents: 1_363_00,
    },
    {
      id: "spouse-job",
      owner: "spouse" as const,
      employer: "Bistro",
      box1WagesCents: 40_000_00,
      box2FedWithheldCents: 5_000_00,
      box3SsWagesCents: 40_000_00,
      box5MedicareWagesCents: 40_000_00,
      box6MedicareWithheldCents: 580_00,
    },
  ],
  scheduleCNetProfitCents: 20_000_00,
  form4137: {
    employers: [
      {
        employerName: "Cafe",
        owner: "primary" as const,
        cashTipsReceivedCents: 12_000_00,
        tipsReportedToEmployerCents: 9_000_00,
        tipsUnder20MonthlyCents: 300_00,
        allocatedTipsCents: 500_00,
      },
      { employerName: "Diner", owner: "primary" as const, cashTipsReceivedCents: 3_000_00, tipsReportedToEmployerCents: 3_000_00 },
      {
        employerName: "Bistro",
        owner: "spouse" as const,
        cashTipsReceivedCents: 6_000_00,
        tipsReportedToEmployerCents: 2_000_00,
        tipsUnder20MonthlyCents: 100_00,
      },
    ],
  },
  form8919: {
    employers: [
      { employerName: "Firm H", owner: "primary" as const, reasonCode: "H" as const, totalWagesCents: 8_000_00 },
      { employerName: "Firm G", owner: "primary" as const, reasonCode: "G" as const, totalWagesCents: 2_500_00 },
      { employerName: "Firm A", owner: "spouse" as const, reasonCode: "A" as const, totalWagesCents: 5_000_00 },
    ],
  },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const form5695Case = {
  w2s: [{ id: "energy-job", owner: "primary" as const, employer: "Solar Co", box1WagesCents: 95_000_00, box2FedWithheldCents: 14_000_00 }],
  form5695: {
    solarElectricCostCents: 22_000_00,
    solarWaterHeatingCostCents: 4_000_00,
    smallWindEnergyCostCents: 3_000_00,
    geothermalHeatPumpCostCents: 5_000_00,
    batteryStorageCostCents: 10_000_00,
    batteryStorageCapacityKwh: 13.5,
    fuelCellCostCents: 6_000_00,
    fuelCellCapacityKw: 1.5,
    priorYearCarryforwardCents: 2_500_00,
    insulationAndAirSealingCostCents: 1_500_00,
    exteriorDoorCostsCents: [1_200_00, 900_00, 600_00, 400_00],
    windowsAndSkylightsCostCents: 2_500_00,
    centralAirConditionerCostCents: 3_000_00,
    waterHeaterCostCents: 2_200_00,
    furnaceOrBoilerCostCents: 2_800_00,
    electricalPanelCostCents: 2_400_00,
    homeEnergyAuditCostCents: 600_00,
    heatPumpCostCents: 4_500_00,
    heatPumpWaterHeaterCostCents: 2_500_00,
    biomassStoveOrBoilerCostCents: 1_500_00,
  },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const form6781And982Case = {
  w2s: [{ id: "bi-job", owner: "primary" as const, employer: "Acme", box1WagesCents: 120_000_00, box2FedWithheldCents: 18_000_00 }],
  form6781: {
    contracts: [
      { description: "ES Mini Futures", lossCents: 2_000_00, gainCents: 18_000_00 },
      { description: "SPX Index Options", lossCents: 0, gainCents: 9_000_00 },
    ],
    form1099BAdjustmentsCents: 500_00,
    mixedStraddleElection: true,
    straddleByStraddleElection: true,
    mixedStraddleAccountElection: true,
  },
  form982: {
    canceledDebtCents: 25_000_00,
    liabilitiesBeforeDischargeCents: 120_000_00,
    assetsFmvBeforeDischargeCents: 100_000_00,
    insolvency: true,
    nolReductionCents: 5_000_00,
    basisReductionCents: 15_000_00,
  },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const specialCasesAndFarmCase = {
  w2s: [
    { id: "mil-job", owner: "primary" as const, employer: "US Armed Forces", box1WagesCents: 60_000_00, box2FedWithheldCents: 12_000_00 },
  ],
  form2106: {
    category: "reservist" as const,
    occupation: "Army Reserve Officer",
    vehicleExpenses: {
      availableForPersonalUseOffDuty: true,
      anotherVehicleAvailableForPersonalUse: true,
      hasEvidenceToSupportDeduction: true,
      evidenceIsWritten: true,
      vehicles: [
        {
          datePlacedInService: "2023-03-15",
          method: "standard_mileage" as const,
          totalMiles: 12_000,
          businessMiles: 2_000,
          averageDailyCommutingMiles: 12,
          commutingMiles: 2_400,
        },
      ],
    },
    parkingAndTollsCents: 150_00,
    travelExpensesCents: 800_00,
    otherBusinessExpensesCents: 300_00,
    mealsExpensesCents: 400_00,
    employerReimbursementsCents: 200_00,
    mealsReimbursementsCents: 100_00,
    reservistMilesFromHome: 150,
  },
  form3903: {
    activeDutyMilitaryOrder: true,
    householdGoodsCents: 4_500_00,
    travelAndLodgingCents: 1_100_00,
    employerReimbursementsCents: 1_000_00,
  },
  legalFeeAdjustments: {
    discriminationLegalFeesCents: 3_000_00,
    discriminationTaxableAwardCents: 10_000_00,
    whistleblowerLegalFeesCents: 1_500_00,
    whistleblowerTaxableAwardCents: 8_000_00,
  },
  irc1341Repayment: { repaidAmountCents: 10_000_00, priorYearTaxReductionCents: 3_500_00, description: "Bonus repayment" },
  scheduleF: {
    principalCropOrActivity: "Organic Corn",
    activityCode: "111150",
    accountingMethod: "cash" as const,
    materialParticipation: true,
    livestockResaleSalesCents: 20_000_00,
    livestockResaleCostCents: 8_000_00,
    raisedProductsSalesCents: 120_000_00,
    cooperativeDistributionsCents: 4_000_00,
    agProgramPaymentsCents: 6_000_00,
    otherFarmIncomeCents: 2_000_00,
    conservationExpensesCents: 20_000_00,
    otherFarmExpensesCents: 40_000_00,
  },
  scheduleJ: {
    electedFarmIncomeCents: 60_000_00,
    baseYear1TaxableIncomeCents: 15_000_00,
    baseYear1TaxCents: 1_595_00,
    baseYear2TaxableIncomeCents: 18_000_00,
    baseYear2TaxCents: 1_940_00,
    baseYear3TaxableIncomeCents: 20_000_00,
    baseYear3TaxCents: 2_168_00,
  },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const iraFixture = {
  nondeductibleBasisCents: 5_000_00,
  priorBasisCents: 3_000_00,
  yearEndTraditionalIraValueCents: 18_000_00,
  traditionalIraDistributionsCents: 4_000_00,
  rothConversionCents: 2_000_00,
};
export const form4684Case = {
  w2s: [{ id: "f4684-job", owner: "primary" as const, employer: "Acme", box1WagesCents: 90_000_00, box2FedWithheldCents: 14_000_00 }],
  scheduleA: { stateAndLocalTaxesCents: 10_000_00, mortgageInterestCents: 12_000_00 },
  form4684: {
    sectionAEvents: [
      {
        description: "Hurricane Helene",
        disasterDate: "2025-09-27",
        femaDisasterCode: "DR-4800-NC",
        federallyDeclaredDisaster: true,
        isQualifiedDisasterLoss: true,
        properties: [
          {
            description: "Primary Residence",
            dateAcquired: "2018-05-10",
            costOrAdjustedBasisCents: 300_000_00,
            insuranceOrReimbursementCents: 20_000_00,
            fmvBeforeCents: 350_000_00,
            fmvAfterCents: 280_000_00,
          },
        ],
      },
    ],
    sectionBEvents: [
      {
        description: "Fraudulent Crypto Investment Scheme",
        dateAcquired: "2023-03-01",
        discoveryYear: 2025,
        costOrAdjustedBasisCents: 18_000_00,
        insuranceOrReimbursementCents: 2_000_00,
        fmvBeforeCents: 18_000_00,
        fmvAfterCents: 0,
        isTotalLossOrTheft: true,
        holdingPeriod: "long" as const,
        propertyCategory: "income_producing" as const,
        profitMotivated: true,
      },
    ],
  },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;
export const traderMtmAndQofCase = {
  w2s: [{ id: "inv-job", owner: "primary" as const, employer: "Acme", box1WagesCents: 150_000_00, box2FedWithheldCents: 25_000_00 }],
  capitalLots: [
    {
      id: "mtm-1",
      source: "1099-b" as const,
      description: "SYM1",
      broker: "IBKR",
      dateAcquired: "2025-01-10",
      dateSold: "2025-02-15",
      proceedsCents: 10_000_00,
      costBasisCents: 12_000_00,
      term: "short" as const,
      covered: true,
      isMarkToMarket: true,
    },
    {
      id: "qof-lot",
      source: "1099-b" as const,
      description: "Public Index Fund",
      broker: "Vanguard",
      dateAcquired: "2021-01-01",
      dateSold: "2025-03-01",
      proceedsCents: 150_000_00,
      costBasisCents: 50_000_00,
      term: "long" as const,
      covered: true,
      qofDeferredGainCents: 100_000_00,
      qofEin: "84-1234567",
      qofInvestmentDate: "2025-06-01",
    },
  ],
  traderMtm: {
    hasSection475Election: true,
    electionDate: "2025-01-01",
    adjustments: [
      {
        description: "Year-end MTM SYM2",
        dateAcquired: "2025-11-01",
        dateSold: "2025-12-31",
        proceedsCents: 9_000_00,
        costBasisCents: 7_500_00,
      },
    ],
  },
  opportunityZones: {
    beginningHoldings: [
      {
        qofEin: "84-7654321",
        dateAcquired: "2023-02-01",
        description: "Midwest QOF LP",
        shortTermDeferredGainCents: 5_000_00,
        longTermDeferredGainCents: 40_000_00,
      },
    ],
    currentYearDeferrals: [],
    inclusionEvents: [
      {
        qofEin: "84-7654321",
        dateAcquired: "2023-02-01",
        description: "Midwest QOF LP",
        shortTermDeferredGainCents: 1_000_00,
        longTermDeferredGainCents: 4_000_00,
      },
    ],
    endingHoldings: [],
  },
};
export const form461Case = {
  w2s: [
    { id: "f461-job", owner: "primary" as const, employer: "Tech Corp", box1WagesCents: 1_000_000_00, box2FedWithheldCents: 180_000_00 },
  ],
  scheduleCOwner: "primary" as const,
  scheduleCNetProfitCents: -400_000_00,
  scheduleF: { raisedProductsSalesCents: 20_000_00, otherFarmExpensesCents: 0 },
  capitalLots: [
    {
      id: "f461-lot-1",
      source: "1099-b" as const,
      broker: "Broker",
      term: "long" as const,
      description: "Stock",
      dateAcquired: "2020-01-01",
      dateSold: "2025-06-01",
      proceedsCents: 30_000_00,
      costBasisCents: 10_000_00,
    },
  ],
  form1099Miscs: [{ id: "m1", payer: "Royalty Trust", box2RoyaltiesCents: 5_000_00 }],
  traderMtm: { hasSection475Election: true, adjustments: [{ description: "Futures MTM", proceedsCents: 0, costBasisCents: 10_000_00 }] },
} satisfies Omit<TaxReturnInputDraft, "taxYear">;

export const lateSupportingCases = {
  "special cases, form 2106, form 3903, schedule f, and schedule j": specialCasesAndFarmCase,
  "form 4684 casualties and thefts": form4684Case,
  "trader mark-to-market and qualified opportunity fund": traderMtmAndQofCase,
  "form 461 excess business loss": form461Case,
  "depreciation section 179, bonus, macrs, and real property": form4562DepreciationCase,
  "forms 8283, 8853, and 8915-F": form8283And8853And8915fCase,
} satisfies Record<string, Omit<TaxReturnInputDraft, "taxYear">>;
