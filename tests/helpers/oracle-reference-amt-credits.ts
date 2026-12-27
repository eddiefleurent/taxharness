import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { bandNumerator, mulRate, roundDiv, sumOf, w2Box12Sum } from "./oracle-reference-math.js";
import type { RefStatus, RefTaxYear, RefYearParams } from "./oracle-reference-params.js";
import type { RefExtraYearParams } from "./oracle-reference-params-extra.js";

export interface RefAmtResult {
  amtCents: number;
  tentativeMinimumTaxCents: number;
  priorYearAmtCreditAvailableCents: number;
}

export interface RefForm2441Benefits {
  taxableEmployerBenefitsCents: number;
  eligibleExpensesCents: number;
}

export interface RefForm8962Result {
  netPremiumTaxCreditCents: number;
  excessAptcRepaymentCents: number;
}

export function referenceAmt(
  draft: TaxReturnInputDraft,
  status: RefStatus,
  params: RefYearParams,
  extra: RefExtraYearParams,
  inputs: {
    taxableBeforeFloorCents: number;
    taxableIncomeCents: number;
    netCapitalGainCents: number;
    deductionUsed: "standard" | "itemized";
    deductionCents: number;
    saltCappedCents: number;
    otherTaxesCents: number;
    section68ReductionCents: number;
    seniorDeductionCents: number;
    regularTaxAfterForeignCents: number;
    appliedForeignTaxCreditCents: number;
  },
): RefAmtResult {
  const iso = draft.isoBargainElementCents ?? 0;
  const pab = Math.max(
    0,
    (draft.privateActivityBondInterestCents ?? 0) +
      sumOf((draft.form1099Ints ?? []).map((f) => f.box9PrivateActivityBondInterestCents)) +
      sumOf((draft.form1099Divs ?? []).map((f) => f.box13SpecifiedPrivateActivityBondInterestCents)) -
      (draft.privateActivityBondExcludedCents ?? 0),
  );
  const priorCredit = draft.priorYearAmtCreditCents ?? 0;
  const dedAddBack =
    inputs.deductionUsed === "standard"
      ? inputs.deductionCents
      : inputs.saltCappedCents + inputs.otherTaxesCents - inputs.section68ReductionCents;
  const amtiBeforeMfs = inputs.taxableBeforeFloorCents + dedAddBack + inputs.seniorDeductionCents + iso + pab;
  const amtCfg = extra.amt[status];
  if (amtiBeforeMfs <= amtCfg.exemptionCents && iso === 0 && pab === 0 && priorCredit === 0) {
    return { amtCents: 0, tentativeMinimumTaxCents: 0, priorYearAmtCreditAvailableCents: 0 };
  }
  const fullyPhasedOut =
    amtCfg.phaseoutThresholdCents + roundDiv(BigInt(amtCfg.exemptionCents) * BigInt(extra.amtPhaseoutDen), BigInt(extra.amtPhaseoutNum));
  const mfsAddBack =
    status === "mfs"
      ? Math.min(amtCfg.exemptionCents, mulRate(Math.max(0, amtiBeforeMfs - fullyPhasedOut), extra.amtPhaseoutNum, extra.amtPhaseoutDen))
      : 0;
  const amti = amtiBeforeMfs + mfsAddBack;
  const reduction = mulRate(Math.max(0, amti - amtCfg.phaseoutThresholdCents), extra.amtPhaseoutNum, extra.amtPhaseoutDen);
  const exemption = Math.max(0, amtCfg.exemptionCents - reduction);
  const line12 = Math.max(0, amti - exemption);
  const amtBands = [
    { top: amtCfg.rate28ThresholdCents, percent: 26 },
    { top: Number.POSITIVE_INFINITY, percent: 28 },
  ];
  const amtBracketTax = (cents: number): number => roundDiv(bandNumerator(0, cents, amtBands), 100n);
  const line13 = Math.max(0, inputs.netCapitalGainCents);
  const line16 = Math.min(line12, line13);
  const line17 = line12 - line16;
  const line18 = amtBracketTax(line17);
  const [ltcg0, ltcg1] = params.ltcgTopsCents[status];
  const line20 = Math.max(0, inputs.taxableIncomeCents - line13);
  const line21 = Math.max(0, ltcg0 - line20);
  const line22 = Math.min(line12, line13);
  const line23 = Math.min(line21, line22);
  const line24 = line22 - line23;
  const ceil24 = params.ordinaryTopsCents[status][3] ?? 0;
  const ordInc = Math.max(0, inputs.taxableIncomeCents - line13);
  const line27 = Math.max(ordInc, Math.min(line20, ceil24));
  const line29 = Math.max(0, ltcg1 - (line21 + line27));
  const line30 = Math.min(line24, line29);
  const line31 = mulRate(line30, 15, 100);
  const line33 = line22 - (line23 + line30);
  const line34 = mulRate(line33, 20, 100);
  const line38 = line18 + line31 + line34;
  const line39 = amtBracketTax(line12);
  const tmtBeforeFtc = Math.min(line38, line39);
  const amtFtc = Math.min(tmtBeforeFtc, Math.max(0, inputs.appliedForeignTaxCreditCents));
  const tmt = Math.max(0, tmtBeforeFtc - amtFtc);
  return {
    amtCents: Math.max(0, tmt - inputs.regularTaxAfterForeignCents),
    tentativeMinimumTaxCents: tmt,
    priorYearAmtCreditAvailableCents: priorCredit,
  };
}

