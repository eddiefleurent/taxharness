import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import {
  SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS,
  SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS,
  smallLandlordAnnualCapCents,
} from "./core/safe-harbor-calculators.js";
import {
  isScheduleERoyaltyProperty,
  isScheduleEUnderMastersExclusion,
  type PassiveActivityInput,
  type ScheduleEPropertyInput,
} from "./core/schemas.js";

const SHORT_TERM_RENTAL_MAX_AVG_STAY_DAYS = 7;

export function isShortTermRentalActivity(activity: Pick<PassiveActivityInput, "activityKind" | "averageGuestStayDays">): boolean {
  if (activity.activityKind === "royalty") return false;
  const avgStay = activity.averageGuestStayDays;
  return avgStay !== undefined && avgStay > 0 && avgStay <= SHORT_TERM_RENTAL_MAX_AVG_STAY_DAYS;
}

export function isShortTermRentalNonPassive(
  activity: Pick<PassiveActivityInput, "activityKind" | "materialParticipation" | "averageGuestStayDays">,
): boolean {
  return activity.materialParticipation === true && isShortTermRentalActivity(activity);
}

interface SmallLandlordSafeHarborResult {
  elected: boolean;
  eligible: boolean;
  unadjustedBuildingBasisCents: number;
  averageAnnualGrossReceiptsCents: number;
  annualCapCents: number;
  totalAnnualMaintenanceCents: number;
  allowedCents: number;
  capExceeded: boolean;
  warnings: EngineWarning[];
}

export function evaluateSmallLandlordSafeHarbor(prop: ScheduleEPropertyInput, math: LineMath): SmallLandlordSafeHarborResult {
  const sh = prop.smallLandlordSafeHarbor;
  if (!sh?.electSafeHarbor) {
    return {
      elected: false,
      eligible: false,
      unadjustedBuildingBasisCents: 0,
      averageAnnualGrossReceiptsCents: 0,
      annualCapCents: 0,
      totalAnnualMaintenanceCents: 0,
      allowedCents: 0,
      capExceeded: false,
      warnings: [],
    };
  }
  const basis = math.line(sh.unadjustedBuildingBasisCents);
  const grossReceipts = math.line(sh.averageAnnualGrossReceiptsCents);
  const qualifying = math.line(sh.qualifyingMaintenanceAndImprovementsCents);
  const otherMaintenance = sumSafeCents([math.line(prop.repairsCents), math.line(prop.cleaningAndMaintenanceCents)]);
  const totalAnnualMaintenanceCents = sumSafeCents([otherMaintenance, qualifying]);
  const label = prop.address?.trim() || prop.name?.trim() || "Rental property";
  const eligible =
    basis > 0 && basis <= SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS && grossReceipts <= SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS;
  if (!eligible) {
    return {
      elected: true,
      eligible: false,
      unadjustedBuildingBasisCents: basis,
      averageAnnualGrossReceiptsCents: grossReceipts,
      annualCapCents: 0,
      totalAnnualMaintenanceCents,
      allowedCents: 0,
      capExceeded: false,
      warnings: [
        {
          code: "SCHEDULE_E_SMALL_LANDLORD_INELIGIBLE",
          message: `Small landlord safe harbor (Reg. 1.263(a)-3(h)) is ineligible for ${label}: building basis must be $1,000,000 or less and 3-year average annual gross receipts must be $10,000,000 or less.`,
        },
      ],
    };
  }
  const annualCapCents = smallLandlordAnnualCapCents(basis);
  if (totalAnnualMaintenanceCents > annualCapCents) {
    return {
      elected: true,
      eligible: true,
      unadjustedBuildingBasisCents: basis,
      averageAnnualGrossReceiptsCents: grossReceipts,
      annualCapCents,
      totalAnnualMaintenanceCents,
      allowedCents: 0,
      capExceeded: true,
      warnings: [
        {
          code: "SCHEDULE_E_SMALL_LANDLORD_CAP_EXCEEDED",
          message: `Small landlord safe harbor did not apply to ${label}: total annual repairs, maintenance, and improvements (${formatUsd(totalAnnualMaintenanceCents)}) exceeded the annual cap (${formatUsd(annualCapCents)}).`,
        },
      ],
    };
  }
  const allowedCents = qualifying;
  const warnings: EngineWarning[] =
    allowedCents > 0
      ? [
          {
            code: "SCHEDULE_E_SMALL_LANDLORD_ELECTION_STATEMENT",
            message: `Small landlord safe harbor applied to ${label} (${formatUsd(allowedCents)} expensed within ${formatUsd(annualCapCents)} annual cap); attach the annual Treas. Reg. 1.263(a)-3(h) election statement.`,
          },
        ]
      : [];
  return {
    elected: true,
    eligible: true,
    unadjustedBuildingBasisCents: basis,
    averageAnnualGrossReceiptsCents: grossReceipts,
    annualCapCents,
    totalAnnualMaintenanceCents,
    allowedCents,
    capExceeded: false,
    warnings,
  };
}

export function evaluateRentalSafeHarbors(properties: readonly ScheduleEPropertyInput[] | undefined, math: LineMath): EngineWarning[] {
  if (!properties || properties.length === 0) return [];
  const warnings: EngineWarning[] = [];
  for (const prop of properties) {
    if (isScheduleERoyaltyProperty(prop) || isScheduleEUnderMastersExclusion(prop)) continue;
    const avgStay = prop.averageGuestStayDays;
    if (avgStay !== undefined && avgStay > 0 && avgStay <= SHORT_TERM_RENTAL_MAX_AVG_STAY_DAYS && prop.materialParticipation !== true) {
      const label = prop.address?.trim() || prop.name?.trim() || "Short-term rental";
      warnings.push({
        code: "SCHEDULE_E_STR_MATERIAL_PARTICIPATION_REQUIRED",
        message: `${label} has an average guest stay of ${avgStay} days (<= 7 days), but material participation is not checked; losses remain passive on Form 8582 and are not eligible for the $25,000 rental special allowance (not a rental activity under Treas. Reg. 1.469-1T(e)(3)(ii)(A)) unless you materially participate.`,
      });
    }
    warnings.push(...evaluateSmallLandlordSafeHarbor(prop, math).warnings);
  }
  return warnings;
}
