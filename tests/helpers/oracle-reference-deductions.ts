import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import {
  countAged,
  isPrimaryAgeAtLeast,
  isSpouseAgeAtLeast,
  linearPhaseout,
  mulBigRate,
  mulRate,
  roundDiv,
  steppedPhaseout,
  sumOf,
  w2Box12Sum,
} from "./oracle-reference-math.js";
import type { RefStatus, RefTaxYear } from "./oracle-reference-params.js";
import type { RefExtraYearParams, RefIraRange } from "./oracle-reference-params-extra.js";

export interface RefHsaResult {
  deductionCents: number;
  taxableIncomeCents: number;
  additionalTaxesCents: number;
}

export interface RefScheduleAResult {
  saltCappedCents: number;
  otherTaxesCents: number;
  itemizedBeforeSection68Cents: number;
}

export interface RefObbbResult {
  tipsCents: number;
  overtimeCents: number;
  seniorCents: number;
  autoCents: number;
  nonItemizerCharityCents: number;
  totalCents: number;
}

function effectiveHsaMonths(eligibleMonths: number, lastMonthRule: boolean | undefined, medicareStartMonth: number | undefined): number {
  if (medicareStartMonth !== undefined) return Math.min(eligibleMonths, medicareStartMonth - 1);
  return lastMonthRule && eligibleMonths > 0 ? 12 : eligibleMonths;
}

function evalHsaAccount(
  limitCents: number,
  employerCents: number,
  directCents: number,
  priorExcessCents: number,
  distributions: NonNullable<TaxReturnInputDraft["form1099SAs"]>,
  yearEndValueCents: number | undefined,
  part3FailCents: number,
  ownerAge65OrOlder: boolean,
): RefHsaResult {
  let remEmployer = employerCents;
  let remDirect = directCents;
  let reducible = Math.max(0, employerCents + directCents - limitCents);
  let employerWithdrawn = 0;
  let taxableDist = 0;
  let earningsTotal = 0;
  let penalizedTotal = 0;
  for (const form of distributions) {
    const code4 = form.distributionCode === "4";
    const code5 = form.distributionCode === "5";
    const gross = Math.max(form.box1GrossDistributionCents, code4 ? (form.box4FmvOnDateOfDeathCents ?? 0) : 0);
    const rollover = code5 ? 0 : Math.min(gross, form.rolloverCents ?? 0);
    const earnings = Math.min(gross - rollover, form.box2EarningsOnExcessCents ?? 0);
    const withdrawn = code5 ? 0 : Math.min(gross - rollover - earnings, form.timelyExcessContributionWithdrawalCents ?? 0);
    const red = Math.min(reducible, withdrawn);
    const directWd = Math.min(remDirect, red);
    remDirect -= directWd;
    const empWd = Math.min(remEmployer, Math.max(0, red - directWd));
    remEmployer = Math.max(0, remEmployer - empWd);
    reducible = Math.max(0, reducible - directWd - empWd);
    employerWithdrawn += empWd;
    const ordinary = gross - rollover - earnings - withdrawn;
    const qualified = code5 ? 0 : (form.qualifiedMedicalExpensesCents ?? 0);
    const taxable = Math.max(0, ordinary - qualified);
    const exempt =
      ownerAge65OrOlder || form.additionalTaxException || form.distributionCode === "3" || code4 || form.distributionCode === "6";
    taxableDist += taxable;
    earningsTotal += earnings;
    if (!exempt) penalizedTotal += taxable;
  }
  const totalContrib = remEmployer + remDirect;
  const currentExcess = Math.max(0, totalContrib - limitCents);
  const unusedLimit = Math.max(0, limitCents - totalContrib);
  const priorReduced = Math.min(priorExcessCents, taxableDist);
  const remPrior = priorExcessCents - priorReduced;
  const priorAbsorbed = Math.min(remPrior, unusedLimit);
  const excess = currentExcess + (remPrior - priorAbsorbed);
  const excessEmployer = Math.max(0, remEmployer - limitCents);
  const taxableExcessEmployer = Math.min(Math.max(0, employerCents - limitCents), excessEmployer + employerWithdrawn);
  const distPenalty = mulRate(penalizedTotal, 1, 5);
  const excessExcise = mulRate(Math.min(excess, yearEndValueCents ?? excess), 3, 50);
  const part3Penalty = mulRate(part3FailCents, 1, 10);
  const currentDed = Math.min(remDirect, Math.max(0, limitCents - remEmployer));
  return {
    deductionCents: currentDed + priorAbsorbed,
    taxableIncomeCents: taxableDist + earningsTotal + taxableExcessEmployer + part3FailCents,
    additionalTaxesCents: distPenalty + excessExcise + part3Penalty,
  };
}