export function referenceForm2441Benefits(
  draft: TaxReturnInputDraft,
  status: RefStatus,
  extra: RefExtraYearParams,
  earnings: { primaryEarnedCents: number; spouseEarnedCents: number },
): RefForm2441Benefits {
  const expenses = draft.dependentCareExpensesCents ?? 0;
  const w2s = (draft.w2s ?? []).filter((w2) => status === "mfj" || w2.owner !== "spouse");
  const w2Box10 = sumOf(
    w2s.map((w) => Math.max(0, (w.box10DependentCareBenefitsCents ?? 0) - (w.dependentCareBenefitsIncludedInBox1Cents ?? 0))),
  );
  const employerBenefits = (draft.employerDependentCareBenefitsCents ?? 0) + w2Box10;
  if (expenses === 0 && employerBenefits === 0) {
    return { taxableEmployerBenefitsCents: 0, eligibleExpensesCents: 0 };
  }
  const cfg = extra.form2441[status];
  const fallbackPersons = () => {
    const depCount = (draft.federalDependentCredits?.dependents ?? []).filter((d) => {
      const age = d.age ?? (d.eicDetails?.birthYear !== undefined ? draft.taxYear - d.eicDetails.birthYear : undefined);
      return (age !== undefined && age < 13) || d.isDisabled === true || d.eicDetails?.disabled === true;
    }).length;
    return depCount + (status === "mfj" && draft.spouseIncapableOfSelfCare === true ? 1 : 0);
  };
  const persons = draft.dependentCareQualifyingPersons ?? fallbackPersons();
  const mfsIneligible = cfg.mfsNeedsException && !draft.dependentCareMfsException;
  const deemedMonthly = persons >= 2 ? cfg.deemedTwoCents : persons === 1 ? cfg.deemedOneCents : 0;
  const pMonths = status === "mfj" ? (draft.dependentCarePrimaryStudentOrDisabledMonths ?? 0) : 0;
  const sMonths = status === "mfj" ? (draft.dependentCareSpouseStudentOrDisabledMonths ?? 0) : 0;
  let pEarned = Math.max(earnings.primaryEarnedCents, pMonths * deemedMonthly);
  let sEarned = Math.max(earnings.spouseEarnedCents, sMonths * deemedMonthly);
  const overlap = pMonths + sMonths - 12;
  if (overlap > 0) {
    const pAlt = Math.max(earnings.primaryEarnedCents, (pMonths - overlap) * deemedMonthly);
    const sAlt = Math.max(earnings.spouseEarnedCents, (sMonths - overlap) * deemedMonthly);
    if (Math.min(pEarned, sAlt) >= Math.min(pAlt, sEarned)) sEarned = sAlt;
    else pEarned = pAlt;
  }
  const earnedLimit = status === "mfj" ? Math.min(pEarned, sEarned) : pEarned;
  const dollarLimit = persons >= 2 ? cfg.twoLimitCents : persons === 1 ? cfg.oneLimitCents : 0;
  const exclLimitCents =
    cfg.mfsNeedsException && draft.dependentCareMfsException ? extra.form2441.single.exclLimitCents : cfg.exclLimitCents;
  const excluded = persons > 0 ? Math.min(employerBenefits, expenses, exclLimitCents, earnedLimit) : 0;
  const taxableEmployerBenefitsCents = Math.max(0, employerBenefits - excluded);
  const reducedLimit = Math.max(0, dollarLimit - excluded);
  const eligibleExpensesCents = mfsIneligible ? 0 : Math.min(expenses - excluded, reducedLimit, earnedLimit);
  return { taxableEmployerBenefitsCents, eligibleExpensesCents };
}

