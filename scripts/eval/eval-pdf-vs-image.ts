#!/usr/bin/env bun
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import {
  buildExtractUserPrompt,
  buildNativeExtractorRequestBody,
  type ExtractorConfig,
  NATIVE_PDF_EXTRACT_SYSTEM_PROMPT,
  type NormalizedPage,
  parseNativeTranscription,
  resolveNativePdfModels,
  transcribe,
} from "../../src/ai/index.js";
import { stubRequest } from "./pdf-stub-request.js";

export type InputFormat = "pdf" | "jpeg";
export interface EvalTarget {
  model: string;
  format: InputFormat;
}
export interface EvalRow {
  model: string;
  format: InputFormat;
  matched: number;
  total: number;
  accuracyPct: number;
  mismatches: string[];
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  costReported: boolean;
  latencyMs: number;
  ok: boolean;
  errors: string[];
}
export interface EvalSummary {
  mode: "offline" | "live";
  rows: EvalRow[];
  totalCostUsd: number;
}

const STUB_GATEWAY = "https://openrouter.ai";
const ENVELOPE = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" } as const;

const EXPECTED_WIRE = [
  {
    ...ENVELOPE,
    formTypes: ["W-2"],
    w2s: [
      {
        payerOrEmployerName: "Synthetic Meridian Corp",
        employeeName: "Alex Synthetic",
        copyLabel: "Copy B",
        box1Wages: "84250.50",
        box2FedWithheld: "11420.75",
        box3SsWages: "84250.50",
        box4SsWithheld: "5223.53",
        box5MedicareWages: "84250.50",
        box6MedicareWithheld: "1221.63",
        box12: [{ code: "D", amount: "12500.00" }],
        states: [{ box15State: "CA", box16StateWages: "84250.50", box17StateWithheld: "4110.25" }],
      },
    ],
  },
  {
    ...ENVELOPE,
    formTypes: ["1099-INT"],
    form1099Ints: [
      {
        payerOrEmployerName: "Synthetic Pacific Bank",
        recipientName: "Alex Synthetic",
        accountLast4: "4821",
        box1Interest: "2345.67",
        box3UsTreasuryInterest: "412.30",
        box4FedWithheld: "150.00",
        box8TaxExemptInterest: "88.90",
      },
    ],
  },
] as const;

const W2_BOXES: readonly [number, number, number, string, string][] = [
  [40, 665, 260, "c Employer's name", "Synthetic Meridian Corp"],
  [310, 665, 260, "e Employee's name", "Alex Synthetic"],
  [40, 595, 260, "1 Wages, tips, other compensation", "$84,250.50"],
  [310, 595, 260, "2 Federal income tax withheld", "$11,420.75"],
  [40, 525, 260, "3 Social security wages", "$84,250.50"],
  [310, 525, 260, "4 Social security tax withheld", "$5,223.53"],
  [40, 455, 260, "5 Medicare wages and tips", "$84,250.50"],
  [310, 455, 260, "6 Medicare tax withheld", "$1,221.63"],
  [40, 385, 260, "12a See instructions for box 12", "D   $12,500.00"],
  [40, 315, 110, "15 State", "CA"],
  [160, 315, 200, "16 State wages, tips, etc.", "$84,250.50"],
  [370, 315, 200, "17 State income tax", "$4,110.25"],
];

const INT_BOXES: readonly [number, number, number, string, string][] = [
  [40, 665, 260, "PAYER'S name", "Synthetic Pacific Bank"],
  [310, 665, 260, "RECIPIENT'S name", "Alex Synthetic"],
  [40, 595, 260, "Account number", "XXXX-4821"],
  [310, 595, 260, "1 Interest income", "$2,345.67"],
  [40, 525, 260, "3 Interest on U.S. Savings Bonds and Treasury obligations", "$412.30"],
  [310, 525, 260, "4 Federal income tax withheld", "$150.00"],
  [40, 455, 260, "8 Tax-exempt interest", "$88.90"],
];

