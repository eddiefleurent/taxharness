import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createApp } from "../../src/server/app.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { workspaceDocumentReadiness } from "../../src/ui/draft/return-state.js";
import { ReadSchema, shouldClearExtractionConfirmation } from "../../src/ui/hub/hub-client.js";
import { unconfirmReviewedWarning } from "../../src/ui/review/review-edits.js";
import { createHousehold, createHubReturn, hubWorkspaceRef } from "../../src/workspace/hub.js";

const NOW = "2026-05-01T00:00:00.000Z";
const CODE = "EXTRACTION_NEEDS_REVIEW";
const EXPORTS = ["/api/export/sheet", "/api/export/txf", "/api/export/pdf", "/api/export/pdf?mode=transfer-sheet"] as const;
const app = createApp();
const bases: string[] = [];

afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function openHub(wagesCents = 6_000_000) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-review-gate-")));
  bases.push(base);
  const root = join(base, "ws");
  const entry = createHubReturn(root, {
    householdId: createHousehold(root, "Example", NOW).id,
    taxYear: 2024,
    label: "2024",
    input: {
      taxYear: 2024,
      filingStatus: "single",
      state: "TX",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w-base",
          owner: "primary",
          employer: "Example Co",
          box1WagesCents: wagesCents,
          box2FedWithheldCents: Math.floor((wagesCents * 3) / 10),
        },
      ],
      capitalLots: [
        {
          id: "lot-1",
          broker: "Broker",
          description: "TEST LOT",
          source: "1099-b",
          term: "short",
          covered: true,
          dateAcquired: "2024-02-01",
          dateSold: "2024-06-01",
          proceedsCents: 200_000,
          costBasisCents: 150_000,
        },
      ],
    },
    now: NOW,
  });
  return { root, id: entry.workspaceId };
}

async function submitUnclearPages(root: string, id: string, batch: string, count: number) {
  const documents = Array.from({ length: count }, (_, index) => ({
    documentId: `${batch}-${index}`,
    pageNumber: index + 1,
    legibility: "illegible",
  }));
  const result = await dispatchLocalSubmitExtraction({ workspace: id, documents }, { root });
  expect(result.isError).toBeUndefined();
  return Number((JSON.parse(result.content[0]?.text ?? "{}") as { revision?: number }).revision);
}

async function mcp(root: string, name: string, args: Record<string, unknown>) {
  const result = await dispatchWorkspaceTool(name, args, { root, now: () => NOW });
  return result.isError === true;
}

