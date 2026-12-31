import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { CORE_IRS_FORM_KEYS, OFFICIAL_IRS_FORM_TEMPLATE_KEYS } from "../../src/export/acroform-manifest.js";
import {
  type FormFieldValues,
  mapForm1040Fields,
  mapForm1116Fields,
  mapForm2210Fields,
  mapForm2441Fields,
  mapForm4137Fields,
  mapForm4562Fields,
  mapForm4952Fields,
  mapForm5329Fields,
  mapForm5695Fields,
  mapForm6251Fields,
  mapForm6252Fields,
  mapForm7206Fields,
  mapForm8396Fields,
  mapForm8582Fields,
  mapForm8606Fields,
  mapForm8801Fields,
  mapForm8815Fields,
  mapForm8824Fields,
  mapForm8829Fields,
  mapForm8839Fields,
  mapForm8863Fields,
  mapForm8880Fields,
  mapForm8889Fields,
  mapForm8919Fields,
  mapForm8949Sheets,
  mapForm8958Fields,
  mapForm8959Fields,
  mapForm8960Fields,
  mapForm8962Fields,
  mapForm8995AFields,
  mapForm8995Fields,
  mapSchedule1AFields,
  mapSchedule1Fields,
  mapSchedule2Fields,
  mapSchedule3Fields,
  mapSchedule8812Fields,
  mapScheduleAFields,
  mapScheduleBFields,
  mapScheduleCFields,
  mapScheduleDFields,
  mapScheduleEFields,
  mapScheduleEicFields,
  mapScheduleRFields,
  mapScheduleSeFields,
  mapSpouseForm8606Fields,
} from "../../src/export/federal/irs-field-maps.js";
import { SUPPORTING_FORMS, supportingTemplateKey } from "../../src/export/federal/supporting-forms.js";
import type { SupportingFormFields } from "../../src/export/federal/supporting-kit.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import * as deferralCases from "../helpers/acroform-deferral-case.js";
import { form2555Cases } from "../helpers/form-2555-cases.js";