export function buildImageExtractorRequestBody(imageUrl: string, prompt: string, model: string): Record<string, unknown> {
  return {
    model,
    temperature: 0,
    max_tokens: 8192,
    messages: [
      { role: "system", content: NATIVE_PDF_EXTRACT_SYSTEM_PROMPT },
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "image_url", image_url: { url: imageUrl } },
        ],
      },
    ],
    response_format: { type: "json_object" },
    provider: { zdr: true },
  };
}

export async function buildSyntheticFixturePdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const [font, bold] = await Promise.all([pdf.embedFont(StandardFonts.Helvetica), pdf.embedFont(StandardFonts.HelveticaBold)]);
  const black = rgb(0, 0, 0);
  const border = rgb(0.25, 0.25, 0.25);
  const renderPage = (title: string, boxes: readonly [number, number, number, string, string][]) => {
    const page = pdf.addPage([612, 792]);
    page.drawText(title, { x: 40, y: 740, size: 11, font: bold, color: black });
    for (const [x, y, w, label, value] of boxes) {
      page.drawRectangle({ x, y, width: w, height: 55, borderColor: border, borderWidth: 1 });
      page.drawText(label, { x: x + 6, y: y + 41, size: 8, font, color: black });
      page.drawText(value, { x: x + 6, y: y + 10, size: 12, font: bold, color: black });
    }
  };
  renderPage("2025 Form W-2  Wage and Tax Statement  (Copy B - To Be Filed With Employee's FEDERAL Tax Return)", W2_BOXES);
  renderPage("2025 Form 1099-INT  Interest Income  (Copy B - For Recipient)", INT_BOXES);
  return pdf.save();
}

async function splitPdfPages(pdfBytes: Uint8Array): Promise<string[]> {
  const source = await PDFDocument.load(pdfBytes);
  const urls: string[] = [];
  for (let i = 0; i < source.getPageCount(); i++) {
    const single = await PDFDocument.create();
    for (const copied of await single.copyPages(source, [i])) single.addPage(copied);
    urls.push(`data:application/pdf;base64,${Buffer.from(await single.save()).toString("base64")}`);
  }
  return urls;
}

