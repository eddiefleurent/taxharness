import {
  mergeCarryoverLedgerEntries,
  pushUniqueWarning,
  reconcileLedgerAgainstScalars,
} from "../../src/tax/carryover-ledger-entries.ts";

function expandRows(rows, repeat) {
  const out = rows ? rows.map((r) => structuredClone(r)) : [];
  if (repeat) {
    for (let i = 0; i < repeat.count; i++) {
      out.push({ ...structuredClone(repeat.template), source: `${repeat.prefix}${i}` });
    }
  }
  return out;
}

export function evalCarryoverLedgerEntriesRow(c) {
  if (c.kind === "pushUnique") {
    const list = [...c.list];
    pushUniqueWarning(list, c.message);
    return { list };
  }
  if (c.kind === "reconcileScalars") {
    return reconcileLedgerAgainstScalars(c.ledger, c.retained);
  }
  if (c.kind === "merge") {
    const existing = expandRows(c.existing, c.existingRepeat);
    const incoming = expandRows(c.incoming, c.incomingRepeat);
    const opts = {
      ...c.options,
      ...(c.options.clearedKinds ? { clearedKinds: new Set(c.options.clearedKinds) } : {}),
    };
    const res = mergeCarryoverLedgerEntries(existing, incoming, opts);
    if (c.summarizeLarge) {
      return {
        entryCount: res.entries.length,
        headEntries: res.entries.slice(0, 3),
        tailEntries: res.entries.slice(-3),
        warnings: res.warnings,
        changed: res.changed,
        conflicts: res.conflicts,
        clearedFromIncoming: res.clearedFromIncoming,
        overflowed: res.overflowed,
      };
    }
    return res;
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalCarryoverLedgerEntriesRow)));
