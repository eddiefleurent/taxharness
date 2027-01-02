import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = process.cwd();
const WORKFLOW_PATH = ".github/workflows/oracle-nightly.yml";
const PINNED_ACTION_REF = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}\s+#\s*v\S+$/;
const SCRIPT_INVOCATION = /\bbun\s+((?:scripts|formal)\/[^\s"'|;&]+\.ts)\b/g;

interface WorkflowStep {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
}

interface WorkflowJob {
  name?: string;
  if?: string;
  "runs-on"?: string;
  "timeout-minutes"?: number;
  permissions?: Record<string, string>;
  env?: Record<string, string>;
  steps?: WorkflowStep[];
}

interface DispatchInput {
  description?: string;
  type?: string;
  default?: unknown;
}

interface WorkflowDocument {
  name?: string;
  on?: { schedule?: Array<{ cron?: string }>; workflow_dispatch?: { inputs?: Record<string, DispatchInput> } };
  permissions?: Record<string, string>;
  concurrency?: { group?: string; "cancel-in-progress"?: boolean };
  jobs?: Record<string, WorkflowJob>;
}

function loadWorkflowRaw(): string {
  return readFileSync(join(ROOT, WORKFLOW_PATH), "utf8");
}

function loadWorkflow(): WorkflowDocument {
  return parse(loadWorkflowRaw()) as WorkflowDocument;
}

function extractRawUsesLines(raw: string): string[] {
  const uses: string[] = [];
  for (const line of raw.split(/\r\n|\r|\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^(?:-\s+)?uses:\s*(.+?)\s*$/.exec(trimmed);
    if (match?.[1]) uses.push(match[1]);
  }
  return uses;
}

function extractScriptReferences(workflow: WorkflowDocument): string[] {
  const refs = new Set<string>();
  for (const job of Object.values(workflow.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      const run = step.run ?? "";
      for (const match of run.matchAll(SCRIPT_INVOCATION)) {
        if (match[1]) refs.add(match[1]);
      }
    }
  }
  return [...refs].sort();
}

function extractFlagsForScript(workflow: WorkflowDocument, scriptPath: string): string[] {
  const flags = new Set<string>();
  for (const job of Object.values(workflow.jobs ?? {})) {
    for (const step of job.steps ?? []) {
      for (const line of (step.run ?? "").split(/\r\n|\r|\n/)) {
        if (!line.includes(`bun ${scriptPath}`)) continue;
        const afterScript = line.slice(line.indexOf(scriptPath) + scriptPath.length).split("|")[0] ?? "";
        for (const match of afterScript.matchAll(/\s(--[a-z][a-z0-9-]*)/g)) {
          if (match[1]) flags.add(match[1]);
        }
      }
    }
  }
  return [...flags].sort();
}

describe("oracle-nightly workflow contract", () => {
  const raw = loadWorkflowRaw();
  const workflow = loadWorkflow();
  const jobs = workflow.jobs ?? {};

  it("enforces read-only permissions, schedule and workflow_dispatch triggers, and non-canceling concurrency", () => {
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.concurrency?.group).toBe("oracle-nightly");
    expect(workflow.concurrency?.["cancel-in-progress"]).toBe(false);

    const schedules = workflow.on?.schedule ?? [];
    expect(schedules.length).toBeGreaterThanOrEqual(1);
    for (const entry of schedules) {
      expect(entry.cron).toMatch(/^\S+\s+\S+\s+\S+\s+\S+\s+\S+$/);
    }

    const inputs = workflow.on?.workflow_dispatch?.inputs ?? {};
    expect(inputs.run_policyengine?.type).toBe("boolean");
    expect(inputs.run_taxcalcbench?.type).toBe("boolean");
  });

  it("sets read-only permissions and finite timeout-minutes on every job", () => {
    expect(Object.keys(jobs)).toEqual(["policyengine-oracle", "taxcalcbench-eval"]);
    for (const [jobId, job] of Object.entries(jobs)) {
      expect(job.permissions, `${jobId} permissions`).toEqual({ contents: "read" });
      expect(Number.isInteger(job["timeout-minutes"]), `${jobId} timeout-minutes integer`).toBe(true);
      expect(job["timeout-minutes"], `${jobId} timeout-minutes positive`).toBeGreaterThan(0);
      expect(job["timeout-minutes"], `${jobId} timeout-minutes bounded`).toBeLessThanOrEqual(90);
    }
  });

  it("pins every external action to a 40-char SHA with a version comment and disables checkout credential persistence", () => {
    const usesLines = extractRawUsesLines(raw);
    expect(usesLines.length).toBeGreaterThan(0);
    for (const ref of usesLines) {
      if (ref.startsWith("./")) continue;
      expect(ref, `unpinned action: ${ref}`).toMatch(PINNED_ACTION_REF);
    }

    for (const [jobId, job] of Object.entries(jobs)) {
      const checkouts = (job.steps ?? []).filter((step) => step.uses?.startsWith("actions/checkout@"));
      expect(checkouts.length, `${jobId} checkout step`).toBe(1);
      expect(checkouts[0]?.with?.["persist-credentials"], `${jobId} persist-credentials`).toBe(false);
    }
  });

  it("never interpolates workflow inputs directly inside run shell blocks", () => {
    for (const [jobId, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        expect(step.run ?? "", `${jobId}/${step.name ?? "step"}`).not.toContain("${{ inputs.");
      }
    }
  });

  it("references existing scripts and invokes supported CLI flags", () => {
    const scripts = extractScriptReferences(workflow);
    expect(scripts).toEqual([
      "scripts/eval/taxcalcbench/run-tcb.ts",
      "scripts/oracles/oracle-external.ts",
      "scripts/oracles/oracle-multi-state.ts",
    ]);

    for (const script of scripts) {
      expect(existsSync(join(ROOT, script)), `missing script: ${script}`).toBe(true);
      const help = spawnSync("bun", [script, "--help"], { cwd: ROOT, encoding: "utf8" });
      expect(help.status, `${script} --help exit status`).toBe(0);
      const usage = `${help.stdout}\n${help.stderr}`;
      for (const flag of extractFlagsForScript(workflow, script)) {
        expect(usage, `${script} should support ${flag}`).toContain(flag);
      }
    }
  });

  it("runs all requested PolicyEngine-US sweeps and uploads artifacts for both jobs", () => {
    const peRuns = (jobs["policyengine-oracle"]?.steps ?? []).map((step) => step.run ?? "");
    expect(peRuns.some((cmd) => cmd.includes("scripts/oracles/oracle-external.ts --live"))).toBe(true);
    expect(peRuns.some((cmd) => cmd.includes("scripts/oracles/oracle-external.ts --pass-through --live"))).toBe(true);
    expect(peRuns.some((cmd) => cmd.includes("scripts/oracles/oracle-multi-state.ts --live"))).toBe(true);

    const tcbSteps = jobs["taxcalcbench-eval"]?.steps ?? [];
    const popplerIndex = tcbSteps.findIndex((step) => step.uses === "./.github/actions/setup-poppler");
    const evalIndex = tcbSteps.findIndex((step) => step.id === "tcb-eval");
    expect(popplerIndex, "taxcalcbench-eval setup-poppler step missing").toBeGreaterThanOrEqual(0);
    expect(evalIndex).toBeGreaterThan(popplerIndex);
    const tcbRuns = tcbSteps.map((step) => step.run ?? "").join("\n");
    expect(tcbRuns).not.toContain("apt-get install -y poppler-utils");
    expect(tcbRuns).toContain("scripts/eval/taxcalcbench/run-tcb.ts --tcb");
    expect(tcbRuns).toContain("--no-pdf");
    expect(tcbRuns).toContain("--baseline");
    expect(tcbRuns).toContain("--record-baseline");

    for (const jobId of ["policyengine-oracle", "taxcalcbench-eval"]) {
      const uploadSteps = (jobs[jobId]?.steps ?? []).filter((step) => step.uses?.startsWith("actions/upload-artifact@"));
      expect(uploadSteps.length, `${jobId} upload-artifact`).toBe(1);
    }
  });
});
