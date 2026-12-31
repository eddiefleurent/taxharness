import {
  includedSsa1099s,
  individualBreaksParamsFor,
  isPrimaryAtLeastAge,
  isSpouseAtLeastAge,
  linearPhaseoutCents,
  makeLineMath,
  type ReturnTaxParams,
  rateToRational,
  resolveForm2555MagiContext,
  resolveTerritoryExclusionMagiContext,
  steppedPhaseoutCents,
  sumSafeCents,
  taperRoundingFor,
} from "./core/index.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";
import { calculateReturnWithState } from "./core-engine.js";
import type { TaxCalculationResult } from "./results.js";
import { resolveRegisteredStateModule } from "./states/client.js";

interface IraEligibility {
  primaryEligible: boolean;
  spouseEligible: boolean;
  iraMagiCents: number;
}

interface HsaEligibility {
  primaryEligible: boolean;
  spouseEligible: boolean;
}

export function resolveMagiAddBacks(input: TaxReturnInputDraft, result: TaxCalculationResult | null): { f2555: number; terr: number } {
  const math = makeLineMath(input.roundingMode ?? "wholeDollar");
  const f2555 = resolveForm2555MagiContext(input, math, result?.federal.form2555).totalSection911AddBackCents;
  const terr = resolveTerritoryExclusionMagiContext(input, math).totalTerritoryAddBackCents;
  return { f2555, terr };
}

export function evaluateIraEligibility(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult | null,
  params: ReturnTaxParams,
  agiCents: number,
  f2555: number,
): IraEligibility {
  const joint = params.includesSpouseWages;
  const ira = individualBreaksParamsFor(input.taxYear).ira;
  const rawRules = ira.byStatus[params.filingStatus];
  const rules = rawRules.mfsLivedApartUsesSingleRules && input.mfsLivedApartAllYear === true ? ira.byStatus.single : rawRules;
  const w2s = input.w2s ?? [];
  const w2Cov = (owner: "primary" | "spouse") => w2s.some((w) => w.owner === owner && w.box13?.retirementPlan === true);
  const seRet = result?.federal.individualBreaks?.seRetirement;
  const seRetPrimary =
    (seRet !== undefined && seRet.owner !== "spouse" && seRet.deductionCents > 0) ||
    (input.iraDeduction?.primary?.seRetirementDeductionCents ?? 0) > 0;
  const seRetSpouse =
    (joint && seRet !== undefined && seRet.owner === "spouse" && seRet.deductionCents > 0) ||
    (input.iraDeduction?.spouse?.seRetirementDeductionCents ?? 0) > 0;
  const pCov = Boolean(input.iraDeduction?.primary?.coveredByWorkplacePlan || w2Cov("primary") || seRetPrimary);
  const sCov =
    !params.isQualifyingSurvivingSpouse &&
    Boolean(
      input.iraDeduction?.spouse?.coveredByWorkplacePlan ||
        input.iraDeduction?.spouseCoveredByWorkplacePlan ||
        (joint && w2Cov("spouse")) ||
        seRetSpouse,
    );
  const pRange = pCov ? rules.coveredPhaseout : sCov ? rules.nonCoveredSpouseCoveredPhaseout : null;
  const sRange = joint ? (sCov ? rules.coveredPhaseout : pCov ? rules.nonCoveredSpouseCoveredPhaseout : null) : null;
  const beforeStudentLoan = sumSafeCents([agiCents, result?.federal.individualBreaks?.studentLoanInterest?.deductionCents ?? 0]);
  const appliedBond = result?.federal.form8815?.appliedExclusionCents ?? 0;
  const bondAdd = Math.max(
    input.iraDeduction?.excludedSavingsBondInterestCents ?? 0,
    input.form8582MagiAdjustments?.excludedSavingsBondInterestCents ?? 0,
  );
  const adoptAdd = Math.max(
    input.iraDeduction?.excludedEmployerAdoptionBenefitsCents ?? 0,
    input.form8815?.excludedEmployerAdoptionBenefitsCents ?? 0,
    input.form8582MagiAdjustments?.excludedEmployerAdoptionBenefitsCents ?? 0,
  );
  const iraMagiCents =
    result?.federal.individualBreaks?.iraDeduction?.magiCents ??
    sumSafeCents([beforeStudentLoan, f2555, Math.max(appliedBond, bondAdd), adoptAdd]);
  return {
    primaryEligible: pRange === null || iraMagiCents < pRange.endCents,
    spouseEligible: joint && (sRange === null || iraMagiCents < sRange.endCents),
    iraMagiCents,
  };
}

export function evaluateHsaEligibility(input: TaxReturnInputDraft, params: ReturnTaxParams): HsaEligibility {
  const joint = params.includesSpouseWages;
  const ssa1099s = includedSsa1099s(input.ssa1099s ?? [], joint);
  const primaryMedicare = isPrimaryAtLeastAge(input, 65) && ssa1099s.some((s) => s.recipient !== "spouse");
  const spouseMedicare = joint && isSpouseAtLeastAge(input, 65) && ssa1099s.some((s) => s.recipient === "spouse");
  return {
    primaryEligible: input.primaryClaimable !== true && !primaryMedicare,
    spouseEligible: joint && input.spouseClaimable !== true && !spouseMedicare,
  };
}

