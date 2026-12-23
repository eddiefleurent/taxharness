import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { gzipSync } from "node:zlib";

export const JS_BUDGET_BYTES = 150_000;
export const CSS_BUDGET_BYTES = 20_000;
export const MAIN_JS_BUDGET_BYTES = 100_000;
export const MAIN_CSS_BUDGET_BYTES = 10_000;
export const DYNAMIC_CHUNK_BUDGET_BYTES = 500_000;
export const DYNAMIC_CHUNK_GZIP_BUDGET_BYTES = 200_000;
export const WORKSPACE_CHUNK_RAW_BUDGET_BYTES = 1_190_000;
export const WORKSPACE_CHUNK_GZIP_BUDGET_BYTES = 355_000;
export const DYNAMIC_TOTAL_JS_BUDGET_BYTES = 1_650_000;

export interface ChunkBudgetTier {
  name: string;
  pattern: RegExp;
  maxRawBytes: number;
  maxGzipBytes: number;
}

export const CHUNK_BUDGET_TIERS: readonly ChunkBudgetTier[] = [
  {
    name: "workspace",
    pattern: /^Workspace-[^/]+\.js$/,
    maxRawBytes: WORKSPACE_CHUNK_RAW_BUDGET_BYTES,
    maxGzipBytes: WORKSPACE_CHUNK_GZIP_BUDGET_BYTES,
  },
  { name: "pdf-worker", pattern: /^pdf\.worker\.min-[^/]+\.mjs$/, maxRawBytes: 1_350_000, maxGzipBytes: 400_000 },
  { name: "pdfjs", pattern: /^dist-[^/]+\.js$/, maxRawBytes: 1_050_000, maxGzipBytes: 300_000 },
  { name: "pdf-lib", pattern: /^es-[^/]+\.js$/, maxRawBytes: 550_000, maxGzipBytes: 225_000 },
];

export type RouteBudgetClass = "main";

export interface RouteBudgetSpec {
  routeClass: RouteBudgetClass;
  jsBudgetBytes: number;
  cssBudgetBytes: number;
}

export interface EntryBudgetResult {
  label: string;
  routeClass: RouteBudgetClass;
  jsBytes: number;
  cssBytes: number;
  jsBudgetBytes: number;
  cssBudgetBytes: number;
  ok: boolean;
}

export function classifyRouteBudget(label: string): RouteBudgetSpec {
  const normalized = label.replaceAll("\\", "/");
  if (normalized === "index.html") {
    return { routeClass: "main", jsBudgetBytes: MAIN_JS_BUDGET_BYTES, cssBudgetBytes: MAIN_CSS_BUDGET_BYTES };
  }
  return { routeClass: "main", jsBudgetBytes: JS_BUDGET_BYTES, cssBudgetBytes: CSS_BUDGET_BYTES };
}

export interface DynamicChunkBudgetResult {
  label: string;
  tier: string;
  rawBytes: number;
  jsBytes: number;
  maxRawBytes: number;
  maxGzipBytes: number;
  ok: boolean;
}

export function resolveChunkBudgetTier(fileName: string): { name: string; maxRawBytes: number; maxGzipBytes: number } {
  for (const tier of CHUNK_BUDGET_TIERS) {
    if (tier.pattern.test(fileName)) {
      return { name: tier.name, maxRawBytes: tier.maxRawBytes, maxGzipBytes: tier.maxGzipBytes };
    }
  }
  return { name: "default", maxRawBytes: DYNAMIC_CHUNK_BUDGET_BYTES, maxGzipBytes: DYNAMIC_CHUNK_GZIP_BUDGET_BYTES };
}

function captureAll(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

function collectHtmlEntries(dir: string): string[] {
  const entries: string[] = [];
  function walk(current: string): void {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === "index.html") entries.push(full);
    }
  }
  walk(dir);
  return entries.sort();
}

