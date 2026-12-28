import type { EngineWarning } from "../../core/engine-warning.js";
import type { FilingStatus, StateResidency, TaxReturnInputDraft } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";

interface NyLocalDurationInput {
  filingStatus?: FilingStatus | undefined;
  qualifyingSurvivingSpouse?: boolean | undefined;
  nyStateResidency?: StateResidency["residency"] | undefined;
  nyStateResidentMonths?: number | undefined;
  nyLocalResidency?: TaxReturnInputDraft["nyLocalResidency"] | undefined;
}

interface NyLocalDurationAssessment {
  nycPartYear: boolean;
  yonkersPartYear: boolean;
  yonkersHasExplicitAllocation: boolean;
  nycMissingMonths: boolean;
  yonkersMissingMonths: boolean;
  maxMonths: number;
  warnings: EngineWarning[];
}

function validMonth(value: number | undefined): number | undefined {
  return value !== undefined && Number.isSafeInteger(value) && value >= 1 && value <= 12 ? value : undefined;
}

export function assessNyLocalDuration(params: NyLocalDurationInput): NyLocalDurationAssessment {
  const nyFullYearAllowed = params.nyStateResidency === undefined || params.nyStateResidency === "full_year";
  const nyPartYearAllowed = params.nyStateResidency !== "nonresident";
  const local = params.nyLocalResidency;
  const nycFullYear = nyFullYearAllowed && local?.nycFullYearResident === true;
  const yonkersFullYear = nyFullYearAllowed && local?.yonkersFullYearResident === true;
  const nycPartYear = !nycFullYear && nyPartYearAllowed && local?.nycPartYearResident === true;
  const yonkersPartYear = !yonkersFullYear && nyPartYearAllowed && local?.yonkersPartYearResident === true;
  const nyStateLimit =
    params.nyStateResidency === "part_year" && params.nyStateResidentMonths !== undefined ? params.nyStateResidentMonths : undefined;
  const maxMonths = nyStateLimit ?? 12;
  const yonkersHasExplicitAllocation =
    local?.yonkersIncomePercentageBps !== undefined || local?.yonkersPartYearNetStateTaxCents !== undefined;
  const nycMonths = nycPartYear ? validMonth(local?.nycMonthsResident) : undefined;
  const yonkersMonths = yonkersPartYear ? validMonth(local?.yonkersMonthsResident) : undefined;
  const nycMissingMonths = nycPartYear && nycMonths === undefined;
  const yonkersMissingMonths = yonkersPartYear && yonkersMonths === undefined && !yonkersHasExplicitAllocation;
  const warnings: EngineWarning[] = [];

  if (nycMissingMonths && yonkersMissingMonths) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_REQUIRED",
      message:
        "Part-year New York City and Yonkers residency require residency months (or explicit Form IT-360.1 Part 5 Yonkers allocation). Without them, each city defaults to 12 months. Enter nyLocalResidency.nycMonthsResident and nyLocalResidency.yonkersMonthsResident.",
    });
  } else if (nycMissingMonths) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_REQUIRED",
      message:
        "Part-year New York City residency requires the number of months lived in New York City (1–12). Without it, New York City tax and credits default to 12 months. Enter nyLocalResidency.nycMonthsResident.",
    });
  } else if (yonkersMissingMonths) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_REQUIRED",
      message:
        "Part-year Yonkers residency requires the number of months lived in Yonkers (1–12) or an explicit Form IT-360.1 Part 5 allocation (yonkersIncomePercentageBps or yonkersPartYearNetStateTaxCents). Without one, Yonkers tax defaults to 12 months.",
    });
  }

  const joint =
    params.filingStatus !== undefined &&
    isJointSpouseReturn({ filingStatus: params.filingStatus, qualifyingSurvivingSpouse: params.qualifyingSurvivingSpouse });
  const jointSuffix = joint
    ? " If spouses filing jointly changed city residency at different times, each spouse must compute Form IT-360.1 separately under the Form IT-360.1 instructions."
    : "";
  const limitText = nyStateLimit !== undefined ? `New York State part-year residency months (${nyStateLimit})` : "12 months";

  if (nycMonths !== undefined && yonkersMonths !== undefined && nycMonths + yonkersMonths > maxMonths) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT",
      message: `Combined part-year New York City (${nycMonths}) and Yonkers (${yonkersMonths}) residency months (${nycMonths + yonkersMonths}) exceed ${limitText}.${jointSuffix}`,
    });
  } else if (nyStateLimit !== undefined && nycMonths !== undefined && nycMonths > nyStateLimit) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT",
      message: `Part-year New York City residency months (${nycMonths}) exceed New York State part-year residency months (${nyStateLimit}).${jointSuffix}`,
    });
  } else if (nyStateLimit !== undefined && yonkersMonths !== undefined && yonkersMonths > nyStateLimit) {
    warnings.push({
      code: "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT",
      message: `Part-year Yonkers residency months (${yonkersMonths}) exceed New York State part-year residency months (${nyStateLimit}).${jointSuffix}`,
    });
  }

  return { nycPartYear, yonkersPartYear, yonkersHasExplicitAllocation, nycMissingMonths, yonkersMissingMonths, maxMonths, warnings };
}
