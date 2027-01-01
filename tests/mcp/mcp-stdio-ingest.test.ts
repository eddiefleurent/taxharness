import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { createDiagnosticSanitizer } from "../../src/mcp/core/sanitize.js";
import { handleMcpRequest, type McpToolCallResult } from "../../src/mcp/core/server.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { createZipBudget } from "../../src/parsers/index.js";
import { DEFAULT_ZIP_LIMITS, DOCUMENT_ZIP_LIMITS } from "../../src/parsers/zip.js";
import { type BrokerImportFile, previewBrokerImport } from "../../src/pipeline/broker-import-preview.js";
import { CAPITAL_LOT_LIMIT_MESSAGE } from "../../src/pipeline/capital-lot-limit.js";
import { checkIngestFiles, ingestLimitsFor } from "../../src/security/limits.js";
import { localTemplatePath, resolveLocalFormsDir } from "../../src/server/paths.js";
import { MAX_CAPITAL_LOTS, type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { makeXlsx } from "../helpers/excel-fixtures.js";
import { makeZip, txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-local-ingest-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

const fidelityCsv = [
  "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
  'ACCT-1,"Fund, Alpha",FAAA,000001000,2024-01-10,2025-02-01,$100.00,$40.00,--,Long Term,Yes',
  'ACCT-1,"Fund, Beta",FBBB,000002000,2025-01-05,2025-03-01,$50.00,$80.00,--,Short Term,No',
].join("\n");

function runStdio(lines: readonly string[]): Promise<Array<Record<string, unknown>>> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("bun", [MCP_LOCAL_SERVER, "--tool-mode=full"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.on("error", rejectPromise);
    child.on("close", () => {
      resolvePromise(
        stdout
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      );
    });
    child.stdin.write(`${lines.join("\n")}\n`);
    child.stdin.end();
  });
}

function toolPayload(response: Record<string, unknown>): Record<string, unknown> {
  const result = response.result as McpToolCallResult;
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

describe("taxharness_ingest_files (local stdio only)", () => {
  it("ingests CSV, TXF, and carryforward JSON deterministically into an exclusive output file", async () => {
    const dir = tempDir();
    const csvPath = join(dir, "lots.csv");
    const txfPath = join(dir, "trades.txf");
    const carryPath = join(dir, "carryforward.json");
    const outputPath = join(dir, "merged.json");
    writeFileSync(csvPath, fidelityCsv);
    writeFileSync(txfPath, txfFile([txfRecord(323, ["PFund A", "D01/10/2024", "D01/11/2025", "$500.21", "$110.09"])]));
    writeFileSync(carryPath, JSON.stringify({ schemaVersion: 1, priorTaxYear: 2024, shortTermLossCarryforwardCents: 250_000 }));

    const result = await dispatchLocalIngestFiles({
      paths: [csvPath, txfPath, carryPath],
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      outputPath,
    });
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect(payload.outputPath).toBe(outputPath);
    expect(payload.input).toBeUndefined();
    expect((payload.parsedCounts as Record<string, number>).capitalLots).toBe(3);
    expect((payload.counts as Record<string, number>).capitalLots).toBe(3);
    expect(statSync(outputPath).mode & 0o777).toBe(0o600);

    const written = TaxReturnInputSchema.parse(JSON.parse(readFileSync(outputPath, "utf8")) as unknown);
    expect(written.taxYear).toBe(2025);
    expect(written.capitalLots).toHaveLength(3);
    expect(written.priorShortTermLossCarryforwardCents).toBe(250_000);
    const proceeds = written.capitalLots.map((lot) => lot.proceedsCents).sort((a, b) => a - b);
    expect(proceeds).toEqual([5_000, 10_000, 11_009]);
    expect(written.capitalLots.some((lot) => lot.description === "Fund A")).toBe(true);

    const again = await dispatchLocalIngestFiles({ paths: [csvPath], outputPath });
    expect(again.isError).toBe(true);
    expect(payloadOf(again).error).toContain("already exists");
  });

  it("merges onto baseInputPath and applies a prior-year 1040 text carryforward", async () => {
    const dir = tempDir();
    const basePath = join(dir, "base.json");
    const priorPath = join(dir, "prior-2024.txt");
    writeFileSync(
      basePath,
      JSON.stringify({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "CA",
        w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: 6_000_000, box2FedWithheldCents: 500_000 }],
      }),
    );
    writeFileSync(
      priorPath,
      [
        "Form 1040 2024",
        "Adjusted gross income 50,000.00",
        "Line 11 Adjusted gross income 50,000.00",
        "Line 24 Total tax 5,000.00",
        "Short-term loss carryforward 1,000.00",
      ].join("\n"),
    );
    const result = await dispatchLocalIngestFiles({ paths: [priorPath], baseInputPath: basePath, includeInput: true });
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    const input = payload.input as Record<string, unknown>;
    expect(input.state).toBe("CA");
    expect(input.priorShortTermLossCarryforwardCents).toBe(100_000);
    expect((input.form2210 as Record<string, unknown>).priorYearTaxCents).toBe(500_000);
    expect((payload.priorReturnSummary as Record<string, unknown>).priorTaxYear).toBe(2024);
  });

  it.each([
    { base: { priorYearTaxCents: 400_000 }, expectedTax: 400_000, expectedAgi: 16_000_000 },
    { base: { priorYearTaxCents: 400_000, priorYearAgiCents: 0 }, expectedTax: 400_000, expectedAgi: 0 },
    { base: { priorYearAgiCents: 17_000_000 }, expectedTax: 500_000, expectedAgi: 17_000_000 },
  ])("enriches only missing prior-year Form 2210 fields: $base", async ({ base, expectedTax, expectedAgi }) => {
    const dir = tempDir();
    const basePath = join(dir, "base.json");
    const priorPath = join(dir, "prior-2024.txt");
    writeFileSync(basePath, JSON.stringify({ form2210: base }));
    writeFileSync(priorPath, "Form 1040 2024\nLine 11 Adjusted gross income 160,000.00\nLine 24 Total tax 5,000.00");
    const result = await dispatchLocalIngestFiles({ paths: [priorPath], baseInputPath: basePath, includeInput: true });
    expect(result.isError).toBeUndefined();
    expect(payloadOf(result).input).toMatchObject({ form2210: { priorYearTaxCents: expectedTax, priorYearAgiCents: expectedAgi } });
  });

  it("ingests XLSX and ZIP-wrapped CSV documents", async () => {
    const dir = tempDir();
    const xlsxPath = join(dir, "lots.xlsx");
    const zipPath = join(dir, "lots.zip");
    const sheet = {
      name: "Realized Gain Loss",
      rows: [
        [
          "Account",
          "Security Description",
          "Symbol",
          "CUSIP",
          "Date Acquired",
          "Date Sold",
          "Proceeds",
          "Cost Basis",
          "Wash Sale Loss Disallowed",
          "Term",
          "Covered",
        ],
        ["ACCT-1", "Fund, Gamma", "FGAM", "000003000", "2024-06-01", "2025-04-01", "$75.00", "$25.00", "--", "Long Term", "Yes"],
      ],
    };
    writeFileSync(xlsxPath, makeXlsx([sheet]));
    writeFileSync(zipPath, makeZip([{ name: "lots.csv", content: fidelityCsv }]));
    const result = await dispatchLocalIngestFiles({ paths: [xlsxPath, zipPath], taxYear: 2025, includeInput: true });
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect((payload.parsedCounts as Record<string, number>).capitalLots).toBe(3);
    const input = payload.input as { capitalLots: Array<{ proceedsCents: number }> };
    expect(input.capitalLots.map((lot) => lot.proceedsCents).sort((a, b) => a - b)).toEqual([5_000, 7_500, 10_000]);
  });

  it("rejects relative paths, traversal, symlinks, and null bytes", async () => {
    const dir = tempDir();
    const realPath = join(dir, "real.csv");
    const linkPath = join(dir, "link.csv");
    writeFileSync(realPath, fidelityCsv);
    symlinkSync(realPath, linkPath);
    for (const bad of ["relative.csv", `${dir}/../escape.csv`, `${dir}/bad\0.csv`, linkPath]) {
      const result = await dispatchLocalIngestFiles({ paths: [bad] });
      expect(result.isError).toBe(true);
    }
    const missing = await dispatchLocalIngestFiles({ paths: [join(dir, "nope.csv")] });
    expect(missing.isError).toBe(true);
    expect(payloadOf(missing).error).toContain("not found");
  });

  it("preserves non-zero baseInputPath carryforwards while filling missing ones, survives malformed ZIPs, and routes prior-year 1040 PDFs to AI/manual review", async () => {
    const dir = tempDir();
    const basePath = join(dir, "base.json");
    const carryPath = join(dir, "carry.json");
    const badZipPath = join(dir, "corrupt.zip");
    const pdfPath = join(dir, "prior-2024.pdf");
    writeFileSync(
      basePath,
      JSON.stringify({
        taxYear: 2025,
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "NC",
          priorShortTermLossCarryforwardCents: 10_000,
          w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: 5_000_000, box2FedWithheldCents: 400_000 }],
        },
      }),
    );
    writeFileSync(
      carryPath,
      JSON.stringify({
        schemaVersion: 1,
        priorTaxYear: 2024,
        shortTermLossCarryforwardCents: 250_000,
        longTermLossCarryforwardCents: 175_000,
      }),
    );
    writeFileSync(badZipPath, new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]));
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const lines = ["Form 1040 2024", "Line 11 Adjusted gross income 60,000.00", "Line 24 Total tax 7,000.00"];
    lines.forEach((line, idx) => {
      page.drawText(line, { x: 50, y: 720 - idx * 20, size: 12, font });
    });
    writeFileSync(pdfPath, await doc.save());

    const result = await dispatchLocalIngestFiles({ paths: [badZipPath, carryPath, pdfPath], baseInputPath: basePath, includeInput: true });
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    const input = payload.input as Record<string, unknown>;
    expect(input.priorShortTermLossCarryforwardCents).toBe(10_000);
    expect(input.priorLongTermLossCarryforwardCents).toBe(175_000);
    expect(input.form2210).toBeUndefined();
    expect(payload.priorReturnSummary).toBeUndefined();
    const warnings = payload.warnings as Array<{ filename: string; code?: string; message: string }>;
    expect(warnings.some((w) => w.filename === "corrupt.zip")).toBe(true);
    const pdfWarning = warnings.find((w) => w.filename === "prior-2024.pdf");
    expect(pdfWarning?.code).toBe("needs_ai_or_manual_review");
    expect(pdfWarning?.message).toContain("taxharness_validate");
  });

  it("routes W-2/1099 PDFs, images, and form text files to needs_ai_or_manual_review while folder-scan CSV still ingests", async () => {
    const dir = tempDir();
    const w2PdfPath = join(dir, "w2.pdf");
    const brokeragePdfPath = join(dir, "brokerage-1099b.pdf");
    const imagePath = join(dir, "w2-scan.png");
    const w2TextPath = join(dir, "w2.txt");
    const csvPath = join(dir, "lots.csv");
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const addPage = (lines: string[]) => {
      const page = doc.addPage([612, 792]);
      lines.forEach((line, idx) => {
        page.drawText(line, { x: 50, y: 720 - idx * 20, size: 12, font });
      });
    };
    addPage(["Form W-2 Wage and Tax Statement", "1 Wages, tips, other compensation 95000.00", "2 Federal income tax withheld 15000.00"]);
    addPage(["Form 1099-B Proceeds From Broker", "AAA 10 sh 2024-01-10 2025-02-01 100.00 40.00"]);
    writeFileSync(w2PdfPath, await doc.save());
    writeFileSync(brokeragePdfPath, await doc.save());
    writeFileSync(imagePath, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    writeFileSync(w2TextPath, "Form W-2 Wage and Tax Statement\n1 Wages 95000.00\n2 Federal withheld 15000.00\n");
    writeFileSync(csvPath, fidelityCsv);

    const result = await dispatchLocalIngestFiles({ directories: [dir], taxYear: 2025, includeInput: true });
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    expect((payload.parsedCounts as Record<string, number>).capitalLots).toBe(2);
    expect((payload.parsedCounts as Record<string, number>).w2s ?? 0).toBe(0);
    expect((payload.counts as Record<string, number>).w2s ?? 0).toBe(0);
    expect((payload.counts as Record<string, number>).capitalLots).toBe(2);
    const warnings = payload.warnings as Array<{ filename: string; code?: string; message: string }>;
    for (const filename of ["w2.pdf", "brokerage-1099b.pdf", "w2-scan.png", "w2.txt"]) {
      const warning = warnings.find((w) => w.filename === filename);
      expect(warning?.code, filename).toBe("needs_ai_or_manual_review");
      expect(warning?.message, filename).toContain("taxharness_validate");
      expect(warning?.message, filename).toContain("taxharness_calculate");
    }
  });

  it("redacts TINs, emails, caller labels, and unsafe keys from ingest warnings, dry-run warnings, and Zod issues", async () => {
    const dir = tempDir();
    const secretLabel = "Acme Private Holdings";
    const secretTin = "123-45-6789";
    const secretEmail = "taxpayer.secret@example.com";
    const badZipName = `${secretLabel} ${secretTin} ${secretEmail}.zip`;
    const badZipPath = join(dir, badZipName);
    const noteName = `note ${secretLabel} ${secretTin} ${secretEmail}.txt`;
    const notePath = join(dir, noteName);
    const basePath = join(dir, "base.json");
    const invalidBasePath = join(dir, "invalid-base.json");
    const csvPath = join(dir, "lots.csv");

    writeFileSync(badZipPath, new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]));
    writeFileSync(notePath, "unstructured note");
    writeFileSync(csvPath, fidelityCsv);
    writeFileSync(
      basePath,
      JSON.stringify({
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        w2s: [{ id: "w1", owner: "primary", employer: secretLabel, box1WagesCents: 5_000_000, box2FedWithheldCents: 400_000 }],
      }),
    );
    const unsafeKey = `unsafe-key ${secretTin} ${secretEmail}`;
    writeFileSync(
      invalidBasePath,
      JSON.stringify({
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        w2s: [{ id: "w1", owner: "primary", employer: secretLabel, box1WagesCents: 5_000_000, box2FedWithheldCents: 400_000 }],
        stateEstimatedPaymentsCents: { [unsafeKey]: "not-an-integer" },
      }),
    );

    const normal = await dispatchLocalIngestFiles({ paths: [badZipPath, notePath], baseInputPath: basePath, includeInput: false });
    expect(normal.isError).toBeUndefined();
    const normalWarnings = payloadOf(normal).warnings as Array<{ filename: string; message: string }>;
    expect(normalWarnings.length).toBeGreaterThanOrEqual(2);
    for (const warning of normalWarnings) {
      expect(warning.message).not.toContain(secretTin);
      expect(warning.message).not.toContain(secretEmail);
      expect(warning.message).not.toContain(secretLabel);
    }

    const emptyBaseNormal = await dispatchLocalIngestFiles({ paths: [notePath], includeInput: false });
    expect(emptyBaseNormal.isError).toBeUndefined();
    const emptyBaseWarnings = payloadOf(emptyBaseNormal).warnings as Array<{ filename: string; message: string }>;
    expect(emptyBaseWarnings.length).toBeGreaterThanOrEqual(1);
    for (const warning of emptyBaseWarnings) {
      expect(warning.message).not.toContain(secretTin);
      expect(warning.message).not.toContain(secretEmail);
    }

    const dryRun = await dispatchLocalIngestFiles({ paths: [badZipPath, notePath], baseInputPath: basePath, dryRun: true });
    expect(dryRun.isError).toBeUndefined();
    const dryRunWarnings = payloadOf(dryRun).warnings as string[];
    expect(dryRunWarnings.length).toBeGreaterThanOrEqual(2);
    for (const warning of dryRunWarnings) {
      expect(warning).not.toContain(secretTin);
      expect(warning).not.toContain(secretEmail);
      expect(warning).not.toContain(secretLabel);
    }

    const invalid = await dispatchLocalIngestFiles({ paths: [csvPath], baseInputPath: invalidBasePath, includeInput: false });
    expect(invalid.isError).toBe(true);
    const invalidPayload = payloadOf(invalid);
    const issues = invalidPayload.issues as Array<{ path: string; message: string }>;
    expect(issues.length).toBeGreaterThanOrEqual(1);
    for (const issue of issues) {
      expect(issue.path).not.toContain(secretTin);
      expect(issue.path).not.toContain(secretEmail);
      expect(issue.path).not.toContain("unsafe-key");
      expect(issue.message).not.toContain(secretTin);
      expect(issue.message).not.toContain(secretEmail);
      expect(issue.message).not.toContain(secretLabel);
      expect(issue.message).not.toContain("unsafe-key");
    }
    expect(issues.some((issue) => issue.message === "Unrecognized field(s) in input.")).toBe(true);
  });

  it("streams async iterable files sequentially in previewBrokerImport and preserves ZipBudget fail-closed errors in dry-run", async () => {
    const encoder = new TextEncoder();
    const events: string[] = [];
    const secondCsv = [
      "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
      'ACCT-1,"Fund, Gamma",FGAM,000003000,2024-05-01,2025-04-01,$200.00,$120.00,--,Long Term,Yes',
    ].join("\n");
    const secretTin = "987-65-4321";
    const secretEmail = "broker.user@example.com";
    const sanitize = createDiagnosticSanitizer(["Secret Broker Name"]);

    async function* fileStream(): AsyncGenerator<BrokerImportFile> {
      events.push("yield:first");
      yield { name: "first.csv", bytes: encoder.encode(fidelityCsv) };
      events.push("after:first");
      events.push("yield:bad");
      yield { name: `Secret Broker Name ${secretTin} ${secretEmail}.xlsx`, bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]) };
      events.push("after:bad");
      events.push("yield:second");
      yield { name: "second.csv", bytes: encoder.encode(secondCsv) };
      events.push("after:second");
    }

    const preview = await previewBrokerImport(
      fileStream(),
      { taxYear: 2025, filingStatus: "single", state: "NC" },
      (candidate) => calculateReturn(TaxReturnInputSchema.parse(candidate)),
      createZipBudget(10, 1024 * 1024),
      sanitize,
    );

    expect(events).toEqual(["yield:first", "after:first", "yield:bad", "after:bad", "yield:second", "after:second"]);
    expect(preview.files).toEqual(["first.csv", `Secret Broker Name ${secretTin} ${secretEmail}.xlsx`, "second.csv"]);
    expect(preview.newCount).toBe(3);
    expect(preview.warnings.length).toBeGreaterThanOrEqual(1);
    for (const warning of preview.warnings) {
      expect(warning).not.toContain(secretTin);
      expect(warning).not.toContain(secretEmail);
      expect(warning).not.toContain("Secret Broker Name");
    }

    const dir = tempDir();
    const csvPath = join(dir, "valid.csv");
    const oversizedZipPath = join(dir, "oversized.zip");
    writeFileSync(csvPath, fidelityCsv);
    const maxEntries = DOCUMENT_ZIP_LIMITS.maxEntries ?? DEFAULT_ZIP_LIMITS.maxEntries;
    const entries = Array.from({ length: maxEntries + 5 }, (_, index) => ({
      name: `entry-${index}.txt`,
      content: `payload-${index}`,
      method: 0,
    }));
    writeFileSync(oversizedZipPath, makeZip(entries));
    const dryRunBudgetError = await dispatchLocalIngestFiles({ paths: [csvPath, oversizedZipPath], dryRun: true });
    expect(dryRunBudgetError.isError).toBe(true);
    expect(dryRunBudgetError.structuredContent).toBeUndefined();
    expect(payloadOf(dryRunBudgetError).error).toContain("entry count limit");
  });

  it("emits CAPITAL_LOT_LIMIT_MESSAGE and skips after calculation when previewBrokerImport exceeds MAX_CAPITAL_LOTS", async () => {
    const encoder = new TextEncoder();
    const existingLots = Array.from({ length: 3_000 }, (_, i) => ({
      id: `existing-${i}`,
      source: "1099-b" as const,
      broker: "Fidelity",
      accountId: "ACCT-1",
      description: `Existing Fund ${i}`,
      dateAcquired: "2024-01-10",
      dateSold: "2025-02-01",
      proceedsCents: 20_000 + i,
      costBasisCents: 10_000,
      term: "long" as const,
      covered: true,
      reportedOn1099B: true,
    }));
    const buildPreviewCsv = (count: number): string =>
      [
        "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
        ...Array.from(
          { length: count },
          (_, i) => `ACCT-1,"New Fund ${i}",NF${i},000001000,2024-01-10,2025-03-01,$${(100 + i * 0.01).toFixed(2)},$50.00,--,Long Term,Yes`,
        ),
      ].join("\n");

    const expectedBeforeNet = { shortTermCents: 0, longTermCents: 34_498_500 };
    const expectedExactAfterNet = { shortTermCents: 0, longTermCents: 46_497_500 };

    let oversizedCalcCalls = 0;
    const oversizedPreview = await previewBrokerImport(
      [{ name: "oversized.csv", bytes: encoder.encode(buildPreviewCsv(2_500)) }],
      { taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: existingLots },
      (candidate) => {
        oversizedCalcCalls += 1;
        return calculateReturn(TaxReturnInputSchema.parse(candidate));
      },
    );
    expect(oversizedPreview.newCount).toBe(2_500);
    expect(oversizedPreview.before).toEqual(expectedBeforeNet);
    expect(oversizedPreview.after).toBeUndefined();
    expect(oversizedPreview.warnings).toContain(CAPITAL_LOT_LIMIT_MESSAGE);
    expect(oversizedCalcCalls).toBe(1);

    const exactPreview = await previewBrokerImport(
      [{ name: "exact.csv", bytes: encoder.encode(buildPreviewCsv(MAX_CAPITAL_LOTS - 3_000)) }],
      { taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: existingLots },
      (candidate) => calculateReturn(TaxReturnInputSchema.parse(candidate)),
    );
    expect(exactPreview.newCount).toBe(MAX_CAPITAL_LOTS - 3_000);
    expect(exactPreview.before).toEqual(expectedBeforeNet);
    expect(exactPreview.after).toEqual(expectedExactAfterNet);
    expect(exactPreview.warnings).not.toContain(CAPITAL_LOT_LIMIT_MESSAGE);
  });
});

