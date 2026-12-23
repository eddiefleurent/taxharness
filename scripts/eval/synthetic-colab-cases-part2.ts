import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
export interface SyntheticCase {
  id: string;
  personaSummary?: string;
  taxInput: TaxReturnInputDraft;
  degradedPdfPaths?: string[];
}

const dollars = (amount: number): number => Math.round(amount * 100);
export const SMOKE_CASES_PART2: SyntheticCase[] = [
  {
    id: "smoke-mfj-2024-ptc-obbba",
    taxInput: {
      taxYear: 2024,
      filingStatus: "mfj",
      state: "NC",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Synthetic Grocery",
          box1WagesCents: dollars(52_000),
          box2FedWithheldCents: dollars(4_200),
        },
        {
          id: "w2-2",
          owner: "spouse",
          employer: "Synthetic Rideshare",
          box1WagesCents: dollars(21_000),
          box2FedWithheldCents: dollars(1_100),
        },
      ],
      form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: dollars(310) }],
      form8962: {
        familySize: 4,
        region: "contiguous",
        annual: { enrollmentPremiumsCents: dollars(14_000), slcspCents: dollars(16_500), aptcCents: dollars(11_000) },
      },
      obbbDeductions: {
        qualifiedTipsCents: dollars(3_200),
        qualifiedOvertimeCents: dollars(2_800),
        qualifiedAutoLoanInterestCents: dollars(1_900),
        primaryAge65OrOlder: false,
        spouseAge65OrOlder: false,
        nonItemizerCharitableCashCents: dollars(600),
      },
    },
  },
  {
    id: "smoke-single-2025-part-year-itemized",
    taxInput: {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      partYearStates: [
        { state: "NC", residency: "part_year", apportionmentRatio: 0.45, stateSourceIncomeCents: dollars(34_000) },
        { state: "VA", residency: "part_year", apportionmentRatio: 0.55, stateSourceIncomeCents: dollars(41_000) },
      ],
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Synthetic Remote",
          box1WagesCents: dollars(75_000),
          box2FedWithheldCents: dollars(8_900),
          box16StateWagesCents: dollars(75_000),
          box17StateWithheldCents: dollars(3_100),
        },
      ],
      form1099Miscs: [{ id: "misc-1", payer: "Synthetic State Workforce", box3OtherIncomeCents: dollars(4_200), subjectToSeTax: false }],
      scheduleA: { stateAndLocalTaxesCents: dollars(7_800), mortgageInterestCents: dollars(9_400), charitableCashCents: dollars(2_500) },
    },
  },
  {
    id: "smoke-hoh-2026-adoption-eic-llc",
    taxInput: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "NC",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Synthetic School District",
          box1WagesCents: dollars(38_500),
          box2FedWithheldCents: dollars(2_700),
        },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }], primaryTin: "work_ssn" },
      form8863: { students: [{ id: "student-1", creditType: "llc", qualifiedExpensesCents: dollars(6_000) }] },
      adoptionCredit: { children: [{ id: "child-1", qualifiedExpensesCents: dollars(11_000) }] },
      ncQualifyingChildCount: 1,
    },
  },
  {
    id: "smoke-mfj-2026-hsa-savers-senior",
    taxInput: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "NC",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Synthetic Manufacturing",
          box1WagesCents: dollars(72_000),
          box2FedWithheldCents: dollars(6_500),
        },
        {
          id: "w2-2",
          owner: "spouse",
          employer: "Synthetic Nonprofit",
          box1WagesCents: dollars(31_000),
          box2FedWithheldCents: dollars(2_200),
        },
      ],
      hsa: {
        coverage: "family",
        directContributionsCents: dollars(8_300),
        age55OrOlder: true,
        spouseAge55OrOlder: true,
        eligibleMonths: 12,
      },
      form1099SAs: [{ owner: "primary", box1GrossDistributionCents: dollars(1_900), qualifiedMedicalExpensesCents: dollars(1_900) }],
      saversCredit: {
        primary: { contributionsCents: dollars(2_500), distributionsCents: 0 },
        spouse: { contributionsCents: dollars(1_000), distributionsCents: 0 },
      },
      obbbDeductions: { primaryAge65OrOlder: true, spouseAge65OrOlder: true, nonItemizerCharitableCashCents: dollars(1_200) },
    },
  },
  {
    id: "smoke-single-2024-1099-nec-loss",
    taxInput: {
      taxYear: 2024,
      filingStatus: "single",
      state: "OR",
      form1099Necs: [{ id: "nec-1", payer: "Synthetic Consultancy", owner: "primary", box1NonemployeeCompensationCents: dollars(9_800) }],
      scheduleCNetProfitCents: dollars(-4_600),
      priorShortTermLossCarryforwardCents: dollars(2_400),
      priorLongTermLossCarryforwardCents: dollars(1_100),
    },
  },
  {
    id: "smoke-mfs-2024-dividends-carryforward",
    taxInput: {
      taxYear: 2024,
      filingStatus: "mfs",
      state: "NC",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Synthetic Hospital",
          box1WagesCents: dollars(66_000),
          box2FedWithheldCents: dollars(8_100),
        },
      ],
      form1099Divs: [
        {
          id: "div-1",
          payer: "Synthetic Utility",
          box1aOrdinaryDividendsCents: dollars(2_400),
          box1bQualifiedDividendsCents: dollars(2_400),
        },
      ],
      saversCredit: { primary: { contributionsCents: dollars(2_000), distributionsCents: 0 } },
    },
  },
  {
    id: "smoke-qss-2024-misc",
    taxInput: {
      taxYear: 2024,
      filingStatus: "hoh",
      state: "NC",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Synthetic County",
          box1WagesCents: dollars(49_000),
          box2FedWithheldCents: dollars(4_500),
        },
      ],
      form1099Miscs: [{ id: "misc-1", payer: "Synthetic Estate", box1RentsCents: dollars(2_100), subjectToSeTax: false }],
      federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }], primaryTin: "work_ssn" },
      ncQualifyingChildCount: 1,
    },
  },
];
