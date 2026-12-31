import {
  computeForm2441RatePercent,
  EIC_FILING_STATUS_RULES,
  EIC_YEAR_PARAMS,
  individualBreaksParamsFor,
  isPrimaryAtLeastAge,
  isSpouseAtLeastAge,
  makeLineMath,
  mulRateHalfUp,
  nonJointFilingStatus,
  type ReturnTaxParams,
  rateToRational,
  ratioPhaseoutCents,
  resolveForm2555MagiContext,
  resolveTerritoryExclusionMagiContext,
  studentLoanExclusionAddBackCents,
  sumSafeCents,
  taperRoundingFor,
  taxParamsFor,
} from "../../tax/core/index.js";
import type { FilingStatus, TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { discoverModeledFederalTaxBreaks } from "./tax-break-discovery-modeled.js";
import { discoverObbbTaxBreaks } from "./tax-break-discovery-obbb.js";
import { discoverStateTaxBreaks, type EligibleTaxBreak } from "./tax-break-discovery-states.js";

export type { EligibleTaxBreak } from "./tax-break-discovery-states.js";

const d = (dollars: number): number => dollars * 100;
const EDU_PHASEOUT_SINGLE = { eligible: true, startCents: d(80_000), endCents: d(90_000) } as const;
const EDU_PHASEOUT_BY_STATUS: Record<FilingStatus, { eligible: boolean; startCents: number; endCents: number }> = {
  single: EDU_PHASEOUT_SINGLE,
  hoh: EDU_PHASEOUT_SINGLE,
  mfj: { eligible: true, startCents: d(160_000), endCents: d(180_000) },
  mfs: { eligible: false, startCents: 0, endCents: 0 },
};
const AOTC_MAX_CENTS = d(2_500);

interface Ctx {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  params: ReturnTaxParams;
  nonJointStatus: FilingStatus;
  joint: boolean;
  agiCents: number;
  taxableIncomeCents: number;
  earnedIncomeCents: number;
  taxLimitCents: number;
  rateNum: bigint;
  rateDen: bigint;
  f2555AddBack: number;
  hasSection911Benefit: boolean;
  obbbMagiCents: number;
  iraMagiCents: number;
  studentLoanMagiCents: number;
  eicInvIncomeCents: number;
  eicKids: number;
  carePersons: number;
  hasDepRoster: boolean;
}

function deductionBenefit(cents: number, ctx: Ctx): number | null {
  if (cents <= 0) return 0;
  if (ctx.taxableIncomeCents <= 0 || ctx.rateNum <= 0n) return null;
  return mulRateHalfUp(Math.min(cents, ctx.taxableIncomeCents), ctx.rateNum, ctx.rateDen);
}

function buildCtx(input: TaxReturnInput, result: TaxCalculationResult): Ctx {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const math = makeLineMath(input.roundingMode);
  const f2555Ctx = resolveForm2555MagiContext(input, math, result.federal.form2555);
  const f2555 = f2555Ctx.totalSection911AddBackCents;
  const terr = resolveTerritoryExclusionMagiContext(input, math).totalTerritoryAddBackCents;
  const taxableIncomeCents = Math.max(0, result.federal.taxableIncomeCents);
  const hit = params.federal.ordinaryBrackets.find((b) => taxableIncomeCents <= b.upToCents) ?? params.federal.ordinaryBrackets.at(-1);
  const rate = hit ? rateToRational(hit.rate) : { num: 0n, den: 1n };
  const bondAdd = Math.max(
    input.iraDeduction?.excludedSavingsBondInterestCents ?? 0,
    input.form8582MagiAdjustments?.excludedSavingsBondInterestCents ?? 0,
  );
  const adoptAdd = Math.max(
    input.iraDeduction?.excludedEmployerAdoptionBenefitsCents ?? 0,
    input.form8815?.excludedEmployerAdoptionBenefitsCents ?? 0,
    input.form8582MagiAdjustments?.excludedEmployerAdoptionBenefitsCents ?? 0,
  );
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
    taxableIncomeCents,
    earnedIncomeCents: Math.max(
      0,
      sumSafeCents([result.federal.wagesCents, result.federal.seNetEarningsCents, -result.federal.deductibleHalfSeTaxCents]),
    ),
    taxLimitCents: Math.max(0, sumSafeCents([result.federal.incomeTaxCents, result.federal.amtCents])),
    rateNum: rate.num,
    rateDen: rate.den,
    f2555AddBack: f2555,
    hasSection911Benefit: f2555Ctx.hasSection911Benefit,
    obbbMagiCents: result.federal.obbbDeductions?.magiCents ?? sumSafeCents([agiCents, f2555, terr]),
    iraMagiCents:
      result.federal.individualBreaks?.iraDeduction?.magiCents ??
      sumSafeCents([beforeStudentLoan, f2555, Math.max(appliedBond, bondAdd), adoptAdd]),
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

function discoverFederalBreaks(ctx: Ctx): EligibleTaxBreak[] {
  const breaks: EligibleTaxBreak[] = [];
  const { input, result, params, nonJointStatus, joint, agiCents } = ctx;
  const anyClaimable = input.primaryClaimable === true || (joint && input.spouseClaimable === true);
  const yearParams = individualBreaksParamsFor(input.taxYear);
  const rounding = taperRoundingFor(makeLineMath(input.roundingMode));
  const add = (id: string, title: string, question: string, inputField: string, maxPotentialBenefitCents: number | null) =>
    breaks.push({ id, title, scope: "federal", question, inputField, maxPotentialBenefitCents });
  const pushDed = (id: string, title: string, question: string, inputField: string, capCents: number) =>
    add(id, title, question, inputField, deductionBenefit(capCents, ctx));

  if (input.earnedIncomeCredit === undefined && ctx.earnedIncomeCents > 0) {
    const eicParams = EIC_YEAR_PARAMS[input.taxYear];
    const eicRules = EIC_FILING_STATUS_RULES[nonJointStatus];
    const rawTier = ctx.hasDepRoster ? ctx.eicKids : 0;
    const tier: 0 | 1 | 2 | 3 = rawTier >= 3 ? 3 : rawTier === 2 ? 2 : rawTier === 1 ? 1 : 0;
    const completed = (eicRules.jointThresholds ? eicParams.completedPhaseoutJointCents : eicParams.completedPhaseoutOtherCents)[tier];
    const mfsBlocked = eicRules.mfsRestricted && (tier === 0 || input.mfsLivedApartAllYear === false);
    const ageBlocked =
      tier === 0 &&
      input.primaryAge !== undefined &&
      (input.primaryAge < 25 || input.primaryAge > 64) &&
      (!joint || (input.spouseAge !== undefined && (input.spouseAge < 25 || input.spouseAge > 64)));
    if (
      !ctx.hasSection911Benefit &&
      !mfsBlocked &&
      !ageBlocked &&
      !(tier === 0 && anyClaimable) &&
      ctx.eicInvIncomeCents <= eicParams.investmentIncomeLimitCents &&
      agiCents < completed &&
      ctx.earnedIncomeCents < completed
    ) {
      add(
        "eitc",
        "Earned Income Tax Credit (EITC)",
        "Do all filers and qualifying children meet the EITC residency, age, and work-eligible SSN rules?",
        "earnedIncomeCredit",
        eicParams.maxCreditCents[tier],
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
      const base = yearParams.saversContributionBaseCents * (joint ? 2 : 1);
      add(
        "savers_credit",
        "Saver's Credit (Form 8880)",
        "Did you make eligible retirement plan or IRA contributions this year (and were not a full-time student)?",
        "saversCredit",
        Math.min(ctx.taxLimitCents, mulRateHalfUp(base, pct, 100)),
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
    const pct = computeForm2441RatePercent(agiCents, careCfg);
    add(
      "child_dependent_care_credit",
      "Child and Dependent Care Credit (Form 2441)",
      "Did you pay daycare, preschool, or care expenses so you (and your spouse, if joint) could work or look for work?",
      "dependentCareExpensesCents",
      Math.min(ctx.taxLimitCents, mulRateHalfUp(ctx.carePersons >= 2 ? careCfg.twoLimit : careCfg.oneLimit, pct, 100)),
    );
  }

  const eduRow = EDU_PHASEOUT_BY_STATUS[nonJointStatus];
  if ((!input.form8863 || input.form8863.students.length === 0) && eduRow.eligible && !anyClaimable) {
    const eduMagi = ctx.obbbMagiCents;
    if (eduMagi < eduRow.endCents) {
      const maxAotc = ratioPhaseoutCents({
        maxCents: AOTC_MAX_CENTS,
        floorCents: 0,
        incomeCents: eduMagi,
        startCents: eduRow.startCents,
        rangeCents: sumSafeCents([eduRow.endCents, -eduRow.startCents]),
        rounding,
        basis: "remaining",
      });
      if (maxAotc > 0) {
        add(
          "education_credits",
          "Education Credits (AOTC / LLC, Form 8863)",
          "Did you, your spouse, or a dependent pay qualified college tuition or receive Form 1098-T this year?",
          "form8863.students",
          maxAotc,
        );
      }
    }
  }

  const iraUsed =
    (input.iraDeduction?.primary?.traditionalContributionCents ?? 0) > 0 ||
    (input.iraDeduction?.spouse?.traditionalContributionCents ?? 0) > 0 ||
    (result.federal.individualBreaks?.iraDeduction?.deductionCents ?? 0) > 0;
  if (!iraUsed && ctx.earnedIncomeCents > 0) {
    const ira = yearParams.ira;
    const rawRules = ira.byStatus[params.filingStatus];
    const rules = rawRules.mfsLivedApartUsesSingleRules && input.mfsLivedApartAllYear === true ? ira.byStatus.single : rawRules;
    const w2Cov = (owner: "primary" | "spouse") => input.w2s.some((w) => w.owner === owner && w.box13?.retirementPlan === true);
    const seRet = result.federal.individualBreaks?.seRetirement;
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
    const pOk = pRange === null || ctx.iraMagiCents < pRange.endCents;
    const sOk = joint && (sRange === null || ctx.iraMagiCents < sRange.endCents);
    if (pOk || sOk) {
      const pRoth = input.iraDeduction?.primary?.rothContributionCents ?? 0;
      const sRoth = input.iraDeduction?.spouse?.rothContributionCents ?? 0;
      const pCap = pOk
        ? Math.max(0, sumSafeCents([ira.contributionLimitCents, isPrimaryAtLeastAge(input, 50) ? ira.catchUpLimitCents : 0, -pRoth]))
        : 0;
      const sCap = sOk
        ? Math.max(0, sumSafeCents([ira.contributionLimitCents, isSpouseAtLeastAge(input, 50) ? ira.catchUpLimitCents : 0, -sRoth]))
        : 0;
      const iraCap = Math.min(ctx.earnedIncomeCents, sumSafeCents([pCap, sCap]));
      if (iraCap > 0) {
        pushDed(
          "traditional_ira",
          "Traditional IRA Deduction",
          "Did you make (or plan to make before the filing deadline) deductible traditional IRA contributions for this tax year?",
          "iraDeduction.primary.traditionalContributionCents",
          iraCap,
        );
      }
    }
  }

  const hsaUsed =
    input.hsa !== undefined ||
    (result.federal.hsa?.primary?.employerBox12WCents ?? 0) > 0 ||
    (result.federal.hsa?.spouse?.employerBox12WCents ?? 0) > 0;
  if (!hsaUsed && !bothClaimable(ctx)) {
    const depCount = input.federalDependentCredits?.dependents?.length ?? 0;
    const base = joint || depCount > 0 ? params.federal.hsa.family : params.federal.hsa.self;
    const catchUps = (isPrimaryAtLeastAge(input, 55) ? 1 : 0) + (joint && isSpouseAtLeastAge(input, 55) ? 1 : 0);
    pushDed(
      "hsa_contribution",
      "HSA Contribution Deduction (Form 8889)",
      `Were you covered by an HSA-eligible high-deductible health plan and able to make direct HSA contributions?${
        isPrimaryAtLeastAge(input, 65) || (joint && isSpouseAtLeastAge(input, 65))
          ? " Note: enrolling in Medicare (typical at age 65+) disqualifies new HSA contributions."
          : ""
      }`,
      "hsa",
      sumSafeCents([base, catchUps * params.federal.hsa.catchUpCents]),
    );
  }

  if (
    (input.studentLoanInterest?.interestPaidCents ?? 0) <= 0 &&
    (input.studentLoanInterest?.spouseInterestPaidCents ?? 0) <= 0 &&
    (input.form1098Es?.length ?? 0) === 0 &&
    (result.federal.individualBreaks?.studentLoanInterest?.deductionCents ?? 0) <= 0 &&
    !anyClaimable
  ) {
    const po = yearParams.studentLoanPhaseout[nonJointStatus];
    if (po && ctx.studentLoanMagiCents < po.endCents) {
      const cap = ratioPhaseoutCents({
        maxCents: yearParams.studentLoanInterestMaxCents,
        floorCents: 0,
        incomeCents: ctx.studentLoanMagiCents,
        startCents: po.startCents,
        rangeCents: sumSafeCents([po.endCents, -po.startCents]),
        rounding,
        basis: "reduction",
      });
      if (cap > 0)
        pushDed(
          "student_loan_interest",
          "Student Loan Interest Deduction",
          "Did you pay interest on a qualified student loan (Form 1098-E) this year?",
          "studentLoanInterest.interestPaidCents",
          cap,
        );
    }
  }

  const eduExpUsed = (input.educatorExpenses?.primaryExpensesCents ?? 0) > 0 || (input.educatorExpenses?.spouseExpensesCents ?? 0) > 0;
  if (!eduExpUsed && result.federal.wagesCents > 0) {
    pushDed(
      "educator_expenses",
      "Educator Expenses Deduction",
      "Are you (or your spouse, if joint) an eligible K-12 educator with unreimbursed classroom expenses?",
      "educatorExpenses.primaryExpensesCents",
      yearParams.educatorExpenseCapCents * (joint ? 2 : 1),
    );
  }

  discoverModeledFederalTaxBreaks({ input, result, params, joint, yearParams, taxLimitCents: ctx.taxLimitCents, add, pushDed });

  discoverObbbTaxBreaks({
    input,
    result,
    params,
    joint,
    agiCents,
    earnedIncomeCents: ctx.earnedIncomeCents,
    obbbMagiCents: ctx.obbbMagiCents,
    rounding,
    pushDed,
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

export function discoverEligibleTaxBreaks(input: TaxReturnInput, result: TaxCalculationResult): EligibleTaxBreak[] {
  const ctx = buildCtx(input, result);
  const stateBreaks = discoverStateTaxBreaks({
    input,
    result,
    agiCents: ctx.agiCents,
    joint: ctx.joint,
    nonJointStatus: ctx.nonJointStatus,
  });
  return [...discoverFederalBreaks(ctx), ...stateBreaks].sort(compareBreaks);
}
