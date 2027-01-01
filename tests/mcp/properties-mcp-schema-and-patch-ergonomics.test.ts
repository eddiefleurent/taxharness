import { spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { DISCOVERY_TOOLS, searchTools } from "../../src/mcp/tool-discovery.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

const JsonRecord = z.record(z.string(), z.unknown());
const StringArray = z.array(z.string());
const NOW = () => "2026-03-15T12:00:00.000Z";
const BASE_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
} as const;

const EXPECTED_OP_EXAMPLES = {
  set: { op: "set", field: "hsa", value: {} },
  add: { op: "add", collection: "w2s", record: {} },
  update: { op: "update", collection: "w2s", id: "w2-1", changes: {} },
  remove: { op: "remove", collection: "w2s", id: "w2-1" },
};

const roots: string[] = [];

function tempRoot(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-schema-patch-erg-")));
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

const TYPO_KEY = fc
  .stringMatching(/^[a-z][A-Za-z0-9]{4,16}$/)
  .filter(
    (key) =>
      !["coverage", "owner", "employer", "payer", "state", "box12", "box13", "corrected", "disqualified"].includes(key) &&
      !key.endsWith("Cents") &&
      !key.startsWith("box"),
  );

describe("taxharness_template callable field-schema lookup", () => {
  it("returns exact nested schemas for w2s, hsa, studentLoanInterest, and form1099Divs while keeping default starter behavior", () => {
    const starterResult = dispatchToolCall("taxharness_template", {});
    expect(starterResult.isError).toBeUndefined();
    const starter = payloadOf(starterResult);
    expect(starter.taxYear).toBe(2025);
    expect(starter.roundingMode).toBe("wholeDollar");
    expect(Array.isArray(starter.w2s)).toBe(true);
    expect(starter.fieldSchemas).toBeUndefined();

    const lookupResult = dispatchToolCall("taxharness_template", { fields: ["w2s", "hsa", "studentLoanInterest", "form1099Divs"] });
    expect(lookupResult.isError).toBeUndefined();
    const body = payloadOf(lookupResult);
    expect(body.unknownFieldCount).toBeUndefined();
    expect(body.availableFields).toBeUndefined();
    expect(typeof body.units).toBe("string");
    expect(String(body.units)).toContain("integer cents");

    const fieldSchemas = asRecord(body.fieldSchemas);
    const w2Props = asRecord(asRecord(asRecord(fieldSchemas.w2s).items).properties);
    expect(asRecord(w2Props.box17StateWithheldCents).type).toBe("integer");
    const box13Props = asRecord(asRecord(w2Props.box13).properties);
    expect(asRecord(box13Props.retirementPlan).type).toBe("boolean");

    const hsaProps = asRecord(asRecord(fieldSchemas.hsa).properties);
    expect(asRecord(hsaProps.coverage)).toMatchObject({ type: "string", enum: ["self", "family"] });
    expect(asRecord(hsaProps.directContributionsCents).type).toBe("integer");
    expect(asRecord(hsaProps.eligibleMonths).type).toBe("integer");

    const studentLoanProps = asRecord(asRecord(fieldSchemas.studentLoanInterest).properties);
    expect(asRecord(studentLoanProps.interestPaidCents).type).toBe("integer");

    const divProps = asRecord(asRecord(asRecord(fieldSchemas.form1099Divs).items).properties);
    expect(asRecord(divProps.box1aOrdinaryDividendsCents).type).toBe("integer");
    expect(asRecord(divProps.box1bQualifiedDividendsCents).type).toBe("integer");
  });

  it("validates fields bounds and reports unknownFieldCount alongside availableFields without echoing unknown strings", () => {
    for (const invalid of [[], ["   "], [123], "w2s", Array.from({ length: 51 }, (_, idx) => `field${idx}`)]) {
      const result = dispatchToolCall("taxharness_template", { fields: invalid });
      expect(result.isError).toBe(true);
      expect(String(payloadOf(result).error)).toContain("fields");
    }

    const mixed = dispatchToolCall("taxharness_template", { fields: ["hsa", "notARealTaxField", "constructor"] });
    expect(mixed.isError).toBeUndefined();
    const payload = payloadOf(mixed);
    const mixedText = JSON.stringify(payload);
    expect(Object.keys(asRecord(payload.fieldSchemas))).toEqual(["hsa"]);
    expect(payload.unknownFieldCount).toBe(2);
    expect(payload.unknownFields).toBeUndefined();
    expect(mixedText).not.toContain("notARealTaxField");
    expect(mixedText).not.toContain("constructor");
    const available = StringArray.parse(payload.availableFields);
    expect(available).toContain("w2s");
    expect(available).toContain("hsa");
    expect(available).toContain("studentLoanInterest");
    expect(available).toContain("form1099Divs");
    expect(available).not.toContain("constructor");

    const distinctUnknown = dispatchToolCall("taxharness_template", { fields: ["hsa", "student-loan", "1098-E", "student-loan"] });
    expect(distinctUnknown.isError).toBeUndefined();
    const distinctPayload = payloadOf(distinctUnknown);
    const distinctText = JSON.stringify(distinctPayload);
    expect(Object.keys(asRecord(distinctPayload.fieldSchemas))).toEqual(["hsa"]);
    expect(distinctPayload.unknownFieldCount).toBe(2);
    expect(distinctText).not.toContain("student-loan");
    expect(distinctText).not.toContain("1098-E");

    const arbitraryUnknown = dispatchToolCall("taxharness_template", { fields: ["hsa", "bad field!", "123-45-6789", "$$$"] });
    expect(arbitraryUnknown.isError).toBeUndefined();
    const arbitraryPayload = payloadOf(arbitraryUnknown);
    const arbitraryText = JSON.stringify(arbitraryPayload);
    expect(arbitraryPayload.unknownFieldCount).toBe(3);
    expect(arbitraryText).not.toContain("bad field!");
    expect(arbitraryText).not.toContain("123-45-6789");
    expect(arbitraryText).not.toContain("$$$");

    const sensitiveIds = dispatchToolCall("taxharness_template", { fields: ["SSN-123-45-6789", "EIN-12-3456789", "SSN123456789", "hsa"] });
    expect(sensitiveIds.isError).toBeUndefined();
    const sensitivePayload = payloadOf(sensitiveIds);
    const sensitiveText = JSON.stringify(sensitivePayload);
    expect(sensitivePayload.unknownFieldCount).toBe(3);
    expect(sensitiveText).not.toContain("SSN-123-45-6789");
    expect(sensitiveText).not.toContain("123-45-6789");
    expect(sensitiveText).not.toContain("EIN-12-3456789");
    expect(sensitiveText).not.toContain("12-3456789");
    expect(sensitiveText).not.toContain("SSN123456789");
    expect(sensitiveText).not.toContain("123456789");

    const wildcard = dispatchToolCall("taxharness_template", { fields: ["*"] });
    expect(wildcard.isError).toBeUndefined();
    const wildcardPayload = payloadOf(wildcard);
    expect(wildcardPayload.unknownFieldCount).toBeUndefined();
    expect(Object.keys(asRecord(wildcardPayload.fieldSchemas))).toEqual([]);
    const wildcardAvailable = StringArray.parse(wildcardPayload.availableFields);
    expect(wildcardAvailable).toContain("w2s");
    expect(wildcardAvailable).toContain("hsa");
    expect(wildcardAvailable).toContain("studentLoanInterest");

    const wildcardMixed = dispatchToolCall("taxharness_template", { fields: ["*", "hsa"] });
    expect(wildcardMixed.isError).toBeUndefined();
    const wildcardMixedPayload = payloadOf(wildcardMixed);
    expect(wildcardMixedPayload.unknownFieldCount).toBeUndefined();
    expect(Object.keys(asRecord(wildcardMixedPayload.fieldSchemas))).toEqual(["hsa"]);
    expect(StringArray.parse(wildcardMixedPayload.availableFields)).toEqual(wildcardAvailable);

    const twentyFields = available.slice(0, 20);
    const atCap = dispatchToolCall("taxharness_template", { fields: twentyFields });
    expect(atCap.isError).toBeUndefined();
    expect(Object.keys(asRecord(payloadOf(atCap).fieldSchemas))).toHaveLength(20);
  });

  it("stays callable inside taxharness_code_execute for read-only field lookups", async () => {
    const script = `
      import { dispatchToolCall } from "./src/mcp/core/tools.ts";
      import { resolveStdioTools } from "./src/mcp/server.ts";
      import { createDiscoveryDispatcher } from "./src/mcp/tool-discovery.ts";
      const dispatch = createDiscoveryDispatcher(
        resolveStdioTools(false),
        async (name, args) => ({ kind: "result", result: dispatchToolCall(name, args) }),
      );
      const outcome = await dispatch("taxharness_code_execute", {
        code: 'return await taxharness.call("taxharness_template", { fields: ["hsa", "studentLoanInterest"] });',
      });
      process.stdout.write(JSON.stringify(outcome));
    `;
    const stdout = await new Promise<string>((done, fail) => {
      const child = spawn("bun", ["-e", script], { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        out += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        err += chunk;
      });
      child.on("error", fail);
      child.on("close", (code) => {
        if (code !== 0) fail(new Error(`bun sandbox lookup failed (${code}): ${err}`));
        else done(out);
      });
    });
    const outcome = asRecord(JSON.parse(stdout));
    expect(outcome.kind).toBe("result");
    const toolRes = asRecord(outcome.result);
    expect(toolRes.isError).not.toBe(true);
    const result = asRecord(asRecord(toolRes.structuredContent).result);
    const hsaProps = asRecord(asRecord(asRecord(result.fieldSchemas).hsa).properties);
    expect(asRecord(hsaProps.coverage).enum).toEqual(["self", "family"]);
    const loanProps = asRecord(asRecord(asRecord(result.fieldSchemas).studentLoanInterest).properties);
    expect(asRecord(loanProps.interestPaidCents).type).toBe("integer");
  }, 30_000);
});

describe("taxharness_workspace_patch actionable errors", () => {
  it("returns opExamples for wrong op keys and missing required operation keys without changing revision", async () => {
    const root = tempRoot();
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ops", input: BASE_INPUT }, { root, now: NOW });
    expect(opened.isError).toBeUndefined();

    const malformedOps: Record<string, unknown>[] = [
      { op: "set", path: "hsa", value: { coverage: "self" } },
      { op: "add", collection: "w2s", item: { id: "w2-1" } },
      { op: "set", value: { coverage: "self" } },
      { op: "add", collection: "w2s" },
      { op: "update", collection: "w2s", index: 0 },
      { op: "set", field: "hsa.coverage", value: "self" },
    ];

    for (const op of malformedOps) {
      const res = await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: "ops", expectedRevision: 1, operations: [op] },
        { root, now: NOW },
      );
      expect(res.isError).toBe(true);
      const body = payloadOf(res);
      expect(body.revision).toBe(1);
      expect(body.opExamples).toEqual(EXPECTED_OP_EXAMPLES);
    }
  });

  it("returns validKeys and a taxharness_template hint when nested keys or types fail schema validation", async () => {
    const root = tempRoot();
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "schema", input: BASE_INPUT }, { root, now: NOW });
    expect(opened.isError).toBeUndefined();

    await fc.assert(
      fc.asyncProperty(TYPO_KEY, async (badKey) => {
        const w2Fail = await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          {
            workspace: "schema",
            expectedRevision: 1,
            operations: [
              {
                op: "add",
                collection: "w2s",
                record: {
                  id: "w2-1",
                  owner: "primary",
                  employer: "Acme",
                  box1WagesCents: 5_000_000,
                  box2FedWithheldCents: 500_000,
                  [badKey]: 100_000,
                },
              },
            ],
          },
          { root, now: NOW },
        );
        expect(w2Fail.isError).toBe(true);
        const w2Body = payloadOf(w2Fail);
        expect(w2Body.revision).toBe(1);
        const w2Valid = StringArray.parse(asRecord(w2Body.validKeys).w2s);
        expect(w2Valid).toContain("box17StateWithheldCents");
        expect(w2Valid).toContain("box13");
        expect(String(w2Body.hint)).toContain('taxharness_template({ fields: ["w2s"] })');

        const hsaFail = await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          {
            workspace: "schema",
            expectedRevision: 1,
            operations: [{ op: "set", field: "hsa", value: { coverage: "self", [badKey]: 300_000 } }],
          },
          { root, now: NOW },
        );
        expect(hsaFail.isError).toBe(true);
        const hsaBody = payloadOf(hsaFail);
        const hsaValid = StringArray.parse(asRecord(hsaBody.validKeys).hsa);
        expect(hsaValid).toContain("coverage");
        expect(hsaValid).toContain("directContributionsCents");
        expect(hsaValid).toContain("eligibleMonths");
        expect(String(hsaBody.hint)).toContain('taxharness_template({ fields: ["hsa"] })');
      }),
      { numRuns: 15 },
    );

    const badEnum = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: "schema", expectedRevision: 1, operations: [{ op: "set", field: "hsa", value: { coverage: "individual" } }] },
      { root, now: NOW },
    );
    expect(badEnum.isError).toBe(true);
    const badEnumBody = payloadOf(badEnum);
    expect(StringArray.parse(asRecord(badEnumBody.validKeys).hsa)).toContain("coverage");
    expect(String(badEnumBody.hint)).toContain('taxharness_template({ fields: ["hsa"] })');

    const badBox13 = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace: "schema",
        expectedRevision: 1,
        operations: [
          {
            op: "add",
            collection: "w2s",
            record: {
              id: "w2-1",
              owner: "primary",
              employer: "Acme",
              box1WagesCents: 5_000_000,
              box2FedWithheldCents: 500_000,
              box13: { retirement: true },
            },
          },
        ],
      },
      { root, now: NOW },
    );
    expect(badBox13.isError).toBe(true);
    const badBox13Body = payloadOf(badBox13);
    expect(StringArray.parse(asRecord(badBox13Body.validKeys)["w2s.box13"])).toEqual([
      "statutoryEmployee",
      "retirementPlan",
      "thirdPartySickPay",
    ]);
    expect(String(badBox13Body.hint)).toContain('taxharness_template({ fields: ["w2s"] })');

    const badLoan = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace: "schema",
        expectedRevision: 1,
        operations: [{ op: "set", field: "studentLoanInterest", value: { interestPaidCents: "2500" } }],
      },
      { root, now: NOW },
    );
    expect(badLoan.isError).toBe(true);
    const badLoanBody = payloadOf(badLoan);
    expect(StringArray.parse(asRecord(badLoanBody.validKeys).studentLoanInterest)).toContain("interestPaidCents");
    expect(String(badLoanBody.hint)).toContain('taxharness_template({ fields: ["studentLoanInterest"] })');
  });
});

describe("field/tax-break search aliases and tools/list byte budgets", () => {
  const registered = resolveStdioTools(false);

  it("matches hsa, 8889, health savings, student loan, 1098-e, adjustments, itemized, dependents, and extension with inline argument keys", () => {
    const cases: readonly [string, readonly string[]][] = [
      ["hsa", ["taxharness_template", "taxharness_check_gaps", "taxharness_workspace_patch"]],
      ["8889", ["taxharness_template", "taxharness_check_gaps"]],
      ["health savings", ["taxharness_template", "taxharness_check_gaps"]],
      ["student loan", ["taxharness_template", "taxharness_check_gaps", "taxharness_workspace_patch"]],
      ["1098-e", ["taxharness_template", "taxharness_check_gaps"]],
      ["adjustments", ["taxharness_template", "taxharness_check_gaps", "taxharness_workspace_patch"]],
      ["itemized", ["taxharness_template", "taxharness_check_gaps", "taxharness_workspace_patch"]],
      ["dependents", ["taxharness_template", "taxharness_check_gaps", "taxharness_workspace_patch"]],
      ["extension", ["taxharness_filing_plan"]],
    ];

    for (const [query, expectedTools] of cases) {
      const result = searchTools(registered, { query });
      const structured = asRecord(result.structuredContent);
      const found = Array.isArray(structured.matches) ? structured.matches.map(asRecord) : [];
      const foundNames = found.map((entry) => String(entry.name));
      expect(Number(structured.total), query).toBeGreaterThan(0);
      expect(Number(structured.total), query).toBeLessThanOrEqual(3);
      for (const expected of expectedTools) expect(foundNames, query).toContain(expected);
      expect(
        found.every((entry) => entry.argKeys !== undefined && entry.inputSchema === undefined),
        query,
      ).toBe(true);
    }
  });

  it("keeps full tools/list under 30,000 bytes and compact tools/list at most 2,200 bytes", () => {
    const fullBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(registered) }));
    const compactBytes = Buffer.byteLength(JSON.stringify({ tools: compactToolDefinitions(DISCOVERY_TOOLS) }));
    expect(fullBytes).toBeLessThan(30_000);
    expect(compactBytes).toBeLessThanOrEqual(2_200);
  });
});