export function referenceForm2441Credit(
  benefits: RefForm2441Benefits,
  status: RefStatus,
  agiCents: number,
  taxLimitCents: number,
  extra: RefExtraYearParams,
): number {
  if (benefits.eligibleExpensesCents <= 0) return 0;
  const cfg = extra.form2441[status];
  let rate = cfg.maxRatePercent;
  for (const stage of cfg.stages) {
    if (agiCents > stage.startCents && rate > stage.floorPercent) {
      const steps = (BigInt(agiCents - stage.startCents) + BigInt(stage.stepCents) - 1n) / BigInt(stage.stepCents);
      const maxDrop = BigInt(rate - stage.floorPercent);
      rate -= Number(steps > maxDrop ? maxDrop : steps);
    }
  }
  const tentative = mulRate(benefits.eligibleExpensesCents, rate, 100);
  return Math.min(tentative, Math.max(0, taxLimitCents));
}

export function referenceForm8962(
  draft: TaxReturnInputDraft,
  status: RefStatus,
  agiCents: number,
  taxExemptInterestCents: number,
  extra: RefExtraYearParams,
): RefForm8962Result {
  const input = draft.form8962;
  if (!input) return { netPremiumTaxCreditCents: 0, excessAptcRepaymentCents: 0 };
  const cfg = extra.form8962;
  const region = input.region ?? "contiguous";
  const guide = cfg.fpl[region];
  const fplCents = guide.baseCents + (input.familySize - 1) * guide.incrementCents;
  const hhIncome = agiCents + taxExemptInterestCents + (input.dependentModifiedAgiCents ?? 0);
  const posIncome = Math.max(0, hhIncome);
  const fplPercent = BigInt(posIncome) > BigInt(fplCents) * 4n ? 401 : Number((BigInt(posIncome) * 100n) / BigInt(fplCents));
  const mfsIneligible = status === "mfs" && !input.mfsDomesticAbuseOrAbandonmentException;
  const cliffIneligible = cfg.has400Cliff && fplPercent === 401;
  const months = input.months && input.months.length > 0 ? input.months : undefined;
  const advanceAptc = months ? sumOf(months.map((m) => m.aptcCents)) : (input.annual?.aptcCents ?? 0);
  const eligible = !mfsIneligible && !cliffIneligible && (fplPercent >= 100 || advanceAptc > 0);

  let bps: number | null = cfg.atOrAbove400Bps;
  if (fplPercent === 400) {
    const last = cfg.tiers.at(-1);
    bps = cfg.has400Cliff && last ? last.endBps : cfg.atOrAbove400Bps;
  } else if (fplPercent < 400) {
    const clamped = Math.max(0, Math.floor(fplPercent));
    for (const tier of cfg.tiers) {
      if (clamped >= tier.minFpl && clamped < tier.maxFpl) {
        if (tier.startBps === tier.endBps) {
          bps = tier.startBps;
        } else {
          const span = tier.maxFpl - tier.minFpl;
          const offset = clamped - tier.minFpl;
          const delta = tier.endBps - tier.startBps;
          bps = tier.startBps + Math.floor((2 * delta * offset + span) / (2 * span));
        }
        break;
      }
    }
  }
  const annualContrib = bps !== null && posIncome > 0 ? mulRate(posIncome, bps, 10_000) : 0;
  const monthlyContrib = roundDiv(BigInt(annualContrib), 12n);
  const periodPtc = (enroll: number, slcsp: number, contrib: number): number =>
    !eligible || slcsp <= 0 ? 0 : Math.min(enroll, Math.max(0, slcsp - contrib));

  let totalPtc = 0;
  let totalAptc = 0;
  if (months) {
    for (const m of months) {
      totalPtc += periodPtc(m.enrollmentPremiumsCents, m.slcspCents, monthlyContrib);
      totalAptc += m.aptcCents;
    }
  } else if (input.annual) {
    totalPtc = periodPtc(input.annual.enrollmentPremiumsCents, input.annual.slcspCents, annualContrib);
    totalAptc = input.annual.aptcCents;
  }
  if (totalPtc >= totalAptc) {
    return { netPremiumTaxCreditCents: totalPtc - totalAptc, excessAptcRepaymentCents: 0 };
  }
  const excessAptc = totalAptc - totalPtc;
  const capTier = status === "single" ? "single" : "other";
  const caps = cfg.repaymentCaps && fplPercent < 400 ? cfg.repaymentCaps[capTier] : null;
  const cap = caps ? (fplPercent < 200 ? caps.under200Cents : fplPercent < 300 ? caps.under300Cents : caps.under400Cents) : null;
  return { netPremiumTaxCreditCents: 0, excessAptcRepaymentCents: cap !== null ? Math.min(excessAptc, cap) : excessAptc };
}

