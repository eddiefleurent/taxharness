import { evalStatePartYearMethodsRow } from "./bun_sync_state_part_year_methods.js";

export function runStateSync(extraForms) {
  return { statePartYearMethods: (extraForms.statePartYearMethods ?? []).map(evalStatePartYearMethodsRow) };
}
