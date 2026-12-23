import { sale } from "./form1040-witnesses.js";
import type { ScheduleVector } from "./schedule-vectors-a.js";

export const SCHEDULE_VECTORS_PART_B: ScheduleVector[] = [
  {
    label: "aptc-repay-amt-zero-credits",
    attach: ["f1040s2", "f1040s3", "f8839", "f8863", "f8962"],
    pin: (r) => r.federal.excessAptcRepaymentCents > 0 && r.federal.amtCents === 0 && r.federal.educationNonrefundableCreditCents > 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 62_000_49, box2FedWithheldCents: 6_000_00 }],
      form8962: { familySize: 1, region: "contiguous", annual: { enrollmentPremiumsCents: 3_000_51, slcspCents: 3_500_49, aptcCents: 12_000_50 } },
      form8863: {
        students: [
          { id: "s", creditType: "aotc", qualifiedExpensesCents: 2_500_75, meetsAotcEligibility: true },
          { id: "l", creditType: "llc", qualifiedExpensesCents: 1_200_33 },
        ],
      },
      adoptionCredit: { children: [{ id: "c", qualifiedExpensesCents: 20_000_50, specialNeedsFinalized: false, maxCreditShareCents: 8_000_49 }] },
    },
  },
  {
    label: "aptc-repay-amt-positive-credits",
    attach: ["f1040s2", "f1040s3", "f6251", "f8839", "f8863", "f8962"],
    pin: (r) => r.federal.excessAptcRepaymentCents > 0 && r.federal.amtCents > 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 160_000_49, box2FedWithheldCents: 30_000_00 }],
      isoBargainElementCents: 300_000_49,
      form8962: { familySize: 1, region: "contiguous", annual: { enrollmentPremiumsCents: 3_000_51, slcspCents: 3_500_49, aptcCents: 12_000_50 } },
      form8863: { students: [{ id: "s", creditType: "llc", qualifiedExpensesCents: 4_000_49 }] },
      adoptionCredit: { children: [{ id: "c", qualifiedExpensesCents: 20_000_50, specialNeedsFinalized: false, maxCreditShareCents: 8_000_49 }] },
    },
  },
  {
    label: "f2210-box-e-refundable-credits",
    attach: ["f1040s3", "f2210", "f8863", "f8962"],
    pin: (r) => r.federal.form2210?.boxETriggered === true && r.federal.netPremiumTaxCreditCents > 0 && r.federal.educationRefundableCreditCents > 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 78_000_49, box2FedWithheldCents: 0 }],
      form8962: { familySize: 1, region: "contiguous", annual: { enrollmentPremiumsCents: 7_000_51, slcspCents: 8_000_49, aptcCents: 0 } },
      form8863: { students: [{ id: "s", creditType: "aotc", qualifiedExpensesCents: 4_000_49, meetsAotcEligibility: true }] },
      form2210: { priorYearFilingStatus: "mfj", priorYearTaxCents: 100_00, priorYearAgiCents: 40_000_00, priorYearJointTaxAllocationRatio: 0.5 },
    },
  },
  {
    label: "net-ptc-eic-refundable-credits",
    attach: ["f1040s3", "f1040sei", "f8839", "f8863", "f8962"],
    pin: (r) => r.federal.netPremiumTaxCreditCents > 0 && r.federal.earnedIncomeCreditCents > 0 && r.federal.educationRefundableCreditCents > 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [
        { eicDetails: { firstName: "Ari", lastName: "Example", ssn: "000-00-0001",
          birthYear: 2017, relationship: "Child", monthsInUs: 12, qualifyingForEic: true, youngerChild: true } },
        { eicDetails: { firstName: "Rae", lastName: "Example", qualifyingForEic: false } },
        { eicDetails: { firstName: "Bea", lastName: "Example", ssn: "000-00-0002", birthYear: 2005,
          relationship: "Child", monthsInUs: 9, qualifyingForEic: true, youngerChild: false, studentUnder24: true } },
      ] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 19_000_49, box2FedWithheldCents: 500_00 }],
      earnedIncomeCredit: { qualifyingChildrenCount: 2, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
      form8962: { familySize: 2, region: "contiguous", months: [
        { enrollmentPremiumsCents: 750_51, slcspCents: 790_49, aptcCents: 90_50 },
        { enrollmentPremiumsCents: 805_49, slcspCents: 830_50, aptcCents: 115_49 },
      ] },
      form8863: { students: [{ id: "s", creditType: "aotc", qualifiedExpensesCents: 4_000_49, meetsAotcEligibility: true }] },
      adoptionCredit: { children: [{ id: "c", qualifiedExpensesCents: 30_000_50, specialNeedsFinalized: false, maxCreditShareCents: 9_000_51 }] },
    },
  },
  {
    label: "joint-spouse-ira-and-state-credit",
    attach: ["f8606", "f8606_spouse"],
    pin: (r) => (r.federal.spouseForm8606?.taxableConversionCents ?? 0) > 0
      && (r.federal.spouseForm8606?.taxableTraditionalIraDistributionsCents ?? 0) > 0
      && (r.federal.form8606?.remainingBasisCarryforwardCents ?? 0) !== r.federal.spouseForm8606?.remainingBasisCarryforwardCents
      && (r.stateReturns?.some((state) => state.otherStateTaxCreditCents > 0) ?? false),
    draft: {
      taxYear: 2025, filingStatus: "mfj", state: "NC",
      w2s: [
        { id: "w1", owner: "primary", employer: "A", state: "NC", box1WagesCents: 51_000_49,
          box2FedWithheldCents: 5_000_00, box16StateWagesCents: 51_000_49, box17StateWithheldCents: 3_300_33 },
        { id: "w2", owner: "spouse", employer: "B", state: "VA", box1WagesCents: 38_000_51,
          box2FedWithheldCents: 3_000_00, box16StateWagesCents: 38_000_51, box17StateWithheldCents: 1_900_33 },
      ],
      partYearStates: [{ state: "NC", residency: "full_year" },
        { state: "VA", residency: "nonresident", apportionmentRatio: 0.4 }],
      form8606: { nondeductibleBasisCents: 5_500_49, rothConversionCents: 6_000_50, yearEndTraditionalIraValueCents: 1_500_51 },
      spouseForm8606: { nondeductibleBasisCents: 3_500_51, priorBasisCents: 1_400_49, rothConversionCents: 9_500_49,
        traditionalIraDistributionsCents: 2_000_50, yearEndTraditionalIraValueCents: 17_000_51 },
    },
  },
  {
    label: "ssa1099-mfs-lived-apart-txf-lots",
    attach: ["f1040s3"],
    pin: (r) =>
      (r.federal.socialSecurityGrossCents ?? 0) > 0 &&
      (r.federal.socialSecurityTaxableCents ?? 0) > 0 &&
      r.federal.socialSecurityMfsLivedApart === true &&
      r.federal.scheduleD.allowableCapitalGainLossCents !== 0,
    draft: {
      taxYear: 2025, filingStatus: "mfs", mfsLivedApartAllYear: true, state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 32_000_49, box2FedWithheldCents: 2_500_00 }],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 24_000_50, box6FederalTaxWithheldCents: 2_400_49 }],
      form1099Ints: [{ id: "i1", payer: "TreasuryBank", box1InterestCents: 1_800_51, box3UsTreasuryInterestCents: 400_49, box4FedWithheldCents: 150_00 }],
      form1099Divs: [{ id: "d1", payer: "IndexFund", box1aOrdinaryDividendsCents: 2_200_50, box1bQualifiedDividendsCents: 1_600_49, box7ForeignTaxPaidCents: 80_00 }],
      capitalLots: [
        sale({ id: "lot-st", description: "ACME-ST", term: "short", covered: true, proceedsCents: 15_000_50, costBasisCents: 12_000_49 }),
        sale({ id: "lot-lt", description: "ACME-LT", term: "long", covered: true, proceedsCents: 25_000_49, costBasisCents: 19_000_50, washSaleDisallowedCents: 300_00 }),
      ],
    },
  },
  {
    label: "form-5695-energy-credits",
    attach: ["f1040s3", "f5695"],
    pin: (r) =>
      (r.federal.individualBreaks?.form5695?.partICreditCents ?? 0) > 0 &&
      (r.federal.individualBreaks?.form5695?.partIICreditCents ?? 0) > 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 95_000_49, box2FedWithheldCents: 14_000_00 }],
      form5695: {
        solarElectricCostCents: 12_000_51,
        insulationAndAirSealingCostCents: 2_500_49,
        heatPumpCostCents: 5_000_50,
      },
    },
  },
  {
    label: "form-8958-community-property",
    attach: ["f8958"],
    pin: (r) => r.federal.form8958?.isComplete === true && r.federal.form8958.allRowsBalanced === true,
    draft: {
      taxYear: 2025, filingStatus: "mfs", state: "TX",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", state: "TX", box1WagesCents: 55_000_00, box2FedWithheldCents: 9_000_00 }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 1_200_00 }],
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 110_000_00, taxpayerCents: 55_000_00, spouseCents: 55_000_00 },
        interest: { totalCents: 2_400_00, taxpayerCents: 1_200_00, spouseCents: 1_200_00 },
        taxesWithheld: { totalCents: 18_000_00, taxpayerCents: 9_000_00, spouseCents: 9_000_00 },
      },
    },
  },
  {
    label: "schedule-h-and-form-8615",
    attach: ["f1040s2", "f1040sh", "f8615"],
    pin: (r) => (r.federal.scheduleH?.totalTaxCents ?? 0) > 0 && r.federal.form8615?.applies === true,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "Job", box1WagesCents: 30_000_00, box2FedWithheldCents: 2_000_00 }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 20_000_00 }],
      form8615: { childSubjectToKiddieTax: true, parentFilingStatus: "mfj", parentTaxableIncomeCents: 100_000_00 },
      scheduleH: {
        cashWagesCents: 10_000_00,
        federalIncomeTaxWithheldCents: 500_00,
        socialSecurityMedicareWithheldCents: 1_530_00,
        futaWagesCents: 7_000_00,
        futaApplies: true,
        employees: [{ cashWagesCents: 10_000_00, futaWagesCents: 7_000_00, futaApplies: true }],
      },
    },
  },
  {
    label: "forms-4137-and-8919",
    attach: ["f1040s1", "f1040s2", "f1040sc", "f1040sse", "f4137", "f8919", "f8959", "f8960", "f8995"],
    pin: (r) =>
      (r.federal.form4137?.totalTaxCents ?? 0) > 0 &&
      (r.federal.form8919?.totalTaxCents ?? 0) > 0 &&
      r.federal.additionalMedicareTaxCents > 0 &&
      r.federal.seTaxCents > 0,
    draft: {
      taxYear: 2025, filingStatus: "mfj", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        {
          id: "w1", owner: "primary", employer: "Job", box1WagesCents: 190_000_00, box2FedWithheldCents: 40_000_00,
          box3SsWagesCents: 150_000_00, box7SocialSecurityTipsCents: 4_000_00,
          box5MedicareWagesCents: 194_000_00, box6MedicareWithheldCents: 2_813_00,
        },
        {
          id: "w2", owner: "spouse", employer: "Spouse Job", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00,
          box3SsWagesCents: 60_000_00, box5MedicareWagesCents: 60_000_00, box6MedicareWithheldCents: 870_00,
        },
      ],
      form1099Necs: [{ id: "nec1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 80_000_00 }],
      form4137: {
        employers: [
          { employerName: "Cafe", owner: "primary", cashTipsReceivedCents: 12_000_00, tipsReportedToEmployerCents: 9_000_00, tipsUnder20MonthlyCents: 300_00 },
          { employerName: "Bistro", owner: "spouse", cashTipsReceivedCents: 6_000_00, tipsReportedToEmployerCents: 2_000_00, tipsUnder20MonthlyCents: 100_00 },
        ],
      },
      form8919: {
        employers: [
          { employerName: "Firm H", owner: "primary", reasonCode: "H", totalWagesCents: 15_000_00 },
          { employerName: "Firm A", owner: "spouse", reasonCode: "A", totalWagesCents: 9_000_00 },
        ],
      },
    },
  },
  {
    label: "schedule-f-and-j",
    attach: ["f1040s1", "f1040s2", "f1040sf", "f1040sj", "f1040sse", "f8995"],
    pin: (r) =>
      (r.federal.scheduleF?.line34NetFarmProfitCents ?? 0) > 0 &&
      r.federal.scheduleJ?.applied === true &&
      r.federal.seTaxCents > 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Coop", box1WagesCents: 20_000_00, box2FedWithheldCents: 3_000_00 }],
      scheduleF: { raisedProductsSalesCents: 220_000_00, otherFarmExpensesCents: 40_000_00 },
      scheduleJ: {
        electedFarmIncomeCents: 120_000_00,
        baseYear1TaxableIncomeCents: 10_000_00,
        baseYear1TaxCents: 1_000_00,
        baseYear2TaxableIncomeCents: 12_000_00,
        baseYear2TaxCents: 1_220_00,
        baseYear3TaxableIncomeCents: 15_000_00,
        baseYear3TaxCents: 1_568_00,
      },
    },
  },
  {
    label: "irc-1341-credit",
    attach: ["f1040s3"],
    pin: (r) => (r.federal.irc1341?.schedule3Line13zCreditCents ?? 0) === 7_000_00,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 35_000_00 }],
      irc1341Repayment: { repaidAmountCents: 20_000_00, priorYearTaxReductionCents: 7_000_00 },
    },
  },
  {
    label: "irc-1341-with-excess-ss",
    attach: ["f1040s3"],
    pin: (r) => (r.federal.irc1341?.schedule3Line13zCreditCents ?? 0) === 7_000_00 && r.federal.excessSocialSecurityCreditCents > 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        {
          id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 18_000_00,
          box3SsWagesCents: 100_000_00, socialSecurityTaxWithheldCents: 6_200_00, box5MedicareWagesCents: 100_000_00, box6MedicareWithheldCents: 1_450_00,
        },
        {
          id: "w2", owner: "primary", employer: "Beta", box1WagesCents: 95_000_00, box2FedWithheldCents: 17_000_00,
          box3SsWagesCents: 95_000_00, socialSecurityTaxWithheldCents: 5_890_00, box5MedicareWagesCents: 95_000_00, box6MedicareWithheldCents: 1_377_50,
        },
      ],
      irc1341Repayment: { repaidAmountCents: 20_000_00, priorYearTaxReductionCents: 7_000_00 },
    },
  },
  {
    label: "form-2106-and-3903",
    attach: ["f1040s1", "f2106", "f3903"],
    pin: (r) =>
      (r.federal.form2106?.schedule1Line12Cents ?? 0) > 0 &&
      (r.federal.form3903?.schedule1Line14Cents ?? 0) > 0 &&
      (r.federal.legalFeeAdjustments?.schedule1Line24hCents ?? 0) > 0 &&
      (r.federal.legalFeeAdjustments?.schedule1Line24iCents ?? 0) > 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "USAF Reserve", box1WagesCents: 95_000_00, box2FedWithheldCents: 15_000_00 }],
      form2106: {
        category: "reservist",
        occupation: "Armed Forces Reservist",
        travelExpensesCents: 2_400_00,
        mealsExpensesCents: 600_00,
        reservistMilesFromHome: 180,
      },
      form3903: {
        activeDutyMilitaryOrder: true,
        householdGoodsCents: 3_200_00,
        travelAndLodgingCents: 1_100_00,
        employerReimbursementsCents: 500_00,
      },
      legalFeeAdjustments: {
        discriminationLegalFeesCents: 4_000_00,
        discriminationTaxableAwardCents: 12_000_00,
        whistleblowerLegalFeesCents: 1_500_00,
        whistleblowerTaxableAwardCents: 5_000_00,
      },
    },
  },
  {
    label: "form-4684-and-4797",
    attach: ["f1040s1", "f1040sa", "f4684", "f4797"],
    pin: (r) =>
      (r.federal.form4684?.scheduleALine15CasualtyLossCents ?? 0) > 0 &&
      (r.federal.form4684?.sectionBScheduleALine16LossCents ?? 0) > 0 &&
      (r.federal.form4684?.sectionBLine38aNetLongTermBusinessCents ?? 0) !== 0 &&
      r.federal.form4797OrdinaryLossCents !== 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 110_000_00, box2FedWithheldCents: 20_000_00 }],
      scheduleA: { stateAndLocalTaxesCents: 10_000_00, mortgageInterestCents: 12_000_00 },
      section1244: { losses: [{ description: "Seed Startup Inc", costBasisCents: 15_000_00, proceedsCents: 0, term: "long" }] },
      form4684: {
        sectionAEvents: [
          {
            description: "Federal Flood Event",
            disasterDate: "2025-06-15",
            femaDisasterCode: "DR-4810-TX",
            federallyDeclaredDisaster: true,
            isQualifiedDisasterLoss: false,
            properties: [
              {
                description: "Primary Residence",
                dateAcquired: "2019-04-01",
                costOrAdjustedBasisCents: 300_000_00,
                insuranceOrReimbursementCents: 10_000_00,
                fmvBeforeCents: 320_000_00,
                fmvAfterCents: 280_000_00,
              },
            ],
          },
        ],
        sectionBEvents: [
          {
            description: "Fraudulent Investment Scheme",
            dateAcquired: "2023-03-01",
            discoveryYear: 2025,
            costOrAdjustedBasisCents: 12_000_00,
            insuranceOrReimbursementCents: 2_000_00,
            fmvBeforeCents: 12_000_00,
            fmvAfterCents: 0,
            isTotalLossOrTheft: true,
            holdingPeriod: "long",
            propertyCategory: "income_producing",
            profitMotivated: true,
          },
          {
            description: "Business Equipment Storm Damage",
            dateAcquired: "2022-01-15",
            discoveryYear: 2025,
            costOrAdjustedBasisCents: 9_000_00,
            insuranceOrReimbursementCents: 1_000_00,
            fmvBeforeCents: 9_000_00,
            fmvAfterCents: 0,
            isTotalLossOrTheft: true,
            holdingPeriod: "long",
            propertyCategory: "business",
            profitMotivated: true,
          },
        ],
      },
    },
  },
  {
    label: "form-8997-and-4797-mtm",
    attach: ["f1040s1", "f4797", "f8997"],
    pin: (r) =>
      r.federal.opportunityZones !== undefined &&
      r.federal.opportunityZones.totalDeferredGainCents > 0 &&
      (r.federal.opportunityZones.totalInclusionLongTermCents > 0) &&
      r.federal.form4797OrdinaryLossCents !== 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 150_000_00, box2FedWithheldCents: 28_000_00 }],
      traderMtm: {
        hasSection475Election: true,
        electionDate: "2025-01-01",
        adjustments: [
          { description: "MTM SYM1", dateAcquired: "2025-01-10", dateSold: "2025-02-15", proceedsCents: 10_000_00, costBasisCents: 12_000_00 },
          { description: "Year-end MTM SYM2", dateAcquired: "2025-11-01", dateSold: "2025-12-31", proceedsCents: 9_000_00, costBasisCents: 7_500_00 },
        ],
      },
      opportunityZones: {
        beginningHoldings: [{ qofEin: "84-7654321", dateAcquired: "2023-02-01", description: "Midwest QOF LP", shortTermDeferredGainCents: 5_000_00, longTermDeferredGainCents: 40_000_00 }],
        currentYearDeferrals: [{ qofEin: "84-1234567", dateAcquired: "2025-06-01", description: "Coastal QOF LP", shortTermDeferredGainCents: 0, longTermDeferredGainCents: 100_000_00 }],
        inclusionEvents: [{ qofEin: "84-7654321", dateAcquired: "2023-02-01", description: "Midwest QOF LP", shortTermDeferredGainCents: 1_000_00, longTermDeferredGainCents: 4_000_00 }],
        endingHoldings: [],
      },
    },
  },
  {
    label: "form-8283-8853-8915f",
    attach: ["f1040s1", "f1040sa", "f8283", "f8853", "f8915f"],
    pin: (r) =>
      r.federal.deductionUsed === "itemized" &&
      (r.federal.scheduleA?.charitableNonCashDeductibleCents ?? 0) > 50_000 &&
      (r.federal.individualBreaks?.acceleratedDeathBenefits?.grossBenefitsReceivedCents ?? 0) > 0 &&
      (r.federal.form5329?.totalDisasterDistributionCents ?? 0) > 0,
    draft: {
      taxYear: 2025, filingStatus: "single", state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 120_000_00, box2FedWithheldCents: 24_000_00 }],
      scheduleA: {
        stateAndLocalTaxesCents: 10_000_00,
        mortgageInterestCents: 12_000_00,
        charitableNonCashCents: 2_400_00,
        conservationEasement: { fairMarketValueCents: 12_000_00, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 },
      },
      acceleratedDeathBenefits: {
        grossBenefitsReceivedCents: 50_000_00,
        illnessStatus: "chronically_ill",
        qualifiedLongTermCareCostsCents: 35_000_00,
        reimbursementsCents: 2_000_00,
        certifiedDays: 100,
        isPerDiem: true,
        viaticalSettlementProviderLicensed: true,
        form1099LtcReceived: true,
      },
      form1099Rs: [
        {
          id: "r-dis-1",
          payer: "Employer 401k",
          box1GrossDistributionCents: 18_000_00,
          box2aTaxableAmountCents: 18_000_00,
          box7DistributionCode: "1",
          iraSepSimple: false,
          qualifiedDisasterRecoveryDistribution: true,
          disasterId: "DR-4827-NC",
        },
      ],
    },
  },
];

