import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, rateToRational, roundRationalHalfUpToCents, sumSafeCents } from "./core/money.js";
import {
  isScheduleEUnderMastersExclusion,
  type ScheduleCAugustaRule,
  type ScheduleCBusiness,
  type ScheduleCBusinessTravel,
  type ScheduleCDeMinimisSafeHarbor,
  type ScheduleCOtherExpense,
  type ScheduleCPhoneInternet,
  type ScheduleCWorkClothes,
  type ScheduleEPropertyInput,
} from "./core/schemas.js";

const DE_MINIMIS_CAP_WITHOUT_AFS_CENTS = 250_000;
const DE_MINIMIS_CAP_WITH_AFS_CENTS = 500_000;
const AUGUSTA_RULE_MAX_EXCLUDED_DAYS = 14;

interface ScheduleCBusinessTravelResult {
  grossCents: number;
  deductibleCents: number;
  disallowedCents: number;
}

interface ScheduleCDeMinimisResult {
  thresholdCents: number;
  qualifyingItemCount: number;
  excludedItemCount: number;
  deductibleCents: number;
  excludedOverThresholdCents: number;
}

interface ScheduleCPhoneInternetResult {
  phoneDeductibleCents: number;
  internetDeductibleCents: number;
  totalDeductibleCents: number;
}

interface ScheduleCWorkClothesResult {
  grossCents: number;
  deductibleCents: number;
  disallowedCents: number;
}

interface ScheduleCAugustaRuleResult {
  daysRented: number;
  dailyFairMarketRentCents: number;
  grossRentCents: number;
  deductibleCents: number;
  excludedOnScheduleECents: number;
  linkedScheduleEMastersExcluded: boolean;
  exceedsFourteenDays: boolean;
}

export interface ScheduleCSafeHarborsEvaluation {
  businessTravel?: ScheduleCBusinessTravelResult;
  deMinimis?: ScheduleCDeMinimisResult;
  phoneInternet?: ScheduleCPhoneInternetResult;
  workClothes?: ScheduleCWorkClothesResult;
  augustaRule?: ScheduleCAugustaRuleResult;
  travelDeltaCents: number;
  utilitiesDeltaCents: number;
  rentOtherPropertyDeltaCents: number;
  otherExpenses: ScheduleCOtherExpense[];
  hasAnyStructured: boolean;
  warnings: EngineWarning[];
}

function allocatePercentCents(amountCents: number, percent: number, math: LineMath): number {
  if (amountCents <= 0 || percent <= 0) return 0;
  if (percent >= 100) return amountCents;
  const rate = rateToRational(percent);
  const scaled = BigInt(roundRationalHalfUpToCents(rate.num * 10_000n, rate.den));
  return math.applyRationalRate(amountCents, scaled, 1_000_000n);
}

export function calculateScheduleCBusinessTravel(
  travel: ScheduleCBusinessTravel | undefined,
  math: LineMath,
): { result?: ScheduleCBusinessTravelResult; warnings: EngineWarning[] } {
  if (!travel) return { warnings: [] };
  const grossCents = sumSafeCents([
    math.line(travel.airfareCents),
    math.line(travel.lodgingCents),
    math.line(travel.groundTransportCents),
    math.line(travel.otherTravelCents),
  ]);
  if (grossCents === 0) return { result: { grossCents: 0, deductibleCents: 0, disallowedCents: 0 }, warnings: [] };
  if (!travel.awayFromTaxHome || !travel.primarilyBusiness) {
    return {
      result: { grossCents, deductibleCents: 0, disallowedCents: grossCents },
      warnings: [
        {
          code: "SCHEDULE_C_TRAVEL_DISALLOWED",
          message: `Business travel expenses (${formatUsd(grossCents)}) were disallowed because IRC 162(a)(2) requires travel away from your tax home to be primarily for business.`,
        },
      ],
    };
  }
  return { result: { grossCents, deductibleCents: grossCents, disallowedCents: 0 }, warnings: [] };
}