describe("taxharness_workspace_status confirmableWarnings", () => {
  it("surfaces INGEST_WARNING and EXTRACTION_NEEDS_REVIEW in confirmableWarnings and clears them after confirmation", async () => {
    const root = tempRoot();
    const ws = "ws-confirmable-status";
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
    expect(opened.isError).toBeUndefined();
    expect(payloadOf(opened).confirmableWarnings).toBeUndefined();

    const scanPath = join(root, "unstructured.png");
    writeFileSync(scanPath, "not-a-csv");
    const ingested = await dispatchLocalIngestFiles({ paths: [scanPath], workspace: ws }, { root });
    expect(ingested.isError).toBeUndefined();

    const statusWithIngest = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root, now: NOW }));
    expect(Array.isArray(statusWithIngest.ingestWarnings)).toBe(true);
    expect(StringArray.parse(statusWithIngest.confirmableWarnings)).toContain("INGEST_WARNING");

    const submitted = await dispatchLocalSubmitExtraction(
      {
        workspace: ws,
        documents: [
          {
            documentId: "int-1",
            pageNumber: 1,
            legibility: "degraded",
            taxYear: 2025,
            form1099Ints: [{ payerOrEmployerName: "Bank One", box1Interest: "25.00" }],
          },
        ],
      },
      { root },
    );
    expect(submitted.isError).toBeUndefined();

    const statusWithBoth = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root, now: NOW }));
    expect(StringArray.parse(statusWithBoth.confirmableWarnings)).toEqual(["EXTRACTION_NEEDS_REVIEW", "INGEST_WARNING"]);

    const confirmedIngest = await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: ws, confirmWarnings: ["INGEST_WARNING"] },
      { root, now: NOW },
    );
    expect(confirmedIngest.isError).toBeUndefined();

    const statusAfterIngestConfirm = payloadOf(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root, now: NOW }),
    );
    expect(StringArray.parse(statusAfterIngestConfirm.confirmableWarnings)).toEqual(["EXTRACTION_NEEDS_REVIEW"]);

    const confirmedAll = await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: ws, confirmWarnings: ["EXTRACTION_NEEDS_REVIEW"] },
      { root, now: NOW },
    );
    expect(confirmedAll.isError).toBeUndefined();

    const statusClean = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root, now: NOW }));
    expect(statusClean.confirmableWarnings).toBeUndefined();
  });
});

