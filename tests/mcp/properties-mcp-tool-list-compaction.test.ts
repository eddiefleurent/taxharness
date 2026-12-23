import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolAnnotations, McpToolDefinition } from "../../src/mcp/core/protocol.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { MCP_TOOLS } from "../../src/mcp/core/tools.js";
import { resolveStdioTools } from "../../src/mcp/server.js";

const effective = (a: McpToolAnnotations) => {
  const readOnly = a.readOnlyHint ?? false;
  return {
    readOnly,
    destructive: readOnly ? false : (a.destructiveHint ?? true),
    idempotent: readOnly ? true : (a.idempotentHint ?? false),
    openWorld: a.openWorldHint ?? true,
  };
};

function normalized(value: unknown, keepOpenHints: boolean): unknown {
  if (Array.isArray(value)) return value.map((item) => normalized(item, keepOpenHints));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key, child]) =>
          !(key === "additionalProperties" && child === true && !(keepOpenHints && "properties" in value)) &&
          !(key === "required" && Array.isArray(child) && child.length === 0),
      )
      .map(([key, child]) => [key, normalized(child, keepOpenHints)]),
  );
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function checkTool(original: McpToolDefinition, listed: McpToolDefinition): void {
  expect(listed.name).toBe(original.name);
  expect(listed.description).toBe(original.description);
  expect(listed.title).toBe(original.title);
  expect(effective(listed.annotations)).toEqual(effective(original.annotations));
  expect(listed.inputSchema).toEqual(normalized(original.inputSchema, true));
  if (!original.outputSchema) {
    expect(listed.outputSchema).toBeUndefined();
    return;
  }
  const full = record(normalized(original.outputSchema, false));
  const shown = record(listed.outputSchema);
  const fullProps = record(full.properties);
  const shownProps = record(shown.properties);
  expect({ ...shown, properties: undefined }).toEqual({ ...full, properties: undefined });
  const required = new Set(Array.isArray(full.required) ? full.required : []);
  for (const [key, schema] of Object.entries(fullProps)) {
    const bare = Object.keys(record(schema)).length === 1 && typeof record(schema).type === "string";
    if (required.has(key) || !bare) expect(shownProps[key]).toEqual(schema);
    else expect(shownProps[key]).toBeUndefined();
  }
  for (const key of Object.keys(shownProps)) expect(fullProps).toHaveProperty(key);
}

describe("MCP tools/list compaction", () => {
  it("keeps every stdio and HTTP tool's name, text, input schema meaning and effective annotations", () => {
    for (const tools of [resolveStdioTools(false), MCP_TOOLS]) {
      const listed = compactToolDefinitions(tools);
      expect(listed).toHaveLength(tools.length);
      tools.forEach((tool, index) => {
        const shown = listed[index];
        if (!shown) throw new Error(`missing ${tool.name}`);
        checkTool(tool, shown);
      });
      expect(Buffer.byteLength(JSON.stringify(listed))).toBeLessThan(Buffer.byteLength(JSON.stringify(tools)));
    }
  });

  it("drops only default-valued annotation hints, whatever the combination", () => {
    const hint = fc.option(fc.boolean(), { nil: undefined });
    fc.assert(
      fc.property(fc.record({ readOnlyHint: hint, destructiveHint: hint, idempotentHint: hint, openWorldHint: hint }), (raw) => {
        const annotations: McpToolAnnotations = Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined));
        const tool: McpToolDefinition = { name: "t", description: "d", inputSchema: { type: "object" }, annotations };
        const [shown] = compactToolDefinitions([tool]);
        expect(effective(shown?.annotations ?? {})).toEqual(effective(annotations));
        expect(Object.values(shown?.annotations ?? {}).every((value) => typeof value === "boolean")).toBe(true);
      }),
    );
  });
});
