import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { APP_MOUNT_ALLOWLIST, findBareAppMounts } from "../../scripts/lint/lint-app-mount.js";

function withTempTests(files: Record<string, string>, run: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), "app-mount-lint-"));
  try {
    mkdirSync(join(root, "tests", "isolated"), { recursive: true });
    for (const [relPath, content] of Object.entries(files)) {
      writeFileSync(join(root, relPath), content);
    }
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("lint-app-mount", () => {
  it("passes with zero bare or incomplete App mounts in the repository", () => {
    expect(findBareAppMounts(process.cwd())).toEqual([]);
    expect(APP_MOUNT_ALLOWLIST.has("tests/isolated/ui-error-boundaries-and-chunk-recovery.test.ts")).toBe(true);
  });

  it("rejects bare, empty, and partial createElement(App) mounts outside the allowlist", () => {
    withTempTests(
      {
        "tests/isolated/bad.test.ts": [
          'import React, { createElement } from "react";',
          'import { App } from "../../src/ui/App.js";',
          'import { preloadedAppLoaders } from "../helpers/app-mount.js";',
          "declare const loadBoundary: () => Promise<unknown>;",
          "declare const loadWorkspace: () => Promise<unknown>;",
          "declare const preloadedProps: Record<string, unknown>;",
          "declare const flag: boolean;",
          "const emptyLoaders = {};",
          "const emptyProps = {};",
          "const aliasToEmpty = emptyLoaders;",
          "const partialLoaders = { workspace: loadWorkspace };",
          "const partialProps = { lazyLoaders: partialLoaders };",
          "const undefLoader = undefined;",
          "const fullLoaders = { workspaceBoundary: loadBoundary, workspace: loadWorkspace };",
          "export const v01 = createElement(App);",
          "export const v02 = createElement(App, null);",
          "export const v03 = createElement(App, undefined);",
          "export const v04 = createElement(App, void 0);",
          "export const v05 = createElement(App, {});",
          "export const v06 = createElement(App, { lazyLoaders: {} });",
          "export const v07 = createElement(App, { lazyLoaders: { workspace: loadWorkspace } });",
          "export const v08 = createElement(App, { lazyLoaders: { workspaceBoundary: loadBoundary } });",
          "export const v09 = createElement(App, { lazyLoaders: { workspaceBoundary: loadBoundary, workspace: undefined } });",
          "export const v10 = createElement(App, { lazyLoaders: { workspaceBoundary: null, workspace: loadWorkspace } });",
          "export const v11 = createElement(App, { lazyLoaders: undefined });",
          "export const v12 = createElement(App, { lazyLoaders: null });",
          "export const v13 = createElement(App, { lazyLoaders: {} as typeof preloadedAppLoaders });",
          "export const v14 = createElement(App, { lazyLoaders: {} satisfies Record<string, unknown> });",
          "export const v15 = createElement(App, { ...preloadedProps, lazyLoaders: {} });",
          "export const v16 = createElement(App, { lazyLoaders: { ...preloadedAppLoaders, workspace: undefined } });",
          "export const v17 = createElement(App, { ...emptyProps });",
          "export const v18 = createElement(App, { lazyLoaders: emptyLoaders });",
          "export const v19 = createElement(App, { lazyLoaders: partialLoaders });",
          "export const v20 = createElement(App, { lazyLoaders: { ...partialLoaders } });",
          "export const v21 = createElement(App, { lazyLoaders: aliasToEmpty });",
          "export const v22 = createElement(App, partialProps);",
          "export const v23 = createElement(App, { lazyLoaders: flag ? {} : fullLoaders });",
          "export const v24 = createElement(App, { lazyLoaders: { workspaceBoundary: loadBoundary, workspace: undefLoader } });",
          "export const v25 = React.createElement(App, { lazyLoaders: {} });",
          "export function shadowed() {",
          "  const fullLoaders = {};",
          "  return createElement(App, { lazyLoaders: fullLoaders });",
          "}",
          "export const ignoredString = 'createElement(App)';",
        ].join("\n"),
        "tests/isolated/ui-error-boundaries-and-chunk-recovery.test.ts": [
          'import { createElement } from "react";',
          "export const allowedBare = createElement(App);",
          "export const allowedEmpty = createElement(App, { lazyLoaders: {} });",
        ].join("\n"),
      },
      (root) => {
        const violations = findBareAppMounts(root);
        expect(violations.map((v) => `${v.file}:${v.line}`)).toEqual([
          ...Array.from({ length: 25 }, (_, i) => `tests/isolated/bad.test.ts:${15 + i}`),
          "tests/isolated/bad.test.ts:42",
        ]);
      },
    );
  });

  it("rejects bare, empty, partial, and overridden JSX <App /> mounts", () => {
    withTempTests(
      {
        "tests/isolated/bad-jsx.test.tsx": [
          'import { App } from "../../src/ui/App.js";',
          "declare const loadBoundary: () => Promise<unknown>;",
          "declare const loadWorkspace: () => Promise<unknown>;",
          "declare const preloadedProps: Record<string, unknown>;",
          "const emptyProps = {};",
          "const partialProps = { lazyLoaders: { workspace: loadWorkspace } };",
          "export const j01 = <App />;",
          "export const j02 = <App lazyLoaders={{}} />;",
          "export const j03 = <App lazyLoaders={{ workspace: loadWorkspace }} />;",
          "export const j04 = <App lazyLoaders={{ workspaceBoundary: loadBoundary }} />;",
          "export const j05 = <App lazyLoaders={{ workspaceBoundary: loadBoundary, workspace: undefined }} />;",
          "export const j06 = <App lazyLoaders={undefined} />;",
          "export const j07 = <App lazyLoaders={null} />;",
          "export const j08 = <App lazyLoaders />;",
          'export const j09 = <App lazyLoaders="invalid" />;',
          "export const j10 = <App {...preloadedProps} lazyLoaders={{}} />;",
          "export const j11 = <App {...emptyProps} />;",
          "export const j12 = <App {...partialProps} />;",
          "export const j13 = <App></App>;",
        ].join("\n"),
      },
      (root) => {
        const violations = findBareAppMounts(root);
        expect(violations.map((v) => `${v.file}:${v.line}`)).toEqual(
          Array.from({ length: 13 }, (_, i) => `tests/isolated/bad-jsx.test.tsx:${7 + i}`),
        );
      },
    );
  });

  it("accepts complete preloaded loaders, opaque helpers, and valid overrides across mount forms", () => {
    withTempTests(
      {
        "tests/isolated/good.test.ts": [
          'import { createElement } from "react";',
          'import { App } from "../../src/ui/App.js";',
          'import { preloadedAppLoaders } from "../helpers/app-mount.js";',
          "declare const workspaceBoundary: () => Promise<unknown>;",
          "declare const workspace: () => Promise<unknown>;",
          "declare const preloadedProps: Record<string, unknown>;",
          "declare const flag: boolean;",
          "const fullLoaders = { workspaceBoundary, workspace };",
          "const partialLoaders = { workspace };",
          "const emptyLoaders = {};",
          "export const g01 = createElement(App, { lazyLoaders: { workspaceBoundary, workspace } });",
          'export const g02 = createElement(App, { lazyLoaders: { "workspaceBoundary": workspaceBoundary, "workspace": workspace } });',
          "export const g03 = createElement(App, { lazyLoaders: { workspaceBoundary, workspace: undefined, workspace } });",
          "export const g04 = createElement(App, { lazyLoaders: preloadedAppLoaders });",
          "export const g05 = createElement(App, { lazyLoaders: fullLoaders });",
          "export const g06 = createElement(App, { lazyLoaders: { ...preloadedAppLoaders } });",
          "export const g07 = createElement(App, { lazyLoaders: { ...partialLoaders, workspaceBoundary } });",
          "export const g08 = createElement(App, { ...preloadedProps });",
          "export const g09 = createElement(App, { lazyLoaders: {}, ...preloadedProps });",
          "export const g10 = createElement(App, { lazyLoaders: { workspace: undefined, ...preloadedAppLoaders } });",
          "export const g11 = createElement(App, { lazyLoaders: flag ? preloadedAppLoaders : fullLoaders });",
          "export function mountWithParam(emptyLoaders: typeof preloadedAppLoaders) {",
          "  return createElement(App, { lazyLoaders: emptyLoaders });",
          "}",
          "export function mountWithProps(props: Record<string, unknown>) {",
          "  return createElement(App, props);",
          "}",
        ].join("\n"),
        "tests/isolated/good-jsx.test.tsx": [
          'import { App } from "../../src/ui/App.js";',
          'import { preloadedAppLoaders } from "../helpers/app-mount.js";',
          "declare const workspaceBoundary: () => Promise<unknown>;",
          "declare const workspace: () => Promise<unknown>;",
          "declare const preloadedProps: Record<string, unknown>;",
          "const fullLoaders = { workspaceBoundary, workspace };",
          "const fullProps = { lazyLoaders: fullLoaders };",
          "export const j01 = <App lazyLoaders={{ workspaceBoundary, workspace }} />;",
          "export const j02 = <App lazyLoaders={preloadedAppLoaders} />;",
          "export const j03 = <App lazyLoaders={fullLoaders} />;",
          "export const j04 = <App {...fullProps} />;",
          "export const j05 = <App lazyLoaders={{}} {...preloadedProps} />;",
        ].join("\n"),
      },
      (root) => {
        expect(findBareAppMounts(root)).toEqual([]);
      },
    );
  });

  it("terminates on cyclic const references and rejects them", () => {
    withTempTests(
      {
        "tests/isolated/cycle.test.ts": [
          'import { createElement } from "react";',
          'import { App } from "../../src/ui/App.js";',
          "const a: unknown = b;",
          "const b: unknown = a;",
          "export const c = createElement(App, { lazyLoaders: a });",
        ].join("\n"),
      },
      (root) => {
        const violations = findBareAppMounts(root);
        expect(violations.map((v) => `${v.file}:${v.line}`)).toEqual(["tests/isolated/cycle.test.ts:5"]);
      },
    );
  });
});
