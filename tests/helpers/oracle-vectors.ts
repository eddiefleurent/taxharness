import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";

const d = (dollars: number): number => Math.round(dollars * 100);

export interface BoundaryExpectation {
  agiCents?: number;
  taxableIncomeCents?: number;
  incomeTaxCents?: number;
  niitCents?: number;
  additionalMedicareTaxCents?: number;
  seTaxCents?: number;
  deductibleHalfSeTaxCents?: number;
  qbiDeductionCents?: number;
  childTaxCreditAndOdcCents?: number;
  additionalChildTaxCreditCents?: number;
  foreignTaxCreditCents?: number;
  totalTaxCents?: number;
  refundOrOwedCents?: number;
  allowedCapitalLossCents?: number;
  capitalLossCarryforwardCents?: number;
}

export interface BoundaryVector {
  id: string;
  source: string;
  draft: TaxReturnInputDraft;
  expected: BoundaryExpectation;
}

function w2(box1Dollars: number, owner: "primary" | "spouse" = "primary") {
  const box1 = d(box1Dollars);
  return {
    id: `w2-${box1Dollars}-${owner}`,
    owner,
    employer: "Synthetic Employer LLC",
    box1WagesCents: box1,
    box2FedWithheldCents: 0,
    box5MedicareWagesCents: box1,
    box6MedicareWithheldCents: Math.floor((box1 * 145 + 5000) / 10000),
    state: "NC",
    box16StateWagesCents: box1,
    box17StateWithheldCents: 0,
  };
}

function dependents(under17: readonly boolean[]) {
  return under17.map((qualifyingChildUnder17) => ({ qualifyingChildUnder17, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }));
}

function draft(taxYear: TaxYear, filingStatus: FilingStatus, extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: filingStatus === "mfj" ? "work_ssn" : undefined,
      specialSituations: false,
      dependents: [],
    },
    ...extra,
  };
}