export function referenceEic(
  draft: TaxReturnInputDraft,
  status: RefStatus,
  extra: RefExtraYearParams,
  ctx: { earnedIncomeCents: number; agiCents: number; investmentIncomeCents: number },
): number {
  const input = draft.earnedIncomeCredit;
  if (!input) return 0;
  const cfg = extra.eic;
  const children = input.qualifyingChildrenCount;
  const tier: 0 | 1 | 2 | 3 = children <= 0 ? 0 : children === 1 ? 1 : children === 2 ? 2 : 3;
  const joint = status === "mfj";
  const claimable = draft.primaryClaimable === true || (joint && draft.spouseClaimable === true);
  const combatPay = w2Box12Sum(draft, "primary", "Q") + (joint ? w2Box12Sum(draft, "spouse", "Q") : 0);
  const electCombat = draft.includeCombatPayInEarnedIncome ?? input.electNontaxableCombatPay ?? false;
  const effEarned = ctx.earnedIncomeCents + (electCombat ? combatPay : 0);
  if (input.allRequiredSsnsValidForEmployment === false) return 0;
  if (input.meetsAgeAndResidencyRules === false) return 0;
  if (status === "mfs" && !(input.mfsSeparatedSpouseException && children > 0)) return 0;
  if ((claimable || input.canBeClaimedAsDependent) && children === 0) return 0;
  if (input.isQualifyingChildOfAnother) return 0;
  if (ctx.investmentIncomeCents > cfg.investmentIncomeLimitCents) return 0;
  if (effEarned <= 0) return 0;
  const maxCredit = cfg.maxCreditCents[tier];
  const phaseIn =
    effEarned >= cfg.earnedIncomeAmountCents[tier] ? maxCredit : Math.min(maxCredit, mulRate(effEarned, cfg.creditRateBps[tier], 10_000));
  const phaseStart = (joint ? cfg.phaseoutStartJointCents : cfg.phaseoutStartOtherCents)[tier];
  const completed = (joint ? cfg.completedPhaseoutJointCents : cfg.completedPhaseoutOtherCents)[tier];
  const base = Math.max(effEarned, ctx.agiCents);
  const reduction = base > phaseStart ? mulRate(base - phaseStart, cfg.phaseoutRateBps[tier], 10_000) : 0;
  const phaseoutLimit = base >= completed ? 0 : Math.max(0, maxCredit - reduction);
  return Math.min(phaseIn, phaseoutLimit);
}

