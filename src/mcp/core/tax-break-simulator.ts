import { sumSafeCents } from "../../tax/core/index.js";
import type { StateCode, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { calculateReturnWithState, form1040BalanceLines } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { resolveRegisteredStateModule } from "../../tax/states/client.js";
import type { TaxBreakPatchHint, TaxBreakPatchHintContext } from "./tax-break-shapes.js";

export type ProbePatch = (draft: TaxReturnInputDraft) => void;

export type PatchHintDeriver = (
  inputField: string,
  joint?: boolean,
  hintContext?: TaxBreakPatchHintContext,
) => TaxBreakPatchHint | undefined;

interface SimulatedBreakSpec {
  id: string;
  title: string;
  scope: "federal" | StateCode;
  question: string;
  inputField: string;
  patch: ProbePatch;
  hintContext?: TaxBreakPatchHintContext;
}

export interface EligibleTaxBreak {
  id: string;
  title: string;
  scope: "federal" | StateCode;
  question: string;
  inputField: string;
  maxPotentialBenefitCents: number | null;
  patchHint?: TaxBreakPatchHint;
}

function calculatedStates(result: TaxCalculationResult) {
  const entries =
    result.stateReturns && result.stateReturns.length > 0
      ? result.stateReturns.filter((entry) => entry.status === "calculated")
      : result.state.status === "calculated"
        ? [result.state]
        : [];
  return entries.filter((entry) => entry.code !== "none" && resolveRegisteredStateModule(entry.code) !== undefined);
}

function stateNetBalanceCents(result: TaxCalculationResult, code: StateCode): number | null {
  const entry = calculatedStates(result).find((state) => state.code === code);
  if (!entry) return null;
  return sumSafeCents([entry.refundCents, -entry.amountOwedCents]);
}

function netRefundOrOwedCents(result: TaxCalculationResult, stateCodes?: ReadonlySet<StateCode>): number {
  const balance = form1040BalanceLines(result.federal);
  const stateBalances = calculatedStates(result)
    .filter((state) => !stateCodes || stateCodes.has(state.code))
    .map((state) => sumSafeCents([state.refundCents, -state.amountOwedCents]));
  return sumSafeCents([balance.refundCents, -balance.owedCents, ...stateBalances]);
}

function simulateTaxBreakBenefitCents(
  input: TaxReturnInput,
  baseline: TaxCalculationResult,
  patch: ProbePatch,
  scope: "federal" | StateCode = "federal",
): number {
  if (scope !== "federal" && scope !== "none" && resolveRegisteredStateModule(scope) === undefined) return 0;
  const draft: TaxReturnInputDraft = structuredClone(input);
  patch(draft);
  const probed = calculateReturnWithState(draft, resolveRegisteredStateModule);
  if (scope !== "federal") {
    const baseState = stateNetBalanceCents(baseline, scope);
    const probedState = stateNetBalanceCents(probed, scope);
    if (baseState === null || probedState === null) return 0;
    return Math.max(0, sumSafeCents([probedState, -baseState]));
  }
  const probedStateCodes = new Set(calculatedStates(probed).map((state) => state.code));
  const delta = sumSafeCents([netRefundOrOwedCents(probed, probedStateCodes), -netRefundOrOwedCents(baseline, probedStateCodes)]);
  return Math.max(0, delta);
}

export function evaluateTaxBreakCandidate(
  input: TaxReturnInput,
  baseline: TaxCalculationResult,
  spec: SimulatedBreakSpec,
  derivePatchHint?: PatchHintDeriver,
): EligibleTaxBreak | null {
  const benefitCents = simulateTaxBreakBenefitCents(input, baseline, spec.patch, spec.scope);
  if (benefitCents <= 0) return null;
  const isJoint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const patchHint = derivePatchHint?.(spec.inputField, isJoint, spec.hintContext);
  return {
    id: spec.id,
    title: spec.title,
    scope: spec.scope,
    question: spec.question,
    inputField: spec.inputField,
    maxPotentialBenefitCents: benefitCents,
    ...(patchHint !== undefined ? { patchHint } : {}),
  };
}
