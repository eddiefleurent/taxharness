import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import type typescript from "typescript5";
import { afterAll, describe, expect, it } from "vitest";
import {
  applyBudgetOverrides,
  type ClaimRunStats,
  type ClaimVerdict,
  checkClaims,
  describeDifference,
  mutantsForKeys,
  reportClaims,
  reportWithFallbacks,
} from "../../formal/mutation/claim-check.ts";
import { readClaimFinds, writeClaimFinds } from "../../formal/mutation/claim-finds.ts";
import { createRng, fixedNumberFields, ReturnInputs, RowDomain } from "../../formal/mutation/claim-inputs.ts";
import { type SwitchSite, switchSource } from "../../formal/mutation/claim-switch.ts";
import type { ClaimBudget } from "../../formal/mutation/claim-worker.ts";
import { claimsAddedSince } from "../../formal/mutation/equivalence-diff.ts";
import { equivalenceKey, generateMutants, type Mutant } from "../../formal/mutation/mutants.ts";
import { buildStaticReachability } from "../../formal/mutation/reachability.ts";
import { REPLAY_SECTION_ROOTS } from "../../formal/mutation/replay-sections.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";

const ts: typeof typescript = createRequire(import.meta.url)("typescript5");
const directories: string[] = [];
const WORKSHEET_B = "src/tax/schedule-8812-worksheet-b.ts|hasForm5695PartIInput";
const SOLAR_ONE_CENT = `${WORKSHEET_B}|math.line(input.solarWaterHeatingCostCents) > 0 |||0->1#1`;
const RETURN_CLAIM =
  "src/tax/core-engine.ts|calculateReturnWithState|const taxableIncomeCents = Math.max(0, taxableIncomeBeforeFloorCents);|0->1#1";
const UNREACHED_CLAIM = "src/pipeline/dedupe.ts|form1098DedupKey|f.box2OutstandingPrincipalCents ?? 0,|0->1#1";
const TRUE_CLAIM =
  "src/tax/core/money.ts|roundRationalHalfUpToCents|return safeCentsFromBigInt((2n * absNum + den) / (2n * den), num < 0n);|<-><=#1";
const FUND_WINDOW_CLAIM = "src/tax/opportunity-zones.ts|within180Days|return delta >= 0 && delta <= QOF_WINDOW_DAYS;|<=-><#1";
const FUND_LOT = {
  proceedsCents: 9_000_050,
  costBasisCents: 1_000_000,
  term: "long",
  qofDeferredGainCents: 5_000_050,
  qofEin: "12-3456789",
};
const FUND_ROWS = [
  ["2025-03-01", "2025-05-01"],
  ["2025-01-15", "2025-12-30"],
].map(([dateSold, qofInvestmentDate]) => ({
  mode: "cents",
  lots: [{ ...FUND_LOT, dateSold, qofInvestmentDate }],
  oz: null,
  taxYear: 2025,
}));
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

const COMPACT_BUDGET: ClaimBudget = { rowVariants: 400, returnVariants: 10, freshReturns: 80 };

function writeReplayFile(directory: string, rows: Readonly<Record<string, readonly unknown[]>>): string {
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
  writeFileSync(replay, JSON.stringify({ payload, certified }));
  return replay;
}

async function testClaims(
  keys: readonly string[],
  rows: Readonly<Record<string, readonly unknown[]>>,
  options?: {
    readonly budget?: ClaimBudget;
    readonly workers?: number;
    readonly reachableSections?: readonly string[];
    readonly onStats?: (stats: ClaimRunStats) => void;
  },
): Promise<ClaimVerdict[]> {
  const directory = tempDir();
  const replay = writeReplayFile(directory, rows);
  return checkClaims(mutantsForKeys(process.cwd(), new Set(keys)), {
    root: process.cwd(),
    replayPath: replay,
    workers: options?.workers ?? Math.max(1, Math.min(4, availableParallelism())),
    budget: options?.budget ?? COMPACT_BUDGET,
    ...(options?.reachableSections !== undefined ? { reachableSections: options.reachableSections } : {}),
    ...(options?.onStats !== undefined ? { onStats: options.onStats } : {}),
  });
}

function gitIn(root: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd: root,
    stdio: "pipe",
  });
}

