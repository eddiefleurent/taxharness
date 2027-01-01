import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { type HeadlessClient, startHeadless } from "../helpers/mcp-headless-client.js";

const dirs: string[] = [];
const canonicalNames = resolveStdioTools(true).map((tool) => tool.name);

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-unknown-tool-")));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function errorText(result: Awaited<ReturnType<HeadlessClient["rawToolCall"]>>): string {
  return String(result.payload.error);
}

describe("direct wrong-name MCP tool calls", () => {
  it("property: prefix-stripped registered names produce the canonical did-you-mean error in compact mode", async () => {
    const client = await startHeadless(tempDir(), [], { toolMode: "compact" });
    try {
      await fc.assert(
        fc.asyncProperty(fc.constantFrom(...canonicalNames), async (canonical) => {
          const short = canonical.slice("taxharness_".length);
          const direct = await client.rawToolCall(short, {});
          const wrapped = await client.rawToolCall("taxharness_tool_call", { name: short, arguments: {} });
          expect(direct.isError).toBe(true);
          expect(wrapped.isError).toBe(true);
          const expected = `Unknown TaxHarness tool "${short}". Did you mean "${canonical}"?`;
          expect(errorText(direct)).toBe(expected);
          expect(errorText(wrapped)).toBe(expected);
        }),
        { numRuns: 12 },
      );
    } finally {
      await client.stop();
    }
  }, 30_000);

  it("property: direct compact calls also complete prefix-stripped discovery tool names", async () => {
    const client = await startHeadless(tempDir(), [], { toolMode: "compact" });
    try {
      await fc.assert(
        fc.asyncProperty(fc.constantFrom(...client.availableTools), async (canonical) => {
          const short = canonical.slice("taxharness_".length);
          const direct = await client.rawToolCall(short, {});
          expect(direct.isError).toBe(true);
          expect(errorText(direct)).toBe(`Unknown TaxHarness tool "${short}". Did you mean "${canonical}"?`);
        }),
        { numRuns: 6 },
      );
    } finally {
      await client.stop();
    }
  }, 30_000);

  it("property: compact and full modes both identify the canonical tool for prefix-stripped names", async () => {
    for (const toolMode of ["compact", "full"] as const) {
      const client = await startHeadless(tempDir(), [], { toolMode });
      try {
        await fc.assert(
          fc.asyncProperty(fc.constantFrom(...canonicalNames), async (canonical) => {
            const short = canonical.slice("taxharness_".length);
            const direct = await client.rawToolCall(short, {});
            expect(direct.isError).toBe(true);
            expect(errorText(direct)).toContain(`Did you mean "${canonical}"?`);
          }),
          { numRuns: 6 },
        );
      } finally {
        await client.stop();
      }
    }
  }, 30_000);

  it("property: headless modes reject UI bridge tools with the same disabled error", async () => {
    const bridgeNames = ["taxharness_ui_bridge_start", "taxharness_ui_bridge_stop"] as const;
    const expected = "UI bridge tools are disabled in headless mode.";
    for (const toolMode of ["compact", "full"] as const) {
      const client = await startHeadless(tempDir(), [], { toolMode });
      try {
        await fc.assert(
          fc.asyncProperty(fc.constantFrom(...bridgeNames), async (name) => {
            const direct = await client.rawToolCall(name, {});
            expect(direct.isError).toBe(true);
            expect(errorText(direct)).toBe(expected);
            if (toolMode === "compact") {
              const wrapped = await client.rawToolCall("taxharness_tool_call", { name, arguments: {} });
              expect(wrapped.isError).toBe(true);
              expect(errorText(wrapped)).toBe(expected);
            }
          }),
          { numRuns: 4 },
        );
      } finally {
        await client.stop();
      }
    }
  }, 30_000);

  it("finds revision-guarded workspace tools by expectedRevision", async () => {
    const client = await startHeadless(tempDir(), [], { toolMode: "compact" });
    try {
      const result = await client.rawToolCall("taxharness_tool_search", { category: "workspace", query: "expectedRevision" });
      expect(result.isError).toBe(false);
      const matches = Array.isArray(result.payload.matches) ? result.payload.matches : [];
      const names = matches.map((match) =>
        typeof match === "object" && match !== null && "name" in match && typeof match.name === "string" ? match.name : "",
      );
      expect(names).toEqual(
        expect.arrayContaining(["taxharness_workspace_patch", "taxharness_workspace_undo", "taxharness_workspace_redo"]),
      );
    } finally {
      await client.stop();
    }
  }, 30_000);

  it("points otherwise unknown names at the discovery surface available in each mode", async () => {
    const compact = await startHeadless(tempDir(), [], { toolMode: "compact" });
    try {
      const result = await compact.rawToolCall("definitely_not_a_taxharness_tool", {});
      expect(result.isError).toBe(true);
      expect(errorText(result)).toContain("taxharness_tool_search");
    } finally {
      await compact.stop();
    }

    const full = await startHeadless(tempDir(), [], { toolMode: "full" });
    try {
      const result = await full.rawToolCall("definitely_not_a_taxharness_tool", {});
      expect(result.isError).toBe(true);
      expect(errorText(result)).toContain("tools/list");
    } finally {
      await full.stop();
    }
  }, 30_000);
});