function renderPdfToJpegs(pdfBytes: Uint8Array, live: boolean): string[] {
  if (!live) {
    return [0, 1].map((index) => {
      const marker = new Uint8Array([0xff, 0xd8, 0xff, 0xfe, 0x00, 0x03, index, 0xff, 0xd9]);
      return `data:image/jpeg;base64,${Buffer.from(marker).toString("base64")}`;
    });
  }
  const dir = mkdtempSync(join(tmpdir(), "taxharness-eval-jpeg-"));
  try {
    const pdfPath = join(dir, "fixture.pdf");
    writeFileSync(pdfPath, pdfBytes);
    execFileSync("pdftoppm", ["-jpeg", "-r", "150", pdfPath, join(dir, "page")], { stdio: "pipe" });
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".jpg"))
      .sort();
    if (files.length !== 2) throw new Error(`Expected 2 rendered JPEG pages, got ${files.length}`);
    return files.map((file) => `data:image/jpeg;base64,${readFileSync(join(dir, file)).toString("base64")}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function gradeExtractedPages(pages: readonly (NormalizedPage | undefined)[]) {
  const [w2Page, intPage] = pages;
  const w2 = w2Page?.w2s?.[0];
  const box12D = w2?.box12?.find((entry) => entry.code.toUpperCase() === "D");
  const w2State = w2?.states?.[0];
  const formInt = intPage?.form1099Ints?.[0];
  const checks: [string, unknown, unknown][] = [
    ["w2.taxYear", w2Page?.taxYear, 2025],
    ["w2.box1WagesCents", w2?.box1WagesCents, 8_425_050],
    ["w2.box2FedWithheldCents", w2?.box2FedWithheldCents, 1_142_075],
    ["w2.box3SsWagesCents", w2?.box3SsWagesCents, 8_425_050],
    ["w2.box4SsWithheldCents", w2?.box4SsWithheldCents, 522_353],
    ["w2.box5MedicareWagesCents", w2?.box5MedicareWagesCents, 8_425_050],
    ["w2.box6MedicareWithheldCents", w2?.box6MedicareWithheldCents, 122_163],
    ["w2.box12D", box12D?.amountCents, 1_250_000],
    ["w2.state", w2State?.box15State, "CA"],
    ["w2.box16StateWagesCents", w2State?.box16StateWagesCents, 8_425_050],
    ["w2.box17StateWithheldCents", w2State?.box17StateWithheldCents, 411_025],
    ["1099int.taxYear", intPage?.taxYear, 2025],
    ["1099int.box1InterestCents", formInt?.box1InterestCents, 234_567],
    ["1099int.box3UsTreasuryInterestCents", formInt?.box3UsTreasuryInterestCents, 41_230],
    ["1099int.box4FedWithheldCents", formInt?.box4FedWithheldCents, 15_000],
    ["1099int.box8TaxExemptInterestCents", formInt?.box8TaxExemptInterestCents, 8_890],
  ];
  const mismatches = checks
    .filter(([, actual, expected]) => actual !== expected)
    .map(([label, actual, expected]) => `${label} (${String(actual)} !== ${String(expected)})`);
  return { matched: checks.length - mismatches.length, total: checks.length, mismatches };
}

function createStubFetch(expectedPdfUrls: readonly string[], expectedJpegUrls: readonly string[]): typeof fetch {
  return async (url, options) => {
    if (String(url) !== `${STUB_GATEWAY}/api/v1/chat/completions`) throw new Error(`Unexpected endpoint: ${String(url)}`);
    const body = stubRequest.parse(JSON.parse(String(options?.body)));
    if (body.provider?.zdr !== true) throw new Error("Request must set provider.zdr = true");
    const attachment = body.messages[1]?.content?.[1];
    let pageIndex = -1;
    let promptTokens = 0;
    if (attachment?.type === "file") {
      const fileData = attachment.file?.file_data ?? "";
      if (!fileData.startsWith("data:application/pdf;base64,")) throw new Error("Invalid PDF data URL");
      if (body.plugins?.[0]?.pdf?.engine !== "native") throw new Error("PDF request missing native file-parser plugin");
      pageIndex = expectedPdfUrls.indexOf(fileData);
      promptTokens = 2100;
    } else if (attachment?.type === "image_url") {
      const imageUrl = attachment.image_url?.url ?? "";
      if (!imageUrl.startsWith("data:image/jpeg;base64,")) throw new Error("Invalid JPEG data URL");
      if (body.plugins !== undefined) throw new Error("JPEG request must not include file-parser plugin");
      pageIndex = expectedJpegUrls.indexOf(imageUrl);
      promptTokens = 1650;
    } else throw new Error(`Unexpected attachment type: ${String(attachment?.type)}`);
    const wire = EXPECTED_WIRE[pageIndex];
    if (!wire) throw new Error(`Unknown synthetic page index ${pageIndex}`);
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(wire) } }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 180, cost: 0 },
    });
  };
}

export function defaultTargets(live: boolean): EvalTarget[] {
  const models = resolveNativePdfModels();
  const base: EvalTarget[] = [
    { model: models.extractorA, format: "pdf" },
    { model: models.extractorA, format: "jpeg" },
  ];
  if (live) base.push({ model: models.extractorB, format: "pdf" }, { model: models.extractorB, format: "jpeg" });
  base.push({ model: "deepseek/deepseek-v4.1-flash-1017", format: "jpeg" });
  return base;
}

export async function runPdfVsImageEval(
  options: { live?: boolean; targets?: readonly EvalTarget[]; env?: Record<string, string | undefined> } = {},
): Promise<EvalSummary> {
  const live = Boolean(options.live);
  const env = options.env ?? process.env;
  const pdfBytes = await buildSyntheticFixturePdf();
  const pdfUrls = await splitPdfPages(pdfBytes);
  const jpegUrls = renderPdfToJpegs(pdfBytes, live);
  const targets = options.targets ?? defaultTargets(live);
  const apiKey = env.OPENROUTER_API_KEY?.trim();
  if (live && !apiKey) {
    throw new Error("Live mode requires OPENROUTER_API_KEY");
  }
  const config: ExtractorConfig = live
    ? { apiKey: apiKey ?? "", timeoutMs: 90_000 }
    : { apiKey: "stub", fetchImpl: createStubFetch(pdfUrls, jpegUrls) };

  const rows: EvalRow[] = [];
  let totalCostUsd = 0;
  for (const target of targets) {
    const pages: (NormalizedPage | undefined)[] = [];
    const errors: string[] = [];
    let [promptTokens, completionTokens, costUsd, latencyMs] = [0, 0, 0, 0];
    let costReported = true;
    for (let i = 0; i < 2; i++) {
      const prompt = buildExtractUserPrompt({ taxYear: 2025, pageNumber: i + 1, totalPages: 2 });
      const body =
        target.format === "pdf"
          ? buildNativeExtractorRequestBody(pdfUrls[i] ?? "", prompt, target.model)
          : buildImageExtractorRequestBody(jpegUrls[i] ?? "", prompt, target.model);
      const call = await transcribe(body, target.model, "extract_a", config, parseNativeTranscription);
      pages.push(call.result?.page);
      promptTokens += call.telemetry.promptTokens ?? 0;
      completionTokens += call.telemetry.completionTokens ?? 0;
      costUsd += call.telemetry.estimatedCostUsd;
      costReported &&= call.telemetry.costReported;
      latencyMs += call.telemetry.latencyMs;
      if (!call.telemetry.ok) errors.push(`p${i + 1}:${call.telemetry.error ?? "error"}`);
    }
    const graded = gradeExtractedPages(pages);
    totalCostUsd += costUsd;
    rows.push({
      ...target,
      ...graded,
      accuracyPct: (100 * graded.matched) / graded.total,
      promptTokens,
      completionTokens,
      costUsd,
      costReported,
      latencyMs,
      ok: errors.length === 0,
      errors,
    });
  }
  return { mode: live ? "live" : "offline", rows, totalCostUsd };
}

function formatTable(summary: EvalSummary): string {
  const header = "| Model | Format | Exact Match | Prompt Tok | Compl Tok | Cost (USD) | Latency (ms) | Status |";
  const sep = "| --- | --- | --- | --- | --- | --- | --- | --- |";
  const lines = summary.rows.map((row) => {
    const status = row.ok ? (row.mismatches.length === 0 ? "PASS" : `DIFF(${row.mismatches.length})`) : `ERR(${row.errors.join(",")})`;
    const costTag = row.costReported ? `$${row.costUsd.toFixed(6)}` : `~$${row.costUsd.toFixed(6)}`;
    return `| ${row.model} | ${row.format} | ${row.matched}/${row.total} (${row.accuracyPct.toFixed(1)}%) | ${row.promptTokens} | ${row.completionTokens} | ${costTag} | ${Math.round(row.latencyMs)} | ${status} |`;
  });
  return [header, sep, ...lines].join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { live: { type: "boolean" }, json: { type: "boolean" } } });
  const live = Boolean(values.live);
  try {
    const summary = await runPdfVsImageEval({ live });
    if (values.json) console.log(JSON.stringify(summary, null, 2));
    else {
      console.log(`pdf-vs-image eval (${summary.mode}, total USD ${summary.totalCostUsd.toFixed(6)}):`);
      console.log(formatTable(summary));
      for (const row of summary.rows) {
        if (row.mismatches.length > 0) console.log(`  ${row.model} [${row.format}] mismatches: ${row.mismatches.join("; ")}`);
      }
    }
    if (!live && summary.rows.some((row) => !row.ok || row.matched !== row.total)) process.exit(1);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
