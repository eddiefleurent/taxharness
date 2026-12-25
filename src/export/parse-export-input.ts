import { taxParamsFor } from "../tax/core/params.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../tax/core/schemas.js";
import { expandScheduleK1s } from "../tax/schedule-k1-routing.js";

export function expandExportScheduleK1s(parsed: TaxReturnInput): TaxReturnInput {
  if (!parsed.scheduleK1s?.length) return parsed;
  const includesSpouse = taxParamsFor(parsed.taxYear, parsed.filingStatus, parsed.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const scoped = includesSpouse ? parsed : { ...parsed, scheduleK1s: parsed.scheduleK1s.filter((k1) => k1.owner !== "spouse") };
  return expandScheduleK1s(scoped).input;
}

export function expandExportInput(input: TaxReturnInput): TaxReturnInput {
  return expandExportScheduleK1s(input);
}

export function parseExportInput(raw: TaxReturnInputDraft): TaxReturnInput {
  return expandExportInput(TaxReturnInputSchema.parse(raw));
}
