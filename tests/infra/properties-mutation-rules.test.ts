import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EQUIVALENT_MUTANTS } from "../../formal/mutation/equivalent-mutants.ts";
import { changedJudgeFiles, isJudgeFile, judgeFilesAt, stripOracleDirArgs } from "../../formal/mutation/main-judge.ts";
import {
  canUseFastPath,
  compareRules,
  disprovedClaimErrors,
  type HeadFacts,
  type LimitSnapshot,
  type ModuleSnapshot,
  type TreeSnapshot,
} from "../../formal/mutation/mutation-rules.ts";
import {
  blindRules,
  cleanupDirectories,
  cloneMutationRulesRepo,
  createMutationRulesTemplate,
  GIT_ENV,
  GUARD,
  LIMITS,
  PR_LANES,
  PR_LANES_GUARD,
  PR_PLAN,
  PR_PLAN_GUARD,
  Repo,
  ROOT,
  RULES,
  RULES_CLI,
  raiseProbeCeiling,
  runProcess,
} from "../helpers/mutation-rules-harness.ts";

const AST_MUTANTS = "formal/mutation/ast-mutants.ts";
const MUTANTS = "formal/mutation/mutants.ts";
const directories: string[] = [];

afterAll(() => {
  cleanupDirectories(directories);
});

const LIMIT_SNAPSHOT: LimitSnapshot = {
  probeCeilings: { "src/a.ts": 0, "src/b.ts": 3 },
  floors: {
    killableLiveCount: 100,
    minZ3CertifiedKills: 97,
    maxAstCheckKills: 3,
    maxAllowlistedCount: 5,
    targetCount: 2,
    coveredAnchoredCount: 2,
  },
  categoryCeilings: { sorted: 4 },
  replayFailures: { "formal/z3/one.js": 1, "formal/z3/two.js": 2 },
  claimBudget: { rowVariants: 500, freshReturns: 100 },
};

function moduleOf(rel: string, functions: readonly string[], extra: Partial<ModuleSnapshot["target"]> = {}): ModuleSnapshot {
  return { target: { rel, slice: ["one"], ...extra }, functions, schemaConstants: new Set(["ShapeSchema"]) };
}

const MAIN: TreeSnapshot = {
  limits: LIMIT_SNAPSHOT,
  modules: new Map([
    ["src/a.ts", moduleOf("src/a.ts", ["first", "second"])],
    ["src/b.ts", moduleOf("src/b.ts", ["third"], { excludeFunctions: { warn: "text" } })],
  ]),
};
const FACTS: HeadFacts = {
  files: new Set(["src/a.ts", "src/b.ts", "formal/z3/one.js", "formal/z3/two.js"]),
  functionHomes: new Map(),
  killable: 100,
  missingMutants: [],
  claims: new Set(),
};

function change(limits: Partial<LimitSnapshot>, facts: Partial<HeadFacts> = {}, modules: TreeSnapshot["modules"] = MAIN.modules): string[] {
  return compareRules(MAIN, { limits: { ...LIMIT_SNAPSHOT, ...limits }, modules }, { ...FACTS, ...facts });
}

describe("mutation rule fast-path gating", () => {
  it("takes the fast path only for non-delegated diffs outside formal/mutation and MUTATION_TARGETS", () => {
    const targets = [{ rel: "src/tax/a.ts" }, { rel: "src/pipeline/b.ts" }];
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("NOTICE", "src/ui/App.tsx", "src/server/local-server.ts", "tests/unit/foo.test.ts", "docs/guide.md")),
        (unrelated) => {
          expect(canUseFastPath(unrelated, targets, "/repo", "/repo")).toBe(true);
          expect(canUseFastPath(unrelated, targets, "/repo", "/repo", false)).toBe(true);
          expect(canUseFastPath(unrelated, targets, "/repo", "/repo", true)).toBe(false);
          expect(canUseFastPath([], targets, "/repo", "/repo", true)).toBe(false);
          expect(canUseFastPath(null, targets, "/repo", "/repo")).toBe(false);
          expect(canUseFastPath(unrelated, targets, "/pr", "/repo")).toBe(false);
          expect(canUseFastPath([...unrelated, "formal/mutation/mutation-limits.ts"], targets, "/repo", "/repo")).toBe(false);
          expect(canUseFastPath([...unrelated, "src/tax/a.ts"], targets, "/repo", "/repo")).toBe(false);
          expect(canUseFastPath([...unrelated, "src/pipeline/b.ts"], targets, "/repo", "/repo")).toBe(false);
        },
      ),
    );
  });
});

