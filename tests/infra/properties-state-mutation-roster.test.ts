import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { isJudgeFile } from "../../formal/mutation/main-judge.ts";
import { evaluateStateRoster, STATE_PENDING_CEILING_RELS } from "../../formal/mutation/manifest-allowlist.ts";
import { MUTATION_TARGETS } from "../../formal/mutation/mutants.ts";
import { GRADUATED_STATE_TARGETS, STATE_PENDING_ANCHORS } from "../../formal/mutation/state-mutation-roster.ts";
import { buildReverseTaxImportGraph, selectTargetsForChangedFiles } from "../../formal/mutation/target-selection.ts";
import { evaluateZ3TargetManifest } from "../../formal/mutation/z3-manifest-check.ts";

const ROOT = process.cwd();
const PART_YEAR = "src/tax/states/part-year-methods.ts";
const APPORTIONMENT = "src/tax/states/apportionment.ts";
const DEDUPE = "src/pipeline/dedupe.ts";
const OSTC = ["ostc-drafts", "ostc-eligibility", "ostc-income-share", "other-state-tax-credit"].map((name) => `src/tax/states/${name}.ts`);
const SHARED = ["apportionment-ratio", "brackets", "move-dates", "muni-interest", "ptet-out-of-state", "ptet-settlement"].map(
  (name) => `src/tax/states/${name}.ts`,
);
const graduated = new Set(GRADUATED_STATE_TARGETS.map((target) => target.rel));
const workspaces: string[] = [];

afterEach(() => {
  for (const dir of workspaces.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function stateAnchorFiles(): string[] {
  const snippet =
    "import json,sys; sys.path.insert(0,'formal/z3'); from coverage_ratchet import state_anchors; print(json.dumps(sorted(state_anchors())))";
  const out = execFileSync("python3", ["-S", "-c", snippet], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
  });
  return JSON.parse(out) as string[];
}

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), "taxharness-state-roster-"));
  workspaces.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

const stateFile = fc.stringMatching(/^[a-z]{3,8}$/).map((name) => `src/tax/states/${name}-kernel.ts`);
const rosterSplit = fc
  .uniqueArray(stateFile, { minLength: 2, maxLength: 8 })
  .chain((files) =>
    fc.integer({ min: 1, max: files.length - 1 }).map((cut) => ({ files, graduated: files.slice(0, cut), pending: files.slice(cut) })),
  );
const asTargets = (rels: readonly string[]) => rels.map((rel) => ({ rel, slice: [] }));

