import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { readFileRegularNoFollow } from "../../src/workspace/fs-safe.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("readFileRegularNoFollow FIFO and regular-file behavior", () => {
  it.skipIf(process.platform === "win32")(
    "rejects POSIX named pipes immediately without blocking across labels",
    { timeout: 5_000 },
    () => {
      const dir = makeTempDir("taxharness-fifo-");
      const fifoPath = join(dir, "input.fifo");
      const mkfifo = spawnSync("mkfifo", [fifoPath], { encoding: "utf8" });
      expect(mkfifo.status, mkfifo.stderr).toBe(0);

      const labelArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 _-]{0,24}$/);
      const startedAt = performance.now();
      fc.assert(
        fc.property(labelArb, (label) => {
          const result = readFileRegularNoFollow(fifoPath, 1024, label);
          expect(result).toEqual({ ok: false, error: `Invalid ${label}: path is not a regular file.` });
        }),
        { numRuns: 20 },
      );
      expect(performance.now() - startedAt).toBeLessThan(2_000);
    },
  );

  it("reads exact bytes for arbitrary regular file payloads and enforces maxBytes", () => {
    const dir = makeTempDir("taxharness-regular-");
    const filePath = join(dir, "payload.bin");
    const labelArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 _-]{0,20}$/);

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
