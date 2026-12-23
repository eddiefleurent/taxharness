import type { RecordAccountIds, RecordDocIds, RecordSummaryFlags } from "../../src/pipeline/ingest.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
export const sumBoxes = (rows: readonly object[], box: string): number =>
  sumSafeCents(rows.map((r) => Object.entries(r).find(([key]) => key === box)?.[1] ?? 0));

export function makeAccounts<T extends object>(records: readonly T[], accountIds: RecordAccountIds, first = 1001): void {
  records.forEach((rec, i) => {
    accountIds.set(rec, `****${first + i}`);
  });
}

export function makeDocIds<T extends object>(records: readonly T[], docIds: RecordDocIds = new WeakMap(), doc = "doc-A"): RecordDocIds {
  for (const rec of records) docIds.set(rec, doc);
  return docIds;
}

export function summaryFlagsFor(...records: readonly object[]): RecordSummaryFlags {
  const flags: RecordSummaryFlags = new WeakMap();
  for (const record of records) flags.set(record, true);
  return flags;
}

export function aggregateStateWithholding(
  rows: readonly {
    state?: string;
    box17StateWithholdingCents?: number;
    box16StateWithholdingCents?: number;
    additionalStates?: readonly { state: string; withheldCents: number }[];
  }[],
): Record<string, number> {
  const totals: Record<string, number> = {};
  const add = (state: string | undefined, cents: number | undefined) => {
    const amount = cents ?? 0;
    if (amount <= 0) return;
    const code = (state ?? "").trim().toUpperCase();
    totals[code] = (totals[code] ?? 0) + amount;
  };
  for (const row of rows) {
    add(row.state, row.box17StateWithholdingCents ?? row.box16StateWithholdingCents);
    for (const extra of row.additionalStates ?? []) add(extra.state, extra.withheldCents);
  }
  return totals;
}
