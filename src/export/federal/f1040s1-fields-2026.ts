import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { mapSchedule1WithFields, SCHEDULE_1_FIELDS, type Schedule1FieldMap } from "./f1040s1-fields.js";
import type { SupportingFormFields } from "./supporting-kit.js";

export const SCHEDULE_1_2026_FIELDS = {
  ...SCHEDULE_1_FIELDS,
  line24aJuryDutyPay: "topmostSubform[0].Page2[0].Line24_ReadOrder[0].f2_16[0]",
} as const satisfies Schedule1FieldMap;

export function mapSchedule12026Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapSchedule1WithFields(input, result, SCHEDULE_1_2026_FIELDS);
}