const templates = ["public/forms/2025", "assets/forms/2025"].find((directory) => existsSync(directory));
const templatesRequired = process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1";
function templateDirectory(): string {
  if (templates !== undefined) return templates;
  throw new Error("CI requires the 2025 IRS form templates, but neither public/forms/2025 nor assets/forms/2025 exists.");
}
const wages = (id: string, box1WagesCents: number, box2FedWithheldCents = 0) => ({
  id,
  owner: "primary" as const,
  employer: id,
  box1WagesCents,
  box2FedWithheldCents,
});
const child = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" } as const;
const childCredits = { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false } as const;
const businesses = Array.from({ length: 7 }, (_, index) => ({
  name: `Property ${index + 1}`,
  currentIncomeOrLossCents: -2_000_00,
  priorSuspendedLossCents: 500_00,
}));
const lots = (["short", "long"] as const).flatMap((term) =>
  (
    [
      { source: "1099-b", covered: true, reportedOn1099B: true },
      { source: "1099-b", covered: false, reportedOn1099B: true },
      { source: "1099-b", covered: false, reportedOn1099B: false },
      { source: "crypto", covered: false, reportedOn1099B: false },
    ] as const
  ).flatMap((group, index) =>
    Array.from({ length: index === 0 ? 12 : 1 }, (_, row) => ({
      ...group,
      id: `${term}-${index}-${row}`,
      term,
      broker: "Example Brokerage",
      description: `Example lot ${row + 1}`,
      dateAcquired: term === "short" ? "2025-01-15" : "2023-01-15",
      dateSold: "2025-08-01",
      proceedsCents: 3_000_00,
      costBasisCents: 2_000_00,
      adjustmentCents: 50_00,
      adjustmentCode: "O" as const,
    })),
  ),
) satisfies TaxReturnInputDraft["capitalLots"];
const cases = {
  "net investment income adjustments": {
    w2s: [wages("Example Employer", 22_000_000)],
    realEstateProfessional: true,
    passiveActivities: [{ currentIncomeOrLossCents: 1_000_000, materialParticipation: true, niitRealEstateSafeHarbor: true }],
    form1099Miscs: [{ id: "substitute-payments", payer: "Example Brokerage", box8SubstitutePaymentsCents: 100_000 }],
  },
  "joint wages, trading, and itemized deductions": {
    filingStatus: "mfj",
    w2s: [
      {
        ...wages("Example Job A", 180_000_00, 18_000_00),
        box3SsWagesCents: 176_100_00,
        socialSecurityTaxWithheldCents: 10_918_20,
        box5MedicareWagesCents: 180_000_00,
        box6MedicareWithheldCents: 2_610_00,
      },
      {
        ...wages("Example Job B", 105_000_00, 10_000_00),
        box3SsWagesCents: 105_000_00,
        socialSecurityTaxWithheldCents: 6_510_00,
        box5MedicareWagesCents: 105_000_00,
        box6MedicareWithheldCents: 1_522_50,
      },
      {
        ...wages("Example Job C", 65_000_00, 7_000_00),
        owner: "spouse",
        box5MedicareWagesCents: 65_000_00,
        box6MedicareWithheldCents: 942_50,
      },
    ],
    form1099Ints: Array.from({ length: 15 }, (_, index) => ({
      id: `int-${index}`,
      payer: `Example Bank ${index}`,
      box1InterestCents: 125_00,
      box8TaxExemptInterestCents: 50_00,
      box2EarlyWithdrawalPenaltyCents: index === 0 ? 40_00 : 0,
    })),
    form1099Divs: Array.from({ length: 16 }, (_, index) => ({
      id: `div-${index}`,
      payer: `Example Fund ${index}`,
      box1aOrdinaryDividendsCents: 1_000_00,
      box1bQualifiedDividendsCents: 500_00,
      box2aCapitalGainDistCents: 200_00,
      box7ForeignTaxPaidCents: 150_00,
      foreignPassiveIncomeCents: 700_00,
    })),
    capitalLots: lots,
    form4797Section1231GainCents: 500_00,
    k1ShortTermCapitalGainCents: 300_00,
    k1LongTermCapitalGainCents: 400_00,
    priorShortTermLossCarryforwardCents: 200_00,
    priorLongTermLossCarryforwardCents: 250_00,
    scheduleCNetProfitCents: 19_000_00,
    scheduleCOwner: "spouse",
    scheduleEOrdinaryIncomeCents: 4_000_00,
    adjustmentsToIncomeCents: 700_00,
    priorForeignTaxCreditCarryforwardCents: 60_00,
    isoBargainElementCents: 270_000_00,
    privateActivityBondInterestCents: 8_000_00,
    scheduleA: {
      medicalExpensesCents: 50_000_00,
      stateAndLocalTaxesCents: 16_000_00,
      mortgageInterestCents: 9_000_00,
      mortgageAverageBalanceCents: 220_000_00,
      charitableCashCents: 5_000_00,
      charitableNonCashCents: 700_00,
      otherItemizedCents: 300_00,
    },
    obbbDeductions: {
      qualifiedTipsCents: 9_000_00,
      qualifiedOvertimeCents: 8_000_00,
      qualifiedAutoLoanInterestCents: 5_000_00,
      primaryAge65OrOlder: true,
      spouseAge65OrOlder: true,
    },
  },
  "IRA basis and health savings accounts for both spouses": {
    filingStatus: "mfj",
    w2s: [
      { ...wages("Example Job A", 90_000_00, 14_000_00), box12: [{ code: "W", amountCents: 2_000_00 }] },
      { ...wages("Example Job B", 65_000_00, 10_000_00), owner: "spouse", box12: [{ code: "W", amountCents: 3_500_00 }] },
    ],
    form8606: deferralCases.iraFixture,
    spouseForm8606: deferralCases.iraFixture,
    form1099Rs: [
      {
        id: "pension",
        payer: "Pension",
        box1GrossDistributionCents: 4_000_00,
        box2aTaxableAmountCents: 2_500_00,
        box7DistributionCode: "1",
      },
      {
        id: "ira",
        payer: "IRA",
        box1GrossDistributionCents: 4_000_00,
        box7DistributionCode: "1",
        iraSepSimple: true,
        earlyDistributionException: true,
      },
      {
        id: "spouse-ira",
        payer: "Spouse IRA",
        owner: "spouse",
        box1GrossDistributionCents: 4_000_00,
        box7DistributionCode: "1",
        iraSepSimple: true,
      },
    ],
    hsa: {
      coverage: "self",
      directContributionsCents: 4_000_00,
      priorYearExcessHsaCents: 2_000_00,
      yearEndAccountValueCents: 9_000_00,
      lastMonthRuleFailureCents: 500_00,
      qhfdFailureCents: 200_00,
      spouseCoverage: "self",
      spouseDirectContributionsCents: 800_00,
      spouseAge55OrOlder: true,
    },
    form1099SAs: [
      { box1GrossDistributionCents: 1_400_00, qualifiedMedicalExpensesCents: 500_00, rolloverCents: 100_00 },
      { owner: "spouse", box1GrossDistributionCents: 900_00, qualifiedMedicalExpensesCents: 400_00, additionalTaxException: true },
    ],
  },
  "dependent care, refundable child credit, and capital loss": {
    filingStatus: "mfs",
    w2s: [{ ...wages("Example Job", 27_000_00, 1_000_00), box10DependentCareBenefitsCents: 3_000_00 }],
    dependentCareMfsException: true,
    dependentCareQualifyingPersons: 2,
    dependentCareExpensesCents: 5_000_00,
    capitalLots: [{ ...lots[0]!, proceedsCents: 100_00, costBasisCents: 1_000_00 }],
    federalDependentCredits: { ...childCredits, dependents: [child, child, child, child, { ...child, qualifyingChildUnder17: false }] },
  },
  "refundable child credits and more than four dependents": {
    w2s: [wages("Example Job", 51_000_00, 11_000_00)],
    form2210: { priorYearTaxCents: 2_000_00 },
    form1099Rs: [
      {
        id: "roth",
        payer: "Example Custodian",
        owner: "primary",
        iraSepSimple: true,
        box1GrossDistributionCents: 800_00,
        box2aTaxableAmountCents: 0,
        box7DistributionCode: "Q",
      },
    ],
    federalDependentCredits: { ...childCredits, dependents: [child, child, child, child, { ...child, qualifyingChildUnder17: false }] },
  },
  "child credit with earnings below the refundability floor": deferralCases.childCreditBelowFloorCase,
  "dependent care benefits limited to qualifying expenses": {
    filingStatus: "mfj",
    w2s: [wages("Example Job A", 70_000_00), { ...wages("Example Job B", 25_000_00), owner: "spouse" }],
    employerDependentCareBenefitsCents: 5_000_00,
    dependentCareExpensesCents: 6_500_00,
    dependentCareSpouseStudentOrDisabledMonths: 1,
    dependentCareQualifyingPersons: 2,
  },
  "passive rentals and other activities in the phaseout range": {
    filingStatus: "single",
    w2s: [wages("Example Job", 130_000_00, 18_000_00)],
    passiveActivities: [
      ...businesses.map((row) => ({ ...row, activeRentalParticipation: true })),
      ...businesses.map((row) => ({ ...row, name: `${row.name} partnership` })),
      { name: "Profitable rental", currentIncomeOrLossCents: 1_000_00, activeRentalParticipation: true },
      { name: "Profitable partnership", currentIncomeOrLossCents: 500_00 },
    ],
  },
  "annualized installments with late estimated payments": {
    filingStatus: "mfj",
    w2s: [wages("Example Job", 140_000_00, 8_000_00)],
    scheduleCNetProfitCents: 40_000_00,
    form2210: {
      priorYearTaxCents: 30_000_00,
      priorYearAgiCents: 170_000_00,
      quarterlyEstimatedPaymentsCents: [0, 0, 5_000_00, 12_000_00],
      quarterlyWithholdingCents: [2_000_00, 2_000_00, 2_000_00, 2_000_00],
      annualizedTaxCents: [4_000_00, 8_000_00, 18_000_00, 28_000_00],
      penaltyTiming: {
        installmentDueDates: ["2025-04-15", "2025-06-16", "2025-09-15", "2026-01-15"],
        estimatedPayments: [{ date: "2025-09-15", amountCents: 5_000_00 }],
        ratePeriods: [{ startDate: "2025-04-01", annualRateBasisPoints: 700 }],
        asOfDate: "2026-04-15",
      },
    },
  },
  "prior-year AMT credit and ordinary business loss": {
    filingStatus: "single",
    w2s: [wages("Example Job", 110_000_00, 25_000_00)],
    form4797Section1231GainCents: -1_500_00,
    priorYearAmtCreditCents: 2_000_00,
    form1099Miscs: [{ id: "prize", payer: "Example Sponsor", box3OtherIncomeCents: 850_00 }],
  },
  "MFS lived apart with Social Security benefits": deferralCases.mfsLivedApartCase,
  "EIC, education credits, and Marketplace PTC": {
    filingStatus: "single",
    w2s: [wages("Example Job", 32_000_00, 2_500_00)],
    earnedIncomeCredit: { qualifyingChildrenCount: 2 },
    federalDependentCredits: {
      ...childCredits,
      dependents: [
        {
          ...child,
          eicDetails: {
            qualifyingForEic: true,
            firstName: "Avery",
            lastName: "Rivera",
            ssn: "900-11-2233",
            birthYear: 2016,
            relationship: "Daughter",
            monthsInUs: 12,
            youngerChild: true,
          },
        },
        {
          ...child,
          qualifyingChildUnder17: false,
          eicDetails: {
            qualifyingForEic: true,
            firstName: "Riley",
            lastName: "Rivera",
            ssn: "900-11-2244",
            birthYear: 2004,
            relationship: "Son",
            monthsInUs: 12,
            youngerChild: false,
            studentUnder24: false,
            disabled: true,
          },
        },
      ],
    },
    form8863: {
      students: [
        {
          id: "student-aotc",
          creditType: "aotc",
          qualifiedExpensesCents: 400_000,
          meetsAotcEligibility: true,
          details: {
            name: "Riley Rivera",
            ssn: "900-11-2244",
            institution: "State University",
            address: "100 Campus Way, Raleigh, NC 27607",
            ein: "56-6000756",
            noSecondInstitution: true,
            received1098T: true,
            prior1098TBox7: false,
            fourPriorYears: false,
            halfTime: true,
            completedFourYears: false,
            felony: false,
          },
        },
        { id: "student-llc", creditType: "llc", qualifiedExpensesCents: 250_000, meetsAotcEligibility: false },
      ],
    },
    form8962: {
      familySize: 3,
      region: "contiguous",
      annual: { enrollmentPremiumsCents: 840_000, slcspCents: 900_000, aptcCents: 300_000 },
    },
  },
  "self-employed health insurance, home office, and savers credit": {
    w2s: [wages("Example Low-Wage Job", 20_000_00, 1_500_00)],
    scheduleCNetProfitCents: 12_000_00,
    homeOffice: { squareFeet: 150 },
    seHealthInsurance: { premiumsPaidCents: 4_000_00 },
    saversCredit: { primary: { contributionsCents: 2_000_00, distributionsCents: 0 } },
    scheduleEOrdinaryIncomeCents: 5_000_00,
  },
  "investment interest and regular home office": {
    w2s: [wages("Example Tech Co", 120_000_00, 22_000_00)],
    form1099Ints: [{ id: "int-4952", payer: "Treasury Bank", box1InterestCents: 4_000_00 }],
    form1099Divs: [{ id: "div-4952", payer: "Index Fund", box1aOrdinaryDividendsCents: 3_000_00, box1bQualifiedDividendsCents: 2_000_00 }],
    capitalLots: [
      {
        id: "lot-4952-st",
        broker: "Brokerage",
        description: "SHORT TERM ETF",
        source: "1099-b",
        term: "short",
        covered: true,
        proceedsCents: 12_000_00,
        costBasisCents: 10_000_00,
      },
      {
        id: "lot-4952-lt",
        broker: "Brokerage",
        description: "LONG TERM ETF",
        source: "1099-b",
        term: "long",
        covered: true,
        proceedsCents: 15_000_00,
        costBasisCents: 10_000_00,
      },
    ],
    scheduleA: {
      investmentInterest: {
        expensesCents: 9_000_00,
        carryforwardCents: 1_500_00,
        electionCents: 1_000_00,
        investmentExpensesCents: 500_00,
      },
    },
    scheduleCNetProfitCents: 8_000_00,
    homeOffice: {
      method: "regular",
      squareFeet: 250,
      totalHomeSquareFeet: 2000,
      directMortgageInterestCents: 500_00,
      indirectMortgageInterestCents: 12_000_00,
      indirectRealEstateTaxesCents: 4_000_00,
      directRepairsCents: 400_00,
      indirectInsuranceCents: 2_000_00,
      indirectUtilitiesCents: 3_200_00,
      priorYearOperatingCarryoverCents: 600_00,
      homeBasisOrFmvCents: 400_000_00,
      landValueCents: 80_000_00,
      depreciationPercent: 2.564,
    },
  },
  "installment sale, like-kind exchange, savings bonds, mortgage credit, and adoption credit": deferralCases.deferralAndCreditsCase,
  "savings bonds in phaseout range": deferralCases.form8815PhaseoutCase,
  "itemized schedule c, itemized schedule e, k1 part ii, and form 8801": deferralCases.businessK1And8801Case,
  "schedule r elderly credit": deferralCases.scheduleRCase,
  "above-threshold QBI phase-in": deferralCases.qbiAboveThresholdCase,
  "community property form 8958": deferralCases.form8958Case,
  "form 5695 residential energy credits": deferralCases.form5695Case,
  ...deferralCases.scheduleHAnd8615Cases,
  "unreported tips and uncollected wages for both spouses": deferralCases.form4137And8919Case,
  "section 1256 contracts and canceled debt insolvency": deferralCases.form6781And982Case,
  ...deferralCases.lateSupportingCases,
  ...form2555Cases,
} satisfies Record<string, Omit<TaxReturnInputDraft, "taxYear">>;
function withCopies(values: SupportingFormFields): FormFieldValues[] {
  return [values, ...(values.extraCopies ?? []).map((copy) => copy.values)];
}
type FieldMapper = (input: TaxReturnInput, result: TaxCalculationResult) => FormFieldValues[];
type Contract = [template: string, mapper: FieldMapper, minimumTextFields: number, minimumCheckboxes?: number];
const contracts: Contract[] = [
  ["f1040", (input, result) => [mapForm1040Fields(input, result)], 43, 17],
  ["f1040sa", (input, result) => withCopies(mapScheduleAFields(input, result)), 16],
  ["f1040sb", (input, result) => [mapScheduleBFields(input, result)], 61],
  ["f1040sd", (input, result) => [mapScheduleDFields(input, result)], 34, 5],
  ["f1040s1", (input, result) => withCopies(mapSchedule1Fields(input, result)), 15],
  ["f1040s1a", (input, result) => withCopies(mapSchedule1AFields(input, result)), 37],
  ["f1040s2", (input, result) => withCopies(mapSchedule2Fields(input, result)), 9],
  ["f1040s3", (input, result) => withCopies(mapSchedule3Fields(input, result)), 7],
  ["f1040s8", (_input, { federal }) => [mapSchedule8812Fields(federal)], 26, 6],
  [
    "f8949",
    (input, result) =>
      mapForm8949Sheets(input, result).sheets.flatMap(({ part1, part2 }) => [
        ...(part1 ? [part1.fields] : []),
        ...(part2 ? [part2.fields] : []),
      ]),
    184,
    8,
  ],
  ["f8606", (input, result) => withCopies(mapForm8606Fields(input, result)), 19],
  ["f8606 (spouse)", (input, result) => withCopies(mapSpouseForm8606Fields(input, result)), 19],
  ["f8889", (input, result) => withCopies(mapForm8889Fields(input, result)), 22, 3],
  ["f8958", (input, result) => withCopies(mapForm8958Fields(input, result)), 52],
  ["f8959", (input, result) => withCopies(mapForm8959Fields(input, result)), 17],
  ["f8960", (input, result) => withCopies(mapForm8960Fields(input, result)), 16],
  ["f2210", (input, result) => withCopies(mapForm2210Fields(input, result)), 74, 5],
  ["f2441", (input, result) => withCopies(mapForm2441Fields(input, result)), 26, 3],
  ["f5329", (input, result) => withCopies(mapForm5329Fields(input, result)), 12],
  ["f5695", (input, result) => withCopies(mapForm5695Fields(input, result)), 45, 10],
  ["f6251", (input, result) => withCopies(mapForm6251Fields(input, result)), 41],
  ["f8582", (input, result) => withCopies(mapForm8582Fields(input, result)), 67],
  ["f1116", (input, result) => withCopies(mapForm1116Fields(input, result)), 39, 3],
  ["f1040sei", (input, result) => withCopies(mapScheduleEicFields(input, result)), 14, 2],
  ["f8863", (input, result) => withCopies(mapForm8863Fields(input, result)), 34, 6],
  ["f8962", (input, result) => withCopies(mapForm8962Fields(input, result)), 18, 3],
  ["f1040sc", (input, result) => withCopies(mapScheduleCFields(input, result)), 40, 4],
  ["f1040sse", (input, result) => withCopies(mapScheduleSeFields(input, result)), 10],
  ["f1040se", (input, result) => withCopies(mapScheduleEFields(input, result)), 40, 2],
  ["f1040sr", (input, result) => withCopies(mapScheduleRFields(input, result)), 12, 1],
  ["f8801", (input, result) => withCopies(mapForm8801Fields(input, result)), 7],
  ["f8995", (input, result) => withCopies(mapForm8995Fields(input, result)), 10],
  ["f8995a", (input, result) => withCopies(mapForm8995AFields(input, result)), 45],
  ["f4562", (input, result) => withCopies(mapForm4562Fields(input, result)), 25],
  ["f461", (input, result) => withCopies(SUPPORTING_FORMS.f461.map(input, result)), 12],
  ["f8880", (input, result) => withCopies(mapForm8880Fields(input, result)), 10],
  ["f7206", (input, result) => withCopies(mapForm7206Fields(input, result)), 9],
  ["f4952", (input, result) => withCopies(mapForm4952Fields(input, result)), 14],
  ["f6252", (input, result) => withCopies(mapForm6252Fields(input, result)), 18, 2],
  ["f8815", (input, result) => withCopies(mapForm8815Fields(input, result)), 13],
  ["f8824", (input, result) => withCopies(mapForm8824Fields(input, result)), 10, 1],
  ["f8396", (input, result) => withCopies(mapForm8396Fields(input, result)), 12],
  ["f8839", (input, result) => withCopies(mapForm8839Fields(input, result)), 20, 2],
  ["f8829", (input, result) => withCopies(mapForm8829Fields(input, result)), 28],
  ["f1040sh", (input, result) => withCopies(SUPPORTING_FORMS.f1040sh.map(input, result)), 16, 3],
  ["f8615", (input, result) => withCopies(SUPPORTING_FORMS.f8615.map(input, result)), 19, 1],
  ["f4137", (input, result) => withCopies(mapForm4137Fields(input, result)), 17],
  ["f8919", (input, result) => withCopies(mapForm8919Fields(input, result)), 13, 1],
  ["f6781", (input, result) => withCopies(SUPPORTING_FORMS.f6781.map(input, result)), 12, 3],
  ["f982", (input, result) => withCopies(SUPPORTING_FORMS.f982.map(input, result)), 3, 1],
  ["f2106", (input, result) => withCopies(SUPPORTING_FORMS.f2106.map(input, result)), 14],
  ["f2555", (input, result) => withCopies(SUPPORTING_FORMS.f2555.map(input, result)), 27, 3],
  ["f3903", (input, result) => withCopies(SUPPORTING_FORMS.f3903.map(input, result)), 5, 2],
  ["f1040sf", (input, result) => withCopies(SUPPORTING_FORMS.f1040sf.map(input, result)), 15, 2],
  ["f1040sj", (input, result) => withCopies(SUPPORTING_FORMS.f1040sj.map(input, result)), 23],
  ["f4684", (input, result) => withCopies(SUPPORTING_FORMS.f4684.map(input, result)), 15, 1],
  ["f4797", (input, result) => withCopies(SUPPORTING_FORMS.f4797.map(input, result)), 8],
  ["f8997", (input, result) => withCopies(SUPPORTING_FORMS.f8997.map(input, result)), 10],
  ["f8283", (input, result) => withCopies(SUPPORTING_FORMS.f8283.map(input, result)), 7, 1],
  ["f8853", (input, result) => withCopies(SUPPORTING_FORMS.f8853.map(input, result)), 8, 2],
  ["f8915f", (input, result) => withCopies(SUPPORTING_FORMS.f8915f.map(input, result)), 10, 4],
];
describe("IRS form template manifest completeness", () => {
  it("matches every core and supporting form template key and every AcroForm contract", () => {
    const supportingKeys = Object.keys(SUPPORTING_FORMS).map((key) => supportingTemplateKey(key as keyof typeof SUPPORTING_FORMS));
    const expectedFromCode = new Set<string>([...CORE_IRS_FORM_KEYS, ...supportingKeys]);
    const manifestKeys = new Set<string>(OFFICIAL_IRS_FORM_TEMPLATE_KEYS);
    expect([...manifestKeys].sort()).toEqual([...expectedFromCode].sort());
    const contractTemplates = new Set(contracts.map(([template]) => (template === "f8606 (spouse)" ? "f8606" : template)));
    expect([...contractTemplates].sort()).toEqual([...manifestKeys].sort());
  });
});
describe.skipIf(templates === undefined && !templatesRequired)("2025 IRS AcroForm field contracts", () => {
  const returns = Object.entries(cases).map(([name, draft]) => {
    const input = TaxReturnInputSchema.parse({
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      ...draft,
      taxYear: 2025,
    });
    return { name, input, result: calculateReturn(input) };
  });
  it.each(contracts)(
    "%s maps only to existing fields of the correct widget type",
    async (form, map, minimumTextFields, minimumCheckboxes = 0) => {
      const filename = form === "f8606 (spouse)" ? "f8606" : form;
      const pdf = await PDFDocument.load(await readFile(join(templateDirectory(), `${filename}.pdf`)), { parseSpeed: ParseSpeeds.Fastest });
      const titleRe =
        filename === "f8958"
          ? /^Form 8958 \(Rev\. November 2023\)/
          : filename === "f982"
            ? /^Form 982 \(Rev\. March 2018\)/
            : filename === "f8283"
              ? /^Form 8283 \(Rev\. December 2025\)/
              : filename === "f8915f"
                ? /^Form 8915-F \(Rev\. December 2025\)/
                : /^2025\b/;
      expect(pdf.getTitle()).toMatch(titleRe);
      const formFields = pdf.getForm().getFields();
      const fields = new Map(formFields.map((field) => [field.getName(), field]));
      const textNames = new Set<string>();
      const checkboxNames = new Set<string>();
      const mismatches: string[] = [];
      for (const { name, input, result } of returns) {
        for (const values of map(input, result)) {
          for (const field of Object.keys(values.text)) {
            textNames.add(field);
            if (!(fields.get(field) instanceof PDFTextField)) mismatches.push(`${name}: expected PDFTextField for ${field}`);
          }
          for (const field of Object.keys(values.checkboxes)) {
            checkboxNames.add(field);
            if (!(fields.get(field) instanceof PDFCheckBox)) mismatches.push(`${name}: expected PDFCheckBox for ${field}`);
          }
        }
      }
      expect(mismatches).toEqual([]);
      expect(textNames.size, "Distinct text fields exercised by the synthetic returns").toBeGreaterThanOrEqual(minimumTextFields);
      expect(checkboxNames.size, "Distinct checkboxes exercised by the synthetic returns").toBeGreaterThanOrEqual(minimumCheckboxes);
    },
  );
});
