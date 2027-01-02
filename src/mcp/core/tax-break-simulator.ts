import { sumSafeCents } from "../../tax/core/index.js";
import type { StateCode, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { calculateReturn } from "../../tax/engine.js";
import { form1040BalanceLines } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { deriveTaxBreakPatchHint, type TaxBreakPatchHint, type TaxBreakPatchHintContext } from "./tax-break-shapes.js";

export type ProbePatch = (draft: TaxReturnInputDraft) => void;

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
  if (result.stateReturns && result.stateReturns.length > 0) {
    return result.stateReturns.filter((entry) => entry.status === "calculated");
  }
  return result.state.status === "calculated" ? [result.state] : [];
}

function stateNetBalanceCents(result: TaxCalculationResult, code: StateCode): number | null {
  const entry = calculatedStates(result).find((state) => state.code === code);
  if (!entry) return null;
  return sumSafeCents([entry.refundCents, -entry.amountOwedCents]);
}

function netRefundOrOwedCents(result: TaxCalculationResult): number {
  const balance = form1040BalanceLines(result.federal);
  const stateBalances = calculatedStates(result).map((state) => sumSafeCents([state.refundCents, -state.amountOwedCents]));
  return sumSafeCents([balance.refundCents, -balance.owedCents, ...stateBalances]);
}

function simulateTaxBreakBenefitCents(
  input: TaxReturnInput,
  baseline: TaxCalculationResult,
  patch: ProbePatch,
  scope: "federal" | StateCode = "federal",
): number {
  const draft: TaxReturnInputDraft = structuredClone(input);
  patch(draft);
  const probed = calculateReturn(draft);
  if (scope !== "federal") {
    const baseState = stateNetBalanceCents(baseline, scope);
    const probedState = stateNetBalanceCents(probed, scope);
    if (baseState === null || probedState === null) return 0;
    return Math.max(0, sumSafeCents([probedState, -baseState]));
  }
  const delta = sumSafeCents([netRefundOrOwedCents(probed), -netRefundOrOwedCents(baseline)]);
  return Math.max(0, delta);
}

export function evaluateTaxBreakCandidate(
  input: TaxReturnInput,
  baseline: TaxCalculationResult,
  spec: SimulatedBreakSpec,
): EligibleTaxBreak | null {
  const benefitCents = simulateTaxBreakBenefitCents(input, baseline, spec.patch, spec.scope);
  if (benefitCents <= 0) return null;
  const isJoint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const patchHint = deriveTaxBreakPatchHint(spec.inputField, isJoint, spec.hintContext);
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
