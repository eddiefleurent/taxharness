import type { EngineWarning } from "./core/engine-warning.js";
import { formatUsd } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { type Form8606Input, Form8606InputSchema, type TaxReturnInput } from "./core/schemas.js";
import type { IraDeductionResult } from "./ira-deduction.js";
import type { QcdResult } from "./qcd.js";

export const MAX_FIXED_POINT_ITERATIONS = 24;

export function mergeForm8606Basis(
  base: Form8606Input | undefined,
  nondeductibleCents: number,
  hasCoveredDistOrConversion: boolean,
): Form8606Input | undefined {
  if (nondeductibleCents <= 0) return base;
  if (!base) return hasCoveredDistOrConversion ? undefined : Form8606InputSchema.parse({ nondeductibleBasisCents: nondeductibleCents });
  return { ...base, nondeductibleBasisCents: Math.max(base.nondeductibleBasisCents, nondeductibleCents) };
}

interface AdjustedIncomeCycleResult {
  special: { totalAboveLineCents: number };
  nolEval: { schedule1Line8aCents: number };
  iraEval?: { result: IraDeductionResult } | undefined;
  qcdEval?: { result: QcdResult } | undefined;
}

function advanceBracket(cur: number, next: number, lo: number, hi: number): [number, number, number] {
  if (hi === Number.MAX_SAFE_INTEGER) {
    return [next, Math.min(cur, next), Math.max(cur, next)];
  }
  const nextLo = next > cur ? Math.max(lo, cur) : Math.max(lo, next);
  const nextHi = next > cur ? Math.min(hi, next) : Math.min(hi, cur);
  const probe = nextHi - nextLo <= 1 ? (next > cur ? nextHi : nextLo) : Math.floor((nextLo + nextHi) / 2);
  return [probe, nextLo, nextHi];
}

