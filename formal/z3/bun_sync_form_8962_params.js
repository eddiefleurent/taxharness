import {
  applicableFigureBpsFor,
  FORM_8962_REGIONS,
  FORM_8962_STATUS_RULES,
  FORM_8962_YEAR_PARAMS,
  repaymentCapCentsFor,
} from "../../src/tax/core/form-8962-params.js";

function calculate(year, fpl) {
  return { bps: applicableFigureBpsFor(year, fpl), single: repaymentCapCentsFor(year, "single", fpl), other: repaymentCapCentsFor(year, "other", fpl) };
}

export function evalForm8962ParamsRow({ kind, year, fpl, has400Cliff }) {
  if (kind === "table") return { regions: FORM_8962_REGIONS, statuses: FORM_8962_STATUS_RULES, params: FORM_8962_YEAR_PARAMS[year] };
  if (kind !== "syntheticTiers") return calculate(year, fpl);
  const original = FORM_8962_YEAR_PARAMS[year];
  FORM_8962_YEAR_PARAMS[year] = {
    ...original,
    has400Cliff,
    atOrAbove400Bps: has400Cliff ? null : 950,
    tiers: [
      { minFplPercent: 0, maxFplPercent: 200, startBps: 200, endBps: 400 },
      { minFplPercent: 200, maxFplPercent: 400, startBps: 400, endBps: 900 },
    ],
  };
  try {
    return calculate(year, fpl);
  } finally {
    FORM_8962_YEAR_PARAMS[year] = original;
  }
}

if (import.meta.main) console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()).map(evalForm8962ParamsRow)));
