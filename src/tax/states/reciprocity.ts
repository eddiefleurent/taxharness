import type { LineMath } from "../core/line-math.js";
import { type Rational, rateToRational, roundRationalHalfUpToCents, sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput } from "../core/schemas.js";
import { clampUnit, cmpR, resolveRatio, roundStateRatio } from "./apportionment-ratio.js";
import { hasWageReciprocity, isReverseCreditPair } from "./other-state-credit-warnings.js";
import type { FilingStateCode, StateFederalContext, StateModuleOutput, StateReturnLine, WageReciprocity } from "./types.js";

export type { WageReciprocity };

const STATE_ONLY_RECIPROCITY_STATES: ReadonlySet<FilingStateCode> = new Set(["IN"]);

function hasExplicitOstcInputs(entry: StateResidency, entries: readonly StateResidency[]): boolean {
  const residents = entries.filter((row) => row.residency !== "nonresident");
  const singleNr = entries.filter((row) => row.residency === "nonresident").length === 1;
  const singleRes = residents.length === 1;
  return (
    (singleRes && (entry.doubleTaxedIncomeCents !== undefined || entry.actualOtherStateTaxPaidCents !== undefined)) ||
    Boolean(entry.otherStateCredits?.length) ||
    residents.some(
      (res) =>
        Boolean(res.otherStateCredits?.some((item) => item.otherState === entry.state)) ||
        (singleNr && (res.doubleTaxedIncomeCents !== undefined || res.actualOtherStateTaxPaidCents !== undefined)),
    )
  );
}

function wageReciprocityApplies(entry: StateResidency, entries: readonly StateResidency[]): boolean {
  if (entry.residency !== "nonresident") return false;
  const residents = entries.filter((row) => row.residency !== "nonresident");
  if (residents.length === 0 || hasExplicitOstcInputs(entry, entries)) return false;
  return residents.every((res) => !isReverseCreditPair(res.state, entry.state) && hasWageReciprocity(res.state, entry.state));
}

function rawWorkStateWageCents(input: TaxReturnInput, code: FilingStateCode): number {
  return sumSafeCents(
    input.w2s
      .filter((w2) => w2.state.trim().toUpperCase() === code)
      .map((w2) => (w2.box16StateWagesCents > 0 ? w2.box16StateWagesCents : w2.box1WagesCents)),
  );
}

function matchesRoundedWageRatio(rawRatio: Rational, wagesCents: number, worldwideIncomeCents: number): boolean {
  if (wagesCents <= 0 || worldwideIncomeCents <= 0 || rawRatio.num <= 0n || rawRatio.num >= rawRatio.den) return false;
  if (rawRatio.den > 1_000_000n) return false;
  const scale = rawRatio.den < 1_000n ? 1_000n : rawRatio.den;
  const wageRatio = clampUnit({ num: BigInt(wagesCents), den: BigInt(worldwideIncomeCents) });
  return cmpR(roundStateRatio(wageRatio, scale), rawRatio) === 0;
}

function resolveMixedSourceCents(
  entry: StateResidency,
  rawWorkWages: number,
  workWages: number,
  worldwideIncomeCents: number,
  math: LineMath,
): number | undefined {
  if (entry.apportionmentRatio === undefined) {
    return entry.stateSourceIncomeCents !== undefined ? math.line(entry.stateSourceIncomeCents) : undefined;
  }
  if (entry.apportionmentRatio <= 0) return 0;
  if (worldwideIncomeCents <= 0) {
    return entry.stateSourceIncomeCents !== undefined ? math.line(entry.stateSourceIncomeCents) : undefined;
  }
  const rawRatio = rateToRational(entry.apportionmentRatio);
  const clamped = clampUnit(rawRatio);
  const sourceCents = math.applyRationalRate(worldwideIncomeCents, clamped.num, clamped.den);
  if (sourceCents <= workWages) return sourceCents;
  if (
    matchesRoundedWageRatio(rawRatio, workWages, worldwideIncomeCents) ||
    matchesRoundedWageRatio(rawRatio, rawWorkWages, worldwideIncomeCents)
  ) {
    return workWages;
  }
  if (math.wholeDollar && sumSafeCents([sourceCents, -workWages]) <= 100) {
    const unroundedSource = roundRationalHalfUpToCents(BigInt(worldwideIncomeCents) * clamped.num, clamped.den);
    if (sumSafeCents([unroundedSource, -rawWorkWages]) <= 50) return workWages;
  }
  return sourceCents;
}

