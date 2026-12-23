import { sumSafeCents } from "../../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import type { Fields } from "./fields.js";

export type GateFn = (fields: Fields, flag: string, amount: number, followStatedNo: boolean) => number;

const ENGINE_DERIVED_SUBTRACTIONS = [
  /u\.?s\.?.*obligation/,
  /obligation.*interest/,
  /treasury/,
  /social security/,
  /railroad retirement/,
  /^37$/,
  /unemployment/,
];
const ENGINE_DERIVED_DEDUCTIONS = [/child.*dependent.*care/, /dependent.*care/];

function rowAmounts(rows: Fields[], skipPatterns: readonly RegExp[] = []): number {
  return sumSafeCents(
    rows.map((row) => {
      const code = String(row.value("code") ?? "").toLowerCase();
      row.ignore("code");
      const amount = sumSafeCents([row.dollars("amount_tp"), row.dollars("amount_sp")]);
      row.finish();
      return skipPatterns.some((pattern) => pattern.test(code)) ? 0 : amount;
    }),
  );
}

function gatedRows(group: Fields, flag: string, listKey: string, gate: GateFn, followStatedNo: boolean): number {
  const amount = rowAmounts(group.list(listKey));
  return gate(group, flag, amount, followStatedNo);
}

export function vaScheduleAdjInputs(data: Fields, gate: GateFn, followStatedNo: boolean): TaxReturnInputDraft["vaScheduleAdj"] {
  const adj = data.group("va_sch760_adj");
  const sections = adj.group("va_add_sub_ded");
  const additions = sections.group("va_additions");
  const otherAdditions = additions.group("va_other_additions");
  const additionsCents = gatedRows(otherAdditions, "do_you_have_additions", "va_other_addtn", gate, followStatedNo);
  const subtractions = sections.group("va_subtractions");
  const disabilityCents = gate(
    subtractions,
    "do_you_have_disability_income",
    sumSafeCents([
      subtractions.dollars("disability_income_wages_disability_incm_input"),
      subtractions.dollars("disability_income_wages_disability_incm_spouse_input"),
    ]),
    followStatedNo,
  );
  const otherSubtractions = subtractions.group("va_other_subtractions");
  const listKeys = Object.keys(otherSubtractions.data).filter((key) => Array.isArray(otherSubtractions.data[key]));
  const otherSubtractionRows = sumSafeCents(listKeys.map((key) => rowAmounts(otherSubtractions.list(key), ENGINE_DERIVED_SUBTRACTIONS)));
  const otherSubtractionsCents = gate(otherSubtractions, "do_you_have_subtractions", otherSubtractionRows, followStatedNo);
  const deductions = sections.group("va_deductions");
  const deductionsCents = gate(
    deductions,
    "do_you_have_deductions",
    rowAmounts(deductions.list("va_deduction"), ENGINE_DERIVED_DEDUCTIONS),
    followStatedNo,
  );
  for (const group of [otherAdditions, additions, otherSubtractions, subtractions, deductions, sections]) group.finish();
  adj.finish();
  const subtractionsCents = sumSafeCents([disabilityCents, otherSubtractionsCents]);
  if (additionsCents === 0 && subtractionsCents === 0 && deductionsCents === 0) return undefined;
  return {
    ...(additionsCents > 0 && { additionsCents }),
    ...(subtractionsCents > 0 && { subtractionsCents }),
    ...(deductionsCents > 0 && { deductionsCents }),
  };
}

export function vaFormInputs(data: Fields, form: Fields, gate: GateFn, followStatedNo: boolean): Partial<TaxReturnInputDraft> {
  const useTaxCents = gate(form, "paid_use_tax", form.dollars("sales_and_use_tax_due_amount_input"), followStatedNo);
  const schA = data.group("va_sch_a");
  schA.ignore("itemize_deduct_alloc_percent_input", "ItemizeDeductAllocPercent");
  return {
    vaScheduleAdj: vaScheduleAdjInputs(data, gate, followStatedNo),
    ...(useTaxCents > 0 && { stateUseTaxCents: { VA: useTaxCents } }),
  };
}

export function statePaymentFields(state: string, estimated: number, prior: number, extension: number): Partial<TaxReturnInputDraft> {
  if (state !== "va") return { stateEstimatedPaymentsCents: { [state.toUpperCase()]: sumSafeCents([estimated, prior, extension]) } };
  return {
    stateEstimatedPaymentsCents: { VA: estimated },
    statePriorYearAppliedCents: { VA: prior },
    stateExtensionPaymentsCents: { VA: extension },
  };
}