function tempEquivalenceRepo(): string {
  const root = tempDir();
  mkdirSync(path.join(root, "formal/mutation"), { recursive: true });
  for (const name of readdirSync(path.join(process.cwd(), "formal/mutation"))) {
    if (name.startsWith("equivalent-mutants") || name === "mutation-limits.ts") {
      cpSync(path.join(process.cwd(), "formal/mutation", name), path.join(root, "formal/mutation", name));
    }
  }
  writeFileSync(path.join(root, "unrelated.txt"), "initial\n", "utf8");
  gitIn(root, "init", "-q");
  gitIn(root, "add", "-A");
  gitIn(root, "commit", "-q", "--no-verify", "-m", "base");
  gitIn(root, "tag", "base");
  return root;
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

describe.concurrent("harmless claim check", () => {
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

  it("sorts false, true and unreached claims, and prints the same input for the same seed", async () => {
    const keys = [SOLAR_ONE_CENT, RETURN_CLAIM, TRUE_CLAIM, UNREACHED_CLAIM];
    const rows = { "extraForms.schedule8812WorksheetB": FAMILY_ROWS };
    const [verdicts, repeated] = await Promise.all([testClaims(keys, rows), testClaims([SOLAR_ONE_CENT], rows)]);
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

    expect(repeated).toEqual([solar]);
  }, 120_000);

  it("moves an input onto the exact limit of a condition that the changed code gets wrong", async () => {
    const [window] = await testClaims([FUND_WINDOW_CLAIM], { "extraForms.opportunityZones": FUND_ROWS });
    expect(window?.status).toBe("false");
    const [lot] = (JSON.parse(window?.input ?? "{}") as { lots: { dateSold: string; qofInvestmentDate: string }[] }).lots;
    expect((Date.parse(lot?.qofInvestmentDate ?? "") - Date.parse(lot?.dateSold ?? "")) / 86_400_000).toBe(180);
    const limit = fc.integer({ min: 100, max: 900_000 });
    const spread = fc.tuple(limit, limit, limit).filter((amounts) => Math.max(...amounts) - Math.min(...amounts) >= 200);
    fc.assert(
      fc.property(spread, ([given, other, target]) => {
        const rows = [{ cents: given }, { cents: other }, { cents: target }];
        const domain = new RowDomain(rows, new Set());
        const tries = Array.from({ length: 80 }, (_, seed) => domain.aim(createRng(seed), rows[0], given - target));
        expect(tries).toContainEqual({ cents: target });
      }),
    );
  }, 60_000);

  it("never moves a number that can only be one of a few fixed values", () => {
    const fixed = fixedNumberFields(TaxReturnInputSchema);
    expect([...fixed]).toContain("qsbsExclusionPercent");
    expect([...fixed]).not.toContain("proceedsCents");
    const rows = [50, 75, 100].map((qsbsExclusionPercent) => ({ qsbsExclusionPercent, proceedsCents: qsbsExclusionPercent * 1_000 }));
    const domain = new RowDomain(rows, fixed);
    fc.assert(
      fc.property(fc.integer({ min: -100, max: 100 }), fc.integer(), (gap, seed) => {
        expect(domain.aim(createRng(seed), rows[1], gap)).toHaveProperty("qsbsExclusionPercent", 75);
      }),
    );
  });

  it("makes returns that carry balances over from the year before", () => {
    const inputs = new ReturnInputs(TaxReturnInputSchema, []);
    const returns = Array.from({ length: 400 }, (_, seed) => TaxReturnInputSchema.safeParse(inputs.fresh(createRng(seed))));
    const carried = returns.flatMap(({ data }) => (data?.carryoverLedger ? [data] : []));
    expect(carried.length).toBeGreaterThan(3);
    for (const { taxYear, carryoverLedger } of carried) expect(carryoverLedger?.sourceYear).toBe((taxYear ?? 0) - 1);
    const aimed = carried.flatMap((input) => Array.from({ length: 60 }, (_, seed) => inputs.aim(createRng(seed), input, 24)));
    for (const input of aimed) expect(TaxReturnInputSchema.safeParse(input).success).toBe(true);
  });

  it("fails a claim on a branch that no input entered and counts an unused fallback apart", () => {
    const base = { ran: 5, compared: 0, changed: 0 };
    const yearChecked = "src/tax/form-5695.ts|calculateForm5695PartII|params.taxYear >= 2026|2026->2025#1";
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

  it("fails every claim about a fallback that no input needed", () => {
    const statuses = ["held", "never-changed", "unused-fallback", "never-run"] as const;
    const claim = fc.tuple(fc.stringMatching(/^[a-z]{1,8}$/), fc.constantFrom(...statuses));
    fc.assert(
      fc.property(fc.uniqueArray(claim, { selector: ([key]) => key }), (claims) => {
        const verdicts = claims.map(([key, status]) => ({ key, status, ran: 5, compared: 0, changed: 0 }));
        const { errors, summary } = reportWithFallbacks(verdicts, 1);
        const unused = claims.filter(([, status]) => status === "unused-fallback").length;
        expect(summary.includes("fail on a fallback")).toBe(unused > 0);
        if (unused > 0) expect(summary).toContain(`${unused} fail on a fallback`);
        const failed = errors.map((error) => error.split("\n")[0]?.split(": ")[1]);
        const untested = claims.filter(([, status]) => status === "unused-fallback" || status === "never-run");
        expect(failed.sort()).toEqual(untested.map(([key]) => key).sort());
      }),
    );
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

  it("runs the claim-check CLI with no keys and prints an empty verdict list", () => {
    const directory = tempDir();
    const replay = path.join(directory, "replay.json");
    const list = path.join(directory, "keys.json");
    writeFileSync(replay, JSON.stringify({ payload: {}, certified: {} }));
    writeFileSync(list, "[]");
    const run = spawnSync(
      "bun",
      [
        "formal/mutation/claim-check.ts",
        "--keys",
        list,
        "--replay",
        replay,
        "--fresh-returns",
        "10",
        "--row-variants",
        "50",
        "--return-variants",
        "5",
        "--json",
      ],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    expect(run.stderr).toBe("");
    expect(JSON.parse(run.stdout)).toEqual([]);
    expect(applyBudgetOverrides(COMPACT_BUDGET, { freshReturns: 12 })).toEqual({
      rowVariants: COMPACT_BUDGET.rowVariants,
      returnVariants: COMPACT_BUDGET.returnVariants,
      freshReturns: 12,
    });
  });

  it("harvests captured returns once in the coordinator across multiple workers and prunes unreachable or saturated scans", async () => {
    const rows = { "extraForms.schedule8812WorksheetB": FAMILY_ROWS, "extraForms.opportunityZones": FUND_ROWS };
    let stats: ClaimRunStats | undefined;
    const verdicts = await testClaims([RETURN_CLAIM], rows, {
      workers: 2,
      budget: { rowVariants: 50, returnVariants: 5, freshReturns: 40 },
      reachableSections: ["extraForms.schedule8812WorksheetB"],
      onStats: (observed) => {
        stats = observed;
      },
    });
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]).toMatchObject({ key: RETURN_CLAIM, status: "false", section: "whole return" });
    expect(stats?.coordinatorHarvests).toBe(1);
    expect(stats?.workerHarvests).toBe(0);
    expect(stats?.scannedSections).toContain("extraForms.schedule8812WorksheetB");
    expect(stats?.scannedSections).toContain("whole return");
    expect(stats?.scannedSections).not.toContain("extraForms.opportunityZones");
    expect(stats?.earlyStoppedSections).toContain("whole return");
  }, 60_000);

  it("keeps certified self-employment rows reachable for core-engine claims via whole-return callbacks", async () => {
    const allSections = Object.keys(REPLAY_SECTION_ROOTS);
    const reachable = buildStaticReachability(process.cwd(), allSections).reachableSectionsFor("src/tax/core-engine.ts", allSections);
    expect(reachable).toContain("extraForms.seBenefitsBusinesses");
    const rows = {
      "extraForms.seBenefitsBusinesses": [
        { kind: "scopedSep", businesses: [{ grossReceiptsCents: 758_000, keoghContributionsCents: 127_000 }, { suppliesCents: 403_300 }] },
      ],
    };
    let stats: ClaimRunStats | undefined;
    const verdicts = await testClaims([RETURN_CLAIM], rows, {
      workers: 1,
      budget: { rowVariants: 50, returnVariants: 5, freshReturns: 10 },
      reachableSections: reachable,
      onStats: (observed) => {
        stats = observed;
      },
    });
    expect(stats?.scannedSections).toContain("extraForms.seBenefitsBusinesses");
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]).toMatchObject({ key: RETURN_CLAIM, status: "false" });
  }, 60_000);

  it("guards claimsAddedSince without git worktrees when equivalence files are untouched or edited", async () => {
    const repo = tempEquivalenceRepo();
    writeFileSync(path.join(repo, "unrelated.txt"), "edited\n", "utf8");
    gitIn(repo, "add", "unrelated.txt");
    gitIn(repo, "commit", "-q", "--no-verify", "-m", "unrelated");
    expect(await claimsAddedSince(repo, "base")).toEqual(new Set());
    expect(existsSync(path.join(repo, ".git/worktrees"))).toBe(false);

    const addedKey = "src/tax/section-1244.ts|probeFn|const probe = 1;|1->2#1";
    const eqFile = path.join(repo, "formal/mutation/equivalent-mutants.ts");
    const marker = "  ...EQUIVALENT_MUTANTS_AST,\n";
    const before = readFileSync(eqFile, "utf8");
    expect(before).toContain(marker);
    writeFileSync(eqFile, before.replace(marker, `  [${JSON.stringify(addedKey)}]: mathEntry("probe reason"),\n${marker}`), "utf8");
    gitIn(repo, "add", eqFile);
    gitIn(repo, "commit", "-q", "--no-verify", "-m", "add claim");
    expect(await claimsAddedSince(repo, "base")).toEqual(new Set([addedKey]));
    expect(existsSync(path.join(repo, ".git/worktrees"))).toBe(false);
  });
});