export function checkBundleBudget(distDir = "dist"): {
  ok: boolean;
  results: EntryBudgetResult[];
  dynamicChunks: DynamicChunkBudgetResult[];
  emittedAssets: DynamicChunkBudgetResult[];
  dynamicTotalJsBytes: number;
} {
  if (!existsSync(distDir)) {
    console.error(`::error::dist directory not found at ${distDir}; run \`make build\` first`);
    return { ok: false, results: [], dynamicChunks: [], emittedAssets: [], dynamicTotalJsBytes: 0 };
  }

  const entries = collectHtmlEntries(distDir);
  if (entries.length === 0) {
    console.error("::error::no dist/**/index.html entrypoints found");
    return { ok: false, results: [], dynamicChunks: [], emittedAssets: [], dynamicTotalJsBytes: 0 };
  }

  let ok = true;
  const results: EntryBudgetResult[] = [];
  const coldEntryJsFiles = new Set<string>();
  for (const file of entries) {
    const html = readFileSync(file, "utf8");
    const jsFiles = new Set([
      ...captureAll(html, /<script[^>]+src="(\/assets\/[^"]+\.m?js)"/g),
      ...captureAll(html, /<link[^>]+rel="modulepreload"[^>]+href="(\/assets\/[^"]+\.m?js)"/g),
    ]);
    for (const assetPath of jsFiles) coldEntryJsFiles.add(assetPath);
    const cssFiles = new Set(captureAll(html, /<link[^>]+rel="stylesheet"[^>]+href="(\/assets\/[^"]+\.css)"/g));
    const jsBytes = [...jsFiles].reduce((sum, assetPath) => sum + gzipSync(readFileSync(join(distDir, assetPath)), { level: 9 }).length, 0);
    const cssBytes = [...cssFiles].reduce(
      (sum, assetPath) => sum + gzipSync(readFileSync(join(distDir, assetPath)), { level: 9 }).length,
      0,
    );
    const label = relative(distDir, file);
    const { routeClass, jsBudgetBytes, cssBudgetBytes } = classifyRouteBudget(label);
    const jsOk = jsBudgetBytes === 0 ? jsBytes === 0 : jsBytes < jsBudgetBytes;
    const cssOk = cssBytes > 0 && cssBytes < cssBudgetBytes;
    const entryOk = jsOk && cssOk;
    const jsLimitText = jsBudgetBytes === 0 ? "== 0" : `< ${jsBudgetBytes}`;
    console.log(`${label} [${routeClass}]: JS=${jsBytes} B (${jsLimitText}), CSS=${cssBytes} B (< ${cssBudgetBytes})`);
    if (!entryOk) {
      console.error(
        `::error::${label} [${routeClass}] exceeded cold-entry budget (JS=${jsBytes} vs ${jsLimitText}, CSS=${cssBytes} vs < ${cssBudgetBytes})`,
      );
      ok = false;
    }
    results.push({ label, routeClass, jsBytes, cssBytes, jsBudgetBytes, cssBudgetBytes, ok: entryOk });
  }

  const emittedAssets: DynamicChunkBudgetResult[] = [];
  const dynamicChunks: DynamicChunkBudgetResult[] = [];
  let dynamicTotalJsBytes = 0;
  const assetsDir = join(distDir, "assets");
  if (existsSync(assetsDir)) {
    const assetScriptFiles = readdirSync(assetsDir)
      .filter((name) => name.endsWith(".js") || name.endsWith(".mjs"))
      .sort();
    for (const name of assetScriptFiles) {
      const assetPath = `/assets/${name}`;
      const contents = readFileSync(join(assetsDir, name));
      const rawBytes = contents.length;
      const jsBytes = gzipSync(contents, { level: 9 }).length;
      const tier = resolveChunkBudgetTier(name);
      const chunkOk = rawBytes < tier.maxRawBytes && jsBytes < tier.maxGzipBytes;
      if (!chunkOk) {
        console.error(
          `::error::assets/${name} [${tier.name}] exceeded chunk budget (raw=${rawBytes} B / ${tier.maxRawBytes} B, gzip=${jsBytes} B / ${tier.maxGzipBytes} B)`,
        );
        ok = false;
      }
      const record: DynamicChunkBudgetResult = {
        label: `assets/${name}`,
        tier: tier.name,
        rawBytes,
        jsBytes,
        maxRawBytes: tier.maxRawBytes,
        maxGzipBytes: tier.maxGzipBytes,
        ok: chunkOk,
      };
      emittedAssets.push(record);
      if (!coldEntryJsFiles.has(assetPath)) {
        dynamicTotalJsBytes += jsBytes;
        dynamicChunks.push(record);
      }
    }
    const maxRawChunk = emittedAssets.reduce<DynamicChunkBudgetResult | null>(
      (largest, chunk) => (largest === null || chunk.rawBytes > largest.rawBytes ? chunk : largest),
      null,
    );
    const maxGzipChunk = dynamicChunks.reduce<DynamicChunkBudgetResult | null>(
      (largest, chunk) => (largest === null || chunk.jsBytes > largest.jsBytes ? chunk : largest),
      null,
    );
    const totalOk = dynamicTotalJsBytes < DYNAMIC_TOTAL_JS_BUDGET_BYTES;
    console.log(
      `dynamic chunks (${dynamicChunks.length}, audited ${emittedAssets.length} JS/MJS assets): total JS=${dynamicTotalJsBytes} B (< ${DYNAMIC_TOTAL_JS_BUDGET_BYTES}), largest raw=${maxRawChunk?.label ?? "none"} (${maxRawChunk?.rawBytes ?? 0} B < ${maxRawChunk?.maxRawBytes ?? DYNAMIC_CHUNK_BUDGET_BYTES} [${maxRawChunk?.tier ?? "default"}]), largest gzip=${maxGzipChunk?.label ?? "none"} (${maxGzipChunk?.jsBytes ?? 0} B < ${maxGzipChunk?.maxGzipBytes ?? DYNAMIC_CHUNK_GZIP_BUDGET_BYTES} [${maxGzipChunk?.tier ?? "default"}])`,
    );
    if (!totalOk) {
      console.error(`::error::dynamic JS/MJS total exceeded budget (${dynamicTotalJsBytes} B >= ${DYNAMIC_TOTAL_JS_BUDGET_BYTES} B)`);
      ok = false;
    }
  }

  return { ok, results, dynamicChunks, emittedAssets, dynamicTotalJsBytes };
}

if (import.meta.main) {
  const distDir = process.argv[2] ?? "dist";
  const { ok } = checkBundleBudget(distDir);
  if (!ok) process.exit(1);
}
