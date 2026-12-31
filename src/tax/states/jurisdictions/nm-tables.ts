import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { StateResidency, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import type { StateReturnLine } from "../../core/state-types.js";
import { isJointSpouseReturn } from "../brackets.js";
import { parseIsoDate } from "../move-dates.js";

function daysBeforeYear(year: number): number {
  const y = year - 1;
  return 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400);
}

function isoSerial(year: number, month: number, day: number): number {
  const offsets = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return daysBeforeYear(year) + (offsets[month - 1] ?? 0) + (leap && month > 2 ? 1 : 0) + day;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  return [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] ?? 0;
}

function nmLictrDateSpanAtLeastSixMonths(startDate: string | undefined, endDate: string | undefined, taxYear: number): boolean | null {
  if (!startDate || !endDate) return null;
  const rawStart = parseIsoDate(startDate);
  const rawEnd = parseIsoDate(endDate);
  if (!rawStart || !rawEnd) return null;
  const startYear = Math.max(rawStart.year, taxYear);
  const startMonth = rawStart.year < taxYear ? 1 : rawStart.month;
  const startDay = rawStart.year < taxYear ? 1 : rawStart.day;
  const endYear = Math.min(rawEnd.year, taxYear);
  const endMonth = rawEnd.year > taxYear ? 12 : rawEnd.month;
  const endDay = rawEnd.year > taxYear ? 31 : rawEnd.day;
  if (startYear > taxYear || endYear < taxYear) return false;
  const startSerial = isoSerial(startYear, startMonth, startDay);
  const endSerial = isoSerial(endYear, endMonth, endDay);
  if (endSerial < startSerial) return null;
  if (endSerial - startSerial + 1 >= 183) return true;
  const targetZero = startYear * 12 + (startMonth - 1) + 6;
  const targetYear = Math.floor(targetZero / 12);
  const targetMonth = (targetZero % 12) + 1;
  const targetDay = Math.min(startDay, daysInMonth(targetYear, targetMonth));
  return endSerial >= isoSerial(targetYear, targetMonth, targetDay) - 1;
}

export function nmLictrResidencyStatus(entry: StateResidency | undefined, taxYear: number): { eligible: boolean; unverified: boolean } {
  if (!entry || entry.residency === "full_year") return { eligible: true, unverified: false };
  if (entry.residency !== "part_year") return { eligible: false, unverified: false };
  if (entry.residentDays !== undefined) return { eligible: entry.residentDays >= 183, unverified: false };
  const dateSpan = nmLictrDateSpanAtLeastSixMonths(entry.startDate, entry.endDate, taxYear);
  if (dateSpan !== null) return { eligible: dateSpan, unverified: false };
  if (entry.residentMonths !== undefined) return { eligible: entry.residentMonths >= 6, unverified: false };
  return { eligible: true, unverified: true };
}

const NM_LICTR_UPPER_BOUNDS_DOLLARS = [
  1_000, 1_500, 2_500, 7_500, 8_000, 9_000, 10_000, 11_500, 13_000, 14_500, 16_500, 18_000, 19_500, 21_000, 23_000, 24_500, 26_000, 27_500,
  29_500, 31_000, 32_500, 34_000, 36_000,
] as const;

