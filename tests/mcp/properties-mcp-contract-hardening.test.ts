import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { auditPacket } from "../../src/mcp/core/second-opinion-tool.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { amendmentSchema, amendReturn } from "../../src/mcp/packet/amend.js";
import { DOCUMENT_METADATA_KEYS } from "../../src/mcp/submit/document-keys.js";
import { rowsForDocument } from "../../src/mcp/submit/records.js";
import { resolveInitialWorkspaceInput } from "../../src/mcp/workspace/binding.js";
import { WORKSPACE_TOOLS } from "../../src/mcp/workspace/defs.js";
import { resolveExportTarget } from "../../src/mcp/workspace/export.js";
import { HUB_TOOLS, LOCAL_WORKPAPER_VERIFY_TOOL } from "../../src/mcp/workspace/hub-tools.js";
import { readWorkspaceSidecar } from "../../src/mcp/workspace/sidecar.js";
import { dispatchLocalInterview, dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { parseTaxInput } from "../../src/pipeline/input/parse-input.js";
import { taxInputJsonSchema } from "../../src/pipeline/input/unknown-keys.js";
import { TAX_YEARS } from "../../src/tax/core/schemas.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";

const roots: string[] = [];
const NOW = () => "2026-04-02T00:00:00.000Z";
const BASE_INPUT = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "wholeDollar" };

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-round3-mcp-")));
  roots.push(root);
  return root;
}

function payloadOf(result: { content: Array<{ text?: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function templateFor(taxYear: number): Record<string, unknown> {
  return payloadOf(dispatchToolCall("taxharness_template", { taxYear, includeExamples: false }));
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("root $schema handling in second opinion and amendments", () => {
  it("accepts taxharness_template output directly in second opinion and amendment previews", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...TAX_YEARS), async (taxYear) => {
        const template = templateFor(taxYear);
        expect(template.$schema).toBe("taxharness://schema/tax-return-input");
        const opinion = auditPacket({
          input: template,
          packet: { taxYear, lines: [{ form: "Form 1040", line: "11", amountCents: 0 }], input: template },
        });
        expect(opinion.isError).toBeUndefined();
        const amendment = {
          original: template,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          reason: "income",
          confirmed: true,
        };
        const preview = await amendReturn({ input: template, amendment });
        expect(preview.isError).toBeUndefined();
        expect(payloadOf(preview).report).toMatchObject({ draft: true, taxYear });
      }),
      { numRuns: TAX_YEARS.length },
    );
  });
});

describe("workspace open roll-forward packet argument handling", () => {
  const packet = {
    taxYear: 2024,
    confirmed: true,
    lines: [
      {
        form: "Form 1040",
        line: "24",
        amountCents: 1_200_000,
        evidence: { page: 1, printedLabel: "Form 1040 line 24 Total tax", legibility: "clear" },
      },
    ],
    warnings: [],
    carryovers: { shortTermLossCarryforwardCents: 300_000, longTermLossCarryforwardCents: 150_000 },
  };

  it("accepts rollForwardFromPacket with roundingMode or taxYear before blank-return guards", async () => {
    const root = tempRoot();
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("cents", "wholeDollar"), async (roundingMode) => {
        const withRounding = await resolveInitialWorkspaceInput({ rollForwardFromPacket: packet, roundingMode }, root, () => null);
        expect(withRounding.ok).toBe(true);
        if (!withRounding.ok) return;
        expect(withRounding.input).toMatchObject({ taxYear: 2025, roundingMode });
        const withYear = await resolveInitialWorkspaceInput({ rollForwardFromPacket: packet, taxYear: 2025 }, root, () => null);
        expect(withYear.ok).toBe(true);
        if (!withYear.ok) return;
        expect(withYear.input).toMatchObject({ taxYear: 2025, roundingMode: "cents" });
        const withBoth = await resolveInitialWorkspaceInput(
          { rollForwardFromPacket: packet, taxYear: 2025, roundingMode },
          root,
          () => null,
        );
        expect(withBoth.ok).toBe(true);
        if (withBoth.ok) expect(withBoth.input).toMatchObject({ taxYear: 2025, roundingMode });
      }),
      { numRuns: 4 },
    );
  });
});

describe("strict unknown-key rejection in parseTaxInput", () => {
  const schemaProperties = new Set(Object.keys((taxInputJsonSchema().properties ?? {}) as Record<string, unknown>));
  const typoKey = fc.stringMatching(/^[a-z][a-zA-Z0-9]{2,20}$/).filter((key) => !schemaProperties.has(key));

  it("rejects top-level and nested unknown keys on calculate and validate while allowing root $schema", () => {
    expect(parseTaxInput({ ...BASE_INPUT, $schema: "taxharness://schema/tax-return-input" }).ok).toBe(true);
    fc.assert(
      fc.property(typoKey, fc.boolean(), (key, nested) => {
        const input = nested
          ? {
              ...BASE_INPUT,
              federalDependentCredits: { dependents: [] },
              w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 0, box2FedWithheldCents: 0, [key]: 1 }],
            }
          : { ...BASE_INPUT, [key]: 1 };
        const parsed = parseTaxInput(input);
        expect(parsed.ok).toBe(false);
        if (!parsed.ok) expect(JSON.stringify(parsed.issues)).toContain(key);
        const calculated = dispatchToolCall("taxharness_calculate", { input });
        expect(calculated.isError).toBe(true);
        expect(payloadOf(calculated).error).toBe("Invalid TaxReturnInput");
        const validated = dispatchToolCall("taxharness_validate", { input });
        const payload = payloadOf(validated);
        expect(payload.ok).toBe(false);
        expect(JSON.stringify(payload.unknownKeys)).toContain(key);
      }),
      { numRuns: 30 },
    );
  });
});

