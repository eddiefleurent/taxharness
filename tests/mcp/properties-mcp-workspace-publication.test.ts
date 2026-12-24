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

it.each(["missing", "corrupt"])("preserves exact metadata when commit fails with a %s journal", (fault) => {
  const ref = target();
  const path = join(ref.dir, "sidecar.json");
  const original = ` { "schemaVersion":1, "filingProgress":{"federal":"pending"}, "submittedPathDigests":["${"a".repeat(64)}"] }\n`;
  writeFileSync(path, original);
  expect(() =>
    withSidecarRollback(ref, { schemaVersion: 1 }, () => {
      const journal = join(ref.dir, ".commit-journal.json");
      if (!readdirSync(ref.dir).includes(".commit-journal.json")) throw new Error("missing journal before injection");
      if (fault === "missing") rmSync(journal);
      else writeFileSync(journal, "{broken");
      throw new Error("head failed");
    }),
  ).toThrow("head failed");
  expect(readFileSync(path, "utf8")).toBe(original);
  expect(readdirSync(ref.dir)).toEqual(["sidecar.json"]);
});
