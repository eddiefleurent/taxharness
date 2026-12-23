import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("dependency ignore rules in worktrees", () => {
  it("ignores node_modules as a directory or a linked dependency tree", () => {
    const root = mkdtempSync(join(tmpdir(), "taxharness-ignore-"));
    try {
      const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
      expect(git("init", "-q").status).toBe(0);
      writeFileSync(join(root, ".gitignore"), readFileSync(".gitignore"));
      const target = join(root, "dependencies");
      mkdirSync(target);
      for (const linked of [false, true]) {
        const modules = join(root, "node_modules");
        if (linked) symlinkSync(target, modules, "dir");
        else mkdirSync(modules);
        expect(git("check-ignore", "--no-index", "-q", "node_modules").status).toBe(0);
        if (!linked) {
          for (const child of ["pkg/index.js", "@scope/pkg/package.json", ".bin/tool"]) {
            expect(git("check-ignore", "--no-index", "-q", `node_modules/${child}`).status).toBe(0);
          }
        }
        rmSync(modules, { recursive: !linked });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
