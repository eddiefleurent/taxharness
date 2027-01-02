import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { expect, it, vi } from "vitest";
import { removeWorkspaceCommitJournal, stageWorkspaceCommitJournal } from "../../src/workspace/commit-journal.js";
import { WorkspaceBusyError, withFileLock } from "../../src/workspace/lock.js";
import { appendRevisionUnlocked, initWorkspace } from "../../src/workspace/revisions.js";
import { readWorkspaceSidecarUnlocked, writeWorkspaceSidecarUnlocked } from "../../src/workspace/sidecar-store.js";
import { readHead, withWorkspaceReadRecovery } from "../../src/workspace/store.js";

it("rejects a mixed workspace snapshot if a new commit changes the head after recovery clears", () => {
  fc.assert(
    fc.property(fc.boolean(), (finishCommit) => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-read-snapshot-")));
      const ref = { dir, id: "workspace" };
      const now = "2026-04-01T00:00:00.000Z";
      const previous = { schemaVersion: 1 as const, filingProgress: { federal: "pending" as const } };
      const next = { schemaVersion: 1 as const, filingProgress: { federal: "accepted" as const } };
      try {
        initWorkspace(ref, {}, now);
        expect(writeWorkspaceSidecarUnlocked(ref, previous).ok).toBe(true);
        stageWorkspaceCommitJournal(dir, 1, previous);
        withFileLock(join(dir, ".lock"), () => {
          const wait = vi.spyOn(Atomics, "wait").mockImplementationOnce(() => {
            removeWorkspaceCommitJournal(dir);
            return "timed-out";
          });
          try {
            expect(() =>
              withWorkspaceReadRecovery(ref, () => {
                const sidecar = readWorkspaceSidecarUnlocked(ref);
                stageWorkspaceCommitJournal(dir, 2, next);
                appendRevisionUnlocked(ref, { parent: 1, op: "edit", changes: [], input: {}, createdAt: now });
                if (finishCommit) {
                  expect(writeWorkspaceSidecarUnlocked(ref, next).ok).toBe(true);
                  removeWorkspaceCommitJournal(dir);
                }
                return { sidecar, head: readHead(ref) };
              }),
            ).toThrow(WorkspaceBusyError);
            expect(readHead(ref)).toMatchObject({ ok: true, value: { head: 2 } });
          } finally {
            wait.mockRestore();
          }
        });
        expect(withWorkspaceReadRecovery(ref, () => readWorkspaceSidecarUnlocked(ref))).toEqual({ ok: true, value: next });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }),
    { examples: [[true], [false]], numRuns: 2 },
  );
});
