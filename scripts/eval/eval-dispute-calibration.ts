#!/usr/bin/env bun
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { ExtractorConfig, NormalizedPage } from "../../src/ai/index.js";
import { ingestDocuments, type PageAuditRecord } from "../../src/pipeline/index.js";
import { checkCrossfootTraces, crossfootFixtures } from "./dispute-calibration-crossfoot.js";
import { assertSyntheticCalibration, buildSyntheticFixtures } from "./dispute-calibration-fixtures.js";
import {
  type CalibrationReport,
  computeCalibration,
  formatCalibrationTable,
  type GroundTruthLabel,
  isRecord,
  type PageTraceRecord,
  parseJsonl,
} from "./dispute-calibration-lib.js";

import { labelSchema, traceSchema } from "./dispute-calibration-schema.js";
export interface LiveCalibrationOptions {
  inputsDir: string;
  labels: readonly GroundTruthLabel[];
  env?: Record<string, string | undefined>;
}

export function runOfflineSmoke(): CalibrationReport {
  const fixtures = buildSyntheticFixtures();
  const report = computeCalibration(fixtures.traces, fixtures.labels, "offline");
  assertSyntheticCalibration(report, fixtures);
  const broker = crossfootFixtures();
  checkCrossfootTraces(broker.traces, broker.labels);
  return computeCalibration([...fixtures.traces, ...broker.traces], [...fixtures.labels, ...broker.labels]);
}

export function runReplayTexts(tracesText: string, labelsText: string): CalibrationReport {
  const traces = parseJsonl(tracesText, traceSchema.parse);
  const labels = parseJsonl(labelsText, labelSchema.parse);
  return computeCalibration(traces, labels, "replay");
}

export async function runReplay(tracesPath: string, labelsPath: string): Promise<CalibrationReport> {
  const [tracesText, labelsText] = await Promise.all([readFile(tracesPath, "utf8"), readFile(labelsPath, "utf8")]);
  return runReplayTexts(tracesText, labelsText);
}

function recordsExtractedForPage(audit: PageAuditRecord, uploadIndex: number, recordSources: Record<string, unknown>): number {
  let count = 0;
  for (const byIndex of Object.values(recordSources)) {
    if (!isRecord(byIndex)) continue;
    for (const source of Object.values(byIndex)) {
      if (isRecord(source) && source.uploadIndex === uploadIndex && source.physicalPage === audit.pageIndex + 1) count += 1;
    }
  }
  return count > 0 ? count : audit.recordsExtracted;
}

function pageFinalRecords(
  audit: PageAuditRecord,
  uploadIndex: number,
  recordSources: Record<string, unknown>,
  taxInput: Record<string, unknown>,
): Record<string, unknown> {
  const pageRecords: Record<string, unknown> = {};
  for (const [collectionKey, byIndex] of Object.entries(recordSources)) {
    if (!isRecord(byIndex)) continue;
    const sourceArray = taxInput[collectionKey];
    if (!Array.isArray(sourceArray)) continue;
    const matched: unknown[] = [];
    for (const [idxStr, source] of Object.entries(byIndex)) {
      if (!isRecord(source) || source.uploadIndex !== uploadIndex || source.physicalPage !== audit.pageIndex + 1) continue;
      const idx = Number(idxStr);
      if (Number.isInteger(idx) && idx >= 0 && idx < sourceArray.length) matched.push(sourceArray[idx]);
    }
    if (matched.length > 0) pageRecords[collectionKey] = matched;
  }
  return pageRecords;
}

export function tracesFromIngestAudit(
  audit: readonly PageAuditRecord[],
  recordSources: Record<string, unknown>,
  uploadIndex: number,
  taxInput: Record<string, unknown>,
  nativePages?: ReadonlyMap<string, NormalizedPage>,
): PageTraceRecord[] {
  return audit.map((entry) => {
    const pageId = `${entry.filename}#${entry.pageIndex + 1}`;
    const nativePage = nativePages?.get(pageId);
    return {
      pageId,
      filename: entry.filename,
      pageIndex: entry.pageIndex,
      pageNumber: entry.pageIndex + 1,
      escalated: entry.escalated,
      disputeKeys: entry.disputeKeys ?? [],
      telemetry: entry.telemetry ?? [],
      totalCostUsd: entry.totalCostUsd,
      recordsExtracted: recordsExtractedForPage(entry, uploadIndex, recordSources),
      finalPage: nativePage ? { ...nativePage } : pageFinalRecords(entry, uploadIndex, recordSources, taxInput),
      audit: { ...entry },
    };
  });
}

