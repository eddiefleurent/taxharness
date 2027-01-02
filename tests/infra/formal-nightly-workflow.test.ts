import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = process.cwd();
const WORKFLOW_PATH = ".github/workflows/formal-nightly.yml";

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
  steps?: WorkflowStep[];
}

interface WorkflowDocument {
  jobs?: Record<string, WorkflowJob>;
}

function loadNightlyJobs(): Record<string, WorkflowJob> {
  const doc = parse(readFileSync(join(ROOT, WORKFLOW_PATH), "utf8")) as WorkflowDocument;
  return doc.jobs ?? {};
}

function stepIndexByName(steps: WorkflowStep[], name: string): number {
  return steps.findIndex((step) => step.name === name);
}

describe("formal-nightly workflow invariants", () => {
  const jobs = loadNightlyJobs();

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

  it("downloads mutation oracles before gating Z3 venv setup and selects python based on download outcome", () => {
    const steps = jobs["formal-mutation"]?.steps ?? [];
    const downloadIdx = stepIndexByName(steps, "Download mutation Z3 oracles");
    expect(downloadIdx).toBeGreaterThanOrEqual(0);
    const downloadStep = steps[downloadIdx];
    expect(downloadStep?.id).toBe("download-oracles");
    expect(downloadStep?.["continue-on-error"]).toBe(true);
    expect(downloadStep?.with?.name).toBe("mutation-oracles");

    const z3SetupNames = ["Detect Python version and patch level", "Cache Z3 Python virtualenv", "Cache pip", "Install Z3"] as const;

    for (const name of z3SetupNames) {
      const idx = stepIndexByName(steps, name);
      expect(idx, `${name} should exist`).toBeGreaterThan(downloadIdx);
      const condition = steps[idx]?.if ?? "";
      expect(condition, `${name} should gate on download-oracles.outcome`).toContain("steps.download-oracles.outcome != 'success'");
      expect(condition, `${name} must not gate on download-oracles.conclusion`).not.toContain("conclusion");
    }

    for (const name of ["Cache pip", "Install Z3"] as const) {
      const idx = stepIndexByName(steps, name);
      expect(steps[idx]?.if, `${name} should also check z3-venv-cache hit`).toContain("steps.z3-venv-cache.outputs.cache-hit != 'true'");
    }

    const verifyStep = steps.find((step) => step.name === "Verify full mutation fidelity");
    expect(verifyStep).not.toBeUndefined();
    expect(verifyStep?.env?.MUTATION_PYTHON).toBe(
      "$" + "{{ steps.download-oracles.outcome == 'success' && 'python3' || 'formal/.venv/bin/python' }}",
    );
    expect(verifyStep?.env?.TAXHARNESS_REQUIRE_ORACLE_CAPTURE).toBe(
      "$" + "{{ steps.download-oracles.outcome == 'success' && '1' || '0' }}",
    );
    expect(verifyStep?.run ?? "").toContain('--python "$MUTATION_PYTHON"');
    expect(verifyStep?.run ?? "").not.toContain("--python formal/.venv/bin/python");
  });
});
