import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { app } from "../../src/server/app.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

const JsonRecord = z.record(z.string(), z.unknown());
const IssuesSchema = z.array(z.object({ path: z.string(), message: z.string() }));
const ValidKeysSchema = z.record(z.string(), z.array(z.string()));
const NOW = () => "2026-03-15T12:00:00.000Z";
const BASE_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
} as const;

const roots: string[] = [];

function tempRoot(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-validation-hints-")));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JsonRecord.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

const RpcToolCallResponseSchema = z.object({
  result: z.object({ isError: z.boolean().optional(), content: z.array(z.object({ type: z.string(), text: z.string() })) }),
});

async function callHttpMcpTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
  const response = await app.fetch(
    new Request("http://127.0.0.1/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    }),
    {},
  );
  expect(response.status, `HTTP ${name}`).toBe(200);
  const parsed = RpcToolCallResponseSchema.parse(JSON.parse(await response.text()));
  return {
    content: parsed.result.content.map((item) => ({ type: "text" as const, text: item.text })),
    ...(parsed.result.isError !== undefined ? { isError: parsed.result.isError } : {}),
  };
}

function schemaObjectKeys(node: unknown): string[] {
  const rec = asRecord(node);
  if (rec.properties && typeof rec.properties === "object") return Object.keys(asRecord(rec.properties));
  const branches = [...(Array.isArray(rec.anyOf) ? rec.anyOf : []), ...(Array.isArray(rec.oneOf) ? rec.oneOf : [])];
  const keys = new Set<string>();
  for (const branch of branches) {
    for (const key of Object.keys(asRecord(asRecord(branch).properties))) keys.add(key);
  }
  return [...keys];
}

function unwrapItems(node: unknown): unknown {
  const rec = asRecord(node);
  if (rec.type === "array" && rec.items) return rec.items;
  const branches = [...(Array.isArray(rec.anyOf) ? rec.anyOf : []), ...(Array.isArray(rec.oneOf) ? rec.oneOf : [])];
  for (const branch of branches) {
    const b = asRecord(branch);
    if (b.type === "array" && b.items) return b.items;
  }
  return undefined;
}

function oracleKeysForPath(segments: readonly string[]): string[] {
  const root = asRecord(z.toJSONSchema(TaxReturnInputSchema, { io: "input" }));
  let current: unknown = asRecord(root.properties)[segments[0] ?? ""];
  for (const segment of segments.slice(1)) {
    const items = unwrapItems(current);
    const container = asRecord(items ?? current);
    const props = asRecord(container.properties);
    current = props[segment];
  }
  const items = unwrapItems(current);
  return schemaObjectKeys(items ?? current);
}

const UNKNOWN_NESTED_KEY = fc
  .stringMatching(/^[a-z][A-Za-z0-9]{4,14}$/)
  .filter((key) => !["studentName", "creditType", "qualifiedExpensesCents", "employer", "coverage", "owner"].includes(key));

describe("shared MCP validation hints parity", () => {
  it("returns oracle-verified validKeys and taxharness_template hint across all MCP tool families on nested unknown keys", async () => {
    const expectedStudentKeys = oracleKeysForPath(["form8863", "students"]);
    expect(expectedStudentKeys.length).toBeGreaterThan(0);
    const expectedHint = 'Inspect exact field shapes with taxharness_template({ fields: ["form8863"] }).';

    await fc.assert(
      fc.asyncProperty(UNKNOWN_NESTED_KEY, async (badKey) => {
        const invalidInput = {
          ...BASE_INPUT,
          form8863: { students: [{ [badKey]: "Alex", creditType: "aotc", qualifiedExpensesCents: 400_000 }] },
        };
        const root = tempRoot();
        const outDir = join(root, "packet-out");

        const openedValid = await dispatchWorkspaceTool(
          "taxharness_workspace_open",
          { workspace: "ref", input: BASE_INPUT },
          { root, now: NOW },
        );
        expect(openedValid.isError).toBeUndefined();
        const patchResult = await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          { workspace: "ref", expectedRevision: 1, operations: [{ op: "set", field: "form8863", value: invalidInput.form8863 }] },
          { root, now: NOW },
        );
        expect(patchResult.isError).toBe(true);
        const patchPayload = payloadOf(patchResult);
        expect(patchPayload.revision).toBe(1);
        expect(ValidKeysSchema.parse(patchPayload.validKeys)["form8863.students"]).toEqual(expectedStudentKeys);
        expect(patchPayload.hint).toBe(expectedHint);

        const validateResult = dispatchToolCall("taxharness_validate", { input: invalidInput });
        expect(validateResult.isError).toBeUndefined();
        const validatePayload = payloadOf(validateResult);
        expect(validatePayload.ok).toBe(false);
        expect(Array.isArray(validatePayload.unknownKeys)).toBe(true);
        expect(ValidKeysSchema.parse(validatePayload.validKeys)).toEqual(ValidKeysSchema.parse(patchPayload.validKeys));
        expect(validatePayload.hint).toBe(expectedHint);

        const toolCalls: Array<{ name: string; result: McpToolCallResult; prefix?: string }> = [
          { name: "taxharness_calculate", result: dispatchToolCall("taxharness_calculate", { input: invalidInput }) },
          { name: "taxharness_receipts", result: dispatchToolCall("taxharness_receipts", { input: invalidInput }) },
          {
            name: "taxharness_explain_line",
            result: dispatchToolCall("taxharness_explain_line", { input: invalidInput }),
            prefix: "input.",
          },
          {
            name: "taxharness_diff_returns(before)",
            result: dispatchToolCall("taxharness_diff_returns", { before: { input: invalidInput }, after: { input: BASE_INPUT } }),
            prefix: "before.input.",
          },
          {
            name: "taxharness_diff_returns(after)",
            result: dispatchToolCall("taxharness_diff_returns", { before: { input: BASE_INPUT }, after: { input: invalidInput } }),
            prefix: "after.input.",
          },
          { name: "taxharness_check_gaps", result: dispatchToolCall("taxharness_check_gaps", { input: invalidInput }), prefix: "input." },
          {
            name: "taxharness_second_opinion",
            result: dispatchToolCall("taxharness_second_opinion", {
              input: invalidInput,
              packet: { taxYear: 2025, lines: [{ form: "f1040", line: "11", amountCents: 0 }] },
            }),
          },
          {
            name: "taxharness_reconcile_equity_comp",
            result: dispatchToolCall("taxharness_reconcile_equity_comp", { input: invalidInput }),
          },
          { name: "taxharness_fill_wallet_basis", result: dispatchToolCall("taxharness_fill_wallet_basis", { input: invalidInput }) },
          { name: "taxharness_inspect_wash_sales", result: dispatchToolCall("taxharness_inspect_wash_sales", { input: invalidInput }) },
          {
            name: "taxharness_cross_check",
            result: dispatchToolCall("taxharness_cross_check", { input: invalidInput, filedLines: { "11": 0 } }),
          },
          { name: "taxharness_interview", result: dispatchToolCall("taxharness_interview", { input: invalidInput }) },
          { name: "taxharness_transfer_sheet", result: dispatchToolCall("taxharness_transfer_sheet", { input: invalidInput }) },
          { name: "taxharness_txf", result: dispatchToolCall("taxharness_txf", { input: invalidInput }) },
          { name: "taxharness_filing_plan", result: dispatchToolCall("taxharness_filing_plan", { input: invalidInput }) },
          {
            name: "taxharness_reconcile_external",
            result: dispatchToolCall("taxharness_reconcile_external", {
              input: invalidInput,
              external: { federal: { agiCents: 0, taxableIncomeCents: 0, totalTaxCents: 0, refundOrOwedCents: 0 } },
            }),
          },
          { name: "taxharness_filing_packet", result: await dispatchLocalFilingPacket({ input: invalidInput, outputDir: outDir }) },
          {
            name: "taxharness_workspace_open",
            result: await dispatchWorkspaceTool(
              "taxharness_workspace_open",
              { workspace: "bad-open", input: invalidInput },
              { root, now: NOW },
            ),
          },
        ];

        for (const entry of toolCalls) {
          expect(entry.result.isError, entry.name).toBe(true);
          const payload = payloadOf(entry.result);
          expect(payload.error, entry.name).toBe("Invalid TaxReturnInput");
          const issues = IssuesSchema.parse(payload.issues);
          expect(issues.length, entry.name).toBeGreaterThan(0);
          for (const issue of issues) {
            if (entry.prefix) expect(issue.path.startsWith(entry.prefix), entry.name).toBe(true);
            expect(issue.message, entry.name).toContain("taxharness_template");
            expect(issue.message, entry.name).not.toContain("taxharness://schema/tax-return-input");
          }
          expect(ValidKeysSchema.parse(payload.validKeys), entry.name).toEqual(ValidKeysSchema.parse(patchPayload.validKeys));
          expect(payload.hint, entry.name).toBe(expectedHint);
        }
      }),
      { numRuns: 6 },
    );
  });

  it("returns accurate validKeys and template hint on missing required nested fields, including prefixed reasoning tools and workspace open/status", async () => {
    const expectedStudentKeys = oracleKeysForPath(["form8863", "students"]);
    const expectedHint = 'Inspect exact field shapes with taxharness_template({ fields: ["form8863"] }).';
    const incompleteInput = { ...BASE_INPUT, form8863: { students: [{}] } };
    const root = tempRoot();

    const validatePayload = payloadOf(dispatchToolCall("taxharness_validate", { input: incompleteInput }));
    expect(validatePayload.ok).toBe(false);
    expect(ValidKeysSchema.parse(validatePayload.validKeys)["form8863.students"]).toEqual(expectedStudentKeys);
    expect(validatePayload.hint).toBe(expectedHint);

    for (const [name, result, prefix] of [
      ["taxharness_calculate", dispatchToolCall("taxharness_calculate", { input: incompleteInput }), undefined],
      ["taxharness_explain_line", dispatchToolCall("taxharness_explain_line", { input: incompleteInput }), "input."],
      [
        "taxharness_diff_returns(before)",
        dispatchToolCall("taxharness_diff_returns", { before: { input: incompleteInput }, after: { input: BASE_INPUT } }),
        "before.input.",
      ],
      [
        "taxharness_diff_returns(after)",
        dispatchToolCall("taxharness_diff_returns", { before: { input: BASE_INPUT }, after: { input: incompleteInput } }),
        "after.input.",
      ],
      ["taxharness_check_gaps", dispatchToolCall("taxharness_check_gaps", { input: incompleteInput }), "input."],
      ["taxharness_transfer_sheet", dispatchToolCall("taxharness_transfer_sheet", { input: incompleteInput }), undefined],
      ["taxharness_filing_plan", dispatchToolCall("taxharness_filing_plan", { input: incompleteInput }), undefined],
      ["taxharness_filing_packet", await dispatchLocalFilingPacket({ input: incompleteInput, outputDir: join(root, "pkt") }), undefined],
      [
        "taxharness_workspace_open(create)",
        await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "incomplete", input: incompleteInput }, { root, now: NOW }),
        undefined,
      ],
    ] as const) {
      expect(result.isError, name).toBe(true);
      const payload = payloadOf(result);
      const issues = IssuesSchema.parse(payload.issues);
      expect(issues.length, name).toBeGreaterThan(0);
      if (prefix)
        expect(
          issues.every((issue) => issue.path.startsWith(prefix)),
          name,
        ).toBe(true);
      expect(ValidKeysSchema.parse(payload.validKeys)["form8863.students"], name).toEqual(expectedStudentKeys);
      expect(payload.hint, name).toBe(expectedHint);
    }

    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "broken-existing", input: BASE_INPUT },
      { root, now: NOW },
    );
    expect(opened.isError).toBeUndefined();
    const workspaceDir = String(payloadOf(opened).path);
    const revDir = join(workspaceDir, "revisions");
    const revFile = readdirSync(revDir).find((name) => name.endsWith(".json"));
    if (!revFile) throw new Error("Expected initial revision file");
    const rev1Path = join(revDir, revFile);
    const rev1 = JsonRecord.parse(JSON.parse(readFileSync(rev1Path, "utf8")));
    writeFileSync(rev1Path, JSON.stringify({ ...rev1, input: incompleteInput }, null, 2));

    for (const [name, result] of [
      [
        "taxharness_workspace_open(existing)",
        await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "broken-existing" }, { root, now: NOW }),
      ],
      [
        "taxharness_workspace_status",
        await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "broken-existing" }, { root, now: NOW }),
      ],
    ] as const) {
      expect(result.isError, name).toBe(true);
      const payload = payloadOf(result);
      expect(ValidKeysSchema.parse(payload.validKeys)["form8863.students"], name).toEqual(expectedStudentKeys);
      expect(payload.hint, name).toBe(expectedHint);
    }
  });

  it("sanitizes caller labels and never leaks them in issues, validKeys, or hint", () => {
    const secretEmployer = "SecretPrivateEmployerLLC";
    const input = {
      ...BASE_INPUT,
      w2s: [{ id: "w2-1", owner: "primary", employer: secretEmployer, box1WagesCents: 100_000, box2FedWithheldCents: 0, badFieldName: 1 }],
    };
    for (const result of [
      dispatchToolCall("taxharness_validate", { input }),
      dispatchToolCall("taxharness_calculate", { input }),
      dispatchToolCall("taxharness_explain_line", { input }),
    ]) {
      const text = result.content[0]?.text ?? "";
      expect(text).not.toContain(secretEmployer);
      const payload = payloadOf(result);
      expect(ValidKeysSchema.parse(payload.validKeys).w2s).toEqual(oracleKeysForPath(["w2s"]));
      expect(payload.hint).toBe('Inspect exact field shapes with taxharness_template({ fields: ["w2s"] }).');
    }
  });

  it("returns matching validKeys and hint over HTTP MCP for core and reasoning tools as well as taxharness_amend", async () => {
    const expectedStudentKeys = oracleKeysForPath(["form8863", "students"]);
    const expectedHint = 'Inspect exact field shapes with taxharness_template({ fields: ["form8863"] }).';
    const invalidInput = {
      ...BASE_INPUT,
      form8863: { students: [{ studentWrongField: "Alex", creditType: "aotc", qualifiedExpensesCents: 400_000 }] },
    };
    const packet = { taxYear: 2025, lines: [{ form: "f1040", line: "11", amountCents: 0 }] };

    const httpValidate = await callHttpMcpTool("taxharness_validate", { input: invalidInput });
    expect(httpValidate.isError).toBeUndefined();
    const httpValidatePayload = payloadOf(httpValidate);
    expect(httpValidatePayload.ok).toBe(false);
    expect(ValidKeysSchema.parse(httpValidatePayload.validKeys)["form8863.students"]).toEqual(expectedStudentKeys);
    expect(httpValidatePayload.hint).toBe(expectedHint);

    const httpTools: Array<{ name: string; args: Record<string, unknown>; prefix?: string }> = [
      { name: "taxharness_calculate", args: { input: invalidInput } },
      { name: "taxharness_explain_line", args: { input: invalidInput }, prefix: "input." },
      { name: "taxharness_diff_returns", args: { before: { input: invalidInput }, after: { input: BASE_INPUT } }, prefix: "before.input." },
      { name: "taxharness_diff_returns", args: { before: { input: BASE_INPUT }, after: { input: invalidInput } }, prefix: "after.input." },
      { name: "taxharness_check_gaps", args: { input: invalidInput }, prefix: "input." },
      { name: "taxharness_second_opinion", args: { input: invalidInput, packet } },
      { name: "taxharness_reconcile_equity_comp", args: { input: invalidInput } },
      { name: "taxharness_fill_wallet_basis", args: { input: invalidInput } },
      { name: "taxharness_inspect_wash_sales", args: { input: invalidInput } },
    ];

    for (const entry of httpTools) {
      const result = await callHttpMcpTool(entry.name, entry.args);
      expect(result.isError, `HTTP ${entry.name}`).toBe(true);
      const payload = payloadOf(result);
      expect(payload.error, `HTTP ${entry.name}`).toBe("Invalid TaxReturnInput");
      const issues = IssuesSchema.parse(payload.issues);
      expect(issues.length, `HTTP ${entry.name}`).toBeGreaterThan(0);
      if (entry.prefix) {
        expect(
          issues.every((issue) => issue.path.startsWith(entry.prefix ?? "")),
          `HTTP ${entry.name}`,
        ).toBe(true);
      }
      expect(ValidKeysSchema.parse(payload.validKeys)["form8863.students"], `HTTP ${entry.name}`).toEqual(expectedStudentKeys);
      expect(payload.hint, `HTTP ${entry.name}`).toBe(expectedHint);
    }

    const amendResult = await amendReturn({
      input: invalidInput,
      amendment: { original: BASE_INPUT, explanation: "Update education credit." },
    });
    expect(amendResult.isError).toBe(true);
    const amendPayload = payloadOf(amendResult);
    expect(amendPayload.error).toBe("Invalid corrected return input.");
    const amendIssues = IssuesSchema.parse(amendPayload.issues);
    expect(amendIssues.every((issue) => issue.path.startsWith("input."))).toBe(true);
    expect(ValidKeysSchema.parse(amendPayload.validKeys)["form8863.students"]).toEqual(expectedStudentKeys);
    expect(amendPayload.hint).toBe(expectedHint);
  });

  it("reports root-level invalid input paths as the argument prefix instead of a synthetic root segment", async () => {
    const nullRootValue = fc.constant<null>(null);
    const otherRootValues = fc.constantFrom<unknown>(7, "invalid", true, []);
    await fc.assert(
      fc.asyncProperty(nullRootValue, otherRootValues, async (nullValue, otherValue) => {
        for (const badValue of [nullValue, otherValue]) {
          const amendResult = await amendReturn({
            input: badValue,
            amendment: { original: BASE_INPUT, explanation: "Update education credit." },
          });
          expect(amendResult.isError).toBe(true);
          const amendPayload = payloadOf(amendResult);
          expect(amendPayload.error).toBe("Invalid corrected return input.");
          const amendIssues = IssuesSchema.parse(amendPayload.issues);
          expect(amendIssues.length).toBeGreaterThan(0);
          expect(amendIssues.every((issue) => issue.path === "input")).toBe(true);

          const toolCases: Array<{ name: string; result: McpToolCallResult; expectedPath: string }> = [
            {
              name: "taxharness_explain_line",
              result: dispatchToolCall("taxharness_explain_line", { input: badValue }),
              expectedPath: "input",
            },
            {
              name: "taxharness_check_gaps",
              result: dispatchToolCall("taxharness_check_gaps", { input: badValue }),
              expectedPath: "input",
            },
            {
              name: "taxharness_diff_returns(before)",
              result: dispatchToolCall("taxharness_diff_returns", { before: { input: badValue }, after: { input: BASE_INPUT } }),
              expectedPath: "before.input",
            },
            {
              name: "taxharness_diff_returns(after)",
              result: dispatchToolCall("taxharness_diff_returns", { before: { input: BASE_INPUT }, after: { input: badValue } }),
              expectedPath: "after.input",
            },
          ];

          for (const entry of toolCases) {
            expect(entry.result.isError, entry.name).toBe(true);
            const payload = payloadOf(entry.result);
            expect(payload.error, entry.name).toBe("Invalid TaxReturnInput");
            const issues = IssuesSchema.parse(payload.issues);
            expect(issues.length, entry.name).toBeGreaterThan(0);
            expect(
              issues.every((issue) => issue.path === entry.expectedPath),
              entry.name,
            ).toBe(true);
            expect(
              issues.some((issue) => issue.path.endsWith(".root")),
              entry.name,
            ).toBe(false);
          }
        }
      }),
      { numRuns: 4 },
    );
  });
});