export async function runLiveCalibration(options: LiveCalibrationOptions): Promise<CalibrationReport> {
  const env = options.env ?? process.env;
  const apiKey = env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("Live mode requires OPENROUTER_API_KEY");
  }
  const config: ExtractorConfig = { apiKey, timeoutMs: 90_000 };
  const names = (await readdir(options.inputsDir)).filter((name) => name.toLowerCase().endsWith(".pdf")).sort();
  if (names.length === 0) throw new Error(`Live mode found no PDF inputs in ${options.inputsDir}`);
  const traces: PageTraceRecord[] = [];
  for (let index = 0; index < names.length; index++) {
    const filename = names[index];
    if (filename === undefined) continue;
    const content = new Uint8Array(await readFile(join(options.inputsDir, filename)));
    const nativePages = new Map<string, NormalizedPage>();
    const ingested = await ingestDocuments(
      [{ filename, mimeType: "application/pdf", content, uploadIndex: index }],
      "dispute-calibration-live",
      2025,
      {
        decisionsConfig: config,
        extractorConfig: config,
        filingStatus: "single",
        state: "NC",
        onNativePage: ({ filename: pageFilename, pageIndex, nativePage }) => {
          nativePages.set(`${pageFilename}#${pageIndex + 1}`, nativePage);
        },
      },
    );
    traces.push(...tracesFromIngestAudit(ingested.audit, { ...ingested.recordSources }, index, { ...ingested.taxInput }, nativePages));
  }
  return computeCalibration(traces, options.labels, "live");
}

async function writeJsonIfRequested(report: CalibrationReport, jsonPath: string | undefined): Promise<void> {
  if (jsonPath) await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

export async function runCalibrationCommand(values: {
  mode?: string;
  traces?: string;
  labels?: string;
  inputs?: string;
  json?: string;
}): Promise<CalibrationReport> {
  const mode = values.mode?.trim().toLowerCase();
  if (mode === "live" || (!mode && values.inputs)) {
    if (!values.inputs) throw new Error("Live mode requires --inputs <dir>");
    if (!values.labels) throw new Error("Live mode requires --labels <path.jsonl>");
    const labels = parseJsonl(await readFile(values.labels, "utf8"), labelSchema.parse);
    const report = await runLiveCalibration({ inputsDir: values.inputs, labels });
    await writeJsonIfRequested(report, values.json);
    return report;
  }
  if (mode === "replay" || (!mode && values.traces)) {
    if (!values.traces) throw new Error("Replay mode requires --traces <path.jsonl>");
    if (!values.labels) throw new Error("Replay mode requires --labels <path.jsonl>");
    const report = await runReplay(values.traces, values.labels);
    await writeJsonIfRequested(report, values.json);
    return report;
  }
  if (mode && mode !== "offline" && mode !== "smoke") throw new Error(`unknown dispute-calibration mode ${mode}`);
  const report = runOfflineSmoke();
  await writeJsonIfRequested(report, values.json);
  return report;
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      mode: { type: "string" },
      traces: { type: "string" },
      labels: { type: "string" },
      inputs: { type: "string" },
      json: { type: "string" },
    },
  });
  try {
    const report = await runCalibrationCommand({
      ...(values.mode ? { mode: values.mode } : {}),
      ...(values.traces ? { traces: values.traces } : {}),
      ...(values.labels ? { labels: values.labels } : {}),
      ...(values.inputs ? { inputs: values.inputs } : {}),
      ...(values.json ? { json: values.json } : {}),
    });
    console.log(`dispute-calibration eval (${report.mode}, overall USD ${report.overall.totalCostUsd.toFixed(6)}):`);
    console.log(formatCalibrationTable(report));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
