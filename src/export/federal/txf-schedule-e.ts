import { makeLineMath } from "../../tax/core/line-math.js";
import { computeScheduleEPropertyAmounts, type RoundingMode, type ScheduleEPropertyInput } from "../../tax/core/schemas.js";

export function txfScheduleEEntries(properties: readonly ScheduleEPropertyInput[] | undefined, mode: RoundingMode) {
  const { line } = makeLineMath(mode);
  return (properties ?? []).map((prop) => {
    const amounts = computeScheduleEPropertyAmounts(prop, line);
    const excluded = amounts.mastersExcluded || (amounts.section280aApplicable && (prop.fairRentalDays ?? 0) === 0);
    return { prop, amounts, excluded };
  });
}
