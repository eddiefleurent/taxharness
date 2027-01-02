import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { type Rational, sumSafeCents } from "../../core/money.js";
import type { StateResidency, TaxReturnInput } from "../../core/schemas.js";
import { applyMillionths } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

const MD_SURTAX_AGI_THRESHOLD_CENTS = d(350_000);
const MD_SURTAX_RATE_MILLIONTHS = 20_000;

function mdNetCapitalGainCents(federal: StateFederalContext): number {
  return Math.max(0, sumSafeCents([federal.netLongTermGainLossCents, Math.min(0, federal.netShortTermGainLossCents)]));
}

function mdTaxableNetCapitalGainCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const exemptCents = math.line(input.mdExemptCapitalGainsCents ?? 0);
  return Math.max(0, sumSafeCents([mdNetCapitalGainCents(federal), -exemptCents]));
}

function w2WagesForStateCents(input: TaxReturnInput, stateCode: string, math: LineMath): number {
  const target = stateCode.trim().toUpperCase();
  const isTarget = (state: string) => state.trim().toUpperCase() === target;
  return sumSafeCents(
    input.w2s.flatMap((w2) => [
      isTarget(w2.state) ? math.line(w2.box16StateWagesCents > 0 ? w2.box16StateWagesCents : w2.box1WagesCents) : 0,
      ...(w2.additionalStates ?? []).filter((row) => isTarget(row.state)).map((row) => math.line(row.incomeCents ?? 0)),
    ]),
  );
}

export function mdResidentSurtaxCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if (input.taxYear < 2025 || federal.agiCents <= MD_SURTAX_AGI_THRESHOLD_CENTS) return 0;
  return applyMillionths(mdTaxableNetCapitalGainCents(input, federal, math), MD_SURTAX_RATE_MILLIONTHS, math);
}

export function mdRevisedResidentSurtaxCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  incomeCents: number,
  otherState: string,
  math: LineMath,
): number {
  if (input.taxYear < 2025 || federal.agiCents <= MD_SURTAX_AGI_THRESHOLD_CENTS) return 0;
  const taxableGainCents = mdTaxableNetCapitalGainCents(input, federal, math);
  if (taxableGainCents <= 0) return 0;
  const removedIncomeCents = Math.max(0, incomeCents);
  if (removedIncomeCents <= 0) {
    return applyMillionths(taxableGainCents, MD_SURTAX_RATE_MILLIONTHS, math);
  }
  const target = otherState.trim().toUpperCase();
  const otherEntry = input.partYearStates?.find((entry) => entry.state.trim().toUpperCase() === target);
  const mdEntry = input.partYearStates?.find((entry) => entry.state === "MD");
  const explicitMdGainCents = mdEntry?.mdSourceNetCapitalGainCents ?? input.mdSourceNetCapitalGainCents;
  const exemptCents = math.line(input.mdExemptCapitalGainsCents ?? 0);
  const doubleTaxedGainCents =
    otherEntry?.stateSourceLongTermCapitalGainCents !== undefined
      ? Math.min(math.line(otherEntry.stateSourceLongTermCapitalGainCents), removedIncomeCents)
      : explicitMdGainCents !== undefined
        ? Math.min(
            Math.max(
              0,
              sumSafeCents([
                taxableGainCents,
                -Math.min(taxableGainCents, Math.max(0, sumSafeCents([math.line(explicitMdGainCents), -exemptCents]))),
              ]),
            ),
            Math.max(0, sumSafeCents([removedIncomeCents, -w2WagesForStateCents(input, otherState, math)])),
          )
        : 0;
  const remainingTaxableGainCents = Math.max(0, sumSafeCents([taxableGainCents, -doubleTaxedGainCents]));
  return applyMillionths(remainingTaxableGainCents, MD_SURTAX_RATE_MILLIONTHS, math);
}

export function mdSourcedSurtax(
  input: TaxReturnInput,
  federal: StateFederalContext,
  entry: StateResidency,
  ratio: Rational,
  math: LineMath,
): { surtaxCents: number; warnings: EngineWarning[] } {
  if (input.taxYear < 2025 || federal.agiCents <= MD_SURTAX_AGI_THRESHOLD_CENTS) {
    return { surtaxCents: 0, warnings: [] };
  }
  const explicitSourceCents = entry.mdSourceNetCapitalGainCents ?? input.mdSourceNetCapitalGainCents;
  const exemptCents = math.line(input.mdExemptCapitalGainsCents ?? 0);
  const sourcedTaxableGainCents =
    explicitSourceCents !== undefined
      ? Math.max(0, sumSafeCents([math.line(explicitSourceCents), -exemptCents]))
      : math.applyRationalRate(mdTaxableNetCapitalGainCents(input, federal, math), ratio.num, ratio.den);
  const surtaxCents = applyMillionths(sourcedTaxableGainCents, MD_SURTAX_RATE_MILLIONTHS, math);
  const warnings: EngineWarning[] =
    explicitSourceCents === undefined && surtaxCents > 0 && ratio.num > 0n && ratio.num < ratio.den
      ? [
          {
            code: "MD_CAP_GAIN_SURTAX_PRORATED_ESTIMATE",
            message: "MD 2% capital gain surtax prorated by income ratio; verify MD-sourced gains on Form 502CG.",
          },
        ]
      : [];
  return { surtaxCents, warnings };
}
