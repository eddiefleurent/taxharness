import type { LineMath } from "../core/line-math.js";
import { type Rational, sumSafeCents } from "../core/money.js";
import type { StateResidency, TaxReturnInput } from "../core/schemas.js";
import { hasWageReciprocity, isReverseCreditPair } from "./other-state-credit-warnings.js";
import type { FilingStateCode, StateFederalContext, StateReturnLine } from "./types.js";

export interface WageReciprocity {
  entry: StateResidency;
  residentStates: readonly FilingStateCode[];
  exclusionCents: number;
  exempt: boolean;
}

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

function workStateWageCents(input: TaxReturnInput, code: FilingStateCode, math: LineMath): number {
  return math.line(
    sumSafeCents(
      input.w2s
        .filter((w2) => w2.state.trim().toUpperCase() === code)
        .map((w2) => (w2.box16StateWagesCents > 0 ? w2.box16StateWagesCents : w2.box1WagesCents)),
    ),
  );
}

export function resolveWageReciprocity(
  entry: StateResidency,
  entries: readonly StateResidency[],
  input: TaxReturnInput,
  federal: StateFederalContext,
  wageOnly: boolean,
  math: LineMath,
  ratio: Rational | undefined,
): WageReciprocity {
  const none: WageReciprocity = { entry, residentStates: [], exclusionCents: 0, exempt: false };
  if (!wageReciprocityApplies(entry, entries)) return none;
  const residentStates = entries.filter((row) => row.residency !== "nonresident").map((row) => row.state);
  const source = entry.apportionmentRatio === undefined ? entry.stateSourceIncomeCents : undefined;
  if (wageOnly) {
    const sourcedWages = source ?? (ratio ? math.applyRationalRate(federal.wagesCents, ratio.num, ratio.den) : 0);
    return { entry, residentStates, exclusionCents: Math.max(0, math.line(sourcedWages)), exempt: true };
  }
  if (source === undefined || source <= 0) return none;
  const exclusionCents = Math.min(math.line(source), workStateWageCents(input, entry.state, math));
  if (exclusionCents <= 0) return none;
  const remaining = sumSafeCents([source, -exclusionCents]);
  return { entry: { ...entry, stateSourceIncomeCents: remaining }, residentStates, exclusionCents, exempt: remaining <= 0 };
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
