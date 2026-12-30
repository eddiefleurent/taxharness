import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { hasPendingHubRecovery } from "../../src/workspace/commit-journal.js";
import { createHousehold, createHubReturn, hubWorkspaceRef, listHub, readHubIndexAt, readHubReturnInput } from "../../src/workspace/hub.js";
import { withFileLock } from "../../src/workspace/lock.js";

const NOW = "2026-04-01T00:00:00.000Z";
const roots: string[] = [];
const children: ChildProcess[] = [];

function tempRoot(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-trash-sweep-")));
  roots.push(base);
  return join(base, "workspaces");
}

function getDeadPid(): number {
  const res = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
  if (typeof res.pid === "number" && res.pid > 0 && res.pid !== process.pid) return res.pid;
  return 999_999;
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.kill("SIGKILL");
  await closed;
}

async function spawnSleeper(): Promise<{ child: ChildProcess; pid: number }> {
  const child = spawn(process.execPath, ["-e", 'process.stdout.write("READY"); setInterval(() => {}, 10_000);'], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once("data", () => resolve());
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`sleeper exited early: ${String(code)}`)));
  });
  if (typeof child.pid !== "number") throw new Error("Child missing pid");
  return { child, pid: child.pid };
}

function sampleInput(wagesCents: number): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "TX",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

function trashName(pid: number, uuid: string, id: string): string {
  return `.trash-${pid}-${uuid}.${id}`;
}

afterEach(async () => {
  await Promise.all(children.map((child) => stopChild(child)));
  children.length = 0;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Stale hub trash sweep and lock-free reads", () => {
  it("deletes single and multiple dead-PID trash directories for existing returns and keeps subsequent reads lock-free", () => {
    const deadPid = getDeadPid();
    fc.assert(
      fc.property(
        fc.array(fc.uuid(), { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.constantFrom("listHub" as const, "readHubIndexAt" as const, "readHubReturnInput" as const),
        (uuids, wagesCents, trigger) => {
          const uniqueUuids = [...new Set(uuids)];
          const root = tempRoot();
          const household = createHousehold(root, "Home", NOW);
          const created = createHubReturn(root, {
            householdId: household.id,
            taxYear: 2025,
            label: "Existing 2025",
            input: sampleInput(wagesCents),
            now: NOW,
          });
          const ref = hubWorkspaceRef(root, created.workspaceId);
          const trashDirs = uniqueUuids.map((uuid) => {
            const dir = join(root, trashName(deadPid, uuid, created.workspaceId));
            cpSync(ref.dir, dir, { recursive: true });
            return dir;
          });

          expect(hasPendingHubRecovery(root)).toBe(true);

          if (trigger === "listHub") {
            expect(listHub(root).households[0]?.returns[0]?.state).toBe("workspace");
          } else if (trigger === "readHubIndexAt") {
            expect(readHubIndexAt(root).returns.map((entry) => entry.workspaceId)).toEqual([created.workspaceId]);
          } else {
            const read = readHubReturnInput(root, created.workspaceId);
            expect(read.ok).toBe(true);
            if (read.ok) expect(read.value.input).toMatchObject({ w2s: [{ box1WagesCents: wagesCents }] });
          }

          for (const dir of trashDirs) expect(existsSync(dir)).toBe(false);
          expect(existsSync(ref.dir)).toBe(true);
          expect(hasPendingHubRecovery(root)).toBe(false);

          withFileLock(join(root, ".hub-index.lock"), () => {
            expect(listHub(root).households[0]?.returns[0]?.state).toBe("workspace");
            expect(readHubIndexAt(root).returns).toHaveLength(1);
            const read = readHubReturnInput(root, created.workspaceId);
            expect(read.ok).toBe(true);
            if (read.ok) expect(read.value.input).toMatchObject({ w2s: [{ box1WagesCents: wagesCents }] });
          });
        },
      ),
      { numRuns: 15 },
    );
  });

  it("restores one copy and deletes duplicate dead-PID trash directories when the live workspace is missing", () => {
    const deadPid = getDeadPid();
    fc.assert(
      fc.property(
        fc.array(fc.uuid(), { minLength: 2, maxLength: 5 }).filter((list) => new Set(list).size >= 2),
        fc.integer({ min: 100_000, max: 9_000_000 }),
        (uuids, wagesCents) => {
          const uniqueUuids = [...new Set(uuids)];
          const root = tempRoot();
          const household = createHousehold(root, "Home", NOW);
          const created = createHubReturn(root, {
            householdId: household.id,
            taxYear: 2025,
            label: "Missing 2025",
            input: sampleInput(wagesCents),
            now: NOW,
          });
          const ref = hubWorkspaceRef(root, created.workspaceId);
          const trashDirs = uniqueUuids.map((uuid) => {
            const dir = join(root, trashName(deadPid, uuid, created.workspaceId));
            cpSync(ref.dir, dir, { recursive: true });
            return dir;
          });
          rmSync(ref.dir, { recursive: true, force: true });

          expect(existsSync(ref.dir)).toBe(false);
          expect(hasPendingHubRecovery(root)).toBe(true);

          expect(listHub(root).households[0]?.returns[0]?.state).toBe("workspace");
          expect(existsSync(ref.dir)).toBe(true);
          for (const dir of trashDirs) expect(existsSync(dir)).toBe(false);
          expect(hasPendingHubRecovery(root)).toBe(false);

          withFileLock(join(root, ".hub-index.lock"), () => {
            const read = readHubReturnInput(root, created.workspaceId);
            expect(read.ok).toBe(true);
            if (read.ok) expect(read.value.input).toMatchObject({ w2s: [{ box1WagesCents: wagesCents }] });
          });
        },
      ),
      { numRuns: 10 },
    );
  });

  it("leaves live-PID trash directories and symlinked trash entries untouched during sweeps", async () => {
    const deadPid = getDeadPid();
    const { pid: livePid } = await spawnSleeper();

    fc.assert(
      fc.property(fc.uuid(), fc.uuid(), fc.uuid(), (deadUuid, liveUuid, linkUuid) => {
        const root = tempRoot();
        const outside = join(root, "..", "outside-target");
        mkdirSync(outside, { recursive: true });
        writeFileSync(join(outside, "sentinel.txt"), linkUuid);

        const household = createHousehold(root, "Home", NOW);
        const created = createHubReturn(root, {
          householdId: household.id,
          taxYear: 2025,
          label: "Protected 2025",
          input: sampleInput(5_000_000),
          now: NOW,
        });
        const ref = hubWorkspaceRef(root, created.workspaceId);

        const staleTrash = join(root, trashName(deadPid, deadUuid, created.workspaceId));
        cpSync(ref.dir, staleTrash, { recursive: true });

        const liveTrash = join(root, trashName(livePid, liveUuid, created.workspaceId));
        cpSync(ref.dir, liveTrash, { recursive: true });

        const symlinkTrash = join(root, trashName(deadPid, linkUuid, created.workspaceId));
        symlinkSync(outside, symlinkTrash);

        expect(listHub(root).households[0]?.returns[0]?.state).toBe("workspace");

        expect(existsSync(staleTrash)).toBe(false);
        expect(existsSync(liveTrash)).toBe(true);
        expect(lstatSync(symlinkTrash).isSymbolicLink()).toBe(true);
        expect(readFileSync(join(outside, "sentinel.txt"), "utf8")).toBe(linkUuid);
        expect(hasPendingHubRecovery(root)).toBe(false);
        expect(readdirSync(root)).toContain(trashName(livePid, liveUuid, created.workspaceId));
        expect(readdirSync(root)).toContain(trashName(deadPid, linkUuid, created.workspaceId));
      }),
      { numRuns: 8 },
    );
  });

  it("keeps the dead-PID backup when the live workspace directory lacks intact data", async () => {
    const deadPid = getDeadPid();
    await fc.assert(
      fc.property(
        fc.uuid(),
        fc.integer({ min: 100_000, max: 9_000_000 }),
        fc.constantFrom("empty" as const, "no-head" as const, "no-revision" as const, "no-metadata" as const),
        (uuid, wagesCents, damage) => {
          const root = tempRoot();
          const household = createHousehold(root, "Home", NOW);
          const created = createHubReturn(root, {
            householdId: household.id,
            taxYear: 2025,
            label: "Partial 2025",
            input: sampleInput(wagesCents),
            now: NOW,
          });
          const ref = hubWorkspaceRef(root, created.workspaceId);
          const backup = join(root, trashName(deadPid, uuid, created.workspaceId));
          cpSync(ref.dir, backup, { recursive: true });
          if (damage === "empty") {
            rmSync(ref.dir, { recursive: true, force: true });
            mkdirSync(ref.dir);
          } else if (damage === "no-head") {
            rmSync(join(ref.dir, "head.json"));
          } else if (damage === "no-revision") {
            rmSync(join(ref.dir, "revisions", "000001.json"));
          } else {
            rmSync(join(ref.dir, "workspace.json"));
          }

          listHub(root);
          createHousehold(root, "Other", NOW);

          expect(existsSync(backup)).toBe(true);
          expect(readFileSync(join(backup, "revisions", "000001.json"), "utf8")).toContain(String(wagesCents));
          withFileLock(join(root, ".hub-index.lock"), () => {
            expect(listHub(root).households.flatMap((entry) => entry.returns)).toHaveLength(1);
          });
        },
      ),
      { numRuns: 12 },
    );
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "serves intact indexed returns from a read-only hub that holds dead-PID trash",
    async () => {
      const deadPid = getDeadPid();
      await fc.assert(
        fc.property(fc.uuid(), fc.integer({ min: 100_000, max: 9_000_000 }), fc.boolean(), (uuid, wagesCents, orphaned) => {
          const root = tempRoot();
          const household = createHousehold(root, "Home", NOW);
          const created = createHubReturn(root, {
            householdId: household.id,
            taxYear: 2025,
            label: "Read-only 2025",
            input: sampleInput(wagesCents),
            now: NOW,
          });
          const ref = hubWorkspaceRef(root, created.workspaceId);
          const trash = join(root, trashName(deadPid, uuid, orphaned ? "r-orphaned" : created.workspaceId));
          cpSync(ref.dir, trash, { recursive: true });

          chmodSync(root, 0o500);
          try {
            expect(listHub(root).households[0]?.returns[0]?.state).toBe("workspace");
            expect(readHubIndexAt(root).returns).toHaveLength(1);
            const read = readHubReturnInput(root, created.workspaceId);
            expect(read.ok).toBe(true);
            if (read.ok) expect(read.value.input).toMatchObject({ w2s: [{ box1WagesCents: wagesCents }] });
            expect(existsSync(trash)).toBe(true);
          } finally {
            chmodSync(root, 0o700);
          }

          listHub(root);
          expect(existsSync(trash)).toBe(false);
        }),
        { numRuns: 8 },
      );
    },
  );
});