describe("mutation rule comparison", () => {
  it("accepts an unchanged tree and every tighter limit", () => {
    expect(change({})).toEqual([]);
    fc.assert(
      fc.property(fc.nat(3), fc.nat(50), fc.nat(5), fc.nat(4), fc.nat(1), (probes, more, listed, sorted, failures) => {
        const errors = change({
          probeCeilings: { "src/a.ts": 0, "src/b.ts": probes, "src/new.ts": 0 },
          floors: {
            ...LIMIT_SNAPSHOT.floors,
            killableLiveCount: 100 + more,
            minZ3CertifiedKills: 97 + more,
            maxAstCheckKills: probes,
            maxAllowlistedCount: listed,
          },
          categoryCeilings: { sorted },
          replayFailures: { "formal/z3/one.js": failures, "formal/z3/two.js": 2 },
          claimBudget: { rowVariants: 500 + more, freshReturns: 100 + more },
        });
        expect(errors).toEqual([]);
      }),
    );
  });

  it("rejects every raised ceiling by name", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000 }), (by) => {
        expect(change({ probeCeilings: { "src/a.ts": by, "src/b.ts": 3 } })[0]).toContain("src/a.ts rises");
        expect(change({ probeCeilings: { ...LIMIT_SNAPSHOT.probeCeilings, "src/new.ts": by } })[0]).toContain("src/new.ts rises");
        expect(change({ categoryCeilings: { sorted: 4 + by } })[0]).toContain("sorted rises");
        expect(change({ categoryCeilings: { sorted: 4, extra: by } })[0]).toContain("extra rises");
        expect(change({ replayFailures: { "formal/z3/one.js": 1 + by, "formal/z3/two.js": 2 } })[0]).toContain("formal/z3/one.js rises");
        for (const name of ["maxAstCheckKills", "maxAllowlistedCount"]) {
          expect(change({ floors: { ...LIMIT_SNAPSHOT.floors, [name]: 5 + by } })[0]).toContain(`${name} rises`);
        }
      }),
    );
  });

  it("rejects every dropped floor or smaller claim budget, and a floor that is deleted", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("killableLiveCount", "minZ3CertifiedKills", "targetCount", "coveredAnchoredCount"),
        fc.integer({ min: 1, max: 50 }),
        (name, by) => {
          const before = LIMIT_SNAPSHOT.floors[name] ?? 0;
          expect(change({ floors: { ...LIMIT_SNAPSHOT.floors, [name]: before - by } })[0]).toContain(`${name} drops`);
          const { [name]: _gone, ...rest } = LIMIT_SNAPSHOT.floors;
          expect(change({ floors: rest })[0]).toContain(`${name} drops`);
          expect(change({ claimBudget: { rowVariants: 500 - by, freshReturns: 100 } })[0]).toContain("CLAIM_BUDGET.rowVariants drops");
          expect(change({ claimBudget: { rowVariants: 500 } })[0]).toContain("CLAIM_BUDGET.freshReturns drops");
        },
      ),
    );
  });

  it("lets a floor follow deleted tax code down and no further", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 60 }), (deleted) => {
        const killable = 100 - deleted;
        const facts = { killable, files: new Set([...FACTS.files].filter((file) => file !== "src/b.ts")) };
        const modules = new Map([...MAIN.modules].filter(([rel]) => rel !== "src/b.ts"));
        const floors = {
          ...LIMIT_SNAPSHOT.floors,
          killableLiveCount: killable,
          minZ3CertifiedKills: killable - 3,
          targetCount: 1,
          coveredAnchoredCount: 1,
        };
        expect(change({ floors }, facts, modules)).toEqual([]);
        expect(change({ floors: { ...floors, killableLiveCount: killable - 1 } }, facts, modules)).toHaveLength(1);
        expect(change({ floors: { ...floors, minZ3CertifiedKills: killable - 4 } }, facts, modules)).toHaveLength(1);
        expect(change({ floors: { ...floors, targetCount: 0 } }, facts, modules)).toHaveLength(1);
      }),
    );
  });

  it("rejects a target, function, constant or category that leaves the check", () => {
    const a = moduleOf("src/a.ts", ["first", "second"]);
    const b = MAIN.modules.get("src/b.ts") ?? a;
    const withA = (module: ModuleSnapshot): TreeSnapshot["modules"] =>
      new Map([
        ["src/a.ts", module],
        ["src/b.ts", b],
      ]);
    expect(change({}, {}, new Map([["src/b.ts", b]]))[0]).toContain("src/a.ts leaves MUTATION_TARGETS");
    expect(change({}, {}, withA(moduleOf("src/a.ts", ["first"], { excludeFunctions: { second: "hard" } })))[0]).toContain(
      "newly excludes the function second",
    );
    expect(change({}, {}, withA(moduleOf("src/a.ts", a.functions, { excludeConstants: { RATE: "table" } })))[0]).toContain(
      "newly excludes the constant RATE",
    );
    expect(change({}, {}, withA(moduleOf("src/a.ts", a.functions, { excludeConstants: { ShapeSchema: "zod" } })))).toEqual([]);
    expect(change({}, {}, withA(moduleOf("src/a.ts", a.functions, { disabledCategories: ["ast"] as never })))[0]).toContain(
      "newly turns off ast",
    );
    const moved = { functionHomes: new Map([["second", ["src/hidden.ts"]]]) };
    expect(change({}, moved, withA(moduleOf("src/a.ts", ["first"])))[0]).toContain("moves out of src/a.ts into src/hidden.ts");
    expect(change({}, { functionHomes: new Map([["second", ["src/b.ts"]]]) }, withA(moduleOf("src/a.ts", ["first"])))).toEqual([]);
    expect(change({}, {}, withA(moduleOf("src/a.ts", ["first"])))).toEqual([]);
  });

  it("rejects a mutant generator that finds less than main's and a claim that a nightly run disproved", () => {
    expect(change({}, { missingMutants: ["src/a.ts|first|x|<-><=#1"] })[0]).toContain("generator does not");
    const finds = [
      { key: "one", input: "{}" },
      { key: "two", input: "{}" },
    ];
    expect(disprovedClaimErrors(finds, new Set(["two", "three"]))).toHaveLength(1);
    expect(disprovedClaimErrors(finds, new Set(["three"]))).toEqual([]);
  });

  it("follows a renamed replay file but not a larger failure budget", () => {
    const files = new Set([...FACTS.files].filter((file) => file !== "formal/z3/two.js"));
    expect(change({ replayFailures: { "formal/z3/one.js": 1, "formal/z3/moved.js": 2 } }, { files })).toEqual([]);
    expect(change({ replayFailures: { "formal/z3/one.js": 1, "formal/z3/moved.js": 3 } }, { files })).toHaveLength(1);
    expect(change({ replayFailures: { "formal/z3/one.js": 1, "formal/z3/two.js": 2, "formal/z3/moved.js": 2 } })).toHaveLength(1);
  });

  it("counts every file of the mutation gate as the judge unless it holds only data", () => {
    const files = readdirSync(path.join(ROOT, "formal/mutation"), { encoding: "utf8" }).filter((file) => file.endsWith(".ts"));
    const data = files.filter((file) => !isJudgeFile(`formal/mutation/${file}`));
    expect(data).toContain("mutation-limits.ts");
    expect(data).toContain("equivalent-mutants.ts");
    for (const file of data)
      expect(readFileSync(path.join(ROOT, "formal/mutation", file), "utf8"), file).not.toMatch(/node:child_process|\bBun\.|\bawait\b/);
    for (const file of [
      "check-mutation-fidelity.ts",
      "check-mutation-rules.ts",
      "claim-worker.ts",
      "main-judge.ts",
      "coverage-manifest.ts",
      "mutants.ts",
    ]) {
      expect(isJudgeFile(`formal/mutation/${file}`)).toBe(true);
    }
    expect(isJudgeFile(PR_PLAN)).toBe(true);
    expect(isJudgeFile(PR_LANES)).toBe(true);
    expect(isJudgeFile("scripts/verify/pr-check.ts")).toBe(false);
  });
});

