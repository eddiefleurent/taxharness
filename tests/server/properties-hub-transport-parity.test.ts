import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { readCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createApp, type Env } from "../../src/server/app.js";
import { localTemplatePath } from "../../src/server/paths.js";
import { readHubIndexAt } from "../../src/workspace/hub.js";

const NOW = "2026-05-01T00:00:00.000Z";
const REPO_ROOT = resolve(process.cwd());
const SECRET = "Jordan Example";
const LOOPBACK = { host: "127.0.0.1:8787", "x-taxharness-request": "1", "content-type": "application/json" };
const app = createApp();

const bases: string[] = [];
function tempBase(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-hub-parity-")));
  bases.push(base);
  return base;
}
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function caReturnInput(taxYear: number, wagesCents: number) {
  return {
    taxYear,
    filingStatus: "single",
    state: "CA",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: SECRET, box1WagesCents: wagesCents, box2FedWithheldCents: 1_500_000 }],
  };
}

async function callMcp(root: string, name: string, args: Record<string, unknown>) {
  const result = await dispatchWorkspaceTool(name, args, { root, now: () => NOW });
  const payload = JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
  return { isError: result.isError === true, payload };
}

function localTemplateEnv(root: string): Env {
  return {
    TAXHARNESS_HUB_ROOT: root,
    LOAD_OFFICIAL_IRS_TEMPLATE: async (key, taxYear) => {
      const path = localTemplatePath(REPO_ROOT, taxYear ?? 2025, key);
      return existsSync(path) ? new Uint8Array(await readFile(path)) : undefined;
    },
    LOAD_OFFICIAL_STATE_TEMPLATE: async (key, taxYear) => {
      const path = localTemplatePath(REPO_ROOT, taxYear ?? 2025, key, true);
      return existsSync(path) ? new Uint8Array(await readFile(path)) : undefined;
    },
  };
}

async function callHttp(root: string, method: string, path: string, body?: unknown) {
  const response = await app.request(
    path,
    { method, headers: LOOPBACK, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) },
    localTemplateEnv(root),
  );
  const type = response.headers.get("content-type") ?? "";
  const payload = type.includes("json") ? ((await response.json()) as unknown) : new Uint8Array(await response.arrayBuffer());
  return { status: response.status, payload };
}

function hasLocal2025CaTemplates(): boolean {
  const required = [
    localTemplatePath(REPO_ROOT, 2025, "f1040"),
    localTemplatePath(REPO_ROOT, 2025, "f1040sb"),
    localTemplatePath(REPO_ROOT, 2025, "f1040sd"),
    localTemplatePath(REPO_ROOT, 2025, "f8949"),
    localTemplatePath(REPO_ROOT, 2025, "ca_540", true),
  ];
  return required.every((path) => existsSync(path));
}

const EntryIdSchema = z.object({ householdId: z.string(), entry: z.object({ workspaceId: z.string() }) });
const DiffLineSchema = z.strictObject({
  key: z.string(),
  label: z.string(),
  beforeCents: z.number().int(),
  afterCents: z.number().int(),
  deltaCents: z.number().int(),
});
const CanonicalDiffSchema = z.object({
  before: z.strictObject({ workspaceId: z.string(), taxYear: z.number().int() }),
  after: z.strictObject({ workspaceId: z.string(), taxYear: z.number().int() }),
  changed: z.number().int(),
  lines: z.array(DiffLineSchema),
});

