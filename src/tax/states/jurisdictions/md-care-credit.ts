import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

interface MdCareLimits {
  maximumAgiCents: number;
  refundableAgiCents: number;
}

const limits = (maximumAgi: number, refundableAgi: number): MdCareLimits => ({
  maximumAgiCents: d(maximumAgi),
  refundableAgiCents: d(refundableAgi),
});

const MD_CARE_LIMITS: Record<TaxYear, Record<"single" | "mfj", MdCareLimits>> = {
  2022: { single: limits(92_000, 55_750), mfj: limits(143_000, 83_650) },
  2023: { single: limits(103_650, 56_300), mfj: limits(161_100, 84_500) },
  2024: { single: limits(109_300, 59_400), mfj: limits(169_900, 89_100) },
  2025: { single: limits(112_100, 60_900), mfj: limits(174_300, 91_400) },
  2026: { single: limits(115_700, 62_900), mfj: limits(179_850, 94_350) },
};
const MD_2024_INDIVIDUAL_THOUSAND_STEPS_START = 103_001;

function mdCareRateTenThousandths(taxYear: TaxYear, joint: boolean, agiCents: number): number {
  const phaseStartCents = d(joint ? 50_001 : 30_001);
  if (agiCents < phaseStartCents) return 3_200;
  const thousandStepsStartCents = d(MD_2024_INDIVIDUAL_THOUSAND_STEPS_START);
  if (taxYear === 2024 && !joint && agiCents >= thousandStepsStartCents) {
    return 1_984 - Math.floor(sumSafeCents([agiCents, -thousandStepsStartCents]) / d(1_000)) * 32;
  }
  const steps = Math.floor(sumSafeCents([agiCents, -phaseStartCents]) / d(joint ? 3_000 : 2_000)) + 1;
  return Math.max(0, 3_200 - steps * 32);
}

export function mdCareCredit(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
): { cents: number; refundable: boolean; nearMaximumAgi: boolean } {
  const joint = isJointSpouseReturn(input);
  const { maximumAgiCents, refundableAgiCents } = MD_CARE_LIMITS[input.taxYear][joint ? "mfj" : "single"];
  const federalCreditCents = federal.childAndDependentCareCreditCents ?? 0;
  const rate = federal.agiCents <= maximumAgiCents ? mdCareRateTenThousandths(input.taxYear, joint, federal.agiCents) : 0;
  return {
    cents: math.applyRationalRate(federalCreditCents, BigInt(rate), 10_000n),
    refundable: federal.agiCents <= refundableAgiCents,
    nearMaximumAgi: federalCreditCents > 0 && federal.agiCents >= sumSafeCents([maximumAgiCents, -d(10_000)]),
  };
}
