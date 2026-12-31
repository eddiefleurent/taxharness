import { d, mapTaxYears } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { roundRationalToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import type { FederalDependent, FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  federalSaltCapCents,
  MILLIONTHS,
  optionalScheduleA,
  type ProgressiveBracket,
  resolveStateScheduleAComponents,
  scaledBrackets,
} from "../brackets.js";
import type { StateFederalContext } from "../types.js";
import { OR_FEDERAL_TAX_SUBTRACTION_CAP_CENTS } from "./or-federal-subtraction.js";

interface OrYearParams {
  brackets: Record<FilingStatus, ProgressiveBracket[]>;
  standardDeductionCents: Record<FilingStatus, number>;
  federalTaxSubtractionCapCents: number;
  exemptionCreditCents: number;
}

const OR_RATES = [47_500, 67_500, 87_500, 99_000] as const;

const OR_SINGLE_BRACKETS: Record<TaxYear, ProgressiveBracket[]> = {
  2022: bracketTable([3_750, 9_450, 125_000], OR_RATES),
  2023: bracketTable([4_050, 10_200, 125_000], OR_RATES),
  2024: bracketTable([4_300, 10_750, 125_000], OR_RATES),
  2025: bracketTable([4_400, 11_100, 125_000], OR_RATES),
  2026: bracketTable([4_550, 11_400, 125_000], OR_RATES),
};

const OR_STANDARD_DEDUCTION_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(2_420), mfj: d(4_840), hoh: d(3_895), mfs: d(2_420) },
  2023: { single: d(2_605), mfj: d(5_210), hoh: d(4_195), mfs: d(2_605) },
  2024: { single: d(2_745), mfj: d(5_495), hoh: d(4_420), mfs: d(2_745) },
  2025: { single: d(2_835), mfj: d(5_670), hoh: d(4_560), mfs: d(2_835) },
  2026: { single: d(2_910), mfj: d(5_820), hoh: d(4_685), mfs: d(2_910) },
};

const OR_EXEMPTION_CREDIT_CENTS: Record<TaxYear, number> = { 2022: d(219), 2023: d(236), 2024: d(249), 2025: d(256), 2026: d(263) };

export const OR_PARAMS: Record<TaxYear, OrYearParams> = mapTaxYears((year) => {
  const single = OR_SINGLE_BRACKETS[year];
  return {
    brackets: { single, mfs: single, mfj: scaledBrackets(single, 2, 1), hoh: scaledBrackets(single, 2, 1) },
    standardDeductionCents: OR_STANDARD_DEDUCTION_CENTS[year],
    federalTaxSubtractionCapCents: OR_FEDERAL_TAX_SUBTRACTION_CAP_CENTS[year],
    exemptionCreditCents: OR_EXEMPTION_CREDIT_CENTS[year],
  };
});

export const OR_SENIOR_STD_DED_CENTS: Record<FilingStatus, number> = { single: d(1_200), hoh: d(1_200), mfj: d(1_000), mfs: d(1_000) };

export const OR_EXEMPTION_LIMIT_CENTS: Record<FilingStatus, number> = {
  single: d(100_000),
  mfs: d(100_000),
  mfj: d(200_000),
  hoh: d(200_000),
};

export const OR_KIDS_CREDIT_PARAMS: Record<TaxYear, { perChildCents: number; phaseoutStartCents: number; phaseoutEndCents: number }> = {
  2022: { perChildCents: 0, phaseoutStartCents: 0, phaseoutEndCents: 0 },
  2023: { perChildCents: d(1_000), phaseoutStartCents: d(25_000), phaseoutEndCents: d(30_000) },
  2024: { perChildCents: d(1_000), phaseoutStartCents: d(25_750), phaseoutEndCents: d(30_750) },
  2025: { perChildCents: d(1_050), phaseoutStartCents: d(26_550), phaseoutEndCents: d(31_550) },
  2026: { perChildCents: d(1_050), phaseoutStartCents: d(27_250), phaseoutEndCents: d(32_250) },
};