export function resolveAdjustedIncomeFixedPoint<T extends AdjustedIncomeCycleResult>(
  hasIraDeduction: boolean,
  evaluateCycle: (
    primaryIraForQcd: number,
    spouseIraForQcd: number,
    iraDedForSs: number,
    primaryNonDed: number,
    spouseNonDed: number,
    specialAboveLineCents: number,
    nolLine8aCents: number,
  ) => T,
): T {
  const solveCycle = (specialAboveLineCents: number, nolLine8aCents: number): T => {
    let curPrimDed = 0;
    let curSpouseDed = 0;
    let curSsDed = 0;
    let curPrimNonDed = 0;
    let curSpouseNonDed = 0;
    let primLo = 0;
    let primHi = Number.MAX_SAFE_INTEGER;
    let spouseLo = 0;
    let spouseHi = Number.MAX_SAFE_INTEGER;

    let cycle = evaluateCycle(0, 0, 0, 0, 0, specialAboveLineCents, nolLine8aCents);
    if (hasIraDeduction) {
      for (let step = 0; step < MAX_FIXED_POINT_ITERATIONS; step++) {
        const ira = cycle.iraEval?.result;
        if (!ira) break;
        const nextPrimDed = ira.primary.deductionCents;
        const nextSpouseDed = ira.spouse?.deductionCents ?? 0;
        const nextSsDed = ira.deductionCents;
        const nextPrimNonDed = ira.primary.nondeductibleContributionCents;
        const nextSpouseNonDed = ira.spouse?.nondeductibleContributionCents ?? 0;
        if (
          nextPrimDed === curPrimDed &&
          nextSpouseDed === curSpouseDed &&
          nextSsDed === curSsDed &&
          nextPrimNonDed === curPrimNonDed &&
          nextSpouseNonDed === curSpouseNonDed
        ) {
          break;
        }
        const primCoupled = Boolean(cycle.qcdEval?.result.primary.age70HalfOrOlder && cycle.qcdEval.result.primary.claimedQcdCents > 0);
        const spouseCoupled = Boolean(cycle.qcdEval?.result.spouse?.age70HalfOrOlder && cycle.qcdEval.result.spouse.claimedQcdCents > 0);
        if (primCoupled && nextPrimDed !== curPrimDed) {
          [curPrimDed, primLo, primHi] = advanceBracket(curPrimDed, nextPrimDed, primLo, primHi);
        } else {
          curPrimDed = nextPrimDed;
        }
        if (spouseCoupled && nextSpouseDed !== curSpouseDed) {
          [curSpouseDed, spouseLo, spouseHi] = advanceBracket(curSpouseDed, nextSpouseDed, spouseLo, spouseHi);
        } else {
          curSpouseDed = nextSpouseDed;
        }
        curSsDed = nextSsDed;
        curPrimNonDed = nextPrimNonDed;
        curSpouseNonDed = nextSpouseNonDed;
        cycle = evaluateCycle(curPrimDed, curSpouseDed, curSsDed, curPrimNonDed, curSpouseNonDed, specialAboveLineCents, nolLine8aCents);
        if (primCoupled && primHi - primLo <= 1 && (!spouseCoupled || spouseHi - spouseLo <= 1)) break;
      }
      const settledIra = cycle.iraEval;
      if (settledIra) {
        const ira = settledIra.result;
        const finalPrimDed = ira.primary.deductionCents;
        const finalSpouseDed = ira.spouse?.deductionCents ?? 0;
        const finalSsDed = ira.deductionCents;
        const finalPrimNonDed = ira.primary.nondeductibleContributionCents;
        const finalSpouseNonDed = ira.spouse?.nondeductibleContributionCents ?? 0;
        if (
          finalPrimDed !== curPrimDed ||
          finalSpouseDed !== curSpouseDed ||
          finalSsDed !== curSsDed ||
          finalPrimNonDed !== curPrimNonDed ||
          finalSpouseNonDed !== curSpouseNonDed
        ) {
          const reconciled = evaluateCycle(
            finalPrimDed,
            finalSpouseDed,
            finalSsDed,
            finalPrimNonDed,
            finalSpouseNonDed,
            specialAboveLineCents,
            nolLine8aCents,
          );
          const reconciledIra = reconciled.iraEval?.result;
          const isExact =
            reconciledIra &&
            reconciledIra.primary.deductionCents === finalPrimDed &&
            (reconciledIra.spouse?.deductionCents ?? 0) === finalSpouseDed &&
            reconciledIra.primary.nondeductibleContributionCents === finalPrimNonDed &&
            (reconciledIra.spouse?.nondeductibleContributionCents ?? 0) === finalSpouseNonDed;
          cycle = isExact ? reconciled : { ...reconciled, iraEval: settledIra };
        }
      }
    }
    return cycle;
  };

  let lateSpecialAboveCents = 0;
  let lateNolLine8aCents = 0;
  let cycle = solveCycle(lateSpecialAboveCents, lateNolLine8aCents);
  for (let step = 0; step < MAX_FIXED_POINT_ITERATIONS; step++) {
    const nextSpecialAboveCents = cycle.special.totalAboveLineCents;
    const nextNolLine8aCents = cycle.nolEval.schedule1Line8aCents;
    if (nextSpecialAboveCents === lateSpecialAboveCents && nextNolLine8aCents === lateNolLine8aCents) break;
    lateSpecialAboveCents = nextSpecialAboveCents;
    lateNolLine8aCents = nextNolLine8aCents;
    cycle = solveCycle(lateSpecialAboveCents, lateNolLine8aCents);
  }
  return cycle;
}

export function form8606SameYearBasisWarnings(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  iraDeduction: IraDeductionResult | undefined,
): EngineWarning[] {
  if (!iraDeduction) return [];
  const entries = [
    {
      missing: !input.form8606,
      spouse: false,
      nonded: iraDeduction.primary.nondeductibleContributionCents,
      label: "Same-year",
      form: "Form 8606",
    },
    {
      missing: !input.spouseForm8606 && params.includesSpouseWages,
      spouse: true,
      nonded: iraDeduction.spouse?.nondeductibleContributionCents ?? 0,
      label: "Spouse same-year",
      form: "spouse Form 8606",
    },
  ];
  return entries.flatMap(({ missing, spouse, nonded, label, form }) =>
    missing &&
    nonded > 0 &&
    input.form1099Rs.some((f) => (spouse ? f.owner === "spouse" : f.owner !== "spouse") && (f.iraSepSimple || f.isRothConversion))
      ? [
          {
            code: "FORM_8606_MISSING_BALANCE_FOR_SAME_YEAR_BASIS",
            message: `${label} nondeductible IRA contribution (${formatUsd(nonded)}) with an IRA distribution requires ${form} prior basis and year-end traditional/SEP/SIMPLE IRA balance inputs to compute the pro-rata nontaxable share.`,
          },
        ]
      : [],
  );
}
