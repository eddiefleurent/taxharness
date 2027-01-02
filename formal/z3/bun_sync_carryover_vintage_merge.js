import {
  isFtcCarryKind,
  mergeDatedFtcLedgerRows,
  mergeForeignTaxCreditVintages,
} from "../../src/tax/carryover-vintage-merge.ts";

export function evalCarryoverVintageMergeRow(c) {
  if (c.kind === "mergeVintages") {
    const out = mergeForeignTaxCreditVintages(c.existing ?? undefined, c.incoming ?? undefined, c.options);
    return {
      vintages: out.vintages ?? null,
      changed: out.changed,
      warnings: out.warnings,
      conflicts: out.conflicts,
    };
  }
  if (c.kind === "isFtcKind") {
    return { result: isFtcCarryKind(c.carryKind) };
  }
  if (c.kind === "mergeDated") {
    const cap = c.cap ?? 100;
    const appendRows = (target, rows) => {
      let ov = 0;
      for (const r of rows) {
        if (target.length < cap) target.push({ ...r });
        else ov += 1;
      }
      return ov;
    };
    const replaceRows = (target, pred, replacement) => {
      const kept = target.filter((r) => !pred(r));
      const avail = Math.max(0, cap - kept.length);
      const ins = replacement.slice(0, avail).map((r) => ({ ...r }));
      return { next: [...kept, ...ins], overflow: replacement.length - ins.length };
    };
    return mergeDatedFtcLedgerRows(
      c.merged.map((r) => ({ ...r })),
      c.incoming,
      c.policy,
      appendRows,
      replaceRows,
    );
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalCarryoverVintageMergeRow)));
