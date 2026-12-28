import type { EngineWarning } from "../../core/engine-warning.js";
import type { FilingStatus, StateResidency, TaxReturnInputDraft } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";
import { dayOfYear, daysInTaxYear, parseIsoDate } from "../move-dates.js";

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const MONTH_FRACTION_SCALE = 377_580;
const HALF_MONTH_SCALE = MONTH_FRACTION_SCALE / 2;

interface NyLocalDurationInput {
  taxYear?: number | undefined;
  filingStatus?: FilingStatus | undefined;
  qualifyingSurvivingSpouse?: boolean | undefined;
  nyStateResidency?: StateResidency["residency"] | undefined;
  nyStateResidentMonths?: number | undefined;
  nyStateResidentDays?: number | undefined;
  nyStateStartDate?: string | undefined;
  nyStateEndDate?: string | undefined;
  nyLocalResidency?: TaxReturnInputDraft["nyLocalResidency"] | undefined;
  nycEitcEligible?: boolean | undefined;
  nycCdccRefundableEligible?: boolean | undefined;
}

interface NyLocalDurationAssessment {
  nycPartYear: boolean;
  yonkersPartYear: boolean;
  yonkersHasExplicitAllocation: boolean;
  nycMissingMonths: boolean;
  yonkersMissingMonths: boolean;
  nycNeedsShortStayIncome: boolean;
  nycNeedsShortStayNyAgi: boolean;
  nycNeedsShortStayFederalAgi: boolean;
  yonkersNeedsShortStayAllocation: boolean;
  maxMonths: number;
  maxCombinedMonths: number;
  warnings: EngineWarning[];
}

interface StateDurationLimit {
  singleMax: number;
  combinedMax: number;
  singleLabel: string;
  combinedLabel: string;
}

function validMonth(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 12 ? value : undefined;
}

function validNonNegativeCents(value: number | undefined): boolean {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0;
}

function validSignedCents(value: number | undefined): boolean {
  return value !== undefined && Number.isSafeInteger(value);
}

function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function validBps(value: number | undefined): boolean {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 10_000;
}

function validStateMonth(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 12 ? value : undefined;
}

function monthLength(taxYear: number, month: number): number {
  if (month === 2) return daysInTaxYear(taxYear) === 366 ? 29 : 28;
  return DAYS_IN_MONTH[month - 1] ?? 30;
}

function monthsFromScaledFraction(scaledMonths: number): { singleMax: number; combinedMax: number } {
  const singleMax = Math.floor((scaledMonths + HALF_MONTH_SCALE - 1) / MONTH_FRACTION_SCALE);
  const combinedMax =
    scaledMonths <= MONTH_FRACTION_SCALE ? singleMax : Math.floor((scaledMonths + MONTH_FRACTION_SCALE - 1) / MONTH_FRACTION_SCALE);
  return { singleMax, combinedMax };
}

function scaledMonthsFromDates(startDate: string, endDate: string, taxYear: number): number | null {
  const start = parseIsoDate(startDate);
  const end = parseIsoDate(endDate);
  if (!start || !end || start.year !== taxYear || end.year !== taxYear) return null;
  const startDoy = dayOfYear(startDate);
  const endDoy = dayOfYear(endDate);
  if (startDoy === null || endDoy === null || endDoy < startDoy) return null;
  let scaled = 0;
  let monthStartDoy = 1;
  for (let month = 1; month <= 12; month++) {
    const dim = monthLength(taxYear, month);
    const monthEndDoy = monthStartDoy + dim - 1;
    const overlap = Math.min(endDoy, monthEndDoy) - Math.max(startDoy, monthStartDoy) + 1;
    if (overlap > 0) scaled += overlap * (MONTH_FRACTION_SCALE / dim);
    monthStartDoy = monthEndDoy + 1;
  }
  return scaled;
}

function maxScaledMonthsForDays(residentDays: number, taxYear: number): number | null {
  if (!Number.isSafeInteger(residentDays) || residentDays < 0) return null;
  const totalDays = daysInTaxYear(taxYear);
  if (residentDays === 0) return 0;
  if (residentDays >= totalDays) return 12 * MONTH_FRACTION_SCALE;
  const dailyWeights: number[] = [];
  for (let month = 1; month <= 12; month++) {
    const dim = monthLength(taxYear, month);
    const weight = MONTH_FRACTION_SCALE / dim;
    for (let day = 0; day < dim; day++) dailyWeights.push(weight);
  }
  let windowSum = 0;
  for (let i = 0; i < residentDays; i++) windowSum += dailyWeights[i] ?? 0;
  let maxSum = windowSum;
  for (let i = residentDays; i < dailyWeights.length; i++) {
    windowSum += (dailyWeights[i] ?? 0) - (dailyWeights[i - residentDays] ?? 0);
    if (windowSum > maxSum) maxSum = windowSum;
  }
  return maxSum;
}

function monthUnit(count: number): string {
  return count === 1 ? "month" : "months";
}

