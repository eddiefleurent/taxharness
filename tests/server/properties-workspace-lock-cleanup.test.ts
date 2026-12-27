import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { children, cleanupLockTestResources, HOST, LOCK_MODULE_PATH, lockLine, spawnSleeper, tempRoot } from "./workspace-lock-helpers.js";

afterEach(cleanupLockTestResources);

const FD_LIMIT = 256;
const venvPython = join(process.cwd(), "formal", ".venv", "bin", "python");
const python = process.env.TAXHARNESS_PYTHON || (existsSync(venvPython) ? venvPython : "python3");

const LIMIT_SCRIPT = `
import os, resource, sys
limit = int(sys.argv[1])
soft, hard = resource.getrlimit(resource.RLIMIT_NOFILE)
target = limit if hard == resource.RLIM_INFINITY else min(limit, hard)
resource.setrlimit(resource.RLIMIT_NOFILE, (target, hard))
os.execvp("bun", ["bun", *sys.argv[2:]])
`;

const EXHAUSTION_SCRIPT = `
  import { closeSync, existsSync, openSync, unlinkSync, writeFileSync } from "node:fs";
  import { withFileLock } from ${JSON.stringify(LOCK_MODULE_PATH)};
  const [own, replaced, removed, liveLine, holdMs] = process.argv.slice(1);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const paths = [own, replaced, removed];
  for (const path of paths) withFileLock(path, () => writeFileSync(path + ".break", liveLine));
  unlinkSync(replaced);
  writeFileSync(replaced, liveLine);
  unlinkSync(removed);
  const hogs = [];
  let exhausted = "";
  try {
    for (;;) hogs.push(openSync("/dev/null", "r"));
  } catch (err) {
    exhausted = err.code;
  }
  for (const path of paths) unlinkSync(path + ".break");
  await sleep(Number(holdMs));
  const heldWhileExhausted = existsSync(own);
  for (const fd of hogs) closeSync(fd);
  const deadline = Date.now() + 3000;
  while (existsSync(own) && Date.now() < deadline) await sleep(15);
  process.stdout.write(JSON.stringify({ exhausted, heldWhileExhausted, ownCleared: !existsSync(own) }));
`;

function runUnderFdLimit(args: readonly string[]): Promise<unknown> {
  const child = spawn(python, ["-c", LIMIT_SCRIPT, String(FD_LIMIT), "-e", EXHAUSTION_SCRIPT, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr += String(chunk);
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) reject(new Error(`child failed (${String(code)}): ${stderr}`));
      else resolve(JSON.parse(stdout));
    });
  });
}

describe.skipIf(process.platform === "win32")("Deferred unlock ownership verification under descriptor exhaustion", () => {
  it("property: retries through EMFILE and unlinks only the lock it still owns", async () => {
    const { pid } = await spawnSleeper();
    const liveLine = lockLine(HOST, pid, Math.round(Date.now() / 1000));
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 600 }), async (holdMs) => {
        const root = tempRoot();
        const own = join(root, ".own.lock");
        const replaced = join(root, ".replaced.lock");
        const removed = join(root, ".removed.lock");

        const result = await runUnderFdLimit([own, replaced, removed, liveLine, String(holdMs)]);

        expect(result).toEqual({ exhausted: "EMFILE", heldWhileExhausted: true, ownCleared: true });
        expect(readFileSync(replaced, "utf8")).toBe(liveLine);
        expect(lstatSync(replaced).isFile()).toBe(true);
        expect(existsSync(removed)).toBe(false);
      }),
      { numRuns: 3 },
    );
  }, 30_000);
});
