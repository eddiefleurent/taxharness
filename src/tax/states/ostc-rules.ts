import { includedSsa1099s, miscOwner, taxParamsFor } from "../core/index.js";
import { makeLineMath } from "../core/line-math.js";
import { type Rational, sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput, TaxYear } from "../core/schemas.js";
import { scheduleCProfitForOwner } from "../core/self-employment.js";
import { IN_RATE } from "./jurisdictions/in.js";
import type { FilingStateCode, StateFederalContext } from "./types.js";

type OstcDenominatorBasis = "state_agi" | "taxable_income" | "federal_agi";
type OstcCapMethod = "proportional" | "flat" | "wisconsin";

export interface OstcRule {
  denominator: OstcDenominatorBasis;
  capMethod: OstcCapMethod;
  ratioScale?: bigint;
  minimumShare?: Rational;
  flatRate?: Rational;
  flatRatesByYear?: Readonly<Record<TaxYear, Rational>>;
  excludedSources?: ReadonlySet<FilingStateCode>;
  otherStateTaxOnly?: ReadonlySet<FilingStateCode>;
  borderStates?: ReadonlySet<FilingStateCode>;
}

const VA_BORDER_STATES: ReadonlySet<FilingStateCode> = new Set(["KY", "MD", "NC", "WV"]);
const VA_MINIMUM_SHARE: Rational = { num: 1n, den: 1_000n };
const PA_FLAT_RATE: Rational = { num: 307n, den: 10_000n };
const IN_FLAT_RATES: Readonly<Record<TaxYear, Rational>> = {
  2022: { num: BigInt(IN_RATE[2022]), den: 1_000_000n },
  2023: { num: BigInt(IN_RATE[2023]), den: 1_000_000n },
  2024: { num: BigInt(IN_RATE[2024]), den: 1_000_000n },
  2025: { num: BigInt(IN_RATE[2025]), den: 1_000_000n },
  2026: { num: BigInt(IN_RATE[2026]), den: 1_000_000n },
};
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
  IN: { denominator: "taxable_income", capMethod: "flat", flatRatesByYear: IN_FLAT_RATES },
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

export function flatRateForYear(rule: OstcRule | undefined, taxYear: TaxYear): Rational | undefined {
  return rule?.flatRatesByYear?.[taxYear] ?? rule?.flatRate;
}

export function hasInvestmentOrPassiveIncome(input: TaxReturnInput): boolean {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  return (
    input.form1099Ints.some((form) => form.box1InterestCents > 0) ||
    input.form1099Divs.some((form) => form.box1aOrdinaryDividendsCents > 0) ||
    input.form1099Rs.some((form) => form.box1GrossDistributionCents > 0) ||
    input.form1099SAs.some((form) => form.box1GrossDistributionCents > 0) ||
    includedSsa1099s(input.ssa1099s, includesSpouse).some((form) => form.box5NetBenefitsCents > 0) ||
    input.form1099Miscs.some(
      (form) =>
        (includesSpouse || miscOwner(form, input) !== "spouse") &&
        (form.box1RentsCents > 0 ||
          form.box2RoyaltiesCents > 0 ||
          form.box3OtherIncomeCents > 0 ||
          form.box8SubstitutePaymentsCents > 0 ||
          (form.box6SubjectToSeTax === false && form.box6MedicalHealthCarePaymentsCents > 0)),
    ) ||
    input.capitalLots.length > 0 ||
    input.scheduleEOrdinaryIncomeCents !== 0 ||
    (input.scheduleEProperties?.length ?? 0) > 0 ||
    (input.k1s?.length ?? 0) > 0 ||
    (input.passiveActivities?.length ?? 0) > 0 ||
    input.form4797Section1231GainCents !== 0 ||
    input.k1ShortTermCapitalGainCents !== 0 ||
    input.k1LongTermCapitalGainCents !== 0
  );
}

function combinedScheduleC(input: TaxReturnInput): number {
  const joint = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  return sumSafeCents([scheduleCProfitForOwner(input, "primary", joint), scheduleCProfitForOwner(input, "spouse", joint)]);
}

export function isWageOnlyIncome(input: TaxReturnInput, federal: StateFederalContext): boolean {
  if (federal.wagesCents <= 0 || combinedScheduleC(input) !== 0) return false;
  if (input.form1099Necs.some((form) => form.box1NonemployeeCompensationCents > 0)) return false;
  if (hasInvestmentOrPassiveIncome(input)) return false;
  return (federal.totalIncomeCents ?? federal.agiCents) === federal.wagesCents;
}

function isWageOrBusinessOnlyIncome(input: TaxReturnInput, federal: StateFederalContext): boolean {
  if (hasInvestmentOrPassiveIncome(input)) return false;
  const totalIncome = federal.totalIncomeCents ?? federal.agiCents;
  return totalIncome > 0 && totalIncome >= federal.wagesCents;
}

export function borderStateWorksheetApplies(
  rule: OstcRule | undefined,
  claimingRow: { entry: StateResidency; taxableIncomeCents: number },
  otherRow: { entry: StateResidency },
  doubleTaxedIncomeCents: number | undefined,
  input: TaxReturnInput,
  federal: StateFederalContext,
  residentsCount: number,
  nonresidentsCount: number,
): boolean {
  if (rule?.borderStates === undefined || !rule.borderStates.has(otherRow.entry.state)) return false;
  if (claimingRow.entry.residency !== "full_year") return false;
  if (residentsCount !== 1 || nonresidentsCount !== 1) return false;
  if (doubleTaxedIncomeCents === undefined) return false;
  if (claimingRow.taxableIncomeCents < doubleTaxedIncomeCents) return false;
  if (input.w2s.some((w2) => w2.box1WagesCents > 0 && w2.state.trim().toUpperCase() !== otherRow.entry.state)) return false;
  const totalIncome = federal.totalIncomeCents ?? federal.agiCents;
  const math = makeLineMath(input.roundingMode);
  const borderWagesCents = math.line(
    sumSafeCents(input.w2s.filter((w2) => w2.state.trim().toUpperCase() === otherRow.entry.state).map((w2) => w2.box1WagesCents)),
  );
  const evidencedCents = sumSafeCents([borderWagesCents, Math.max(0, math.line(combinedScheduleC(input)))]);
  return evidencedCents >= totalIncome && evidencedCents >= doubleTaxedIncomeCents && isWageOrBusinessOnlyIncome(input, federal);
}