export const IRS_BOUNDARY_VECTORS: readonly BoundaryVector[] = [
  {
    id: "single-2025-100k-ordinary-brackets",
    source: "Rev. Proc. 2024-40 single brackets: 10% to 11,925; 12% to 48,475; 22% beyond",
    draft: draft(2025, "single", { w2s: [w2(100000)] }),
    expected: { agiCents: d(100000), taxableIncomeCents: d(84250), incomeTaxCents: d(13449) },
  },
  {
    id: "hoh-2025-50k-taxable-boundary",
    source: "Rev. Proc. 2024-40 HoH brackets: 10% to 17,000; 12% to 64,850",
    draft: draft(2025, "hoh", { w2s: [w2(73625)] }),
    expected: { taxableIncomeCents: d(50000), incomeTaxCents: d(5660) },
  },
  {
    id: "mfs-2025-150k-ordinary-brackets",
    source: "Rev. Proc. 2024-40 MFS brackets: 10% to 11,925; 12% to 48,475; 22% to 103,350; 24% beyond",
    draft: draft(2025, "mfs", { w2s: [w2(150000)] }),
    expected: { taxableIncomeCents: d(134250), incomeTaxCents: d(25067) },
  },
  {
    id: "mfs-2025-capital-loss-limit-1500",
    source: "IRC 1211(b)(2): married filing separately capital loss deduction limit is $1,500",
    draft: draft(2025, "mfs", {
      w2s: [w2(50000)],
      capitalLots: [
        {
          id: "lot-mfs-loss",
          source: "1099-b",
          broker: "Synthetic",
          description: "XYZ",
          term: "long",
          covered: true,
          proceedsCents: 0,
          costBasisCents: d(10000),
          washSaleDisallowedCents: 0,
        },
      ],
    }),
    expected: { agiCents: d(48500), allowedCapitalLossCents: -d(1500), capitalLossCarryforwardCents: d(8500), incomeTaxCents: d(3691.5) },
  },
  {
    id: "single-2025-capital-loss-limit-3000-carryover",
    source: "IRC 1211(b)(1) $3,000 limit; excess carries forward",
    draft: draft(2025, "single", {
      w2s: [w2(50000)],
      capitalLots: [
        {
          id: "lot-single-loss",
          source: "1099-b",
          broker: "Synthetic",
          description: "XYZ",
          term: "short",
          covered: true,
          proceedsCents: 0,
          costBasisCents: d(10000),
          washSaleDisallowedCents: 0,
        },
      ],
    }),
    expected: { agiCents: d(47000), allowedCapitalLossCents: -d(3000), capitalLossCarryforwardCents: d(7000) },
  },
  {
    id: "mfs-2025-niit-125k-threshold",
    source: "IRC 1411(b): MFS threshold $125,000; NIIT base is lesser of NII or MAGI excess",
    draft: draft(2025, "mfs", {
      w2s: [w2(110000)],
      form1099Ints: [
        {
          id: "int-niit",
          payer: "Synthetic Bank",
          box1InterestCents: d(20000),
          box3UsTreasuryInterestCents: 0,
          box4FedWithheldCents: 0,
          box8TaxExemptInterestCents: 0,
        },
      ],
    }),
    expected: { agiCents: d(130000), niitCents: d(190) },
  },
  {
    id: "hoh-2025-additional-medicare-200k",
    source: "IRC 3101(b)(2): $200,000 threshold for non-MFJ/MFS filers; 0.9% rate",
    draft: draft(2025, "hoh", {
      w2s: [{ ...w2(210000), box5MedicareWagesCents: d(210000), box6MedicareWithheldCents: Math.floor((d(210000) * 145 + 5000) / 10000) }],
    }),
    expected: { additionalMedicareTaxCents: d(90) },
  },
  {
    id: "single-2025-ctc-phaseout-205k-one-child",
    source: "IRC 24(b): $200,000 single threshold; $50 per $1,000 (or fraction) over",
    draft: draft(2025, "single", {
      w2s: [w2(205000)],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: dependents([true]) },
    }),
    expected: { childTaxCreditAndOdcCents: d(1950), additionalChildTaxCreditCents: 0 },
  },
  {
    id: "mfj-2025-ctc-phaseout-400001-two-children",
    source: "IRC 24(b): $400,000 MFJ threshold; 400,001 yields one $1,000 step",
    draft: draft(2025, "mfj", {
      w2s: [w2(400001)],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: dependents([true, true]),
      },
    }),
    expected: { childTaxCreditAndOdcCents: d(4350) },
  },
  {
    id: "single-2025-actc-refund-two-children",
    source: "Schedule 8812 Part I/II-A: ACTC = min(unused CTC, $1,700 per child, 15% of earned income over $2,500)",
    draft: draft(2025, "single", {
      w2s: [w2(20000)],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: dependents([true, true]) },
    }),
    expected: { childTaxCreditAndOdcCents: d(425), additionalChildTaxCreditCents: d(2625), refundOrOwedCents: d(2625) },
  },
  {
    id: "single-2025-odc-only-nonrefundable",
    source: "IRC 24(h)(4): $500 other dependent credit is nonrefundable",
    draft: draft(2025, "single", {
      w2s: [w2(30000)],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: dependents([false]) },
    }),
    expected: { childTaxCreditAndOdcCents: d(500), additionalChildTaxCreditCents: 0, incomeTaxCents: d(1471.5) },
  },
  {
    id: "mfj-2025-qualified-dividends-worksheet",
    source: "Qualified Dividends and Capital Gain Tax Worksheet: preferential income taxed at 0% within the 0% band",
    draft: draft(2025, "mfj", {
      w2s: [w2(50000)],
      form1099Divs: [
        {
          id: "div-qd",
          payer: "Synthetic Fund",
          box1aOrdinaryDividendsCents: d(10000),
          box1bQualifiedDividendsCents: d(10000),
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          section199aDividendsCents: 0,
          box7ForeignTaxPaidCents: 0,
          exemptInterestDividendsCents: 0,
          usTreasuryDividendCents: 0,
        },
      ],
    }),
    expected: { taxableIncomeCents: d(28500), incomeTaxCents: d(1850) },
  },
  {
    id: "single-2025-ltcg-stacks-on-ordinary-income",
    source: "Schedule D Tax Worksheet: LTCG stacks above ordinary income; 15% starts at 48,350",
    draft: draft(2025, "single", {
      w2s: [w2(40000)],
      capitalLots: [
        {
          id: "lot-ltcg",
          source: "1099-b",
          broker: "Synthetic",
          description: "XYZ",
          term: "long",
          covered: true,
          proceedsCents: d(60000),
          costBasisCents: 0,
          washSaleDisallowedCents: 0,
        },
      ],
    }),
    expected: { taxableIncomeCents: d(84250), incomeTaxCents: d(8056.5) },
  },
  {
    id: "single-2025-se-threshold-433-no-se-tax",
    source: "Schedule SE line 4c: SE tax applies only when net earnings are $400 or more",
    draft: draft(2025, "single", { scheduleCNetProfitCents: d(433) }),
    expected: { seTaxCents: 0, deductibleHalfSeTaxCents: 0, agiCents: d(433) },
  },
  {
    id: "single-2025-se-threshold-434-applies",
    source: "Schedule SE: 92.35% of profit; 12.4% OASDI and 2.9% Medicare; half deductible",
    draft: draft(2025, "single", { scheduleCNetProfitCents: d(434) }),
    expected: { seTaxCents: 6132, deductibleHalfSeTaxCents: 3066, agiCents: 40334 },
  },
  {
    id: "single-2025-qbi-wage-limited-under-threshold",
    source: "IRC 199A(b)(2): 20% of QBI capped by 50% of W-2 wages and by taxable income less net capital gain",
    draft: draft(2025, "single", { scheduleCNetProfitCents: d(100000), qbiW2WagesCents: d(40000) }),
    expected: {
      seTaxCents: 1412955,
      deductibleHalfSeTaxCents: 706478,
      agiCents: 9293522,
      qbiDeductionCents: 1543704,
      taxableIncomeCents: 6174818,
    },
  },
  {
    id: "single-2024-ctc-available",
    source: "2024 Schedule 8812: $2,000 per qualifying child",
    draft: draft(2024, "single", {
      w2s: [w2(60000)],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: dependents([true]) },
    }),
    expected: { childTaxCreditAndOdcCents: d(2000), additionalChildTaxCreditCents: 0 },
  },
  {
    id: "single-2025-foreign-tax-direct-credit-cap-300",
    source: "Form 1116 exemption: direct foreign tax credit up to $300 single without Form 1116",
    draft: draft(2025, "single", {
      w2s: [w2(50000)],
      form1099Divs: [
        {
          id: "div-ftc",
          payer: "Synthetic Fund",
          box1aOrdinaryDividendsCents: 0,
          box1bQualifiedDividendsCents: 0,
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          section199aDividendsCents: 0,
          box7ForeignTaxPaidCents: d(250),
          exemptInterestDividendsCents: 0,
          usTreasuryDividendCents: 0,
        },
      ],
    }),
    expected: { foreignTaxCreditCents: d(250), incomeTaxCents: d(3871.5), totalTaxCents: d(3621.5) },
  },
];
