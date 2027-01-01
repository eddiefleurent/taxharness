import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  branchSidecarEntries,
  evaluateWorkpaperExtractionReviewGate,
  pendingWorkspaceExtractionReviews,
} from "../../src/workspace/extraction-review.js";
import { appendRevisionUnlocked, initWorkspace, readRevision } from "../../src/workspace/revisions.js";
import { type IngestWarningEntry, readWorkspaceSidecar, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-store.js";
import {
  listRevisionNumbers,
  moveHead,
  pruneRevisionsWith,
  readHead,
  resolveWorkspaceRef,
  type WorkspaceRef,
} from "../../src/workspace/store.js";

const NOW = "2026-04-01T00:00:00.000Z";
const roots: string[] = [];
const input = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspaceWithRevisions(last: number): WorkspaceRef {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-prune-legacy-")));
  roots.push(root);
  const resolved = resolveWorkspaceRef("legacy", root);
  if (!resolved.ok) throw new Error(resolved.error);
  initWorkspace(resolved.value, input, NOW);
  for (let parent = 1; parent < last; parent++) append(resolved.value, parent, 500);
  return resolved.value;
}

function append(ref: WorkspaceRef, parent: number, max: number): number {
  return appendRevisionUnlocked(ref, { parent, op: "edit", changes: [], input, createdAt: NOW }, max).revision;
}

function finding(revision: number, resolvedAtRevisions?: number[]): IngestWarningEntry {
  return {
    code: `nr:${"a".repeat(64)}:1:schema_validation`,
    message: "Validation review for page 1",
    revision,
    ...(resolvedAtRevisions ? { resolvedAtRevisions } : {}),
  };
}

function pruneLikeOlderRelease(ref: WorkspaceRef, root: number): void {
  const dir = join(ref.dir, "revisions");
  for (const name of readdirSync(dir)) {
    const revision = Number(name.replace(".json", ""));
    const path = join(dir, name);
    if (revision < root) unlinkSync(path);
    else if (revision === root) writeFileSync(path, `${JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), parent: null })}\n`);
  }
}

function gateAtHead(ref: WorkspaceRef) {
  const head = readHead(ref);
  if (!head.ok) throw new Error(head.error);
  const record = readRevision(ref, head.value.head);
  const sidecar = readWorkspaceSidecar(ref);
  if (!record.ok || !sidecar.ok) throw new Error("unreadable workspace");
  const loaded = { ref, head: head.value, record: record.value };
  const reviews = pendingWorkspaceExtractionReviews(sidecar.value, loaded, record.value.input);
  return {
    codes: branchSidecarEntries(sidecar.value, loaded).map((entry) => entry.code),
    ok: evaluateWorkpaperExtractionReviewGate(record.value.input, reviews).ok,
    stored: sidecar.value.ingestWarnings ?? [],
  };
}

describe("extraction reviews in workspaces pruned by older releases", () => {
  it("keeps an unresolved finding blocking export through later prunes", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 3, max: 6 }),
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 2, max: 4 }),
        fc.integer({ min: 1, max: 6 }),
        (root, extra, max, appends) => {
          const ref = workspaceWithRevisions(root + extra);
          const entry = finding(root - 1);
          expect(writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1, ingestWarnings: [entry] }).ok).toBe(true);
          pruneLikeOlderRelease(ref, root);
          expect(gateAtHead(ref)).toMatchObject({ codes: [entry.code], ok: false });

          let parent = root + extra;
          for (let i = 0; i < appends; i++) {
            parent = append(ref, parent, max);
            expect(gateAtHead(ref)).toMatchObject({ codes: [entry.code], ok: false });
          }
          expect(gateAtHead(ref).stored.map((stored) => stored.code)).toEqual([entry.code]);
        },
      ),
      { numRuns: 15 },
    );
  });

  it("keeps a finding resolved before the older release pruned it resolved", () => {
    const ref = workspaceWithRevisions(5);
    expect(writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1, ingestWarnings: [finding(2, [3])] }).ok).toBe(true);
    pruneLikeOlderRelease(ref, 4);
    expect(gateAtHead(ref)).toMatchObject({ codes: [], ok: true });
    append(ref, 5, 2);
    expect(gateAtHead(ref)).toMatchObject({ codes: [], ok: true });
  });
});

describe("failed pruning after sidecar reconciliation", () => {
  it("restores findings and parent links so undoing a resolution surfaces the finding again", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 2 }), fc.boolean(), (failingWrite, landsBeforeThrowing) => {
        const ref = workspaceWithRevisions(5);
        moveHead(ref, { head: 5, redo: [] }, { head: 4, redo: [5] });
        append(ref, 4, 500);
        const entry = finding(2, [3]);
        expect(writeWorkspaceSidecarUnlocked(ref, { schemaVersion: 1, ingestWarnings: [entry] }).ok).toBe(true);
        const parentsBefore = listRevisionNumbers(ref).map((rev) => readRevision(ref, rev));
        let writes = 0;

        expect(() =>
          pruneRevisionsWith(ref, { head: 6, redo: [5] }, 1, undefined, (path, contents) => {
            const failing = ++writes === failingWrite;
            if (!failing || landsBeforeThrowing) writeFileSync(path, contents);
            if (failing) throw new Error("simulated parent write failure");
          }),
        ).toThrow("simulated parent write failure");

        expect(listRevisionNumbers(ref).map((rev) => readRevision(ref, rev))).toEqual(parentsBefore);
        expect(gateAtHead(ref).stored).toEqual([entry]);
        moveHead(ref, { head: 6, redo: [] }, { head: 2, redo: [6] });
        expect(gateAtHead(ref)).toMatchObject({ codes: [entry.code], ok: false });
      }),
      { numRuns: 8 },
    );
  });
});
