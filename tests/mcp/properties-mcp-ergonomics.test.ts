import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { compactToolDefinitions } from "../../src/mcp/core/tool-list.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { resolveStdioTools } from "../../src/mcp/server.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { dispatchLocalSubmitExtraction, LOCAL_SUBMIT_EXTRACTION_TOOL } from "../../src/mcp/submit/extraction.js";
import { ALLOWED_DOCUMENT_KEYS } from "../../src/mcp/submit/pages.js";
import { DISCOVERY_TOOLS, searchTools } from "../../src/mcp/tool-discovery.js";
import { dispatchHubTool, HUB_TOOLS } from "../../src/mcp/workspace/hub.js";
import { createHousehold, createHubReturn, saveHubReturnInput } from "../../src/workspace/hub.js";
import { rollForwardHubReturn } from "../../src/workspace/lineage.js";
import { makeZip } from "../helpers/import-fixtures.js";

const NOW = "2026-12-22T15:00:00.000Z";
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-mcp-ergonomics-"));
  tempDirs.push(dir);
  return dir;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function parsePayload(result: { content?: unknown[]; structuredContent?: unknown; isError?: boolean }) {
  if (result.structuredContent !== undefined) return { isError: result.isError === true, payload: asRecord(result.structuredContent) };
  const first = asRecord(result.content?.[0]);
  const text = typeof first.text === "string" ? first.text : "{}";
  const parsed: unknown = JSON.parse(text);
  return { isError: result.isError === true, payload: asRecord(parsed) };
}