describe("MCP clean-agent polish: explain_line labels, workspace_open hints, and 1098-E overlap guidance", () => {
  it("resolves explain_line by label and state receipt Tax summary selector", () => {
    const sample = {
      ...BASE_INPUT,
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_000_000 }],
    };

    const agi = dispatchReasoningTool("taxharness_explain_line", { input: sample, line: "Adjusted gross income" });
    expect(agi.isError).toBeUndefined();
    expect(asRecord(payloadOf(agi).line).line).toBe("11a");

    const totalTax = dispatchReasoningTool("taxharness_explain_line", { input: sample, line: "total tax" });
    expect(totalTax.isError).toBeUndefined();
    expect(asRecord(payloadOf(totalTax).line).line).toBe("24");

    const stateSummary = dispatchReasoningTool("taxharness_explain_line", { input: sample, state: "NC", line: "Tax summary" });
    expect(stateSummary.isError).toBeUndefined();
    const summaryPayload = payloadOf(stateSummary);
    expect(asRecord(summaryPayload.line).line).toBe("total-tax");
    expect(String(summaryPayload.note)).toContain("Tax summary");

    const stateMissing = dispatchReasoningTool("taxharness_explain_line", { input: sample, line: "Not A Real Line Label" });
    expect(stateMissing.isError).toBe(true);
    expect(String(payloadOf(stateMissing).error)).toBe("No explainable line matches.");
  });

  it("includes copy-paste examples on workspace_open setup-combination errors", async () => {
    const root = tempRoot();
    const multiSource = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "bad-1", taxYear: 2025, input: BASE_INPUT },
      { root, now: NOW },
    );
    expect(multiSource.isError).toBe(true);
    expect(String(payloadOf(multiSource).error)).toContain(
      'Example: { workspace: "my-return", taxYear: 2025, filingStatus: "single", state: "none" } or { workspace: "my-return", input: { taxYear: 2025, filingStatus: "single", state: "none" } }.',
    );

    const missingTaxYear = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "bad-2", filingStatus: "single", state: "none" },
      { root, now: NOW },
    );
    expect(missingTaxYear.isError).toBe(true);
    expect(String(payloadOf(missingTaxYear).error)).toContain(
      'Example: { workspace: "my-return", taxYear: 2025, filingStatus: "single", state: "none" }.',
    );

    const missingStatusOrState = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "bad-3", taxYear: 2025 },
      { root, now: NOW },
    );
    expect(missingStatusOrState.isError).toBe(true);
    expect(String(payloadOf(missingStatusOrState).error)).toContain(
      'Example: { workspace: "my-return", taxYear: 2025, filingStatus: "single", state: "none" }.',
    );
  });

  it("adds actionable guidance to STUDENT_LOAN_INTEREST_OVERLAP_REVIEW warnings", () => {
    const input = {
      ...BASE_INPUT,
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000 }],
      studentLoanInterest: { interestPaidCents: 120_000, form1098EReceived: true },
      form1098Es: [{ id: "e-1", lenderName: "EduLoan", box1StudentLoanInterestCents: 120_000 }],
    };
    const res = dispatchToolCall("taxharness_calculate", { input });
    expect(res.isError).toBeUndefined();
    const warnings = Array.isArray(payloadOf(res).warnings) ? (payloadOf(res).warnings as unknown[]).map(asRecord) : [];
    const overlap = warnings.find((w) => w.code === "STUDENT_LOAN_INTEREST_OVERLAP_REVIEW");
    expect(String(overlap?.message)).toContain("interestPaidCents");
    expect(String(overlap?.message)).toContain("spouseInterestPaidCents");
    expect(String(overlap?.message)).toContain("form1098Es");
    expect(String(overlap?.message)).not.toContain("set to null");
  });

  it("suppresses STUDENT_LOAN_INTEREST_POSSIBLE when form1098Es or spouse manual interest is entered", () => {
    const with1098E = {
      ...BASE_INPUT,
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000 }],
      studentLoanInterest: { interestPaidCents: 0, form1098EReceived: true },
      form1098Es: [{ id: "e-1", lenderName: "EduLoan", box1StudentLoanInterestCents: 120_000 }],
    };
    const res1098E = dispatchToolCall("taxharness_calculate", { input: with1098E });
    expect(res1098E.isError).toBeUndefined();
    const warnings1098E = Array.isArray(payloadOf(res1098E).warnings) ? (payloadOf(res1098E).warnings as unknown[]).map(asRecord) : [];
    expect(warnings1098E.some((w) => w.code === "STUDENT_LOAN_INTEREST_POSSIBLE")).toBe(false);

    const withSpouseManual = {
      ...BASE_INPUT,
      filingStatus: "mfj",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000 }],
      studentLoanInterest: { interestPaidCents: 0, spouseInterestPaidCents: 80_000, form1098EReceived: true },
    };
    const resSpouse = dispatchToolCall("taxharness_calculate", { input: withSpouseManual });
    expect(resSpouse.isError).toBeUndefined();
    const warningsSpouse = Array.isArray(payloadOf(resSpouse).warnings) ? (payloadOf(resSpouse).warnings as unknown[]).map(asRecord) : [];
    expect(warningsSpouse.some((w) => w.code === "STUDENT_LOAN_INTEREST_POSSIBLE")).toBe(false);
  });
});
