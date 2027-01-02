import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = process.cwd();
const WORKFLOW_PATH = ".github/workflows/formal-nightly.yml";
const REQUIRED_ORACLE_FILES = [
  "replay-oracle.json",
  "gap-oracle.json",
  "federal-worksheets-oracle.json",
  "deduction-elections-oracle.json",
] as const;
const PINNED_ACTION_REF = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}\s+#\s*v\S+$/;

interface WorkflowStep {
  name?: string;
  id?: string;
  if?: string;
  "continue-on-error"?: boolean;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
}

interface WorkflowJob {
  env?: Record<string, string>;
  steps?: WorkflowStep[];
}

interface WorkflowDocument {
  jobs?: Record<string, WorkflowJob>;
}

function readNightlyWorkflow(): { raw: string; jobs: Record<string, WorkflowJob> } {
  const raw = readFileSync(join(ROOT, WORKFLOW_PATH), "utf8");
  const doc = parse(raw) as WorkflowDocument;
  return { raw, jobs: doc.jobs ?? {} };
}

function stepIndexByName(steps: WorkflowStep[], name: string): number {
  return steps.findIndex((step) => step.name === name);
}

function runOracleCheck(script: string, presentFiles: readonly string[]): { status: number | null; output: string } {
  const sandbox = mkdtempSync(join(tmpdir(), "nightly-oracles-"));
  try {
    const githubOutput = join(sandbox, "github-output.txt");
    writeFileSync(githubOutput, "", "utf8");
    if (presentFiles.length > 0) {
      const oracleDir = join(sandbox, "mutation-oracles");
      mkdirSync(oracleDir, { recursive: true });
      for (const file of presentFiles) {
        writeFileSync(join(oracleDir, file), "{}", "utf8");
      }
    }
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", script], {
      env: { ...process.env, RUNNER_TEMP: sandbox, GITHUB_OUTPUT: githubOutput },
      encoding: "utf8",
    });
    return { status: result.status, output: readFileSync(githubOutput, "utf8").trim() };
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