describe("Returns Hub cross-transport parity (MCP vs HTTP)", () => {
  it("rejects malformed, unknown-key, duplicate-ID, and wrong-year inputs on create and amendment across both transports without writing files", async () => {
    const base = tempBase();
    const root = join(base, "ws");

    const parent = await callHttp(root, "POST", "/api/hub/workspaces", {
      householdLabel: "Parity Home",
      taxYear: 2025,
      label: "2025 Original",
      input: caReturnInput(2025, 10_000_000),
    });
    expect(parent.status).toBe(201);
    const { householdId, entry: parentEntry } = EntryIdSchema.parse(parent.payload);
    const baselineDirs = readdirSync(root).sort();
    const baselineRevision = readHubIndexAt(root).revision;

    const invalidInputs: Array<[string, Record<string, unknown>]> = [
      ["malformed filingStatus", { ...caReturnInput(2025, 9_000_000), filingStatus: "not-a-status" }],
      ["unknown top-level key", { ...caReturnInput(2025, 9_000_000), bogusUnknownField: 123 }],
      [
        "duplicate collection id",
        {
          ...caReturnInput(2025, 9_000_000),
          w2s: [
            { id: "w1", owner: "primary", employer: SECRET, box1WagesCents: 5_000_000, box2FedWithheldCents: 0 },
            { id: "w1", owner: "primary", employer: SECRET, box1WagesCents: 4_000_000, box2FedWithheldCents: 0 },
          ],
        },
      ],
      ["wrong taxYear", caReturnInput(2024, 9_000_000)],
    ];

    for (const [label, badInput] of invalidInputs) {
      const httpCreate = await callHttp(root, "POST", "/api/hub/workspaces", {
        householdId,
        taxYear: 2025,
        label: `HTTP ${label}`,
        input: badInput,
      });
      expect(httpCreate.status, `HTTP create should reject ${label}`).toBe(422);
      expect(JSON.stringify(httpCreate.payload)).not.toContain(SECRET);

      const httpAmend = await callHttp(root, "POST", "/api/hub/workspaces", {
        householdId,
        taxYear: 2025,
        label: `HTTP amend ${label}`,
        amendedFrom: parentEntry.workspaceId,
        input: badInput,
      });
      expect(httpAmend.status, `HTTP amendment should reject ${label}`).toBe(422);
      expect(JSON.stringify(httpAmend.payload)).not.toContain(SECRET);

      const mcpCreate = await callMcp(root, "taxharness_hub_manage", {
        action: "create_return",
        householdId,
        taxYear: 2025,
        label: `MCP ${label}`,
        input: badInput,
      });
      expect(mcpCreate.isError, `MCP create_return should reject ${label}`).toBe(true);
      expect(JSON.stringify(mcpCreate.payload)).not.toContain(SECRET);

      const mcpAmend = await callMcp(root, "taxharness_hub_manage", {
        action: "create_amendment",
        workspace: parentEntry.workspaceId,
        label: `MCP amend ${label}`,
        input: badInput,
      });
      expect(mcpAmend.isError, `MCP create_amendment should reject ${label}`).toBe(true);
      expect(JSON.stringify(mcpAmend.payload)).not.toContain(SECRET);
    }

    expect(readdirSync(root).sort()).toEqual(baselineDirs);
    expect(readHubIndexAt(root).revision).toBe(baselineRevision);
  });

  it("returns identical canonical diff line DTOs with beforeCents, afterCents, and deltaCents across HTTP and MCP", async () => {
    const base = tempBase();
    const root = join(base, "ws");

    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 400_000 }), fc.integer({ min: 0, max: 400_000 }), async (dollarsA, dollarsB) => {
        const wagesA = dollarsA * 100;
        const wagesB = dollarsB * 100;
        const first = await callMcp(root, "taxharness_hub_manage", {
          action: "create_return",
          householdLabel: "Diff Home",
          taxYear: 2025,
          label: "Return A",
          input: caReturnInput(2025, wagesA),
        });
        expect(first.isError).toBe(false);
        const { householdId, entry: entryA } = EntryIdSchema.parse(first.payload);

        const second = await callHttp(root, "POST", "/api/hub/workspaces", {
          householdId,
          taxYear: 2025,
          label: "Return B",
          input: caReturnInput(2025, wagesB),
        });
        expect(second.status).toBe(201);
        const { entry: entryB } = EntryIdSchema.parse(second.payload);

        const httpDiff = await callHttp(root, "GET", `/api/hub/workspaces/${entryB.workspaceId}/diff?against=${entryA.workspaceId}`);
        expect(httpDiff.status).toBe(200);
        const parsedHttp = CanonicalDiffSchema.parse(httpDiff.payload);

        const mcpLineage = await callMcp(root, "taxharness_hub_lineage", { workspace: entryB.workspaceId, against: entryA.workspaceId });
        expect(mcpLineage.isError).toBe(false);
        const parsedMcp = CanonicalDiffSchema.parse(mcpLineage.payload.diff);

        expect(parsedMcp.before).toEqual(parsedHttp.before);
        expect(parsedMcp.after).toEqual(parsedHttp.after);
        expect(parsedMcp.changed).toBe(parsedHttp.changed);
        expect(parsedMcp.lines).toEqual(parsedHttp.lines);
        expect(parsedMcp.lines.find((line) => line.key === "wages")).toEqual({
          key: "wages",
          label: "Wages",
          beforeCents: wagesA,
          afterCents: wagesB,
          deltaCents: wagesB - wagesA,
        });
      }),
      { numRuns: 5 },
    );
  });

  it("shares runner checkoffs read and update persistence across MCP and HTTP", async () => {
    const base = tempBase();
    const root = join(base, "ws");

    const created = await callHttp(root, "POST", "/api/hub/workspaces", {
      householdLabel: "Checkoffs Home",
      taxYear: 2025,
      label: "2025",
      input: caReturnInput(2025, 10_000_000),
    });
    expect(created.status).toBe(201);
    const { entry } = EntryIdSchema.parse(created.payload);

    const initialMcp = await callMcp(root, "taxharness_hub_manage", { action: "read_checkoffs", workspace: entry.workspaceId });
    expect(initialMcp.isError).toBe(false);
    expect(initialMcp.payload).toEqual({ workspace: entry.workspaceId, checkoffs: {} });

    const mcpUpdate = await callMcp(root, "taxharness_hub_manage", {
      action: "update_checkoffs",
      workspace: entry.workspaceId,
      checkoffs: { provider: "freetaxusa", set: { abc123: "def456", row2: "val2" }, remove: [] },
    });
    expect(mcpUpdate.isError).toBe(false);
    expect(mcpUpdate.payload).toEqual({ workspace: entry.workspaceId, checkoffs: { freetaxusa: { abc123: "def456", row2: "val2" } } });

    const httpRead = await callHttp(root, "GET", `/api/hub/workspaces/${entry.workspaceId}`);
    expect(httpRead.status).toBe(200);
    expect(z.object({ checkoffs: z.record(z.string(), z.record(z.string(), z.string())) }).parse(httpRead.payload).checkoffs).toEqual({
      freetaxusa: { abc123: "def456", row2: "val2" },
    });

    const httpPatch = await callHttp(root, "PATCH", `/api/hub/workspaces/${entry.workspaceId}`, {
      checkoffs: { provider: "freetaxusa", set: { row3: "val3" }, remove: ["abc123"] },
    });
    expect(httpPatch.status).toBe(200);
    expect(httpPatch.payload).toEqual({ checkoffs: { freetaxusa: { row2: "val2", row3: "val3" } } });

    const mcpReadAfter = await callMcp(root, "taxharness_hub_manage", { action: "read_checkoffs", workspace: entry.workspaceId });
    expect(mcpReadAfter.isError).toBe(false);
    expect(mcpReadAfter.payload).toEqual({ workspace: entry.workspaceId, checkoffs: { freetaxusa: { row2: "val2", row3: "val3" } } });

    const badMcp = await callMcp(root, "taxharness_hub_manage", {
      action: "update_checkoffs",
      workspace: entry.workspaceId,
      checkoffs: { provider: "unknown-provider", set: {}, remove: [] },
    });
    expect(badMcp.isError).toBe(true);
    const badHttp = await callHttp(root, "PATCH", `/api/hub/workspaces/${entry.workspaceId}`, {
      checkoffs: { provider: "unknown-provider", set: {}, remove: [] },
    });
    expect(badHttp.status).toBe(400);
  });

  it("exports matching workpaper bundles with identical filing-packet PDF page counts on MCP and HTTP and blocks redacted PDFs on both", async () => {
    const base = tempBase();
    const root = join(base, "ws");

    const taxYear = hasLocal2025CaTemplates() ? 2025 : 2024;
    const created = await callHttp(root, "POST", "/api/hub/workspaces", {
      householdLabel: "Workpaper Home",
      taxYear,
      label: `${taxYear} CA`,
      input: caReturnInput(taxYear, 10_000_000),
    });
    expect(created.status).toBe(201);
    const { entry } = EntryIdSchema.parse(created.payload);

    const mcpRedacted = await callMcp(root, "taxharness_workspace_export_workpaper", {
      workspace: entry.workspaceId,
      mode: "redacted",
      includeFilingPacket: true,
      outputDir: join(base, "redacted-out"),
    });
    expect(mcpRedacted.isError).toBe(true);
    const httpRedacted = await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, {
      mode: "redacted",
      includeFilingPacket: true,
    });
    expect(httpRedacted.status).toBe(422);

    const mcpExport = await callMcp(root, "taxharness_workspace_export_workpaper", {
      workspace: entry.workspaceId,
      mode: "full",
      includeFilingPacket: true,
      outputDir: join(base, "mcp-out"),
    });
    expect(mcpExport.isError, JSON.stringify(mcpExport.payload)).toBe(false);
    const mcpZipBytes = new Uint8Array(readFileSync(String(mcpExport.payload.path)));

    const httpExport = await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, {
      mode: "full",
      includeFilingPacket: true,
    });
    expect(httpExport.status).toBe(200);
    const httpZipBytes = httpExport.payload;
    if (!(httpZipBytes instanceof Uint8Array)) throw new Error("expected HTTP zip bytes");

    const mcpZip = readCanonicalZip(mcpZipBytes);
    const httpZip = readCanonicalZip(httpZipBytes);
    expect(mcpZip.ok).toBe(true);
    expect(httpZip.ok).toBe(true);
    if (!mcpZip.ok || !httpZip.ok) return;

    expect(mcpZip.entries.map((item) => item.path)).toEqual(httpZip.entries.map((item) => item.path));
    const mcpPdfEntry = mcpZip.entries.find((item) => item.path === "filing-packet.pdf");
    const httpPdfEntry = httpZip.entries.find((item) => item.path === "filing-packet.pdf");
    expect(mcpPdfEntry?.path).toBe("filing-packet.pdf");
    expect(httpPdfEntry?.path).toBe("filing-packet.pdf");
    if (!mcpPdfEntry || !httpPdfEntry) return;

    const mcpPdf = await PDFDocument.load(mcpPdfEntry.bytes);
    const httpPdf = await PDFDocument.load(httpPdfEntry.bytes);
    expect(mcpPdf.getPageCount()).toBe(httpPdf.getPageCount());
    if (taxYear === 2025) {
      expect(mcpPdf.getPageCount()).toBe(14);
      expect(httpPdf.getPageCount()).toBe(14);
    }

    const mcpVerify = await callMcp(root, "taxharness_workpaper_verify", { bundlePath: String(mcpExport.payload.path) });
    expect(mcpVerify.isError).toBe(false);
    expect(mcpVerify.payload).toMatchObject({ ok: true, mode: "full", recomputation: { status: "match", driftCents: 0 } });
  });
});