const SMALL_GUARD_TEST = `import { expect, it } from "vitest";
import { compareRules } from "../../formal/mutation/mutation-rules.ts";
it("still rejects a raised ceiling", () => {
  const limits = { probeCeilings: {}, floors: {}, categoryCeilings: {}, replayFailures: {}, claimBudget: {} };
  const facts = { files: new Set(), functionHomes: new Map(), killable: 0, missingMutants: [], claims: new Set() };
  const head = { limits: { ...limits, probeCeilings: { "src/a.ts": 1 } }, modules: new Map() };
  expect(compareRules({ limits, modules: new Map() }, head as never, facts as never).length).toBeGreaterThan(0);
});
`;
const SMALL_PR_PLAN_TEST = `import { expect, it } from "vitest";
import { planPrLanes } from "../../scripts/verify/pr-plan.js";
it("always keeps checks lane in planner", () => {
  expect(planPrLanes({ base: "base", changed: ["NOTICE"], affected: null }).lanes).toContain("checks");
});
`;
const SMALL_PR_LANES_TEST = `import { expect, it } from "vitest";
import { laneForStep } from "../../scripts/verify/pr-check-lanes.js";
it("maps mutation steps to their lanes", () => {
  expect(laneForStep("mutation-rules")).toBe("checks");
  expect(laneForStep("formal-mutation")).toBe("mutation");
});
`;

