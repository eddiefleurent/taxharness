import {
  EIC_FILING_STATUS_RULES,
  EIC_YEAR_PARAMS,
  individualBreaksParamsFor,
  isPrimaryAtLeastAge,
  isSpouseAtLeastAge,
  makeLineMath,
  nonJointFilingStatus,
  type ReturnTaxParams,
  resolveForm2555MagiContext,
  resolveTerritoryExclusionMagiContext,
  studentLoanExclusionAddBackCents,
  sumSafeCents,
  taperRoundingFor,
  taxParamsFor,
} from "../../tax/core/index.js";
import type { FilingStatus, TaxReturnInput } from "../../tax/core/schemas.js";
import { evaluateHsaEligibility, evaluateIraEligibility } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { discoverModeledFederalTaxBreaks } from "./tax-break-discovery-modeled.js";
import { discoverObbbTaxBreaks } from "./tax-break-discovery-obbb.js";
import { discoverStateTaxBreaks, type EligibleTaxBreak } from "./tax-break-discovery-states.js";
import {
  dependentCareProbePatch,
  educationCreditsProbePatch,
  educatorExpensesProbePatch,
  eitcProbePatch,
  hsaProbePatch,
  saversCreditProbePatch,
  studentLoanProbePatch,
  traditionalIraProbePatch,
} from "./tax-break-probes.js";
import type { TaxBreakPatchHintContext } from "./tax-break-shapes.js";
import { evaluateTaxBreakCandidate, type PatchHintDeriver, type ProbePatch } from "./tax-break-simulator.js";

export type { EligibleTaxBreak } from "./tax-break-discovery-states.js";

const d = (dollars: number): number => dollars * 100;
const EDU_PHASEOUT_SINGLE = { eligible: true, startCents: d(80_000), endCents: d(90_000) } as const;
const EDU_PHASEOUT_BY_STATUS: Record<FilingStatus, { eligible: boolean; startCents: number; endCents: number }> = {
  single: EDU_PHASEOUT_SINGLE,
  hoh: EDU_PHASEOUT_SINGLE,
  mfj: { eligible: true, startCents: d(160_000), endCents: d(180_000) },
  mfs: { eligible: false, startCents: 0, endCents: 0 },
};

interface Ctx {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  params: ReturnTaxParams;
  nonJointStatus: FilingStatus;
  joint: boolean;
  agiCents: number;
  earnedIncomeCents: number;
  taxLimitCents: number;
  hasSection911Benefit: boolean;
  f2555AddBack: number;
  obbbMagiCents: number;
  studentLoanMagiCents: number;
  eicInvIncomeCents: number;
  eicKids: number;
  carePersons: number;
  hasDepRoster: boolean;
}

interface TaxBreakDiscoveryOptions {
  derivePatchHint?: PatchHintDeriver;
}

