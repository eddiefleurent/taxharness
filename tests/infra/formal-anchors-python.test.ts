import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FORMAL_DIR = join(ROOT, "formal");
const ANCHORS = join(FORMAL_DIR, "z3/anchors.py");
const VENV_PYTHON = join(FORMAL_DIR, ".venv/bin/python");

function candidates(): string[] {
  return [process.env.TAXHARNESS_PYTHON, VENV_PYTHON, "python3"].filter((candidate): candidate is string => Boolean(candidate));
}

function findPython(probe: string): string | null {
  for (const candidate of candidates()) {
    if (!existsSync(candidate) && candidate.includes("/")) continue;
    if (spawnSync(candidate, ["-c", probe], { encoding: "utf8" }).status === 0) return candidate;
  }
  return null;
}

const python = findPython("import sys");

describe("python z3 anchor snippets", () => {
  it("drifts on anchored parameter mutations and tolerates whitespace and trailing commas", () => {
    expect(python).not.toBeNull();
    const run = spawnSync(python!, ["-S", ANCHORS, "--self-test"], { cwd: ROOT, encoding: "utf8" });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("anchors self-test: ok");
  });
});
