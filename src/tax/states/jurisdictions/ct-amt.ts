import type { EngineWarning } from "../../core/engine-warning.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { stateMuniAmtOverlapCents } from "../muni-interest.js";

interface CtAmtInput {
  adjustedTmt: (amti: number) => number;
  federalAmtiCents: number;
  federalTentativeMinimumTaxCents: number;
  federalAmtCents: number;
  ctAdditionsCents: number;
  ctSubtractionsCents: number;
  ctRegularTaxCents: number;
}

interface CtAmtResult {
  adjustedFederalAmtiCents: number;
  adjustedFederalTmtCents: number;
  ctMinimumTaxCents: number;
  amtCents: number;
}

export function calculateCtAmt(input: CtAmtInput, math: LineMath): CtAmtResult {
  if (input.federalAmtCents <= 0 || input.federalAmtiCents <= 0) {
    return { adjustedFederalAmtiCents: 0, adjustedFederalTmtCents: 0, ctMinimumTaxCents: 0, amtCents: 0 };
  }
  const adjustedFederalAmtiCents = Math.max(0, sumSafeCents([input.federalAmtiCents, input.ctAdditionsCents, -input.ctSubtractionsCents]));
  const adjustedFederalTmtCents =
    input.ctAdditionsCents === 0 && input.ctSubtractionsCents === 0
      ? input.federalTentativeMinimumTaxCents
      : input.adjustedTmt(adjustedFederalAmtiCents);
  const nineteenPctTmtCents = math.applyRationalRate(adjustedFederalTmtCents, 19n, 100n);
  const fivePointFivePctAmtiCents = math.applyRationalRate(adjustedFederalAmtiCents, 55n, 1_000n);
  const ctMinimumTaxCents = Math.min(nineteenPctTmtCents, fivePointFivePctAmtiCents);
  const amtCents = Math.max(0, sumSafeCents([ctMinimumTaxCents, -input.ctRegularTaxCents]));
  return { adjustedFederalAmtiCents, adjustedFederalTmtCents, ctMinimumTaxCents, amtCents };
}

export function ctPriorYearAmtCreditWarnings(input: TaxReturnInput): EngineWarning[] {
  if (input.priorYearAmtCreditCents <= 0) return [];
  return [
    {
      code: "CT_PRIOR_YEAR_AMT_CREDIT_NOT_MODELED",
      message:
        "Prior-year Connecticut minimum tax credit carryforward (Form CT-8801) is not modeled; review Form CT-8801 if you paid Connecticut AMT in a prior year.",
    },
  ];
}

export function ctMuniAmtOverlap(input: TaxReturnInput, federalPabCents: number, math: LineMath): number {
  return stateMuniAmtOverlapCents(input, "CT", federalPabCents, math);
}

export function ctRefundAlreadyOutsideAmtiCents(input: TaxReturnInput, refundCents: number, math: LineMath): number {
  return Math.min(refundCents, Math.max(0, math.line(input.amtPreferences?.taxRefundAdjustmentCents ?? 0)));
}