export function referenceForm5695PartII(draft: TaxReturnInputDraft, taxLimitCents: number, extra: RefExtraYearParams): number {
  const input = draft.form5695;
  if (!input || !extra.form5695.partIIActive) return 0;
  if (extra.form5695.partIIRegime === "pre_ira_2022") {
    const pct10 = (c: number): number => mulRate(c, 10, 100);
    const priorLifetime = Math.max(input.priorYearLifetimeSection25cCreditCents ?? 0, input.priorYearLifetimeWindowsCreditCents ?? 0);
    const remainingLifetime = Math.max(0, 50_000 - priorLifetime);
    const remainingWindows = Math.max(0, 20_000 - (input.priorYearLifetimeWindowsCreditCents ?? 0));
    const secA =
      (input.mainHomeInUs ?? true) &&
      (input.originalUser ?? true) &&
      (input.expectedUseAtLeast5Years ?? true) &&
      !(input.relatedToNewConstruction ?? false);
    const ins = secA ? Math.min(pct10(input.insulationAndAirSealingCostCents ?? 0), 50_000) : 0;
    let doors = 0;
    if (secA) {
      const list = (input.exteriorDoorCostsCents ?? []).filter((c) => c > 0).sort((a, b) => b - a);
      if (list.length > 0) {
        const first = Math.min(pct10(list[0] ?? 0), 50_000);
        const rest = pct10(sumOf(list.slice(1)));
        doors = Math.min(first + rest, 50_000);
      } else if ((input.exteriorDoorsCostCents ?? 0) > 0) {
        doors = Math.min(pct10(input.exteriorDoorsCostCents ?? 0), 50_000);
      }
    }
    const win = secA ? Math.min(pct10(input.windowsAndSkylightsCostCents ?? 0), remainingWindows) : 0;
    const secB = (input.residenceInUs ?? true) && (input.originallyPlacedInServiceByTaxpayer ?? true);
    const ac = secB ? Math.min(input.centralAirConditionerCostCents ?? 0, 30_000) : 0;
    const wh = secB ? Math.min(input.waterHeaterCostCents ?? 0, 30_000) : 0;
    const furn = secB ? Math.min(input.furnaceOrBoilerCostCents ?? 0, 15_000) : 0;
    const hp = secB
      ? Math.min(input.heatPumpCostCents ?? 0, 30_000) +
        Math.min(input.heatPumpWaterHeaterCostCents ?? 0, 30_000) +
        Math.min(input.biomassStoveOrBoilerCostCents ?? 0, 30_000)
      : 0;
    const tentative = Math.min(ins + doors + win + ac + wh + furn + hp, remainingLifetime);
    return Math.min(tentative, Math.max(0, taxLimitCents));
  }
  const pct = (c: number): number => mulRate(c, 30, 100);
  const secA =
    (input.mainHomeInUs ?? true) &&
    (input.originalUser ?? true) &&
    (input.expectedUseAtLeast5Years ?? true) &&
    !(input.relatedToNewConstruction ?? false);
  const ins = secA ? Math.min(pct(input.insulationAndAirSealingCostCents ?? 0), 120_000) : 0;
  let doors = 0;
  if (secA) {
    const list = (input.exteriorDoorCostsCents ?? []).filter((c) => c > 0).sort((a, b) => b - a);
    if (list.length > 0) {
      const first = Math.min(pct(list[0] ?? 0), 25_000);
      const rest = pct(sumOf(list.slice(1)));
      doors = Math.min(first + rest, 50_000);
    } else if ((input.exteriorDoorsCostCents ?? 0) > 0) {
      doors = Math.min(pct(input.exteriorDoorsCostCents ?? 0), 25_000);
    }
  }
  const win = secA ? Math.min(pct(input.windowsAndSkylightsCostCents ?? 0), 60_000) : 0;
  const secB = (input.residenceInUs ?? true) && (input.originallyPlacedInServiceByTaxpayer ?? true);
  const ac = secB ? Math.min(pct(input.centralAirConditionerCostCents ?? 0), 60_000) : 0;
  const wh = secB ? Math.min(pct(input.waterHeaterCostCents ?? 0), 60_000) : 0;
  const furn = secB ? Math.min(pct(input.furnaceOrBoilerCostCents ?? 0), 60_000) : 0;
  const hpCost = secB
    ? (input.heatPumpCostCents ?? 0) + (input.heatPumpWaterHeaterCostCents ?? 0) + (input.biomassStoveOrBoilerCostCents ?? 0)
    : 0;
  const hasEnabled =
    secB &&
    ((input.centralAirConditionerCostCents ?? 0) > 0 ||
      (input.waterHeaterCostCents ?? 0) > 0 ||
      (input.furnaceOrBoilerCostCents ?? 0) > 0 ||
      hpCost > 0);
  const panel =
    secB && (input.electricalPanelEnabledPropertyInstalled || hasEnabled) ? Math.min(pct(input.electricalPanelCostCents ?? 0), 60_000) : 0;
  const audit =
    (input.homeEnergyAuditCertified ?? false) && (input.mainHomeInUs ?? true)
      ? Math.min(pct(input.homeEnergyAuditCostCents ?? 0), 15_000)
      : 0;
  const general = Math.min(ins + doors + win + ac + wh + furn + panel + audit, 120_000);
  const hp = Math.min(pct(hpCost), 200_000);
  return Math.min(general + hp, Math.max(0, taxLimitCents));
}

