import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const PYTHON_BIN = existsSync(resolve(REPO_ROOT, "formal/.venv/bin/python")) ? resolve(REPO_ROOT, "formal/.venv/bin/python") : "python3";
const GATE_SCRIPT = resolve(REPO_ROOT, "formal/z3/proof_sync_gate.py");

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function runGate(args: string[], extraEnv?: Record<string, string>): { status: number; output: string } {
  try {
    const out = execFileSync(PYTHON_BIN, ["-S", GATE_SCRIPT, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...extraEnv },
    });
    return { status: 0, output: out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
}

function writeRepoFile(root: string, rel: string, content: string): void {
  const full = join(root, rel);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

describe("proof_sync_gate.py", () => {
  it("passes built-in self-test", () => {
    const res = runGate(["--self-test"]);
    expect(res.status).toBe(0);
    expect(res.output).toContain("proof_sync_gate self-test: ok");
  });

  it("fails when an anchored src/tax file changes without mapped Z3 proof or runner update", () => {
    const res = runGate(["--files", "src/tax/form-4562.ts"]);
    expect(res.status).toBe(1);
    expect(res.output).toContain("src/tax/form-4562.ts");
    expect(res.output).toContain("bun_sync_federal_worksheets.js");
  });

  it("passes when the mapped Bun sync runner is updated alongside the calculator", () => {
    const res = runGate(["--files", "src/tax/form-4562.ts,formal/z3/bun_sync_federal_worksheets.js"]);
    expect(res.status).toBe(0);
    expect(res.output).toContain("proof-sync: ok");
  });

  it("passes when the mapped Z3 proof module is updated alongside the calculator", () => {
    const res = runGate(["--files", "src/tax/form-1040x.ts,formal/z3/form_1040x.py"]);
    expect(res.status).toBe(0);
    expect(res.output).toContain("proof-sync: ok");

    const ftc = runGate(["--files", "src/tax/foreign-tax-credit.ts,formal/z3/form_1116.py"]);
    expect(ftc.status).toBe(0);
    expect(ftc.output).toContain("proof-sync: ok");

    const stateOk = runGate(["--files", "src/tax/states/muni-interest.ts,formal/z3/state_muni_interest.py"]);
    expect(stateOk.status).toBe(0);
    expect(stateOk.output).toContain("proof-sync: ok");
  });

  it("accepts paired edits between federal gap snippet sources and formal/z3/federal_gaps_snippets.py", () => {
    for (const source of [
      "src/tax/core/salt-limit.ts",
      "src/tax/schedule-a.ts",
      "src/tax/form-8582.ts",
      "src/tax/qbi-shared-deductions.ts",
      "src/tax/form-6251.ts",
    ]) {
      const miss = runGate(["--files", source]);
      expect(miss.status, source).toBe(1);
      expect(miss.output, source).toContain(source);

      const paired = runGate(["--files", `${source},formal/z3/federal_gaps_snippets.py`]);
      expect(paired.status, `${source} paired`).toBe(0);
      expect(paired.output, `${source} paired`).toContain("proof-sync: ok");
    }
  });

  it("fails when an anchored shared state module changes without its state proof or runner", () => {
    const res = runGate(["--files", "src/tax/states/muni-interest.ts"]);
    expect(res.status).toBe(1);
    expect(res.output).toContain("src/tax/states/muni-interest.ts");
    expect(res.output).toContain("bun_sync_state_muni_interest.js");
  });

  it("rejects cross-module fan-out from unrelated proofs or companion runners", () => {
    const lossFanout = runGate(["--files", "src/tax/form-5329-part1.ts,formal/z3/nol_carryforward.py"]);
    expect(lossFanout.status).toBe(1);
    expect(lossFanout.output).toContain("src/tax/form-5329-part1.ts");

    const runnerFanout = runGate(["--files", "src/tax/core/form-2441.ts,formal/z3/bun_sync_runner.js"]);
    expect(runnerFanout.status).toBe(1);
    expect(runnerFanout.output).toContain("src/tax/core/form-2441.ts");

    const taskFanout = runGate(["--files", "src/tax/form-6252.ts,formal/z3/federal_worksheet_models.py"]);
    expect(taskFanout.status).toBe(1);
    expect(taskFanout.output).toContain("src/tax/form-6252.ts");
  });

  it("enforces anchored files outside src/tax/ in src/pipeline/ and src/ai/native-pdf/", () => {
    const crossfootMiss = runGate(["--files", "src/pipeline/crossfoot.ts"]);
    expect(crossfootMiss.status).toBe(1);
    expect(crossfootMiss.output).toContain("src/pipeline/crossfoot.ts");

    const nativePdfMiss = runGate(["--files", "src/ai/native-pdf/native-pdf-crossfoot.ts"]);
    expect(nativePdfMiss.status).toBe(1);
    expect(nativePdfMiss.output).toContain("src/ai/native-pdf/native-pdf-crossfoot.ts");

    const crossfootOk = runGate(["--files", "src/pipeline/crossfoot.ts,formal/z3/pipeline_crossfoot.py"]);
    expect(crossfootOk.status).toBe(0);
    expect(crossfootOk.output).toContain("proof-sync: ok");
  });

  it("rejects anchor-only edits as insufficient for semantic proof sync", () => {
    const res = runGate(["--files", "src/tax/form-4562.ts,formal/z3/anchor_definitions_extra.py"]);
    expect(res.status).toBe(1);
    expect(res.output).toContain("src/tax/form-4562.ts");
  });

  it("does not bypass the gate when the override marker is quoted inline in prose or inside a fenced block", () => {
    const inlineProse = runGate([
      "--files",
      "src/tax/form-4562.ts",
      "--override-text",
      "Document the `Proof-Sync: non-semantic` marker without applying it.",
    ]);
    expect(inlineProse.status).toBe(1);
    expect(inlineProse.output).toContain("src/tax/form-4562.ts");

    const fenced = runGate(["--files", "src/tax/form-4562.ts", "--override-text", "Example:\n```text\nProof-Sync: non-semantic\n```"]);
    expect(fenced.status).toBe(1);
    expect(fenced.output).toContain("src/tax/form-4562.ts");
  });

  it("allows an explicit standalone non-semantic override trailer line for a single file", () => {
    const res = runGate(["--files", "src/tax/form-4562.ts", "--override-text", "Rename helper\n\nProof-Sync: non-semantic"]);
    expect(res.status).toBe(0);
    expect(res.output).toContain("non-semantic override applied");
  });

  it("scopes overrides per file in --override-text and per commit in --base mode", () => {
    const multiUnscoped = runGate([
      "--files",
      "src/tax/form-6251.ts,src/tax/form-4562.ts",
      "--override-text",
      "Refactor\n\nProof-Sync: non-semantic",
    ]);
    expect(multiUnscoped.status).toBe(1);
    expect(multiUnscoped.output).toContain("src/tax/form-6251.ts");
    expect(multiUnscoped.output).toContain("src/tax/form-4562.ts");

    const scopedOnlyOne = runGate([
      "--files",
      "src/tax/form-6251.ts,src/tax/form-4562.ts",
      "--override-text",
      "Proof-Sync: non-semantic src/tax/form-6251.ts",
    ]);
    expect(scopedOnlyOne.status).toBe(1);
    expect(scopedOnlyOne.output).not.toContain("- src/tax/form-6251.ts");
    expect(scopedOnlyOne.output).toContain("- src/tax/form-4562.ts");

    const dir = mkdtempSync(join(tmpdir(), "taxharness-proof-sync-"));
    tempDirs.push(dir);
    git(dir, ["init", "-b", "main"]);
    writeRepoFile(dir, "src/tax/form-6251.ts", "export const a = 1;\n");
    writeRepoFile(dir, "src/tax/form-4562.ts", "export const b = 1;\n");
    git(dir, ["add", "."]);
    git(dir, ["commit", "-m", "base"]);
    git(dir, ["checkout", "-b", "feature"]);

    writeRepoFile(dir, "src/tax/form-6251.ts", "export const a = 2;\n");
    git(dir, ["add", "src/tax/form-6251.ts"]);
    git(dir, ["commit", "-m", "Rename variable\n\nProof-Sync: non-semantic"]);

    writeRepoFile(dir, "src/tax/form-4562.ts", "export const b = 2;\n");
    git(dir, ["add", "src/tax/form-4562.ts"]);
    git(dir, ["commit", "-m", "Change formula"]);

    const baseRes = runGate(["--base", "main", "--cwd", dir], { PR_TITLE: "", PR_BODY: "", PROOF_SYNC_OVERRIDE: "" });
    expect(baseRes.status).toBe(1);
    expect(baseRes.output).not.toContain("- src/tax/form-6251.ts");
    expect(baseRes.output).toContain("- src/tax/form-4562.ts");

    const baseMultiOverride = runGate(["--base", "main", "--cwd", dir, "--override-text", "Proof-Sync: non-semantic"], {
      PR_TITLE: "",
      PR_BODY: "",
      PROOF_SYNC_OVERRIDE: "",
    });
    expect(baseMultiOverride.status).toBe(1);
    expect(baseMultiOverride.output).toContain("- src/tax/form-4562.ts");
    expect(baseMultiOverride.output).toContain("ignored");
  });

  it("honors explicit unscoped override for a single unannotated file in --base mode", () => {
    const dir = mkdtempSync(join(tmpdir(), "taxharness-proof-sync-single-"));
    tempDirs.push(dir);
    git(dir, ["init", "-b", "main"]);
    writeRepoFile(dir, "src/tax/form-4562.ts", "export const b = 1;\n");
    git(dir, ["add", "."]);
    git(dir, ["commit", "-m", "base"]);
    git(dir, ["checkout", "-q", "-b", "feature"]);

    writeRepoFile(dir, "src/tax/form-4562.ts", "export const b = 2;\n");
    git(dir, ["add", "src/tax/form-4562.ts"]);
    git(dir, ["commit", "-m", "Rename helper"]);

    const cliRes = runGate(["--base", "main", "--cwd", dir, "--override-text", "Proof-Sync: non-semantic"], {
      PR_TITLE: "",
      PR_BODY: "",
      PROOF_SYNC_OVERRIDE: "",
    });
    expect(cliRes.status).toBe(0);
    expect(cliRes.output).toContain("non-semantic override applied");

    const prBodyRes = runGate(["--base", "main", "--cwd", dir], {
      PR_TITLE: "",
      PR_BODY: "Rename helper\n\nProof-Sync: non-semantic",
      PROOF_SYNC_OVERRIDE: "",
    });
    expect(prBodyRes.status).toBe(0);
    expect(prBodyRes.output).toContain("non-semantic override applied");
  });

  it("ignores non-anchored files", () => {
    const res = runGate(["--files", "README.md,src/ui/App.tsx"]);
    expect(res.status).toBe(0);
    expect(res.output).toContain("0 anchored file(s) checked");
  });
});
