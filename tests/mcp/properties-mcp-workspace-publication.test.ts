import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { initWorkspace } from "../../src/workspace/revisions.js";
import { withSidecarRollback } from "../../src/workspace/sidecar-store.js";

const roots: string[] = [];
function target() {
  const root = mkdtempSync(join(tmpdir(), "publication-"));
  roots.push(root);
  const dir = join(root, "ws");
  mkdirSync(dir);
  return { dir, id: "ws" };
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("keeps an empty destination untouched while preparing the snapshot and preserves a concurrent file", () => {
  const ref = target();
  expect(() =>
    initWorkspace(ref, {}, new Date().toISOString(), {
      beforePublish: () => {
        expect(readdirSync(ref.dir)).toEqual([]);
        writeFileSync(join(ref.dir, "other"), "concurrent");
      },
    }),
  ).toThrow("Workspace created concurrently");
  expect(readdirSync(ref.dir)).toEqual(["other"]);
});

it.each(["missing", "corrupt"])("restores exact metadata with a %s rollback backup", (fault) => {
  const ref = target();
  const path = join(ref.dir, "sidecar.json");
  const original = ' { "schemaVersion":1, "filingProgress":{"federal":"pending"}, "submittedPathDigests":["' + "a".repeat(64) + '"] }\n';
  writeFileSync(path, original);
  expect(() =>
    withSidecarRollback(ref, { schemaVersion: 1 }, () => {
      const name = readdirSync(ref.dir).find((entry) => entry.startsWith(".tmp-"));
      if (!name) throw new Error("missing backup before injection");
      if (fault === "missing") rmSync(join(ref.dir, name));
      else writeFileSync(join(ref.dir, name), "{broken");
      throw new Error("head failed");
    }),
  ).toThrow("head failed");
  expect(readFileSync(path, "utf8")).toBe(original);
  expect(readdirSync(ref.dir)).toEqual(["sidecar.json"]);
});