function baseInput(taxYear: number, wagesCents: number, stLossCents = 0) {
  return {
    taxYear,
    filingStatus: "single",
    state: "NC",
    w2s: [{ id: `w2-${taxYear}`, owner: "primary", employer: "Example Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...(stLossCents > 0 ? { priorShortTermLossCarryforwardCents: stLossCents } : {}),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("MCP ergonomics and schema improvements", () => {
  it("keeps compact tools/list payload within byte budget", () => {
    const compact = compactToolDefinitions(DISCOVERY_TOOLS);
    const full = compactToolDefinitions(resolveStdioTools(false));
    expect(Buffer.byteLength(JSON.stringify(compact))).toBeLessThanOrEqual(4_500);
    expect(full.length).toBeGreaterThan(compact.length);
  });

  it("types taxharness_submit_extraction.documents and rejects unknown document keys with actionable errors", async () => {
    const props = asRecord(LOCAL_SUBMIT_EXTRACTION_TOOL.inputSchema.properties);
    const items = asRecord(asRecord(props.documents).items);
    const itemProps = asRecord(items.properties);
    for (const key of [
      "pageNumber",
      "pageKind",
      "legibility",
      "w2s",
      "form1099Ints",
      "form1099Divs",
      "form1099BSummaries",
      "capitalLots",
    ]) {
      expect(itemProps).toHaveProperty(key);
    }

    const badKind = parsePayload(await dispatchLocalSubmitExtraction({ documents: [{ kind: "w2", fields: { wages: 100 } }] }));
    expect(badKind.isError).toBe(true);
    expect(String(badKind.payload.error)).not.toContain("fields");
    expect(String(badKind.payload.error)).toContain("Allowed keys:");
    expect(String(badKind.payload.error)).toContain("w2s");

    const badAccount = parsePayload(await dispatchLocalSubmitExtraction({ documents: [{ accountNumber: "123456789" }] }));
    expect(badAccount.isError).toBe(true);
    expect(String(badAccount.payload.error)).not.toContain("accountNumber");
    expect(String(badAccount.payload.error)).toContain("capitalLots");

    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z][a-zA-Z0-9]{4,16}$/).filter((key) => !ALLOWED_DOCUMENT_KEYS.includes(key)),
        async (unknownKey) => {
          const res = parsePayload(await dispatchLocalSubmitExtraction({ documents: [{ pageKind: "tax_form", [unknownKey]: 1 }] }));
          expect(res.isError).toBe(true);
          expect(String(res.payload.error).split("Allowed keys:")[0]).toBe("Unsupported document key(s) in documents[0]. ");
          expect(String(res.payload.error)).toContain("Allowed keys:");
        },
      ),
      { numRuns: 15 },
    );

    const valid = parsePayload(
      await dispatchLocalSubmitExtraction({
        documents: [{ form1099Ints: [{ payerOrEmployerName: "Safe Bank", accountLast4: "7890", box1Interest: "42.50" }] }],
      }),
    );
    expect(valid.isError).toBe(false);
    expect(valid.payload.appliedCount).toBe(1);
    const ints = asRecord(valid.payload.draft).form1099Ints;
    expect(Array.isArray(ints)).toBe(true);
    const firstInt = asRecord(Array.isArray(ints) ? ints[0] : undefined);
    expect(firstInt.box1InterestCents).toBe(4250);
    expect(firstInt.payer).toBe("Safe Bank");
  });

  it("exposes per-action hub_manage guidance and actionable unknown-argument errors", async () => {
    const hubManage = HUB_TOOLS.find((tool) => tool.name === "taxharness_hub_manage");
    expect(hubManage?.description).toContain("roll_forward(workspace,label?)");
    expect(hubManage?.description).toContain("create_return(");
    expect(hubManage?.description).toContain("create_amendment(");

    const root = join(makeTempDir(), "ws");
    const badRoll = parsePayload(
      await dispatchHubTool("taxharness_hub_manage", { action: "roll_forward", workspace: "r2024-abc", taxYear: 2025 }, root, () => NOW),
    );
    expect(badRoll.isError).toBe(true);
    expect(String(badRoll.payload.error)).toContain("roll_forward");
    expect(String(badRoll.payload.error)).toContain("taxYear");
    expect(String(badRoll.payload.error)).toContain("Allowed arguments: action, workspace, label");

    const badList = parsePayload(await dispatchHubTool("taxharness_hub_list", { bogusKey: true }, root, () => NOW));
    expect(badList.isError).toBe(true);
    expect(String(badList.payload.error)).toContain("bogusKey");
    expect(String(badList.payload.error)).toContain("Allowed arguments: archived");
  });

  it("supports batch lookup via names in taxharness_tool_search with notFound reporting", () => {
    const registered = resolveStdioTools(false);
    const batch = parsePayload(
      searchTools(registered, { names: ["taxharness_calculate", "taxharness_hub_list", "taxharness_calculate", "taxharness_nonexistent"] }),
    );
    expect(batch.isError).toBe(false);
    expect(batch.payload.total).toBe(2);
    const matchList = Array.isArray(batch.payload.matches) ? batch.payload.matches.map(asRecord) : [];
    expect(matchList.map((m) => m.name)).toEqual(["taxharness_calculate", "taxharness_hub_list"]);
    expect(matchList.every((m) => asRecord(m.argKeys).intent === "string" && m.inputSchema === undefined)).toBe(true);
    expect(batch.payload.notFound).toEqual(["taxharness_nonexistent"]);

    const noSchema = parsePayload(searchTools(registered, { names: ["taxharness_hub_list"], includeSchema: false }));
    expect(noSchema.isError).toBe(false);
    const noSchemaMatches = Array.isArray(noSchema.payload.matches) ? noSchema.payload.matches.map(asRecord) : [];
    expect(noSchemaMatches[0]?.inputSchema).toBeUndefined();
    expect(noSchema.payload.notFound).toBeUndefined();

    const invalid = parsePayload(searchTools(registered, { names: "taxharness_calculate" }));
    expect(invalid.isError).toBe(true);
  });

  it("exposes workspaceRevision in hub_list and scope labels in hub_lineage without breaking existing fields", async () => {
    const root = join(makeTempDir(), "ws");
    const household = createHousehold(root, "Home", NOW).id;
    const parent = createHubReturn(root, {
      householdId: household,
      taxYear: 2024,
      label: "2024",
      input: baseInput(2024, 5_000_000, 400_000),
      now: NOW,
    });
    saveHubReturnInput(root, parent.workspaceId, 1, baseInput(2024, 5_500_000, 400_000), NOW);
    saveHubReturnInput(root, parent.workspaceId, 2, baseInput(2024, 6_000_000, 400_000), NOW);
    const { entry: child } = rollForwardHubReturn(root, parent.workspaceId, { now: NOW });

    const listed = parsePayload(await dispatchHubTool("taxharness_hub_list", {}, root, () => NOW));
    expect(listed.isError).toBe(false);
    const households = Array.isArray(listed.payload.households) ? listed.payload.households.map(asRecord) : [];
    const returns = Array.isArray(households[0]?.returns) ? households[0].returns.map(asRecord) : [];
    const parentRow = returns.find((row) => row.workspaceId === parent.workspaceId);
    expect(parentRow?.revision).toBe(1);
    expect(parentRow?.workspaceRevision).toBe(3);

    const lin = parsePayload(await dispatchHubTool("taxharness_hub_lineage", { workspace: child.workspaceId }, root, () => NOW));
    expect(lin.isError).toBe(false);
    expect(asRecord(lin.payload.lineage).deltasScope).toBe("carryover_ledger");
    expect(lin.payload.diffScope).toBe("full_return");
  });

  it("attaches fileIndex to ingest warnings while preserving filename redaction", async () => {
    const dir = makeTempDir();
    mkdirSync(dir, { recursive: true });
    const pdfPath = join(dir, "alice_statement.pdf");
    const basePath = join(dir, "base.json");
    writeFileSync(pdfPath, "%PDF-1.4\n%%EOF\n");
    writeFileSync(
      basePath,
      JSON.stringify({
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        w2s: [{ id: "w1", owner: "primary", employer: "Alice", box1WagesCents: 100_000, box2FedWithheldCents: 0 }],
      }),
    );

    const res = parsePayload(await dispatchLocalIngestFiles({ paths: [pdfPath], baseInputPath: basePath, taxYear: 2025 }));
    expect(res.isError, JSON.stringify(res.payload)).toBe(false);
    expect(res.payload.files).toEqual(["alice_statement.pdf"]);
    const warnings = Array.isArray(res.payload.warnings) ? res.payload.warnings.map(asRecord) : [];
    const pdfWarning = warnings.find((w) => w.code === "needs_ai_or_manual_review");
    expect(pdfWarning).toMatchObject({ fileIndex: 0, filename: "[redacted]_statement.pdf" });
  });

  it("keeps flat documents with an unsupported formType as review findings, not rejections", async () => {
    for (const formType of ["5498", "1099-S"]) {
      const res = parsePayload(await dispatchLocalSubmitExtraction({ documents: [{ formType, payer: "Example Bank" }], taxYear: 2025 }));
      expect(res.isError, JSON.stringify(res.payload)).toBe(false);
      expect(JSON.stringify(res.payload.needs_review)).toContain("unsupported_form");
    }
  });

  it("accepts descriptive page metadata without importing it as record fields", async () => {
    const flat = { formType: "1099-INT", payer: "Example Bank", box1InterestCents: 1_234, pageNumber: 1, filename: "int.pdf" };
    const res = parsePayload(await dispatchLocalSubmitExtraction({ documents: [flat], taxYear: 2025 }));
    expect(res.isError, JSON.stringify(res.payload)).toBe(false);
    expect(res.payload.appliedCount).toBe(1);
  });

  it("advertises the page kinds and legibility values its own guidance asks for", () => {
    const props = asRecord(LOCAL_SUBMIT_EXTRACTION_TOOL.inputSchema.properties);
    const itemProps = asRecord(asRecord(asRecord(props.documents).items).properties);
    expect(asRecord(itemProps.pageKind).enum).toContain("noise");
    expect(asRecord(itemProps.legibility).enum).toContain("unclear");
  });

  it("rejects unknown document keys at batch append so the page stays repairable", async () => {
    const staged = createStagedSubmit({ root: makeTempDir() });
    const documentId = `taxharness-pdf-v1:1:${"a".repeat(64)}`;
    const started = parsePayload(await staged.dispatch({ action: "start", documentId, taxYear: 2025 }));
    const token = String(started.payload.token);
    const page = { documentId, pageNumber: 1, pageKind: "noise" };

    const bad = parsePayload(await staged.dispatch({ action: "append", token, documents: [{ ...page, fields: {} }] }));
    expect(bad.isError).toBe(true);
    expect(String(bad.payload.error)).not.toContain("fields");

    const good = parsePayload(await staged.dispatch({ action: "append", token, documents: [page] }));
    expect(good.payload).toMatchObject({ pagesComplete: 1 });
  });

  it("points fileIndex at the file a warning came from despite repeated names", async () => {
    const root = makeTempDir();
    for (const sub of ["a", "b"]) {
      mkdirSync(join(root, sub));
      writeFileSync(join(root, sub, "scan.pdf"), `%PDF-1.4\n%${sub}\n%%EOF\n`);
    }
    writeFileSync(join(root, "c.zip"), makeZip([{ name: "scan.pdf", content: "%PDF-1.4\n%zipped\n%%EOF\n" }]));

    const res = parsePayload(await dispatchLocalIngestFiles({ directories: [root], taxYear: 2025 }));
    expect(res.isError, JSON.stringify(res.payload)).toBe(false);
    expect(res.payload.files).toEqual(["scan.pdf", "scan.pdf", "c.zip"]);
    const warnings = Array.isArray(res.payload.warnings) ? res.payload.warnings.map(asRecord) : [];
    const indexes = warnings.filter((w) => w.code === "needs_ai_or_manual_review").map((w) => w.fileIndex);
    expect(indexes).toEqual([0, 1, 2]);
  });
});
