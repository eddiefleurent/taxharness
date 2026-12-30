import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

interface Case {
  readonly anchors: string[];
  readonly source: string;
  readonly drifts: boolean;
}

const caseArbitrary: fc.Arbitrary<Case> = fc
  .record({
    values: fc.array(fc.integer({ min: 1, max: 9999 }), { minLength: 2, maxLength: 5 }),
    trailingComma: fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
    edit: fc.constantFrom("none", "change", "remove", "swap"),
    at: fc.nat({ max: 4 }),
  })
  .map(({ values, trailingComma, edit, at }) => {
    const anchors = values.map((value, index) => `row${index}(alpha, ${value});`);
    const lines = values.map((value, index) => `  row${index}(\n    alpha,\n    ${value}${trailingComma[index] ? "," : ""}\n  );`);
    const target = at % values.length;
    if (edit === "change") lines[target] = `  row${target}(alpha, ${(values[target] ?? 0) + 10_000});`;
    if (edit === "remove") lines.splice(target, 1);
    if (edit === "swap") lines.reverse();
    return { anchors, source: lines.join("\n"), drifts: edit !== "none" };
  });

function driftVerdicts(cases: readonly Case[]): boolean[] {
  const script = [
    "import json, sys",
    "sys.path.insert(0, 'formal/z3')",
    "from anchors import AnchorDrift, check_snippets",
    "out = []",
    "for case in json.load(sys.stdin):",
    "  try:",
    "    check_snippets({'a.ts': case['anchors']}, {'a.ts': case['source']})",
    "    out.append(False)",
    "  except AnchorDrift:",
    "    out.append(True)",
    "print(json.dumps(out))",
  ].join("\n");
  const run = spawnSync(process.env.TAXHARNESS_PYTHON ?? "python3", ["-S", "-c", script], {
    cwd: ROOT,
    input: JSON.stringify(cases),
    encoding: "utf8",
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  });
  expect(run.status, run.stderr).toBe(0);
  return JSON.parse(run.stdout) as boolean[];
}

describe("ordered anchor drift", () => {
  it("accepts reformatting with trailing commas and rejects changed, removed or reordered rows", () => {
    fc.assert(
      fc.property(fc.array(caseArbitrary, { minLength: 40, maxLength: 40 }), (cases) => {
        expect(driftVerdicts(cases)).toEqual(cases.map((entry) => entry.drifts));
      }),
      { numRuns: 5, seed: 613 },
    );
  });
});
