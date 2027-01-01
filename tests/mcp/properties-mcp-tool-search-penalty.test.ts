import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { searchTools } from "../../src/mcp/tool-discovery.js";

const PENALTY_QUERIES = [
  "penalty",
  "penalties",
  "underpayment",
  "underpayment penalty",
  "estimated tax penalty",
  "2210",
  "form 2210",
] as const;

const PENALTY_TOOLS = ["taxharness_calculate", "taxharness_receipts", "taxharness_explain_line"];

function matchedNames(headless: boolean, query: string): unknown[] {
  const matches = searchTools(resolveStdioTools(headless), { query }).structuredContent?.matches;
  return Array.isArray(matches) ? matches.map((match: { name?: unknown }) => match.name) : [];
}

describe("estimated tax penalty tool discovery", () => {
  it("resolves penalty vocabulary to the calculation, receipt and line explanation tools in any casing", () => {
    fc.assert(
      fc.property(fc.constantFrom(...PENALTY_QUERIES), fc.boolean(), fc.boolean(), (query, shout, headless) => {
        const names = matchedNames(headless, shout ? query.toUpperCase() : query);
        expect(names, query).toEqual(expect.arrayContaining(PENALTY_TOOLS));
      }),
    );
  });
});
