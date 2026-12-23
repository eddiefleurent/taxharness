import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { calculateFederalDeductions } from "./federal-deductions.js";
import type { calculateFederalIncomeSources } from "./federal-income-sources.js";
import { resolveDeductionsWithIrc1341 } from "./irc-1341.js";
import type { PassiveActivityView } from "./k1-qbi.js";
import { calculateNolCarryforward, type NolCarryforwardResult } from "./nol-carryforward.js";
import { applyQcdScheduleAGuard, type QcdResult } from "./qcd.js";
import type { ScheduleALine16Extras } from "./schedule-a.js";
import type { SeHealthInsuranceResult, SeRetirementResult } from "./se-benefits.js";

interface PreNolDeductionContext {
  sources: ReturnType<typeof calculateFederalIncomeSources>;
  f8815: { taxableInterestCents: number; usTreasuryInterestCents: number };
  adj: {
    seRetirement?: SeRetirementResult;
    seHealthInsurance?: SeHealthInsuranceResult;
    form8582?: { activities: readonly PassiveActivityView[] } | undefined;
    form461?: { excessBusinessLossCents: number } | undefined;
  };
  qcd?: QcdResult;
  specialLine16Extras: ScheduleALine16Extras;
  unmergedK1CharitableCashCents: number;
}

export function evaluateNolForAdjustedIncome(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  agiBeforeNolCents: number,
  math: LineMath,
  context: PreNolDeductionContext,
): { nolCarryforward?: NolCarryforwardResult; schedule1Line8aCents: number; warnings: EngineWarning[] } {
  const nolInput = input.nolCarryforward;
  if (!nolInput || (math.line(nolInput.pre2018CarryforwardCents) <= 0 && math.line(nolInput.post2017CarryforwardCents) <= 0)) {
    return { schedule1Line8aCents: 0, warnings: [] };
  }
  const effSources = {
    ...context.sources,
    taxableInterestCents: context.f8815.taxableInterestCents,
    usTreasuryInterestCents: context.f8815.usTreasuryInterestCents,
  };
  const qcdInput = applyQcdScheduleAGuard(input, context.qcd, math).input;
  const { ded } = resolveDeductionsWithIrc1341(input, params, math, agiBeforeNolCents, context.specialLine16Extras, (line16Extras) =>
    calculateFederalDeductions(
      qcdInput,
      params,
      math,
      effSources,
      agiBeforeNolCents,
      context.adj,
      line16Extras,
      context.unmergedK1CharitableCashCents,
      true,
    ),
  );
  const taxableBeforeNolCents = Math.max(0, sumSafeCents([agiBeforeNolCents, -ded.deductionCents, -ded.obbbDeductionsCents]));
  const nolEval = calculateNolCarryforward(nolInput, taxableBeforeNolCents, params, math);
  return {
    ...(nolEval && { nolCarryforward: nolEval.result }),
    schedule1Line8aCents: nolEval?.result.schedule1Line8aCents ?? 0,
    warnings: nolEval?.warnings ?? [],
  };
}
