import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { hostname, tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeLockHost, tryWithFileLock, WorkspaceBusyError, withFileLock, withFileLockAsync } from "../../src/workspace/lock.js";

const HOST = normalizeLockHost(hostname());
const TOKEN = "00000000-0000-4000-8000-000000000001";
const OVER_CAP_MS = 11 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const roots: string[] = [];
const children: ChildProcess[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-lock-")));
  roots.push(root);
  return root;
}

function lockLine(host: string, pid: number, started: number): string {
  return `${host} ${pid} ${started} ${TOKEN}`;
}

function hostBootSeconds(): number {
  return Math.round(Date.now() / 1000 - uptime());
}

function processStartSeconds(): number {
  return Math.round(Date.now() / 1000 - process.uptime());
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
  if (typeof child.pid !== "number") throw new Error("Child process missing pid");
  return { child, pid: child.pid };
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.kill("SIGKILL");
  await closed;
}

async function deadPid(): Promise<number> {
  const { child, pid } = await spawnSleeper();
  await stopChild(child);
  return pid;
}

afterEach(async () => {
  await Promise.all(children.map((child) => stopChild(child)));
  children.length = 0;
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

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

    const asyncLiveLock = join(root, ".async-live.lock");
    await withFileLockAsync(asyncLiveLock, async () => {
      utimesSync(asyncLiveLock, 1, 1);
      expect(() => withFileLock(asyncLiveLock, () => "stolen")).toThrow(WorkspaceBusyError);
      await expect(withFileLockAsync(asyncLiveLock, async () => "stolen")).rejects.toThrow(WorkspaceBusyError);
    });

    const reusedPidLock = join(root, ".reused.lock");
    const wrongStarted = Math.max(0, processStartSeconds() - 60);
    writeFileSync(reusedPidLock, lockLine(HOST, process.pid, wrongStarted));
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

    const releaser = spawn(
      "bun",
      ["-e", `setTimeout(() => { require("node:fs").rmSync(process.argv[1], { force: true }); }, 35);`, gatePath],
      { stdio: "ignore" },
    );
    children.push(releaser);
    expect(withFileLock(lockPath, () => "after-gate-release")).toBe("after-gate-release");
    await stopChild(child);
  });

  it("returns busy immediately from tryWithFileLock while a live .break gate is held and recovers a stale gate on try", async () => {
    const root = tempRoot();
    const { child, pid } = await spawnSleeper();
    const liveGateLock = join(root, ".trylive.lock");
    writeFileSync(`${liveGateLock}.break`, lockLine(HOST, pid, Math.round(Date.now() / 1000)));

    const tLive = performance.now();
    expect(tryWithFileLock(liveGateLock, () => "bypassed")).toEqual({ acquired: false });
    expect(performance.now() - tLive).toBeLessThan(30);
    expect(existsSync(liveGateLock)).toBe(false);
    await stopChild(child);

    const exited = await deadPid();
    const nowS = Math.round(Date.now() / 1000);
    const staleGateLock = join(root, ".trystale.lock");
    writeFileSync(`${staleGateLock}.break`, lockLine(HOST, exited, nowS));
    writeFileSync(`${staleGateLock}.break.break`, lockLine(HOST, exited, nowS));
    const tStale = performance.now();
    expect(tryWithFileLock(staleGateLock, () => "try-recovered")).toEqual({ acquired: true, value: "try-recovered" });
    expect(performance.now() - tStale).toBeLessThan(30);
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
    const syncStartedAt = Date.now();
    const syncResult = withFileLock(syncLock, () => {
      writeFileSync(`${syncLock}.break`, "");
      return "sync-done";
    });
    expect(syncResult).toBe("sync-done");
    expect(Date.now() - syncStartedAt).toBeLessThan(1_000);
    expect(existsSync(syncLock)).toBe(true);
    unlinkSync(`${syncLock}.break`);
    expect(withFileLock(syncLock, () => "sync-followup")).toBe("sync-followup");
    expect(existsSync(syncLock)).toBe(false);

    const asyncLock = join(root, ".contested-async.lock");
    let maxTimerGapMs = 0;
    let lastTickAt = Date.now();
    let timer: ReturnType<typeof setInterval> | undefined;
    const asyncResult = await withFileLockAsync(asyncLock, async () => {
      writeFileSync(`${asyncLock}.break`, "");
      lastTickAt = Date.now();
      timer = setInterval(() => {
        const now = Date.now();
        maxTimerGapMs = Math.max(maxTimerGapMs, now - lastTickAt);
        lastTickAt = now;
      }, 5);
      return "async-done";
    });
    if (timer) clearInterval(timer);
    expect(asyncResult).toBe("async-done");
    expect(maxTimerGapMs).toBeLessThan(30);
    expect(existsSync(asyncLock)).toBe(false);
    expect(await withFileLockAsync(asyncLock, async () => "async-followup")).toBe("async-followup");
  }, 15_000);

  it("does not stall sync release or pause async timers while a live .break gate stays busy", async () => {
    const root = tempRoot();
    const { pid } = await spawnSleeper();
    const liveGate = lockLine(HOST, pid, Math.round(Date.now() / 1000));

    const syncLock = join(root, ".live-gate-sync.lock");
    const syncStartedAt = Date.now();
    const syncResult = withFileLock(syncLock, () => {
      writeFileSync(`${syncLock}.break`, liveGate);
      return "sync-live-done";
    });
    expect(syncResult).toBe("sync-live-done");
    expect(Date.now() - syncStartedAt).toBeLessThan(1_000);
    expect(existsSync(syncLock)).toBe(true);
    unlinkSync(`${syncLock}.break`);
    expect(withFileLock(syncLock, () => "sync-live-followup")).toBe("sync-live-followup");

    const asyncLock = join(root, ".live-gate-async.lock");
    let maxTimerGapMs = 0;
    let lastTickAt = Date.now();
    let timer: ReturnType<typeof setInterval> | undefined;
    const asyncResult = await withFileLockAsync(asyncLock, async () => {
      writeFileSync(`${asyncLock}.break`, liveGate);
      lastTickAt = Date.now();
      timer = setInterval(() => {
        const now = Date.now();
        maxTimerGapMs = Math.max(maxTimerGapMs, now - lastTickAt);
        lastTickAt = now;
      }, 5);
      return "async-live-done";
    });
    if (timer) clearInterval(timer);
    expect(asyncResult).toBe("async-live-done");
    expect(maxTimerGapMs).toBeLessThan(30);
    expect(existsSync(asyncLock)).toBe(true);
    unlinkSync(`${asyncLock}.break`);
    expect(await withFileLockAsync(asyncLock, async () => "async-live-followup")).toBe("async-live-followup");
  }, 15_000);

  it("recovers orphaned same-PID lock immediately after persistent gate contention while preserving return and error semantics", async () => {
    const root = tempRoot();
    const { pid } = await spawnSleeper();
    const liveGate = lockLine(HOST, pid, Math.round(Date.now() / 1000));

    const returnLock = join(root, ".persist-return.lock");
    const returnGate = `${returnLock}.break`;
    const value = await withFileLockAsync(returnLock, async () => {
      writeFileSync(returnGate, liveGate);
      return "kept-value";
    });
    expect(value).toBe("kept-value");
    expect(existsSync(returnLock)).toBe(true);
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

    const lockModulePath = fileURLToPath(new URL("../../src/workspace/lock.ts", import.meta.url));
    const workerScript = `
      import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
      import { WorkspaceBusyError, withFileLock, withFileLockAsync } from ${JSON.stringify(lockModulePath)};
      const [lockPath, counterPath, activePath, id] = process.argv.slice(1);
      let wins = 0;
      let overlaps = 0;
      for (let i = 0; i < 6; i += 1) {
        const useAsync = (Number(id) + i) % 2 === 1;
        const critical = () => {
          if (existsSync(activePath)) overlaps += 1;
          writeFileSync(activePath, id);
          const count = Number(readFileSync(counterPath, "utf8"));
          const until = Date.now() + 3;
          while (Date.now() < until) {}
          writeFileSync(counterPath, String(count + 1));
          unlinkSync(activePath);
          wins += 1;
        };
        try {
          if (useAsync) {
            await withFileLockAsync(lockPath, async () => { critical(); });
          } else {
            withFileLock(lockPath, critical);
          }
        } catch (err) {
          if (!(err instanceof WorkspaceBusyError)) throw err;
        }
      }
      process.stdout.write(JSON.stringify({ wins, overlaps }));
    `;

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