export function referenceForm5695PartI(
  draft: TaxReturnInputDraft,
  _taxYear: RefTaxYear,
  taxLimitCents: number,
  extra: RefExtraYearParams,
): number {
  const input = draft.form5695;
  if (!input) return 0;
  const p = extra.form5695;
  const pct = (c: number): number => mulRate(c, 30, 100);
  let cleanCredit = 0;
  let fuelCellCredit = 0;
  if (p.partIActive) {
    const meetsBatt =
      input.batteryStorageCapacityKwh !== undefined ? input.batteryStorageCapacityKwh >= 3 : (input.batteryStorageAtLeast3Kwh ?? true);
    const batt = p.batteryEligible && meetsBatt ? (input.batteryStorageCostCents ?? 0) : 0;
    const cleanCost =
      (input.solarElectricCostCents ?? 0) +
      (input.solarWaterHeatingCostCents ?? 0) +
      (input.smallWindEnergyCostCents ?? 0) +
      (input.geothermalHeatPumpCostCents ?? 0) +
      batt;
    cleanCredit = pct(cleanCost);
    const fcCost = (input.fuelCellMainHomeInUs ?? true) ? (input.fuelCellCostCents ?? 0) : 0;
    const fcKw = fcCost > 0 ? (input.fuelCellCapacityKw ?? 0) : 0;
    const halfKw = fcKw >= 0.5 ? Math.floor(fcKw * 2 + 1e-9) : 0;
    fuelCellCredit = Math.min(pct(fcCost), halfKw * 50_000);
  }
  const carry = p.partICarryforwardAllowed ? (input.priorYearCarryforwardCents ?? 0) : 0;
  return Math.min(cleanCredit + fuelCellCredit + carry, Math.max(0, taxLimitCents));
}
