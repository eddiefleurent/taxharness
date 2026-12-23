import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { type NativePageExtraction, normalizePageToCents } from "../../src/ai/index.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { createNativeRecordSinks, form1098ImportWarning, pushNativeRecords } from "../../src/pipeline/ingest-records.js";
import { assembleEducationHealth, type NativeEducationHealth } from "../../src/pipeline/native-pdf/native-education-health.js";
import type { PageWorkItem } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { reconcileNativePdfDocuments } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import {
  assemblePostExtractionRecords,
  assembleScheduleAWithSeeding,
  createNativeAssemblyMeta,
  registerNativeBatchMeta,
} from "../../src/pipeline/post-extract-assembly.js";
import { mergePriorReturnSummaries, priorReturnConflictWarnings } from "../../src/pipeline/prior-return.js";
import type { PageStageResult } from "../../src/pipeline/types.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import {
  type CapitalLot,
  type FilingStatus,
  type StateCode,
  type TaxReturnInput,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { applyPriorReturnSummaryToInput, type PriorYearReturnSummary } from "../../src/tax/prior-return-summary.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";
import { SeededRng } from "../helpers/property-harness.js";

const FindingSchema = z.object({
  code: z.string(),
  message: z.string(),
  path: z.string().optional(),
  pageNumber: z.number().optional(),
  pathDigest: z.string().nullable().optional(),
});
const SubmitPayloadSchema = z.object({
  draft: TaxReturnInputSchema,
  appliedCount: z.number(),
  deduplicatedCount: z.number(),
  needs_review: z.array(FindingSchema),
  warnings: z.array(FindingSchema),
  documents: z.array(z.object({ pathDigest: z.string().nullable(), status: z.string(), recordCounts: z.record(z.string(), z.number()) })),
});
const RpcResponseSchema = z.object({
  id: z.number(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
const ToolCallResultSchema = z.object({
  content: z.array(z.object({ type: z.literal("text"), text: z.string() })),
  structuredContent: z.record(z.string(), z.unknown()).optional(),
  isError: z.boolean().optional(),
});

async function submitLocal(args: unknown): Promise<z.infer<typeof SubmitPayloadSchema>> {
  const result = await dispatchLocalSubmitExtraction(args);
  expect(result.isError).toBeUndefined();
  return SubmitPayloadSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

type PipelinePageSpec = { documentIndex: number; pageIndex: number; page: NativePageExtraction; pageIdentity?: string };

const taxPage = (taxYear: number, rest: Omit<NativePageExtraction, "pageKind" | "taxYear" | "legibility">): NativePageExtraction => ({
  pageKind: "tax_form",
  taxYear,
  legibility: "clear",
  ...rest,
});

function runPipelineAssembly(
  pages: readonly PipelinePageSpec[],
  options: { taxYear: TaxYear; filingStatus: FilingStatus; state: StateCode },
): { taxInput: TaxReturnInput; warnings: string[] } {
  const work: PageWorkItem[] = [];
  const results: PageStageResult[] = [];
  for (const spec of pages) {
    work.push({
      filename: `doc-${spec.documentIndex}.pdf`,
      documentIndex: spec.documentIndex,
      pageIndex: spec.pageIndex,
      page: "",
      isPdf: true,
    });
    results.push({
      audit: {
        filename: `doc-${spec.documentIndex}.pdf`,
        pageIndex: spec.pageIndex,
        outcome: "nothing_to_import",
        triage: { formType: "tax_data", formTypeConfidence: 1, route: "extract", model: "deterministic", costUsd: 0 },
        skippedAsNoise: false,
        modelUsed: "deterministic",
        escalated: false,
        recordsExtracted: 0,
        totalCostUsd: 0,
        telemetry: [],
      },
      telemetry: [],
      disagreements: [],
      importWarnings: [],
      unsupportedForms: [],
      records: null,
      nativePage: normalizePageToCents(spec.page).page,
      pageIdentity: spec.pageIdentity ?? `native-pdf:${spec.documentIndex}:${spec.pageIndex}`,
      pagesNeedingReview: 0,
      costUsd: 0,
      extractedPage: null,
    });
  }
  reconcileNativePdfDocuments(work, results, undefined, options.filingStatus, options.taxYear);
  const sinks = createNativeRecordSinks();
  const meta = createNativeAssemblyMeta();
  const extractedLots: CapitalLot[] = [];
  const eduPages: NativeEducationHealth[] = [];
  const priorSummaries: PriorYearReturnSummary[] = [];
  const warnings: string[] = [];
  for (const [index, item] of work.entries()) {
    const result = results[index];
    if (!result) continue;
    for (const warning of result.importWarnings) warnings.push(warning.message);
    if (result.educationHealth) eduPages.push(result.educationHealth);
    if (result.priorReturnSummary) priorSummaries.push(result.priorReturnSummary);
    for (const batch of result.nativeRecords ?? []) {
      const isLot = batch.kind === "1099_b" || batch.kind === "crypto";
      registerNativeBatchMeta(meta, batch, {
        documentIndex: item.documentIndex,
        pageIndex: item.pageIndex,
        pageIdentity: isLot ? result.pageIdentity : "native-pdf",
        scheduleCOwner: "primary",
        trackNativeSource: true,
        isPdf: true,
        isNative: true,
      });
      if (isLot) extractedLots.push(...batch.records);
      else pushNativeRecords(batch, sinks);
    }
  }
  const assembled = assemblePostExtractionRecords({ sinks, capitalLots: extractedLots, educationHealth: eduPages, meta });
  const r = assembled.reconciled;
  warnings.push(
    ...[...assembled.duplicateWarnings, ...assembled.lifecycleWarnings, ...assembled.incompleteEquityWarnings].map((w) => w.message),
  );
  const f1098Warning = form1098ImportWarning(r.form1098s, options.filingStatus);
  if (f1098Warning) warnings.push(f1098Warning.message);
  const { scheduleA } = assembleScheduleAWithSeeding({
    baseScheduleA: undefined,
    form1098s: r.form1098s,
    sources: r,
    filingStatus: options.filingStatus,
  });
  const educationHealth = assembleEducationHealth([r], options.filingStatus);
  warnings.push(...educationHealth.warnings.map((w) => w.message));
  const draft: TaxReturnInputDraft = {
    taxYear: options.taxYear,
    filingStatus: options.filingStatus,
    state: options.state,
    w2s: r.w2s,
    form1099Ints: r.form1099Ints,
    form1099Divs: r.form1099Divs,
    form1099Rs: r.form1099Rs,
    form1099Necs: r.form1099Necs,
    form1099Miscs: r.form1099Miscs,
    form1099Gs: r.form1099Gs,
    form1099Ks: r.form1099Ks,
    formW2Gs: r.formW2Gs,
    form1098Es: r.form1098Es,
    form1099SAs: r.form1099SAs,
    ssa1099s: r.ssa1099s,
    capitalLots: r.capitalLots,
    ...(educationHealth.form8863 ? { form8863: educationHealth.form8863 } : {}),
    ...(educationHealth.form8962 ? { form8962: educationHealth.form8962 } : {}),
    ...(scheduleA ? { scheduleA } : {}),
    ...(assembled.isoBargainElementCents > 0 ? { isoBargainElementCents: assembled.isoBargainElementCents } : {}),
  };
  const mergedPrior = mergePriorReturnSummaries(priorSummaries);
  for (const warning of priorReturnConflictWarnings(mergedPrior)) warnings.push(warning.message);
  const withPrior =
    mergedPrior && mergedPrior.summary.priorTaxYear === options.taxYear - 1
      ? applyPriorReturnSummaryToInput(draft, mergedPrior.summary)
      : draft;
  return { taxInput: TaxReturnInputSchema.parse(withPrior), warnings };
}

const moneyString = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

function engineSummary(input: TaxReturnInput) {
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  return {
    agiCents: result.federal.agiCents,
    taxableIncomeCents: result.federal.taxableIncomeCents,
    totalTaxCents: result.federal.totalTaxCents,
    totalPaymentsCents: result.federal.totalPaymentsCents,
    refundOrOwedCents: result.federal.refundOrOwedCents,
    deductionCents: result.federal.deductionCents,
    stateTaxCents: result.state.status === "calculated" ? result.state.totalTaxCents : 0,
  };
}

describe("MCP post-extraction assembly parity with pipeline assembly", () => {
  it("never collapses distinct accounts with identical dollar amounts and stays idempotent on resubmission", async () => {
    const rng = new SeededRng(20250415);
    for (let trial = 0; trial < 12; trial++) {
      const accountCount = rng.int(2, 4);
      const interestCents = rng.int(5_000, 250_000);
      const dividendCents = rng.int(5_000, 250_000);
      const accounts = Array.from({ length: accountCount }, (_, i) => String(1001 + trial * 10 + i));
      const intRows = accounts.map((accountLast4) => ({
        payerOrEmployerName: "Parity Bank",
        accountLast4,
        box1Interest: moneyString(interestCents),
      }));
      const divRows = accounts.map((accountLast4) => ({
        payerOrEmployerName: "Parity Brokerage",
        accountLast4,
        box1aOrdinaryDividends: moneyString(dividendCents),
        box1bQualifiedDividends: moneyString(Math.trunc(dividendCents / 2)),
      }));
      const local = await submitLocal({
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        documents: [{ sourcePath: `/tmp/trial-${trial}.pdf`, form1099Ints: intRows, form1099Divs: divRows }],
      });
      const pipeline = runPipelineAssembly(
        [{ documentIndex: 1, pageIndex: 0, page: taxPage(2025, { form1099Ints: intRows, form1099Divs: divRows }) }],
        { taxYear: 2025, filingStatus: "single", state: "NC" },
      );
      expect(local.draft.form1099Ints).toHaveLength(accountCount);
      expect(local.draft.form1099Divs).toHaveLength(accountCount);
      expect(sumSafeCents(local.draft.form1099Ints.map((r) => r.box1InterestCents))).toBe(interestCents * accountCount);
      expect(sumSafeCents(local.draft.form1099Divs.map((r) => r.box1aOrdinaryDividendsCents))).toBe(dividendCents * accountCount);
      expect(engineSummary(local.draft)).toEqual(engineSummary(pipeline.taxInput));

      const resubmitted = await submitLocal({
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        draft: local.draft,
        documents: [{ sourcePath: `/tmp/trial-${trial}.pdf`, form1099Ints: intRows, form1099Divs: divRows }],
      });
      expect(resubmitted.draft.form1099Ints).toHaveLength(accountCount);
      expect(resubmitted.draft.form1099Divs).toHaveLength(accountCount);
      expect(resubmitted.appliedCount).toBe(0);
    }
  });

  it("matches pipeline assembly on corrected statements, multi-account summaries, prior-return merges, and state withholding seeding", async () => {
    const pages: PipelinePageSpec[] = [
      {
        documentIndex: 1,
        pageIndex: 0,
        page: taxPage(2025, {
          w2s: [
            {
              payerOrEmployerName: "Acme Corp",
              box1Wages: "140000.00",
              box2FedWithheld: "22000.00",
              box3SsWages: "140000.00",
              box4SsWithheld: "8680.00",
              box5MedicareWages: "140000.00",
              box6MedicareWithheld: "2030.00",
              states: [{ box15State: "NC", box16StateWages: "140000.00", box17StateWithheld: "6500.00" }],
            },
          ],
        }),
      },
      {
        documentIndex: 2,
        pageIndex: 0,
        page: taxPage(2025, {
          form1099Ints: [
            { payerOrEmployerName: "Consolidated Bank", isSummary: true, box1Interest: "300.00" },
            { payerOrEmployerName: "Consolidated Bank", accountLast4: "4101", box1Interest: "150.00" },
            { payerOrEmployerName: "Consolidated Bank", accountLast4: "4102", box1Interest: "150.00" },
          ],
        }),
      },
      {
        documentIndex: 3,
        pageIndex: 0,
        page: taxPage(2025, {
          form1099Divs: [
            {
              payerOrEmployerName: "Apex Broker",
              accountLast4: "9001",
              box1aOrdinaryDividends: "1000.00",
              box1bQualifiedDividends: "600.00",
            },
          ],
        }),
      },
      {
        documentIndex: 4,
        pageIndex: 0,
        page: taxPage(2025, {
          form1099Divs: [
            {
              payerOrEmployerName: "Apex Broker",
              accountLast4: "9001",
              corrected: true,
              box1aOrdinaryDividends: "1450.00",
              box1bQualifiedDividends: "900.00",
            },
          ],
        }),
      },
      {
        documentIndex: 5,
        pageIndex: 0,
        page: taxPage(2025, {
          form1098s: [{ payerOrEmployerName: "Home Lender", box1MortgageInterest: "18000.00", propertyTax: "3500.00" }],
        }),
      },
      {
        documentIndex: 6,
        pageIndex: 0,
        page: taxPage(2024, { priorYearForm1040: { adjustedGrossIncome: "130000.00", shortTermLossCarryforward: "2500.00" } }),
      },
      {
        documentIndex: 6,
        pageIndex: 1,
        page: taxPage(2024, { priorYearForm1040: { totalTax: "19500.00", longTermLossCarryforward: "4000.00" } }),
      },
    ];
    const localDocs = pages.map((s) => ({ sourcePath: `/tmp/doc-${s.documentIndex}.pdf`, pageNumber: s.pageIndex + 1, ...s.page }));
    const local = await submitLocal({ taxYear: 2025, filingStatus: "single", state: "NC", documents: localDocs });
    const pipeline = runPipelineAssembly(pages, { taxYear: 2025, filingStatus: "single", state: "NC" });

    expect(local.draft.form1099Ints).toHaveLength(2);
    expect(sumSafeCents(local.draft.form1099Ints.map((r) => r.box1InterestCents))).toBe(30_000);
    expect(local.draft.form1099Divs).toHaveLength(1);
    expect(local.draft.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(145_000);
    expect(local.draft.scheduleA?.stateAndLocalTaxesCents).toBe(650_000);
    expect(local.draft.scheduleA).toEqual(pipeline.taxInput.scheduleA);
    expect(local.draft.form2210).toEqual(pipeline.taxInput.form2210);
    expect(local.draft.priorShortTermLossCarryforwardCents).toBe(250_000);
    expect(local.draft.priorLongTermLossCarryforwardCents).toBe(400_000);
    expect(engineSummary(local.draft)).toEqual(engineSummary(pipeline.taxInput));
    expect(local.warnings.some((w) => w.code === "statement_lifecycle" && w.message.includes("Superseded original"))).toBe(true);
    expect(pipeline.warnings.some((m) => m.includes("Superseded original"))).toBe(true);
    expect(local.warnings.some((w) => w.code === "form_1098")).toBe(true);
    expect(pipeline.warnings.some((m) => m.includes("Form 1098"))).toBe(true);
  });

  it("emits the same 5 review-warning families as pipeline assembly", async () => {
    const pages: PipelinePageSpec[] = [
      {
        documentIndex: 1,
        pageIndex: 0,
        page: taxPage(2025, {
          w2s: [
            {
              payerOrEmployerName: "MultiState Co",
              box1Wages: "90000.00",
              box2FedWithheld: "12000.00",
              box3SsWages: "90000.00",
              box4SsWithheld: "5580.00",
              box5MedicareWages: "90000.00",
              box6MedicareWithheld: "1305.00",
              box14Items: [{ code: "125", amount: "1000.00" }],
              states: [
                { box15State: "NY", box16StateWages: "50000.00", box17StateWithheld: "2500.00" },
                { box15State: "NJ", box16StateWages: "40000.00", box17StateWithheld: "1800.00" },
              ],
            },
          ],
          form1099Ints: [
            {
              payerOrEmployerName: "Dup Bank",
              accountLast4: "5555",
              box1Interest: "250.00",
              states: [
                { state: "NY", stateTaxWithheld: "10.00" },
                { state: "NJ", stateTaxWithheld: "5.00" },
              ],
            },
          ],
          form3921s: [{ payerOrEmployerName: "IsoCorp", exercisePricePerShare: "10.00" }],
        }),
      },
      {
        documentIndex: 1,
        pageIndex: 1,
        page: taxPage(2025, {
          form1099Ints: [
            {
              payerOrEmployerName: "Dup Bank",
              accountLast4: "5555",
              box1Interest: "250.00",
              states: [{ state: "NY", stateTaxWithheld: "10.00" }],
            },
          ],
        }),
      },
      {
        documentIndex: 2,
        pageIndex: 0,
        page: taxPage(2025, {
          form1099Divs: [{ payerOrEmployerName: "Solo Broker", accountLast4: "7777", corrected: true, box1aOrdinaryDividends: "500.00" }],
        }),
      },
      {
        documentIndex: 3,
        pageIndex: 0,
        page: taxPage(2024, { priorYearForm1040: { adjustedGrossIncome: "110000.00", totalTax: "15000.00" } }),
      },
      {
        documentIndex: 3,
        pageIndex: 1,
        page: taxPage(2024, { priorYearForm1040: { adjustedGrossIncome: "120000.00", totalTax: "16000.00" } }),
      },
    ];
    const localDocs = pages.map((s) => ({ sourcePath: `/tmp/warn-${s.documentIndex}.pdf`, pageNumber: s.pageIndex + 1, ...s.page }));
    const local = await submitLocal({ taxYear: 2025, filingStatus: "single", state: "NY", documents: localDocs });
    const pipeline = runPipelineAssembly(pages, { taxYear: 2025, filingStatus: "single", state: "NY" });

    const localMessages = local.warnings.map((w) => w.message);
    for (const needle of [
      "multiple state rows",
      "generic Section 125",
      "collapsed as an identical duplicate",
      "does not match any original statement",
      "Form 3921 record(s) are missing",
      "Conflicting prior-year Form 1040 values",
    ]) {
      expect(
        localMessages.some((m) => m.includes(needle)),
        `local missing: ${needle}`,
      ).toBe(true);
      expect(
        pipeline.warnings.some((m) => m.includes(needle)),
        `pipeline missing: ${needle}`,
      ).toBe(true);
    }
    expect(engineSummary(local.draft)).toEqual(engineSummary(pipeline.taxInput));
  });
});

function runStdioSession(lines: readonly string[], workspaceDir: string): Promise<Array<z.infer<typeof RpcResponseSchema>>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER, "--tool-mode=full"], {
      env: { ...process.env, TAXHARNESS_WORKSPACE_DIR: workspaceDir },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error("stdio MCP session timed out"));
    }, 20_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) return rejectPromise(new Error(`stdio MCP exited with ${code}: ${stderr}`));
      resolvePromise(
        stdout
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => RpcResponseSchema.parse(JSON.parse(line))),
      );
    });
    child.stdin.write(`${lines.join("\n")}\n`);
    child.stdin.end();
  });
}

