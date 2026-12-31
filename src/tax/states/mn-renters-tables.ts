import { d, evaluateElectiveDeferrals, includedSsa1099s, taxParamsFor } from "../core/index.js";
import { sumSafeCents } from "../core/money.js";
import { normalizeBox12Code, type TaxReturnInput, type TaxYear } from "../core/schemas.js";
import { dependentCount, isJointSpouseReturn, seniorCount } from "./brackets.js";

type MnRentersTaxYear = 2024 | 2025 | 2026;

export interface MnRentersFederalContext {
  readonly socialSecurityGrossCents?: number;
  readonly socialSecurityTaxableCents?: number;
  readonly primaryIraDeductionCents?: number;
  readonly spouseIraDeductionCents?: number;
  readonly primarySeRetirementDeductionCents?: number;
  readonly spouseSeRetirementDeductionCents?: number;
}

const MN_RENTERS_PRETAX_BOX12_CODES = new Set(["D", "E", "F", "G", "H", "S"]);

interface MnRentersCreditBracket {
  readonly upperExclusiveCents: number;
  readonly thresholdPermille: number;
  readonly copayPercent: number;
  readonly maxCreditCents: number;
}

const r = (
  upperExclusiveDollars: number,
  thresholdPermille: number,
  copayPercent: number,
  maxCreditDollars: number,
): MnRentersCreditBracket => ({
  upperExclusiveCents: d(upperExclusiveDollars),
  thresholdPermille,
  copayPercent,
  maxCreditCents: d(maxCreditDollars),
});

const MN_RENTERS_SENIOR_DISABLED_SUBTRACTION_CENTS: Record<MnRentersTaxYear, number> = { 2024: d(5_050), 2025: d(5_200), 2026: d(5_300) };

const MN_RENTERS_DEPENDENT_SUBTRACTION_CENTS: Record<MnRentersTaxYear, readonly [number, number, number, number, number, number]> = {
  2024: [0, d(7_070), d(13_635), d(19_695), d(25_250), d(30_300)],
  2025: [0, d(7_280), d(14_040), d(20_280), d(26_000), d(31_200)],
  2026: [0, d(7_420), d(14_310), d(20_670), d(26_500), d(31_800)],
};

const MN_RENTERS_CREDIT_BRACKETS: Record<MnRentersTaxYear, readonly MnRentersCreditBracket[]> = {
  2024: [
    r(6_480, 10, 5, 2_640),
    r(8_610, 10, 10, 2_640),
    r(10_760, 11, 10, 2_570),
    r(15_090, 12, 10, 2_510),
    r(19_400, 13, 15, 2_430),
    r(21_540, 14, 15, 2_370),
    r(23_680, 14, 20, 2_310),
    r(28_010, 15, 20, 2_240),
    r(30_160, 16, 20, 2_180),
    r(32_310, 17, 25, 2_180),
    r(36_630, 18, 25, 2_180),
    r(38_770, 19, 30, 2_180),
    r(45_230, 20, 30, 2_180),
    r(51_690, 20, 35, 2_180),
    r(60_320, 20, 40, 2_180),
    r(62_460, 20, 45, 1_980),
    r(64_620, 20, 45, 1_780),
    r(66_790, 20, 45, 1_510),
    r(68_930, 20, 50, 1_320),
    r(71_090, 20, 50, 1_190),
    r(73_240, 20, 50, 660),
    r(75_390, 20, 50, 260),
  ],
  2025: [
    r(6_670, 10, 5, 2_720),
    r(8_860, 10, 10, 2_720),
    r(11_070, 11, 10, 2_640),
    r(15_530, 12, 10, 2_580),
    r(19_960, 13, 15, 2_500),
    r(22_160, 14, 15, 2_440),
    r(24_360, 14, 20, 2_380),
    r(28_820, 15, 20, 2_300),
    r(31_030, 16, 20, 2_240),
    r(33_240, 17, 25, 2_240),
    r(37_690, 18, 25, 2_240),
    r(39_890, 19, 30, 2_240),
    r(46_540, 20, 30, 2_240),
    r(53_180, 20, 35, 2_240),
    r(62_060, 20, 40, 2_240),
    r(64_260, 20, 45, 2_040),
    r(66_480, 20, 45, 1_830),
    r(68_720, 20, 45, 1_550),
    r(70_920, 20, 50, 1_360),
    r(73_140, 20, 50, 1_220),
    r(75_350, 20, 50, 680),
    r(77_570, 20, 50, 270),
  ],
  2026: [
    r(6_820, 10, 5, 2_780),
    r(9_060, 10, 10, 2_780),
    r(11_320, 11, 10, 2_700),
    r(15_880, 12, 10, 2_640),
    r(20_410, 13, 15, 2_560),
    r(22_670, 14, 15, 2_490),
    r(24_920, 14, 20, 2_430),
    r(29_470, 15, 20, 2_360),
    r(31_740, 16, 20, 2_290),
    r(34_000, 17, 25, 2_290),
    r(38_540, 18, 25, 2_290),
    r(40_800, 19, 30, 2_290),
    r(47_590, 20, 30, 2_290),
    r(54_390, 20, 35, 2_290),
    r(63_470, 20, 40, 2_290),
    r(65_720, 20, 45, 2_080),
    r(68_000, 20, 45, 1_870),
    r(70_280, 20, 45, 1_590),
    r(72_530, 20, 50, 1_390),
    r(74_810, 20, 50, 1_250),
    r(77_070, 20, 50, 690),
    r(79_330, 20, 50, 270),
  ],
};