export function calculateScheduleCDeMinimis(
  deMinimis: ScheduleCDeMinimisSafeHarbor | undefined,
  math: LineMath,
): { result?: ScheduleCDeMinimisResult; warnings: EngineWarning[] } {
  if (!deMinimis) return { warnings: [] };
  const thresholdCents = deMinimis.hasApplicableFinancialStatement ? DE_MINIMIS_CAP_WITH_AFS_CENTS : DE_MINIMIS_CAP_WITHOUT_AFS_CENTS;
  let qualifyingItemCount = 0;
  let excludedItemCount = 0;
  let deductibleCents = 0;
  let excludedOverThresholdCents = 0;
  for (const item of deMinimis.items) {
    const unitCents = math.line(item.unitCostCents);
    if (unitCents <= 0 || item.quantity <= 0) continue;
    const totalCents = Number(BigInt(unitCents) * BigInt(item.quantity));
    if (deMinimis.electSafeHarbor && unitCents <= thresholdCents) {
      qualifyingItemCount += item.quantity;
      deductibleCents = sumSafeCents([deductibleCents, totalCents]);
    } else if (unitCents > thresholdCents) {
      excludedItemCount += item.quantity;
      excludedOverThresholdCents = sumSafeCents([excludedOverThresholdCents, totalCents]);
    }
  }
  const warnings: EngineWarning[] = [];
  if (deductibleCents > 0) {
    warnings.push({
      code: "SCHEDULE_C_DE_MINIMIS_ELECTION_STATEMENT",
      message: `De minimis safe harbor deduction (${formatUsd(deductibleCents)} under ${formatUsd(thresholdCents)} per-item limit) requires attaching the annual Treas. Reg. 1.263(a)-1(f) election statement to the return.`,
    });
  }
  if (excludedOverThresholdCents > 0) {
    warnings.push({
      code: "SCHEDULE_C_DE_MINIMIS_OVER_THRESHOLD",
      message: `De minimis safe harbor excluded ${formatUsd(excludedOverThresholdCents)} in items exceeding the ${formatUsd(thresholdCents)} per-item cap; capitalize and depreciate them on Form 4562 instead.`,
    });
  }
  return { result: { thresholdCents, qualifyingItemCount, excludedItemCount, deductibleCents, excludedOverThresholdCents }, warnings };
}

export function calculateScheduleCPhoneInternet(
  phoneInternet: ScheduleCPhoneInternet | undefined,
  math: LineMath,
): ScheduleCPhoneInternetResult | undefined {
  if (!phoneInternet) return undefined;
  const phoneDeductibleCents = allocatePercentCents(math.line(phoneInternet.phoneAnnualCents), phoneInternet.phoneBusinessUsePercent, math);
  const internetDeductibleCents = allocatePercentCents(
    math.line(phoneInternet.internetAnnualCents),
    phoneInternet.internetBusinessUsePercent,
    math,
  );
  return {
    phoneDeductibleCents,
    internetDeductibleCents,
    totalDeductibleCents: sumSafeCents([phoneDeductibleCents, internetDeductibleCents]),
  };
}

export function calculateScheduleCWorkClothes(
  workClothes: ScheduleCWorkClothes | undefined,
  math: LineMath,
): { result?: ScheduleCWorkClothesResult; warnings: EngineWarning[] } {
  if (!workClothes) return { warnings: [] };
  const grossCents = sumSafeCents([math.line(workClothes.costCents), math.line(workClothes.upkeepCents)]);
  if (grossCents === 0) return { result: { grossCents: 0, deductibleCents: 0, disallowedCents: 0 }, warnings: [] };
  if (!workClothes.requiredForWork || !workClothes.notSuitableForEverydayWear) {
    return {
      result: { grossCents, deductibleCents: 0, disallowedCents: grossCents },
      warnings: [
        {
          code: "SCHEDULE_C_WORK_CLOTHES_EVERYDAY_WEAR",
          message: `Work clothing expenses (${formatUsd(grossCents)}) were disallowed because IRC 162 requires clothing to be both required for work and unsuitable for everyday wear.`,
        },
      ],
    };
  }
  return { result: { grossCents, deductibleCents: grossCents, disallowedCents: 0 }, warnings: [] };
}