function calculatedStates(result: TaxCalculationResult) {
  if (result.stateReturns && result.stateReturns.length > 0) {
    return result.stateReturns.filter((entry) => entry.status === "calculated" && entry.formName !== null);
  }
  return result.state.status === "calculated" && result.state.formName !== null ? [result.state] : [];
}

function netRefundOrOwedCents(result: TaxCalculationResult, stateCodes: ReadonlySet<string>): number {
  const stateBalances = calculatedStates(result)
    .filter((state) => stateCodes.has(state.code))
    .map((state) => sumSafeCents([state.refundCents, -state.amountOwedCents]));
  return sumSafeCents([result.federal.refundOrOwedCents, ...stateBalances]);
}

function buildObbbProbeDrafts(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult | null,
  params: ReturnTaxParams,
  agiCents: number,
  f2555: number,
  terr: number,
): TaxReturnInputDraft[] {
  const obbb = params.federal.obbbDeductions?.[params.filingStatus];
  if (!obbb) return [];
  const wagesCents = result?.federal.wagesCents ?? 0;
  const earnedIncomeCents = result
    ? Math.max(0, sumSafeCents([wagesCents, result.federal.seNetEarningsCents, -result.federal.deductibleHalfSeTaxCents]))
    : 1;
  const magiCents = result?.federal.obbbDeductions?.magiCents ?? sumSafeCents([agiCents, f2555, terr]);
  const stepCap = (c: typeof obbb.tips, mode: "floor" | "ceil") =>
    c.ok
      ? steppedPhaseoutCents({
          maxCents: c.max,
          floorCents: 0,
          incomeCents: magiCents,
          startCents: c.at,
          stepCents: c.step,
          dropPerStepCents: c.drop,
          stepMode: mode,
        })
      : 0;
  const probes: TaxReturnInputDraft[] = [];
  if (
    (input.obbbDeductions?.qualifiedTipsCents ?? 0) <= 0 &&
    (result === null || earnedIncomeCents > 0) &&
    stepCap(obbb.tips, "floor") > 0
  ) {
    probes.push({ ...input, obbbDeductions: { ...input.obbbDeductions, qualifiedTipsCents: obbb.tips.max } });
  }
  const otUsed =
    (input.obbbDeductions?.qualifiedOvertimeCents ?? 0) > 0 ||
    (input.obbbDeductions?.primaryQualifiedOvertimeCents ?? 0) > 0 ||
    (params.includesSpouseWages && (input.obbbDeductions?.spouseQualifiedOvertimeCents ?? 0) > 0);
  if (!otUsed && (result === null || wagesCents > 0) && stepCap(obbb.overtime, "floor") > 0) {
    probes.push({ ...input, obbbDeductions: { ...input.obbbDeductions, qualifiedOvertimeCents: obbb.overtime.max } });
  }
  const unknownP = input.primaryAge === undefined && !isPrimaryAtLeastAge(input, 65);
  const unknownS = params.includesSpouseWages && input.spouseAge === undefined && !isSpouseAtLeastAge(input, 65);
  if (obbb.senior.ok && (unknownP || unknownS)) {
    const { num: rateNum, den: rateDen } = rateToRational(obbb.senior.rate);
    const rounding = taperRoundingFor(makeLineMath(input.roundingMode ?? "wholeDollar"));
    const per = linearPhaseoutCents({
      maxCents: obbb.senior.per,
      floorCents: 0,
      incomeCents: magiCents,
      startCents: obbb.senior.at,
      rateNum,
      rateDen,
      rounding,
    });
    if (per > 0) {
      probes.push({ ...input, ...(unknownP ? { primaryAge: 65 } : {}), ...(unknownS ? { spouseAge: 65 } : {}) });
    }
  }
  if ((input.obbbDeductions?.qualifiedAutoLoanInterestCents ?? 0) <= 0 && stepCap(obbb.auto, "ceil") > 0) {
    probes.push({ ...input, obbbDeductions: { ...input.obbbDeductions, qualifiedAutoLoanInterestCents: obbb.auto.max } });
  }
  if (
    obbb.charityCap > 0 &&
    (result === null ||
      (result.federal.deductionUsed === "standard" &&
        (result.federal.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0) <= 0 &&
        (input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0) <= 0 &&
        (input.scheduleA?.charitableCashCents ?? 0) <= 0 &&
        agiCents > 0))
  ) {
    probes.push({ ...input, obbbDeductions: { ...input.obbbDeductions, nonItemizerCharitableCashCents: obbb.charityCap } });
  }
  return probes;
}

export function hasAvailableObbbOpportunity(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult | null,
  params: ReturnTaxParams,
  agiCents: number,
  f2555: number,
  terr: number,
): boolean {
  const obbb = params.federal.obbbDeductions?.[params.filingStatus];
  if (!obbb) return false;
  if (result !== null) {
    const hasFederalTax = sumSafeCents([result.federal.incomeTaxCents, result.federal.amtCents]) > 0;
    if (hasFederalTax && (result.federal.obbbDeductions?.seniorDeductionCents ?? 0) > 0) return true;
  }
  const probes = buildObbbProbeDrafts(input, result, params, agiCents, f2555, terr);
  if (result === null) return probes.length > 0;
  return probes.some((draft) => {
    const probed = calculateReturnWithState(draft, resolveRegisteredStateModule);
    const stateCodes = new Set(calculatedStates(probed).map((state) => state.code));
    return netRefundOrOwedCents(probed, stateCodes) > netRefundOrOwedCents(result, stateCodes);
  });
}
