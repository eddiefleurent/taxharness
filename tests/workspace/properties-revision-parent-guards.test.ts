import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { workspaceHistory } from "../../src/mcp/workspace/binding.js";
import { createApp } from "../../src/server/app.js";
import { branchSidecarEntries } from "../../src/workspace/extraction-review.js";
import { appendRevisionUnlocked, initWorkspace, readRevision } from "../../src/workspace/revisions.js";
import { type IngestWarningEntry, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-store.js";
import { readRevisionBase, resolveWorkspaceRef, type WorkspaceRef } from "../../src/workspace/store.js";

const roots: string[] = [];
const NOW = "2026-04-01T00:00:00.000Z";
const LOOPBACK = { host: "127.0.0.1:8787", "x-taxharness-request": "1" };

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-parent-guards-")));
  roots.push(root);
  return root;
}

function revisionFile(ref: WorkspaceRef, revision: number): string {
  return join(ref.dir, "revisions", `${String(revision).padStart(6, "0")}.json`);
}

function overwriteRevisionParent(ref: WorkspaceRef, revision: number, parent: unknown): void {
  const path = revisionFile(ref, revision);
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  writeFileSync(path, `${JSON.stringify({ ...raw, parent })}\n`, "utf8");
}

function buildChain(root: string, id: string, length: number, maxRevisions?: number): WorkspaceRef {
  const resolved = resolveWorkspaceRef(id, root);
  expect(resolved.ok).toBe(true);
  if (!resolved.ok) throw new Error(resolved.error);
  const baseInput = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" };
  let record = initWorkspace(resolved.value, baseInput, NOW);
  for (let rev = 2; rev <= length; rev++) {
    record = appendRevisionUnlocked(
      resolved.value,
      { parent: record.revision, op: "edit", changes: [{ rev }], input: { ...baseInput, step: rev }, createdAt: NOW },
      maxRevisions,
    );
  }
  return resolved.value;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("readRawRevision parent link validation", () => {
  it("rejects self-referential, forward, zero, negative, and non-integer parent pointers", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5 }),
        fc.constantFrom("self", "forward", "zero", "negative", "fractional", "unsafe"),
        fc.integer({ min: 1, max: 50 }),
        (revision, kind, offset) => {
          const root = tempRoot();
          const ref = buildChain(root, "ws", revision);
          const invalidParent =
            kind === "self"
              ? revision
              : kind === "forward"
                ? revision + offset
                : kind === "zero"
                  ? 0
                  : kind === "negative"
                    ? -offset
                    : kind === "fractional"
                      ? Math.max(0.5, revision - 0.5)
                      : Number.MAX_SAFE_INTEGER + 2;
          overwriteRevisionParent(ref, revision, invalidParent);
          const full = readRevision(ref, revision);
          const base = readRevisionBase(ref, revision);
          expect(full.ok).toBe(false);
          expect(base.ok).toBe(false);
          if (!full.ok) expect(full.error).toContain("corrupted revision file");
        },
      ),
      { numRuns: 40 },
    );
  });

  it("accepts null parents (including pruned roots) and strictly earlier positive safe integer parents", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 6 }), (length) => {
        const root = tempRoot();
        const ref = buildChain(root, "ws-valid", length);
        for (let rev = 2; rev <= length; rev++) {
          const earlier = Math.max(1, rev - 1);
          overwriteRevisionParent(ref, rev, earlier);
          const read = readRevision(ref, rev);
          expect(read.ok).toBe(true);
          if (read.ok) expect(read.value.parent).toBe(earlier);
        }
        const pruned = buildChain(root, "ws-pruned", length + 2, 2);
        const keptOldest = readRevision(pruned, length + 1);
        expect(keptOldest.ok).toBe(true);
        if (keptOldest.ok) expect(keptOldest.value.parent).toBeNull();
      }),
      { numRuns: 15 },
    );
  });
});

describe("branchSidecarEntries cycle guard", () => {
  it("falls back fail-safe to all entries on self-loops and two-node cycles while filtering acyclic branches", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 5 }), (length) => {
        const root = tempRoot();
        const ref = buildChain(root, "ws-branch", length);
        const entries: IngestWarningEntry[] = [
          { code: "nr:-:-:unversioned", message: "unversioned" },
          ...Array.from({ length }, (_, index) => ({ code: `nr:-:-:rev_${index + 1}`, message: `rev ${index + 1}`, revision: index + 1 })),
          { code: "nr:-:-:off_branch", message: "off branch", revision: length + 5 },
        ];
        const sidecar = { schemaVersion: 1 as const, ingestWarnings: entries };
        const acyclic = branchSidecarEntries(sidecar, { ref, head: { head: length }, record: { revision: length, parent: length - 1 } });
        expect(acyclic.map((entry) => entry.code)).toEqual(entries.slice(0, -1).map((entry) => entry.code));

        const selfLoop = branchSidecarEntries(sidecar, { ref, head: { head: length }, record: { revision: length, parent: length } });
        expect(selfLoop).toEqual(entries);

        const twoNodeCycle = branchSidecarEntries(sidecar, {
          ref,
          head: { head: length - 1 },
          record: { revision: length - 1, parent: length },
        });
        expect(twoNodeCycle).toEqual(entries);
      }),
      { numRuns: 15 },
    );
  });
});

