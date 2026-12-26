import {
  calculateQdcgTax,
  calculateScheduleDTaxWorksheet,
  computeBracketTax,
  computePreferentialBracketTax,
  computeScheduleBracketTax,
  federalTaxTableMidpointCents,
  ordinaryIncomeTax,
  resolveRegularForm1116RateGroups,
  taxTableMidpointCents,
} from "../../src/tax/brackets.ts";

const schedule = (rows) => rows.map(([top, rate]) => ({ upToCents: top ?? Number.POSITIVE_INFINITY, rate: Number(rate) }));
const schedules = (c) => ({ federal: { ordinaryBrackets: schedule(c.ordinary), ltcgBrackets: schedule(c.gains) } });

const KINDS = {
  marginal: (c) => computeBracketTax(c.taxable, schedule(c.ordinary), ...(c.offset === undefined ? [] : [c.offset])),
  rateSchedule: (c) => computeScheduleBracketTax(c.taxable, schedule(c.ordinary), c.mode),
  stacked: (c) => computePreferentialBracketTax(c.taxable, schedule(c.ordinary), c.offset, c.mode),
  taxTable: (c) => ({ midpoint: taxTableMidpointCents(c.taxable), line16: federalTaxTableMidpointCents(c.taxable, c.mode) ?? null }),
  regularTax: (c) => ordinaryIncomeTax(c.taxable, schedule(c.ordinary), c.mode),
  qualifiedDividends: (c) => calculateQdcgTax(c.taxable, c.gain, schedules(c), c.mode),
  scheduleD: (c) =>
    calculateScheduleDTaxWorksheet(
      c.taxable,
      c.gain,
      c.unrecaptured,
      schedules(c),
      c.mode,
      ...(c.collectibles === undefined ? [] : [c.collectibles]),
      ...(c.line10 === undefined ? [] : [c.line10]),
    ),
  foreignCreditGroups: (c) => resolveRegularForm1116RateGroups(c.taxable, c.gain, c.unrecaptured, c.collectibles, c.line10, c.ceiling24),
};

export function run(c) {
  return KINDS[c.kind](c);
}