function resolveNyStateDurationLimit(params: NyLocalDurationInput): StateDurationLimit | undefined {
  if (params.nyStateResidency !== "part_year") return undefined;
  const candidates: StateDurationLimit[] = [];
  const explicitMonths = validStateMonth(params.nyStateResidentMonths);
  if (explicitMonths !== undefined) {
    const label = `New York State part-year residency months (${explicitMonths})`;
    candidates.push({ singleMax: explicitMonths, combinedMax: explicitMonths, singleLabel: label, combinedLabel: label });
  }
  const taxYear = params.taxYear;
  if (taxYear !== undefined && params.nyStateStartDate !== undefined && params.nyStateEndDate !== undefined) {
    const scaled = scaledMonthsFromDates(params.nyStateStartDate, params.nyStateEndDate, taxYear);
    if (scaled !== null) {
      const { singleMax, combinedMax } = monthsFromScaledFraction(scaled);
      const range = `${params.nyStateStartDate} to ${params.nyStateEndDate}`;
      candidates.push({
        singleMax,
        combinedMax,
        singleLabel: `New York State part-year residency period (${range}: ${singleMax} ${monthUnit(singleMax)})`,
        combinedLabel: `New York State part-year residency period (${range}: ${combinedMax} ${monthUnit(combinedMax)})`,
      });
    }
  }
  if (taxYear !== undefined && params.nyStateResidentDays !== undefined) {
    const maxScaled = maxScaledMonthsForDays(params.nyStateResidentDays, taxYear);
    if (maxScaled !== null) {
      const { singleMax, combinedMax } = monthsFromScaledFraction(maxScaled);
      const days = params.nyStateResidentDays;
      const dayUnit = days === 1 ? "day" : "days";
      candidates.push({
        singleMax,
        combinedMax,
        singleLabel: `New York State part-year residency period (${days} ${dayUnit}: ${singleMax} ${monthUnit(singleMax)})`,
        combinedLabel: `New York State part-year residency period (${days} ${dayUnit}: ${combinedMax} ${monthUnit(combinedMax)})`,
      });
    }
  }
  const first = candidates[0];
  if (!first) return undefined;
  let bestSingle = first;
  let bestCombined = first;
  for (let i = 1; i < candidates.length; i++) {
    const candidate = candidates[i];
    if (!candidate) continue;
    if (candidate.singleMax < bestSingle.singleMax) bestSingle = candidate;
    if (candidate.combinedMax < bestCombined.combinedMax) bestCombined = candidate;
  }
  return {
    singleMax: bestSingle.singleMax,
    combinedMax: bestCombined.combinedMax,
    singleLabel: bestSingle.singleLabel,
    combinedLabel: bestCombined.combinedLabel,
  };
}