const NM_LICTR_TABLES: Record<TaxYear, readonly (readonly number[])[]> = {
  2022: [
    [195, 260, 325, 390, 455, 520],
    [220, 315, 405, 505, 570, 675],
    [220, 315, 405, 505, 570, 705],
    [220, 315, 405, 505, 570, 730],
    [205, 310, 390, 495, 575, 730],
    [185, 285, 375, 480, 575, 700],
    [170, 250, 340, 425, 510, 665],
    [145, 210, 275, 360, 445, 600],
    [130, 185, 235, 295, 365, 480],
    [115, 170, 220, 275, 315, 390],
    [105, 155, 185, 235, 285, 335],
    [100, 130, 165, 210, 250, 300],
    [90, 115, 145, 180, 220, 260],
    [80, 105, 140, 165, 185, 230],
    [80, 105, 140, 165, 185, 230],
    [75, 100, 120, 145, 170, 195],
    [65, 90, 115, 140, 155, 180],
    [55, 80, 105, 130, 140, 170],
    [50, 75, 100, 115, 130, 155],
    [40, 55, 80, 100, 115, 130],
    [35, 50, 65, 80, 100, 105],
    [25, 40, 50, 65, 80, 90],
    [15, 35, 40, 55, 65, 75],
  ],
  2023: [
    [211, 281, 352, 422, 492, 563],
    [238, 341, 438, 546, 617, 730],
    [238, 341, 438, 546, 617, 763],
    [238, 341, 438, 546, 617, 790],
    [222, 335, 422, 536, 622, 790],
    [200, 308, 406, 519, 622, 757],
    [184, 271, 368, 460, 552, 720],
    [157, 227, 298, 390, 481, 649],
    [141, 200, 254, 319, 395, 519],
    [124, 184, 238, 298, 341, 422],
    [114, 168, 200, 254, 308, 362],
    [108, 141, 179, 227, 271, 325],
    [97, 124, 157, 195, 238, 281],
    [87, 114, 151, 179, 200, 249],
    [87, 114, 151, 179, 200, 249],
    [81, 108, 130, 157, 184, 211],
    [70, 97, 124, 151, 168, 195],
    [60, 87, 114, 141, 151, 184],
    [54, 81, 108, 124, 141, 168],
    [43, 60, 87, 108, 124, 141],
    [38, 54, 70, 87, 108, 114],
    [27, 43, 54, 70, 87, 97],
    [16, 38, 43, 60, 70, 81],
  ],
  2024: [
    [218, 291, 364, 437, 510, 583],
    [246, 353, 454, 566, 639, 757],
    [246, 353, 454, 566, 639, 791],
    [246, 353, 454, 566, 639, 819],
    [230, 347, 437, 555, 645, 819],
    [207, 319, 420, 538, 645, 785],
    [190, 280, 381, 476, 572, 746],
    [162, 235, 308, 403, 499, 673],
    [145, 207, 263, 331, 409, 538],
    [129, 190, 246, 308, 353, 437],
    [117, 173, 207, 263, 319, 375],
    [112, 145, 185, 235, 280, 336],
    [100, 129, 162, 201, 246, 291],
    [89, 117, 157, 185, 207, 258],
    [89, 117, 157, 185, 207, 258],
    [84, 112, 134, 162, 190, 218],
    [72, 100, 129, 157, 173, 201],
    [61, 89, 117, 145, 157, 190],
    [56, 84, 112, 129, 145, 173],
    [44, 61, 89, 112, 129, 145],
    [39, 56, 72, 89, 112, 117],
    [28, 44, 56, 72, 89, 100],
    [16, 39, 44, 61, 72, 84],
  ],
  2025: [
    [224, 298, 373, 448, 522, 597],
    [252, 362, 465, 580, 655, 775],
    [252, 362, 465, 580, 655, 810],
    [252, 362, 465, 580, 655, 839],
    [235, 356, 448, 568, 660, 839],
    [212, 327, 431, 551, 660, 804],
    [195, 287, 390, 488, 586, 764],
    [166, 241, 316, 413, 511, 689],
    [149, 212, 270, 339, 419, 551],
    [132, 195, 252, 316, 362, 448],
    [120, 178, 212, 270, 327, 385],
    [114, 149, 189, 241, 287, 344],
    [103, 132, 166, 206, 252, 298],
    [91, 120, 160, 189, 212, 264],
    [91, 120, 160, 189, 212, 264],
    [86, 114, 137, 166, 195, 224],
    [74, 103, 132, 160, 178, 206],
    [63, 91, 120, 149, 160, 195],
    [57, 86, 114, 132, 149, 178],
    [45, 63, 91, 114, 132, 149],
    [40, 57, 74, 91, 114, 120],
    [28, 45, 57, 74, 91, 103],
    [17, 40, 45, 63, 74, 86],
  ],
  2026: [
    [230, 307, 384, 461, 538, 615],
    [260, 372, 479, 597, 674, 799],
    [260, 372, 479, 597, 674, 834],
    [260, 372, 479, 597, 674, 864],
    [242, 367, 461, 586, 680, 864],
    [219, 337, 444, 568, 680, 828],
    [201, 296, 402, 503, 603, 787],
    [171, 248, 325, 426, 526, 710],
    [153, 219, 278, 349, 432, 568],
    [136, 201, 260, 325, 372, 461],
    [124, 183, 219, 278, 337, 396],
    [118, 153, 195, 248, 296, 355],
    [106, 136, 171, 213, 260, 307],
    [94, 124, 165, 195, 219, 272],
    [94, 124, 165, 195, 219, 272],
    [88, 118, 142, 171, 201, 230],
    [76, 106, 136, 165, 183, 213],
    [65, 94, 124, 153, 165, 201],
    [59, 88, 118, 136, 153, 183],
    [47, 65, 94, 118, 136, 153],
    [41, 59, 76, 94, 118, 124],
    [29, 47, 59, 76, 94, 106],
    [17, 41, 47, 65, 76, 88],
  ],
};

