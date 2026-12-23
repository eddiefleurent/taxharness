import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  CSS_BUDGET_BYTES,
  checkBundleBudget,
  classifyRouteBudget,
  JS_BUDGET_BYTES,
  MAIN_CSS_BUDGET_BYTES,
  MAIN_JS_BUDGET_BYTES,
} from "../../scripts/verify/check-bundle-budget.js";

describe("workbench entry bundle budgets", () => {
  it("applies the tightened main budget to the single workbench entry and the default budget elsewhere", () => {
    expect(classifyRouteBudget("index.html")).toEqual({
      routeClass: "main",
      jsBudgetBytes: MAIN_JS_BUDGET_BYTES,
      cssBudgetBytes: MAIN_CSS_BUDGET_BYTES,
    });
    expect(classifyRouteBudget("nested/index.html")).toEqual({
      routeClass: "main",
      jsBudgetBytes: JS_BUDGET_BYTES,
      cssBudgetBytes: CSS_BUDGET_BYTES,
    });
  });

  it("fails the budget when the cold-entry JavaScript exceeds the main gzip budget", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    onTestFinished(() => {
      errorSpy.mockRestore();
      logSpy.mockRestore();
    });
    const dir = mkdtempSync(join(tmpdir(), "taxharness-route-budget-"));
    try {
      mkdirSync(join(dir, "assets"), { recursive: true });
      writeFileSync(join(dir, "assets", "small.css"), "body{color:#fff}");
      writeFileSync(join(dir, "assets", "small.js"), "console.log(1);");
      writeFileSync(join(dir, "index.html"), '<link rel="stylesheet" href="/assets/small.css"><script src="/assets/small.js"></script>');
      expect(checkBundleBudget(dir).ok).toBe(true);

      writeFileSync(join(dir, "assets", "big.js"), randomBytes(MAIN_JS_BUDGET_BYTES + 2_000));
      writeFileSync(join(dir, "index.html"), '<link rel="stylesheet" href="/assets/small.css"><script src="/assets/big.js"></script>');
      expect(checkBundleBudget(dir).ok).toBe(false);
      expect(errorSpy).toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
