import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { MUTATION_TARGETS, type MutationTarget } from "../../formal/mutation/mutants.ts";
import { buildReverseTaxImportGraph, selectTargetsForChangedFiles } from "../../formal/mutation/target-selection.ts";
import type { Z3TargetManifestEntry } from "../../formal/mutation/z3-target-manifest.ts";
import { seedRepoSelectingSources } from "../../scripts/verify/pr-check-mutation-plan.js";
import { type PrCheckPlan, type PrCheckStepPlan, planPrCheck } from "../../scripts/verify/pr-check-plan.js";
import { planPrLanes } from "../../scripts/verify/pr-plan.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const workspaces: string[] = [];

afterAll(() => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

function workspace(): string {
  const root = mkdtempSync(path.join(tmpdir(), "taxharness-mutation-props-"));
  workspaces.push(root);
  return root;
}

const INDEXED_PREFIXES = ["src/tax/", "src/pipeline/", "src/ai/native-pdf/"] as const;

function isIndexedPath(rel: string): boolean {
  return INDEXED_PREFIXES.some((prefix) => rel.startsWith(prefix));
}

function makeTarget(rel: string, slice = "form.value"): MutationTarget {
  return { rel, slice: [slice] };
}

function makeTargets(rels: readonly string[]): MutationTarget[] {
  return rels.map((rel, index) => makeTarget(rel, `form.field${index}`));
}

function step(plan: PrCheckPlan, name: string): PrCheckStepPlan {
  const found = plan.steps.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`missing step ${name}`);
  return found;
}

interface ImportEdge {
  importer: string;
  imported: string;
  statementStyle: number;
  specifierStyle: number;
}

interface GraphWorld {
  files: string[];
  edges: ImportEdge[];
}

function nodeRel(rng: SeededRng, index: number): string {
  const root = rng.pick(["src/tax/core", "src/pipeline", "src/ai/native-pdf"]);
  return `${root}/module_${index}_${rng.digits(3)}.ts`;
}