export function referenceHsa(draft: TaxReturnInputDraft, status: RefStatus, extra: RefExtraYearParams): RefHsaResult {
  const hsa = draft.hsa;
  const allSa = (draft.form1099SAs ?? []).filter(
    (f) => f.accountType !== "archerMsa" && f.accountType !== "maMsa" && f.distributionCode !== "6",
  );
  const joint = status === "mfj";
  const primarySa = allSa.filter((f) => (f.owner ?? "primary") === "primary");
  const spouseSa = joint ? allSa.filter((f) => f.owner === "spouse") : [];
  if (!hsa && primarySa.length === 0 && spouseSa.length === 0) {
    return { deductionCents: 0, taxableIncomeCents: 0, additionalTaxesCents: 0 };
  }
  const limits = extra.hsa;
  const limitFor = (cov: "self" | "family"): number => (cov === "family" ? limits.familyCents : limits.selfCents);
  const primaryEmployer = hsa ? w2Box12Sum(draft, "primary", "W") : 0;
  const spouseEmployer = joint && hsa ? w2Box12Sum(draft, "spouse", "W") : 0;
  const primaryDirect = hsa?.directContributionsCents ?? 0;
  const spouseDirect = joint ? (hsa?.spouseDirectContributionsCents ?? 0) : 0;
  const primaryPrior = hsa?.priorYearExcessHsaCents ?? 0;
  const spousePrior = joint ? (hsa?.spousePriorYearExcessHsaCents ?? 0) : 0;
  const primaryPart3 = (hsa?.lastMonthRuleFailureCents ?? 0) + (hsa?.qhfdFailureCents ?? 0);
  const spousePart3 = joint ? (hsa?.spouseLastMonthRuleFailureCents ?? 0) + (hsa?.spouseQhfdFailureCents ?? 0) : 0;
  const hasSpouseHsa = spouseEmployer > 0 || spouseDirect > 0 || (spousePrior > 0 && hsa?.coverage === "family");
  const rawSpouseCoverage = hsa?.spouseCoverage;
  const resolvedSpouseCoverage = joint
    ? (rawSpouseCoverage ?? (hasSpouseHsa ? hsa?.coverage : undefined))
    : status === "mfs"
      ? rawSpouseCoverage
      : undefined;
  const spouseCoverage = resolvedSpouseCoverage === "none" ? undefined : resolvedSpouseCoverage;
  const primaryClaimable = draft.primaryClaimable === true;
  const spouseClaimable = joint && draft.spouseClaimable === true;
  const sharesFamily =
    !primaryClaimable && !spouseClaimable && spouseCoverage !== undefined && (hsa?.coverage === "family" || spouseCoverage === "family");
  const primaryMonths = hsa?.coverage ? effectiveHsaMonths(hsa.eligibleMonths ?? 12, hsa.lastMonthRule, hsa.medicareStartMonth) : 0;
  const spouseMonths = spouseCoverage
    ? effectiveHsaMonths(hsa?.spouseEligibleMonths ?? 12, hsa?.spouseLastMonthRule, hsa?.spouseMedicareStartMonth)
    : 0;
  const prorate = (amt: number, months: number): number => mulRate(amt, months, 12);

  let primaryBase = hsa?.coverage ? prorate(limitFor(hsa.coverage), primaryMonths) : 0;
  let spouseBase = spouseCoverage ? prorate(limitFor(spouseCoverage), spouseMonths) : 0;
  if (sharesFamily) {
    const primaryMax = prorate(limits.familyCents, primaryMonths);
    const spouseMax = prorate(limits.familyCents, spouseMonths);
    if (primaryMonths === 0 || spouseMonths === 0) {
      primaryBase = primaryMax;
      spouseBase = spouseMax;
    } else {
      const combined = prorate(limits.familyCents, Math.max(primaryMonths, spouseMonths));
      if (hsa?.primaryFamilyLimitCents !== undefined) {
        primaryBase = Math.max(Math.max(0, combined - spouseMax), Math.min(primaryMax, hsa.primaryFamilyLimitCents));
        spouseBase = combined - primaryBase;
      } else {
        const overlap = prorate(limits.familyCents, Math.min(primaryMonths, spouseMonths));
        const half = mulRate(overlap, 1, 2);
        if (primaryMonths >= spouseMonths) {
          spouseBase = overlap - half;
          primaryBase = combined - spouseBase;
        } else {
          primaryBase = half;
          spouseBase = combined - primaryBase;
        }
      }
    }
  }
  const primaryCatchUp = isPrimaryAgeAtLeast(draft, 55) ? prorate(limits.catchUpCents, primaryMonths) : 0;
  const spouseCatchUp = spouseCoverage && isSpouseAgeAtLeast(draft, 55) ? prorate(limits.catchUpCents, spouseMonths) : 0;
  const primaryLimit = primaryClaimable ? 0 : primaryBase + primaryCatchUp;
  const spouseLimit = spouseClaimable ? 0 : spouseBase + spouseCatchUp;
  const primary = evalHsaAccount(
    primaryLimit,
    primaryEmployer,
    primaryDirect,
    primaryPrior,
    primarySa,
    hsa?.yearEndAccountValueCents,
    primaryPart3,
    isPrimaryAgeAtLeast(draft, 65),
  );
  const spouse =
    joint && (spouseCoverage || spouseSa.length > 0 || spouseEmployer > 0 || spouseDirect > 0 || spousePrior > 0 || spousePart3 > 0)
      ? evalHsaAccount(
          spouseLimit,
          spouseEmployer,
          spouseDirect,
          spousePrior,
          spouseSa,
          hsa?.spouseYearEndAccountValueCents,
          spousePart3,
          isSpouseAgeAtLeast(draft, 65),
        )
      : { deductionCents: 0, taxableIncomeCents: 0, additionalTaxesCents: 0 };
  return {
    deductionCents: primary.deductionCents + spouse.deductionCents,
    taxableIncomeCents: primary.taxableIncomeCents + spouse.taxableIncomeCents,
    additionalTaxesCents: primary.additionalTaxesCents + spouse.additionalTaxesCents,
  };
}

