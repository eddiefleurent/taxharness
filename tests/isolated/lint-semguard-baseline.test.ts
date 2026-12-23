import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  checkSemguardSafetyBaseline,
  DEFAULT_SEMGUARD_BASELINE_PATH,
  runSemguardBaselineGuard,
  ZERO_TARGET_SAFETY_RULES,
} from "../../scripts/lint/lint-semguard-baseline.ts";

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-semguard-baseline-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function spyConsoleError() {
  const spy = vi.spyOn(console, "error").mockReturnValue(undefined);
  onTestFinished(() => spy.mockRestore());
  return spy;
}

describe("lint-semguard-baseline", () => {
  it("passes on the repository baseline with zero tracked safety violations", () => {
    const errorSpy = spyConsoleError();
    const result = checkSemguardSafetyBaseline(DEFAULT_SEMGUARD_BASELINE_PATH);
    expect(result.ok).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.trackedTotal).toBe(0);
    expect(result.failedRules).toEqual([]);
    expect(result.totalViolations).toBeGreaterThan(0);
    for (const rule of ZERO_TARGET_SAFETY_RULES) {
      expect(result.counts[rule]).toBe(0);
    }
    expect(runSemguardBaselineGuard([DEFAULT_SEMGUARD_BASELINE_PATH])).toBe(0);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it("passes when baseline contains only non-safety rules", () => {
    const errorSpy = spyConsoleError();
    withTempDir((dir) => {
      const path = join(dir, "baseline.json");
      writeFileSync(
        path,
        JSON.stringify({
          version: 1,
          violations: [
            { rule: "typescript/nested-closures", bindings: {} },
            { rule: "typescript/no-await-in-loop", bindings: {} },
          ],
        }),
        "utf8",
      );
      const result = checkSemguardSafetyBaseline(path);
      expect(result.ok).toBe(true);
      expect(result.trackedTotal).toBe(0);
      expect(result.totalViolations).toBe(2);
      expect(result.failedRules).toEqual([]);
      expect(runSemguardBaselineGuard([path])).toBe(0);
      expect(errorSpy).not.toHaveBeenCalled();
    });
  });

  it.each(ZERO_TARGET_SAFETY_RULES)("fails when baseline contains %s", (rule) => {
    const errorSpy = spyConsoleError();
    withTempDir((dir) => {
      const path = join(dir, "baseline.json");
      writeFileSync(
        path,
        JSON.stringify({
          version: 1,
          violations: [
            { rule: "typescript/nested-closures", bindings: {} },
            { rule, bindings: {} },
          ],
        }),
        "utf8",
      );
      const result = checkSemguardSafetyBaseline(path);
      expect(result.ok).toBe(false);
      expect(result.error).toBeUndefined();
      expect(result.trackedTotal).toBe(1);
      expect(result.counts[rule]).toBe(1);
      expect(result.failedRules).toEqual([rule]);
      expect(runSemguardBaselineGuard([path])).toBe(1);
      expect(errorSpy).toHaveBeenCalledExactlyOnceWith(
        `lint-semguard-baseline: ${path} contains 1 forbidden zero-target safety violation(s): ${rule}=1`,
      );
    });
  });

  it("reports all violating safety rules when multiple are present", () => {
    const errorSpy = spyConsoleError();
    withTempDir((dir) => {
      const path = join(dir, "baseline.json");
      writeFileSync(
        path,
        JSON.stringify({
          version: 1,
          violations: [
            { rule: "typescript/no-as-cast", bindings: {} },
            { rule: "typescript/no-as-cast", bindings: {} },
            { rule: "structure/no-module-cycles", bindings: {} },
          ],
        }),
        "utf8",
      );
      const result = checkSemguardSafetyBaseline(path);
      expect(result.ok).toBe(false);
      expect(result.trackedTotal).toBe(3);
      expect(result.counts["typescript/no-as-cast"]).toBe(2);
      expect(result.counts["structure/no-module-cycles"]).toBe(1);
      expect(result.counts["typescript/no-non-null-assertion"]).toBe(0);
      expect(result.failedRules).toEqual(["structure/no-module-cycles", "typescript/no-as-cast"]);
      expect(runSemguardBaselineGuard([path])).toBe(1);
      expect(errorSpy).toHaveBeenCalledExactlyOnceWith(
        `lint-semguard-baseline: ${path} contains 3 forbidden zero-target safety violation(s): structure/no-module-cycles=1, typescript/no-as-cast=2`,
      );
    });
  });

  it("fails closed when the baseline file is missing", () => {
    const errorSpy = spyConsoleError();
    withTempDir((dir) => {
      const path = join(dir, "does-not-exist.json");
      const result = checkSemguardSafetyBaseline(path);
      expect(result.ok).toBe(false);
      expect(result.error).toContain("missing Semguard baseline file");
      expect(runSemguardBaselineGuard([path])).toBe(1);
      expect(errorSpy).toHaveBeenCalledExactlyOnceWith(`lint-semguard-baseline: ${result.error}`);
    });
  });

  it("fails closed on invalid JSON", () => {
    const errorSpy = spyConsoleError();
    withTempDir((dir) => {
      const path = join(dir, "broken.json");
      writeFileSync(path, "{not valid json", "utf8");
      const result = checkSemguardSafetyBaseline(path);
      expect(result.ok).toBe(false);
      expect(result.error).toContain("invalid JSON");
      expect(runSemguardBaselineGuard([path])).toBe(1);
      expect(errorSpy).toHaveBeenCalledExactlyOnceWith(`lint-semguard-baseline: ${result.error}`);
    });
  });

  it("fails closed on invalid baseline schema", () => {
    const errorSpy = spyConsoleError();
    withTempDir((dir) => {
      const path = join(dir, "bad-schema.json");
      writeFileSync(path, JSON.stringify({ version: 0, violations: "not-an-array" }), "utf8");
      const result = checkSemguardSafetyBaseline(path);
      expect(result.ok).toBe(false);
      expect(result.error).toContain("invalid Semguard baseline schema");
      expect(runSemguardBaselineGuard([path])).toBe(1);
      expect(errorSpy).toHaveBeenCalledExactlyOnceWith(`lint-semguard-baseline: ${result.error}`);
    });
  });
});
