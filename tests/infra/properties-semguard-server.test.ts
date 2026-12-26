import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";

const dir = mkdtempSync(join(tmpdir(), "th-semguard-server-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const VERSION = /^SEMGUARD_VERSION[ :?]*=\s*(\S+)/m.exec(readFileSync("Makefile", "utf8"))?.[1] ?? "";

function tool(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

describe("semguard leaves no server running", () => {
  it.each([0, 1, 7])("make lint-semguard starts no server and reports a check that exits %i", (exitCode) => {
    const server = join(dir, `server-${exitCode}`);
    const baseline = join(dir, `baseline-${exitCode}`);
    const semguard = tool(
      `semguard-${exitCode}`,
      `[ "$1" = "--version" ] && { echo "semguard ${VERSION}"; exit 0; }\ncase " $* " in *" --no-server "*) ;; *) touch "${server}" ;; esac\nexit ${exitCode}`,
    );
    const bun = tool(`bun-${exitCode}`, `touch "${baseline}"`);
    const run = spawnSync("make", ["lint-semguard", `SEMGUARD=${semguard}`, `BUN=${bun}`], { encoding: "utf8" });
    expect(run.status === 0, run.stderr).toBe(exitCode === 0);
    expect(existsSync(baseline)).toBe(exitCode === 0);
    expect(existsSync(server)).toBe(false);
  });

  it("the pull request check starts no server either", () => {
    const plan = planPrCheck({ base: "origin/main", changed: ["src/tax/engine.ts"], root: process.cwd() });
    const calls = plan.steps.flatMap((step) => step.commands ?? []).filter(({ command }) => command === "semguard");
    expect(calls.length).toBeGreaterThan(0);
    for (const { args } of calls) expect(args).toContain("--no-server");
  });
});
