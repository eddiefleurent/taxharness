import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { changedEquivalenceModules } from "../../formal/mutation/equivalence-diff.ts";
import { MUTATION_TARGETS } from "../../formal/mutation/mutants.ts";
import { gitChangedFiles, selectTargetsForChangedFiles } from "../../formal/mutation/target-selection.ts";
import { Z3_TARGET_MANIFEST } from "../../formal/mutation/z3-target-manifest.ts";

const ROOT = process.cwd();
const MAIN_FILE = "formal/mutation/equivalent-mutants.ts";
const SPLIT_FILE = "formal/mutation/equivalent-mutants-federal-forms.ts";
const ALL = MUTATION_TARGETS.map((target) => target.rel);
const workspaces: string[] = [];

afterEach(() => {
  for (const dir of workspaces.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(root: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    cwd: root,
    stdio: "pipe",
  });
}

function commit(root: string): void {
  git(root, "add", "-A");
  git(root, "commit", "-q", "--no-verify", "-m", "step");
}

function equivalenceRepo(): string {
  const root = mkdtempSync(path.join(tmpdir(), "taxharness-scoping-"));
  workspaces.push(root);
  mkdirSync(path.join(root, "formal/mutation"), { recursive: true });
  for (const name of readdirSync(path.join(ROOT, "formal/mutation"))) {
    if (name.startsWith("equivalent-mutants") || name === "mutation-limits.ts") {
      cpSync(path.join(ROOT, "formal/mutation", name), path.join(root, "formal/mutation", name));
    }
  }
  git(root, "init", "-q");
  commit(root);
  git(root, "tag", "base");
  return root;
}

function edit(root: string, rel: string, from: string, to: string): void {
  const file = path.join(root, rel);
  const text = readFileSync(file, "utf8");
  expect(text).toContain(from);
  writeFileSync(
    file,
    text.replace(from, () => to),
  );
}

async function selectedSinceBase(root: string): Promise<string[]> {
  commit(root);
  const changed = gitChangedFiles(root, "base");
  const modules = await changedEquivalenceModules(root, "base", changed);
  return selectTargetsForChangedFiles(changed, MUTATION_TARGETS, new Map(), undefined, modules).targets.map((target) => target.rel);
}

const SPREAD = "  ...EQUIVALENT_MUTANTS_AST,\n";
const entry = (rel: string): string => `  ["${rel}|probeFn|const probe = 1;|1->2#1"]: mathEntry("probe reason"),\n`;

describe("equivalence edits select only the modules whose claims changed", () => {
  it("scopes an added key to its module", async () => {
    const root = equivalenceRepo();
    edit(root, MAIN_FILE, SPREAD, `${entry("src/tax/section-1244.ts")}${SPREAD}`);
    expect(await selectedSinceBase(root)).toEqual(["src/tax/section-1244.ts"]);
  });

  it("scopes a removed key to its module", async () => {
    const root = equivalenceRepo();
    edit(root, MAIN_FILE, SPREAD, `${entry("src/tax/form-6781.ts")}${SPREAD}`);
    commit(root);
    git(root, "tag", "-f", "base");
    edit(root, MAIN_FILE, entry("src/tax/form-6781.ts"), "");
    expect(await selectedSinceBase(root)).toEqual(["src/tax/form-6781.ts"]);
  });

  it("scopes a rewritten reason in a split file to that key's module", async () => {
    const root = equivalenceRepo();
    const text = readFileSync(path.join(root, SPLIT_FILE), "utf8");
    const declaration = /^const ([A-Z0-9_]+) =\s*"((?!src\/)[^"\n]{20,})";$/m.exec(text);
    expect(declaration).not.toBeNull();
    const name = declaration?.[1] ?? "";
    const users = [...text.matchAll(/\[`\$\{([A-Z0-9_]+)\}\|[\s\S]*?\]:\s*\w+\((\w+)\)/g)].filter((match) => match[2] === name);
    const expected = users.map((match) => new RegExp(`^const ${match[1]} = "(src/[^"|]+)`, "m").exec(text)?.[1] ?? "");
    edit(root, SPLIT_FILE, declaration?.[2] ?? "", "a different justification for the same claims");
    const selected = await selectedSinceBase(root);
    expect(selected).toEqual(ALL.filter((rel) => expected.includes(rel)));
    expect(selected.length).toBeGreaterThan(0);
  });

  it("scopes a category-only change with the same reason to that key's module", async () => {
    const root = equivalenceRepo();
    const text = readFileSync(path.join(root, SPLIT_FILE), "utf8");
    const reference = /\[`\$\{([A-Z0-9_]+)\}\|[^`]*`\]:\s*yearCoincidence\(([A-Z0-9_]+)\)/.exec(text);
    expect(reference).not.toBeNull();
    const moduleConstant = reference?.[1] ?? "";
    const reasonConstant = reference?.[2] ?? "";
    const expected = new RegExp(`^const ${moduleConstant} = "(src/[^"|]+)`, "m").exec(text)?.[1] ?? "";
    edit(root, SPLIT_FILE, `yearCoincidence(${reasonConstant})`, `mathEntry(${reasonConstant})`);
    expect(await selectedSinceBase(root)).toEqual([expected]);
  });

  it("detects an uncommitted working-tree claim edit", async () => {
    const root = equivalenceRepo();
    edit(root, MAIN_FILE, SPREAD, `${entry("src/tax/section-1244.ts")}${SPREAD}`);
    const modules = await changedEquivalenceModules(root, "base", [MAIN_FILE]);
    const selected = selectTargetsForChangedFiles([MAIN_FILE], MUTATION_TARGETS, new Map(), undefined, modules).targets.map(
      (target) => target.rel,
    );
    expect(selected).toEqual(["src/tax/section-1244.ts"]);
  });

  it("falls back to the full suite when a key names a module that is not a target", async () => {
    const root = equivalenceRepo();
    edit(root, MAIN_FILE, SPREAD, `${entry("src/tax/no-such-module.ts")}${SPREAD}`);
    expect(await selectedSinceBase(root)).toEqual(ALL);
  });

  it.each([
    ["a check function", "if (orphaned.length) throw", "if (orphaned.length > 1) throw"],
    ["the exported map builder", "[key, entry.reason]", "[key, entry.category]"],
    ["a computed entry", SPREAD, `  ["src/tax/schedule-a.ts|f|x|y#1"]: mathEntry(String(Date.now())),\n${SPREAD}`],
  ])("falls back to the full suite when the change touches %s", async (_label, from, to) => {
    const root = equivalenceRepo();
    edit(root, MAIN_FILE, from, to);
    expect(await selectedSinceBase(root)).toEqual(ALL);
  });

  it("falls back to the full suite when the base cannot be loaded", async () => {
    const root = equivalenceRepo();
    expect(await changedEquivalenceModules(root, "no-such-ref", [MAIN_FILE])).toBeNull();
  });

  it("keeps a full sweep when a mutation framework file changes alongside an equivalence", () => {
    for (const framework of ["formal/mutation/oracles.ts", "formal/mutation/equivalence-diff.ts", "formal/mutation/shard.ts"]) {
      const selection = selectTargetsForChangedFiles([MAIN_FILE, framework], MUTATION_TARGETS, new Map(), undefined, [ALL[0] ?? ""]);
      expect(selection.targets.map((target) => target.rel)).toEqual(ALL);
    }
  });
});

describe("Z3 runner edits select only the runner's modules", () => {
  it("selects exactly the mapped modules for every manifest entry with a module list", () => {
    const scoped = Object.entries(Z3_TARGET_MANIFEST).flatMap(([file, mapped]) => (Array.isArray(mapped) ? [{ file, mapped }] : []));
    expect(scoped.length).toBeGreaterThan(0);
    for (const { file, mapped } of scoped) {
      const selection = selectTargetsForChangedFiles([file], MUTATION_TARGETS, new Map());
      expect(
        selection.targets.map((target) => target.rel),
        file,
      ).toEqual(ALL.filter((rel) => mapped.includes(rel)));
    }
  });
});