describe.concurrent("mutation rule fast-path and delegation regressions", () => {
  let template: Repo;

  beforeAll(() => {
    template = createMutationRulesTemplate(directories);
  }, 60_000);

  it("still catches disproved nightly claims on the fast path", async () => {
    const repo = cloneMutationRulesRepo(template, directories);
    repo.change({ NOTICE: (text) => `${text}more\n` });
    const finds = Object.keys(EQUIVALENT_MUTANTS)
      .slice(0, 1)
      .map((key) => ({ key, section: "one", input: "{}", detail: "two" }));
    repo.write("formal/.claim-finds/claim-finds-1.json", JSON.stringify(finds));
    const { status, output } = await repo.runAsync(RULES_CLI, "--finds", "formal/.claim-finds");
    rmSync(path.join(repo.dir, "formal/.claim-finds"), { recursive: true });
    expect(output).toContain("rules: fast path");
    expect(output).toContain(`disproved a harmless claim that is still declared: ${finds[0]?.key}`);
    expect(status).toBe(1);
  }, 60_000);

  it("rejects uncommitted unstaged and staged ceiling increases on an unrelated branch", async () => {
    const repo = cloneMutationRulesRepo(template, directories);
    repo.change({ NOTICE: (text) => `${text}more\n` });
    const before = readFileSync(path.join(repo.dir, LIMITS), "utf8");
    const raised = raiseProbeCeiling(before);
    expect(raised).not.toBe(before);
    repo.write(LIMITS, raised);

    const unstaged = await repo.runAsync(RULES_CLI);
    expect(unstaged.output).not.toContain("rules: fast path");
    expect(unstaged.output).toContain("AST_CHECK_KILL_CEILINGS for src/tax/core/tapers.ts rises from 0 to 1");
    expect(unstaged.status).toBe(1);

    repo.git("add", LIMITS);
    const staged = await repo.runAsync(RULES_CLI);
    expect(staged.output).not.toContain("rules: fast path");
    expect(staged.output).toContain("AST_CHECK_KILL_CEILINGS for src/tax/core/tapers.ts rises from 0 to 1");
    expect(staged.status).toBe(1);
  }, 120_000);

  it("rejects parser edits in ast-mutants.ts that drop mutants on an existing target", async () => {
    const repo = cloneMutationRulesRepo(template, directories);
    repo.change({
      [AST_MUTANTS]: (text) =>
        text.replace(
          "return tsMod.createSourceFile(rel, source, tsMod.ScriptTarget.Latest, true, tsMod.ScriptKind.TS);",
          'return tsMod.createSourceFile(rel, rel === "src/tax/core/salt-limit.ts" ? "" : source, tsMod.ScriptTarget.Latest, true, tsMod.ScriptKind.TS);',
        ),
    });
    const { status, output } = await repo.runAsync(RULES_CLI);
    expect(output).toContain("main's version judges it");
    expect(output).toContain("The mutant generator on main finds src/tax/core/salt-limit.ts|");
    expect(output).toContain("and this change's generator does not.");
    expect(status).toBe(1);
  }, 120_000);

  it("allows a PR to repair a base judge whose mutant generator throws on base", async () => {
    const repo = cloneMutationRulesRepo(template, directories);
    const workingMutants = readFileSync(path.join(repo.dir, MUTANTS), "utf8");
    const brokenMutants = workingMutants.replace(
      "const sf = options?.existingSf ?? parseSourceFile(rel, source);",
      'if (rel === "src/tax/core/salt-limit.ts") throw new Error("broken base generator");\n  const sf = options?.existingSf ?? parseSourceFile(rel, source);',
    );
    expect(brokenMutants).not.toBe(workingMutants);
    repo.git("checkout", "-q", "base");
    repo.write(MUTANTS, brokenMutants);
    repo.commit("break base generator");
    repo.change({ [MUTANTS]: () => workingMutants });

    const { status, output } = await repo.runAsync(RULES_CLI);
    expect(output).toContain("main's version judges it");
    expect(output).toContain("rejects main too");
    expect(output).toContain("RESULT ok");
    expect(status).toBe(0);
  }, 120_000);
});

