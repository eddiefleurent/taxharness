import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { businessInvestorParamsFor } from "./core/params.js";
import type { NolCarryforwardInput } from "./core/schemas.js";

export interface NolCarryforwardResult {
  pre2018CarryforwardInCents: number;
  post2017CarryforwardInCents: number;
  totalCarryforwardInCents: number;
  taxableIncomeBeforeNolCents: number;
  post2017LimitCents: number;
  pre2018AllowedCents: number;
  post2017AllowedCents: number;
  allowedDeductionCents: number;
  schedule1Line8aCents: number;
  pre2018CarryforwardOutCents: number;
  post2017CarryforwardOutCents: number;
  carryforwardOutCents: number;
  excessBusinessLossCarryforwardCents?: number;
}

interface NolCarryforwardEvaluation {
  result: NolCarryforwardResult;
  warnings: EngineWarning[];
}

export function calculateNolCarryforward(
  input: NolCarryforwardInput | undefined,
  taxableIncomeBeforeNolCents: number,
  params: ReturnTaxParams,
  math: LineMath,
): NolCarryforwardEvaluation | undefined {
  if (!input) return undefined;
  const pre2018CarryforwardInCents = math.line(input.pre2018CarryforwardCents);
  const post2017CarryforwardInCents = math.line(input.post2017CarryforwardCents);
  const totalCarryforwardInCents = sumSafeCents([pre2018CarryforwardInCents, post2017CarryforwardInCents]);
  if (totalCarryforwardInCents <= 0) return undefined;

  const baseTaxableCents = Math.max(0, taxableIncomeBeforeNolCents);
  const pre2018AllowedCents = Math.min(pre2018CarryforwardInCents, baseTaxableCents);
  const remainingTaxableCents = Math.max(0, sumSafeCents([baseTaxableCents, -pre2018AllowedCents]));
  const nolParams = businessInvestorParamsFor(params.taxYear).section172;
  const post2017LimitCents = math.applyRationalRate(remainingTaxableCents, nolParams.post2017LimitRateNum, nolParams.post2017LimitRateDen);
  const post2017AllowedCents = Math.min(post2017CarryforwardInCents, post2017LimitCents);
  const allowedDeductionCents = sumSafeCents([pre2018AllowedCents, post2017AllowedCents]);
  const pre2018CarryforwardOutCents = sumSafeCents([pre2018CarryforwardInCents, -pre2018AllowedCents]);
  const post2017CarryforwardOutCents = sumSafeCents([post2017CarryforwardInCents, -post2017AllowedCents]);
  const carryforwardOutCents = sumSafeCents([pre2018CarryforwardOutCents, post2017CarryforwardOutCents]);

  const warnings: EngineWarning[] = [];
  if (carryforwardOutCents > 0) {
    warnings.push({
      code: "NOL_CARRYFORWARD_OUT",
      message: `IRC 172 limited the net operating loss deduction to ${formatUsd(allowedDeductionCents)}; carry forward ${formatUsd(carryforwardOutCents)} to future tax years.`,
    });
  }

  return {
    result: {
      pre2018CarryforwardInCents,
      post2017CarryforwardInCents,
      totalCarryforwardInCents,
      taxableIncomeBeforeNolCents: baseTaxableCents,
      post2017LimitCents,
      pre2018AllowedCents,
      post2017AllowedCents,
      allowedDeductionCents,
      schedule1Line8aCents: allowedDeductionCents === 0 ? 0 : -allowedDeductionCents,
      pre2018CarryforwardOutCents,
      post2017CarryforwardOutCents,
      carryforwardOutCents,
    },
    warnings,
  };
}