function request(root: string | undefined, method: string, path: string, body?: unknown) {
  return app.request(
    path,
    {
      method,
      headers: {
        host: "127.0.0.1:8787",
        "x-taxharness-request": "1",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
    root === undefined ? {} : { TAXHARNESS_HUB_ROOT: root },
  );
}

const forWorkspace = (path: string, id: string) => `${path}${path.includes("?") ? "&" : "?"}workspace=${encodeURIComponent(id)}`;

async function readHub(root: string, id: string) {
  const response = await request(root, "GET", `/api/hub/workspaces/${id}`);
  expect(response.status).toBe(200);
  return ReadSchema.parse(await response.json());
}

async function uiReasons(root: string, id: string) {
  const { input, extractionReviews } = await readHub(root, id);
  const { readiness } = workspaceDocumentReadiness(input, calculateReturn(input), "TX", null, extractionReviews);
  return {
    status: readiness?.status,
    codes: readiness?.reasons.map(({ code }) => code),
    steps: readiness?.manualSteps.map(({ code }) => code),
  };
}

async function assertEverySurface(root: string, id: string, pending: boolean) {
  const { input } = await readHub(root, id);
  const ui = await uiReasons(root, id);
  expect(ui.status).toBe(pending ? "draft" : "ready");
  expect(ui.codes).toEqual(pending ? [CODE] : []);
  expect(ui.steps?.includes(CODE)).toBe(pending);
  for (const path of EXPORTS) {
    const response = await request(root, "POST", forWorkspace(path, id), input);
    expect([path, response.status]).toEqual([path, pending ? 422 : 200]);
    expect(response.headers.get("x-taxharness-readiness")).toBe(pending ? "draft" : "ready");
    if (!pending) continue;
    const body = (await response.json()) as { error: string; status: string; reasons: { code: string }[]; manualSteps: { code: string }[] };
    expect(body.error).toBe("export_blocked_not_ready");
    expect(body.status).toBe("draft");
    expect(body.reasons.map(({ code }) => code)).toEqual([CODE]);
    expect(body.manualSteps.map(({ code }) => code)).toContain(CODE);
  }
  const workpaper = await request(root, "POST", `/api/hub/workspaces/${id}/workpaper`, { mode: "redacted" });
  expect(workpaper.status).toBe(pending ? 422 : 200);
}

describe("extraction review gate across read, UI, and export surfaces", () => {
  it("tracks a model of submit, confirm, unconfirm, undo, and redo on every surface", async () => {
    const step = fc.constantFrom("submit", "confirm", "unconfirm", "undo", "redo");
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2_000_000, max: 15_000_000 }),
        fc.array(step, { minLength: 1, maxLength: 5 }),
        async (wagesCents, steps) => {
          const { root, id } = openHub(wagesCents);
          let history = [{ revision: 1, findings: 0, confirmed: false }];
          let at = 0;
          for (const [index, action] of steps.entries()) {
            const now = history[at];
            if (!now) throw new Error("model lost its position");
            if (action === "undo" || action === "redo") {
              const target = at + (action === "undo" ? -1 : 1);
              if (history[target] === undefined) continue;
              expect(await mcp(root, `taxharness_workspace_${action}`, { workspace: id })).toBe(false);
              at = target;
              continue;
            }
            if (action === "submit") {
              const revision = await submitUnclearPages(root, id, `batch-${index}`, 1);
              const next = { revision, findings: now.findings + 1, confirmed: false };
              if (revision === now.revision) {
                history = history.map((entry) => (entry === now ? next : entry));
                continue;
              }
              history = [...history.slice(0, at + 1), next];
            } else {
              const confirmed = action === "confirm";
              if (now.confirmed === confirmed) continue;
              const key = confirmed ? "confirmWarnings" : "unconfirmWarnings";
              expect(await mcp(root, "taxharness_workspace_confirm", { workspace: id, [key]: [CODE] })).toBe(false);
              history = [...history.slice(0, at + 1), { ...now, revision: (await readHub(root, id)).head, confirmed }];
            }
            at += 1;
          }
          const model = history[at];
          await assertEverySurface(root, id, model !== undefined && model.findings > 0 && !model.confirmed);
        },
      ),
      {
        numRuns: 12,
        examples: [
          [6_000_000, ["submit"]],
          [6_000_000, ["submit", "confirm"]],
          [6_000_000, ["submit", "undo"]],
        ],
      },
    );
  });

  it("needs both the saved return and the submitted body to confirm the findings", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.boolean(), fc.constantFrom(...EXPORTS), async (savedConfirms, bodyConfirms, path) => {
        const { root, id } = openHub();
        await submitUnclearPages(root, id, "batch", 2);
        if (savedConfirms) await mcp(root, "taxharness_workspace_confirm", { workspace: id, confirmWarnings: [CODE] });
        const { reviewedWarnings: _saved, ...draft } = (await readHub(root, id)).input;
        const body = bodyConfirms ? { ...draft, reviewedWarnings: [CODE] } : draft;
        const response = await request(root, "POST", forWorkspace(path, id), body);
        expect(response.status).toBe(savedConfirms && bodyConfirms ? 200 : 422);
      }),
      { numRuns: 12 },
    );
  });

  it("restores the UI blocker when a confirmation is withdrawn locally", async () => {
    const { root, id } = openHub();
    await submitUnclearPages(root, id, "batch", 1);
    await mcp(root, "taxharness_workspace_confirm", { workspace: id, confirmWarnings: [CODE] });
    const { input, extractionReviews } = await readHub(root, id);
    const { reviewedWarnings: _confirmed, ...draft } = input;
    const statusOf = (taxInput: typeof input) =>
      workspaceDocumentReadiness(taxInput, calculateReturn(taxInput), "TX", null, extractionReviews).readiness?.status;
    expect(statusOf(input)).toBe("ready");
    expect(statusOf(draft)).toBe("draft");
  });

  it("blocks a corrected Form 1040-X packet while findings are pending", async () => {
    const { root, id } = openHub();
    await submitUnclearPages(root, id, "batch", 1);
    const { input } = await readHub(root, id);
    const amendment = { original: input, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true };
    const response = await request(root, "POST", forWorkspace("/api/export/pdf?form=1040x", id), { input, amendment });
    expect(response.status).toBe(422);
    expect(response.headers.get("x-taxharness-readiness-reasons")?.split(",")).toEqual([CODE]);
  });

  it("refuses to export when the named workspace cannot be checked", async () => {
    const { root, id } = openHub();
    const { input } = await readHub(root, id);
    for (const path of EXPORTS) {
      expect((await request(root, "POST", forWorkspace(path, "missing-return"), input)).status).toBe(404);
      expect((await request(root, "POST", forWorkspace(path, "../ws"), input)).status).toBe(404);
      expect((await request(root, "POST", forWorkspace(path, ""), input)).status).toBe(404);
      expect((await request(undefined, "POST", forWorkspace(path, id), input)).status).toBe(503);
      expect((await request(root, "POST", path, input)).status).toBe(200);
    }
    writeFileSync(join(hubWorkspaceRef(root, id).dir, "sidecar.json"), "{");
    for (const path of EXPORTS) {
      const response = await request(root, "POST", forWorkspace(path, id), input);
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({ error: "sidecar_corrupt" });
    }
  });

  it("returns only the review facts the browser needs", async () => {
    const { root, id } = openHub();
    await submitUnclearPages(root, id, "private-name", 2);
    const response = await request(root, "GET", `/api/hub/workspaces/${id}`);
    const { extractionReviews } = (await response.json()) as { extractionReviews: Record<string, unknown>[] };
    expect(extractionReviews.map(({ pageNumber }) => pageNumber).sort()).toEqual([1, 2]);
    expect(JSON.stringify(extractionReviews)).not.toContain("private-name");
    for (const review of extractionReviews) expect(Object.keys(review).sort()).toEqual(["code", "pageNumber"]);
  });

  it("re-blocks UI readiness when a new extraction finding arrives after local confirmation", async () => {
    const { root, id } = openHub();
    await submitUnclearPages(root, id, "first", 1);
    const initial = await readHub(root, id);
    const locallyConfirmed = { ...initial.input, reviewedWarnings: [CODE] };
    expect(
      workspaceDocumentReadiness(locallyConfirmed, calculateReturn(locallyConfirmed), "TX", null, initial.extractionReviews).readiness
        ?.status,
    ).toBe("ready");
    await submitUnclearPages(root, id, "second", 1);
    const refreshed = await readHub(root, id);
    expect(refreshed.extractionReviews.length).toBeGreaterThan(initial.extractionReviews.length);
    expect(shouldClearExtractionConfirmation(initial.extractionReviews, refreshed.extractionReviews, refreshed.input)).toBe(true);
    const nextDraft = unconfirmReviewedWarning(locallyConfirmed, CODE);
    const { readiness } = workspaceDocumentReadiness(
      nextDraft,
      calculateReturn(nextDraft),
      "TX",
      null,
      refreshed.extractionReviews,
      refreshed.sidecarError,
    );
    expect(readiness?.status).toBe("draft");
    expect(readiness?.reasons.map(({ code }) => code)).toEqual([CODE]);
    expect(shouldClearExtractionConfirmation(refreshed.extractionReviews, refreshed.extractionReviews, refreshed.input)).toBe(false);
  });

  it("blocks UI export readiness when the hub read reports a corrupt sidecar", async () => {
    const { root, id } = openHub();
    writeFileSync(join(hubWorkspaceRef(root, id).dir, "sidecar.json"), "{");
    const parsed = await readHub(root, id);
    expect(typeof parsed.sidecarError).toBe("string");
    expect(parsed.extractionReviews).toEqual([]);
    const confirmedInput = { ...parsed.input, reviewedWarnings: [CODE] };
    const { readiness } = workspaceDocumentReadiness(
      confirmedInput,
      calculateReturn(confirmedInput),
      "TX",
      null,
      parsed.extractionReviews,
      parsed.sidecarError,
    );
    expect(readiness?.status).toBe("draft");
    expect(readiness?.reasons.map(({ code }) => code)).toEqual(["sidecar_corrupt"]);
    expect(readiness?.reasons[0]?.confirmable).toBe(false);
  });
});