function iraPhaseoutLimit(statutoryCents: number, magiCents: number, range: RefIraRange | null): number {
  if (statutoryCents <= 0) return 0;
  if (!range || magiCents <= range.startCents) return statutoryCents;
  if (magiCents >= range.endCents) return 0;
  const span = BigInt(range.endCents - range.startCents);
  const remaining = BigInt(range.endCents - magiCents);
  const num = BigInt(statutoryCents) * remaining;
  const tenDollarDenom = span * 1_000n;
  const units = (num + tenDollarDenom - 1n) / tenDollarDenom;
  return Math.min(statutoryCents, Math.max(20_000, Number(units * 1_000n)));
}

export function referenceIraDeduction(
  draft: TaxReturnInputDraft,
  status: RefStatus,
  extra: RefExtraYearParams,
  magiBeforeIraCents: number,
  comp: { primaryCompCents: number; spouseCompCents: number },
): number {
  const iraInput = draft.iraDeduction;
  if (!iraInput) return 0;
  const iraParams = extra.ira;
  const effStatus: RefStatus = status === "mfs" && draft.mfsLivedApartAllYear === true ? "single" : status;
  const joint = status === "mfj";
  const age50 = (entry: typeof iraInput.primary, fallbackAge: number | undefined): boolean => {
    if (entry?.age50OrOlder !== undefined) return entry.age50OrOlder;
    const age = entry?.age ?? fallbackAge;
    return age !== undefined && age >= 50;
  };
  const pAge50 = age50(iraInput.primary, draft.primaryAge);
  const sAge50 = age50(iraInput.spouse, draft.spouseAge);
  const pStat = iraParams.contributionLimitCents + (pAge50 ? iraParams.catchUpLimitCents : 0);
  const sStat = iraParams.contributionLimitCents + (sAge50 ? iraParams.catchUpLimitCents : 0);
  const pOwn = iraInput.primary?.taxableCompensationOverrideCents ?? Math.max(0, comp.primaryCompCents);
  const sOwn = joint ? (iraInput.spouse?.taxableCompensationOverrideCents ?? Math.max(0, comp.spouseCompCents)) : 0;
  const combined = joint ? pOwn + sOwn : pOwn;
  const pTotal = (iraInput.primary?.traditionalContributionCents ?? 0) + (iraInput.primary?.rothContributionCents ?? 0);
  const sTotal = joint ? (iraInput.spouse?.traditionalContributionCents ?? 0) + (iraInput.spouse?.rothContributionCents ?? 0) : 0;
  let pCap = pOwn;
  let sCap = 0;
  if (joint) {
    pCap = pOwn < sOwn ? Math.max(0, combined - Math.min(sTotal, sStat, sOwn)) : pOwn;
    sCap = sOwn < pOwn ? Math.max(0, combined - Math.min(pTotal, pStat, pOwn)) : sOwn;
  }
  const addBacks =
    (iraInput.foreignEarnedIncomeExclusionCents ?? 0) +
    (iraInput.foreignHousingExclusionOrDeductionCents ?? 0) +
    (iraInput.excludedSavingsBondInterestCents ?? 0) +
    (iraInput.excludedEmployerAdoptionBenefitsCents ?? 0);
  const effMagi = magiBeforeIraCents + addBacks;
  const pW2Covered = (draft.w2s ?? []).some((w) => w.owner === "primary" && w.box13?.retirementPlan === true);
  const sW2Covered = joint && (draft.w2s ?? []).some((w) => w.owner === "spouse" && w.box13?.retirementPlan === true);
  const pCovered = Boolean(
    iraInput.primary?.coveredByWorkplacePlan || pW2Covered || (iraInput.primary?.seRetirementDeductionCents ?? 0) > 0,
  );
  const sCovered = Boolean(
    iraInput.spouse?.coveredByWorkplacePlan ||
      iraInput.spouseCoveredByWorkplacePlan ||
      sW2Covered ||
      (iraInput.spouse?.seRetirementDeductionCents ?? 0) > 0,
  );
  const rangeFor = (selfCov: boolean, otherCov: boolean): RefIraRange | null =>
    selfCov ? iraParams.covered[effStatus] : otherCov ? iraParams.nonCoveredSpouseCovered[effStatus] : null;
  const pEligible = Math.min(iraInput.primary?.traditionalContributionCents ?? 0, Math.min(pStat, pCap));
  const pDed = Math.min(pEligible, iraPhaseoutLimit(pStat, effMagi, rangeFor(pCovered, sCovered)));
  let sDed = 0;
  if (joint && iraInput.spouse) {
    const sEligible = Math.min(iraInput.spouse.traditionalContributionCents ?? 0, Math.min(sStat, sCap));
    sDed = Math.min(sEligible, iraPhaseoutLimit(sStat, effMagi, rangeFor(sCovered, pCovered)));
  }
  return pDed + sDed;
}

