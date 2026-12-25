import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import { assertLiveEquivalences, EQUIVALENT_MUTANTS } from "../../formal/mutation/equivalent-mutants.ts";
import {
  assertUniqueEquivalenceKeys,
  equivalenceKey,
  generateMutants,
  MUTATION_TARGETS,
  resolveTargetCategories,
} from "../../formal/mutation/mutants.ts";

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

it("produces globally unique equivalenceKeys across all MUTATION_TARGETS and disambiguates identical lines in a function", () => {
  const repoRoot = path.resolve(import.meta.dirname, "../..");
  const all = MUTATION_TARGETS.flatMap((t) =>
    generateMutants(t.rel, readFileSync(path.join(repoRoot, t.rel), "utf8"), t.excludeFunctions, {
      excludeConstants: t.excludeConstants,
      categories: resolveTargetCategories(t),
    }),
  );
  expect(all.length).toBeGreaterThan(0);
  assertUniqueEquivalenceKeys(all);
  expect(new Set(all.map(equivalenceKey)).size).toBe(all.length);
  assertLiveEquivalences(new Set(all.map(equivalenceKey)));

  const synthetic = `export function dup(a: number, b: number): number {\n  if (a > 0) return 0;\n  if (b > 0) return 0;\n  return a + b;\n}\n`;
  const generated = generateMutants("synthetic.ts", synthetic).filter(
    (m) => m.lineText === "if (a > 0) return 0;" || m.lineText === "if (b > 0) return 0;",
  );
  assertUniqueEquivalenceKeys(generated);

  const identicalLines = `export function same(flag: boolean): number {\n  if (flag) {\n    return 0;\n  }\n  return 0;\n}\n`;
  const zeroMutants = generateMutants("same.ts", identicalLines).filter((m) => m.lineText === "return 0;" && m.before === "0");
  expect(zeroMutants.map((m) => m.occurrence)).toEqual([1, 2]);
  expect(zeroMutants.map((m) => m.id)).toEqual(["same.ts:3:literal+1:0->1", "same.ts:5:literal+1:0->1"]);
  expect(zeroMutants.map(equivalenceKey)).toEqual(["same.ts|same|return 0;|0->1#1", "same.ts|same|return 0;|0->1#2"]);

  const first = zeroMutants[0];
  if (!first) throw new Error("Expected synthetic mutant");
  expect(() => assertUniqueEquivalenceKeys([first, { ...first }])).toThrow("DUPLICATE equivalenceKey");
});
