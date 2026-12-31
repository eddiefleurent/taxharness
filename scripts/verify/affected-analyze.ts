import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { type ModuleFacts, moduleTokenHits, parseModule, type TokenHit } from "./affected-parse.js";
import { analyzeSlices, type ModuleSlices, primeSlices } from "./affected-slice.js";

export const CODE_FILE = /\.(?:[cm]?[jt]sx?)$/;
export const TEST_FILE = /^tests\/.+\.test\.tsx?$/;
export const REPO_TOOLING = /^scripts\/(?:lint|verify)\//;
export const MIN_PARALLEL_FILES = 64;

export interface FileAnalysis {
  source: string;
  facts: ModuleFacts;
  slices?: ModuleSlices | null;
  hits?: TokenHit[];
}

export interface AnalysisRequest {
  root: string;
  files: string[];
  topNames: string[];
}

export function readAnalysis(root: string, file: string): FileAnalysis {
  const source = readFileSync(path.join(root, file), "utf8");
  return { source, facts: parseModule(source) };
}

export function slicesFor(analysis: FileAnalysis): ModuleSlices | null {
  const imported = new Set(analysis.facts.imports.flatMap((use) => use.bindings.map((binding) => binding.local)));
  return analyzeSlices(analysis.source, imported);
}

export function hitsFor(analysis: FileAnalysis, file: string, topNames: ReadonlySet<string>): TokenHit[] {
  return moduleTokenHits(analysis.source, analysis.facts, topNames, REPO_TOOLING.test(file));
}

export function analyzeEagerly(request: AnalysisRequest): Array<[string, FileAnalysis]> {
  const topNames = new Set(request.topNames);
  return request.files.map((file) => {
    const analysis = readAnalysis(request.root, file);
    const slices = slicesFor(analysis);
    return [file, { source: "", facts: analysis.facts, slices: slices && primeSlices(slices), hits: hitsFor(analysis, file, topNames) }];
  });
}

function runWorker(request: AnalysisRequest): Promise<Array<[string, FileAnalysis]>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./affected-worker.ts", import.meta.url), { workerData: request });
    worker.once("message", (message: Array<[string, FileAnalysis]>) => {
      void worker.terminate().then(() => resolve(message), reject);
    });
    worker.once("error", reject);
  });
}

export async function analyzeInParallel(
  root: string,
  files: readonly string[],
  topNames: ReadonlySet<string>,
): Promise<Map<string, FileAnalysis>> {
  const lanes = Math.min(6, os.availableParallelism() - 1, files.length);
  if (lanes <= 1 || files.length < MIN_PARALLEL_FILES) {
    return new Map(analyzeEagerly({ root, files: [...files], topNames: [...topNames] }));
  }
  const buckets = Array.from({ length: lanes }, (_, lane) => files.filter((_, index) => index % lanes === lane));
  const results = await Promise.all(buckets.map((bucket) => runWorker({ root, files: bucket, topNames: [...topNames] })));
  return new Map(results.flat());
}