describe("workspaceHistory visited-set guard", () => {
  it("stops without duplicate entries and reports missingParent on self-loops and two-node cycles", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2, max: 5 }), fc.integer({ min: 8, max: 20 }), (length, limit) => {
        const root = tempRoot();
        const ref = buildChain(root, "ws-history", length);
        const headRecord = readRevision(ref, length);
        expect(headRecord.ok).toBe(true);
        if (!headRecord.ok) return;

        const acyclic = workspaceHistory({ ref, head: { head: length, redo: [] }, record: headRecord.value }, limit);
        expect(acyclic.entries.map((entry) => entry.revision)).toEqual(Array.from({ length }, (_, index) => length - index));
        expect(acyclic.canUndo).toBe(true);
        expect(acyclic.missingParent).toBeNull();

        const selfLoop = workspaceHistory(
          { ref, head: { head: length, redo: [] }, record: { ...headRecord.value, parent: length } },
          limit,
        );
        expect(selfLoop.entries.map((entry) => entry.revision)).toEqual([length]);
        expect(selfLoop.canUndo).toBe(false);
        expect(selfLoop.missingParent).toBe(length);

        const prevRecord = readRevision(ref, length - 1);
        expect(prevRecord.ok).toBe(true);
        if (!prevRecord.ok) return;
        const twoNode = workspaceHistory(
          { ref, head: { head: length - 1, redo: [] }, record: { ...prevRecord.value, parent: length } },
          limit,
        );
        expect(twoNode.entries.map((entry) => entry.revision)).toEqual([length - 1, length]);
        expect(twoNode.canUndo).toBe(true);
        expect(twoNode.missingParent).toBe(length - 1);
      }),
      { numRuns: 15 },
    );
  });
});

describe("POST /api/hub/workspaces/:id/workpaper cyclic revision regression", () => {
  it("terminates without hanging on two-node cycles and self-loops on disk", async () => {
    const app = createApp();
    const root = join(tempRoot(), "workspaces");
    const sampleInput = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Example Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
    };

    const callWorkpaper = async (workspaceId: string) =>
      app.request(
        `/api/hub/workspaces/${workspaceId}/workpaper`,
        { method: "POST", headers: { ...LOOPBACK, "content-type": "application/json" }, body: JSON.stringify({ mode: "full" }) },
        { TAXHARNESS_HUB_ROOT: root },
      );

    const createHubWs = async (label: string) => {
      const created = await app.request(
        "/api/hub/workspaces",
        {
          method: "POST",
          headers: { ...LOOPBACK, "content-type": "application/json" },
          body: JSON.stringify({ householdLabel: "Home", taxYear: 2025, label, input: sampleInput }),
        },
        { TAXHARNESS_HUB_ROOT: root },
      );
      expect(created.status).toBe(201);
      const body = (await created.json()) as { entry: { workspaceId: string } };
      const ref = resolveWorkspaceRef(body.entry.workspaceId, root);
      expect(ref.ok).toBe(true);
      if (!ref.ok) throw new Error(ref.error);
      appendRevisionUnlocked(ref.value, {
        parent: 1,
        op: "edit",
        changes: [],
        input: { ...sampleInput, w2s: [{ ...sampleInput.w2s[0], box1WagesCents: 5_100_000 }] },
        createdAt: NOW,
      });
      writeWorkspaceSidecarUnlocked(ref.value, {
        schemaVersion: 1,
        ingestWarnings: [{ code: "nr:-:1:low_confidence", message: "Review box 1", revision: 1 }],
      });
      return { workspaceId: body.entry.workspaceId, ref: ref.value };
    };

    const twoNode = await createHubWs("two-node-cycle");
    overwriteRevisionParent(twoNode.ref, 1, 2);
    const twoNodeRes = await callWorkpaper(twoNode.workspaceId);
    expect(twoNodeRes.status).toBe(422);
    const twoNodePayload = (await twoNodeRes.json()) as { error?: string };
    expect(twoNodePayload.error).toBe("export_blocked_not_ready");

    const selfLoop = await createHubWs("self-loop");
    overwriteRevisionParent(selfLoop.ref, 2, 2);
    const selfLoopRes = await callWorkpaper(selfLoop.workspaceId);
    expect(selfLoopRes.status).toBe(404);
    const selfLoopPayload = (await selfLoopRes.json()) as { error?: string };
    expect(selfLoopPayload.error).toBe("not_found");
  });
});