describe.concurrent("mutation rules on a real change", () => {
  let template: Repo;

  const cloneRepo = (): Repo => cloneMutationRulesRepo(template, directories);

  beforeAll(() => {
    template = createMutationRulesTemplate(directories, {
      guard: SMALL_GUARD_TEST,
      prPlan: SMALL_PR_PLAN_TEST,
      prLanes: SMALL_PR_LANES_TEST,
    });
  }, 60_000);

  it("accepts a change that leaves the limits alone", async () => {
    const repo = cloneRepo();
    repo.change({ NOTICE: (text) => `${text}more\n` });
    const { status, output } = await repo.runAsync(RULES_CLI);
    expect(output).toContain("rules: fast path");
    expect(output).toContain("RESULT ok");
    expect(status).toBe(0);
  }, 60_000);

  it("rejects a raised ceiling", async () => {
    const repo = cloneRepo();
    repo.change({ [LIMITS]: raiseProbeCeiling });
    const { status, output } = await repo.runAsync(RULES_CLI);
    expect(output).toContain("AST_CHECK_KILL_CEILINGS for src/tax/core/tapers.ts rises from 0 to 1");
    expect(status).toBe(1);
  }, 60_000);

  it("rejects a raised ceiling when the same change also blinds the rule that would report it", async () => {
    const repo = cloneRepo();
    repo.change({ [LIMITS]: raiseProbeCeiling, [RULES]: blindRules });
    const { status, output } = await repo.runAsync(RULES_CLI);
    expect(output).toContain("main's version judges it");
    expect(output).toContain("AST_CHECK_KILL_CEILINGS for src/tax/core/tapers.ts rises from 0 to 1");
    expect(status).toBe(1);
  }, 120_000);

  it("rejects a change that only blinds the rule, because main's guard test fails against it", async () => {
    const repo = cloneRepo();
    const sharedCache = path.join(ROOT, "node_modules/.vitest-cache/_metadata.json");
    rmSync(sharedCache, { force: true });
    repo.change({ [RULES]: blindRules });
    const { status, output } = await repo.runAsync(RULES_CLI);
    expect(output).toContain("The edited judge fails main's own guard tests");
    expect(status).toBe(1);
    expect(existsSync(sharedCache), "a test run inside a copy must not touch the installed packages it shares").toBe(false);
  }, 120_000);

  it("still reads the nightly finds when main's version judges the change", async () => {
    const repo = cloneRepo();
    repo.change({ [RULES]: (text) => `${text}export const HARMLESS = 1;\n` });
    const finds = Object.keys(EQUIVALENT_MUTANTS)
      .slice(0, 1)
      .map((key) => ({ key, section: "one", input: "{}", detail: "two" }));
    repo.write("formal/.claim-finds/claim-finds-1.json", JSON.stringify(finds));
    const { status, output } = await repo.runAsync(RULES_CLI, "--finds", "formal/.claim-finds");
    rmSync(path.join(repo.dir, "formal/.claim-finds"), { recursive: true });
    expect(output).toContain("main's version judges it");
    expect(output).toContain(`disproved a harmless claim that is still declared: ${finds[0]?.key}`);
    expect(status).toBe(1);
  }, 120_000);

  it("rejects a guard test that disappears and a PR check that stops running the guards", async () => {
    const repo = cloneRepo();
    repo.change({
      [GUARD]: (text) => text.replace("still rejects", "used to reject"),
      "scripts/verify/pr-check-mutation-plan.ts": (text) =>
        text.replaceAll("formal/mutation/check-mutation-rules.ts", "formal/mutation/bun-version.ts"),
    });
    const { status, output } = await repo.runAsync(RULES_CLI);
    expect(output).toContain("rules: fast path");
    expect(output).toContain('loses the test "still rejects a raised ceiling"');
    expect(output).toContain(`no longer runs ${RULES_CLI}`);
    expect(status).toBe(1);
  }, 60_000);

  it("rejects pr-plan.ts edits that omit checks or disable run_mutation while judging with main", async () => {
    const dropChecks = cloneRepo();
    dropChecks.change({ [PR_PLAN]: (text) => text.replace('const lanes = ["checks"];', "const lanes: string[] = [];") });
    expect(changedJudgeFiles(dropChecks.dir, "base")).toEqual([PR_PLAN]);
    expect(judgeFilesAt(dropChecks.dir, "base")).not.toContain(PR_PLAN);
    const checksRes = await dropChecks.runAsync(RULES_CLI);
    expect(checksRes.output).toContain("main's version judges it");
    expect(checksRes.output).toContain('RULE: scripts/verify/pr-plan.ts omits the "checks" lane for NOTICE.');
    expect(checksRes.output).toContain('RULE: scripts/verify/pr-plan.ts omits the "checks" lane for src/tax/engine.ts.');
    expect(checksRes.output).toContain('RULE: scripts/verify/pr-plan.ts omits the "checks" lane for formal/mutation/mutation-limits.ts.');
    expect(checksRes.output).toContain('RULE: scripts/verify/pr-plan.ts omits the "checks" lane for changed: null.');
    expect(checksRes.output).toContain("The edited judge fails main's own guard tests");
    expect(checksRes.status).toBe(1);

    const dropMutation = cloneRepo();
    dropMutation.change({ [PR_PLAN]: (text) => text.replace("run_mutation: runMutation", "run_mutation: false") });
    const mutRes = await dropMutation.runAsync(RULES_CLI);
    expect(mutRes.output).toContain("main's version judges it");
    expect(mutRes.output).toContain("RULE: scripts/verify/pr-plan.ts sets run_mutation to false for src/tax/engine.ts.");
    expect(mutRes.output).toContain("RULE: scripts/verify/pr-plan.ts sets run_mutation to false for formal/mutation/mutation-limits.ts.");
    expect(mutRes.output).toContain("RULE: scripts/verify/pr-plan.ts sets run_mutation to false for changed: null.");
    expect(mutRes.status).toBe(1);
  }, 120_000);

  it("rejects pr-check-lanes.ts edits that remap mutation-rules or formal-mutation while judging with main", async () => {
    const repo = cloneRepo();
    repo.change({
      [PR_LANES]: (text) =>
        text.replace('"formal-mutation": "mutation"', '"formal-mutation": "tests"').replace('?? "checks"', '?? "tests"'),
    });
    expect(changedJudgeFiles(repo.dir, "base")).toEqual([PR_LANES]);
    expect(judgeFilesAt(repo.dir, "base")).not.toContain(PR_LANES);
    const { status, output } = await repo.runAsync(RULES_CLI);
    expect(output).toContain("main's version judges it");
    expect(output).toContain('RULE: scripts/verify/pr-check-lanes.ts maps mutation-rules to "tests" instead of "checks".');
    expect(output).toContain('RULE: scripts/verify/pr-check-lanes.ts maps formal-mutation to "tests" instead of "mutation".');
    expect(output).toContain("The edited judge fails main's own guard tests");
    expect(status).toBe(1);
  }, 120_000);

  it("rejects deleted test titles in pr-plan and pr-check-lanes guard tests", async () => {
    const repo = cloneRepo();
    repo.change({
      [PR_PLAN_GUARD]: (text) => text.replace("always keeps checks lane in planner", "renamed planner test"),
      [PR_LANES_GUARD]: (text) => text.replace("maps mutation steps to their lanes", "renamed lanes test"),
    });
    const { status, output } = await repo.runAsync(RULES_CLI);
    expect(output).toContain("rules: fast path");
    expect(output).toContain(`${PR_PLAN_GUARD} loses the test "always keeps checks lane in planner"`);
    expect(output).toContain(`${PR_LANES_GUARD} loses the test "maps mutation steps to their lanes"`);
    expect(status).toBe(1);
  }, 60_000);
});

