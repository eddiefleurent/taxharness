import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { readLocalTaxInputFile } from "../../src/mcp/io/local-input.js";
import { readFileRegularNoFollow, readJson, syncDir } from "../../src/workspace/fs-safe.js";
import { tryWithFileLock } from "../../src/workspace/lock.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

function makeFifo(fifoPath: string): void {
  const result = spawnSync("mkfifo", [fifoPath], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
}

function openFdCount(): number | null {
  if (process.platform !== "linux" || !existsSync("/proc/self/fd")) return null;
  return readdirSync("/proc/self/fd").length;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("readFileRegularNoFollow non-blocking non-regular file rejection and regular-file reads", () => {
  it.skipIf(process.platform === "win32")(
    "rejects POSIX named pipes immediately without blocking or leaking file descriptors",
    { timeout: 5_000 },
    async () => {
      const dir = makeTempDir("taxharness-fifo-");
      const fifoPath = join(dir, "input.fifo");
      makeFifo(fifoPath);

      const labelArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 _-]{0,24}$/);
      const beforeFds = openFdCount();
      const startedAt = performance.now();
      fc.assert(
        fc.property(labelArb, (label) => {
          const result = readFileRegularNoFollow(fifoPath, 1024, label);
          expect(result).toEqual({ ok: false, error: `Invalid ${label}: path is not a regular file.` });
        }),
        { numRuns: 25 },
      );
      expect(performance.now() - startedAt).toBeLessThan(2_000);

      expect(readJson(fifoPath, "workspace file")).toEqual({ ok: false, error: "Invalid workspace file: path is not a regular file." });

      const localInputResult = await readLocalTaxInputFile(fifoPath);
      expect(localInputResult).toEqual({ ok: false, error: "Invalid inputPath: path is not a regular file." });

      const lockAttempt = tryWithFileLock(fifoPath, () => "acquired");
      expect(lockAttempt).toEqual({ acquired: false });

      expect(() => syncDir(fifoPath)).toThrow();

      const afterFds = openFdCount();
      if (beforeFds !== null && afterFds !== null) {
        expect(afterFds).toBeLessThanOrEqual(beforeFds + 2);
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "rejects directories, character devices, Unix sockets, and symlinks to FIFOs without blocking or leaking fds",
    { timeout: 5_000 },
    async () => {
      const dir = makeTempDir("taxharness-nonreg-");
      const subDir = join(dir, "nested");
      mkdirSync(subDir);
      const fifoPath = join(dir, "pipe.fifo");
      makeFifo(fifoPath);
      const fifoLink = join(dir, "pipe-link.fifo");
      symlinkSync(fifoPath, fifoLink);
      const sockPath = join(dir, "ipc.sock");

      const server = createServer();
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(sockPath, () => resolve());
      });

      const beforeFds = openFdCount();
      try {
        expect(readFileRegularNoFollow(subDir, 1024, "inputPath")).toEqual({
          ok: false,
          error: "Invalid inputPath: path is not a regular file.",
        });

        expect(readFileRegularNoFollow("/dev/null", 1024, "inputPath")).toEqual({
          ok: false,
          error: "Invalid inputPath: path is not a regular file.",
        });

        expect(readFileRegularNoFollow(fifoLink, 1024, "inputPath")).toEqual({
          ok: false,
          code: "ELOOP",
          error: "Invalid inputPath: symlinks are not allowed in the path.",
        });

        const sockResult = readFileRegularNoFollow(sockPath, 1024, "inputPath");
        expect(sockResult.ok).toBe(false);
        if (!sockResult.ok) {
          expect(sockResult.error).toBe("Invalid inputPath: unable to read file.");
        }
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }

      const afterFds = openFdCount();
      if (beforeFds !== null && afterFds !== null) {
        expect(afterFds).toBeLessThanOrEqual(beforeFds + 2);
      }
    },
  );

  it("reads exact bytes for arbitrary regular file payloads and enforces maxBytes", () => {
    const dir = makeTempDir("taxharness-regular-");
    const filePath = join(dir, "payload.bin");
    const labelArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 _-]{0,20}$/);

    const beforeFds = openFdCount();
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 4096 }), labelArb, (payload, label) => {
        writeFileSync(filePath, payload);
        const result = readFileRegularNoFollow(filePath, payload.length, label);
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(Array.from(result.bytes)).toEqual(Array.from(payload));
        }

        if (payload.length > 0) {
          const oversized = readFileRegularNoFollow(filePath, payload.length - 1, label);
          expect(oversized).toEqual({ ok: false, error: `Invalid ${label}: file exceeds the size limit.` });
        }
      }),
      { numRuns: 30 },
    );

    const afterFds = openFdCount();
    if (beforeFds !== null && afterFds !== null) {
      expect(afterFds).toBeLessThanOrEqual(beforeFds + 2);
    }
  });

  it.skipIf(process.platform === "win32")("preserves ENOENT and ELOOP error semantics", () => {
    const dir = makeTempDir("taxharness-errors-");
    const missingPath = join(dir, "missing.json");
    expect(readFileRegularNoFollow(missingPath, 1024, "inputPath")).toEqual({
      ok: false,
      code: "ENOENT",
      error: "Invalid inputPath: file not found.",
    });

    const targetPath = join(dir, "target.json");
    const linkPath = join(dir, "link.json");
    writeFileSync(targetPath, "{}");
    symlinkSync(targetPath, linkPath);
    expect(readFileRegularNoFollow(linkPath, 1024, "inputPath")).toEqual({
      ok: false,
      code: "ELOOP",
      error: "Invalid inputPath: symlinks are not allowed in the path.",
    });
  });
});