describe("schema destination and input constraints", () => {
  it("advertises oneOf constraints and distinguishes missing from conflicting export destinations", () => {
    const tools = new Map([...WORKSPACE_TOOLS, ...HUB_TOOLS, LOCAL_WORKPAPER_VERIFY_TOOL].map((tool) => [tool.name, tool] as const));
    const expected: Array<[string, string, string]> = [
      ["taxharness_workspace_export_snapshot", "outputPath", "outputDir"],
      ["taxharness_workspace_export_carryforward", "outputPath", "outputDir"],
      ["taxharness_workspace_export_workpaper", "outputPath", "outputDir"],
      ["taxharness_workpaper_verify", "bundlePath", "bundleBase64"],
    ];
    for (const [name, first, second] of expected) {
      const schema = tools.get(name)?.inputSchema;
      expect(schema?.oneOf, name).toEqual([{ required: [first] }, { required: [second] }]);
    }
    expect(amendmentSchema.oneOf).toEqual([{ required: ["input"] }, { required: ["inputPath"] }, { required: ["workspace"] }]);
    expect(resolveExportTarget({}, "out.zip")).toEqual({ ok: false, error: "Provide either outputPath or outputDir." });
    expect(resolveExportTarget({ outputPath: "/a", outputDir: "/b" }, "out.zip")).toEqual({
      ok: false,
      error: "Provide either outputPath or outputDir, not both.",
    });
  });
});

describe("sidecar prior summary clearing", () => {
  const priorText = [
    "Form 1040 U.S. Individual Income Tax Return 2025",
    "Filing Status: [X] Married filing jointly",
    "Number of dependents: 2",
    "Line 2b Taxable interest $1,250.00",
    "Line 11 Adjusted gross income $142,000.00",
  ].join("\n");

  it("clears stale priorSummary when prior hints are persisted without prior1040Text", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({ priorTaxYear: fc.integer({ min: 2000, max: 2025 }), hadBankInterest: fc.boolean(), hadRetirement: fc.boolean() }),
        async (prior) => {
          const root = tempRoot();
          const opened = await dispatchWorkspaceTool(
            "taxharness_workspace_open",
            { workspace: "ws", input: BASE_INPUT },
            { root, now: NOW },
          );
          expect(opened.isError).toBeUndefined();
          const first = await dispatchLocalInterview({ workspace: "ws", prior1040Text: priorText }, root);
          expect(first.isError).toBeUndefined();
          const ref = resolveWorkspaceRef("ws", root);
          expect(ref.ok).toBe(true);
          if (!ref.ok) return;
          const before = readWorkspaceSidecar(ref.value);
          expect(before.ok).toBe(true);
          if (!before.ok) return;
          expect(before.value.priorSummary).toMatchObject({ priorTaxYear: 2025 });
          const second = await dispatchLocalInterview({ workspace: "ws", prior }, root);
          expect(second.isError).toBeUndefined();
          const after = readWorkspaceSidecar(ref.value);
          expect(after.ok).toBe(true);
          if (!after.ok) return;
          expect(after.value.priorSummary).toBeUndefined();
          expect(after.value.prior).toEqual(prior);
        },
      ),
      { numRuns: 10 },
    );
  });
});

describe("submit document metadata stripping", () => {
  it("strips every DOCUMENT_METADATA_KEY from flattened form rows", () => {
    const metadataSet = new Set<string>(DOCUMENT_METADATA_KEYS);
    fc.assert(
      fc.property(
        fc.record({
          note: fc.string({ maxLength: 80 }),
          pageCount: fc.integer({ min: 0, max: 500 }),
          formTypes: fc.array(fc.string({ maxLength: 20 }), { maxLength: 5 }),
          uncertainFields: fc.array(fc.string({ maxLength: 20 }), { maxLength: 5 }),
        }),
        (extra) => {
          const doc = {
            formType: "w-2",
            sourcePath: "/private/w2.pdf",
            filename: "w2.pdf",
            documentId: "doc-1",
            pageNumber: 1,
            pageCount: extra.pageCount,
            pageKind: "form",
            taxYear: 2025,
            legibility: "clear",
            formTypes: extra.formTypes,
            uncertainFields: extra.uncertainFields,
            note: extra.note,
            employer: "Acme",
            box1WagesCents: 100_000,
            box2FedWithheldCents: 0,
          };
          const rows = rowsForDocument(doc, { pathDigest: null, extracted: [], counts: {}, findings: [] }, () => undefined);
          const w2s = rows.w2s ?? [];
          expect(w2s).toHaveLength(1);
          const row = w2s[0] as Record<string, unknown>;
          expect(Object.keys(row).filter((key) => metadataSet.has(key))).toEqual([]);
          expect(row).not.toHaveProperty("formType");
          expect(row).toMatchObject({ employer: "Acme", box1WagesCents: 100_000, box2FedWithheldCents: 0 });
        },
      ),
      { numRuns: 30 },
    );
  });
});