export function nmLictrCreditCents(
  mgiCents: number,
  taxYear: TaxYear,
  exemptions: number,
  separateDivisor: bigint,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
): number {
  if (mgiCents < 0 || mgiCents > d(36_000) || exemptions <= 0) return 0;
  const col = Math.min(5, Math.max(0, exemptions - 1));
  const rowIndex = NM_LICTR_UPPER_BOUNDS_DOLLARS.findIndex((upperDollars) => mgiCents <= d(upperDollars));
  if (rowIndex < 0) return 0;
  const baseCents = d(NM_LICTR_TABLES[taxYear]?.[rowIndex]?.[col] ?? 0);
  return applyRate(baseCents, 1n, separateDivisor);
}

const NM_CHILD_DAY_CARE_MGI_LIMIT_CENTS = d(30_160);
const NM_CHILD_DAY_CARE_PER_CHILD_CAP_CENTS = d(480);
const NM_CHILD_DAY_CARE_TOTAL_CAP_CENTS = d(1_200);

export function nmChildDayCareCreditCents(
  input: TaxReturnInput,
  mgiCents: number,
  fedCdccCents: number,
  separateDivisor: bigint,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
): number {
  const expensesCents = input.dependentCareExpensesCents ?? 0;
  if (expensesCents <= 0 || mgiCents < 0 || mgiCents > NM_CHILD_DAY_CARE_MGI_LIMIT_CENTS) return 0;
  const deps = input.federalDependentCredits?.dependents ?? [];
  const qualifyingUnder15 = deps.filter((dep) => {
    if (dep.isDisabled === true) return true;
    const age = dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : input.taxYear - dep.eicDetails.birthYear);
    return age !== undefined ? age < 15 : dep.qualifyingChildUnder17 === true;
  }).length;
  const qualifyingCount = deps.length > 0 ? qualifyingUnder15 : (input.dependentCareQualifyingPersons ?? 0);
  if (qualifyingCount <= 0) return 0;
  const grossCents = Math.min(
    applyRate(expensesCents, 40n, 100n),
    qualifyingCount * NM_CHILD_DAY_CARE_PER_CHILD_CAP_CENTS,
    NM_CHILD_DAY_CARE_TOTAL_CAP_CENTS,
  );
  const netCents = Math.max(0, sumSafeCents([grossCents, -fedCdccCents]));
  return applyRate(netCents, 1n, separateDivisor);
}

import type { StateFederalContext } from "../types.js";

export function buildNmPartYearLines(
  baseLines: readonly StateReturnLine[],
  credits: { lictrCents: number; wftcCents: number; wftcPct: bigint; ctcCents: number; childDayCareCents: number },
  netTaxCents: number,
): StateReturnLine[] {
  return [
    ...baseLines,
    ...(credits.lictrCents > 0 ? [{ line: "24", label: "Low-income comprehensive tax rebate", amountCents: credits.lictrCents }] : []),
    ...(credits.wftcCents > 0
      ? [{ line: "25", label: `Working families tax credit (${credits.wftcPct}%)`, amountCents: credits.wftcCents }]
      : []),
    ...(credits.ctcCents > 0 ? [{ line: "26", label: "New Mexico child tax credit", amountCents: credits.ctcCents }] : []),
    ...(credits.childDayCareCents > 0
      ? [{ line: "CDCC", label: "New Mexico child day care credit", amountCents: credits.childDayCareCents }]
      : []),
    { line: "NetTax", label: "New Mexico tax after refundable credits", amountCents: netTaxCents },
  ];
}

