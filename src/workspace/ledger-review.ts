import { z } from "zod";
import { isRecord } from "./fs-safe.js";

export const ConfirmCarryoverLedgerSchema = z.strictObject({
  sourceYear: z.int().min(1980).max(2100),
  entryCount: z.int().min(0).max(12000),
});

export const CARRYOVER_CONFIRM_STEP =
  "After this year's last document is in, call taxharness_workspace_confirm with confirmCarryoverLedger {sourceYear, entryCount} from the ledger you checked; adding records clears the review.";

type LedgerReviewArg = z.infer<typeof ConfirmCarryoverLedgerSchema>;

export function reviewCarryoverLedger(
  input: Record<string, unknown>,
  arg: LedgerReviewArg,
): { ok: true; input: Record<string, unknown>; change: Record<string, unknown> } | { ok: false; error: string } {
  const ledger = input.carryoverLedger;
  if (!isRecord(ledger)) return { ok: false, error: "This workspace has no carryover ledger to confirm." };
  const entries = Array.isArray(ledger.entries) ? ledger.entries.length : 0;
  if (ledger.sourceYear !== arg.sourceYear || entries !== arg.entryCount) {
    return {
      ok: false,
      error: `The carryover ledger changed: it now holds ${entries} balance(s) from ${String(ledger.sourceYear)}. Read it again with taxharness_workspace_status before confirming.`,
    };
  }
  if (ledger.reviewed === true) return { ok: false, error: "The carryover ledger is already confirmed." };
  return {
    ok: true,
    input: { ...input, carryoverLedger: { ...ledger, reviewed: true } },
    change: { op: "confirm", kind: "carryoverLedger", sourceYear: arg.sourceYear, entryCount: entries },
  };
}
