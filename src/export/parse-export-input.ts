import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../tax/core/schemas.js";
import { expandScheduleK1s } from "../tax/schedule-k1-routing.js";

export function expandExportInput(input: TaxReturnInput): TaxReturnInput {
  return (input.scheduleK1s?.length ?? 0) > 0 ? expandScheduleK1s(input).input : input;
}

export function parseExportInput(raw: TaxReturnInputDraft): TaxReturnInput {
  return expandExportInput(TaxReturnInputSchema.parse(raw));
}