export function buildNmWarnings(params: {
  input: TaxReturnInput;
  federal: StateFederalContext;
  muniInterestWarnings: readonly EngineWarning[];
  childDayCareCents: number;
  lictrCents: number;
  lictrDurationUnverified?: boolean;
  primaryCentenarian: boolean;
  spouseCentenarian: boolean;
  netLtcgCents: number;
}): EngineWarning[] {
  const {
    input,
    federal,
    muniInterestWarnings,
    childDayCareCents,
    lictrCents,
    lictrDurationUnverified,
    primaryCentenarian,
    spouseCentenarian,
    netLtcgCents,
  } = params;
  const warnings: EngineWarning[] = [...muniInterestWarnings];
  if (childDayCareCents > 0) {
    warnings.push({
      code: "NM_CHILD_DAY_CARE_PIT_CG_REVIEW",
      message:
        "New Mexico Child Day Care Credit (Schedule PIT-RC) requires attaching Form PIT-CG (New Mexico Caregiver's Statement) and verifying Modified Gross Income does not exceed $30,160.",
    });
  }
  if (lictrCents > 0) {
    warnings.push({
      code: "NM_LICTR_MGI_NONTAXABLE_INCOME_REVIEW",
      message:
        "New Mexico LICTR Modified Gross Income (MGI) includes public assistance and other nontaxable income not modeled here; verify total MGI on Schedule PIT-RC before claiming.",
    });
    if (lictrDurationUnverified) {
      warnings.push({
        code: "NM_LICTR_RESIDENCY_DURATION_REVIEW",
        message:
          "New Mexico LICTR requires physical presence in New Mexico for at least 6 months (183 days) during the tax year; enter residentDays, residentMonths, or move dates to verify eligibility before claiming.",
      });
    }
  }
  const retirementIncomeCents = sumSafeCents([
    Math.max(0, federal.primaryTaxableNonIraPensionCents ?? 0),
    Math.max(0, federal.primaryTaxableIraDistributionCents ?? 0),
    isJointSpouseReturn(input) ? Math.max(0, federal.spouseTaxableNonIraPensionCents ?? 0) : 0,
    isJointSpouseReturn(input) ? Math.max(0, federal.spouseTaxableIraDistributionCents ?? 0) : 0,
  ]);
  if (isJointSpouseReturn(input) && ((primaryCentenarian && !spouseCentenarian) || (!primaryCentenarian && spouseCentenarian))) {
    warnings.push({
      code: "NM_CENTENARIAN_COMMUNITY_PROPERTY_REVIEW",
      message:
        "New Mexico applies the centenarian exemption as half of joint income for each spouse age 100 or older on a joint return; the community and separate-property split may differ from 50/50, so verify the centenarian spouse's share on Schedule PIT-ADJ before filing.",
    });
  }
  if (input.taxYear >= 2024 && retirementIncomeCents > 0) {
    warnings.push({
      code: "NM_MILITARY_RETIREMENT_REVIEW",
      message:
        "New Mexico exempts up to $30,000 of armed forces retirement pay (NMSA 1978 § 7-2-5.13) for tax years 2024 and later; if any retirement income here is military retired pay or Survivor Benefit Plan payments, claim the exemption on Schedule PIT-ADJ before filing.",
    });
  }
  if (input.taxYear >= 2025 && netLtcgCents > d(2_500)) {
    warnings.push({
      code: "NM_BUSINESS_CAPITAL_GAINS_REVIEW",
      message:
        "New Mexico caps the general capital gain deduction at $2,500 starting in 2025. Review Schedule PIT-ADJ if any gain comes from selling a qualifying New Mexico business.",
    });
  }
  return warnings;
}
