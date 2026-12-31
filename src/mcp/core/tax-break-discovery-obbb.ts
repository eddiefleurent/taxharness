import {
  isPrimaryAtLeastAge,
  isSpouseAtLeastAge,
  linearPhaseoutCents,
  type ReturnTaxParams,
  rateToRational,
  resolvedObbbOvertimeCents,
  steppedPhaseoutCents,
  type TaperRounding,
} from "../../tax/core/index.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { obbbFieldProbePatch, obbbSeniorProbePatch } from "./tax-break-probes.js";
import type { ProbePatch } from "./tax-break-simulator.js";

interface ObbbDiscoveryInput {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  params: ReturnTaxParams;
  joint: boolean;
  agiCents: number;
  earnedIncomeCents: number;
  obbbMagiCents: number;
  rounding: TaperRounding;
  addSimulated: (id: string, title: string, question: string, inputField: string, patch: ProbePatch) => void;
}

export function discoverObbbTaxBreaks(arg: ObbbDiscoveryInput): void {
  const { input, result, params, joint, agiCents, earnedIncomeCents, obbbMagiCents, rounding, addSimulated } = arg;
  const obbb = params.federal.obbbDeductions?.[params.filingStatus];
  if (!obbb) return;
  const stepCap = (c: typeof obbb.tips, mode: "floor" | "ceil") =>
    c.ok
      ? steppedPhaseoutCents({
          maxCents: c.max,
          floorCents: 0,
          incomeCents: obbbMagiCents,
          startCents: c.at,
          stepCents: c.step,
          dropPerStepCents: c.drop,
          stepMode: mode,
        })
      : 0;
  const tipsCap = (input.obbbDeductions?.qualifiedTipsCents ?? 0) <= 0 && earnedIncomeCents > 0 ? stepCap(obbb.tips, "floor") : 0;
  if (tipsCap > 0) {
    addSimulated(
      "obbb_tips",
      "Qualified Tips Deduction",
      "Did you earn qualified cash or charged tips in an eligible tipped occupation this year?",
      "obbbDeductions.qualifiedTipsCents",
      obbbFieldProbePatch("qualifiedTipsCents", obbb.tips.max),
    );
  }
  const otUsed = resolvedObbbOvertimeCents(input.obbbDeductions, params.includesSpouseWages) > 0;
  const otCap = !otUsed && result.federal.wagesCents > 0 ? stepCap(obbb.overtime, "floor") : 0;
  if (otCap > 0) {
    addSimulated(
      "obbb_overtime",
      "Qualified Overtime Deduction",
      "Did you earn FLSA-qualified overtime pay (the premium half-time portion) on your W-2 this year?",
      "obbbDeductions.qualifiedOvertimeCents",
      obbbFieldProbePatch("qualifiedOvertimeCents", obbb.overtime.max),
    );
  }
  const unknownP = input.primaryAge === undefined && !isPrimaryAtLeastAge(input, 65);
  const unknownS = joint && input.spouseAge === undefined && !isSpouseAtLeastAge(input, 65);
  if (obbb.senior.ok && (unknownP || unknownS)) {
    const { num: rateNum, den: rateDen } = rateToRational(obbb.senior.rate);
    const per = linearPhaseoutCents({
      maxCents: obbb.senior.per,
      floorCents: 0,
      incomeCents: obbbMagiCents,
      startCents: obbb.senior.at,
      rateNum,
      rateDen,
      rounding,
    });
    if (per > 0) {
      addSimulated(
        "obbb_senior",
        "Senior 65+ Additional Deduction",
        "Were you (or your spouse, if joint) age 65 or older by the end of the tax year?",
        unknownP ? "primaryAge" : "spouseAge",
        obbbSeniorProbePatch(unknownP, unknownS),
      );
    }
  }
  const autoCap = (input.obbbDeductions?.qualifiedAutoLoanInterestCents ?? 0) <= 0 ? stepCap(obbb.auto, "ceil") : 0;
  if (autoCap > 0) {
    addSimulated(
      "obbb_auto_loan_interest",
      "Qualified Auto-Loan Interest Deduction",
      "Did you pay interest on a loan for a new US-assembled personal-use vehicle this year?",
      "obbbDeductions.qualifiedAutoLoanInterestCents",
      obbbFieldProbePatch("qualifiedAutoLoanInterestCents", obbb.auto.max),
    );
  }
  if (
    obbb.charityCap > 0 &&
    result.federal.deductionUsed === "standard" &&
    (result.federal.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0) <= 0 &&
    (input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0) <= 0 &&
    (input.scheduleA?.charitableCashCents ?? 0) <= 0
  ) {
    const cap = Math.min(obbb.charityCap, Math.floor((Math.max(0, agiCents) * 3) / 5));
    if (cap > 0) {
      addSimulated(
        "obbb_non_itemizer_charitable",
        "Non-Itemizer Charitable Cash Deduction",
        "Did you make cash donations to qualified charities even though you take the standard deduction?",
        "obbbDeductions.nonItemizerCharitableCashCents",
        obbbFieldProbePatch("nonItemizerCharitableCashCents", obbb.charityCap),
      );
    }
  }
}