const callJsonRpc = (id: number, name: string, args: Record<string, unknown>): string =>
  JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

function structuredOf(response: z.infer<typeof RpcResponseSchema> | undefined): Record<string, unknown> {
  if (!response) throw new Error("Missing MCP response");
  expect(response.error).toBeUndefined();
  const parsed: McpToolCallResult = ToolCallResultSchema.parse(response.result);
  expect(parsed.isError).toBeUndefined();
  return parsed.structuredContent ?? {};
}

describe("headless stdio MCP end-to-end return lifecycle without UI", () => {
  it("completes extract -> workspace -> validate -> calculate -> receipts -> filing plan -> exports over stdio", async () => {
    const dir = mkdtempSync(join(tmpdir(), "taxharness-mcp-lifecycle-"));
    try {
      const firstBatch = await runStdioSession(
        [
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
          callJsonRpc(2, "taxharness_submit_extraction", {
            taxYear: 2025,
            filingStatus: "single",
            state: "NC",
            draft: { roundingMode: "wholeDollar", federalDependentCredits: { dependents: [] } },
            documents: [
              {
                sourcePath: join(dir, "w2.pdf"),
                w2s: [
                  {
                    payerOrEmployerName: "Headless Employer",
                    box1Wages: "110000.00",
                    box2FedWithheld: "18000.00",
                    box3SsWages: "110000.00",
                    box4SsWithheld: "6820.00",
                    box5MedicareWages: "110000.00",
                    box6MedicareWithheld: "1595.00",
                    states: [{ box15State: "NC", box16StateWages: "110000.00", box17StateWithheld: "5100.00" }],
                  },
                ],
              },
              {
                sourcePath: join(dir, "bank.pdf"),
                form1099Ints: [
                  { payerOrEmployerName: "Headless Bank", accountLast4: "1001", box1Interest: "400.00" },
                  { payerOrEmployerName: "Headless Bank", accountLast4: "1002", box1Interest: "400.00" },
                ],
              },
              {
                sourcePath: join(dir, "mortgage.pdf"),
                form1098s: [{ payerOrEmployerName: "Headless Lender", box1MortgageInterest: "15000.00", propertyTax: "2500.00" }],
              },
            ],
          }),
        ],
        dir,
      );
      const toolsList = z.object({ tools: z.array(z.object({ name: z.string() })) }).parse(firstBatch[0]?.result);
      const toolNames = toolsList.tools.map((t) => t.name);
      for (const required of [
        "taxharness_submit_extraction",
        "taxharness_ingest_files",
        "taxharness_workspace_open",
        "taxharness_workspace_status",
        "taxharness_validate",
        "taxharness_calculate",
        "taxharness_receipts",
        "taxharness_filing_plan",
        "taxharness_transfer_sheet",
        "taxharness_txf",
        "taxharness_filing_packet",
      ])
        expect(toolNames).toContain(required);
      const submitted = SubmitPayloadSchema.parse(structuredOf(firstBatch[1]));
      expect(submitted.draft.form1099Ints).toHaveLength(2);
      expect(submitted.draft.scheduleA?.stateAndLocalTaxesCents).toBe(510_000);
      const oracle = calculateReturn(submitted.draft);
      const oracleReadiness = filingReadiness(submitted.draft, oracle);
      expect(oracleReadiness.status).toBe("ready");
      expect(oracle.invariants).toEqual([]);

      const workspaceId = "headless-parity-case";
      const secondBatch = await runStdioSession(
        [
          callJsonRpc(10, "taxharness_workspace_open", { workspace: workspaceId, input: submitted.draft }),
          callJsonRpc(11, "taxharness_workspace_status", { workspace: workspaceId }),
          callJsonRpc(12, "taxharness_validate", { workspace: workspaceId }),
          callJsonRpc(13, "taxharness_calculate", { workspace: workspaceId }),
          callJsonRpc(14, "taxharness_receipts", { workspace: workspaceId }),
          callJsonRpc(15, "taxharness_filing_plan", { workspace: workspaceId }),
          callJsonRpc(16, "taxharness_transfer_sheet", { workspace: workspaceId }),
          callJsonRpc(17, "taxharness_txf", { workspace: workspaceId }),
        ],
        dir,
      );
      const byId = (id: number) => secondBatch.find((r) => r.id === id);
      expect(structuredOf(byId(10)).revision).toBe(1);
      expect(structuredOf(byId(11)).revision).toBe(1);
      const validated = structuredOf(byId(12));
      expect(validated.filingReadiness).toBe(oracleReadiness.status);
      const calculated = z
        .object({ federal: z.object({ agiCents: z.number(), totalTaxCents: z.number(), refundOrOwedCents: z.number() }) })
        .parse(structuredOf(byId(13)));
      expect(calculated.federal.agiCents).toBe(oracle.federal.agiCents);
      expect(calculated.federal.totalTaxCents).toBe(oracle.federal.totalTaxCents);
      expect(calculated.federal.refundOrOwedCents).toBe(oracle.federal.refundOrOwedCents);
      expect(Array.isArray(structuredOf(byId(14)).receipts)).toBe(true);
      expect(structuredOf(byId(15)).readinessStatus).toBe(oracleReadiness.status);
      expect(String(structuredOf(byId(16)).markdown ?? "")).toContain("Form 1040");
      expect(String(structuredOf(byId(17)).txf ?? "")).toContain("V042");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
