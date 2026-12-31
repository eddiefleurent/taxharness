import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { computeFormalCacheKey } from "../../scripts/verify/formal-cache.js";
import { formalZ3CacheMap } from "../../scripts/verify/formal-cache-specs.js";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";
import { runProperty } from "../helpers/property-harness.js";

const SUBMIT_GATES = ["return-merge", "source-conservation"] as const;
const SUBMIT_MODULES = readdirSync("src/mcp/submit").map((file) => `src/mcp/submit/${file}`);
const UNRELATED = ["docs/guide.md", "src/mcp/server.ts", "src/mcp/submitted-notes.ts", "src/ui/App.tsx", "src/export/reader.ts"];

it("selects both merge conservation gates for every MCP submit module, alone or mixed with unrelated files", () => {
  expect(SUBMIT_MODULES).toContain("src/mcp/submit/batch.ts");
  const gatesFor = (changed: readonly string[]) =>
    planPrCheck({ base: "origin/main", changed }).steps.filter((step) => SUBMIT_GATES.some((gate) => step.name === `formal-${gate}`));
  for (const file of SUBMIT_MODULES) {
    expect(
      gatesFor([file]).map((step) => ({ name: step.name, skipped: step.skipped, commands: step.commands })),
      file,
    ).toEqual(
      SUBMIT_GATES.map((gate) => ({
        name: `formal-${gate}`,
        skipped: false,
        commands: [{ command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", gate] }],
      })),
    );
  }
  runProperty({
    name: "submit edits always select the merge conservation gates and unrelated edits never do",
    runs: 50,
    baseSeed: 0x5b_1e57,
    generate: (rng) => ({ submit: SUBMIT_MODULES.filter(() => rng.bool(0.1)), unrelated: UNRELATED.filter(() => rng.bool(0.5)) }),
    check: ({ submit, unrelated }) => {
      const gates = gatesFor([...unrelated, ...submit]);
      expect(gates).toHaveLength(SUBMIT_GATES.length);
      for (const gate of gates) expect(gate.skipped, gate.name).toBe(submit.length === 0);
    },
  });
});

it("selects and invalidates source conservation when workspace revisions change", async () => {
  const gate = planPrCheck({ base: "origin/main", changed: ["src/workspace/revisions.ts"] }).steps.find(
    (step) => step.name === "formal-source-conservation",
  );
  expect(gate?.skipped).toBe(false);
  expect(gate?.commands).toEqual([{ command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "source-conservation"] }]);
  const cwd = mkdtempSync(path.join(tmpdir(), "taxharness-revision-cache-"));
  try {
    mkdirSync(path.join(cwd, "src/workspace"), { recursive: true });
    const revisionPath = path.join(cwd, "src/workspace/revisions.ts");
    cpSync("src/workspace/revisions.ts", revisionPath);
    const spec = { name: "source-conservation", cwd, ...formalZ3CacheMap("formal", "python3")["source-conservation"], entrypoints: [] };
    const before = await computeFormalCacheKey(spec);
    expect(await computeFormalCacheKey(spec)).toBe(before);
    appendFileSync(revisionPath, "\nexport const cacheProbe = 1;\n");
    expect(await computeFormalCacheKey(spec)).not.toBe(before);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("invalidates cached merge conservation verdicts when an MCP submit module changes", async () => {
  const cwd = mkdtempSync(path.join(tmpdir(), "taxharness-submit-cache-"));
  try {
    mkdirSync(path.join(cwd, "src/mcp"), { recursive: true });
    cpSync("src/mcp/submit", path.join(cwd, "src/mcp/submit"), { recursive: true });
    const caches = formalZ3CacheMap("formal", "python3");
    for (const name of SUBMIT_GATES) {
      const spec = { name, cwd, ...caches[name], entrypoints: [] };
      const before = await computeFormalCacheKey(spec);
      expect(await computeFormalCacheKey(spec)).toBe(before);
      appendFileSync(path.join(cwd, "src/mcp/submit/batch.ts"), "\nexport const cacheProbe = 1;\n");
      expect(await computeFormalCacheKey(spec), name).not.toBe(before);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
