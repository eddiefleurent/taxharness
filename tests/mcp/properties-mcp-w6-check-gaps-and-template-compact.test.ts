import { spawn } from "node:child_process";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};

function makeInput(wagesCents: number, withheldCents: number) {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      { id: "w2-1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents },
    ],
  };
}

async function callStdioBatch(requests: Record<string, unknown>[]): Promise<Map<unknown, Record<string, unknown>>> {
  const stdout = await new Promise<string>((done, fail) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      out += chunk;
    });
    child.on("error", fail).on("close", () => done(out));
    child.stdin.end(`${requests.map((req) => JSON.stringify(req)).join("\n")}\n`);
  });
  const byId = new Map<unknown, Record<string, unknown>>();
  for (const line of stdout.trim().split("\n")) {
    const row = asRecord(JSON.parse(line));
    byId.set(row.id, asRecord(row.result));
  }
  return byId;
}

describe("Wave 6 MCP check_gaps sandbox parity and template wildcard contract", () => {
  it("runs stateless taxharness_check_gaps inside taxharness_code_execute with parity against direct invocation", async () => {
    const cases = await fc.sample(
      fc.record({
        wagesCents: fc.integer({ min: 1_000_000, max: 15_000_000 }),
        withheldCents: fc.integer({ min: 0, max: 2_000_000 }),
        detail: fc.constantFrom("compact", "full"),
      }),
      { numRuns: 4 },
    );
    const requests = cases.flatMap(({ wagesCents, withheldCents, detail }, index) => {
      const args = { input: makeInput(wagesCents, withheldCents), detail };
      const serialized = JSON.stringify(args);
      const code = `
        const viaProxy = await taxharness.check_gaps(${serialized});
        const viaCall = await taxharness.call("taxharness_check_gaps", ${serialized});
        return { viaProxy, viaCall };
      `;
      return [
        { jsonrpc: "2.0", id: index * 2 + 1, method: "tools/call", params: { name: "taxharness_check_gaps", arguments: args } },
        { jsonrpc: "2.0", id: index * 2 + 2, method: "tools/call", params: { name: "taxharness_code_execute", arguments: { code } } },
      ];
    });
    const byId = await callStdioBatch(requests);
    cases.forEach((_sample, index) => {
      const direct = byId.get(index * 2 + 1);
      const sandbox = byId.get(index * 2 + 2);
      expect(direct?.isError).not.toBe(true);
      expect(sandbox?.isError).not.toBe(true);
      const expected = direct?.structuredContent;
      const result = asRecord(asRecord(sandbox?.structuredContent).result);
      expect(result.viaProxy).toEqual(expected);
      expect(result.viaCall).toEqual(expected);
    });
  }, 30_000);

  it("returns non-empty identical availableFields for taxharness_template fields: ['*'] across compact, full, and raw modes", () => {
    fc.assert(
      fc.property(fc.constantFrom("compact", "full"), fc.boolean(), (detail, raw) => {
        const result = dispatchToolCall("taxharness_template", { fields: ["*"], detail, raw });
        expect(result.isError).not.toBe(true);
        const body = asRecord(result.structuredContent);
        const available = body.availableFields;
        expect(Array.isArray(available)).toBe(true);
        const fields = Array.isArray(available) ? available.map(String) : [];
        expect(fields.length).toBeGreaterThan(0);
        expect(fields).toEqual([...fields].sort());
        expect(body.fieldSchemas).toEqual({});

        const baseline = asRecord(dispatchToolCall("taxharness_template", { fields: ["*"], detail: "full" }).structuredContent);
        expect(fields).toEqual(baseline.availableFields);
      }),
      { numRuns: 10 },
    );
  });
});
