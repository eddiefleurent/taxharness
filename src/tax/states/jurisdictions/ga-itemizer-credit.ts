import type { EngineWarning } from "../../core/engine-warning.js";
import type { StateResidency, TaxYear } from "../../core/schemas.js";
import { computeMoveDateProration } from "../move-dates.js";

const GA_ITEMIZER_CREDIT_MIN_DAYS = 183;
const MIN_DAYS_PER_RESIDENT_MONTH = 30;

const GA_ITEMIZER_RESIDENCY_WARNING: EngineWarning = {
  code: "GA_ITEMIZER_CREDIT_RESIDENCY_REVIEW",
  message:
    "Georgia's eligible itemizer credit (Form 500 Line 19) requires a part-year resident to have lived in Georgia 183 days or longer or to be living in Georgia on the last day of the year. Enter the Georgia move dates to confirm whether the credit applies.",
};

export function gaItemizerCreditEligibility(
  entry: StateResidency | undefined,
  taxYear: TaxYear,
): { eligible: boolean; warnings: EngineWarning[] } {
  if (!entry || entry.residency === "full_year") return { eligible: true, warnings: [] };
  if (entry.residency === "nonresident") return { eligible: false, warnings: [] };
  const span = computeMoveDateProration(entry.startDate, entry.endDate, taxYear);
  const monthDays = entry.residentMonths === undefined ? undefined : entry.residentMonths * MIN_DAYS_PER_RESIDENT_MONTH;
  const days = entry.residentDays ?? (span.ok ? span.residentDays : monthDays);
  if (days !== undefined && days >= GA_ITEMIZER_CREDIT_MIN_DAYS) return { eligible: true, warnings: [] };
  if (span.ok) return { eligible: entry.endDate === `${taxYear}-12-31`, warnings: [] };
  return { eligible: days === undefined, warnings: [GA_ITEMIZER_RESIDENCY_WARNING] };
}
