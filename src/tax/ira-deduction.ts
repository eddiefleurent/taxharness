import type { IraSpouseContribution } from "./core/index.js";
import { resolveForm2555MagiContext } from "./core/index.js";
import { type IraPhaseoutRange, type IraStatusRules, individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { EngineWarning } from "./guards.js";

const TEN_DOLLARS_CENTS = 1_000n;
const MIN_PARTIAL_DEDUCTION_CENTS = 20_000;

export interface IraSpouseDeductionResult {
  traditionalContributionCents: number;
  rothContributionCents: number;
  coveredByWorkplacePlan: boolean;
  age50OrOlder: boolean;
  statutoryLimitCents: number;
  compensationCapCents: number;
  contributionCapCents: number;
  phaseoutStartCents: number | null;
  phaseoutEndCents: number | null;
  phaseoutDeductionLimitCents: number;
  rothPhaseoutStartCents: number;
  rothPhaseoutEndCents: number;
  rothPhaseoutLimitCents: number;
  rothContributionLimitCents: number;
  deductionCents: number;
  nondeductibleContributionCents: number;
  traditionalExcessContributionCents: number;
  rothExcessContributionCents: number;
  excessContributionCents: number;
}

export interface IraDeductionResult {
  magiCents: number;
  rothMagiCents: number;
  combinedCompensationCents: number;
  mfsLivedApartApplied: boolean;
  primary: IraSpouseDeductionResult;
  spouse?: IraSpouseDeductionResult;
  deductionCents: number;
  nondeductibleContributionCents: number;
  traditionalExcessContributionCents: number;
  rothExcessContributionCents: number;
  excessContributionCents: number;
}

export interface IraCompensationContext {
  primaryWagesCents: number;
  spouseWagesCents: number;
  primarySeProfitCents: number;
  spouseSeProfitCents: number;
  primaryDeductibleHalfSeTaxCents: number;
  spouseDeductibleHalfSeTaxCents: number;
  primarySeRetirementDeductionCents?: number;
  spouseSeRetirementDeductionCents?: number;
  primaryExcludedForeignEarnedIncomeCents?: number;
  spouseExcludedForeignEarnedIncomeCents?: number;
  taxableRothConversionCents?: number;
}

function computeIraPhaseoutLimitCents(statutoryLimitCents: number, magiCents: number, phaseout: IraPhaseoutRange | null): number {
  if (statutoryLimitCents <= 0) return 0;
  if (!phaseout || magiCents <= phaseout.startCents) return statutoryLimitCents;
  if (magiCents >= phaseout.endCents) return 0;
  const range = BigInt(sumSafeCents([phaseout.endCents, -phaseout.startCents]));
  const remaining = BigInt(sumSafeCents([phaseout.endCents, -magiCents]));
  const num = BigInt(statutoryLimitCents) * remaining;
  const tenDollarDenom = range * TEN_DOLLARS_CENTS;
  const tenDollarUnits = (num + tenDollarDenom - 1n) / tenDollarDenom;
  const roundedUpCents = Number(tenDollarUnits * TEN_DOLLARS_CENTS);
  return Math.min(statutoryLimitCents, Math.max(MIN_PARTIAL_DEDUCTION_CENTS, roundedUpCents));
}

export function ownerCompensationCents(
  entry: IraSpouseContribution | undefined,
  wagesCents: number,
  seProfitCents: number,
  deductibleHalfSeTaxCents: number,
  contextSeRetirementDeductionCents: number,
  line: LineMath["line"],
  excludedForeignEarnedIncomeCents: number,
): number {
  if (entry?.taxableCompensationOverrideCents !== undefined) {
    return line(entry.taxableCompensationOverrideCents);
  }
  const seRetirementDeductionCents = Math.max(contextSeRetirementDeductionCents, line(entry?.seRetirementDeductionCents ?? 0));
  const seComp = Math.max(0, sumSafeCents([seProfitCents, -deductibleHalfSeTaxCents, -seRetirementDeductionCents]));
  return Math.max(0, sumSafeCents([wagesCents, seComp, -excludedForeignEarnedIncomeCents]));
}

export function resolveAge50OrOlder(entry: IraSpouseContribution | undefined, returnAge: number | undefined): boolean {
  if (entry?.age50OrOlder !== undefined) return entry.age50OrOlder;
  const age = entry?.age ?? returnAge;
  return age !== undefined && age >= 50;
}

function selectPhaseoutRange(rules: IraStatusRules, selfCovered: boolean, otherSpouseCovered: boolean): IraPhaseoutRange | null {
  if (selfCovered) return rules.coveredPhaseout;
  if (otherSpouseCovered) return rules.nonCoveredSpouseCoveredPhaseout;
  return null;
}

function evaluateSpouseIra(
  entry: IraSpouseContribution | undefined,
  age50OrOlder: boolean,
  statutoryBaseCents: number,
  catchUpCents: number,
  compensationCapCents: number,
  phaseout: IraPhaseoutRange | null,
  rothPhaseout: IraPhaseoutRange,
  magiCents: number,
  rothMagiCents: number,
  line: LineMath["line"],
  coveredByWorkplacePlan: boolean,
): IraSpouseDeductionResult {
  const traditionalContributionCents = line(entry?.traditionalContributionCents ?? 0);
  const rothContributionCents = line(entry?.rothContributionCents ?? 0);
  const statutoryLimitCents = age50OrOlder ? sumSafeCents([statutoryBaseCents, catchUpCents]) : statutoryBaseCents;
  const clampedCompCapCents = Math.max(0, compensationCapCents);
  const contributionCapCents = Math.min(statutoryLimitCents, clampedCompCapCents);
  const eligibleTraditionalCents = Math.min(traditionalContributionCents, contributionCapCents);
  const traditionalExcessContributionCents = Math.max(0, sumSafeCents([traditionalContributionCents, -eligibleTraditionalCents]));
  const rothPhaseoutLimitCents = computeIraPhaseoutLimitCents(contributionCapCents, rothMagiCents, rothPhaseout);
  const remainingCombinedCapCents = Math.max(0, sumSafeCents([contributionCapCents, -eligibleTraditionalCents]));
  const rothContributionLimitCents = Math.min(rothPhaseoutLimitCents, remainingCombinedCapCents);
  const rothExcessContributionCents = Math.max(0, sumSafeCents([rothContributionCents, -rothContributionLimitCents]));
  const excessContributionCents = sumSafeCents([traditionalExcessContributionCents, rothExcessContributionCents]);
  const phaseoutDeductionLimitCents = computeIraPhaseoutLimitCents(statutoryLimitCents, magiCents, phaseout);
  const deductionCents = Math.min(eligibleTraditionalCents, phaseoutDeductionLimitCents);
  const nondeductibleContributionCents = Math.max(0, sumSafeCents([eligibleTraditionalCents, -deductionCents]));
  return {
    traditionalContributionCents,
    rothContributionCents,
    coveredByWorkplacePlan,
    age50OrOlder,
    statutoryLimitCents,
    compensationCapCents: clampedCompCapCents,
    contributionCapCents,
    phaseoutStartCents: phaseout?.startCents ?? null,
    phaseoutEndCents: phaseout?.endCents ?? null,
    phaseoutDeductionLimitCents,
    rothPhaseoutStartCents: rothPhaseout.startCents,
    rothPhaseoutEndCents: rothPhaseout.endCents,
    rothPhaseoutLimitCents,
    rothContributionLimitCents,
    deductionCents,
    nondeductibleContributionCents,
    traditionalExcessContributionCents,
    rothExcessContributionCents,
    excessContributionCents,
  };
}

export function formatIraExcessWarningMessage(result: IraDeductionResult, exciseTaxCents: number): string {
  const spouses = result.spouse ? [result.primary, result.spouse] : [result.primary];
  let statutory = false;
  let compensation = false;
  let rothMagi = false;
  for (const s of spouses) {
    const total = sumSafeCents([s.traditionalContributionCents, s.rothContributionCents]);
    if (total > s.contributionCapCents) {
      if (s.compensationCapCents < s.statutoryLimitCents) {
        compensation = true;
      } else {
        statutory = true;
      }
    }
    if (s.rothContributionCents > s.rothPhaseoutLimitCents && s.rothPhaseoutLimitCents < s.contributionCapCents) {
      rothMagi = true;
    }
  }
  const causes = [
    statutory ? "statutory" : "",
    compensation ? "taxable compensation" : "",
    rothMagi ? "Roth IRA MAGI phaseout" : "",
  ].filter(Boolean);
  const causeLabel =
    causes.length === 0 ? "applicable" : causes.length === 1 ? causes[0] : `${causes.slice(0, -1).join(", ")} and ${causes.at(-1)}`;
  return `IRA contributions exceed the ${causeLabel} limit by ${formatUsd(result.excessContributionCents)}. Form 5329 computes ${formatUsd(exciseTaxCents)} in 6% excess contribution excise tax unless timely withdrawn.`;
}

export function calculateIraDeduction(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  magiCents: number,
  comp: IraCompensationContext,
  math: LineMath,
): { result: IraDeductionResult; warnings: EngineWarning[] } | undefined {
  const form = input.form5329;
  const spouseCarry = form?.spouseTraditionalIraExcess?.priorYearExcessCents || form?.spouseRothIraExcess?.priorYearExcessCents;
  if (
    !input.iraDeduction &&
    !spouseCarry &&
    !form?.primaryTraditionalIraExcess?.priorYearExcessCents &&
    !form?.primaryRothIraExcess?.priorYearExcessCents
  )
    return undefined;
  const iraInput: NonNullable<TaxReturnInput["iraDeduction"]> = input.iraDeduction ?? {
    foreignEarnedIncomeExclusionCents: 0,
    foreignHousingExclusionOrDeductionCents: 0,
    excludedSavingsBondInterestCents: 0,
    excludedEmployerAdoptionBenefitsCents: 0,
  };
  const { line } = math;
  const iraParams = individualBreaksParamsFor(params.taxYear).ira;
  const rawRules = iraParams.byStatus[params.filingStatus];
  const mfsLivedApartApplied = rawRules.mfsLivedApartUsesSingleRules && input.mfsLivedApartAllYear === true;
  const rules = mfsLivedApartApplied ? iraParams.byStatus.single : rawRules;
  const allowsSpousalIra = rules.allowsSpousalIra && params.includesSpouseWages;
  const warnings: EngineWarning[] = [];

  const primaryAge50 = resolveAge50OrOlder(iraInput.primary, input.primaryAge);
  const spouseAge50 = resolveAge50OrOlder(iraInput.spouse, input.spouseAge);
  const primaryStatutory = primaryAge50
    ? sumSafeCents([iraParams.contributionLimitCents, iraParams.catchUpLimitCents])
    : iraParams.contributionLimitCents;
  const spouseStatutory = spouseAge50
    ? sumSafeCents([iraParams.contributionLimitCents, iraParams.catchUpLimitCents])
    : iraParams.contributionLimitCents;

  const primaryOwnComp = ownerCompensationCents(
    iraInput.primary,
    comp.primaryWagesCents,
    comp.primarySeProfitCents,
    comp.primaryDeductibleHalfSeTaxCents,
    line(comp.primarySeRetirementDeductionCents ?? 0),
    line,
    line(comp.primaryExcludedForeignEarnedIncomeCents ?? 0),
  );
  const spouseOwnComp = allowsSpousalIra
    ? ownerCompensationCents(
        iraInput.spouse,
        comp.spouseWagesCents,
        comp.spouseSeProfitCents,
        comp.spouseDeductibleHalfSeTaxCents,
        line(comp.spouseSeRetirementDeductionCents ?? 0),
        line,
        line(comp.spouseExcludedForeignEarnedIncomeCents ?? 0),
      )
    : 0;
  const combinedCompensationCents = allowsSpousalIra ? sumSafeCents([primaryOwnComp, spouseOwnComp]) : primaryOwnComp;

  const primaryTotalContrib = sumSafeCents([
    line(iraInput.primary?.traditionalContributionCents ?? 0),
    line(iraInput.primary?.rothContributionCents ?? 0),
  ]);
  const spouseTotalContrib = allowsSpousalIra
    ? sumSafeCents([line(iraInput.spouse?.traditionalContributionCents ?? 0), line(iraInput.spouse?.rothContributionCents ?? 0)])
    : 0;

  const form2555Magi = resolveForm2555MagiContext(input, math);
  const form8815BondInterestCents = input.form8815
    ? Math.min(line(input.form8815.interestRedeemedCents), line(input.form8815.totalProceedsCents))
    : 0;
  const savingsBondAddBackCents = Math.max(0, sumSafeCents([line(iraInput.excludedSavingsBondInterestCents), -form8815BondInterestCents]));
  const adoptionBenefitsAddBackCents = Math.max(
    line(iraInput.excludedEmployerAdoptionBenefitsCents),
    line(input.form8815?.excludedEmployerAdoptionBenefitsCents ?? 0),
    line(input.form8582MagiAdjustments?.excludedEmployerAdoptionBenefitsCents ?? 0),
  );
  const iraMagiAddBacksCents = sumSafeCents([
    form2555Magi.totalSection911AddBackCents,
    savingsBondAddBackCents,
    adoptionBenefitsAddBackCents,
  ]);
  const effectiveMagiCents = sumSafeCents([magiCents, iraMagiAddBacksCents]);
  const taxableRothConversionCents = line(comp.taxableRothConversionCents ?? 0);
  const rothMagiCents = sumSafeCents([effectiveMagiCents, -taxableRothConversionCents]);

  let primaryCompCap = primaryOwnComp;
  let spouseCompCap = 0;
  if (allowsSpousalIra) {
    const pLower = primaryOwnComp < spouseOwnComp;
    const sLower = spouseOwnComp < primaryOwnComp;
    primaryCompCap = pLower
      ? Math.max(0, sumSafeCents([combinedCompensationCents, -Math.min(spouseTotalContrib, spouseStatutory, spouseOwnComp)]))
      : primaryOwnComp;
    spouseCompCap = sLower
      ? Math.max(0, sumSafeCents([combinedCompensationCents, -Math.min(primaryTotalContrib, primaryStatutory, primaryOwnComp)]))
      : spouseOwnComp;
  }

  const w2Covered = (owner: "primary" | "spouse") => (input.w2s ?? []).some((w) => w.owner === owner && w.box13?.retirementPlan === true);
  const primaryW2Covered = w2Covered("primary");
  const spouseW2Covered = params.includesSpouseWages && w2Covered("spouse");
  const primaryCovered = Boolean(
    iraInput.primary?.coveredByWorkplacePlan ||
      primaryW2Covered ||
      line(comp.primarySeRetirementDeductionCents ?? 0) > 0 ||
      line(iraInput.primary?.seRetirementDeductionCents ?? 0) > 0,
  );
  const spouseCovered = params.isQualifyingSurvivingSpouse
    ? false
    : Boolean(
        iraInput.spouse?.coveredByWorkplacePlan ||
          iraInput.spouseCoveredByWorkplacePlan ||
          spouseW2Covered ||
          line(comp.spouseSeRetirementDeductionCents ?? 0) > 0 ||
          line(iraInput.spouse?.seRetirementDeductionCents ?? 0) > 0,
      );
  const pushConflict = (who: "primary" | "spouse") =>
    warnings.push({
      code: "IRA_WORKPLACE_PLAN_CONFLICT",
      message: `A ${who} W-2 has Box 13 (Retirement plan) checked, conflicting with coveredByWorkplacePlan: false. The IRA deduction phase-out treats the ${who} filer as covered; verify the W-2 or obtain a corrected Form W-2c if checked in error.`,
      target: { section: "review-section-breaks-iraDeduction" },
    });
  if (primaryW2Covered && iraInput.primary?.coveredByWorkplacePlan === false) pushConflict("primary");
  const spouseFlag = iraInput.spouse?.coveredByWorkplacePlan ?? iraInput.spouseCoveredByWorkplacePlan;
  if (spouseW2Covered && spouseFlag === false && iraInput.spouseCoveredByWorkplacePlan !== true) pushConflict("spouse");
  const primaryPhaseout = selectPhaseoutRange(rules, primaryCovered, spouseCovered);
  const primary = evaluateSpouseIra(
    iraInput.primary,
    primaryAge50,
    iraParams.contributionLimitCents,
    iraParams.catchUpLimitCents,
    primaryCompCap,
    primaryPhaseout,
    rules.rothPhaseout,
    effectiveMagiCents,
    rothMagiCents,
    line,
    primaryCovered,
  );

  let spouse: IraSpouseDeductionResult | undefined;
  if (allowsSpousalIra && (iraInput.spouse || spouseCarry)) {
    const spousePhaseout = selectPhaseoutRange(rules, spouseCovered, primaryCovered);
    spouse = evaluateSpouseIra(
      iraInput.spouse,
      spouseAge50,
      iraParams.contributionLimitCents,
      iraParams.catchUpLimitCents,
      spouseCompCap,
      spousePhaseout,
      rules.rothPhaseout,
      effectiveMagiCents,
      rothMagiCents,
      line,
      spouseCovered,
    );
  } else if (
    !allowsSpousalIra &&
    iraInput.spouse &&
    (iraInput.spouse.traditionalContributionCents > 0 || iraInput.spouse.rothContributionCents > 0)
  ) {
    warnings.push({
      code: "IRA_SPOUSE_IGNORED_NON_JOINT",
      message: "Spousal IRA contributions apply only on a married filing jointly return and were excluded from this calculation.",
    });
  }

  const deductionCents = sumSafeCents([primary.deductionCents, spouse?.deductionCents ?? 0]);
  const nondeductibleContributionCents = sumSafeCents([
    primary.nondeductibleContributionCents,
    spouse?.nondeductibleContributionCents ?? 0,
  ]);
  const traditionalExcessContributionCents = sumSafeCents([
    primary.traditionalExcessContributionCents,
    spouse?.traditionalExcessContributionCents ?? 0,
  ]);
  const rothExcessContributionCents = sumSafeCents([primary.rothExcessContributionCents, spouse?.rothExcessContributionCents ?? 0]);
  const excessContributionCents = sumSafeCents([traditionalExcessContributionCents, rothExcessContributionCents]);

  const result: IraDeductionResult = {
    magiCents: effectiveMagiCents,
    rothMagiCents,
    combinedCompensationCents,
    mfsLivedApartApplied,
    primary,
    ...(spouse && { spouse }),
    deductionCents,
    nondeductibleContributionCents,
    traditionalExcessContributionCents,
    rothExcessContributionCents,
    excessContributionCents,
  };

  if (excessContributionCents > 0) {
    const estimatedExciseCents = sumSafeCents([
      math.applyRationalRate(primary.traditionalExcessContributionCents, 3n, 50n),
      math.applyRationalRate(primary.rothExcessContributionCents, 3n, 50n),
      math.applyRationalRate(spouse?.traditionalExcessContributionCents ?? 0, 3n, 50n),
      math.applyRationalRate(spouse?.rothExcessContributionCents ?? 0, 3n, 50n),
    ]);
    warnings.push({ code: "IRA_EXCESS_CONTRIBUTION", message: formatIraExcessWarningMessage(result, estimatedExciseCents) });
  }
  if (nondeductibleContributionCents > 0) {
    warnings.push({
      code: "IRA_NONDEDUCTIBLE_FORM_8606_REQUIRED",
      message: `${formatUsd(nondeductibleContributionCents)} of traditional IRA contributions are nondeductible due to MAGI phaseout. File Form 8606 to track your nondeductible IRA basis.`,
    });
  }

  return { result, warnings };
}