describe("state mutation roster", () => {
  it("accounts for every state_anchors() file exactly once", () => {
    expect(evaluateStateRoster(stateAnchorFiles())).toEqual([]);
    expect(STATE_PENDING_ANCHORS).toEqual([]);
    expect(GRADUATED_STATE_TARGETS.map(({ rel }) => rel).sort()).toEqual(stateAnchorFiles());
    for (const rel of graduated) {
      expect(MUTATION_TARGETS.map((target) => target.rel)).toContain(rel);
      expect(STATE_PENDING_ANCHORS).not.toContain(rel);
    }
    expect(STATE_PENDING_CEILING_RELS.size).toBe(0);
  });

  it("rejects adding any file to STATE_PENDING_ANCHORS under the empty ceiling", () => {
    fc.assert(
      fc.property(stateFile, (extra) => {
        expect(evaluateStateRoster([extra], asTargets([]), [extra])).toContain(
          `${extra} may not join STATE_PENDING_ANCHORS; newly anchored state files require mutation coverage`,
        );
      }),
    );
    for (const rel of [...OSTC, ...SHARED]) {
      expect(evaluateStateRoster(stateAnchorFiles(), MUTATION_TARGETS, [rel])).toContain(
        `${rel} may not join STATE_PENDING_ANCHORS; newly anchored state files require mutation coverage`,
      );
    }
  });

  it("accepts any exact split between graduated and pending files", () => {
    fc.assert(
      fc.property(rosterSplit, ({ files, graduated, pending }) => {
        expect(evaluateStateRoster(files, asTargets(graduated), pending, new Set(pending))).toEqual([]);
      }),
    );
  });

  it("rejects a split that drops, repeats, regrows or invents a state file", () => {
    fc.assert(
      fc.property(rosterSplit, stateFile, ({ files, graduated, pending }, extra) => {
        fc.pre(!files.includes(extra));
        const targets = asTargets(graduated);
        const ceiling = new Set(pending);
        const first = pending[0] ?? "";
        const check = (anchored: string[], listed: string[], targeted = targets) =>
          evaluateStateRoster(anchored, targeted, listed, ceiling);
        expect(check(files, pending.slice(1))).not.toEqual([]);
        expect(check(files, [...pending, first])).not.toEqual([]);
        expect(check([...files, extra], [...pending, extra])).not.toEqual([]);
        expect(check(files, [...pending, graduated[0] ?? ""])).not.toEqual([]);
        expect(
          check(
            files.filter((rel) => rel !== first),
            pending,
          ),
        ).not.toEqual([]);
        expect(check(files, pending, asTargets([...graduated, extra]))).not.toEqual([]);
      }),
    );
  });

  it("is data that a graduation can edit, while its ceiling stays with the judge", () => {
    expect(isJudgeFile("formal/mutation/state-mutation-roster.ts")).toBe(false);
    expect(isJudgeFile("formal/mutation/manifest-allowlist.ts")).toBe(true);
  });
});

describe("state targets in diff scoping", () => {
  const select = (changed: string[]) =>
    selectTargetsForChangedFiles(changed, MUTATION_TARGETS, buildReverseTaxImportGraph(ROOT)).targets.map((target) => target.rel);

  it("selects the state target for its own source and for runtime dependencies", () => {
    expect(select([PART_YEAR])).toEqual([PART_YEAR]);
    expect(select(["src/tax/states/brackets.ts"])).toContain(PART_YEAR);
    expect(select(["src/tax/core/money.ts"])).toContain(PART_YEAR);
  });

  it("selects every OSTC kernel that a changed OSTC kernel can affect", () => {
    const credit = "src/tax/states/other-state-tax-credit.ts";
    for (const rel of OSTC.filter((file) => file !== "src/tax/states/ostc-drafts.ts")) {
      expect(new Set(select([rel]))).toEqual(new Set([rel, credit, APPORTIONMENT, DEDUPE]));
    }
    expect(new Set(select(["src/tax/states/ostc-drafts.ts"]))).toEqual(new Set(["src/tax/states/ostc-drafts.ts", APPORTIONMENT, DEDUPE]));
  });

  it("follows shared kernels into apportionment and credit worksheets", () => {
    const graph = buildReverseTaxImportGraph(ROOT);
    for (const rel of SHARED) {
      const selected = selectTargetsForChangedFiles([rel], MUTATION_TARGETS, graph).targets.map((target) => target.rel);
      expect(selected).toContain(rel);
      if (rel.endsWith("/ptet-out-of-state.ts")) expect(selected).toContain("src/tax/states/ptet-settlement.ts");
      if (rel.endsWith("/apportionment-ratio.ts") || rel.includes("/ptet-")) {
        expect(selected).toContain("src/tax/states/ostc-income-share.ts");
        expect(selected).toContain("src/tax/states/other-state-tax-credit.ts");
      }
      if (rel.endsWith("/brackets.ts") || rel.includes("/ptet-")) expect(selected).toContain(PART_YEAR);
      if (rel.endsWith("/move-dates.ts")) expect(new Set(selected)).toEqual(new Set([rel, APPORTIONMENT, DEDUPE]));
      if (rel.endsWith("/muni-interest.ts")) expect(selected).toEqual([rel]);
    }
  });

  it("includes Treasury dividends when either of the underlying shared worksheets changes", () => {
    const graph = buildReverseTaxImportGraph(ROOT);
    for (const rel of ["src/tax/states/itemized-deductions.ts", "src/tax/states/community-property.ts"]) {
      const selected = selectTargetsForChangedFiles([rel], MUTATION_TARGETS, graph).targets.map((target) => target.rel);
      expect(selected).toEqual(
        expect.arrayContaining([rel, PART_YEAR, "src/tax/states/brackets.ts", "src/tax/states/treasury-dividends.ts"]),
      );
    }
  });

  it("adds only graduated state targets and affected pipeline dedupe when state files are followed", () => {
    for (const changed of ["src/tax/states/brackets.ts", "src/tax/core/money.ts", "src/tax/form-8815.ts"]) {
      const without = selectTargetsForChangedFiles([changed], MUTATION_TARGETS, buildReverseTaxImportGraph(ROOT, []));
      const expected = new Set([...without.targets.map((target) => target.rel), ...select([changed]).filter((rel) => graduated.has(rel))]);
      if (changed === "src/tax/states/brackets.ts") expected.add(DEDUPE);
      expect(new Set(select([changed]))).toEqual(expected);
    }
  });

  it("follows a graduated state module through its imports only", () => {
    const root = repo({
      "src/tax/states/kernel.ts": 'import { a } from "./helper.js";\nexport const k = a;\n',
      "src/tax/states/helper.ts": 'import { b } from "../base.js";\nexport const a = b;\n',
      "src/tax/states/unrelated.ts": "export const u = 1;\n",
      "src/tax/base.ts": "export const b = 1;\n",
    });
    const target = { rel: "src/tax/states/kernel.ts", slice: [] };
    const graph = buildReverseTaxImportGraph(root, [target]);
    const picked = (changed: string) => selectTargetsForChangedFiles([changed], [target], graph).targets.length;
    expect(["src/tax/states/helper.ts", "src/tax/base.ts", "src/tax/states/unrelated.ts"].map(picked)).toEqual([1, 1, 0]);
  });
});

