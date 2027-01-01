import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { WORKSPACE_GUIDE_URI } from "../../src/mcp/core/resources.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { startHeadless } from "../helpers/mcp-headless-client.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-roll-forward-")));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

describe("roll-forward argument direction", () => {
  it("property: canonical and explicit alias names all roll the existing source into the new target", async () => {
    const client = await startHeadless(tempDir(), [], { toolMode: "full" });
    try {
      await client.call("taxharness_workspace_open", { workspace: "source-return", taxYear: 2025, filingStatus: "single", state: "NC" });
      let sequence = 0;
      const keyCombinations = [
        ["workspace", "rollForwardFrom"],
        ["workspace", "sourceWorkspace"],
        ["targetWorkspace", "rollForwardFrom"],
        ["targetWorkspace", "sourceWorkspace"],
      ] as const;
      await fc.assert(
        fc.asyncProperty(fc.shuffledSubarray(keyCombinations, { minLength: 4, maxLength: 4 }), async (combinations) => {
          for (const [targetKey, sourceKey] of combinations) {
            sequence += 1;
            const target = `rolled-target-${sequence}`;
            const rolled = await client.rawToolCall("taxharness_roll_forward", { [targetKey]: target, [sourceKey]: "source-return" });
            expect(rolled.isError).toBe(false);
            expect(rolled.payload).toMatchObject({ created: true, revision: 1 });
            expect(asRecord(rolled.payload.continuity).sourceYear).toBe(2025);

            const status = await client.rawToolCall("taxharness_workspace_status", { workspace: target, includeInput: true });
            expect(status.isError).toBe(false);
            expect(asRecord(status.payload.input)).toMatchObject({ taxYear: 2026, filingStatus: "single", state: "NC" });
          }
        }),
        { numRuns: 1 },
      );
    } finally {
      await client.stop();
    }
  }, 30_000);

  it("rejects duplicate target or source names instead of choosing a precedence silently", async () => {
    const client = await startHeadless(tempDir(), [], { toolMode: "full" });
    try {
      await client.call("taxharness_workspace_open", { workspace: "source-return", taxYear: 2025, filingStatus: "single", state: "NC" });
      const duplicateTarget = await client.rawToolCall("taxharness_roll_forward", {
        workspace: "canonical-target",
        targetWorkspace: "alias-target",
        rollForwardFrom: "source-return",
      });
      expect(duplicateTarget.isError).toBe(true);
      expect(String(duplicateTarget.payload.error)).toMatch(/only one target/i);
      expect(String(duplicateTarget.payload.error)).toContain("workspace");
      expect(String(duplicateTarget.payload.error)).toContain("targetWorkspace");

      const duplicateSource = await client.rawToolCall("taxharness_roll_forward", {
        workspace: "unambiguous-target",
        rollForwardFrom: "source-return",
        sourceWorkspace: "source-return",
      });
      expect(duplicateSource.isError).toBe(true);
      expect(String(duplicateSource.payload.error)).toMatch(/only one source/i);
      expect(String(duplicateSource.payload.error)).toContain("rollForwardFrom");
      expect(String(duplicateSource.payload.error)).toContain("sourceWorkspace");

      for (const absent of ["canonical-target", "alias-target", "unambiguous-target"]) {
        const status = await client.rawToolCall("taxharness_workspace_status", { workspace: absent });
        expect(status.isError).toBe(true);
      }
    } finally {
      await client.stop();
    }
  }, 30_000);

  it("advertises the required target and source alias groups in compact tool search", async () => {
    const client = await startHeadless(tempDir(), [], { toolMode: "compact" });
    try {
      const result = await client.rawToolCall("taxharness_tool_search", { names: ["taxharness_roll_forward"] });
      expect(result.isError).toBe(false);
      const matches = Array.isArray(result.payload.matches) ? result.payload.matches : [];
      expect(matches).toHaveLength(1);
      const match = asRecord(matches[0]);
      expect(match.required).toEqual([]);
      expect(match.requiredOneOf).toEqual([
        ["workspace", "targetWorkspace"],
        ["rollForwardFrom", "sourceWorkspace"],
      ]);
      expect(asRecord(match.argKeys)).toMatchObject({
        workspace: "string",
        targetWorkspace: "string",
        rollForwardFrom: "string",
        sourceWorkspace: "string",
      });
    } finally {
      await client.stop();
    }
  }, 30_000);

  it("exposes the direction in the tool schema and workspace guide", async () => {
    const tool = resolveStdioTools(true).find((candidate) => candidate.name === "taxharness_roll_forward");
    expect(tool?.name).toBe("taxharness_roll_forward");
    const properties = asRecord(tool?.inputSchema.properties);
    for (const key of ["workspace", "targetWorkspace"]) {
      expect(asRecord(properties[key]).description).toMatch(/target/i);
      expect(asRecord(properties[key]).description).toMatch(/new|create/i);
    }
    for (const key of ["rollForwardFrom", "sourceWorkspace"]) {
      expect(asRecord(properties[key]).description).toMatch(/source/i);
      expect(asRecord(properties[key]).description).toMatch(/existing|prior/i);
    }
    expect(tool?.description).toMatch(/target/i);
    expect(tool?.description).toMatch(/source/i);

    const client = await startHeadless(tempDir(), [], { toolMode: "full" });
    try {
      const guide = await client.readResource(WORKSPACE_GUIDE_URI);
      expect(guide.text).toContain("workspace");
      expect(guide.text).toContain("targetWorkspace");
      expect(guide.text).toContain("rollForwardFrom");
      expect(guide.text).toContain("sourceWorkspace");
      expect(guide.text).toMatch(/new target/i);
      expect(guide.text).toMatch(/existing source/i);
    } finally {
      await client.stop();
    }
  }, 30_000);
});
