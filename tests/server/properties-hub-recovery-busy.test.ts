import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hubEventStream } from "../../src/server/hub-events.js";
import { stageWorkspaceCommitJournal } from "../../src/workspace/commit-journal.js";
import { createHousehold, createHubReturn, hubWorkspaceRef } from "../../src/workspace/hub.js";
import { withFileLockAsync } from "../../src/workspace/lock.js";
import { appendRevisionUnlocked } from "../../src/workspace/revisions.js";
import type { WorkspaceRef } from "../../src/workspace/store.js";
import { auth, bridgeFor, cleanupBridges, raw, workspace } from "../helpers/mcp-ui-bridge.js";

const NOW = "2026-04-01T00:00:00.000Z";
const PAST_ONE_POLL_MS = 1_500;
const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupBridges();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function sampleInput(wagesCents: number): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "TX",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

function holdingLock<T>(ref: WorkspaceRef, fn: () => Promise<T>): Promise<T> {
  return withFileLockAsync(join(ref.dir, ".lock"), fn);
}

function commitSlowly(ref: WorkspaceRef, wagesCents: number): void {
  stageWorkspaceCommitJournal(ref.dir, 2, { schemaVersion: 1 });
  appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: sampleInput(wagesCents), createdAt: NOW });
}

async function nextRevision(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<number | null> {
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) return null;
    const frame = new TextDecoder().decode(chunk.value);
    if (frame.startsWith("data: ")) return (JSON.parse(frame.slice(6)) as { revision: number }).revision;
  }
}

describe("Reads that collide with a slow commit stay retryable", () => {
  it("keeps the live stream open through lock contention without stalling the server, whether it subscribed before or during the commit", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.integer({ min: 100_000, max: 9_000_000 }), async (subscribeDuringCommit, wagesCents) => {
        const root = join(realpathSync(mkdtempSync(join(tmpdir(), "taxharness-busy-sse-"))), "workspaces");
        roots.push(join(root, ".."));
        const household = createHousehold(root, "Home", NOW);
        const created = createHubReturn(root, {
          householdId: household.id,
          taxYear: 2025,
          label: "Slow",
          input: sampleInput(5_000_000),
          now: NOW,
        });
        const ref = hubWorkspaceRef(root, created.workspaceId);
        const controller = new AbortController();
        const subscribe = () => {
          const stream = hubEventStream(root, created.workspaceId, controller.signal);
          if (!stream) throw new Error("stream refused");
          return stream.getReader();
        };
        const early = subscribeDuringCommit ? null : subscribe();
        if (early) expect(await nextRevision(early)).toBe(1);

        const reader = await holdingLock(ref, async () => {
          commitSlowly(ref, wagesCents);
          const sleeps = vi.spyOn(Atomics, "wait");
          try {
            const open = early ?? subscribe();
            await new Promise((resolve) => setTimeout(resolve, PAST_ONE_POLL_MS));
            expect(sleeps).not.toHaveBeenCalled();
            return open;
          } finally {
            sleeps.mockRestore();
          }
        });

        expect(await nextRevision(reader)).toBe(2);
        controller.abort();
      }),
      { numRuns: 4 },
    );
  });

  it("answers the bridge revision check with a retryable 503 while the lock is held, then succeeds", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 3 }), fc.integer({ min: 100_000, max: 9_000_000 }), async (after, wagesCents) => {
        const ws = await workspace();
        const bridge = await bridgeFor(ws);
        const ref: WorkspaceRef = { id: ws.id, dir: bridge.dir };
        const request = () => raw(bridge, { path: `/v1/workspace?after=${after}`, headers: auth(bridge) });

        const blocked = await holdingLock(ref, async () => {
          commitSlowly(ref, wagesCents);
          return request();
        });
        expect(blocked.status).toBe(503);
        expect(blocked.headers["retry-after"]).toBe("1");

        const retried = await request();
        expect(retried.status).toBe(200);
        expect(retried.body).toMatchObject({ revision: 2, changed: after !== 2 });
      }),
      { numRuns: 4 },
    );
  });
});
