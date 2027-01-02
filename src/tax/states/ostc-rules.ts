import type { Rational } from "../core/money.js";
import type { TaxYear } from "../core/schemas.js";
import type { FilingStateCode } from "./types.js";

type OstcDenominatorBasis = "state_agi" | "taxable_income" | "federal_agi";
type OstcCapMethod = "proportional" | "flat" | "wisconsin" | "washington";

export interface OstcRule {
  denominator: OstcDenominatorBasis;
  capMethod: OstcCapMethod;
  ratioScale?: bigint;
  ratioScaleByYear?: Partial<Record<TaxYear, bigint>>;
  exactShareBelow?: Rational;
  comparesTaxableIncome?: boolean;
  aggregatesOutsideStates?: boolean;
  ratioRounding?: "truncate";
  minimumShare?: Rational;
  flatRate?: Rational;
  flatRatesByYear?: Readonly<Record<TaxYear, Rational>>;
  excludedSources?: ReadonlySet<FilingStateCode>;
  otherStateTaxOnly?: ReadonlySet<FilingStateCode>;
  borderStates?: ReadonlySet<FilingStateCode>;
}

const VA_BORDER_STATES: ReadonlySet<FilingStateCode> = new Set(["KY", "MD", "NC", "WV"]);
const VA_MINIMUM_SHARE: Rational = { num: 1n, den: 1_000n };
const MO_EXACT_SHARE_BELOW: Rational = { num: 5n, den: 1_000n };
const PA_FLAT_RATE: Rational = { num: 307n, den: 10_000n };
const IN_FLAT_RATES: Readonly<Record<TaxYear, Rational>> = {
  2022: { num: 323n, den: 10_000n },
  2023: { num: 315n, den: 10_000n },
  2024: { num: 305n, den: 10_000n },
  2025: { num: 300n, den: 10_000n },
  2026: { num: 295n, den: 10_000n },
};
const WI_BORDER_TAX_ONLY: ReadonlySet<FilingStateCode> = new Set(["IA", "IL", "MI", "MN"]);

const STATE_AGI_4DP: OstcRule = { denominator: "state_agi", capMethod: "proportional", ratioScale: 10_000n };
const STATE_AGI_3DP: OstcRule = { denominator: "state_agi", capMethod: "proportional", ratioScale: 1_000n };
const STATE_AGI_5DP: OstcRule = { denominator: "state_agi", capMethod: "proportional", ratioScale: 100_000n };
const STATE_AGI_6DP: OstcRule = { denominator: "state_agi", capMethod: "proportional", ratioScale: 1_000_000n };

export const OSTC_RULES: Partial<Record<FilingStateCode, OstcRule>> = {
  AL: STATE_AGI_4DP,
  AR: { ...STATE_AGI_4DP, aggregatesOutsideStates: true },
  AZ: STATE_AGI_4DP,
  CA: STATE_AGI_4DP,
  CO: STATE_AGI_6DP,
  CT: STATE_AGI_4DP,
  DC: STATE_AGI_4DP,
  DE: STATE_AGI_4DP,
  GA: STATE_AGI_4DP,
  HI: STATE_AGI_4DP,
  IA: STATE_AGI_4DP,
  ID: STATE_AGI_4DP,
  IL: STATE_AGI_3DP,
  IN: { denominator: "taxable_income", capMethod: "flat", flatRatesByYear: IN_FLAT_RATES },
  KS: STATE_AGI_4DP,
  KY: STATE_AGI_4DP,
  LA: STATE_AGI_4DP,
  MA: STATE_AGI_4DP,
  MD: { ...STATE_AGI_6DP, comparesTaxableIncome: true },
  ME: STATE_AGI_4DP,
  MI: STATE_AGI_4DP,
  MN: STATE_AGI_5DP,
  MO: {
    denominator: "state_agi",
    capMethod: "proportional",
    ratioScale: 100n,
    ratioScaleByYear: { 2026: 1_000n },
    exactShareBelow: MO_EXACT_SHARE_BELOW,
  },
  MS: STATE_AGI_4DP,
  MT: STATE_AGI_4DP,
  NC: STATE_AGI_4DP,
  ND: STATE_AGI_4DP,
  NE: STATE_AGI_4DP,
  NJ: STATE_AGI_6DP,
  NM: STATE_AGI_4DP,
  NY: STATE_AGI_4DP,
  OH: { ...STATE_AGI_4DP, ratioRounding: "truncate" },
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
    comparesTaxableIncome: true,
    excludedSources: new Set(["DC"]),
    borderStates: VA_BORDER_STATES,
  },
  VT: STATE_AGI_4DP,
  WA: { denominator: "state_agi", capMethod: "washington" },
  WI: { denominator: "state_agi", capMethod: "wisconsin", ratioScale: 10_000n, otherStateTaxOnly: WI_BORDER_TAX_ONLY },
  WV: STATE_AGI_4DP,
};

export const EXCISE_ONLY_OSTC_EXCLUDED_SOURCES: ReadonlySet<FilingStateCode> = new Set(["WA"]);

export function ostcRuleFor(state: FilingStateCode): OstcRule | undefined {
  return OSTC_RULES[state];
}

export function flatRateForYear(rule: OstcRule | undefined, taxYear: TaxYear): Rational | undefined {
  return rule?.flatRatesByYear?.[taxYear] ?? rule?.flatRate;
}