describe("formal-nightly workflow invariants", () => {
  const { raw, jobs } = readNightlyWorkflow();

  it("skips make fetch-forms in formal-reference on exact IRS form cache hits", () => {
    const steps = jobs["formal-reference"]?.steps ?? [];
    const cacheStep = steps.find((step) => step.uses?.startsWith("actions/cache") && step.with?.path === "assets/forms");
    expect(cacheStep).not.toBeUndefined();
    expect(cacheStep?.id).toBe("irs-forms-cache");
    const key = String(cacheStep?.with?.key ?? "");
    expect(key).toContain("config/forms-*.manifest.json");
    expect(key).toContain("scripts/dev/forms-*.sha256");
    expect(String(cacheStep?.with?.["restore-keys"] ?? "")).toContain("irs-forms-");

    const fetchStep = steps.find((step) => step.name === "Fetch IRS form templates");
    expect(fetchStep).not.toBeUndefined();
    expect(fetchStep?.if).toBe("steps.irs-forms-cache.outputs.cache-hit != 'true'");
    expect(fetchStep?.env?.REPAIR_CACHED_FORMS).toBe("1");
    expect(fetchStep?.run).toBe("make fetch-forms");
  });

  it("downloads and verifies all four mutation oracle files before gating Z3 venv setup and python selection", () => {
    const steps = jobs["formal-mutation"]?.steps ?? [];
    const downloadIdx = stepIndexByName(steps, "Download mutation Z3 oracles");
    expect(downloadIdx).toBeGreaterThanOrEqual(0);
    const downloadStep = steps[downloadIdx];
    expect(downloadStep?.["continue-on-error"]).toBe(true);
    expect(downloadStep?.with?.name).toBe("mutation-oracles");

    const checkIdx = stepIndexByName(steps, "Check mutation Z3 oracles");
    expect(checkIdx).toBeGreaterThan(downloadIdx);
    const checkStep = steps[checkIdx];
    expect(checkStep?.id).toBe("mutation-oracles");
    const checkScript = checkStep?.run ?? "";
    for (const file of REQUIRED_ORACLE_FILES) {
      expect(checkScript, `oracle check should verify ${file}`).toContain(file);
    }

    const allPresent = runOracleCheck(checkScript, REQUIRED_ORACLE_FILES);
    expect(allPresent.status).toBe(0);
    expect(allPresent.output).toBe("ready=true");

    const emptyDir = runOracleCheck(checkScript, []);
    expect(emptyDir.status).toBe(0);
    expect(emptyDir.output).toBe("ready=false");

    for (const missing of REQUIRED_ORACLE_FILES) {
      const partial = runOracleCheck(
        checkScript,
        REQUIRED_ORACLE_FILES.filter((file) => file !== missing),
      );
      expect(partial.status, `missing ${missing} should not fail check step`).toBe(0);
      expect(partial.output, `missing ${missing} should report ready=false`).toBe("ready=false");
    }

    const z3SetupNames = ["Detect Python version and patch level", "Cache Z3 Python virtualenv", "Cache pip", "Install Z3"] as const;

    for (const name of z3SetupNames) {
      const idx = stepIndexByName(steps, name);
      expect(idx, `${name} should exist after oracle check`).toBeGreaterThan(checkIdx);
      const condition = steps[idx]?.if ?? "";
      expect(condition, `${name} should gate on mutation-oracles.outputs.ready`).toContain(
        "steps.mutation-oracles.outputs.ready != 'true'",
      );
      expect(condition, `${name} should not gate solely on download-oracles outcome`).not.toContain("download-oracles");
    }

    for (const name of ["Cache pip", "Install Z3"] as const) {
      const idx = stepIndexByName(steps, name);
      expect(steps[idx]?.if, `${name} should also check z3-venv-cache hit`).toContain("steps.z3-venv-cache.outputs.cache-hit != 'true'");
    }

    const verifyStep = steps.find((step) => step.name === "Verify full mutation fidelity");
    expect(verifyStep).not.toBeUndefined();
    expect(verifyStep?.env?.MUTATION_PYTHON).toBe(
      "$" + "{{ steps.mutation-oracles.outputs.ready == 'true' && 'python3' || 'formal/.venv/bin/python' }}",
    );
    expect(verifyStep?.env?.TAXHARNESS_REQUIRE_ORACLE_CAPTURE).toBe(
      "$" + "{{ steps.mutation-oracles.outputs.ready == 'true' && '1' || '0' }}",
    );
    expect(verifyStep?.run ?? "").toContain('--python "$MUTATION_PYTHON"');
    expect(verifyStep?.run ?? "").not.toContain("--python formal/.venv/bin/python");
  });

  it("preserves uncached formal settings, SHA-pinned actions, and persist-credentials: false", () => {
    expect(raw).not.toContain("TAXHARNESS_PROOF_CACHE");
    for (const jobId of ["formal-reference", "formal-mutation"]) {
      expect(jobs[jobId]?.env?.TAXHARNESS_FORMAL_NOCACHE).toBe("1");
    }

    const usesLines = raw
      .split(/\r\n|\r|\n/)
      .map((line) => line.trim())
      .filter((line) => line.startsWith("uses:") || line.startsWith("- uses:"))
      .map((line) => line.replace(/^-?\s*uses:\s*/, ""));
    expect(usesLines.length).toBeGreaterThan(0);
    for (const ref of usesLines) {
      if (ref.startsWith("./")) continue;
      expect(ref, `external action ${ref} must be SHA-pinned`).toMatch(PINNED_ACTION_REF);
    }

    let checkoutCount = 0;
    for (const job of Object.values(jobs)) {
      for (const step of job.steps ?? []) {
        if (step.uses?.startsWith("actions/checkout@")) {
          checkoutCount += 1;
          expect(step.with?.["persist-credentials"]).toBe(false);
        }
      }
    }
    expect(checkoutCount).toBeGreaterThan(0);
  });
});