describe("state runner imports in the Z3 manifest", () => {
  const runner = "formal/z3/bun_sync_state_toy.js";
  const state = "src/tax/states/kernel.ts";
  const base = "src/tax/base.ts";
  const files = {
    [runner]: 'import { k } from "../../src/tax/states/kernel.ts";\nexport const run = () => k;\n',
    [state]: 'import { b } from "../base.ts";\nexport const k = b;\n',
    [base]: "export const b = 1;\n",
  };

  it("requires the federal dependencies of a graduated state module", () => {
    const omitted = (targets: string[], entry: [string, ...string[]]) =>
      evaluateZ3TargetManifest({
        repoRoot: repo(files),
        targets: asTargets(targets),
        manifest: { [runner]: entry },
        diskFiles: [runner],
      }).omittedRunnerTargets.map((row) => row.target);
    expect(omitted([state, base], [state])).toEqual([base]);
    expect(omitted([state, base], [base, state])).toEqual([]);
    expect(omitted([base], [base])).toEqual([]);
  });

  it("finds a target behind any number of pending state modules", async () => {
    await fc.assert(
      fc.property(fc.uniqueArray(stateFile, { minLength: 1, maxLength: 5 }), (pending) => {
        const chain = [runner, ...pending, base];
        const links = chain.map((rel, i) => {
          const next = chain[i + 1];
          const text = next ? `import { v } from "./${path.posix.relative(path.posix.dirname(rel), next)}";\n` : "const v = 1;\n";
          return [rel, `${text}export { v };\n`] as const;
        });
        const result = evaluateZ3TargetManifest({
          repoRoot: repo(Object.fromEntries(links)),
          targets: asTargets([base]),
          manifest: { [runner]: "none" },
          diskFiles: [runner],
        });
        expect(result.omittedRunnerTargets).toEqual([{ runner, target: base }]);
      }),
      { numRuns: 20 },
    );
  });
});
