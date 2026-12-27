import type { TaxReturnInput } from "../../core/schemas.js";
import type { StateFederalScheduleAContext } from "../../core/state-types.js";
import { itemizableScheduleA } from "../itemized-deductions.js";
import { isMfsMandatoryItemized } from "../mfs-deduction.js";

export function gaItemizes(input: TaxReturnInput, itemizedFederally: boolean, scheduleA?: StateFederalScheduleAContext): boolean {
  return isMfsMandatoryItemized(input) || (itemizedFederally && itemizableScheduleA(input, { scheduleA }) !== undefined);
}
