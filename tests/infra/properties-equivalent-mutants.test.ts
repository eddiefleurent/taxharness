import { expect, it } from "vitest";
import { assertLiveEquivalences, EQUIVALENT_MUTANTS } from "../../formal/mutation/equivalent-mutants.ts";

it("rejects a missing equivalent mutant only within the checked scope", () => {
  const keys = new Set(Object.keys(EQUIVALENT_MUTANTS));
  const [first] = keys;
  if (!first) throw new Error("Expected declared equivalents");
  assertLiveEquivalences(keys);
  keys.delete(first);
  expect(() => assertLiveEquivalences(keys)).toThrow(first);
  expect(() => assertLiveEquivalences(keys, new Set([first.split("|")[0] ?? ""]))).toThrow(first);
  assertLiveEquivalences(keys, new Set(["unrelated.ts"]));
});