function buildCtx(input: TaxReturnInput, result: TaxCalculationResult): Ctx {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const math = makeLineMath(input.roundingMode);
  const f2555Ctx = resolveForm2555MagiContext(input, math, result.federal.form2555);
  const f2555 = f2555Ctx.totalSection911AddBackCents;
  const terr = resolveTerritoryExclusionMagiContext(input, math).totalTerritoryAddBackCents;
  let eicKids = 0;
  let carePersons = 0;
  for (const dep of input.federalDependentCredits?.dependents ?? []) {
    const disabled = dep.isDisabled === true || dep.eicDetails?.disabled === true;
    const age = dep.age ?? (dep.eicDetails?.birthYear !== undefined ? input.taxYear - dep.eicDetails.birthYear : undefined);
    if (disabled || (age !== undefined && age < 13)) carePersons += 1;
    if (dep.eicDetails?.qualifyingForEic === false) continue;
    if (disabled || (age !== undefined && (age < 19 || (age < 24 && dep.eicDetails?.studentUnder24 === true)))) eicKids += 1;
    else if (age === undefined && dep.qualifyingChildUnder17 === true) eicKids += 1;
  }
  if (params.includesSpouseWages && input.spouseIncapableOfSelfCare === true) carePersons += 1;
  const agiCents = result.federal.agiCents;
  const beforeStudentLoan = sumSafeCents([agiCents, result.federal.individualBreaks?.studentLoanInterest?.deductionCents ?? 0]);
  const appliedBond = result.federal.form8815?.appliedExclusionCents ?? 0;
  const scheduleD = result.federal.scheduleD;
  return {
    input,
    result,
    params,
    nonJointStatus: nonJointFilingStatus(params),
    joint: params.includesSpouseWages,
    agiCents,
    earnedIncomeCents: Math.max(
      0,
      sumSafeCents([result.federal.wagesCents, result.federal.seNetEarningsCents, -result.federal.deductibleHalfSeTaxCents]),
    ),
    taxLimitCents: Math.max(0, sumSafeCents([result.federal.incomeTaxCents, result.federal.amtCents])),
    hasSection911Benefit: f2555Ctx.hasSection911Benefit,
    f2555AddBack: f2555,
    obbbMagiCents: result.federal.obbbDeductions?.magiCents ?? sumSafeCents([agiCents, f2555, terr]),
    studentLoanMagiCents: sumSafeCents([beforeStudentLoan, f2555, terr, studentLoanExclusionAddBackCents(input, appliedBond, math)]),
    eicInvIncomeCents: sumSafeCents([
      Math.max(0, result.federal.taxableInterestCents),
      Math.max(0, result.federal.taxExemptInterestCents),
      Math.max(0, result.federal.ordinaryDividendsCents),
      Math.max(0, sumSafeCents([scheduleD.allowableCapitalGainLossCents, -Math.max(0, scheduleD.form4797Section1231GainLossCents)])),
      Math.max(0, result.federal.eicScheduleEInvestmentIncomeCents ?? 0),
    ]),
    eicKids,
    carePersons: input.dependentCareQualifyingPersons ?? carePersons,
    hasDepRoster: input.federalDependentCredits !== undefined,
  };
}

function bothClaimable(ctx: Ctx): boolean {
  return ctx.input.primaryClaimable === true && (!ctx.joint || ctx.input.spouseClaimable === true);
}

function discoverFederalBreaks(ctx: Ctx, derivePatchHint?: PatchHintDeriver): EligibleTaxBreak[] {
  const breaks: EligibleTaxBreak[] = [];
  const { input, result, params, nonJointStatus, joint, agiCents } = ctx;
  const anyClaimable = input.primaryClaimable === true || (joint && input.spouseClaimable === true);
  const yearParams = individualBreaksParamsFor(input.taxYear);
  const rounding = taperRoundingFor(makeLineMath(input.roundingMode));
  const addSimulated = (
    id: string,
    title: string,
    question: string,
    inputField: string,
    patch: ProbePatch,
    hintContext?: TaxBreakPatchHintContext,
  ) => {
    const evaluated = evaluateTaxBreakCandidate(
      input,
      result,
      { id, title, scope: "federal", question, inputField, patch, ...(hintContext !== undefined ? { hintContext } : {}) },
      derivePatchHint,
    );
    if (evaluated) breaks.push(evaluated);
  };

  if (input.earnedIncomeCredit === undefined && ctx.earnedIncomeCents > 0) {
    const eicParams = EIC_YEAR_PARAMS[input.taxYear];
    const eicRules = EIC_FILING_STATUS_RULES[nonJointStatus];
    const rawTier = ctx.hasDepRoster ? ctx.eicKids : 0;
    const tier: 0 | 1 | 2 | 3 = rawTier >= 3 ? 3 : rawTier === 2 ? 2 : rawTier === 1 ? 1 : 0;
    const completed = (eicRules.jointThresholds ? eicParams.completedPhaseoutJointCents : eicParams.completedPhaseoutOtherCents)[tier];
    const mfsBlocked = eicRules.mfsRestricted && (tier === 0 || input.mfsLivedApartAllYear === false);
    const primaryAgeBlocked = (input.primaryAge !== undefined && input.primaryAge < 25) || isPrimaryAtLeastAge(input, 65);
    const spouseAgeBlocked = (input.spouseAge !== undefined && input.spouseAge < 25) || isSpouseAtLeastAge(input, 65);
    const ageBlocked = tier === 0 && primaryAgeBlocked && (!joint || spouseAgeBlocked);
    if (
      !ctx.hasSection911Benefit &&
      !mfsBlocked &&
      !ageBlocked &&
      !(tier === 0 && anyClaimable) &&
      ctx.eicInvIncomeCents <= eicParams.investmentIncomeLimitCents &&
      agiCents < completed &&
      ctx.earnedIncomeCents < completed
    ) {
      addSimulated(
        "eitc",
        "Earned Income Tax Credit (EITC)",
        "Do all filers and qualifying children meet the EITC residency, age, and work-eligible SSN rules?",
        "earnedIncomeCredit",
        eitcProbePatch(tier, nonJointStatus === "mfs" && input.mfsLivedApartAllYear !== false),
      );
    }
  }

  if (input.saversCredit === undefined && ctx.taxLimitCents > 0 && !bothClaimable(ctx)) {
    const primaryIneligible = input.primaryClaimable === true || (input.primaryAge !== undefined && input.primaryAge < 18);
    const spouseIneligible = !joint || input.spouseClaimable === true || (input.spouseAge !== undefined && input.spouseAge < 18);
    const lim = yearParams.saversCredit[nonJointStatus];
    const saversMagi = ctx.obbbMagiCents;
    const pct =
      saversMagi <= lim.fiftyPercentCents ? 50 : saversMagi <= lim.twentyPercentCents ? 20 : saversMagi <= lim.tenPercentCents ? 10 : 0;
    if (!(primaryIneligible && spouseIneligible) && pct > 0) {
      addSimulated(
        "savers_credit",
        "Saver's Credit (Form 8880)",
        "Did you make eligible retirement plan or IRA contributions this year (and were not a full-time student)?",
        "saversCredit",
        saversCreditProbePatch(yearParams.saversContributionBaseCents, joint, !primaryIneligible, joint && !spouseIneligible),
      );
    }
  }

  const careCfg = params.federal.form2441[params.filingStatus];
  if (
    input.dependentCareExpensesCents <= 0 &&
    result.federal.childAndDependentCareCreditCents <= 0 &&
    !(careCfg.mfsNeedsEx && !input.dependentCareMfsException) &&
    ctx.carePersons > 0 &&
    ctx.earnedIncomeCents > 0 &&
    ctx.taxLimitCents > 0
  ) {
    addSimulated(
      "child_dependent_care_credit",
      "Child and Dependent Care Credit (Form 2441)",
      "Did you pay daycare, preschool, or care expenses so you (and your spouse, if joint) could work or look for work?",
      "dependentCareExpensesCents",
      dependentCareProbePatch(ctx.carePersons >= 2 ? careCfg.twoLimit : careCfg.oneLimit),
    );
  }

  const eduRow = EDU_PHASEOUT_BY_STATUS[nonJointStatus];
  if (
    (!input.form8863 || input.form8863.students.length === 0) &&
    eduRow.eligible &&
    !anyClaimable &&
    ctx.obbbMagiCents < eduRow.endCents
  ) {
    addSimulated(
      "education_credits",
      "Education Credits (AOTC / LLC, Form 8863)",
      "Did you, your spouse, or a dependent pay qualified college tuition or receive Form 1098-T this year?",
      "form8863.students",
      educationCreditsProbePatch(),
    );
  }

  const iraUsed =
    (input.iraDeduction?.primary?.traditionalContributionCents ?? 0) > 0 ||
    (input.iraDeduction?.spouse?.traditionalContributionCents ?? 0) > 0 ||
    (result.federal.individualBreaks?.iraDeduction?.deductionCents ?? 0) > 0;
  if (!iraUsed && ctx.earnedIncomeCents > 0) {
    const ira = yearParams.ira;
    const { primaryEligible: pOk, spouseEligible: sOk } = evaluateIraEligibility(input, result, params, agiCents, ctx.f2555AddBack);
    if (pOk || sOk) {
      const pRoth = input.iraDeduction?.primary?.rothContributionCents ?? 0;
      const sRoth = input.iraDeduction?.spouse?.rothContributionCents ?? 0;
      const pCap = pOk
        ? Math.max(0, sumSafeCents([ira.contributionLimitCents, isPrimaryAtLeastAge(input, 50) ? ira.catchUpLimitCents : 0, -pRoth]))
        : 0;
      const sCap = sOk
        ? Math.max(0, sumSafeCents([ira.contributionLimitCents, isSpouseAtLeastAge(input, 50) ? ira.catchUpLimitCents : 0, -sRoth]))
        : 0;
      const pProbe = Math.min(pCap, ctx.earnedIncomeCents);
      const sProbe = Math.min(sCap, Math.max(0, sumSafeCents([ctx.earnedIncomeCents, -pProbe])));
      if (pProbe > 0 || sProbe > 0) {
        const inputField =
          pProbe <= 0 && sProbe > 0
            ? "iraDeduction.spouse.traditionalContributionCents"
            : "iraDeduction.primary.traditionalContributionCents";
        addSimulated(
          "traditional_ira",
          "Traditional IRA Deduction",
          "Did you make (or plan to make before the filing deadline) deductible traditional IRA contributions for this tax year?",
          inputField,
          traditionalIraProbePatch(pProbe, sProbe),
        );
      }
    }
  }

  const hsaUsed =
    input.hsa !== undefined ||
    (result.federal.hsa?.primary?.employerBox12WCents ?? 0) > 0 ||
    (result.federal.hsa?.spouse?.employerBox12WCents ?? 0) > 0;
  const { primaryEligible: primaryHsaEligible, spouseEligible: spouseHsaEligible } = evaluateHsaEligibility(input, params);
  if (!hsaUsed && (primaryHsaEligible || spouseHsaEligible)) {
    const depCount = input.federalDependentCredits?.dependents?.length ?? 0;
    const coverage = joint || depCount > 0 ? "family" : "self";
    const baseLimitCents = coverage === "family" ? params.federal.hsa.family : params.federal.hsa.self;
    const spouseOnlyHsa = !primaryHsaEligible && spouseHsaEligible;
    const medicareNote =
      (primaryHsaEligible && isPrimaryAtLeastAge(input, 65)) || (spouseHsaEligible && isSpouseAtLeastAge(input, 65))
        ? " Note: enrolling in Medicare (typical at age 65+) disqualifies new HSA contributions."
        : "";
    const hsaQuestion = spouseOnlyHsa
      ? `Only your spouse is HSA-eligible on this return. Was your spouse covered by an HSA-eligible high-deductible health plan and able to make direct HSA contributions? Set hsa.spouseCoverage and hsa.spouseDirectContributionsCents (and set hsa.eligibleMonths and hsa.directContributionsCents to 0).${medicareNote}`
      : `Were you covered by an HSA-eligible high-deductible health plan and able to make direct HSA contributions?${medicareNote}`;
    addSimulated(
      "hsa_contribution",
      "HSA Contribution Deduction (Form 8889)",
      hsaQuestion,
      "hsa",
      hsaProbePatch({
        coverage,
        baseLimitCents,
        catchUpCents: params.federal.hsa.catchUpCents,
        primaryEligible: primaryHsaEligible,
        spouseEligible: spouseHsaEligible,
        primaryAtLeast55: isPrimaryAtLeastAge(input, 55),
        spouseAtLeast55: isSpouseAtLeastAge(input, 55),
      }),
      spouseOnlyHsa ? { owner: "spouse" } : undefined,
    );
  }

  if (
    input.studentLoanInterest?.disqualified !== true &&
    (input.studentLoanInterest?.interestPaidCents ?? 0) <= 0 &&
    (input.studentLoanInterest?.spouseInterestPaidCents ?? 0) <= 0 &&
    (input.form1098Es?.length ?? 0) === 0 &&
    (result.federal.individualBreaks?.studentLoanInterest?.deductionCents ?? 0) <= 0 &&
    !anyClaimable
  ) {
    const po = yearParams.studentLoanPhaseout[nonJointStatus];
    if (po && ctx.studentLoanMagiCents < po.endCents) {
      addSimulated(
        "student_loan_interest",
        "Student Loan Interest Deduction",
        "Did you pay interest on a qualified student loan (Form 1098-E) this year?",
        "studentLoanInterest.interestPaidCents",
        studentLoanProbePatch(yearParams.studentLoanInterestMaxCents),
      );
    }
  }

  const eduExpUsed = (input.educatorExpenses?.primaryExpensesCents ?? 0) > 0 || (input.educatorExpenses?.spouseExpensesCents ?? 0) > 0;
  const primaryEducatorEligible = input.educatorExpenses?.primaryEligibleEducator !== false;
  const spouseEducatorEligible = joint && input.educatorExpenses?.spouseEligibleEducator !== false;
  if (!eduExpUsed && (primaryEducatorEligible || spouseEducatorEligible) && result.federal.wagesCents > 0) {
    const inputField =
      !primaryEducatorEligible && spouseEducatorEligible ? "educatorExpenses.spouseExpensesCents" : "educatorExpenses.primaryExpensesCents";
    addSimulated(
      "educator_expenses",
      "Educator Expenses Deduction",
      "Are you (or your spouse, if joint) an eligible K-12 educator with unreimbursed classroom expenses?",
      inputField,
      educatorExpensesProbePatch(yearParams.educatorExpenseCapCents, primaryEducatorEligible, spouseEducatorEligible),
    );
  }

  discoverModeledFederalTaxBreaks({ input, result, params, joint, yearParams, taxLimitCents: ctx.taxLimitCents, addSimulated });

  discoverObbbTaxBreaks({
    input,
    result,
    params,
    joint,
    agiCents,
    earnedIncomeCents: ctx.earnedIncomeCents,
    obbbMagiCents: ctx.obbbMagiCents,
    rounding,
    addSimulated,
  });

  return breaks;
}

function compareBreaks(a: EligibleTaxBreak, b: EligibleTaxBreak): number {
  const aVal = a.maxPotentialBenefitCents;
  const bVal = b.maxPotentialBenefitCents;
  if (aVal !== null && bVal !== null && aVal !== bVal) return bVal - aVal;
  if (aVal !== null && bVal === null) return -1;
  if (aVal === null && bVal !== null) return 1;
  const aScope = a.scope === "federal" ? 0 : 1;
  const bScope = b.scope === "federal" ? 0 : 1;
  return aScope !== bScope ? aScope - bScope : a.id.localeCompare(b.id);
}

export function discoverEligibleTaxBreaksCore(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  options: TaxBreakDiscoveryOptions = {},
): EligibleTaxBreak[] {
  const ctx = buildCtx(input, result);
  const stateBreaks = discoverStateTaxBreaks({
    input,
    result,
    agiCents: ctx.agiCents,
    joint: ctx.joint,
    nonJointStatus: ctx.nonJointStatus,
    ...(options.derivePatchHint !== undefined ? { derivePatchHint: options.derivePatchHint } : {}),
  });
  return [...discoverFederalBreaks(ctx, options.derivePatchHint), ...stateBreaks].sort(compareBreaks);
}
