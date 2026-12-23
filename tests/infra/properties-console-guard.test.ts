import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it.skipIf(spawnSync("semguard", ["--version"]).error?.message.includes("ENOENT"))(
  "rejects console output in sensitive modules while allowing unrelated methods",
  () => {
    const root = mkdtempSync(join(tmpdir(), "console-guard-"));
    const rule = ".semguard/rules/no-console-in-sensitive-paths.dl";
    try {
      mkdirSync(join(root, ".semguard/rules"), { recursive: true });
      copyFileSync(rule, join(root, rule));
      copyFileSync("semguard.toml", join(root, "semguard.toml"));
      for (const dir of ["ui", "server", "mcp", "mcp/core", "pipeline"]) {
        mkdirSync(join(root, "src", dir), { recursive: true });
        const file = join(root, "src", dir, dir === "ui" ? "view.tsx" : "local-server.ts");
        writeFileSync(file, "logger.error(value);\nconsole.table(value);\n");
      }
      const result = spawnSync("semguard", ["check", "--no-server", "--format", "json"], { cwd: root, encoding: "utf8" });
      expect(result.status).toBe(1);
      const { violations } = JSON.parse(result.stdout);
      expect(violations).toHaveLength(5);
      for (const finding of violations)
        expect(finding).toMatchObject({ rule: "no-console-in-sensitive-paths", severity: "error", line: 2 });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