export function resolveWageReciprocity(
  entry: StateResidency,
  entries: readonly StateResidency[],
  input: TaxReturnInput,
  federal: StateFederalContext,
  wageOnly: boolean,
  math: LineMath,
  base: StateModuleOutput | undefined,
): WageReciprocity {
  const none: WageReciprocity = { entry, residentStates: [], exclusionCents: 0, exempt: false, localExempt: false };
  if (!wageReciprocityApplies(entry, entries)) return none;
  const residentStates = entries.filter((row) => row.residency !== "nonresident").map((row) => row.state);
  const localExempt = !STATE_ONLY_RECIPROCITY_STATES.has(entry.state);
  if (wageOnly) {
    const wageSource = entry.apportionmentRatio === undefined ? entry.stateSourceIncomeCents : undefined;
    const ratio = resolveRatio(entry, federal, base);
    const sourcedWages = wageSource ?? (ratio ? math.applyRationalRate(federal.wagesCents, ratio.num, ratio.den) : 0);
    const exclusionCents = Math.max(0, math.line(sourcedWages));
    return { entry, residentStates, exclusionCents, exempt: true, localExempt, preReciprocitySourceCents: exclusionCents };
  }
  const rawWorkWages = rawWorkStateWageCents(input, entry.state);
  const workWages = math.line(rawWorkWages);
  if (workWages <= 0) return none;
  const worldwideIncomeCents = base?.apportionment?.worldwideIncomeCents(entry) ?? federal.agiCents;
  const sourceCents = resolveMixedSourceCents(entry, rawWorkWages, workWages, worldwideIncomeCents, math);
  if (sourceCents === undefined || sourceCents <= 0) return none;
  const exclusionCents = Math.min(sourceCents, workWages);
  if (exclusionCents <= 0) return none;
  const remaining = Math.max(0, sumSafeCents([sourceCents, -exclusionCents]));
  const { apportionmentRatio: _removedRatio, ...restEntry } = entry;
  return {
    entry: { ...restEntry, stateSourceIncomeCents: remaining },
    residentStates,
    exclusionCents,
    exempt: remaining <= 0,
    localExempt,
    preReciprocitySourceCents: sourceCents,
  };
}

export function wageReciprocityLines(code: FilingStateCode, reciprocity: WageReciprocity): StateReturnLine[] {
  if (reciprocity.exclusionCents <= 0) return [];
  const label = `${code} wages exempt under reciprocity with ${reciprocity.residentStates.join(", ")}`;
  return [{ line: "Reciprocity", label, amountCents: reciprocity.exclusionCents }];
}

export function reciprocalExemptLines(code: FilingStateCode): StateReturnLine[] {
  return [
    { line: "Taxable", label: `${code} taxable income after reciprocity`, amountCents: 0 },
    { line: "Tax", label: `${code} income tax after reciprocity`, amountCents: 0 },
  ];
}

export function partYearWageShares(
  entries: readonly StateResidency[],
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
) {
  const movers = entries.filter((entry) => entry.residency === "part_year");
  if (movers.length < 2 || federal.wagesCents <= 0) return undefined;
  const rawBox1Cents = sumSafeCents(input.w2s.map((w2) => w2.box1WagesCents));
  const totalWagesCents = sumSafeCents([federal.wagesCents, -math.line(rawBox1Cents), rawBox1Cents]);
  const shares = new Map<StateResidency["state"], Rational>();
  for (const entry of movers) {
    if (entry.apportionmentRatio !== undefined || entry.stateSourceFederalAgiCents !== undefined) return undefined;
    const wages = rawWorkStateWageCents(input, entry.state);
    if (entry.stateSourceIncomeCents !== wages) return undefined;
    shares.set(entry.state, { num: BigInt(wages), den: BigInt(totalWagesCents) });
  }
  return shares;
}
