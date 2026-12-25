import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { readCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createApp } from "../../src/server/app.js";
import { createHousehold, createHubReturn } from "../../src/workspace/hub.js";

const NOW = "2026-05-01T00:00:00.000Z";
const SECRET_EMPLOYER = "Jordan Example Corp";
const LOOPBACK = { host: "127.0.0.1:8787", "x-taxharness-request": "1" };
const app = createApp();
const bases: string[] = [];

function tempBase(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-workpaper-gate-")));
  bases.push(base);
  return base;
}

afterEach(() => {
  for (const base of bases) rmSync(base, { recursive: true, force: true });
  bases.length = 0;
});

async function callMcp(root: string, name: string, args: Record<string, unknown>) {
  const result = await dispatchWorkspaceTool(name, args, { root, now: () => NOW });
  const payload = JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
  return { isError: result.isError === true, payload };
}

async function callHttp(root: string, method: string, path: string, body?: unknown) {
  const isBinary = body instanceof Uint8Array;
  const init: RequestInit = {
    method,
    headers: { ...LOOPBACK, ...(body !== undefined && !isBinary ? { "content-type": "application/json" } : {}) },
    ...(isBinary ? { body: body.slice() } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  const response = await app.request(path, init, { TAXHARNESS_HUB_ROOT: root });
  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("json")
    ? ((await response.json()) as Record<string, unknown>)
    : new Uint8Array(await response.arrayBuffer());
  return { status: response.status, payload };
}

function readyBaseInput(taxYear: number, wagesCents: number) {
  return {
    taxYear,
    filingStatus: "single",
    state: "TX",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w-base",
        owner: "primary",
        employer: SECRET_EMPLOYER,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.floor(wagesCents / 5),
      },
    ],
  };
}