function generateGraphWorld(rng: SeededRng): GraphWorld {
  const count = rng.int(3, 10);
  const files = Array.from({ length: count }, (_, index) => nodeRel(rng, index));
  const edges: ImportEdge[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < files.length; i++) {
    for (let j = 0; j < files.length; j++) {
      if (i === j || !rng.bool(0.35)) continue;
      const key = `${i}:${j}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ importer: files[i]!, imported: files[j]!, statementStyle: rng.int(0, 8), specifierStyle: rng.int(0, 2) });
    }
  }
  return { files, edges };
}

function relativeSpecifier(importer: string, imported: string, style: number): string {
  let spec = path.posix.relative(path.posix.dirname(importer), imported);
  if (!spec.startsWith(".")) spec = `./${spec}`;
  if (style === 0) return spec.replace(/\.ts$/, ".js");
  if (style === 1) return spec;
  return spec.replace(/\.ts$/, "");
}

function isTypeOnlyStyle(style: number): boolean {
  return style === 1 || style === 3 || style === 6 || style === 7;
}

function importStatement(edge: ImportEdge, spec: string): string {
  switch (edge.statementStyle) {
    case 0:
      return `import { value } from "${spec}";`;
    case 1:
      return `import type { Shape } from "${spec}";`;
    case 2:
      return `export { value } from "${spec}";`;
    case 3:
      return `export type { Shape } from "${spec}";`;
    case 4:
      return `export * from "${spec}";`;
    case 5:
      return `import "${spec}";`;
    case 6:
      return `import { type Shape } from "${spec}";`;
    case 7:
      return `export { type Shape } from "${spec}";`;
    default:
      return `import { type Shape, value } from "${spec}";`;
  }
}

function writeGraphWorld(root: string, world: GraphWorld): void {
  const byImporter = new Map<string, ImportEdge[]>();
  for (const edge of world.edges) {
    const list = byImporter.get(edge.importer);
    if (list) list.push(edge);
    else byImporter.set(edge.importer, [edge]);
  }
  const redactionRel = "src/redaction/tax-ids.ts";
  for (const [index, rel] of world.files.entries()) {
    const statements = (byImporter.get(rel) ?? []).map((edge) =>
      importStatement(edge, relativeSpecifier(edge.importer, edge.imported, edge.specifierStyle)),
    );
    if (index === 0) {
      statements.push(`import { taxId } from "${relativeSpecifier(rel, redactionRel, 0)}";`);
    }
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), `${statements.join("\n")}\nexport const value = ${index};\n`);
  }
  const first = world.files[0]!;
  mkdirSync(path.dirname(path.join(root, redactionRel)), { recursive: true });
  writeFileSync(path.join(root, redactionRel), `export const taxId = "${relativeSpecifier(redactionRel, first, 1)}";\n`);
  const stateRel = "src/tax/states/nc.ts";
  mkdirSync(path.dirname(path.join(root, stateRel)), { recursive: true });
  writeFileSync(
    path.join(root, stateRel),
    `import { value } from "${relativeSpecifier(stateRel, first, 0)}";\nexport const state = value;\n`,
  );
}

function expectedReverseGraph(world: GraphWorld): Map<string, Set<string>> {
  const expected = new Map<string, Set<string>>();
  for (const edge of world.edges) {
    if (isTypeOnlyStyle(edge.statementStyle)) continue;
    if (!isIndexedPath(edge.imported) || !isIndexedPath(edge.importer)) continue;
    let dependents = expected.get(edge.imported);
    if (!dependents) {
      dependents = new Set<string>();
      expected.set(edge.imported, dependents);
    }
    dependents.add(edge.importer);
  }
  return expected;
}

function graphEntries(graph: ReadonlyMap<string, ReadonlySet<string>>): Array<[string, string[]]> {
  return [...graph.entries()]
    .map(([rel, dependents]): [string, string[]] => [rel, [...dependents].sort()])
    .sort(([a], [b]) => a.localeCompare(b));
}

describe("mutation target-selection properties", () => {
  it("builds the reverse import graph from generated import and re-export edges", () => {
    runProperty({
      name: "reverse import graph mirrors generated edges and ignores non-indexed roots",
      runs: 30,
      baseSeed: 0x1a2b_3c4d,
      generate: generateGraphWorld,
      check: (world) => {
        const root = workspace();
        writeGraphWorld(root, world);
        const observed = buildReverseTaxImportGraph(root);
        expect(graphEntries(observed)).toEqual(graphEntries(expectedReverseGraph(world)));
        expect([...observed.keys()].some((rel) => !isIndexedPath(rel))).toBe(false);
        for (const dependents of observed.values()) {
          expect([...dependents].some((rel) => !isIndexedPath(rel))).toBe(false);
        }
      },
    });
  });

  it("selects the full transitive reverse closure for random graphs and cycles", () => {
    runProperty({
      name: "selection matches independent reachability closure",
      runs: 40,
      baseSeed: 0x5e1e_c710,
      generate: (rng) => {
        const count = rng.int(2, 14);
        const nodes = Array.from({ length: count }, (_, index) => nodeRel(rng, index));
        const edges: Array<{ from: string; to: string }> = [];
        const seen = new Set<string>();
        for (let i = 0; i < count; i++) {
          for (let j = 0; j < count; j++) {
            if (!rng.bool(0.28)) continue;
            const key = `${i}:${j}`;
            if (seen.has(key)) continue;
            seen.add(key);
            edges.push({ from: nodes[i]!, to: nodes[j]! });
          }
        }
        const extraTargets = rng.bool(0.5) ? [`src/tax/core/unreachable_${rng.digits(4)}.ts`] : [];
        const targets = makeTargets([...nodes, ...extraTargets]);
        const changed = nodes.filter(() => rng.bool(0.35));
        if (rng.bool(0.5)) changed.push(rng.pick(["docs/README.md", "src/redaction/tax-ids.ts", "scripts/dev/tool.py"]));
        if (changed.length === 0) changed.push(rng.pick(nodes));
        return { edges, targets, changed };
      },
      check: (input) => {
        const reverse = new Map<string, Set<string>>();
        for (const edge of input.edges) {
          let dependents = reverse.get(edge.from);
          if (!dependents) {
            dependents = new Set<string>();
            reverse.set(edge.from, dependents);
          }
          dependents.add(edge.to);
        }
        const reachable = new Set<string>(input.changed.filter((rel) => isIndexedPath(rel)));
        let advanced = true;
        while (advanced) {
          advanced = false;
          for (const edge of input.edges) {
            if (reachable.has(edge.from) && !reachable.has(edge.to)) {
              reachable.add(edge.to);
              advanced = true;
            }
          }
        }
        const expected = input.targets
          .filter((target) => reachable.has(target.rel))
          .map((target) => target.rel)
          .sort();
        const result = selectTargetsForChangedFiles(input.changed, input.targets, reverse);
        expect(result.reason).toBe("diff-scoped targets");
        expect(result.targets.map((target) => target.rel).sort()).toEqual(expected);
        expect(new Set(result.targets.map((target) => target.rel)).size).toBe(result.targets.length);
        const reversed = selectTargetsForChangedFiles([...input.changed].reverse(), input.targets, reverse);
        expect(reversed.targets.map((target) => target.rel).sort()).toEqual(expected);
      },
    });
  });

  it("escalates fail-closed to every target when formal harness files change", () => {
    runProperty({
      name: "formal harness edits select all targets regardless of graph",
      runs: 25,
      baseSeed: 0xfa11_c105,
      generate: (rng) => {
        const targets = makeTargets(Array.from({ length: rng.int(1, 7) }, (_, index) => `src/tax/core/probe_${index}_${rng.digits(3)}.ts`));
        const changed = [
          rng.bool(0.5) ? `formal/mutation/oracles_${rng.digits(3)}.ts` : `formal/z3/shared_helper_${rng.digits(6)}.py`,
          ...(rng.bool(0.5) ? [rng.pick(["src/tax/core/tapers.ts", "docs/README.md", "src/redaction/tax-ids.ts"])] : []),
        ];
        return { targets, changed };
      },
      check: (input) => {
        const graph = new Map<string, Set<string>>();
        const result = selectTargetsForChangedFiles(input.changed, input.targets, graph);
        expect(result.reason).toBe("full suite (formal harness changed)");
        expect(result.targets.map((target) => target.rel)).toEqual(input.targets.map((target) => target.rel));
      },
    });
  });

  it("scopes manifest-mapped formal/z3 proofs, skips none entries, and escalates full-suite, unmapped, or stale entries", () => {
    runProperty({
      name: "explicit formal/z3 manifest controls scoping deterministically and fails closed when unmapped or stale",
      runs: 25,
      baseSeed: 0x23_2451,
      generate: (rng) => {
        const count = rng.int(2, 6);
        const targets = Array.from({ length: count }, (_, index) => makeTarget(`src/tax/core/omega${index}.ts`, `form.omega${index}`));
        const suffix = rng.digits(6);
        const matchedIndex = rng.int(0, count - 1);
        const secondIndex = (matchedIndex + 1) % count;
        return { targets, suffix, matchedIndex, secondIndex };
      },
      check: (input) => {
        const graph = new Map<string, Set<string>>();
        const scopedFile = `formal/z3/proof_${input.matchedIndex}.py`;
        const multiFile = `formal/z3/multi_${input.suffix}.js`;
        const noneFile = `formal/z3/state_only_${input.suffix}.py`;
        const fullFile = `formal/z3/shared_params_${input.suffix}.js`;
        const staleFile = `formal/z3/stale_target_${input.suffix}.py`;
        const unmappedFile = `formal/z3/unmapped_omega${input.matchedIndex}_${input.suffix}.py`;
        const manifest: Record<string, Z3TargetManifestEntry> = {
          [scopedFile]: [input.targets[input.matchedIndex]!.rel],
          [multiFile]: [input.targets[input.matchedIndex]!.rel, input.targets[input.secondIndex]!.rel],
          [noneFile]: "none",
          [fullFile]: "full-suite",
          [staleFile]: [input.targets[input.matchedIndex]!.rel, `src/tax/moved_${input.suffix}.ts`],
        };

        const matched = selectTargetsForChangedFiles([scopedFile], input.targets, graph, manifest);
        expect(matched.reason).toBe("diff-scoped targets");
        expect(matched.targets.map((target) => target.rel)).toEqual([input.targets[input.matchedIndex]!.rel]);

        const multi = selectTargetsForChangedFiles([multiFile, scopedFile], input.targets, graph, manifest);
        const multiRev = selectTargetsForChangedFiles([scopedFile, multiFile], input.targets, graph, manifest);
        const expectedMulti = input.targets
          .filter((_, index) => index === input.matchedIndex || index === input.secondIndex)
          .map((target) => target.rel);
        expect(multi.reason).toBe("diff-scoped targets");
        expect(multi.targets.map((target) => target.rel)).toEqual(expectedMulti);
        expect(multiRev.targets.map((target) => target.rel)).toEqual(expectedMulti);

        const none = selectTargetsForChangedFiles([noneFile], input.targets, graph, manifest);
        expect(none.reason).toBe("diff-scoped targets");
        expect(none.targets).toEqual([]);

        const full = selectTargetsForChangedFiles([fullFile, scopedFile], input.targets, graph, manifest);
        expect(full.reason).toBe("full suite (formal harness changed)");
        expect(full.targets.map((target) => target.rel)).toEqual(input.targets.map((target) => target.rel));

        const stale = selectTargetsForChangedFiles([staleFile], input.targets, graph, manifest);
        expect(stale.reason).toBe("full suite (formal harness changed)");
        expect(stale.targets.map((target) => target.rel)).toEqual(input.targets.map((target) => target.rel));

        const unmatched = selectTargetsForChangedFiles([unmappedFile], input.targets, graph, manifest);
        expect(unmatched.reason).toBe("full suite (formal harness changed)");
        expect(unmatched.targets.map((target) => target.rel)).toEqual(input.targets.map((target) => target.rel));
      },
    });
  });
});

const MUTATION_CHANGE_POOL = [
  "src/tax/core/tapers.ts",
  "src/pipeline/crossfoot.ts",
  "src/pipeline/dedupe.ts",
  "src/pipeline/dedupe-info-returns.ts",
  "src/pipeline/dedupe-lots.ts",
  "src/ai/native-pdf/native-pdf-crossfoot.ts",
  "src/ai/native-pdf/native-pdf-statement.ts",
  "formal/mutation/oracles.ts",
  "formal/z3/check-tax.py",
  "formal/model.py",
  "src/pipeline/return-merge.ts",
  "src/ui/App.tsx",
  "src/redaction/tax-ids.ts",
  "src/export/reader.ts",
  "docs/guide.md",
  "scripts/dev/tool.py",
] as const;

const ANCHORED_PIPELINE_MODULES = new Set([
  "src/pipeline/crossfoot.ts",
  "src/pipeline/dedupe.ts",
  "src/pipeline/dedupe-info-returns.ts",
  "src/pipeline/dedupe-lots.ts",
  "src/ai/native-pdf/native-pdf-crossfoot.ts",
  "src/ai/native-pdf/native-pdf-statement.ts",
]);

const MUTATION_PYTHON = "formal/.venv/bin/python";

function mutationTriggered(rel: string): boolean {
  return rel.startsWith("src/tax/") || rel.startsWith("formal/") || ANCHORED_PIPELINE_MODULES.has(rel);
}

function normalizeChanged(files: readonly string[]): string[] {
  return [...new Set(files.map((file) => file.trim().replace(/^\.\//, "")).filter((file) => file.length > 0))].sort();
}

describe("fail-closed mutation gate planning properties", () => {
  const repoRoot = process.cwd();
  const repoReverseGraph = buildReverseTaxImportGraph(repoRoot);
  const hasTargetSelection = (candidates: readonly string[]): boolean =>
    selectTargetsForChangedFiles(candidates, MUTATION_TARGETS, repoReverseGraph).targets.length > 0;

  it("plans full or diff-scoped fidelity commands deterministically for arbitrary changes and bases", () => {
    runProperty({
      name: "formal-mutation step triggers and fail-closed arguments match independent oracle",
      runs: 50,
      baseSeed: 0x710c_0de,
      generate: (rng) => {
        const files = MUTATION_CHANGE_POOL.filter(() => rng.bool(0.3));
        if (files.length > 0 && rng.bool(0.2)) files.push(rng.pick(files));
        const diffFailed = rng.bool(0.25);
        const base = rng.pick(["origin/main", "HEAD~1", "", "   ", " origin/main "]);
        return { files, diffFailed, base };
      },
      check: (input) => {
        const changed = normalizeChanged(input.files);
        const triggered = input.diffFailed || changed.some(mutationTriggered);
        const scoped = !input.diffFailed && input.base.trim().length > 0;
        const plan = planPrCheck({
          base: input.base,
          changed: input.files,
          diffFailed: input.diffFailed,
          root: repoRoot,
          hasTargetSelection,
        });
        const mutation = step(plan, "formal-mutation");
        expect(mutation.skipped).toBe(!triggered);
        expect(step(plan, "formal-conservation").skipped).toBe(!triggered);
        if (!triggered) {
          expect(mutation.commands).toEqual([]);
          return;
        }
        const fidelityArgs = ["formal/mutation/check-mutation-fidelity.ts"];
        if (scoped) fidelityArgs.push("--changed-from", input.base);
        expect(mutation.commands).toEqual([
          { command: "bun", args: ["formal/mutation/coverage-manifest.ts", "--python", "python3"] },
          { command: "bun", args: fidelityArgs },
        ]);
        expect(step(plan, "formal-conservation").commands).toEqual([
          { command: "bun", args: ["formal/mutation/federal-conservation.ts", MUTATION_PYTHON] },
        ]);
        expect(mutation.after).toEqual([]);
        expect(mutation.skipReason).toBeNull();
      },
    });
  });

  it("always runs fidelity checks when diff planning failed or no base is available", () => {
    runProperty({
      name: "diff failure and blank base omit changed-from while keeping all three checks",
      runs: 25,
      baseSeed: 0xb1a4_ba5e,
      generate: (rng) => {
        const diffFailed = rng.bool(0.5);
        const files = diffFailed ? MUTATION_CHANGE_POOL.filter(() => rng.bool(0.4)) : [];
        if (!diffFailed) files.push(rng.pick([...MUTATION_CHANGE_POOL].slice(0, 10)));
        return { files, base: rng.pick(["", "   ", "\t\t"]), diffFailed };
      },
      check: (input) => {
        const plan = planPrCheck({
          base: input.base,
          changed: input.files,
          diffFailed: input.diffFailed,
          root: repoRoot,
          hasTargetSelection,
        });
        const mutation = step(plan, "formal-mutation");
        expect(mutation.skipped).toBe(false);
        expect(mutation.commands.map((item) => item.args[0])).toEqual([
          "formal/mutation/coverage-manifest.ts",
          "formal/mutation/check-mutation-fidelity.ts",
        ]);
        expect(mutation.commands[0]?.args).toEqual(["formal/mutation/coverage-manifest.ts", "--python", "python3"]);
        expect(mutation.commands[1]?.args).toEqual(["formal/mutation/check-mutation-fidelity.ts"]);
        expect(step(plan, "formal-conservation").commands[0]?.args).toEqual(["formal/mutation/federal-conservation.ts", MUTATION_PYTHON]);
        expect(mutation.commands.flatMap((item) => item.args)).not.toContain("--changed-from");
      },
    });
  });

  it("aligns every target-selecting tracked file with CI coarse roots, planPrCheck, and planPrLanes while skipping return-merge", () => {
    const coarseRootMatch = (file: string): boolean =>
      file.startsWith("src/tax/") ||
      file.startsWith("src/pipeline/") ||
      file.startsWith("src/ai/native-pdf/") ||
      file.startsWith("formal/") ||
      file === "scripts/verify/shard-spec.ts";
    const tracked = execFileSync("git", ["ls-files"], { cwd: repoRoot, encoding: "utf8" })
      .split(/\r?\n/)
      .filter((file) => file.length > 0);
    const selecting = tracked.filter((file) => selectTargetsForChangedFiles([file], MUTATION_TARGETS, repoReverseGraph).targets.length > 0);
    expect(selecting.length).toBeGreaterThan(0);

    for (const file of selecting) {
      expect(coarseRootMatch(file), `${file} must match formal-mutation-oracles coarse roots`).toBe(true);
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: repoRoot, hasTargetSelection });
      expect(step(plan, "formal-mutation").skipped, `${file} must enable formal-mutation`).toBe(false);
      expect(step(plan, "formal-conservation").skipped, `${file} must enable formal-conservation`).toBe(false);
      expect(step(plan, "formal-z3").skipped, `${file} formal-z3`).toBe(file === "scripts/verify/shard-spec.ts");
    }

    const unreferenced = "src/pipeline/return-merge.ts";
    expect(selectTargetsForChangedFiles([unreferenced], MUTATION_TARGETS, repoReverseGraph).targets).toEqual([]);
    const unreferencedPlan = planPrCheck({ base: "origin/main", changed: [unreferenced], root: repoRoot, hasTargetSelection });
    expect(step(unreferencedPlan, "formal-mutation").skipped).toBe(true);
    expect(step(unreferencedPlan, "formal-conservation").skipped).toBe(true);
    expect(step(unreferencedPlan, "formal-z3").skipped).toBe(true);

    seedRepoSelectingSources(new Set(selecting));
    try {
      const transitiveLanes = planPrLanes({ base: "origin/main", changed: ["src/pipeline/dedupe-w2.ts"], affected: null, root: repoRoot });
      expect(transitiveLanes.run_mutation).toBe(true);
      const nativePdfLanes = planPrLanes({
        base: "origin/main",
        changed: ["src/ai/native-pdf/native-pdf-summary-evidence.ts"],
        affected: null,
        root: repoRoot,
      });
      expect(nativePdfLanes.run_mutation).toBe(true);
      const unreferencedLanes = planPrLanes({ base: "origin/main", changed: [unreferenced], affected: null, root: repoRoot });
      expect(unreferencedLanes.run_mutation).toBe(false);
    } finally {
      seedRepoSelectingSources(null);
    }
  }, 60_000);

  it("reports needed=true/false from the target-selection CLI for transitive helpers, shard-spec, unreferenced files, and bad refs", () => {
    const dir = workspace();
    const git = (args: readonly string[]): string =>
      execFileSync("git", args, {
        cwd: dir,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      }).trim();
    const write = (rel: string, content: string): void => {
      mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      writeFileSync(path.join(dir, rel), content);
    };
    git(["init", "-q"]);
    write("src/pipeline/dedupe-w2.ts", "export const w2 = 1;\n");
    write("src/pipeline/dedupe.ts", 'import { w2 } from "./dedupe-w2.js";\nexport const dedupe = w2;\n');
    write("src/pipeline/return-merge.ts", "export const merge = 1;\n");
    write("scripts/verify/shard-spec.ts", "export const shard = 1;\n");
    git(["add", "."]);
    git(["commit", "-q", "-m", "base"]);
    const baseSha = git(["rev-parse", "HEAD"]);

    const runCli = (ref: string) =>
      spawnSync("bun", [path.join(repoRoot, "formal/mutation/target-selection.ts"), "--changed-from", ref, "--root", dir], {
        cwd: repoRoot,
        encoding: "utf8",
      });

    write("src/pipeline/return-merge.ts", "export const merge = 2;\n");
    git(["add", "src/pipeline/return-merge.ts"]);
    git(["commit", "-q", "-m", "unreferenced"]);
    const unrefRun = runCli(baseSha);
    expect(unrefRun.status, unrefRun.stderr).toBe(0);
    expect(unrefRun.stdout.trim()).toBe("needed=false");

    const afterUnref = git(["rev-parse", "HEAD"]);
    write("src/pipeline/dedupe-w2.ts", "export const w2 = 2;\n");
    git(["add", "src/pipeline/dedupe-w2.ts"]);
    git(["commit", "-q", "-m", "transitive"]);
    const transRun = runCli(afterUnref);
    expect(transRun.status, transRun.stderr).toBe(0);
    expect(transRun.stdout.trim()).toBe("needed=true");

    const afterTrans = git(["rev-parse", "HEAD"]);
    write("scripts/verify/shard-spec.ts", "export const shard = 2;\n");
    git(["add", "scripts/verify/shard-spec.ts"]);
    git(["commit", "-q", "-m", "shard-spec"]);
    const shardRun = runCli(afterTrans);
    expect(shardRun.status, shardRun.stderr).toBe(0);
    expect(shardRun.stdout.trim()).toBe("needed=true");

    const badRefRun = runCli("deadbeefdeadbeefdeadbeefdeadbeefdeadbeef");
    expect(badRefRun.status).not.toBe(0);
  });
});