export function isMnRentersTaxYear(taxYear: TaxYear): taxYear is MnRentersTaxYear {
  return taxYear === 2024 || taxYear === 2025 || taxYear === 2026;
}

export function mnRentersAdditionsCents(
  input: TaxReturnInput,
  federal?: MnRentersFederalContext,
  line: (cents: number) => number = (cents) => cents,
): number {
  if (!isMnRentersTaxYear(input.taxYear)) return 0;
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const ssGrossCents =
    federal?.socialSecurityGrossCents ?? sumSafeCents(includedSsa1099s(input.ssa1099s, includesSpouse).map((s) => s.box5NetBenefitsCents));
  const ssTaxableCents = federal?.socialSecurityTaxableCents ?? 0;
  const nontaxableSsCents = line(Math.max(0, sumSafeCents([ssGrossCents, -ssTaxableCents])));
  const w2DeferralsCents = sumSafeCents(
    input.w2s
      .filter((w2) => includesSpouse || w2.owner !== "spouse")
      .flatMap((w2) =>
        (w2.box12 ?? [])
          .filter((entry) => MN_RENTERS_PRETAX_BOX12_CODES.has(normalizeBox12Code(entry.code)))
          .map((entry) => entry.amountCents),
      ),
  );
  const excessDeferralsAddedToAgiCents =
    evaluateElectiveDeferrals(input, { taxYear: input.taxYear, includesSpouseWages: includesSpouse }, { line }).result
      ?.totalTaxableExcessAddBackCents ?? 0;
  const nontaxableW2DeferralsCents = Math.max(0, sumSafeCents([w2DeferralsCents, -excessDeferralsAddedToAgiCents]));
  const retirementAdditionsCents = line(
    sumSafeCents([
      federal?.primaryIraDeductionCents ?? 0,
      includesSpouse ? (federal?.spouseIraDeductionCents ?? 0) : 0,
      federal?.primarySeRetirementDeductionCents ?? 0,
      includesSpouse ? (federal?.spouseSeRetirementDeductionCents ?? 0) : 0,
      nontaxableW2DeferralsCents,
    ]),
  );
  const taxExemptInterestCents = line(
    sumSafeCents([
      ...input.form1099Ints.map((f) => f.box8TaxExemptInterestCents),
      ...input.form1099Divs.map((f) => f.exemptInterestDividendsCents),
    ]),
  );
  return sumSafeCents([nontaxableSsCents, retirementAdditionsCents, taxExemptInterestCents]);
}

export function mnRentersHouseholdIncomeCents(
  input: TaxReturnInput,
  agiCents: number,
  line: (cents: number) => number = (cents) => cents,
  additionsOrFederal: number | MnRentersFederalContext = 0,
): number {
  const baseAgiCents = line(agiCents);
  if (!isMnRentersTaxYear(input.taxYear)) return Math.max(0, baseAgiCents);
  const additionsCents =
    typeof additionsOrFederal === "number" ? line(additionsOrFederal) : mnRentersAdditionsCents(input, additionsOrFederal, line);
  const hasSeniorOrBlind =
    seniorCount(input) > 0 || input.primaryBlind === true || (isJointSpouseReturn(input) && input.spouseBlind === true);
  const seniorSubCents = hasSeniorOrBlind ? MN_RENTERS_SENIOR_DISABLED_SUBTRACTION_CENTS[input.taxYear] : 0;
  const depSubCents = MN_RENTERS_DEPENDENT_SUBTRACTION_CENTS[input.taxYear][Math.min(5, dependentCount(input))] ?? 0;
  return Math.max(0, sumSafeCents([baseAgiCents, additionsCents, -seniorSubCents, -depSubCents]));
}

export function mnRentersCreditBracket(taxYear: TaxYear, householdIncomeCents: number): MnRentersCreditBracket | undefined {
  if (!isMnRentersTaxYear(taxYear)) return undefined;
  const incomeCents = Math.max(0, householdIncomeCents);
  return MN_RENTERS_CREDIT_BRACKETS[taxYear].find((bracket) => incomeCents < bracket.upperExclusiveCents);
}
