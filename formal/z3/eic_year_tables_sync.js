import { EIC_FILING_STATUS_RULES, EIC_YEAR_PARAMS } from "../../src/tax/core/eic-params.ts";

export function run(c) {
  return c.status ? EIC_FILING_STATUS_RULES[c.status] : EIC_YEAR_PARAMS[c.year];
}
