import type { Federal1040Result } from "../../tax/results.js";

export function passThroughSummary(federal: Federal1040Result) {
  const waterfall = federal.scheduleK1Waterfall;
  const form8801 = federal.form8801;
  if (!waterfall && !form8801) return {};
  return {
    passThrough: {
      ...(waterfall
        ? {
            scheduleK1Waterfall: {
              excessBusinessLossCents: waterfall.excessBusinessLossCents,
              rows: waterfall.rows.map((row, index) => ({
                index,
                form: row.form,
                basisTracked: row.basisTracked,
                atRiskTracked: row.atRiskTracked,
                categories: row.categories.map((c) => ({
                  category: c.category,
                  grossCents: c.grossCents,
                  afterBasisCents: c.afterBasisCents,
                  afterAtRiskCents: c.afterAtRiskCents,
                })),
                passiveNetCents: row.passiveNetCents,
                nonpassiveNetCents: row.nonpassiveNetCents,
                passiveAllowedLossCents: row.passiveAllowedLossCents,
                passiveSuspendedCents: row.passiveSuspendedCents,
              })),
            },
          }
        : {}),
      ...(form8801
        ? {
            form8801: {
              priorCreditAvailableCents: form8801.priorCreditAvailableCents,
              creditAllowedCents: form8801.creditAllowedCents,
              carryforwardCents: form8801.carryforwardCents,
              creditGeneratedCents: form8801.creditGeneratedCents,
              nextYearCreditAvailableCents: form8801.nextYearCreditAvailableCents,
            },
          }
        : {}),
    },
  };
}
