import { d, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  type ProgressiveBracket,
  positiveNetLongTermGainCents,
} from "../brackets.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import type { StateFederalContext, StateModule, StateModuleOutput } from "../types.js";

const ND_LTCG_EXCLUSION_NUM = 2n;
const ND_LTCG_EXCLUSION_DEN = 5n;

interface NdYearParams {
  brackets: Record<FilingStatus, ProgressiveBracket[]>;
}

const ND_FIVE_RATES = [11_000, 20_400, 22_700, 26_400, 29_000] as const;
const ND_THREE_RATES = [0, 19_500, 25_000] as const;

const ndFive = (
  singleEdges: readonly number[],
  jointEdges: readonly number[],
  separateEdges: readonly number[],
  headEdges: readonly number[],
): Record<FilingStatus, ProgressiveBracket[]> => ({
  single: bracketTable(singleEdges, ND_FIVE_RATES),
  mfj: bracketTable(jointEdges, ND_FIVE_RATES),
  mfs: bracketTable(separateEdges, ND_FIVE_RATES),
  hoh: bracketTable(headEdges, ND_FIVE_RATES),
});

const ndThree = (
  singleEdges: readonly number[],
  jointEdges: readonly number[],
  separateEdges: readonly number[],
  headEdges: readonly number[],
): Record<FilingStatus, ProgressiveBracket[]> => ({
  single: bracketTable(singleEdges, ND_THREE_RATES),
  mfj: bracketTable(jointEdges, ND_THREE_RATES),
  mfs: bracketTable(separateEdges, ND_THREE_RATES),
  hoh: bracketTable(headEdges, ND_THREE_RATES),
});

export const ND_PARAMS: Record<TaxYear, NdYearParams> = {
  2022: {
    brackets: ndFive(
      [41_775, 101_050, 210_825, 458_350],
      [69_700, 168_450, 256_650, 458_350],
      [34_850, 84_225, 128_325, 229_175],
      [55_900, 144_400, 233_750, 458_350],
    ),
  },
  2023: { brackets: ndThree([44_725, 225_975], [74_750, 275_100], [37_375, 137_550], [59_950, 250_550]) },
  2024: { brackets: ndThree([47_150, 238_200], [78_775, 289_975], [39_375, 144_975], [63_175, 264_100]) },
  2025: { brackets: ndThree([48_475, 244_825], [80_975, 298_075], [40_475, 149_025], [64_950, 271_450]) },
  2026: { brackets: ndThree([49_575, 250_400], [82_800, 304_850], [41_400, 152_425], [66_400, 277_600]) },
};

export const ND_FORM_NAME = "Form ND-1";

const ND_MARRIAGE_PENALTY_CAP_CENTS: Record<TaxYear, number> = { 2022: d(208), 2023: d(287), 2024: d(303), 2025: d(312), 2026: d(319) };

const ND_MARRIAGE_PENALTY_TAXABLE_THRESHOLD_CENTS: Record<TaxYear, number> = {
  2022: d(69_812),
  2023: d(74_862),
  2024: d(78_836),
  2025: d(81_036),
  2026: d(82_875),
};

const ND_MARRIAGE_PENALTY_QUALIFIED_THRESHOLD_CENTS: Record<TaxYear, number> = {
  2022: d(40_979),
  2023: d(43_980),
  2024: d(46_275),
  2025: d(47_550),
  2026: d(48_629),
};

function ndQualifiedIncomeCents(input: TaxReturnInput, federal: StateFederalContext, owner: "primary" | "spouse"): number {
  const seProfitCents = owner === "primary" ? (federal.primarySeProfitCents ?? 0) : (federal.spouseSeProfitCents ?? 0);
  const halfSeTaxCents =
    owner === "primary" ? (federal.primaryDeductibleHalfSeTaxCents ?? 0) : (federal.spouseDeductibleHalfSeTaxCents ?? 0);
  const pensionCents =
    owner === "primary"
      ? sumSafeCents([federal.primaryTaxableNonIraPensionCents ?? 0, federal.primaryTaxableIraDistributionCents ?? 0])
      : sumSafeCents([federal.spouseTaxableNonIraPensionCents ?? 0, federal.spouseTaxableIraDistributionCents ?? 0]);
  return Math.max(
    0,
    sumSafeCents([
      ...input.w2s.filter((w2) => w2.owner === owner).map((w2) => w2.box1WagesCents),
      seProfitCents,
      -halfSeTaxCents,
      pensionCents,
    ]),
  );
}

function ndMarriagePenaltyCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  taxableIncomeCents: number,
  mfjTaxCents: number,
  params: NdYearParams,
  math: LineMath,
): number {
  if (taxableIncomeCents <= 0) return 0;
  if (!isJointSpouseReturn(input)) return 0;
  if (taxableIncomeCents <= ND_MARRIAGE_PENALTY_TAXABLE_THRESHOLD_CENTS[input.taxYear]) return 0;
  const primaryQualifiedCents = ndQualifiedIncomeCents(input, federal, "primary");
  const spouseQualifiedCents = ndQualifiedIncomeCents(input, federal, "spouse");
  const lesserQualified = Math.min(primaryQualifiedCents, spouseQualifiedCents);
  if (lesserQualified <= ND_MARRIAGE_PENALTY_QUALIFIED_THRESHOLD_CENTS[input.taxYear]) return 0;
  const singleStdDedCents = taxParamsFor(input.taxYear, "single").federal.standardDeductionCents;
  const lesserTaxable = Math.max(0, sumSafeCents([lesserQualified, -singleStdDedCents]));
  if (lesserTaxable <= 0) return 0;
  const remainingTaxable = Math.max(0, sumSafeCents([taxableIncomeCents, -lesserTaxable]));
  const singleBrackets = params.brackets.single;
  const combinedSingleTaxCents = sumSafeCents([
    math.line(computeBracketTaxCents(lesserTaxable, singleBrackets, "cents")),
    math.line(computeBracketTaxCents(remainingTaxable, singleBrackets, "cents")),
  ]);
  const rawCreditCents = Math.max(0, sumSafeCents([mfjTaxCents, -combinedSingleTaxCents]));
  return Math.min(mfjTaxCents, rawCreditCents, ND_MARRIAGE_PENALTY_CAP_CENTS[input.taxYear]);
}

