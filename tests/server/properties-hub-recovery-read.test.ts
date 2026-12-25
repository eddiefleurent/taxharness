import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import {
  HUB_COMMIT_JOURNAL_FILE,
  stageHubCommitJournal,
  stageWorkspaceCommitJournal,
  WORKSPACE_COMMIT_JOURNAL_FILE,
} from "../../src/workspace/commit-journal.js";
import { createHousehold, createHubReturn, hubWorkspaceRef, readHubIndexAt } from "../../src/workspace/hub.js";
import { appendRevisionUnlocked } from "../../src/workspace/revisions.js";
import { readWorkspaceSidecar, type WorkspaceSidecar, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-store.js";
import { quietExpectedErrorLogs } from "../helpers/expected-error-logs.js";

const app = createApp();
const LOOPBACK = { host: "127.0.0.1:8787", "x-taxharness-request": "1" };
const NOW = "2026-04-01T00:00:00.000Z";
const NEXT_NOW = "2026-04-02T12:30:00.000Z";

const roots: string[] = [];
const lockedDirs: string[] = [];
const children: ChildProcess[] = [];

function tempRoot(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-http-read-rec-")));
  roots.push(base);
  return join(base, "workspaces");
}

function sampleInput(wagesCents: number, taxYear = 2025): Record<string, unknown> {
  return {
    taxYear,
    filingStatus: "single",
    state: "TX",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

async function getApi(root: string, path: string) {
  const res = await app.request(path, { method: "GET", headers: LOOPBACK }, { TAXHARNESS_HUB_ROOT: root });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ["-e", 'process.stdout.write("READY"); setInterval(() => {}, 10_000);'], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once("data", () => resolve());
    child.once("error", reject);
  });
  const pid = child.pid;
  if (typeof pid !== "number") throw new Error("Child missing pid");
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.kill("SIGKILL");
  await closed;
  return pid;
}

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  for (const dir of lockedDirs.splice(0).reverse()) {
    try {
      chmodSync(dir, 0o700);
    } catch (err) {
      void err;
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("HTTP GET hub routes fast-path and self-healing crash recovery", () => {
  it("heals pending hub and workspace commit journals atomically on HTTP GET list, read, diff, and events", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9 _-]{1,20}$/).map((s) => s.trim()),
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.constantFrom("list" as const, "read" as const, "diff" as const, "events" as const),
        async (nextLabel, nextWages, route) => {
          const root = tempRoot();
          const household = createHousehold(root, "Home", NOW);
          const prior = createHubReturn(root, {
            householdId: household.id,
            taxYear: 2024,
            label: "Prior 2024",
            input: sampleInput(4_000_000, 2024),
            now: NOW,
          });
          const created = createHubReturn(root, {
            householdId: household.id,
            taxYear: 2025,
            label: "Before Crash",
            input: sampleInput(5_000_000, 2025),
            now: NOW,
          });
          const indexRevBefore = readHubIndexAt(root).revision;
          const ref = hubWorkspaceRef(root, created.workspaceId);
          const nextSidecar: WorkspaceSidecar = { schemaVersion: 1, filingProgress: { federal: "accepted" } };
          expect(writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1, filingProgress: { federal: "pending" } }).ok).toBe(true);

          stageHubCommitJournal(root, created.workspaceId, 2, { ...created, label: nextLabel, updatedAt: NEXT_NOW, revision: 2 });
          stageWorkspaceCommitJournal(ref.dir, 2, nextSidecar);
          appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(nextWages, 2025), createdAt: NEXT_NOW });

          if (route === "list") {
            const res = await getApi(root, "/api/hub/workspaces");
            expect(res.status).toBe(200);
            const households = res.body.households as Array<{ returns: Array<{ workspaceId: string; label: string; revision: number }> }>;
            const found = households[0]?.returns.find((entry) => entry.workspaceId === created.workspaceId);
            expect(found).toMatchObject({ label: nextLabel, revision: 2 });
            expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
          } else if (route === "read") {
            const res = await getApi(root, `/api/hub/workspaces/${created.workspaceId}`);
            expect(res.status).toBe(200);
            expect(res.body.entry).toMatchObject({ label: nextLabel, revision: 2 });
            expect(res.body.head).toBe(2);
            expect(res.body.input).toMatchObject({ w2s: [{ box1WagesCents: nextWages }] });
            expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
            expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
            expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
          } else if (route === "diff") {
            const res = await getApi(root, `/api/hub/workspaces/${created.workspaceId}/diff?against=${prior.workspaceId}`);
            expect(res.status).toBe(200);
            expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
            expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
            expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
          } else {
            const controller = new AbortController();
            const res = await app.request(
              `/api/hub/workspaces/${created.workspaceId}/events`,
              { method: "GET", headers: LOOPBACK, signal: controller.signal },
              { TAXHARNESS_HUB_ROOT: root },
            );
            expect(res.status).toBe(200);
            controller.abort();
            await res.body?.cancel();
            expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
            expect(existsSync(join(ref.dir, WORKSPACE_COMMIT_JOURNAL_FILE))).toBe(false);
            expect(readWorkspaceSidecar(ref)).toEqual({ ok: true, value: nextSidecar });
          }
          expect(readHubIndexAt(root).revision).toBe(indexRevBefore + 1);
        },
      ),
      { numRuns: 8 },
    );
  });

  it("restores dead-PID .trash-* directories on HTTP GET /api/hub/workspaces", async () => {
    const exited = await deadPid();
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      taxYear: 2025,
      label: "Trash Recovery",
      input: sampleInput(5_000_000),
      now: NOW,
    });
    const ref = hubWorkspaceRef(root, created.workspaceId);
    const trashDir = join(root, `.trash-${exited}-00000000-0000-4000-8000-000000000041.${created.workspaceId}`);
    renameSync(ref.dir, trashDir);

    const res = await getApi(root, "/api/hub/workspaces");
    expect(res.status).toBe(200);
    const households = res.body.households as Array<{ returns: Array<{ state: string }> }>;
    expect(households[0]?.returns[0]?.state).toBe("workspace");
    expect(existsSync(ref.dir)).toBe(true);
    expect(existsSync(trashDir)).toBe(false);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "serves clean HTTP GETs on read-only directories and returns 500 internal_error when pending journal cannot lock",
    async () => {
      quietExpectedErrorLogs();
      const root = tempRoot();
      const household = createHousehold(root, "Home", NOW);
      const created = createHubReturn(root, {
        householdId: household.id,
        taxYear: 2025,
        label: "RO HTTP",
        input: sampleInput(5_000_000),
        now: NOW,
      });
      const ref = hubWorkspaceRef(root, created.workspaceId);

      chmodSync(ref.dir, 0o500);
      chmodSync(root, 0o500);
      lockedDirs.push(ref.dir, root);

      expect((await getApi(root, "/api/hub/workspaces")).status).toBe(200);
      expect((await getApi(root, `/api/hub/workspaces/${created.workspaceId}`)).status).toBe(200);

      chmodSync(root, 0o700);
      stageHubCommitJournal(root, created.workspaceId, 2, { ...created, label: "Pending", updatedAt: NEXT_NOW, revision: 2 });
      chmodSync(root, 0o500);

      const blocked = await getApi(root, "/api/hub/workspaces");
      expect(blocked.status).toBe(500);
      expect(blocked.body).toEqual({ error: "internal_error" });
      expect(statSync(root).mode & 0o777).toBe(0o500);
      expect(existsSync(join(root, ".hub-index.lock"))).toBe(false);
    },
  );
});