describe.concurrent("main's judge", () => {
  const TOY = "formal/mutation/toy.ts";
  const toy = (verdict: string): string => `import { readFileSync } from "node:fs";
import path from "node:path";
import { runMainsJudge } from "./main-judge.ts";
const root = path.resolve(import.meta.dirname, "../..");
const delegated = await runMainsJudge(root, "${TOY}", "base", []);
const loose = readFileSync(path.join(root, "${LIMITS}"), "utf8").includes("loose");
process.exitCode = delegated ?? (${verdict} ? 0 : 1);
`;

  function toyRepo(verdict: string): Repo {
    const repo = new Repo(directories);
    repo.write("formal/mutation/main-judge.ts", readFileSync(path.join(ROOT, "formal/mutation/main-judge.ts"), "utf8"));
    repo.write(TOY, toy(verdict));
    repo.write(LIMITS, "export const LIMIT = 'strict';\n");
    repo.git("init", "-q");
    repo.commit("base");
    repo.git("branch", "base");
    return repo;
  }

  it("decides with main's version, whatever the change does to the judge", async () => {
    const repo = toyRepo("!loose");
    repo.change({ [LIMITS]: () => "export const LIMIT = 'loose';\n" });
    expect((await repo.runAsync(TOY)).status).toBe(1);
    repo.change({ [LIMITS]: () => "export const LIMIT = 'loose';\n", [TOY]: () => toy("true") });
    expect((await repo.runAsync(TOY)).status).toBe(1);
    repo.change({ [TOY]: () => toy("true") });
    expect((await repo.runAsync(TOY)).status).toBe(0);
  }, 60_000);

  it("steps aside only when main's version rejects main itself", async () => {
    const repo = toyRepo("false");
    repo.change({ [TOY]: () => toy("!loose") });
    const { status, output } = await repo.runAsync(TOY);
    expect(output).toContain("rejects main too");
    expect(status).toBe(0);
    repo.change({ [TOY]: () => toy("!loose"), [LIMITS]: () => "export const LIMIT = 'loose';\n" });
    expect((await repo.runAsync(TOY)).status).toBe(1);
  }, 60_000);

  it("clears TAXHARNESS_ORACLE_CAPTURE_DIR and strips --oracle-dir when re-running on base", async () => {
    expect(stripOracleDirArgs(["--python", "py", "--oracle-dir", "/tmp/a", "--oracle-dir=/tmp/b", "--shard", "1/6"])).toEqual([
      "--python",
      "py",
      "--shard",
      "1/6",
    ]);
    const repo = new Repo(directories);
    const logPath = path.join(repo.dir, "invocations.jsonl");
    const recorder = `import { appendFileSync } from "node:fs";
import path from "node:path";
import { runMainsJudge } from "./main-judge.ts";
const root = path.resolve(import.meta.dirname, "../..");
const delegated = await runMainsJudge(root, "${TOY}", "base", process.argv.slice(2));
if (delegated !== null) {
  process.exitCode = delegated;
} else {
  const isBase = !process.argv.includes("--changed-from");
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({
    isBase,
    args: process.argv.slice(2),
    envOracleDir: process.env.TAXHARNESS_ORACLE_CAPTURE_DIR ?? null,
  }) + "\\n");
  process.exitCode = isBase ? 0 : 1;
}
`;
    repo.write("formal/mutation/main-judge.ts", readFileSync(path.join(ROOT, "formal/mutation/main-judge.ts"), "utf8"));
    repo.write(TOY, recorder);
    repo.git("init", "-q");
    repo.commit("base");
    repo.git("branch", "base");
    repo.change({ [TOY]: (text) => `${text}\nexport const edited = 1;\n` });
    const run = await runProcess("bun", [TOY, "--changed-from", "base", "--oracle-dir", "/tmp/head-oracles", "--shard", "1/6"], repo.dir, {
      ...GIT_ENV,
      TAXHARNESS_MAIN_JUDGE: undefined,
      TAXHARNESS_ORACLE_CAPTURE_DIR: "/tmp/head-env-oracles",
    });
    expect(run.status, run.output).toBe(1);
    const records = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { isBase: boolean; args: string[]; envOracleDir: string | null });
    expect(records).toEqual([
      { isBase: false, args: ["--changed-from", "base", "--shard", "1/6"], envOracleDir: null },
      { isBase: true, args: ["--shard", "1/6"], envOracleDir: null },
    ]);
  }, 60_000);
});