export function referenceSaltCap(
  agiCents: number,
  scheduleA: NonNullable<TaxReturnInputDraft["scheduleA"]>,
  status: RefStatus,
  extra: RefExtraYearParams,
): number {
  const cfg = extra.salt[status];
  if (!cfg.phaseDown) return cfg.capCents;
  const saltMagi =
    agiCents +
    (scheduleA.foreignEarnedIncomeExclusionCents ?? 0) +
    (scheduleA.foreignHousingExclusionCents ?? 0) +
    (scheduleA.foreignHousingDeductionCents ?? 0) +
    (scheduleA.possessionIncomeExclusionCents ?? 0);
  const ws = extra.salt.single;
  const line9 = linearPhaseout(
    ws.capCents,
    ws.floorCents,
    saltMagi,
    cfg.phaseDown.thresholdCents,
    cfg.phaseDown.rateNum,
    cfg.phaseDown.rateDen,
  );
  return cfg.phaseDown.separateHalf ? roundDiv(BigInt(line9), 2n) : line9;
}

export function referenceSection68Reduction(
  taxYear: RefTaxYear,
  itemizedBefore68Cents: number,
  incomeBeforeItemizingCents: number,
  ordinaryTops: readonly number[],
): number {
  if (taxYear < 2026) return 0;
  const topBracketStart = ordinaryTops[5] ?? 0;
  const topBracketIncome = Math.max(0, incomeBeforeItemizingCents - topBracketStart);
  return mulBigRate(Math.min(itemizedBefore68Cents, topBracketIncome), 2n, 37n);
}

