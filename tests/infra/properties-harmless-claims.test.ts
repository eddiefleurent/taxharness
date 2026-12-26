import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import type typescript from "typescript5";
import { afterAll, describe, expect, it } from "vitest";
import { type ClaimVerdict, describeDifference, reportClaims } from "../../formal/mutation/claim-check.ts";
import { readClaimFinds, writeClaimFinds } from "../../formal/mutation/claim-finds.ts";
import { type SwitchSite, switchSource } from "../../formal/mutation/claim-switch.ts";
import { equivalenceKey, generateMutants, type Mutant } from "../../formal/mutation/mutants.ts";
import { REPLAY_SECTION_ROOTS } from "../../formal/mutation/replay-sections.ts";

const ts: typeof typescript = createRequire(import.meta.url)("typescript5");
const directories: string[] = [];
const WORKSHEET_B = "src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput";
const SOLAR_ONE_CENT = `${WORKSHEET_B}|math.line(input.solarWaterHeatingCostCents) > 0 |||0->1#1`;
const RETURN_CLAIM =
  "src/tax/core-engine.ts|calculateReturnWithState|const taxableIncomeCents = Math.max(0, taxableIncomeBeforeFloorCents);|0->1#1";
const UNREACHED_CLAIM = "src/pipeline/dedupe.ts|form1098DedupKey|f.box2OutstandingPrincipalCents ?? 0,|0->1#1";
const TRUE_CLAIM =
  "src/tax/core/money.ts|roundRationalHalfUpToCents|return safeCentsFromBigInt((2n * absNum + den) / (2n * den), num < 0n);|<-><=#1";
const FAMILY = {
  year: 2025,
  status: "single",
  mode: "cents",
  children: 1,
  others: 0,
  wages: 4_000_000,
  taxAvail: 500_000,
  mPaid: 0,
  mRate: 0,
  adoptCf: 0,
  solarCost: 0,
};
const FAMILY_ROWS = [
  { ...FAMILY, adoptionEmpty: true },
  { ...FAMILY, adoptionEmpty: true, form5695Zero: true },
  { ...FAMILY, form5695Field: "priorYearCarryforward", form5695Amount: 1 },
  { ...FAMILY, form5695Field: "solarWaterHeating", form5695Amount: 100_000 },
];

afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function tempDir(): string {
  const directory = mkdtempSync(path.join(tmpdir(), "th-claims-"));
  directories.push(directory);
  return directory;
}

function testClaims(
  keys: readonly string[],
  rows: Readonly<Record<string, readonly unknown[]>>,
  extra: readonly string[] = [],
): ClaimVerdict[] {
  const directory = tempDir();
  const payload: Record<string, unknown> = {};
  const certified: Record<string, unknown[]> = {};
  for (const section of Object.keys(REPLAY_SECTION_ROOTS)) {
    const [head = "", leaf] = section.split(".");
    const sectionRows = rows[section] ?? [];
    certified[leaf ?? head] = sectionRows.map(() => null);
    if (leaf === undefined) payload[head] = sectionRows;
    else payload[head] = { ...(payload[head] as Record<string, unknown> | undefined), [leaf]: sectionRows };
  }
  const replay = path.join(directory, "replay.json");
  const list = path.join(directory, "keys.json");
  writeFileSync(replay, JSON.stringify({ payload, certified }));
  writeFileSync(list, JSON.stringify(keys));
  const run = spawnSync("bun", ["formal/mutation/claim-check.ts", "--keys", list, "--replay", replay, "--json", ...extra], {
    encoding: "utf8",
  });
  expect(run.stderr).toBe("");
  return JSON.parse(run.stdout) as ClaimVerdict[];
}

interface Switch {
  active: number;
  atLine: Set<number>;
}

function evaluate(source: string, state: Switch): (a: number, b: number) => unknown {
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exported: Record<string, (a: number, b: number) => unknown> = {};
  const hooks = {
    __eqAt: (...ids: number[]) => {
      for (const id of ids) state.atLine.add(id);
    },
    __eqIs: (id: number) => id === state.active,
  };
  new Function("exports", "globalThis", code)(exported, hooks);
  const fn = exported.subject;
  if (fn === undefined) throw new Error("the sample source must export subject");
  return fn;
}

const SAMPLES = [
  "const RATE = 25;\nexport function subject(a: number, b: number): number {\n  if (a > b && b !== 0) return a * RATE - b;\n  return a >= 10 ? a + 1 : (b % 7) - RATE;\n}\n",
  "export function subject(a: number, b: number): number[] {\n  const out: number[] = [];\n  for (let i = 0; i < 4; i += 1) if (i % 2 === 0) out.push(i * a); else out.push(-b);\n  return out.map((v) => (v > a || v < b ? v + 1 : v - 1));\n}\n",
  "function part(v: number, step = 3): number {\n  let total = 0;\n  if (v <= 0) total -= step;\n  else if (v < 5) total += step;\n  else total = v / step;\n  return total;\n}\nexport const subject = (a: number, b: number): unknown => ({ x: part(a), y: part(b, 2), z: [a, b][0] ?? 9 });\n",
] as const;

