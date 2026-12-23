import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../tax/core/schemas.js";
import { expandScheduleK1s } from "../tax/schedule-k1-routing.js";

export function parseExportInput(raw: TaxReturnInputDraft): TaxReturnInput {
  return expandScheduleK1s(TaxReturnInputSchema.parse(raw)).input;
}