describe("local stdio inputPath and lifted caps", () => {
  it("round-trips inputPath over stdio and advertises inputPath plus taxharness_ingest_files only locally", async () => {
    const dir = tempDir();
    const inputPath = join(dir, "return.json");
    const input: TaxReturnInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 9_500_000, box2FedWithheldCents: 1_500_000 }],
    });
    writeFileSync(inputPath, JSON.stringify(input));
    const expected = calculateReturn(input);

    const directList = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }) as { result: { tools: Array<{ name: string }> } };
    expect(directList.result.tools.map((tool) => tool.name)).not.toContain("taxharness_ingest_files");

    const responses = await runStdio([
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "taxharness_validate", arguments: { inputPath } } }),
      JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "taxharness_calculate", arguments: { inputPath } } }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "taxharness_calculate", arguments: { inputPath: "relative.json" } },
      }),
    ]);
    const tools = (responses[0]!.result as { tools: Array<{ name: string; inputSchema: Record<string, unknown> }> }).tools;
    expect(tools.map((tool) => tool.name)).toContain("taxharness_ingest_files");
    const calcTool = tools.find((tool) => tool.name === "taxharness_calculate")!;
    expect(Object.keys(calcTool.inputSchema.properties as Record<string, unknown>)).toContain("inputPath");
    expect(calcTool.inputSchema.required ?? []).not.toContain("input");

    expect(toolPayload(responses[1]!).ok).toBe(true);
    const calc = toolPayload(responses[2]!);
    expect((calc.federal as Record<string, unknown>).agiCents).toBe(expected.federal.agiCents);
    expect((calc.federal as Record<string, unknown>).totalTaxCents).toBe(expected.federal.totalTaxCents);
    const badPath = responses[3]?.result as McpToolCallResult;
    expect(badPath.isError).toBe(true);
    expect(toolPayload(responses[3]!).error).toContain("absolute");
  });

  it("calculates more than 1,500 lots locally via inputPath while direct dispatch stays strict", async () => {
    const dir = tempDir();
    const inputPath = join(dir, "big.json");
    const lots = Array.from({ length: 2_600 }, (_, index) => ({
      id: `lot-${index}`,
      source: "1099-b" as const,
      broker: "Synthetic Broker",
      description: `Fund ${index}`,
      dateAcquired: "2024-01-15",
      dateSold: "2025-02-01",
      proceedsCents: 20_000,
      costBasisCents: 10_000,
      term: "long" as const,
      covered: true,
      reportedOn1099B: true,
    }));
    const input: TaxReturnInput = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: lots });
    writeFileSync(inputPath, JSON.stringify(input));
    const expected = calculateReturn(input);

    const direct = handleMcpRequest({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "taxharness_calculate", arguments: { input } },
    }) as { result: McpToolCallResult };
    expect(payloadOf(direct.result).error).toContain("complexity");

    const responses = await runStdio([
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "taxharness_calculate", arguments: { inputPath, intent: "large local return" } },
      }),
    ]);
    const calc = toolPayload(responses[0]!);
    expect((calc.federal as Record<string, unknown>).agiCents).toBe(expected.federal.agiCents);
    expect((calc.federal as Record<string, unknown>).totalTaxCents).toBe(expected.federal.totalTaxCents);
  });
});

describe("local server decoupling", () => {
  it("resolves forms by tax year and allows larger local ingest batches only under local limits", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "assets", "forms", "2026"), { recursive: true });
    writeFileSync(join(dir, "assets", "forms", "2026", "f1040.pdf"), "%PDF-");
    expect(resolveLocalFormsDir(dir, 2026)).toBe(join(dir, "assets", "forms", "2026"));
    expect(localTemplatePath(dir, 2026, "f1040")).toBe(join(dir, "assets", "forms", "2026", "f1040.pdf"));
    expect(localTemplatePath(dir, 2026, "ca540", true)).toBe(join(dir, "assets", "forms", "2026", "states", "ca540.pdf"));

    const atCap = Array.from(
      { length: ingestLimitsFor().maxFiles },
      (_, index) => new File(["x"], `lots-${index}.csv`, { type: "text/csv" }),
    );
    const overCap = [...atCap, new File(["x"], "lots-over.csv", { type: "text/csv" })];
    expect(checkIngestFiles(atCap)).toBeNull();
    expect(checkIngestFiles(overCap)?.status).toBe(413);
  });
});