export function referenceScheduleA(
  draft: TaxReturnInputDraft,
  taxYear: RefTaxYear,
  status: RefStatus,
  agiCents: number,
  gamblingWinningsCents: number,
  extra: RefExtraYearParams,
): RefScheduleAResult | undefined {
  const sa = draft.scheduleA;
  if (!sa) return undefined;
  const saltLimit = referenceSaltCap(agiCents, sa, status, extra);
  const saltLine5a = Math.max(sa.stateAndLocalTaxesCents ?? 0, sa.stateAndLocalGeneralSalesTaxCents ?? 0);
  const saltPaid = saltLine5a + (sa.realEstateTaxesCents ?? 0) + (sa.personalPropertyTaxesCents ?? 0);
  const saltCappedCents = Math.min(saltPaid, saltLimit);
  const posAgi = Math.max(0, agiCents);
  const medicalDed = Math.max(0, (sa.medicalExpensesCents ?? 0) - mulRate(posAgi, 3, 40));
  const charityFloor = mulRate(posAgi, extra.charitableFloorNum, extra.charitableFloorDen);
  const rawCash = sa.charitableCashCents ?? 0;
  const rawNonCash = sa.charitableNonCashCents ?? 0;
  const nonCashAfterFloor = Math.max(0, rawNonCash - charityFloor);
  const floorRem = Math.max(0, charityFloor - rawNonCash);
  const cashAfterFloor = Math.max(0, rawCash - floorRem);
  const cashDed = Math.min(cashAfterFloor, mulRate(posAgi, 3, 5));
  const nonCash30Cap = mulRate(posAgi, 3, 10);
  const rem50 = Math.max(0, mulRate(posAgi, 1, 2) - cashDed);
  const nonCashDed = Math.min(nonCashAfterFloor, nonCash30Cap, rem50);

  const post2017Limit = status === "mfs" ? 37_500_000 : 75_000_000;
  const grandfatheredLimit = status === "mfs" ? 50_000_000 : 100_000_000;
  const rawMortgage = sa.mortgageInterestCents ?? 0;
  const isGrand = sa.mortgagePreDec2017AverageBalanceCents !== undefined || Boolean(sa.mortgagePreDec2017Grandfathered);
  const preBal = isGrand ? (sa.mortgagePreDec2017AverageBalanceCents ?? sa.mortgageAverageBalanceCents ?? 0) : 0;
  const postBal = isGrand
    ? (sa.mortgagePostDec2017AverageBalanceCents ?? 0)
    : (sa.mortgageAverageBalanceCents ?? 0) + (sa.mortgagePostDec2017AverageBalanceCents ?? 0);
  let debtLimit = isGrand ? grandfatheredLimit : post2017Limit;
  let totalBal = preBal;
  if (postBal > 0) {
    if (isGrand) {
      const qualPre = Math.min(totalBal, grandfatheredLimit);
      const qualPost = Math.min(postBal, Math.max(0, post2017Limit - qualPre));
      debtLimit = qualPre + qualPost;
    }
    totalBal += postBal;
  }
  const mortgageDed =
    totalBal > debtLimit && rawMortgage > 0
      ? Math.min(rawMortgage, mulBigRate(rawMortgage, (2n * BigInt(debtLimit) * 1000n + BigInt(totalBal)) / (2n * BigInt(totalBal)), 1000n))
      : rawMortgage;

  let pmiDed = 0;
  const pmiEntered = sa.mortgageInsurancePremiumsCents ?? 0;
  if (pmiEntered > 0 && extra.pmiEligible) {
    const start = status === "mfs" ? 5_000_000 : 10_000_000;
    const step = status === "mfs" ? 50_000 : 100_000;
    const end = status === "mfs" ? 5_450_000 : 10_900_000;
    if (agiCents <= start) pmiDed = pmiEntered;
    else if (agiCents <= end) {
      const steps = Math.min(10, Number((BigInt(agiCents - start) + BigInt(step) - 1n) / BigInt(step)));
      pmiDed = mulRate(pmiEntered, 10 - steps, 10);
    }
  }
  const gamblingEntered = sa.gamblingLossesCents ?? 0;
  const gamblingDed = Math.min(gamblingEntered, gamblingWinningsCents, taxYear >= 2026 ? mulRate(gamblingEntered, 9, 10) : gamblingEntered);
  const otherTaxesCents = sa.otherTaxesCents ?? 0;
  const otherItemizedCents = sa.otherItemizedCents ?? 0;
  const itemizedBeforeSection68Cents = sumOf([
    saltCappedCents,
    medicalDed,
    cashDed,
    nonCashDed,
    mortgageDed,
    pmiDed,
    gamblingDed,
    otherTaxesCents,
    otherItemizedCents,
  ]);
  return { saltCappedCents, otherTaxesCents, itemizedBeforeSection68Cents };
}

