import type { EngineWarning } from "../core/engine-warning.js";
import type { Rational } from "../core/money.js";
import type { StateResidency } from "../core/schemas.js";
import { resolveRatio, subR } from "./apportionment-ratio.js";
import type { StateFederalContext, StateModuleOutput } from "./types.js";

const percent = (ratio: Rational): string => `${(Number((ratio.num * 10_000n + ratio.den / 2n) / ratio.den) / 100).toFixed(1)}%`;

export function apportionmentInputConflict(
  entry: StateResidency,
  ratio: Rational,
  federal: StateFederalContext,
  base: StateModuleOutput | undefined,
): EngineWarning[] {
  if (entry.residency === "full_year" || entry.apportionmentRatio === undefined) return [];
  const usesFederalAgi = entry.state === "VA" && entry.residency === "part_year" && entry.stateSourceFederalAgiCents !== undefined;
  if (!usesFederalAgi && entry.stateSourceIncomeCents === undefined) return [];
  const field = usesFederalAgi ? "stateSourceFederalAgiCents" : "stateSourceIncomeCents";
  const fromIncome = resolveRatio({ ...entry, apportionmentRatio: undefined }, federal, base);
  if (!fromIncome) return [];
  const gap = subR(fromIncome, ratio);
  if ((gap.num < 0n ? -gap.num : gap.num) * 200n <= gap.den) return [];
  return [
    {
      code: "STATE_APPORTIONMENT_INPUTS_DISAGREE",
      message: `${entry.state}: the apportionmentRatio entered works out to ${percent(ratio)}, but the ${field} entered is ${percent(fromIncome)} of total income. Tax is prorated with the ratio. Remove the one that is wrong.`,
    },
  ];
}
