import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { createStdioToolDispatcher } from "../../src/mcp/stdio-dispatch.js";
import { app, type Env } from "../../src/server/app.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { workspaceDocumentReadiness } from "../../src/ui/draft/return-state.js";
import { ReadSchema } from "../../src/ui/hub/hub-client.js";
import { createHousehold, createHubReturn } from "../../src/workspace/hub.js";

const CODE = "EXTRACTION_NEEDS_REVIEW";
const NOW = "2026-05-01T00:00:00.000Z";
const YEARS = [2024, 2025] as const;
type Step = "submit" | "confirm" | "unconfirm" | "undo" | "redo";
const HISTORIES: ReadonlyArray<{ steps: readonly Step[]; blocked: boolean }> = [
  { steps: [], blocked: false },
  { steps: ["submit"], blocked: true },
  { steps: ["submit", "submit"], blocked: true },
  { steps: ["submit", "confirm"], blocked: false },
  { steps: ["submit", "confirm", "unconfirm"], blocked: true },
  { steps: ["submit", "confirm", "submit"], blocked: true },
  { steps: ["submit", "confirm", "undo"], blocked: true },
  { steps: ["submit", "confirm", "undo", "redo"], blocked: false },
  { steps: ["submit", "undo"], blocked: false },
  { steps: ["submit", "undo", "redo"], blocked: true },
];
const HTTP_EXPORTS = ["/api/export/sheet", "/api/export/txf", "/api/export/pdf", "/api/export/pdf?mode=transfer-sheet"] as const;
const WORKPAPERS = [
  { mode: "redacted" },
  { mode: "full" },
  { mode: "full", includeFilingPacket: true },
] as const;

