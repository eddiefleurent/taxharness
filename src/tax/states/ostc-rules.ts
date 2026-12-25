import type { Rational } from "../core/money.js";
import type { FilingStateCode } from "./types.js";

type OstcDenominatorBasis = "state_agi" | "taxable_income" | "federal_agi";
type OstcCapMethod = "proportional" | "flat" | "wisconsin";

export interface OstcRule {
  denominator: OstcDenominatorBasis;
  capMethod: OstcCapMethod;
  ratioScale?: bigint;
  minimumShare?: Rational;
  flatRate?: Rational;
  excludedSources?: ReadonlySet<FilingStateCode>;
  otherStateTaxOnly?: ReadonlySet<FilingStateCode>;
  borderStates?: ReadonlySet<FilingStateCode>;
}

const VA_BORDER_STATES: ReadonlySet<FilingStateCode> = new Set(["KY", "MD", "NC", "WV"]);
const VA_MINIMUM_SHARE: Rational = { num: 1n, den: 1_000n };
const PA_FLAT_RATE: Rational = { num: 307n, den: 10_000n };
const WI_BORDER_TAX_ONLY: ReadonlySet<FilingStateCode> = new Set(["IA", "IL", "MI", "MN"]);

const STATE_AGI_4DP: OstcRule = { denominator: "state_agi", capMethod: "proportional", ratioScale: 10_000n };
const STATE_AGI_3DP: OstcRule = { denominator: "state_agi", capMethod: "proportional", ratioScale: 1_000n };
const STATE_AGI_5DP: OstcRule = { denominator: "state_agi", capMethod: "proportional", ratioScale: 100_000n };
const STATE_AGI_6DP: OstcRule = { denominator: "state_agi", capMethod: "proportional", ratioScale: 1_000_000n };

export const OSTC_RULES: Partial<Record<FilingStateCode, OstcRule>> = {
  AL: STATE_AGI_4DP,
  AR: STATE_AGI_4DP,
  AZ: STATE_AGI_3DP,
  CA: STATE_AGI_4DP,
  CO: STATE_AGI_4DP,
  CT: STATE_AGI_4DP,
  DC: STATE_AGI_4DP,
  DE: STATE_AGI_4DP,
  GA: STATE_AGI_4DP,
  HI: STATE_AGI_4DP,
  IA: STATE_AGI_4DP,
  ID: STATE_AGI_4DP,
  IL: STATE_AGI_4DP,
  IN: STATE_AGI_3DP,
  KS: STATE_AGI_4DP,
  KY: STATE_AGI_4DP,
  LA: STATE_AGI_4DP,
  MA: STATE_AGI_4DP,
  MD: STATE_AGI_6DP,
  ME: STATE_AGI_4DP,
  MI: STATE_AGI_4DP,
  MN: STATE_AGI_5DP,
  MO: STATE_AGI_4DP,
  MS: STATE_AGI_4DP,
  MT: STATE_AGI_4DP,
  NC: STATE_AGI_4DP,
  ND: STATE_AGI_4DP,
  NE: STATE_AGI_4DP,
  NJ: STATE_AGI_4DP,
  NM: STATE_AGI_4DP,
  NY: STATE_AGI_4DP,
  OH: STATE_AGI_4DP,
  OK: STATE_AGI_4DP,
  OR: STATE_AGI_3DP,
  PA: { denominator: "taxable_income", capMethod: "flat", flatRate: PA_FLAT_RATE },
  RI: STATE_AGI_4DP,
  SC: STATE_AGI_4DP,
  UT: STATE_AGI_4DP,
  VA: {
    denominator: "taxable_income",
    capMethod: "proportional",
    ratioScale: 1_000n,
    minimumShare: VA_MINIMUM_SHARE,
    excludedSources: new Set(["DC"]),
    borderStates: VA_BORDER_STATES,
  },
  VT: STATE_AGI_4DP,
  WI: { denominator: "state_agi", capMethod: "wisconsin", ratioScale: 10_000n, otherStateTaxOnly: WI_BORDER_TAX_ONLY },
  WV: STATE_AGI_4DP,
};

export function ostcRuleFor(state: FilingStateCode): OstcRule | undefined {
  return OSTC_RULES[state];
}

export { borderStateWorksheetApplies, hasInvestmentOrPassiveIncome, isWageOnlyIncome } from "./ostc-eligibility.js";
