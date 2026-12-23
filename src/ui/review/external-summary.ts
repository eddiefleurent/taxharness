import type { FilingPlan } from "../../export/filing-plan/filing-plan.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { parseMoneyDraft } from "./review-input-parsers.js";

export const EXACT_SUMMARY_TOLERANCE_CENTS = 0;
export const ROUNDING_SUMMARY_TOLERANCE_CENTS = 100;

export interface SummaryCheckpoint {
  id: string;
  label: string;
  taxHarnessCents: number;
  isBalance: boolean;
}

export type SummaryComparison =
  | { status: "empty" | "invalid" | "needs-direction" }
  | {
      status: "match" | "within-tolerance" | "differs";
      externalCents: number;
      diffCents: number;
      exactMatch: boolean;
      withinTolerance: boolean;
    };

const MAX_ENTRY_CENTS = 100_000_000_000_000;

export function directionId(checkpointId: string): string {
  return `${checkpointId}:direction`;
}

export function summaryCheckpoints(plan: FilingPlan): SummaryCheckpoint[] {
  const { federal, states } = plan.expectedTotals;
  return [
    { id: "federal:agi", label: "Federal AGI", taxHarnessCents: federal.agiCents, isBalance: false },
    { id: "federal:tax", label: "Federal total tax", taxHarnessCents: federal.totalTaxCents, isBalance: false },
    { id: "federal:payments", label: "Federal total payments", taxHarnessCents: federal.totalPaymentsCents, isBalance: false },
    { id: "federal:balance", label: "Federal refund or amount owed", taxHarnessCents: federal.refundOrOwedCents, isBalance: true },
    ...states
      .filter((state) => state.status === "calculated")
      .flatMap((state) => [
        { id: `${state.code}:tax`, label: `${state.code} total tax`, taxHarnessCents: state.totalTaxCents, isBalance: false },
        {
          id: `${state.code}:balance`,
          label: `${state.code} refund or amount owed`,
          taxHarnessCents: state.refundOrOwedCents,
          isBalance: true,
        },
      ]),
  ];
}

export function compareCheckpoint(
  checkpoint: SummaryCheckpoint,
  values: Readonly<Record<string, string>>,
  toleranceCents = EXACT_SUMMARY_TOLERANCE_CENTS,
): SummaryComparison {
  const parsed = parseMoneyDraft(values[checkpoint.id] ?? "", { signed: !checkpoint.isBalance, optional: true });
  if (!parsed.ok) return { status: "invalid" };
  if (parsed.value === undefined) return { status: "empty" };
  if (Math.abs(parsed.value) > MAX_ENTRY_CENTS) return { status: "invalid" };
  const direction = values[directionId(checkpoint.id)];
  if (checkpoint.isBalance && parsed.value !== 0 && direction !== "refund" && direction !== "owed") return { status: "needs-direction" };
  const externalCents = checkpoint.isBalance && direction === "owed" && parsed.value !== 0 ? -parsed.value : parsed.value;
  const diffCents = sumSafeCents([externalCents, -checkpoint.taxHarnessCents]);
  const signReversed =
    checkpoint.isBalance &&
    ((checkpoint.taxHarnessCents > 0 && externalCents < 0) || (checkpoint.taxHarnessCents < 0 && externalCents > 0));
  const exactMatch = !signReversed && diffCents === 0;
  const withinTolerance = !signReversed && Math.abs(diffCents) <= toleranceCents;
  const status = exactMatch ? "match" : withinTolerance ? "within-tolerance" : "differs";
  return { status, externalCents, diffCents, exactMatch, withinTolerance };
}

export function formatTotal(cents: number, isBalance: boolean): string {
  if (!isBalance || cents === 0) return formatUsd(cents);
  return `${formatUsd(Math.abs(cents))} ${cents > 0 ? "refund" : "owed"}`;
}

export function formatDifference(cents: number): string {
  return `${cents > 0 ? "+" : ""}${formatUsd(cents)}`;
}
