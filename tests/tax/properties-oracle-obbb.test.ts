import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeTaxHarness } from "../../scripts/oracles/compare.js";
import { generateObbbVectors } from "../../scripts/oracles/obbb-profiles.js";
import { calculateReturn } from "../../src/tax/engine.js";

const runner = "scripts/oracles/oracle-obbb.ts";

function withTempDir(run: (directory: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), "taxharness-obbb-"));
  try {
    run(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

function fakeOutputRows(overrideYear?: number) {
  return generateObbbVectors().map(({ taxsimid, draft }) => {
    const result = calculateReturn(draft);
    const normalized = normalizeTaxHarness(result);
    return {
      taxsimid,
      year: overrideYear ?? draft.taxYear,
      state: 0,
      ...normalized,
      additionalMedicareTax: result.federal.additionalMedicareTaxCents / 100,
    };
  });
}

describe("oracle-obbb CLI safety guards", () => {
  it("refuses --external when it collides with generated policyengine-input.json via direct, normalized, or symlinked path", () => {
    withTempDir((dir) => {
      const sentinel = JSON.stringify(fakeOutputRows());
      const inputPath = join(dir, "policyengine-input.json");
      const linkPath = join(dir, "saved-report.json");
      writeFileSync(inputPath, sentinel);
      symlinkSync(inputPath, linkPath);

      for (const externalPath of [inputPath, join(dir, ".", "policyengine-input.json"), linkPath]) {
        const child = spawnSync("bun", [runner, "--external", externalPath, "--out", dir], { encoding: "utf8" });
        expect(child.status).toBe(1);
        expect(child.stderr).toContain("policyengine-input.json");
        expect(readFileSync(inputPath, "utf8")).toBe(sentinel);
      }
    });
  });

  it("removes stale output files before invoking live Python bridges when either bridge fails", () => {
    withTempDir((dir) => {
      const outputPath = join(dir, "policyengine-output.json");
      const comparisonPath = join(dir, "comparison.json");
      const writeStale = () => {
        writeFileSync(outputPath, "stale-output");
        writeFileSync(comparisonPath, "stale-comparison");
      };

      writeStale();
      const firstBridge = spawnSync("bun", [runner, "--live", "--python", join(dir, "missing-python"), "--out", dir], { encoding: "utf8" });
      expect(firstBridge.status).toBe(1);
      expect(existsSync(outputPath)).toBe(false);
      expect(existsSync(comparisonPath)).toBe(false);

      writeStale();
      const fakePython = join(dir, "fake-python");
      writeFileSync(
        fakePython,
        '#!/usr/bin/env bash\nif [[ "$1" == *run_policyengine.py ]]; then echo "[]"; exit 0; fi\necho "medicare failure" >&2\nexit 2\n',
      );
      chmodSync(fakePython, 0o755);
      const secondBridge = spawnSync("bun", [runner, "--live", "--python", fakePython, "--out", dir], { encoding: "utf8" });
      expect(secondBridge.status).toBe(1);
      expect(secondBridge.stderr).toContain("medicare failure");
      expect(existsSync(outputPath)).toBe(false);
      expect(existsSync(comparisonPath)).toBe(false);
    });
  });

  it("replays a saved policyengine-output.json without deleting it and leaves no stale live outputs on identity mismatch", () => {
    withTempDir((dir) => {
      const savedPath = join(dir, "policyengine-output.json");
      const saved = JSON.stringify(fakeOutputRows(), null, 2);
      writeFileSync(savedPath, saved);
      const replay = spawnSync("bun", [runner, "--external", savedPath, "--out", dir], { encoding: "utf8" });
      expect(replay.status).toBe(0);
      expect(readFileSync(savedPath, "utf8")).toBe(saved);
      expect(existsSync(join(dir, "comparison.json"))).toBe(true);

      const mismatched = fakeOutputRows(2024);
      const medicare = Object.fromEntries(mismatched.map((row) => [String(row.taxsimid), row.additionalMedicareTax]));
      const rowsPath = join(dir, "rows.json");
      const medicarePath = join(dir, "medicare.json");
      writeFileSync(rowsPath, JSON.stringify(mismatched));
      writeFileSync(medicarePath, JSON.stringify(medicare));
      const fakePython = join(dir, "fake-python");
      writeFileSync(
        fakePython,
        `#!/usr/bin/env bash\nif [[ "$1" == *run_policyengine.py ]]; then cat "${rowsPath}"; exit 0; fi\ncat "${medicarePath}"\n`,
      );
      chmodSync(fakePython, 0o755);
      const liveMismatch = spawnSync("bun", [runner, "--live", "--python", fakePython, "--out", dir], { encoding: "utf8" });
      expect(liveMismatch.status).toBe(1);
      expect(liveMismatch.stderr).toContain("Missing or mismatched PolicyEngine result");
      expect(existsSync(savedPath)).toBe(false);
      expect(existsSync(join(dir, "comparison.json"))).toBe(false);
    });
  });
});
