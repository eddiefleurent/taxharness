import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeLockHost, tryWithFileLock, WorkspaceBusyError, withFileLock, withFileLockAsync } from "../../src/workspace/lock.js";
import {
  children,
  cleanupLockTestResources,
  DAY_MS,
  deadPid,
  expectAsyncGateRelease,
  expectSyncGateRelease,
  HOST,
  hostBootSeconds,
  LOCK_MODULE_PATH,
  lockLine,
  OVER_CAP_MS,
  processStartSeconds,
  raceWorkerScript,
  runBunToExit,
  spawnBunUntilMarker,
  spawnSleeper,
  stopChild,
  tempRoot,
  waitUntil,
} from "./workspace-lock-helpers.js";

afterEach(cleanupLockTestResources);

describe("Same-host stale lock boot-time and age bounds", () => {
  it("recovers backdated same-host locks held by another live PID via sync and async lock APIs", async () => {
    const root = tempRoot();
    const { pid } = await spawnSleeper();
    const recentStarted = Math.round(Date.now() / 1000);
    const oldTime = new Date(Date.now() - DAY_MS);

    const syncLock = join(root, ".lock");
    writeFileSync(syncLock, lockLine(HOST, pid, recentStarted));
    utimesSync(syncLock, oldTime, oldTime);
    expect(withFileLock(syncLock, () => "sync-recovered")).toBe("sync-recovered");

    const asyncLock = join(root, ".dir.lock");
    writeFileSync(asyncLock, lockLine(HOST, pid, recentStarted));
    utimesSync(asyncLock, oldTime, oldTime);
    expect(await withFileLockAsync(asyncLock, async () => "async-recovered")).toBe("async-recovered");
  });

  it("recovers backdated same-host locks held by PID 1 across workspace, hub, and batch lock files", () => {
    const root = tempRoot();
    const recentStarted = Math.round(Date.now() / 1000);
    const oldTime = new Date(Date.now() - OVER_CAP_MS);

    for (const fileName of [".lock", ".hub-index.lock", ".dir.lock"]) {
      const lockPath = join(root, fileName);
      writeFileSync(lockPath, lockLine(HOST, 1, recentStarted));
      utimesSync(lockPath, oldTime, oldTime);
      expect(withFileLock(lockPath, () => fileName)).toBe(fileName);
    }
  });

  it("recovers fresh-mtime same-host locks immediately when started precedes host boot time", async () => {
    const root = tempRoot();
    const { pid } = await spawnSleeper();
    const preBootStarted = Math.max(0, hostBootSeconds() - 60);

    const childLock = join(root, ".lock");
    writeFileSync(childLock, lockLine(HOST, pid, preBootStarted));
    expect(withFileLock(childLock, () => "preboot-child")).toBe("preboot-child");

    const initLock = join(root, ".hub-index.lock");
    writeFileSync(initLock, lockLine(HOST, 1, preBootStarted));
    expect(withFileLock(initLock, () => "preboot-init")).toBe("preboot-init");
  });

  it("protects a fresh post-boot same-host lock held by a live child and recovers immediately after exit", async () => {
    const root = tempRoot();
    const { child, pid } = await spawnSleeper();
    const lockPath = join(root, ".lock");
    writeFileSync(lockPath, lockLine(HOST, pid, Math.round(Date.now() / 1000)));

    expect(() => withFileLock(lockPath, () => "stolen")).toThrow(WorkspaceBusyError);
    await expect(withFileLockAsync(lockPath, async () => "stolen")).rejects.toThrow(WorkspaceBusyError);

    await stopChild(child);
    expect(withFileLock(lockPath, () => "recovered-after-exit")).toBe("recovered-after-exit");
  });

  it("preserves live same-PID locks regardless of mtime while recovering mismatched and unregistered same-PID locks", async () => {
    const root = tempRoot();
    const liveLock = join(root, ".live.lock");
    withFileLock(liveLock, () => {
      utimesSync(liveLock, 1, 1);
      expect(() => withFileLock(liveLock, () => "stolen")).toThrow(WorkspaceBusyError);
    });
    expect(
      tryWithFileLock(liveLock, () => {
        expect(tryWithFileLock(liveLock, () => "stolen")).toEqual({ acquired: false });
        return "try-live";
      }),
    ).toEqual({ acquired: true, value: "try-live" });

    const asyncLiveLock = join(root, ".async-live.lock");
    await withFileLockAsync(asyncLiveLock, async () => {
      utimesSync(asyncLiveLock, 1, 1);
      expect(() => withFileLock(asyncLiveLock, () => "stolen")).toThrow(WorkspaceBusyError);
      await expect(withFileLockAsync(asyncLiveLock, async () => "stolen")).rejects.toThrow(WorkspaceBusyError);
    });

    const reusedPidLock = join(root, ".reused.lock");
    writeFileSync(reusedPidLock, lockLine(HOST, process.pid, Math.max(0, processStartSeconds() - 60)));
    expect(withFileLock(reusedPidLock, () => "reused-pid-recovered")).toBe("reused-pid-recovered");

    const orphanSyncLock = join(root, ".orphan-sync.lock");
    writeFileSync(orphanSyncLock, lockLine(HOST, process.pid, processStartSeconds()));
    expect(withFileLock(orphanSyncLock, () => "orphan-sync-recovered")).toBe("orphan-sync-recovered");

    const orphanAsyncLock = join(root, ".orphan-async.lock");
    writeFileSync(orphanAsyncLock, lockLine(HOST, process.pid, processStartSeconds()));
    expect(await withFileLockAsync(orphanAsyncLock, async () => "orphan-async-recovered")).toBe("orphan-async-recovered");
  });

  it("matches the independent staleness oracle across host, PID, boot-time, and age combinations", async () => {
    const { pid: liveOtherPid } = await spawnSleeper();
    const exitedPid = await deadPid();
    const nowS = Math.round(Date.now() / 1000);
    const preBootS = Math.max(0, hostBootSeconds() - 60);
    const selfStartS = processStartSeconds();

    fc.assert(
      fc.property(
        fc.constantFrom<"same" | "foreign">("same", "foreign"),
        fc.constantFrom<"self-live" | "self-orphan" | "self-old" | "other-live" | "other-dead">(
          "self-live",
          "self-orphan",
          "self-old",
          "other-live",
          "other-dead",
        ),
        fc.boolean(),
        fc.boolean(),
        (hostKind, pidKind, preBoot, expiredAge) => {
          const root = tempRoot();
          const lockPath = join(root, ".lock");
          if (hostKind === "same" && pidKind === "self-live") {
            withFileLock(lockPath, () => {
              if (expiredAge) {
                const oldAt = new Date(Date.now() - OVER_CAP_MS);
                utimesSync(lockPath, oldAt, oldAt);
              }
              expect(() => withFileLock(lockPath, () => "stolen")).toThrow(WorkspaceBusyError);
            });
            return;
          }

          const host = hostKind === "same" ? HOST : "other-host.local";
          const pid =
            pidKind === "self-live" || pidKind === "self-orphan" || pidKind === "self-old"
              ? process.pid
              : pidKind === "other-live"
                ? liveOtherPid
                : exitedPid;
          const started =
            pidKind === "self-live" || pidKind === "self-orphan"
              ? selfStartS
              : pidKind === "self-old"
                ? Math.max(0, selfStartS - 60)
                : preBoot
                  ? preBootS
                  : nowS;

          writeFileSync(lockPath, lockLine(host, pid, started));
          if (expiredAge) {
            const oldAt = new Date(Date.now() - OVER_CAP_MS);
            utimesSync(lockPath, oldAt, oldAt);
          }

          const expectedStale =
            hostKind === "foreign"
              ? expiredAge
              : pidKind === "self-orphan" || pidKind === "self-old"
                ? true
                : expiredAge || preBoot || pidKind === "other-dead";

          if (expectedStale) {
            expect(withFileLock(lockPath, () => "acquired")).toBe("acquired");
          } else {
            expect(() => withFileLock(lockPath, () => "stolen")).toThrow(WorkspaceBusyError);
          }
        },
      ),
      { numRuns: 20 },
    );
  }, 15_000);
});