describe("harmless claim check", () => {
  it("runs exactly the changed code of the chosen mutant and otherwise leaves the source alone", () => {
    for (const source of SAMPLES) {
      const mutants = generateMutants("sample.ts", source);
      expect(mutants.length).toBeGreaterThan(8);
      const sites = mutants.map((mutant, id): SwitchSite => ({ id, key: equivalenceKey(mutant), mutant }));
      const switched = switchSource("sample.ts", source, sites);
      expect(switched.untestable).toEqual([]);
      const state: Switch = { active: -1, atLine: new Set() };
      const subject = evaluate(switched.text, state);
      const plain = evaluate(source, state);
      const broken = mutants.map((mutant: Mutant) => evaluate(mutant.text, { active: -1, atLine: new Set() }));
      fc.assert(
        fc.property(fc.integer({ min: -20, max: 20 }), fc.integer({ min: -20, max: 20 }), (a, b) => {
          state.active = -1;
          expect(subject(a, b)).toEqual(plain(a, b));
          for (const { id } of sites) {
            state.active = id;
            expect(subject(a, b), sites[id]?.key).toEqual(broken[id]?.(a, b));
          }
        }),
        { numRuns: 60 },
      );
      expect(state.atLine.size).toBe(sites.length);
    }
  });

  it("sorts false, true and unreached claims, and prints the same input for the same seed", () => {
    const keys = [SOLAR_ONE_CENT, RETURN_CLAIM, TRUE_CLAIM, UNREACHED_CLAIM];
    const rows = { "extraForms.schedule8812WorksheetB": FAMILY_ROWS };
    const verdicts = testClaims(keys, rows);
    const [solar, onReturn, held, unreached] = keys.map((key) => verdicts.find((verdict) => verdict.key === key));

    expect(solar?.status).toBe("false");
    expect(JSON.parse(solar?.input ?? "{}")).toMatchObject({ form5695Field: "solarWaterHeating", form5695Amount: 1 });
    expect(solar?.detail).toContain("adoptionTaxLimitCents");
    expect(onReturn).toMatchObject({ status: "false", section: "whole return" });
    expect(held?.status).toBe("held");
    expect(held?.compared).toBeGreaterThan(100);
    expect(unreached?.status).toBe("unreached");

    const report = reportClaims(verdicts, 1);
    expect(report.errors).toHaveLength(3);
    expect(report.errors.join("\n")).toContain(solar?.input ?? "missing");
    expect(report.errors.join("\n")).toContain(`UNTESTED HARMLESS CLAIM: ${UNREACHED_CLAIM}`);
    expect(report.finds.map((find) => find.key).sort()).toEqual([SOLAR_ONE_CENT, RETURN_CLAIM].sort());

    expect(testClaims([SOLAR_ONE_CENT], rows)).toEqual([solar]);
  }, 120_000);

  it("fails a claim on a branch that no input entered and counts an unused fallback apart", () => {
    const base = { ran: 5, compared: 0, changed: 0 };
    const yearChecked =
      "src/tax/form-5695.ts|calculateForm5695PartI|const priorYearCarryforwardCents = p.partICarryforwardAllowed ? line(input.priorYearCarryforwardCents) : 0;|0->1#1";
    const { errors, summary } = reportClaims(
      [
        { ...base, key: "branch", status: "never-run" },
        { ...base, key: "fallback", status: "unused-fallback" },
        { ...base, key: "constant", status: "untestable" },
        { ...base, key: yearChecked, status: "never-run" },
      ],
      1,
    );
    expect(errors.map((error) => error.split("\n")[0])).toEqual(["UNTESTED HARMLESS CLAIM: branch", "UNTESTED HARMLESS CLAIM: constant"]);
    expect(summary).toContain("2 could not be tested");
    const source =
      "export function subject(a?: number, b = 2): number {\n  const [c = 3] = [a];\n  return (a ?? 4) + (b > 0 ? c : 5);\n}\n";
    const sites = generateMutants("sample.ts", source).map((mutant, id): SwitchSite => ({ id, key: equivalenceKey(mutant), mutant }));
    const { fallbacks } = switchSource("sample.ts", source, sites);
    const numbers = sites.filter((site) => /^\d$/.test(site.mutant.before));
    const unused = numbers.filter((site) => fallbacks.has(site.id)).map((site) => site.mutant.before);
    expect(new Set(unused)).toEqual(new Set(numbers.map((site) => site.mutant.before).filter((value) => ["2", "3", "4"].includes(value))));
    expect(unused.length).toBeGreaterThan(0);
  });

  it("names the values that differ, whatever part of the result they are in", () => {
    fc.assert(
      fc.property(
        fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), fc.integer(), { minKeys: 1 }),
        fc.integer({ min: 1, max: 9 }),
        (values, change) => {
          const [name = ""] = Object.keys(values);
          const normal = JSON.stringify({ refund: 5, nested: [values] });
          const broken = JSON.stringify({ refund: 5, nested: [{ ...values, [name]: (values[name] ?? 0) + change }] });
          expect(describeDifference(normal, broken)).toContain(`nested.0.${name} is ${values[name]} and becomes`);
        },
      ),
    );
  });

  it("keeps every nightly find when it is written and read back", () => {
    const directory = tempDir();
    const find = { key: SOLAR_ONE_CENT, section: "extraForms.schedule8812WorksheetB", input: JSON.stringify(FAMILY), detail: "limit" };
    writeClaimFinds(path.join(directory, "claim-finds-1.json"), [find]);
    writeClaimFinds(path.join(directory, "claim-finds-2.json"), []);
    expect(readClaimFinds(directory)).toEqual([find]);
    expect(readClaimFinds(path.join(directory, "missing"))).toEqual([]);
  });
});