type TemplateLoader = (body: Record<string, unknown>) => Env["LOAD_OFFICIAL_IRS_TEMPLATE"];
interface Verdict {
  blocked: boolean;
  codes: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function reasonCodes(payload: unknown): string[] {
  const reasons = isRecord(payload) && Array.isArray(payload.reasons) ? payload.reasons : [];
  return reasons.map((reason: unknown) => (isRecord(reason) ? String(reason.code) : "invalid"));
}

function startingReturn(taxYear: number): Record<string, unknown> {
  return {
    taxYear,
    filingStatus: "single",
    state: "TX",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Example Co", box1WagesCents: 8_000_000, box2FedWithheldCents: 2_000_000 }],
    capitalLots: [{
      id: "lot", broker: "Broker", description: "TEST LOT", source: "1099-b", term: "short",
      covered: false, proceedsCents: 200_000, costBasisCents: 150_000,
    }],
  };
}

async function callTool(name: string, args: Record<string, unknown>): Promise<{ isError: boolean; payload: unknown }> {
  const tools = new Map(resolveStdioTools(true).map((tool) => [tool.name, tool]));
  const outcome = await createStdioToolDispatcher(true, tools)(name, args);
  assert.equal(outcome.kind, "result", `${name} must return a tool result`);
  const result = outcome.kind === "result" && isRecord(outcome.result) ? outcome.result : {};
  const content: unknown = Array.isArray(result.content) ? result.content[0] : null;
  const payload: unknown = JSON.parse(isRecord(content) ? String(content.text) : "null");
  return { isError: result.isError === true, payload };
}

async function applyStep(workspace: string, step: Step, index: number): Promise<void> {
  const [name, args] =
    step === "submit"
      ? ["taxharness_submit_extraction", { documents: [{ documentId: `scan-${index}`, pageNumber: 1, legibility: "illegible" }] }]
      : step === "confirm" || step === "unconfirm"
        ? ["taxharness_workspace_confirm", { [`${step}Warnings`]: [CODE] }]
        : [`taxharness_workspace_${step}`, {}];
  const applied = await callTool(String(name), { workspace, ...(isRecord(args) ? args : {}) });
  assert.equal(applied.isError, false, `${step} failed: ${JSON.stringify(applied.payload)}`);
}

async function toolVerdict(name: string, args: Record<string, unknown>): Promise<Verdict> {
  const { isError, payload } = await callTool(name, args);
  return { blocked: isError, codes: reasonCodes(payload) };
}

async function httpVerdict(env: Env, path: string, body: unknown): Promise<Verdict> {
  const response = await app.request(`http://localhost${path}`, {
    method: "POST",
    headers: { host: "localhost", "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
    body: JSON.stringify(body),
  }, env);
  if (response.status === 200) return { blocked: false, codes: [] };
  const payload: unknown = await response.json();
  assert.equal(response.status, 422, `${path} answered ${response.status}: ${JSON.stringify(payload)}`);
  assert.equal(isRecord(payload) ? payload.error : null, "export_blocked_not_ready", `${path} error code`);
  assert.equal(response.headers.get("X-TaxHarness-Readiness"), "draft", `${path} readiness header`);
  assert.equal(response.headers.get("X-TaxHarness-Readiness-Reasons"), CODE, `${path} readiness reasons header`);
  return { blocked: true, codes: reasonCodes(payload) };
}

async function verdicts(root: string, workspace: string, taxYear: number, loader: TemplateLoader): Promise<Map<string, Verdict>> {
  const seen = new Map<string, Verdict>();
  const hubPath = `/api/hub/workspaces/${workspace}`;
  const headers = { host: "localhost", "x-taxharness-request": "1" };
  const read = await app.request(`http://localhost${hubPath}`, { headers }, { TAXHARNESS_HUB_ROOT: root });
  assert.equal(read.status, 200, "workspace read");
  const { input, extractionReviews } = ReadSchema.parse(await read.json());
  const { readiness } = workspaceDocumentReadiness(input, calculateReturn(input), "TX", null, extractionReviews);
  seen.set("ui readiness", { blocked: readiness?.status !== "ready", codes: (readiness?.reasons ?? []).map(({ code }) => code) });

  const load = loader({ ...input });
  const env: Env = { TAXHARNESS_HUB_ROOT: root, ...(load ? { LOAD_OFFICIAL_IRS_TEMPLATE: load } : {}) };
  const routes = taxYear === 2025 ? [...HTTP_EXPORTS, "/api/export/pdf?form=8949"] : HTTP_EXPORTS;
  for (const route of routes) {
    const path = `${route}${route.includes("?") ? "&" : "?"}workspace=${workspace}`;
    seen.set(`http ${route}`, await httpVerdict(env, path, input));
  }
  for (const body of WORKPAPERS) {
    seen.set(`http workpaper ${JSON.stringify(body)}`, await httpVerdict(env, `${hubPath}/workpaper`, body));
  }

  const outputDir = mkdtempSync(join(root, "..", "out-"));
  seen.set("mcp transfer sheet", await toolVerdict("taxharness_transfer_sheet", { workspace }));
  seen.set("mcp txf", await toolVerdict("taxharness_txf", { workspace }));
  for (const mode of ["redacted", "full"]) {
    const args = { workspace, mode, outputPath: join(outputDir, `${mode}.zip`) };
    seen.set(`mcp workpaper ${mode}`, await toolVerdict("taxharness_workspace_export_workpaper", args));
  }
  if (taxYear !== 2025) seen.set("mcp filing packet", await toolVerdict("taxharness_filing_packet", { workspace, outputDir }));
  return seen;
}

export async function verifyExtractionReviewParity(loader: TemplateLoader): Promise<number> {
  const previousRoot = process.env.TAXHARNESS_WORKSPACE_DIR;
  const base = realpathSync(mkdtempSync(join(tmpdir(), "export-gate-review-")));
  const root = join(base, "ws");
  mkdirSync(root, { mode: 0o700 });
  process.env.TAXHARNESS_WORKSPACE_DIR = root;
  let checked = 0;
  try {
    const householdId = createHousehold(root, "Example", NOW).id;
    for (const taxYear of YEARS) {
      for (const { steps, blocked } of HISTORIES) {
        const label = `${taxYear} [${steps.join(", ")}]`;
        const created = createHubReturn(root, { householdId, taxYear, label: "Example", input: startingReturn(taxYear), now: NOW });
        for (const [index, step] of steps.entries()) await applyStep(created.workspaceId, step, index);
        for (const [surface, seen] of await verdicts(root, created.workspaceId, taxYear, loader)) {
          assert.deepEqual(seen, { blocked, codes: blocked ? [CODE] : [] }, `${label}: ${surface}`);
          checked++;
        }
      }
    }
  } finally {
    if (previousRoot === undefined) delete process.env.TAXHARNESS_WORKSPACE_DIR;
    else process.env.TAXHARNESS_WORKSPACE_DIR = previousRoot;
    rmSync(base, { recursive: true, force: true });
  }
  return checked;
}
