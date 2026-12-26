import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { WORKPAPER_SCHEMA_VERSION } from "../../src/export/workpaper/workpaper-bundle.js";
import { readCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createApp } from "../../src/server/app.js";
import { createHousehold, createHubReturn } from "../../src/workspace/hub.js";

const NOW = "2026-05-01T00:00:00.000Z";
const SECRET_EMPLOYER = "Jordan Example Corp";
const SECRET_BUSINESS = "Northstar Private Consulting LLC";
const SECRET_PAYER = "Acme Poor Scan LLC";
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
    headers: { ...LOOPBACK, ...(body !== undefined ? { "content-type": isBinary ? "application/zip" : "application/json" } : {}) },
    ...(isBinary ? { body: body.slice() } : body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  const response = await app.request(path, init, { TAXHARNESS_HUB_ROOT: root });
  const contentType = response.headers.get("content-type") ?? "";
  const payload = contentType.includes("json")
    ? ((await response.json()) as Record<string, unknown>)
    : new Uint8Array(await response.arrayBuffer());
  return { status: response.status, headers: response.headers, payload };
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
        box2FedWithheldCents: Math.floor((wagesCents * 3) / 10),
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
              payerOrEmployerName: SECRET_PAYER,
              box1Wages: formatDollars(wagesCents),
              box2FedWithheld: formatDollars(Math.floor((wagesCents * 3) / 10)),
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

function assertBlockedHttpResponse(response: Awaited<ReturnType<typeof callHttp>>, secrets: readonly string[]) {
  expect(response.status).toBe(422);
  expect(response.headers.get("x-taxharness-readiness")).toBe("draft");
  expect(response.headers.get("x-taxharness-readiness-reasons")?.split(",")).toContain("EXTRACTION_NEEDS_REVIEW");
  const body = response.payload as Record<string, unknown>;
  expect(body.error).toBe("export_blocked_not_ready");
  expect(body.status).toBe("draft");
  const reasons = body.reasons as Array<{ code: string; message: string }>;
  expect(reasons.some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
  const manualSteps = body.manualSteps as Array<{ code: string; message: string }>;
  expect(manualSteps.some((step) => step.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
  const serialized = JSON.stringify(body);
  for (const secret of secrets) expect(serialized).not.toContain(secret);
}

function assertReadyZip(zipBytes: Uint8Array, mode: "full" | "redacted") {
  const zip = readCanonicalZip(zipBytes);
  expect(zip.ok).toBe(true);
  if (!zip.ok) return;
  const manifestEntry = zip.entries.find((entry) => entry.path === "manifest.json");
  expect(manifestEntry?.path).toBe("manifest.json");
  if (!manifestEntry) throw new Error("missing manifest.json");
  const manifest = JSON.parse(new TextDecoder().decode(manifestEntry.bytes)) as { schemaVersion: number; mode: string };
  expect(manifest.schemaVersion).toBe(WORKPAPER_SCHEMA_VERSION);
  expect(manifest.mode).toBe(mode);
  const readinessEntry = zip.entries.find((entry) => entry.path === "readiness.json");
  expect(readinessEntry?.path).toBe("readiness.json");
  if (!readinessEntry) throw new Error("missing readiness.json");
  const readiness = JSON.parse(new TextDecoder().decode(readinessEntry.bytes)) as { status: string; reasons: unknown[] };
  expect(readiness.status).toBe("ready");
  expect(readiness.reasons).toEqual([]);
}

describe("workpaper export extraction review gate", () => {
  it("blocks MCP and HTTP workpaper exports until EXTRACTION_NEEDS_REVIEW is confirmed, verifies ready bundles, and re-blocks on unconfirm", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1_000_000, max: 15_000_000 }),
        fc.constantFrom("full" as const, "redacted" as const),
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

          const secrets = [SECRET_EMPLOYER, SECRET_PAYER, root];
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
          const mcpManualSteps = blockedMcp.payload.manualSteps as Array<{ code: string; message: string }>;
          expect(mcpManualSteps.some((step) => step.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
          for (const secret of secrets) expect(JSON.stringify(blockedMcp.payload)).not.toContain(secret);
          expect(existsSync(outOmitted)).toBe(false);

          const outFalseDir = join(base, "blocked-false-dir");
          const blockedFalse = await callMcp(root, "taxharness_workspace_export_workpaper", {
            workspace: entry.workspaceId,
            mode,
            includeFilingPacket: false,
            outputDir: outFalseDir,
          });
          expect(blockedFalse.isError).toBe(true);
          expect(blockedFalse.payload.status).toBe("draft");
          expect(blockedFalse.payload.manualSteps).toEqual(mcpManualSteps);
          expect(existsSync(outFalseDir)).toBe(false);

          if (mode === "full") {
            const outTrue = join(base, "blocked-true.zip");
            const blockedTrue = await callMcp(root, "taxharness_workspace_export_workpaper", {
              workspace: entry.workspaceId,
              mode: "full",
              includeFilingPacket: true,
              outputPath: outTrue,
            });
            expect(blockedTrue.isError).toBe(true);
            expect(blockedTrue.payload.status).toBe("draft");
            const trueReasons = blockedTrue.payload.reasons as Array<{ code: string }>;
            expect(trueReasons.some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
            const trueManualSteps = blockedTrue.payload.manualSteps as Array<{ code: string }>;
            expect(trueManualSteps.some((step) => step.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
            expect(existsSync(outTrue)).toBe(false);
          }

          const blockedHttp = await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode });
          assertBlockedHttpResponse(blockedHttp, secrets);
          expect(blockedMcp.payload.reasons).toEqual((blockedHttp.payload as Record<string, unknown>).reasons);
          expect(blockedMcp.payload.manualSteps).toEqual((blockedHttp.payload as Record<string, unknown>).manualSteps);
          assertBlockedHttpResponse(
            await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode, includeFilingPacket: false }),
            secrets,
          );
          if (mode === "full") {
            assertBlockedHttpResponse(
              await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, {
                mode: "full",
                includeFilingPacket: true,
              }),
              secrets,
            );
          }

          const readResp = await callHttp(root, "GET", `/api/hub/workspaces/${entry.workspaceId}`);
          expect(readResp.status).toBe(200);
          expect(JSON.stringify(readResp.payload)).not.toContain(root);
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
            includeFilingPacket: mode === "full",
            outputPath: unblockedPath,
          });
          expect(exportedMcp.isError).toBe(false);
          expect(existsSync(unblockedPath)).toBe(true);
          assertReadyZip(new Uint8Array(readFileSync(unblockedPath)), mode);

          const verifiedMcp = await callMcp(root, "taxharness_workpaper_verify", { bundlePath: unblockedPath });
          expect(verifiedMcp.isError).toBe(false);
          expect(verifiedMcp.payload).toMatchObject({ ok: true, mode, recomputation: { status: "match", driftCents: 0 } });

          const exportedHttp = await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, {
            mode,
            ...(mode === "full" ? { includeFilingPacket: true } : {}),
          });
          expect(exportedHttp.status).toBe(200);
          expect(exportedHttp.payload).toBeInstanceOf(Uint8Array);
          assertReadyZip(exportedHttp.payload as Uint8Array, mode);
          const verifiedHttp = await callHttp(root, "POST", "/api/hub/workpaper/verify", exportedHttp.payload);
          expect(verifiedHttp.status).toBe(200);
          expect(verifiedHttp.payload).toMatchObject({ ok: true, mode, recomputation: { status: "match", driftCents: 0 } });

          const unconfirmed = await callMcp(root, "taxharness_workspace_confirm", {
            workspace: entry.workspaceId,
            unconfirmWarnings: ["EXTRACTION_NEEDS_REVIEW"],
          });
          expect(unconfirmed.isError).toBe(false);
          expect(
            (
              await callMcp(root, "taxharness_workspace_export_workpaper", {
                workspace: entry.workspaceId,
                mode,
                outputPath: join(base, `reblocked-${mode}.zip`),
              })
            ).isError,
          ).toBe(true);
          assertBlockedHttpResponse(await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode }), secrets);
        },
      ),
      { numRuns: 6 },
    );
  });

  it("follows undo and redo branch revisions for both MCP and HTTP workpaper exports", async () => {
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
      recomputation: { status: "match", driftCents: 0 },
    });

    const httpAfterUndo = await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode: "full" });
    expect(httpAfterUndo.status).toBe(200);
    assertReadyZip(httpAfterUndo.payload as Uint8Array, "full");

    const redone = await callMcp(root, "taxharness_workspace_redo", { workspace: entry.workspaceId });
    expect(redone.isError).toBe(false);
    expect(
      (
        await callMcp(root, "taxharness_workspace_export_workpaper", {
          workspace: entry.workspaceId,
          mode: "full",
          outputPath: join(base, "after-redo.zip"),
        })
      ).isError,
    ).toBe(true);
    expect((await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode: "full" })).status).toBe(422);
  });

  it("blocks MCP and HTTP workpaper exports on overflowed extraction reviews and redacts caller labels in HTTP 422 reasons", async () => {
    const base = tempBase();
    const root = join(base, "ws");
    const hh = createHousehold(root, "Sanitize Household", NOW).id;
    const entry = createHubReturn(root, {
      householdId: hh,
      taxYear: 2024,
      label: "2024",
      input: {
        ...readyBaseInput(2024, 6_000_000),
        scheduleCBusinesses: [
          {
            id: "biz-1",
            owner: "primary",
            businessName: SECRET_BUSINESS,
            grossReceiptsCents: 100_000,
            otherExpensesCents: 500_000,
            materialParticipation: false,
          },
        ],
      },
      now: NOW,
    });

    for (const batch of ["a", "b", "c"]) {
      const documents = Array.from({ length: 200 }, (_, index) => ({
        documentId: `${batch}-${index}`,
        pageNumber: 1,
        legibility: "illegible",
      }));
      const res = await dispatchLocalSubmitExtraction({ workspace: entry.workspaceId, documents }, { root });
      expect(res.isError).toBeUndefined();
    }

    const secrets = [SECRET_EMPLOYER, SECRET_BUSINESS, root];
    const blockedMcp = await callMcp(root, "taxharness_workspace_export_workpaper", {
      workspace: entry.workspaceId,
      mode: "full",
      outputPath: join(base, "overflow-blocked.zip"),
    });
    expect(blockedMcp.isError).toBe(true);
    expect(blockedMcp.payload.status).toBe("draft");
    expect(JSON.stringify(blockedMcp.payload)).not.toContain(SECRET_BUSINESS);
    expect(JSON.stringify(blockedMcp.payload)).not.toContain(SECRET_EMPLOYER);

    const blockedHttp = await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode: "full" });
    assertBlockedHttpResponse(blockedHttp, secrets);
    expect(blockedMcp.payload.reasons).toEqual((blockedHttp.payload as Record<string, unknown>).reasons);
    expect(blockedMcp.payload.manualSteps).toEqual((blockedHttp.payload as Record<string, unknown>).manualSteps);
    const httpReasons = (blockedHttp.payload as { reasons: Array<{ code: string; message: string }> }).reasons;
    expect(httpReasons.find((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")?.message).toContain("600 extraction findings");

    const confirmed = await callMcp(root, "taxharness_workspace_confirm", {
      workspace: entry.workspaceId,
      confirmWarnings: ["EXTRACTION_NEEDS_REVIEW"],
    });
    expect(confirmed.isError).toBe(false);

    const exportedMcp = await callMcp(root, "taxharness_workspace_export_workpaper", {
      workspace: entry.workspaceId,
      mode: "redacted",
      outputPath: join(base, "overflow-ready.zip"),
    });
    expect(exportedMcp.isError).toBe(false);
    expect((await callHttp(root, "POST", `/api/hub/workspaces/${entry.workspaceId}/workpaper`, { mode: "redacted" })).status).toBe(200);
  });
});