export function referenceObbbDeductions(
  draft: TaxReturnInputDraft,
  status: RefStatus,
  agiCents: number,
  deductionUsed: "standard" | "itemized",
  extra: RefExtraYearParams,
): RefObbbResult {
  const cfg = extra.obbb?.[status];
  if (!cfg) {
    return { tipsCents: 0, overtimeCents: 0, seniorCents: 0, autoCents: 0, nonItemizerCharityCents: 0, totalCents: 0 };
  }
  const obbb = draft.obbbDeductions;
  const tipsClaim = obbb?.qualifiedTipsCents ?? 0;
  const otClaim = obbb?.qualifiedOvertimeCents ?? 0;
  const autoClaim = obbb?.qualifiedAutoLoanInterestCents ?? 0;
  const tipsCents = cfg.tips.eligible
    ? steppedPhaseout(
        Math.min(tipsClaim, cfg.tips.maxCents),
        agiCents,
        cfg.tips.startCents,
        cfg.tips.stepCents,
        cfg.tips.dropCents,
        "floor",
      )
    : 0;
  const overtimeCents = cfg.overtime.eligible
    ? steppedPhaseout(
        Math.min(otClaim, cfg.overtime.maxCents),
        agiCents,
        cfg.overtime.startCents,
        cfg.overtime.stepCents,
        cfg.overtime.dropCents,
        "floor",
      )
    : 0;
  const seniorCount = cfg.senior.eligible ? Math.min(countAged(draft, 65, status), cfg.senior.maxCount) : 0;
  const seniorCents =
    seniorCount * linearPhaseout(cfg.senior.perCents, 0, agiCents, cfg.senior.startCents, cfg.senior.rateNum, cfg.senior.rateDen);
  const autoCents = cfg.auto.eligible
    ? steppedPhaseout(Math.min(autoClaim, cfg.auto.maxCents), agiCents, cfg.auto.startCents, cfg.auto.stepCents, cfg.auto.dropCents, "ceil")
    : 0;
  const charitySource = obbb?.nonItemizerCharitableCashCents || draft.scheduleA?.charitableCashCents || 0;
  const nonItemizerCharityCents =
    deductionUsed === "standard" && cfg.charityCapCents > 0
      ? Math.min(charitySource, cfg.charityCapCents, mulRate(Math.max(0, agiCents), 3, 5))
      : 0;
  const totalCents = tipsCents + overtimeCents + seniorCents + autoCents + nonItemizerCharityCents;
  return { tipsCents, overtimeCents, seniorCents, autoCents, nonItemizerCharityCents, totalCents };
}
