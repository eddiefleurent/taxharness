import { state } from "../acroform-packet-source-kit.js";
import { orFieldsForYear } from "./or-field-layout.js";
import { OR_40_FIELDS } from "./or-field-map.js";
import { OR_40N_FIELDS, OR_40P_FIELDS } from "./pynr-or-fields.js";

export function or40Source(taxYear: number) {
  return state("OR", "or_40", orFieldsForYear(OR_40_FIELDS, "kicker32", taxYear).fields, [
    ["7", "federalAgi"],
    ["19", "taxableIncome"],
    ["20", "tax20"],
  ]);
}

export function or40pSource(taxYear: number) {
  return state("OR", "or_40p", orFieldsForYear(OR_40P_FIELDS, "kicker", taxYear).fields, [
    ["34F", "incomeAfterSubtractionsFederal"],
    ["43", "taxableIncome"],
    ["44", "taxWorldwide"],
    ["45", "taxApportioned"],
    ["55", "taxMinusStandard"],
  ]);
}

export function or40nSource(taxYear: number) {
  return state("OR", "or_40n", orFieldsForYear(OR_40N_FIELDS, "kicker", taxYear).fields, [
    ["34F", "incomeAfterSubtractionsFederal"],
    ["34S", "incomeAfterSubtractionsOregon"],
    ["42", "deductionsTimesPercentage"],
    ["45", "taxableIncome"],
    ["46", "tax"],
    ["56", "taxMinusStandard"],
  ]);
}