function formatDollars(cents: number): string {
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

async function submitPoorLegibilityW2(root: string, workspace: string, wagesCents: number, legibility: string) {
  const result = await dispatchLocalSubmitExtraction(
    {
      workspace,
      documents: [
        {
          sourcePath: "/tmp/poor-w2.pdf",
          pageNumber: 1,
          legibility,
          w2s: [
            {
              payerOrEmployerName: "Acme Poor Scan LLC",
              box1Wages: formatDollars(wagesCents),
              box2FedWithheld: formatDollars(Math.floor(wagesCents / 5)),
            },
          ],
        },
      ],
    },
    { root },
  );
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

describe("workpaper export extraction review gate", () => {
  it("blocks MCP full/redacted and HTTP workpaper exports until EXTRACTION_NEEDS_REVIEW is confirmed, then verifies ready bundles", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1_000_000, max: 8_000_000 }),
        fc.constantFrom("full", "redacted"),
        fc.constantFrom("poor", "degraded", "unclear"),
        async (wagesCents, mode, legibility) => {
          const base = tempBase();
          const root = join(base, "ws");
          const hh = createHousehold(root, "Gate Household", NOW).id;
          const entry = createHubReturn(root, {
            householdId: hh,
            taxYear: 2024,
            label: "2024",
            input: readyBaseInput(2024, wagesCents),
            now: NOW,
          });

          const submitted = await submitPoorLegibilityW2(root, entry.workspaceId, wagesCents, legibility);
          expect(Array.isArray(submitted.needs_review) && submitted.needs_review.length > 0).toBe(true);

          const outOmitted = join(base, "blocked-omitted.zip");
          const blockedMcp = await callMcp(root, "taxharness_workspace_export_workpaper", {
            workspace: entry.workspaceId,
            mode,
            outputPath: outOmitted,
          });
          expect(blockedMcp.isError).toBe(true);
          expect(blockedMcp.payload.status).toBe("draft");
          expect(blockedMcp.payload.error).toBe("Export blocked: return is not filing-ready.");
          expect(blockedMcp.payload.invariants).toEqual([]);
          const mcpReasons = blockedMcp.payload.reasons as Array<{ code: string; message: string }>;
          expect(mcpReasons.some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
          expect(JSON.stringify(blockedMcp.payload)).not.toContain(SECRET_EMPLOYER);
          expect(existsSync(outOmitted)).toBe(false);

          if (mode === "full") {
            const outFalse = join(base, "blocked-false.zip");
            const blockedFalse = await callMcp(root, "taxharness_workspace_export_workpaper", {
              workspace: entry.workspaceId,
              mode: "full",
              includeFilingPacket: false,
              outputPath: outFalse,
            });
            expect(blockedFalse.isError).toBe(true);
            expect(blockedFalse.payload.status).toBe("draft");
            expect(existsSync(outFalse)).toBe(false);
          }

          const blockedHttp = await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode });
          expect(blockedHttp.status).toBe(422);
          const httpBody = blockedHttp.payload as Record<string, unknown>;
          expect(httpBody.error).toBe("export_blocked_not_ready");
          expect(httpBody.status).toBe("draft");
          const httpReasons = httpBody.reasons as Array<{ code: string }>;
          expect(httpReasons.some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);

          if (mode === "full") {
            const blockedHttpPacket = await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, {
              mode: "full",
              includeFilingPacket: true,
            });
            expect(blockedHttpPacket.status).toBe(422);
            expect((blockedHttpPacket.payload as Record<string, unknown>).error).toBe("export_blocked_not_ready");
          }

          const readResp = await callHttp(root, "GET", `/api/hub/workspaces/${entry.workspaceId}`);
          expect(readResp.status).toBe(200);
          const readJson = JSON.stringify(readResp.payload);
          expect(readJson).not.toContain(root);
          expect(readResp.payload).not.toHaveProperty("ref");
          expect(readResp.payload).not.toHaveProperty("parent");
          expect(readResp.payload).not.toHaveProperty("sidecar");

          const confirmed = await callMcp(root, "taxharness_workspace_confirm", {
            workspace: entry.workspaceId,
            confirmWarnings: ["EXTRACTION_NEEDS_REVIEW"],
          });
          expect(confirmed.isError).toBe(false);

          const unblockedPath = join(base, `ready-${mode}.zip`);
          const exportedMcp = await callMcp(root, "taxharness_workspace_export_workpaper", {
            workspace: entry.workspaceId,
            mode,
            outputPath: unblockedPath,
          });
          expect(exportedMcp.isError).toBe(false);
          expect(existsSync(unblockedPath)).toBe(true);

          const verifiedMcp = await callMcp(root, "taxharness_workpaper_verify", { bundlePath: unblockedPath });
          expect(verifiedMcp.isError).toBe(false);
          expect(verifiedMcp.payload).toMatchObject({ ok: true, mode, recomputation: { driftCents: 0 } });

          const mcpZip = readCanonicalZip(new Uint8Array(readFileSync(unblockedPath)));
          expect(mcpZip.ok).toBe(true);
          if (mcpZip.ok) {
            const readinessEntry = mcpZip.entries.find((e) => e.path === "readiness.json");
            expect(readinessEntry?.path).toBe("readiness.json");
            const readiness = JSON.parse(new TextDecoder().decode(readinessEntry?.bytes)) as { status: string };
            expect(readiness.status).toBe("ready");
          }

          const exportedHttp = await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode });
          expect(exportedHttp.status).toBe(200);
          expect(exportedHttp.payload).toBeInstanceOf(Uint8Array);
          const verifiedHttp = await callHttp(root, "POST", "/api/hub/workpaper/verify", exportedHttp.payload);
          expect(verifiedHttp.status).toBe(200);
          expect(verifiedHttp.payload).toMatchObject({ ok: true, mode, recomputation: { driftCents: 0 } });
        },
      ),
      { numRuns: 6 },
    );
  });

  it("does not trigger stale blocks after undoing the branch revision that added extraction reviews", async () => {
    const base = tempBase();
    const root = join(base, "ws");
    const hh = createHousehold(root, "Branch Household", NOW).id;
    const entry = createHubReturn(root, {
      householdId: hh,
      taxYear: 2024,
      label: "2024",
      input: readyBaseInput(2024, 7_500_000),
      now: NOW,
    });

    await submitPoorLegibilityW2(root, entry.workspaceId, 2_500_000, "poor");

    expect(
      (await callMcp(root, "taxharness_workspace_export_workpaper", { workspace: entry.workspaceId, mode: "full", outputDir: base }))
        .isError,
    ).toBe(true);
    expect((await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode: "full" })).status).toBe(422);

    const undone = await callMcp(root, "taxharness_workspace_undo", { workspace: entry.workspaceId });
    expect(undone.isError).toBe(false);

    const mcpAfterUndo = await callMcp(root, "taxharness_workspace_export_workpaper", {
      workspace: entry.workspaceId,
      mode: "full",
      outputPath: join(base, "after-undo.zip"),
    });
    expect(mcpAfterUndo.isError).toBe(false);
    expect((await callMcp(root, "taxharness_workpaper_verify", { bundlePath: String(mcpAfterUndo.payload.path) })).payload).toMatchObject({
      ok: true,
    });

    const httpAfterUndo = await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode: "full" });
    expect(httpAfterUndo.status).toBe(200);
  });
});
