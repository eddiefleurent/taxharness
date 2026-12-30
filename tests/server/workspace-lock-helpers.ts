import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname, tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, vi } from "vitest";
import { type LockOptions, normalizeLockHost, withFileLock, withFileLockAsync } from "../../src/workspace/lock.js";

export const LOCK_MODULE_PATH = fileURLToPath(new URL("../../src/workspace/lock.ts", import.meta.url));
export const HOST = normalizeLockHost(hostname());
export const TOKEN = "00000000-0000-4000-8000-000000000001";
export const OVER_CAP_MS = 11 * 60_000;
export const DAY_MS = 24 * 60 * 60_000;
export const FAST_LOCK = { unreadableLockStaleMs: 60, releaseGateBudgetMs: 180, releaseGateSyncBudgetMs: 50, acquireAttempts: 1 } as const;

export const roots: string[] = [];
export const children: ChildProcess[] = [];

export function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-lock-")));
  roots.push(root);
  return root;
}

export function lockLine(host: string, pid: number, started: number): string {
  return `${host} ${pid} ${started} ${TOKEN}`;
}

export function hostBootSeconds(): number {
  return Math.round(Date.now() / 1000 - uptime());
}

export function processStartSeconds(): number {
  return Math.round(Date.now() / 1000 - process.uptime());
}

export async function spawnSleeper(): Promise<{ child: ChildProcess; pid: number }> {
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

export async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  child.kill("SIGKILL");
  await closed;
}

export async function deadPid(): Promise<number> {
  const { child, pid } = await spawnSleeper();
  await stopChild(child);
  return pid;
}

let sharedLive: { child: ChildProcess; pid: number } | undefined;
let sharedDead = 0;

export const sharedLivePid = (): number => {
  if (!sharedLive) throw new Error("Shared lock sleeper not started");
  return sharedLive.pid;
};

export const sharedDeadLockPid = (): number => sharedDead;

export async function startSharedLockResources(): Promise<void> {
  sharedLive = await spawnSleeper();
  const index = children.indexOf(sharedLive.child);
  if (index >= 0) children.splice(index, 1);
  sharedDead = await deadPid();
}

export async function stopSharedLockResources(): Promise<void> {
  if (sharedLive) await stopChild(sharedLive.child);
}

export const failingLock = (lockPath: string, gatePath: string, gateContents: string, error: Error) =>
  withFileLockAsync(
    lockPath,
    async () => {
      writeFileSync(gatePath, gateContents);
      throw error;
    },
    FAST_LOCK,
  );

export function cleanupLockTestResources(): Promise<void> {
  return Promise.all(children.map((child) => stopChild(child))).then(() => {
    children.length = 0;
    for (const root of roots) rmSync(root, { recursive: true, force: true });
    roots.length = 0;
  });
}

export function expectSyncGateRelease(lockPath: string, gateContents: string, expected: string, options?: LockOptions): void {
  const waitSpy = vi.spyOn(Atomics, "wait");
  try {
    const result = withFileLock(
      lockPath,
      () => {
        writeFileSync(`${lockPath}.break`, gateContents);
        return expected;
      },
      options,
    );
    expect(result).toBe(expected);
    const totalSleepMs = waitSpy.mock.calls.reduce((sum, call) => sum + (typeof call[3] === "number" ? call[3] : 0), 0);
    expect(totalSleepMs).toBeLessThanOrEqual(500);
    expect(existsSync(lockPath)).toBe(true);
    unlinkSync(`${lockPath}.break`);
  } finally {
    waitSpy.mockRestore();
  }
}

export async function expectAsyncGateRelease(
  lockPath: string,
  gateContents: string,
  expected: string,
  lockRemaining: boolean,
  options?: LockOptions,
): Promise<void> {
  const waitSpy = vi.spyOn(Atomics, "wait");
  try {
    const result = await withFileLockAsync(
      lockPath,
      async () => {
        writeFileSync(`${lockPath}.break`, gateContents);
        return expected;
      },
      options,
    );
    expect(result).toBe(expected);
    expect(waitSpy).not.toHaveBeenCalled();
  } finally {
    waitSpy.mockRestore();
  }
  expect(existsSync(lockPath)).toBe(lockRemaining);
}

export async function waitUntil(predicate: () => boolean, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  return predicate();
}

export async function spawnBunUntilMarker(
  script: string,
  args: readonly string[],
  marker: string,
): Promise<{ child: ChildProcess; pid: number }> {
  const child = spawn("bun", ["-e", script, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  await new Promise<void>((resolveReady, rejectReady) => {
    let stdout = "";
    child.stdout?.on("data", (chunk) => {
      stdout += String(chunk);
      if (stdout.includes(marker)) resolveReady();
    });
    child.once("error", rejectReady);
    child.once("exit", (code) => rejectReady(new Error(`child exited early (${String(code)}): ${stderr}`)));
  });
  if (typeof child.pid !== "number") throw new Error("Child process missing pid");
  return { child, pid: child.pid };
}

export async function runBunToExit(script: string, args: readonly string[], timeoutMs: number): Promise<number | null> {
  const child = spawn("bun", ["-e", script, ...args], { stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  return await new Promise<number | null>((resolveExit, rejectExit) => {
    const timeout = setTimeout(() => rejectExit(new Error(`child hung past ${timeoutMs}ms: ${stderr}`)), timeoutMs);
    child.once("error", (err) => {
      clearTimeout(timeout);
      rejectExit(err);
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      resolveExit(code);
    });
  });
}

export function raceWorkerScript(): string {
  return `
    import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
    import { WorkspaceBusyError, withFileLock, withFileLockAsync } from ${JSON.stringify(LOCK_MODULE_PATH)};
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
}
