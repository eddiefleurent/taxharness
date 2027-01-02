import { transferPassThroughBasis } from "../../src/tax/carryover-pass-through.ts";

export function evalCarryoverPassThroughRow(c) {
  const seed = {};
  const entries = [...(c.initialEntries ?? [])];
  const warnings = new Set();
  transferPassThroughBasis(c.input, c.f, seed, entries, warnings);
  return {
    seed,
    entries,
    warnings: [...warnings],
  };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalCarryoverPassThroughRow)));
