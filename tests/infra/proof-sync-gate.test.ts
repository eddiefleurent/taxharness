import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const PYTHON_BIN = existsSync(resolve(REPO_ROOT, "formal/.venv/bin/python")) ? resolve(REPO_ROOT, "formal/.venv/bin/python") : "python3";
const GATE_SCRIPT = resolve(REPO_ROOT, "formal/z3/proof_sync_gate.py");

function runGate(args: string[]): { status: number; output: string } {
  try {
    const out = execFileSync(PYTHON_BIN, ["-S", GATE_SCRIPT, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
    });
    return { status: 0, output: out };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? 1, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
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

  it("fails when an anchored shared state module changes without its state proof or runner", () => {
    const res = runGate(["--files", "src/tax/states/muni-interest.ts"]);
    expect(res.status).toBe(1);
    expect(res.output).toContain("src/tax/states/muni-interest.ts");
    expect(res.output).toContain("bun_sync_state_muni_interest.js");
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

  it("allows an explicit standalone non-semantic override trailer line", () => {
    const res = runGate(["--files", "src/tax/form-4562.ts", "--override-text", "Rename helper\n\nProof-Sync: non-semantic"]);
    expect(res.status).toBe(0);
    expect(res.output).toContain("non-semantic override applied");
  });

  it("ignores non-tax or non-anchored files", () => {
    const res = runGate(["--files", "README.md,src/ui/App.tsx"]);
    expect(res.status).toBe(0);
    expect(res.output).toContain("0 anchored src/tax/ file(s) checked");
  });
});
