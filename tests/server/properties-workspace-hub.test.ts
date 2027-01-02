import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  createHousehold,
  createHubReturn,
  deleteHubReturn,
  HubNotFoundError,
  HubRuleError,
  listHub,
  readHubIndexAt,
  readHubReturnInput,
  renameHousehold,
  saveHubReturnInput,
  updateHubReturn,
} from "../../src/workspace/hub.js";
import { HUB_STATUSES, type HubStatus } from "../../src/workspace/hub-index.js";
import { WorkspaceBusyError, WorkspaceConflictError, withFileLock } from "../../src/workspace/lock.js";
import * as revisions from "../../src/workspace/revisions.js";
import { resolveWorkspaceRef, WORKSPACE_KIND, workspaceState } from "../../src/workspace/store.js";

const roots: string[] = [];
const NOW = "2026-03-01T12:00:00.000Z";
function tempRoot(): string {
  const root = join(realpathSync(mkdtempSync(join(tmpdir(), "taxharness-hub-"))), "workspaces");
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots) rmSync(join(root, ".."), { recursive: true, force: true });
  roots.length = 0;
});

const mode = (path: string) => statSync(path).mode & 0o777;
const sampleInput = (taxYear: number, wagesCents: number) => ({
  taxYear,
  filingStatus: "single",
  w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
});

type ModelReturn = { label: string; status: HubStatus; archived: boolean; revision: number; taxYear: number; household: string };
type Op =
  | { kind: "household"; label: string }
  | { kind: "return"; household: number; taxYear: number; label: string }
  | { kind: "update"; target: number; stale: boolean; label?: string; status?: HubStatus; archived?: boolean }
  | { kind: "delete"; target: number; stale: boolean };

const labelArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 .'-]{0,20}$/).map((s) => s.trim() || "Label");
const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant("household" as const), label: labelArb }),
  fc.record({ kind: fc.constant("return" as const), household: fc.nat(5), taxYear: fc.integer({ min: 2019, max: 2026 }), label: labelArb }),
  fc.record({
    kind: fc.constant("update" as const),
    target: fc.nat(10),
    stale: fc.boolean(),
    label: fc.option(labelArb, { nil: undefined }),
    status: fc.option(fc.constantFrom(...HUB_STATUSES), { nil: undefined }),
    archived: fc.option(fc.boolean(), { nil: undefined }),
  }),
  fc.record({ kind: fc.constant("delete" as const), target: fc.nat(10), stale: fc.boolean() }),
);

describe("Returns Hub index: model-based behavior", () => {
  it("matches an independent in-memory model for any sequence of creates, renames, status changes, archives and deletes", () => {
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 14 }), (ops) => {
        const root = tempRoot();
        const households: string[] = [];
        const model = new Map<string, ModelReturn>();
        let successes = 0;
        for (const op of ops) {
          if (op.kind === "household") {
            households.push(createHousehold(root, op.label, NOW).id);
            successes += 1;
          } else if (op.kind === "return") {
            const household = households[op.household % Math.max(1, households.length)];
            if (household === undefined) {
              expect(() =>
                createHubReturn(root, { householdId: "h-missing", taxYear: op.taxYear, label: op.label, input: {}, now: NOW }),
              ).toThrow(HubNotFoundError);
              continue;
            }
            const entry = createHubReturn(root, {
              householdId: household,
              taxYear: op.taxYear,
              label: op.label,
              input: sampleInput(op.taxYear, 100),
              now: NOW,
            });
            model.set(entry.workspaceId, {
              label: op.label,
              status: "draft",
              archived: false,
              revision: 1,
              taxYear: op.taxYear,
              household,
            });
            successes += 1;
          } else {
            const ids = [...model.keys()];
            const id = ids[op.target % Math.max(1, ids.length)];
            if (id === undefined) continue;
            const current = model.get(id)!;
            const expected = op.stale ? current.revision + 1 : current.revision;
            if (op.kind === "update") {
              const run = () => updateHubReturn(root, id, expected, { label: op.label, status: op.status, archived: op.archived }, NOW);
              if (op.stale) {
                expect(run).toThrow(WorkspaceConflictError);
                continue;
              }
              run();
              model.set(id, {
                ...current,
                label: op.label ?? current.label,
                status: op.status ?? current.status,
                archived: op.archived ?? current.archived,
                revision: current.revision + 1,
              });
            } else {
              if (op.stale) {
                expect(() => deleteHubReturn(root, id, expected)).toThrow(WorkspaceConflictError);
                continue;
              }
              deleteHubReturn(root, id, expected);
              model.delete(id);
            }
            successes += 1;
          }
        }
        const index = readHubIndexAt(root);
        expect(index.revision).toBe(successes);
        expect(index.returns.map((r) => r.workspaceId).sort()).toEqual([...model.keys()].sort());
        for (const entry of index.returns) {
          const expected = model.get(entry.workspaceId)!;
          expect({ label: entry.label, status: entry.status, archived: entry.archivedAt !== undefined, revision: entry.revision }).toEqual({
            label: expected.label,
            status: expected.status,
            archived: expected.archived,
            revision: expected.revision,
          });
        }
        const visible = listHub(root).households.flatMap((h) => h.returns.map((r) => r.workspaceId));
        expect(visible.sort()).toEqual(
          [...model.entries()]
            .filter(([, r]) => !r.archived)
            .map(([id]) => id)
            .sort(),
        );
        const all = listHub(root, { includeArchived: true }).households.flatMap((h) => h.returns);
        for (const view of all) expect(view.state).toBe("workspace");
        for (const household of listHub(root, { includeArchived: true }).households) {
          const years = household.returns.map((r) => r.taxYear);
          expect(years).toEqual([...years].sort((a, b) => b - a));
        }
        if (successes > 0) {
          expect(mode(root)).toBe(0o700);
          expect(mode(join(root, "hub-index.json"))).toBe(0o600);
        }
      }),
      { numRuns: 25 },
    );
  });
});

describe("Returns Hub lineage and containment rules", () => {
  it("accepts a roll-forward only from the prior tax year and an amendment only from the same year, in the same household", () => {
    fc.assert(
      fc.property(fc.integer({ min: 2018, max: 2030 }), fc.integer({ min: -3, max: 3 }), (parentYear, delta) => {
        const root = tempRoot();
        const a = createHousehold(root, "A", NOW).id;
        const b = createHousehold(root, "B", NOW).id;
        const parent = createHubReturn(root, { householdId: a, taxYear: parentYear, label: "P", input: {}, now: NOW });
        const roll = () =>
          createHubReturn(root, {
            householdId: a,
            taxYear: parentYear + delta,
            label: "R",
            input: {},
            rolledForwardFrom: parent.workspaceId,
            now: NOW,
          });
        const amend = () =>
          createHubReturn(root, {
            householdId: a,
            taxYear: parentYear + delta,
            label: "X",
            input: {},
            amendedFrom: parent.workspaceId,
            now: NOW,
          });
        if (delta === 1) expect(roll().rolledForwardFrom).toBe(parent.workspaceId);
        else expect(roll).toThrow(HubRuleError);
        if (delta === 0) expect(amend().amendedFrom).toBe(parent.workspaceId);
        else expect(amend).toThrow(HubRuleError);
        expect(() =>
          createHubReturn(root, {
            householdId: b,
            taxYear: parentYear + 1,
            label: "C",
            input: {},
            rolledForwardFrom: parent.workspaceId,
            now: NOW,
          }),
        ).toThrow(HubRuleError);
        const before = readHubIndexAt(root);
        expect(before.returns.filter((r) => r.householdId === b)).toEqual([]);
      }),
      { numRuns: 20 },
    );
  });

  it("refuses to delete a return that a later return points at, and leaves both on disk", () => {
    const root = tempRoot();
    const h = createHousehold(root, "Home", NOW).id;
    const p = createHubReturn(root, { householdId: h, taxYear: 2024, label: "2024", input: sampleInput(2024, 5), now: NOW });
    const c = createHubReturn(root, {
      householdId: h,
      taxYear: 2025,
      label: "2025",
      input: {},
      rolledForwardFrom: p.workspaceId,
      now: NOW,
    });
    expect(() => deleteHubReturn(root, p.workspaceId, 1)).toThrow(HubRuleError);
    expect(readHubReturnInput(root, p.workspaceId)).toMatchObject({ ok: true, value: { input: sampleInput(2024, 5) } });
    deleteHubReturn(root, c.workspaceId, 1);
    deleteHubReturn(root, p.workspaceId, 1);
    expect(readHubIndexAt(root).returns).toEqual([]);
    expect(() => lstatSync(join(root, p.workspaceId))).toThrow();
  });

  it("rejects ids that could escape the root and never follows a symlinked return directory", () => {
    const root = tempRoot();
    const h = createHousehold(root, "Home", NOW).id;
    for (const bad of ["../x", "/etc", "a/b", "", ".hidden", "x".repeat(65)]) {
      expect(() => updateHubReturn(root, bad, 1, { label: "y" }, NOW)).toThrow();
      expect(readHubReturnInput(root, bad).ok).toBe(false);
    }
    const entry = createHubReturn(root, { householdId: h, taxYear: 2025, label: "2025", input: sampleInput(2025, 7), now: NOW });
    const outside = join(root, "..", "outside");
    mkdirSync(outside);
    rmSync(join(root, entry.workspaceId), { recursive: true });
    symlinkSync(outside, join(root, entry.workspaceId));
    expect(listHub(root).households[0]?.returns[0]?.state).toBe("corrupt");
    expect(readHubReturnInput(root, entry.workspaceId).ok).toBe(false);
    expect(() => saveHubReturnInput(root, entry.workspaceId, 1, {}, NOW)).toThrow(HubNotFoundError);
    expect(() => deleteHubReturn(root, entry.workspaceId, 1)).toThrow(HubRuleError);
    expect(lstatSync(join(root, entry.workspaceId)).isSymbolicLink()).toBe(true);
  });

  it("deletes corrupt return workspaces while respecting .lock and preserving siblings and symlink targets", () => {
    const corruptArb = fc
      .record({
        revisionsMode: fc.constantFrom("valid" as const, "file" as const, "symlink" as const),
        journalMode: fc.constantFrom("none" as const, "dir" as const, "symlink" as const),
        invalidMeta: fc.boolean(),
        siblingWages: fc.integer({ min: 0, max: 10_000_000 }),
      })
      .filter((c) => c.revisionsMode !== "valid" || c.journalMode !== "none" || c.invalidMeta);

    fc.assert(
      fc.property(corruptArb, ({ revisionsMode, journalMode, invalidMeta, siblingWages }) => {
        const root = tempRoot();
        const h = createHousehold(root, "Home", NOW).id;
        const sibling = createHubReturn(root, {
          householdId: h,
          taxYear: 2024,
          label: "Sibling",
          input: sampleInput(2024, siblingWages),
          now: NOW,
        });
        const target = createHubReturn(root, { householdId: h, taxYear: 2025, label: "Corrupt", input: sampleInput(2025, 99), now: NOW });
        const targetDir = join(root, target.workspaceId);
        const outside = join(root, "..", `outside-${target.workspaceId}`);
        const outsideDir = join(outside, "dir");
        const outsideFile = join(outside, "sentinel.json");
        mkdirSync(outsideDir, { recursive: true });
        writeFileSync(join(outsideDir, "sentinel.txt"), "keep-dir");
        writeFileSync(outsideFile, "keep-file");

        if (revisionsMode === "file") {
          rmSync(join(targetDir, "revisions"), { recursive: true, force: true });
          writeFileSync(join(targetDir, "revisions"), "not-a-dir");
        } else if (revisionsMode === "symlink") {
          rmSync(join(targetDir, "revisions"), { recursive: true, force: true });
          symlinkSync(outsideDir, join(targetDir, "revisions"));
        }
        if (journalMode === "dir") mkdirSync(join(targetDir, ".commit-journal.json"));
        else if (journalMode === "symlink") symlinkSync(outsideFile, join(targetDir, ".commit-journal.json"));
        if (invalidMeta) writeFileSync(join(targetDir, "workspace.json"), "{broken");

        withFileLock(join(targetDir, ".lock"), () => {
          expect(() => deleteHubReturn(root, target.workspaceId, 1)).toThrow(WorkspaceBusyError);
        });
        expect(lstatSync(targetDir).isDirectory()).toBe(true);
        expect(
          readHubIndexAt(root)
            .returns.map((r) => r.workspaceId)
            .sort(),
        ).toEqual([sibling.workspaceId, target.workspaceId].sort());

        deleteHubReturn(root, target.workspaceId, 1);

        expect(() => lstatSync(targetDir)).toThrow();
        expect(readHubIndexAt(root).returns.map((r) => r.workspaceId)).toEqual([sibling.workspaceId]);
        expect(readHubReturnInput(root, sibling.workspaceId)).toMatchObject({
          ok: true,
          value: { input: sampleInput(2024, siblingWages) },
        });
        expect(readFileSync(join(outsideDir, "sentinel.txt"), "utf8")).toBe("keep-dir");
        expect(readFileSync(outsideFile, "utf8")).toBe("keep-file");
      }),
      { numRuns: 15 },
    );
  });

  it("rejects labels, tax years and timestamps the index schema would refuse, before anything is written", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.record({ label: fc.constantFrom("", "   ", "a\u0000b", "tab\tlabel", "x".repeat(121)), taxYear: fc.constant(2025) }),
          fc.record({
            label: fc.constant("ok"),
            taxYear: fc.oneof(fc.integer({ min: 1900, max: 1999 }), fc.integer({ min: 2101, max: 3000 }), fc.constant(2025.5)),
          }),
        ),
        ({ label, taxYear }) => {
          const root = tempRoot();
          const h = createHousehold(root, "Home", NOW).id;
          expect(() => createHubReturn(root, { householdId: h, taxYear, label, input: {}, now: NOW })).toThrow(HubRuleError);
          if (label !== "ok") expect(() => createHousehold(root, label, NOW)).toThrow(HubRuleError);
          expect(readHubIndexAt(root).returns).toEqual([]);
          expect(readHubIndexAt(root).households.map((x) => x.label)).toEqual(["Home"]);
          expect(readHubIndexAt(root).revision).toBe(1);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("refuses a corrupted or schema-invalid index instead of silently overwriting it", () => {
    for (const body of [
      "not json",
      JSON.stringify({ kind: "taxharness-hub-index", schemaVersion: 1, revision: 0, households: [], returns: [{}] }),
    ]) {
      const root = tempRoot();
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, "hub-index.json"), body);
      expect(() => listHub(root)).toThrow(HubRuleError);
      expect(() => createHousehold(root, "A", NOW)).toThrow(HubRuleError);
      expect(readFileSync(join(root, "hub-index.json"), "utf8")).toBe(body);
    }
  });

  it("reports a busy hub while another process holds the index lock, and changes nothing", () => {
    const root = tempRoot();
    createHousehold(root, "A", NOW);
    withFileLock(join(root, ".hub-index.lock"), () => {
      expect(() => createHousehold(root, "B", NOW)).toThrow(WorkspaceBusyError);
    });
    expect(readHubIndexAt(root).households.map((h) => h.label)).toEqual(["A"]);
    const lockPath = join(root, ".hub-index.lock");
    writeFileSync(lockPath, `other-host 1 1 ${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}`);
    expect(() => renameHousehold(root, readHubIndexAt(root).households[0]!.id, "B")).toThrow(WorkspaceBusyError);
    expect(readHubIndexAt(root).households[0]?.label).toBe("A");
  });

  it("saves new return input as a workspace revision with head-based conflict detection", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 10_000_000 }), { minLength: 1, maxLength: 5 }), (wages) => {
        const root = tempRoot();
        const h = createHousehold(root, "Home", NOW).id;
        const entry = createHubReturn(root, { householdId: h, taxYear: 2025, label: "2025", input: sampleInput(2025, 1), now: NOW });
        let head = 1;
        for (const cents of wages) {
          expect(() => saveHubReturnInput(root, entry.workspaceId, head + 1, sampleInput(2025, cents), NOW)).toThrow(
            WorkspaceConflictError,
          );
          head = saveHubReturnInput(root, entry.workspaceId, head, sampleInput(2025, cents), NOW);
        }
        const read = readHubReturnInput(root, entry.workspaceId);
        expect(read).toMatchObject({ ok: true, value: { head: wages.length + 1, input: sampleInput(2025, wages.at(-1)!) } });
        expect(mode(join(root, entry.workspaceId))).toBe(0o700);
      }),
      { numRuns: 10 },
    );
  });
});

describe("MCP revision reader shares the src/workspace store", () => {
  it("reads hub-created workspaces through the MCP revision reader", () => {
    for (const name of ["initWorkspace", "readRevision", "appendRevision", "appendRevisionUnlocked"]) {
      expect(typeof (revisions as Record<string, unknown>)[name], name).toBe("function");
    }
    expect(WORKSPACE_KIND).toBe("taxharness-workspace");
    const root = tempRoot();
    const h = createHousehold(root, "Home", NOW).id;
    const entry = createHubReturn(root, { householdId: h, taxYear: 2025, label: "2025", input: sampleInput(2025, 42), now: NOW });
    const ref = resolveWorkspaceRef(entry.workspaceId, root);
    expect(ref.ok).toBe(true);
    if (!ref.ok) return;
    expect(workspaceState(ref.value)).toBe("workspace");
    expect(revisions.readRevision(ref.value, 1)).toMatchObject({ ok: true, value: { op: "init", input: sampleInput(2025, 42) } });
  });
});