export function assessNyLocalDuration(params: NyLocalDurationInput): NyLocalDurationAssessment {
  const nyFullYearAllowed = params.nyStateResidency === undefined || params.nyStateResidency === "full_year";
  const nyPartYearAllowed = params.nyStateResidency !== "nonresident";
  const local = params.nyLocalResidency;
  const nycFullYear = nyFullYearAllowed && local?.nycFullYearResident === true;
  const yonkersFullYear = nyFullYearAllowed && local?.yonkersFullYearResident === true;
  const nycPartYear = !nycFullYear && nyPartYearAllowed && local?.nycPartYearResident === true;
  const yonkersPartYear = !yonkersFullYear && nyPartYearAllowed && local?.yonkersPartYearResident === true;
  const stateLimit = resolveNyStateDurationLimit(params);
  const maxMonths = stateLimit?.singleMax ?? 12;
  const maxCombinedMonths = stateLimit?.combinedMax ?? 12;
  const nycHasExplicitIncome = validNonNegativeCents(local?.nycPartYearTaxableIncomeCents);
  const nycHasExplicitNyAgi = validSignedCents(local?.nycPartYearNyAgiCents);
  const nycHasExplicitFederalAgi = validSignedCents(local?.nycPartYearFederalAgiCents);
  const yonkersHasExplicitAllocation =
    validBps(local?.yonkersIncomePercentageBps) || validNonNegativeCents(local?.yonkersPartYearNetStateTaxCents);
  const nycMonths = nycPartYear ? validMonth(local?.nycMonthsResident) : undefined;
  const yonkersMonths = yonkersPartYear ? validMonth(local?.yonkersMonthsResident) : undefined;
  const nycMissingMonths = nycPartYear && nycMonths === undefined;
  const yonkersMissingMonths = yonkersPartYear && yonkersMonths === undefined && !yonkersHasExplicitAllocation;
  const nycNeedsShortStayIncome = nycPartYear && nycMonths === 0 && !nycHasExplicitIncome;
  const nycNeedsShortStayNyAgi = nycPartYear && nycMonths === 0 && params.nycEitcEligible === true && !nycHasExplicitNyAgi;
  const nycNeedsShortStayFederalAgi =
    nycPartYear && nycMonths === 0 && params.nycCdccRefundableEligible === true && !nycHasExplicitFederalAgi;
  const yonkersNeedsShortStayAllocation = yonkersPartYear && yonkersMonths === 0 && !yonkersHasExplicitAllocation;
  const warnings: EngineWarning[] = [];

  if (nycMissingMonths && yonkersMissingMonths) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_REQUIRED",
      message:
        "Part-year New York City and Yonkers residency require residency months (0–12, or explicit Form IT-360.1 Part 5 Yonkers allocation). Without them, each city defaults to 12 months. Enter nyLocalResidency.nycMonthsResident and nyLocalResidency.yonkersMonthsResident.",
    });
  } else if (nycMissingMonths) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_REQUIRED",
      message:
        "Part-year New York City residency requires the number of full months lived in New York City (0–12 under Form IT-360.1). Without it, New York City tax and credits default to 12 months. Enter nyLocalResidency.nycMonthsResident.",
    });
  } else if (yonkersMissingMonths) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_REQUIRED",
      message:
        "Part-year Yonkers residency requires the number of full months lived in Yonkers (0–12) or an explicit Form IT-360.1 Part 5 allocation (yonkersIncomePercentageBps or yonkersPartYearNetStateTaxCents). Without one, Yonkers tax defaults to 12 months.",
    });
  }

  const missingShortStay: string[] = [];
  if (nycNeedsShortStayIncome) {
    missingShortStay.push(
      "New York City resident-period taxable income (nyLocalResidency.nycPartYearTaxableIncomeCents, Form IT-360.1 line 47, or 0 if none)",
    );
  }
  if (nycNeedsShortStayNyAgi) {
    missingShortStay.push(
      "New York City resident-period New York AGI (nyLocalResidency.nycPartYearNyAgiCents, Form IT-360.1 line 20, column B, or 0 if none) for the New York City earned income credit (Form IT-215 Worksheet C)",
    );
  }
  if (nycNeedsShortStayFederalAgi) {
    missingShortStay.push(
      "New York City resident-period federal AGI (nyLocalResidency.nycPartYearFederalAgiCents, Form IT-360.1 line 18, column B, or 0 if none) for the refundable New York City child and dependent care credit (Form IT-216 Worksheet 2)",
    );
  }
  if (yonkersNeedsShortStayAllocation) {
    missingShortStay.push(
      "an explicit Form IT-360.1 Part 5 Yonkers allocation (yonkersIncomePercentageBps or yonkersPartYearNetStateTaxCents)",
    );
  }
  if (missingShortStay.length > 0) {
    const nycNeedsAny = nycNeedsShortStayIncome || nycNeedsShortStayNyAgi || nycNeedsShortStayFederalAgi;
    const bothCities = nycNeedsAny && yonkersNeedsShortStayAllocation;
    const subject = bothCities
      ? "Part-year New York City and Yonkers residencies of 0 full months (one-half month or less under Form IT-360.1)"
      : nycNeedsAny
        ? "Part-year New York City residency of 0 full months (one-half month or less under Form IT-360.1)"
        : "Part-year Yonkers residency of 0 full months (one-half month or less under Form IT-360.1)";
    const verb = bothCities ? "require" : "requires";
    const impact =
      !nycNeedsShortStayIncome && !yonkersNeedsShortStayAllocation
        ? "so part-year New York City credits are not dropped to $0 via a 0/12 fallback."
        : "so local income, tax, and credits are not dropped to $0 via a 0/12 fallback.";
    warnings.push({ code: "NY_PART_YEAR_LOCAL_INCOME_REQUIRED", message: `${subject} ${verb} ${joinList(missingShortStay)} ${impact}` });
  }

  const joint =
    params.filingStatus !== undefined &&
    isJointSpouseReturn({ filingStatus: params.filingStatus, qualifyingSurvivingSpouse: params.qualifyingSurvivingSpouse });
  const jointSuffix = joint
    ? " If spouses filing jointly changed city residency at different times, each spouse must compute Form IT-360.1 separately under the Form IT-360.1 instructions."
    : "";
  const combinedLimitText = stateLimit ? stateLimit.combinedLabel : "12 months";

  if (nycMonths !== undefined && yonkersMonths !== undefined && nycMonths + yonkersMonths > maxCombinedMonths) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT",
      message: `Combined part-year New York City (${nycMonths}) and Yonkers (${yonkersMonths}) residency months (${nycMonths + yonkersMonths}) exceed ${combinedLimitText}.${jointSuffix}`,
    });
  } else if (stateLimit !== undefined && nycMonths !== undefined && nycMonths > stateLimit.singleMax) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT",
      message: `Part-year New York City residency months (${nycMonths}) exceed ${stateLimit.singleLabel}.${jointSuffix}`,
    });
  } else if (stateLimit !== undefined && yonkersMonths !== undefined && yonkersMonths > stateLimit.singleMax) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT",
      message: `Part-year Yonkers residency months (${yonkersMonths}) exceed ${stateLimit.singleLabel}.${jointSuffix}`,
    });
  }

  return {
    nycPartYear,
    yonkersPartYear,
    yonkersHasExplicitAllocation,
    nycMissingMonths,
    yonkersMissingMonths,
    nycNeedsShortStayIncome,
    nycNeedsShortStayNyAgi,
    nycNeedsShortStayFederalAgi,
    yonkersNeedsShortStayAllocation,
    maxMonths,
    maxCombinedMonths,
    warnings,
  };
}
