import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_MOUNT_ALLOWLIST, findBareAppMounts } from "../../scripts/lint/lint-app-mount.js";

describe("lint-app-mount", () => {
  it("passes with zero bare App mounts in the repository", () => {
    expect(findBareAppMounts(process.cwd())).toEqual([]);
    expect(APP_MOUNT_ALLOWLIST.has("tests/isolated/ui-error-boundaries-and-chunk-recovery.test.ts")).toBe(true);
  });

  it("rejects bare createElement(App) and JSX <App /> without lazyLoaders outside the allowlist", () => {
    const root = mkdtempSync(join(tmpdir(), "app-mount-lint-"));
    try {
      mkdirSync(join(root, "tests", "isolated"), { recursive: true });
      writeFileSync(
        join(root, "tests", "isolated", "bad.test.ts"),
        [
          'import { createElement } from "react";',
          'import { App } from "../../src/ui/App.js";',
          "export const a = createElement(App);",
          "export const b = createElement(App, null);",
          "export const c = createElement(App, {});",
          'export const d = "createElement(App)";',
          "export const e = createElement(App, { lazyLoaders: {} });",
        ].join("\n"),
      );
      writeFileSync(
        join(root, "tests", "isolated", "bad-jsx.test.tsx"),
        ['import { App } from "../../src/ui/App.js";', "export const a = <App />;", "export const b = <App lazyLoaders={{}} />;"].join(
          "\n",
        ),
      );
      writeFileSync(
        join(root, "tests", "isolated", "ui-error-boundaries-and-chunk-recovery.test.ts"),
        ['import { createElement } from "react";', "export const allowed = createElement(App);"].join("\n"),
      );

      const violations = findBareAppMounts(root);
      expect(violations.map((v) => `${v.file}:${v.line}`)).toEqual([
        "tests/isolated/bad-jsx.test.tsx:2",
        "tests/isolated/bad.test.ts:3",
        "tests/isolated/bad.test.ts:4",
        "tests/isolated/bad.test.ts:5",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
