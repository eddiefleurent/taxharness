import { mergeForm8962 } from "../../src/tax/form-8962-merge.ts";

export function evalForm8962MergeRow(c) {
  const conflicts = [];
  const merged = mergeForm8962(
    c.base ?? undefined,
    c.incoming ?? undefined,
    c.passCallback === false ? undefined : (msg) => conflicts.push(msg),
    c.distinctFiles,
  );
  return {
    merged: merged ?? null,
    mergedKeys: merged ? Object.keys(merged).sort() : [],
    conflicts,
  };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalForm8962MergeRow)));