describe("Sidecar gate serialization and inode-verified release", () => {
  it("blocks lock creation while a live .break gate is held and unblocks once released", async () => {
    const root = tempRoot();
    const { child, pid } = await spawnSleeper();
    const lockPath = join(root, ".lock");
    const gatePath = `${lockPath}.break`;
    writeFileSync(gatePath, lockLine(HOST, pid, Math.round(Date.now() / 1000)));

    expect(() => withFileLock(lockPath, () => "bypassed")).toThrow(WorkspaceBusyError);
    await expect(withFileLockAsync(lockPath, async () => "bypassed")).rejects.toThrow(WorkspaceBusyError);
    expect(existsSync(lockPath)).toBe(false);

    const triggerPath = join(root, ".release-gate");
    const releaserScript = `
      import { existsSync, rmSync } from "node:fs";
      const [gatePath, triggerPath] = process.argv.slice(1);
      process.stdout.write("READY\\n");
      const timer = setInterval(() => {
        if (!existsSync(triggerPath)) return;
        clearInterval(timer);
        rmSync(gatePath, { force: true });
      }, 10);
    `;
    const { child: releaser } = await spawnBunUntilMarker(releaserScript, [gatePath, triggerPath], "READY");
    writeFileSync(triggerPath, "go");
    expect(withFileLock(lockPath, () => "after-gate-release")).toBe("after-gate-release");
    await stopChild(releaser);
    await stopChild(child);
  });

  it("returns busy immediately from tryWithFileLock while a live .break gate is held and recovers a stale gate on try", async () => {
    const root = tempRoot();
    const { child, pid } = await spawnSleeper();
    const liveGateLock = join(root, ".trylive.lock");
    writeFileSync(`${liveGateLock}.break`, lockLine(HOST, pid, Math.round(Date.now() / 1000)));

    const liveWaitSpy = vi.spyOn(Atomics, "wait");
    try {
      expect(tryWithFileLock(liveGateLock, () => "bypassed")).toEqual({ acquired: false });
      expect(liveWaitSpy).not.toHaveBeenCalled();
    } finally {
      liveWaitSpy.mockRestore();
    }
    expect(existsSync(liveGateLock)).toBe(false);
    await stopChild(child);

    const exited = await deadPid();
    const nowS = Math.round(Date.now() / 1000);
    const staleGateLock = join(root, ".trystale.lock");
    writeFileSync(`${staleGateLock}.break`, lockLine(HOST, exited, nowS));
    writeFileSync(`${staleGateLock}.break.break`, lockLine(HOST, exited, nowS));
    const staleWaitSpy = vi.spyOn(Atomics, "wait");
    try {
      expect(tryWithFileLock(staleGateLock, () => "try-recovered")).toEqual({ acquired: true, value: "try-recovered" });
      expect(staleWaitSpy).not.toHaveBeenCalled();
    } finally {
      staleWaitSpy.mockRestore();
    }
    expect(existsSync(staleGateLock)).toBe(false);
    expect(existsSync(`${staleGateLock}.break`)).toBe(false);
  });

  it("recovers stale .break chains up to bounded depth and rejects deeper chains", async () => {
    const root = tempRoot();
    const exited = await deadPid();
    const nowS = Math.round(Date.now() / 1000);

    const shallowLock = join(root, ".shallow.lock");
    writeFileSync(shallowLock, lockLine(HOST, exited, nowS));
    writeFileSync(`${shallowLock}.break`, lockLine(HOST, exited, nowS));
    writeFileSync(`${shallowLock}.break.break`, lockLine(HOST, exited, nowS));
    expect(withFileLock(shallowLock, () => "recovered-nested")).toBe("recovered-nested");

    const deepLock = join(root, ".deep.lock");
    writeFileSync(`${deepLock}.break`, lockLine(HOST, exited, nowS));
    writeFileSync(`${deepLock}.break.break`, lockLine(HOST, exited, nowS));
    writeFileSync(`${deepLock}.break.break.break`, lockLine(HOST, exited, nowS));
    writeFileSync(`${deepLock}.break.break.break.break`, lockLine(HOST, exited, nowS));
    expect(() => withFileLock(deepLock, () => "too-deep")).toThrow(WorkspaceBusyError);
  });

  it("rejects symlinks at the lock path and sidecar gate with ELOOP", () => {
    const root = tempRoot();
    const target = join(root, "target");
    writeFileSync(target, "data");

    const symLock = join(root, ".sym.lock");
    symlinkSync(target, symLock);
    expect(() => withFileLock(symLock, () => "nope")).toThrow(/symbolic link/i);

    const symGateLock = join(root, ".symgate.lock");
    symlinkSync(target, `${symGateLock}.break`);
    expect(() => withFileLock(symGateLock, () => "nope")).toThrow(/symbolic link/i);
  });

  it("preserves a newer live lock and fn return value on delayed releaseLock even if .break is busy", async () => {
    const root = tempRoot();
    const { pid } = await spawnSleeper();
    const lockPath = join(root, ".delayed.lock");
    const gatePath = `${lockPath}.break`;
    const newerContents = lockLine(HOST, pid, Math.round(Date.now() / 1000));
    let newerIno = 0n;

    const result = await withFileLockAsync(lockPath, async () => {
      unlinkSync(lockPath);
      writeFileSync(lockPath, newerContents);
      newerIno = lstatSync(lockPath, { bigint: true }).ino;
      writeFileSync(gatePath, newerContents);
      return "original-result";
    });

    expect(result).toBe("original-result");
    expect(existsSync(lockPath)).toBe(true);
    expect(lstatSync(lockPath, { bigint: true }).ino).toBe(newerIno);
    expect(readFileSync(lockPath, "utf8")).toBe(newerContents);
  });

  it("skips unlinking when path is deleted or replaced by a symlink during fn execution", async () => {
    const root = tempRoot();
    const { pid } = await spawnSleeper();
    const liveGate = lockLine(HOST, pid, Math.round(Date.now() / 1000));

    const deletedLock = join(root, ".deleted.lock");
    const deletedResult = await withFileLockAsync(deletedLock, async () => {
      unlinkSync(deletedLock);
      writeFileSync(`${deletedLock}.break`, liveGate);
      return "deleted-ok";
    });
    expect(deletedResult).toBe("deleted-ok");
    expect(existsSync(deletedLock)).toBe(false);

    const symLock = join(root, ".replaced-sym.lock");
    const decoy = join(root, "decoy");
    writeFileSync(decoy, "keep");
    const symResult = await withFileLockAsync(symLock, async () => {
      unlinkSync(symLock);
      symlinkSync(decoy, symLock);
      writeFileSync(`${symLock}.break`, liveGate);
      return "sym-ok";
    });
    expect(symResult).toBe("sym-ok");
    expect(lstatSync(symLock).isSymbolicLink()).toBe(true);
  });

  it("clears contested empty .break gates past unreadable stale window without blocking async event loop", async () => {
    const root = tempRoot();

    const syncLock = join(root, ".contested-sync.lock");
    expectSyncGateRelease(syncLock, "", "sync-done");
    expect(withFileLock(syncLock, () => "sync-followup")).toBe("sync-followup");
    expect(existsSync(syncLock)).toBe(false);

    const asyncLock = join(root, ".contested-async.lock");
    await expectAsyncGateRelease(asyncLock, "", "async-done", false);
    expect(await withFileLockAsync(asyncLock, async () => "async-followup")).toBe("async-followup");
  }, 15_000);

  it("does not stall sync release or pause async timers while a live .break gate stays busy", async () => {
    const root = tempRoot();
    const { pid } = await spawnSleeper();
    const liveGate = lockLine(HOST, pid, Math.round(Date.now() / 1000));

    const syncLock = join(root, ".live-gate-sync.lock");
    expectSyncGateRelease(syncLock, liveGate, "sync-live-done");
    expect(withFileLock(syncLock, () => "sync-live-followup")).toBe("sync-live-followup");

    const asyncLock = join(root, ".live-gate-async.lock");
    await expectAsyncGateRelease(asyncLock, liveGate, "async-live-done", true);
    unlinkSync(`${asyncLock}.break`);
    expect(await withFileLockAsync(asyncLock, async () => "async-live-followup")).toBe("async-live-followup");
  }, 15_000);

  it("recovers orphaned same-PID lock immediately after persistent gate contention while preserving return and error semantics", async () => {
    const root = tempRoot();
    const { pid } = await spawnSleeper();
    const liveGate = lockLine(HOST, pid, Math.round(Date.now() / 1000));

    const returnLock = join(root, ".persist-return.lock");
    const returnGate = `${returnLock}.break`;
    await expectAsyncGateRelease(returnLock, liveGate, "kept-value", true);
    unlinkSync(returnGate);
    expect(withFileLock(returnLock, () => "recovered-sync")).toBe("recovered-sync");

    const errorLock = join(root, ".persist-error.lock");
    const errorGate = `${errorLock}.break`;
    const boom = new Error("callback-boom");
    await expect(
      withFileLockAsync(errorLock, async () => {
        writeFileSync(errorGate, liveGate);
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(existsSync(errorLock)).toBe(true);
    unlinkSync(errorGate);
    expect(await withFileLockAsync(errorLock, async () => "recovered-async")).toBe("recovered-async");
  }, 15_000);

  it("maintains strict mutual exclusion across concurrent processes racing stale recovery, creation, and release", async () => {
    const root = tempRoot();
    const lockPath = join(root, ".race.lock");
    const counterPath = join(root, "counter.txt");
    const activePath = join(root, "active.flag");
    const exited = await deadPid();
    writeFileSync(lockPath, lockLine(HOST, exited, Math.round(Date.now() / 1000)));
    writeFileSync(counterPath, "0");

    const workerScript = raceWorkerScript();

    const workerCount = 5;
    const results = await Promise.all(
      Array.from({ length: workerCount }, (_, index) => {
        const child = spawn("bun", ["-e", workerScript, lockPath, counterPath, activePath, String(index)], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        children.push(child);
        return new Promise<{ wins: number; overlaps: number }>((resolveWorker, rejectWorker) => {
          let stdout = "";
          let stderr = "";
          child.stdout?.on("data", (chunk) => {
            stdout += String(chunk);
          });
          child.stderr?.on("data", (chunk) => {
            stderr += String(chunk);
          });
          child.once("error", rejectWorker);
          child.once("close", (code) => {
            if (code !== 0) rejectWorker(new Error(`worker ${index} failed (${String(code)}): ${stderr}`));
            else resolveWorker(JSON.parse(stdout));
          });
        });
      }),
    );

    const totalWins = results.reduce((sum, item) => sum + item.wins, 0);
    const totalOverlaps = results.reduce((sum, item) => sum + item.overlaps, 0);
    expect(totalOverlaps).toBe(0);
    expect(totalWins).toBeGreaterThan(0);
    expect(Number(readFileSync(counterPath, "utf8"))).toBe(totalWins);
    expect(existsSync(lockPath)).toBe(false);
    expect(existsSync(`${lockPath}.break`)).toBe(false);
  }, 15_000);

  it("clears contested sync and async locks from live Process A so live Process B acquires within 1s", async () => {
    const root = tempRoot();
    const { pid: gatePid } = await spawnSleeper();
    const liveGate = lockLine(HOST, gatePid, Math.round(Date.now() / 1000));
    const syncLock = join(root, ".cross-sync.lock");
    const asyncLock = join(root, ".cross-async.lock");
    const processAScript = `
      import { existsSync, writeFileSync } from "node:fs";
      import { withFileLock, withFileLockAsync } from ${JSON.stringify(LOCK_MODULE_PATH)};
      const [syncLock, asyncLock, liveGate] = process.argv.slice(1);
      const syncOut = withFileLock(syncLock, () => {
        writeFileSync(syncLock + ".break", liveGate);
        return "a-sync";
      });
      if (syncOut !== "a-sync" || !existsSync(syncLock)) process.exit(2);
      const asyncOut = await withFileLockAsync(asyncLock, async () => {
        writeFileSync(asyncLock + ".break", liveGate);
        return "a-async";
      });
      if (asyncOut !== "a-async" || !existsSync(asyncLock)) process.exit(3);
      process.stdout.write("RELEASED\\n");
      setInterval(() => {}, 10_000);
    `;
    const { child: childA, pid: pidA } = await spawnBunUntilMarker(processAScript, [syncLock, asyncLock, liveGate], "RELEASED");

    expect(existsSync(syncLock)).toBe(true);
    expect(existsSync(asyncLock)).toBe(true);

    unlinkSync(`${syncLock}.break`);
    unlinkSync(`${asyncLock}.break`);

    expect(await waitUntil(() => !existsSync(syncLock) && !existsSync(asyncLock), 1_000)).toBe(true);
    expect(() => process.kill(pidA, 0)).not.toThrow();

    expect(withFileLock(syncLock, () => "b-sync-from-sync")).toBe("b-sync-from-sync");
    expect(await withFileLockAsync(syncLock, async () => "b-async-from-sync")).toBe("b-async-from-sync");
    expect(withFileLock(asyncLock, () => "b-sync-from-async")).toBe("b-sync-from-async");
    expect(await withFileLockAsync(asyncLock, async () => "b-async-from-async")).toBe("b-async-from-async");
    await stopChild(childA);
  }, 15_000);

  it("lets a short-lived process exit cleanly after queuing deferred cleanup without hanging on timers", async () => {
    const root = tempRoot();
    const { pid: gatePid } = await spawnSleeper();
    const liveGate = lockLine(HOST, gatePid, Math.round(Date.now() / 1000));
    const lockPath = join(root, ".short-lived.lock");
    const cliScript = `
      import { writeFileSync } from "node:fs";
      import { withFileLock } from ${JSON.stringify(LOCK_MODULE_PATH)};
      const [lockPath, liveGate] = process.argv.slice(1);
      withFileLock(lockPath, () => {
        writeFileSync(lockPath + ".break", liveGate);
      });
    `;
    const exitCode = await runBunToExit(cliScript, [lockPath, liveGate], 2_500);

    expect(exitCode).toBe(0);
    expect(existsSync(lockPath)).toBe(true);
    unlinkSync(`${lockPath}.break`);
    expect(withFileLock(lockPath, () => "recovered-after-cli-exit")).toBe("recovered-after-cli-exit");
  }, 15_000);

  it("preserves replacement locks and symlinks when deferred cleanup retries after .break clears", async () => {
    const root = tempRoot();
    const { pid: gatePid } = await spawnSleeper();
    const liveGate = lockLine(HOST, gatePid, Math.round(Date.now() / 1000));
    const replacedLock = join(root, ".deferred-replaced.lock");
    const symLock = join(root, ".deferred-sym.lock");
    const decoy = join(root, "decoy.txt");
    writeFileSync(decoy, "keep-decoy");
    const processAScript = `
      import { writeFileSync } from "node:fs";
      import { withFileLock } from ${JSON.stringify(LOCK_MODULE_PATH)};
      const [replacedLock, symLock, liveGate] = process.argv.slice(1);
      withFileLock(replacedLock, () => { writeFileSync(replacedLock + ".break", liveGate); });
      withFileLock(symLock, () => { writeFileSync(symLock + ".break", liveGate); });
      process.stdout.write("QUEUED\\n");
      setInterval(() => {}, 10_000);
    `;
    const { child: childA } = await spawnBunUntilMarker(processAScript, [replacedLock, symLock, liveGate], "QUEUED");

    unlinkSync(replacedLock);
    writeFileSync(replacedLock, liveGate);
    const newerIno = lstatSync(replacedLock, { bigint: true }).ino;
    unlinkSync(symLock);
    symlinkSync(decoy, symLock);

    unlinkSync(`${replacedLock}.break`);
    unlinkSync(`${symLock}.break`);
    await new Promise((resolve) => setTimeout(resolve, 350));

    expect(existsSync(replacedLock)).toBe(true);
    expect(lstatSync(replacedLock, { bigint: true }).ino).toBe(newerIno);
    expect(readFileSync(replacedLock, "utf8")).toBe(liveGate);
    expect(lstatSync(symLock).isSymbolicLink()).toBe(true);
    expect(readFileSync(decoy, "utf8")).toBe("keep-decoy");
    await stopChild(childA);
  }, 15_000);
});

describe("Non-ASCII hostname UTF-8 byte bounding and read limit", () => {
  it("property: normalizeLockHost bounds UTF-8 bytes to 64 on code-point boundaries with no whitespace", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", minLength: 0, maxLength: 120 }), (raw) => {
        const normalized = normalizeLockHost(raw);
        expect(normalized.length).toBeGreaterThan(0);
        expect(/\s/.test(normalized)).toBe(false);
        expect(Buffer.byteLength(normalized, "utf8")).toBeLessThanOrEqual(64);
        expect(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(normalized, "utf8"))).toBe(normalized);
      }),
      { numRuns: 100 },
    );
  });

  it("handles 64-character multi-byte hostnames for acquire, contention, and release without leaking", async () => {
    for (const rawHost of ["é".repeat(64), "中".repeat(64), "🚀".repeat(64)]) {
      vi.resetModules();
      vi.doMock("node:os", async () => {
        const actual = await vi.importActual<typeof import("node:os")>("node:os");
        return { ...actual, hostname: () => rawHost };
      });
      try {
        const mockedLock = await import("../../src/workspace/lock.js");
        const root = tempRoot();
        const lockPath = join(root, ".utf8.lock");
        const pastUnreadable = new Date(Date.now() - 5_000);

        const result = mockedLock.withFileLock(lockPath, () => {
          const payload = readFileSync(lockPath, "utf8");
          const [writtenHost = ""] = payload.split(" ");
          expect(writtenHost).toBe(normalizeLockHost(rawHost));
          expect(Buffer.byteLength(writtenHost, "utf8")).toBeLessThanOrEqual(64);
          expect(Buffer.byteLength(payload, "utf8")).toBeLessThanOrEqual(256);
          utimesSync(lockPath, pastUnreadable, pastUnreadable);
          expect(() => mockedLock.withFileLock(lockPath, () => "stolen")).toThrow(mockedLock.WorkspaceBusyError);
          return "utf8-ok";
        });

        expect(result).toBe("utf8-ok");
        expect(existsSync(lockPath)).toBe(false);
      } finally {
        vi.doUnmock("node:os");
        vi.resetModules();
      }
    }
  });

  it("reads 64-character non-ASCII foreign lock files over 128 UTF-8 bytes without premature stale recovery", () => {
    const root = tempRoot();
    const lockPath = join(root, ".foreign-utf8.lock");
    const foreignHost = "中".repeat(64);
    const payload = lockLine(foreignHost, 4242, Math.round(Date.now() / 1000));
    expect(Buffer.byteLength(payload, "utf8")).toBeGreaterThan(128);
    expect(Buffer.byteLength(payload, "utf8")).toBeLessThanOrEqual(256);

    writeFileSync(lockPath, payload);
    const fiveSecondsAgo = new Date(Date.now() - 5_000);
    utimesSync(lockPath, fiveSecondsAgo, fiveSecondsAgo);

    expect(() => withFileLock(lockPath, () => "stolen")).toThrow(WorkspaceBusyError);
  });
});