export function calculateScheduleCAugustaRule(
  augustaRule: ScheduleCAugustaRule | undefined,
  scheduleEProperties: readonly ScheduleEPropertyInput[] | undefined,
  math: LineMath,
): { result?: ScheduleCAugustaRuleResult; warnings: EngineWarning[] } {
  if (!augustaRule) return { warnings: [] };
  const dailyFairMarketRentCents = math.line(augustaRule.dailyFairMarketRentCents);
  const daysRented = augustaRule.daysRented;
  const grossRentCents = daysRented > 0 && dailyFairMarketRentCents > 0 ? Number(BigInt(daysRented) * BigInt(dailyFairMarketRentCents)) : 0;
  const linkedProp =
    augustaRule.linkedScheduleEPropertyIndex !== undefined ? scheduleEProperties?.[augustaRule.linkedScheduleEPropertyIndex] : undefined;
  const linkedDays = linkedProp?.fairRentalDays ?? daysRented;
  const linkedScheduleEMastersExcluded =
    linkedProp !== undefined
      ? isScheduleEUnderMastersExclusion(linkedProp)
      : daysRented >= 1 && daysRented <= AUGUSTA_RULE_MAX_EXCLUDED_DAYS;
  const exceedsFourteenDays = daysRented > AUGUSTA_RULE_MAX_EXCLUDED_DAYS || linkedDays > AUGUSTA_RULE_MAX_EXCLUDED_DAYS;
  const documented = augustaRule.fairMarketRateDocumented && augustaRule.bonaFideBusinessMeetings;
  const warnings: EngineWarning[] =
    grossRentCents > 0
      ? [
          {
            code: "AUGUSTA_RULE_SCHEDULE_C_SELF_RENTAL",
            message: `Augusta rule rent (${formatUsd(grossRentCents)} for ${daysRented} days) was not deducted on Schedule C: a sole proprietorship is not a separate taxpayer and cannot deduct rent paid to its owner. The IRC 280A(g) exclusion applies only to rent paid by a separate entity (S corporation, C corporation, or partnership); report that rent on Schedule E with fewer than 15 rental days.`,
          },
        ]
      : [];
  if (grossRentCents > 0 && !documented) {
    const missing = [
      !augustaRule.fairMarketRateDocumented ? "documented fair-market rental rate" : "",
      !augustaRule.bonaFideBusinessMeetings ? "bona fide business meeting records" : "",
    ].filter(Boolean);
    warnings.push({
      code: "AUGUSTA_RULE_DOCUMENTATION_MISSING",
      message: `Augusta rule entry (${formatUsd(grossRentCents)}) is missing ${missing.join(" and ")}; without them the paying business's IRC 162(a) rent deduction is at risk on examination. These records do not change Schedule E, where the IRC 280A(g) exclusion turns on personal use as a residence and fewer than 15 rental days.`,
    });
  }
  return {
    result: {
      daysRented,
      dailyFairMarketRentCents,
      grossRentCents,
      deductibleCents: 0,
      excludedOnScheduleECents: 0,
      linkedScheduleEMastersExcluded,
      exceedsFourteenDays,
    },
    warnings,
  };
}

export function evaluateScheduleCSafeHarbors(
  business: ScheduleCBusiness,
  scheduleEProperties: readonly ScheduleEPropertyInput[] | undefined,
  math: LineMath,
): ScheduleCSafeHarborsEvaluation {
  const travelEval = calculateScheduleCBusinessTravel(business.businessTravel, math);
  const deMinimisEval = calculateScheduleCDeMinimis(business.deMinimisSafeHarbor, math);
  const phoneInternet = calculateScheduleCPhoneInternet(business.phoneInternet, math);
  const workClothesEval = calculateScheduleCWorkClothes(business.workClothes, math);
  const augustaEval = calculateScheduleCAugustaRule(business.augustaRule, scheduleEProperties, math);

  const otherExpenses: ScheduleCOtherExpense[] = [];
  if (deMinimisEval.result && deMinimisEval.result.deductibleCents > 0) {
    otherExpenses.push({ description: "De minimis safe harbor (Reg. 1.263(a)-1(f))", amountCents: deMinimisEval.result.deductibleCents });
  }
  if (workClothesEval.result && workClothesEval.result.deductibleCents > 0) {
    otherExpenses.push({
      description: "Specialized work clothes and uniforms (IRC 162)",
      amountCents: workClothesEval.result.deductibleCents,
    });
  }

  const hasAnyStructured =
    business.businessTravel !== undefined ||
    business.deMinimisSafeHarbor !== undefined ||
    business.phoneInternet !== undefined ||
    business.workClothes !== undefined ||
    business.augustaRule !== undefined;

  return {
    ...(travelEval.result && { businessTravel: travelEval.result }),
    ...(deMinimisEval.result && { deMinimis: deMinimisEval.result }),
    ...(phoneInternet && { phoneInternet }),
    ...(workClothesEval.result && { workClothes: workClothesEval.result }),
    ...(augustaEval.result && { augustaRule: augustaEval.result }),
    travelDeltaCents: travelEval.result?.deductibleCents ?? 0,
    utilitiesDeltaCents: phoneInternet?.totalDeductibleCents ?? 0,
    rentOtherPropertyDeltaCents: augustaEval.result?.deductibleCents ?? 0,
    otherExpenses,
    hasAnyStructured,
    warnings: [...travelEval.warnings, ...deMinimisEval.warnings, ...workClothesEval.warnings, ...augustaEval.warnings],
  };
}
