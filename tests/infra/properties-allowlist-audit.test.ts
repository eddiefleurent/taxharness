import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function python(): string {
  const candidates = [process.env.TAXHARNESS_PYTHON, join(ROOT, "formal/.venv/bin/python"), "python3"];
  for (const candidate of candidates) {
    if (candidate && (candidate === "python3" || existsSync(candidate))) return candidate;
  }
  return "python3";
}

describe("allowlist audit and pr-check trigger properties", () => {
  it("triggers export-gates and formal-states-txf for the shared cliff worker pool", () => {
    const file = "formal/states/cliff-catalog.ts";
    const plan = planPrCheck({ base: "origin/main", changed: [file], root: ROOT });
    const exportGates = plan.steps.find((candidate) => candidate.name === "export-gates");
    const statesTxf = plan.steps.find((candidate) => candidate.name === "formal-states-txf");
    expect(exportGates?.skipped).toBe(false);
    expect(statesTxf?.skipped).toBe(false);
  });

  it("scans code after regex literals and ignores indicators inside strings and regexes", () => {
    const cases: [string, string[]][] = [
      ["const cleaned = line.replace(/'/g, ''); Math.trunc(x);", ["Math.trunc"]],
      ["const pattern = /['\"]/g; Math.max(a, b);", ["Math.max"]],
      ["const re = /Math\\.trunc/; const noop = 1;", []],
      ['const text = "Math.trunc while(x)";', []],
      ["const half = total / 2; Math.floor(half);", ["Math.floor"]],
      ["const value = `prefix $" + "{sumSafeCents([a, b])}`;", ["sumSafeCents"]],
      ["const escaped = /\\\\/; const flag = 'it\\'s'; const worst = Math.min(a, b);", ["Math.min"]],
    ];
    const script = [
      "import json, sys",
      `sys.path.insert(0, ${JSON.stringify(join(ROOT, "formal/z3"))})`,
      "from allowlist_audit import scan_computational_indicators",
      `cases = json.loads(${JSON.stringify(JSON.stringify(cases))})`,
      "for source, expected in cases:",
      "  got = sorted(scan_computational_indicators(source))",
      "  assert got == expected, (source, got, expected)",
      'print("allowlist-audit-properties: ok")',
    ].join("\n");
    const run = spawnSync(python(), ["-S", "-c", script], { cwd: ROOT, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("allowlist-audit-properties: ok");
  });
});
