import { readFileSync, rmSync } from "node:fs";
import path from "node:path";
import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { EQUIVALENT_MUTANTS } from "../../formal/mutation/equivalent-mutants.ts";
import { canUseFastPath } from "../../formal/mutation/mutation-rules.ts";
import {
  cleanupDirectories,
  cloneMutationRulesRepo,
  createMutationRulesTemplate,
  LIMITS,
  type Repo,
  RULES_CLI,
  raiseProbeCeiling,
} from "../helpers/mutation-rules-harness.ts";

const AST_MUTANTS = "formal/mutation/ast-mutants.ts";
const MUTANTS = "formal/mutation/mutants.ts";
const directories: string[] = [];

afterAll(() => {
  cleanupDirectories(directories);
});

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