const ND_2022_RELIEF_CREDIT_CENTS: Record<FilingStatus, number> = { single: d(350), mfj: d(700), hoh: d(350), mfs: d(350) };

function ndModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const { line } = math;
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const ltcgExclusionCents = math.applyRationalRate(positiveNetLongTermGainCents(federal), ND_LTCG_EXCLUSION_NUM, ND_LTCG_EXCLUSION_DEN);
  const qualifiedDividendsCents = line(
    sumSafeCents(
      input.form1099Divs.map((div) =>
        Math.min(
          Math.max(0, div.box1bQualifiedDividendsCents),
          Math.max(0, sumSafeCents([div.box1aOrdinaryDividendsCents, -div.usTreasuryDividendCents])),
        ),
      ),
    ),
  );
  const qualifiedDividendExclusionCents = math.applyRationalRate(qualifiedDividendsCents, ND_LTCG_EXCLUSION_NUM, ND_LTCG_EXCLUSION_DEN);
  const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
  const ndAgiCents = Math.max(
    0,
    sumSafeCents([federal.agiCents, -treasuryCents, -ssSubtractionCents, -ltcgExclusionCents, -qualifiedDividendExclusionCents]),
  );
  return { treasuryCents, ltcgExclusionCents, qualifiedDividendExclusionCents, ssSubtractionCents, ndAgiCents };
}

function calculateNd1Output(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): StateModuleOutput {
  const { line } = math;
  const params = ND_PARAMS[input.taxYear];
  const { treasuryCents, ltcgExclusionCents, qualifiedDividendExclusionCents, ssSubtractionCents } = ndModifiedAgiComponents(
    input,
    federal,
    math,
  );
  const taxableIncomeCents = Math.max(
    0,
    sumSafeCents([federal.taxableIncomeCents, -treasuryCents, -ssSubtractionCents, -ltcgExclusionCents, -qualifiedDividendExclusionCents]),
  );
  const bracketTaxCents = line(computeBracketTaxCents(taxableIncomeCents, params.brackets[input.filingStatus], "cents"));
  const marriagePenaltyCreditCents = ndMarriagePenaltyCreditCents(input, federal, taxableIncomeCents, bracketTaxCents, params, math);
  const ndResidency = input.partYearStates?.find((entry) => entry.state === "ND")?.residency ?? "full_year";
  const reliefCreditCents =
    input.taxYear === 2022 && ndResidency === "full_year" ? Math.min(bracketTaxCents, ND_2022_RELIEF_CREDIT_CENTS[input.filingStatus]) : 0;
  const appliedCreditsCents = Math.min(bracketTaxCents, sumSafeCents([marriagePenaltyCreditCents, reliefCreditCents]));
  const taxCents = Math.max(0, sumSafeCents([bracketTaxCents, -marriagePenaltyCreditCents, -reliefCreditCents]));
  return buildCalculatedStateResult(input, math, {
    code: "ND",
    formName: ND_FORM_NAME,
    taxableIncomeCents,
    totalTaxCents: taxCents,
    appliedCreditsCents,
    lines: [
      { line: "1", label: "Federal taxable income", amountCents: federal.taxableIncomeCents },
      { line: "2", label: "U.S. Treasury interest subtraction", amountCents: treasuryCents },
      { line: "6", label: "Net long-term capital gain exclusion (40%)", amountCents: ltcgExclusionCents },
      { line: "13", label: "Qualified dividend exclusion (40%)", amountCents: qualifiedDividendExclusionCents },
      { line: "TI", label: "North Dakota taxable income", amountCents: taxableIncomeCents },
      ...(input.taxYear === 2022 ? [{ line: "20", label: "North Dakota income tax relief credit", amountCents: reliefCreditCents }] : []),
      ...(marriagePenaltyCreditCents > 0
        ? [{ line: "22", label: "North Dakota marriage penalty credit", amountCents: marriagePenaltyCreditCents }]
        : []),
      { line: "Tax", label: "North Dakota income tax", amountCents: taxCents },
    ],
    stateNamedPaymentLines: { withholding: "Payments", refund: "Refund", owed: "Balance due" },
  });
}

const ND_RESIDENT_MODULE: StateModule<"ND"> = { code: "ND", calculate: calculateNd1Output };

export const ND_STATE_MODULE = withRatioOfTaxApportionment(
  ND_RESIDENT_MODULE,
  "Form ND-1 (Schedule ND-1NR)",
  (input, federal, math) => ndModifiedAgiComponents(input, federal, math).ndAgiCents,
);