export const OR_MFS_DISALLOWED: Record<FilingStatus, boolean> = { single: false, mfj: false, hoh: false, mfs: true };

export function orKidsCreditCents(
  agiCents: number,
  year: TaxYear,
  filingStatus: FilingStatus,
  childrenUnder6Count: number,
  math: LineMath,
): number {
  const kidsParams = OR_KIDS_CREDIT_PARAMS[year];
  if (kidsParams.perChildCents <= 0 || OR_MFS_DISALLOWED[filingStatus] || childrenUnder6Count <= 0) return 0;
  if (agiCents >= kidsParams.phaseoutEndCents) return 0;
  const cappedChildren = Math.min(5, childrenUnder6Count);
  const fullCreditCents = cappedChildren * kidsParams.perChildCents;
  if (agiCents <= kidsParams.phaseoutStartCents) return fullCreditCents;
  const excess = BigInt(agiCents - kidsParams.phaseoutStartCents);
  const span = BigInt(kidsParams.phaseoutEndCents - kidsParams.phaseoutStartCents);
  const reductionPct = (excess * 100n + span / 2n) / span;
  const reductionCents = math.applyRationalRate(fullCreditCents, reductionPct, 100n);
  return Math.max(0, sumSafeCents([fullCreditCents, -reductionCents]));
}

export function orDependentAge(dependent: FederalDependent, taxYear: TaxYear): number | undefined {
  const birthYear = dependent.eicDetails?.birthYear;
  return dependent.age ?? (birthYear === undefined ? undefined : taxYear - birthYear);
}

function orTableMidpointCents(taxableIncomeCents: number): number {
  if (taxableIncomeCents < d(20)) return 0;
  if (taxableIncomeCents < d(50)) return d(35);
  if (taxableIncomeCents < d(100)) return d(75);
  if (taxableIncomeCents >= d(50_000)) return sumSafeCents([taxableIncomeCents]);
  const bandStartCents = Math.floor(taxableIncomeCents / d(100)) * d(100);
  return sumSafeCents([bandStartCents, d(50)]);
}

export function orTaxCents(taxableIncomeCents: number, brackets: readonly ProgressiveBracket[]): number {
  const incomeCents = orTableMidpointCents(Math.max(0, taxableIncomeCents));
  if (incomeCents <= 0) return 0;
  let lowerCents = 0;
  let taxCents = 0;
  for (const { upToCents, rateMillionths } of brackets) {
    const upperCents = Math.min(incomeCents, upToCents);
    const sliceCents = upperCents - lowerCents;
    if (sliceCents > 0) {
      taxCents = sumSafeCents([
        taxCents,
        roundRationalToWholeDollarsCents(BigInt(sliceCents) * BigInt(rateMillionths), BigInt(MILLIONTHS)),
      ]);
    }
    if (upperCents === incomeCents) break;
    lowerCents = upperCents;
  }
  return taxCents;
}

export function orItemizedDeductionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const sch = optionalScheduleA(input, federal);
  if (!sch) return 0;
  const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
  if (!components) return 0;
  const medicalFloorCents = math.applyRationalRate(Math.max(0, federal.agiCents), 75n, 1_000n);
  const medicalCents = Math.max(0, sumSafeCents([components.grossMedicalCents, -medicalFloorCents]));
  const taxesCapCents = federalSaltCapCents(input, federal.agiCents, math);
  const taxesCents = Math.min(
    taxesCapCents,
    sumSafeCents([Math.max(0, sch.realEstateTaxesCents ?? 0), Math.max(0, sch.personalPropertyTaxesCents ?? 0)]),
  );
  return sumSafeCents([
    medicalCents,
    taxesCents,
    Math.max(0, components.otherTaxesCents),
    Math.max(0, components.mortgageInterestCents),
    Math.max(0, federal.investmentInterestCents ?? components.investmentInterestCents),
    Math.max(0, federal.charitableDeductionCents ?? components.charitableDeductibleCents),
    Math.max(0, components.gamblingLossesCents),
    Math.max(0, components.otherItemizedCents),
    Math.max(0, components.casualtyAndTheftLossCents ?? 0),
  ]);
}
