import { normalizeStatutoryEmployeeW2s } from "../tax/core/index.js";
import { taxParamsFor } from "../tax/core/params.js";
import type { TaxReturnInput, TaxReturnInputDraft } from "../tax/core/schemas.js";
import { expandFormCollections, parseReturnDraft } from "../tax/index.js";
import { expandReturnScheduleK1s } from "../tax/schedule-k1-routing.js";

export function expandExportScheduleK1s(parsed: TaxReturnInput): TaxReturnInput {
  if (!parsed.scheduleK1s?.length && !parsed.k1s?.length) return parsed;
  const includesSpouse = taxParamsFor(parsed.taxYear, parsed.filingStatus, parsed.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const scoped = includesSpouse || !parsed.k1s ? parsed : { ...parsed, k1s: parsed.k1s.filter((k1) => k1.owner !== "spouse") };
  return expandReturnScheduleK1s(scoped, includesSpouse).input;
}

export function expandExportInput(input: TaxReturnInput): TaxReturnInput {
  const collected = expandFormCollections(input).input;
  const expanded = expandExportScheduleK1s(collected);
  const includesSpouse = taxParamsFor(
    expanded.taxYear,
    expanded.filingStatus,
    expanded.qualifyingSurvivingSpouse === true,
  ).includesSpouseWages;
  return normalizeStatutoryEmployeeW2s(expanded, includesSpouse);
}

export function parseExportInput(raw: TaxReturnInputDraft): TaxReturnInput {
  return expandExportInput(parseReturnDraft(raw));
}
