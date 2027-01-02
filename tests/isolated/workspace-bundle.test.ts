import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import type { Plugin, PluginOption } from "vite";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  checkBundleBudget,
  DYNAMIC_CHUNK_BUDGET_BYTES,
  WORKSPACE_CHUNK_GZIP_BUDGET_BYTES,
  WORKSPACE_CHUNK_RAW_BUDGET_BYTES,
} from "../../scripts/verify/check-bundle-budget.js";
import { CALCULATED_STATES } from "../../src/tax/states/registry.js";
import viteConfig from "../../vite.config.js";

const ROOT = process.cwd();
const HEAVY_PARSER_BASENAMES = ["broker-csv.ts", "excel.ts", "txf.ts", "zip.ts", "xlsx.ts", "xls-biff8.ts", "cfb.ts"] as const;
const SERVER_ONLY_PACKET_READER_MAPPERS = [
  "src/export/acroform-year-registry.ts",
  "src/export/federal/f1040s1a-fields.ts",
  "src/export/federal/f1040s1a-fields-2026.ts",
  "src/export/federal/f1040sf-fields.ts",
  "src/export/federal/f1116-fields.ts",
  "src/export/federal/f1116-fields-2026.ts",
  "src/export/federal/f5329-fields.ts",
  "src/export/federal/f5329-fields-2026.ts",
  "src/export/federal/f5695-fields.ts",
  "src/export/federal/f8582-fields.ts",
  "src/export/federal/f8606-fields.ts",
  "src/export/federal/f8815-fields.ts",
  "src/export/federal/f8824-fields.ts",
  "src/export/federal/f8962-fields.ts",
] as const;
const ROLLDOWN_RUNTIME_ASSET = /^assets\/rolldown-runtime-[^/]+\.js$/;
const UNEXPECTED_BUILD_WARNING_PATTERNS = [
  /\[INEFFECTIVE_DYNAMIC_IMPORT\]/,
  /Some chunks are larger than \d+ kB/,
  /\(!\)\s+/,
  /▲\s+\[WARNING\]/,
  /Circular dependency:/,
];

const FORBIDDEN_WORKSPACE_MODULES = [
  /(?:^|\/)src\/tax\/engine\.ts$/,
  /(?:^|\/)src\/tax\/states\/index\.ts$/,
  /(?:^|\/)src\/tax\/states\/[a-z]{2}\.ts$/,
  /(?:^|\/)src\/parsers\/index\.ts$/,
  ...HEAVY_PARSER_BASENAMES.map((name) => new RegExp(`(?:^|/)src/parsers/${name.replace(".", "\\.")}$`)),
];

function normalizePath(value: string): string {
  return value.replaceAll("\\", "/");
}

function parseSourceMapSources(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || !("sources" in parsed)) return [];
  const { sources } = parsed;
  if (!Array.isArray(sources)) return [];
  return sources.filter((item): item is string => typeof item === "string").map(normalizePath);
}

function isForbiddenWorkspaceModule(path: string): boolean {
  const normalized = normalizePath(path);
  return FORBIDDEN_WORKSPACE_MODULES.some((pattern) => pattern.test(normalized));
}

function embeddedForbiddenPattern(pattern: RegExp): RegExp {
  return new RegExp(pattern.source.replaceAll("^", "").replaceAll("$", ""));
}

function staticChunkImports(code: string): string[] {
  const imports: string[] = [];
  for (const match of code.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)) {
    const chunk = match[1];
    if (chunk) imports.push(`assets/${chunk}`);
  }
  return imports;
}

function collectStaticGraphSources(outDir: string, entryAssets: readonly string[]): { sources: string[]; hits: string[] } {
  const visited = new Set<string>();
  const queue = [...entryAssets];
  const allSources: string[] = [];
  const hits: string[] = [];

  while (queue.length > 0) {
    const asset = queue.pop();
    if (!asset || visited.has(asset)) continue;
    visited.add(asset);

    const code = readFileSync(join(outDir, asset), "utf8");
    const importedChunks = staticChunkImports(code);
    for (const imported of importedChunks) queue.push(imported);

    const mapPath = join(outDir, `${asset}.map`);
    if (ROLLDOWN_RUNTIME_ASSET.test(asset) && !existsSync(mapPath)) {
      expect(importedChunks, `expected self-contained rolldown runtime chunk ${asset}`).toEqual([]);
      expect(Buffer.byteLength(code, "utf8"), `expected small rolldown runtime chunk ${asset}`).toBeLessThan(4_096);
      for (const pattern of FORBIDDEN_WORKSPACE_MODULES) {
        const embedded = embeddedForbiddenPattern(pattern);
        if (embedded.test(code)) hits.push(`${asset} -> ${pattern.source}`);
      }
      continue;
    }

    const sources = parseSourceMapSources(readFileSync(mapPath, "utf8"));
    expect(sources.length, `expected non-empty sourcemap sources for ${asset}`).toBeGreaterThan(0);
    for (const source of sources) {
      allSources.push(source);
      if (isForbiddenWorkspaceModule(source)) hits.push(`${asset}.map -> ${source}`);
    }
  }

  return { sources: allSources, hits };
}

describe("workspace production bundle boundary", () => {
  it("isolates react-vendor, blocks unexpected warnings, splits all 42 states, and bounds Workspace-*.js", () => {
    const workDir = mkdtempSync(join(tmpdir(), "taxharness-workspace-bundle-"));
    const outDir = join(workDir, "dist");
    const configPath = join(workDir, "vite.config.mts");
    const cacheDir = join(workDir, "vite-cache");
    writeFileSync(
      configPath,
      [
        `import base from ${JSON.stringify(resolve(ROOT, "vite.config.ts"))};`,
        `export default { ...base, root: ${JSON.stringify(resolve(ROOT))}, cacheDir: ${JSON.stringify(cacheDir)} };`,
        "",
      ].join("\n"),
    );
    try {
      const viteBin = resolve(ROOT, "node_modules/vite/bin/vite.js");
      const { VITEST: _vitest, VITEST_POOL_ID: _poolId, VITEST_WORKER_ID: _workerId, ...prodEnv } = process.env;
      const result = spawnSync(
        process.execPath,
        [viteBin, "build", "--config", configPath, "--outDir", outDir, "--sourcemap", "hidden", "--bypass-lock"],
        { cwd: ROOT, env: { ...prodEnv, NODE_ENV: "production" }, encoding: "utf8" },
      );
      const combinedOutput = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
      expect(result.status, combinedOutput).toBe(0);
      for (const warningPattern of UNEXPECTED_BUILD_WARNING_PATTERNS) {
        expect(combinedOutput, `unexpected bundler warning matching ${warningPattern}`).not.toMatch(warningPattern);
      }

      const assetFiles = readdirSync(join(outDir, "assets"));

      const reactVendorChunks = assetFiles.filter((name) => /^react-vendor-.+\.js$/.test(name));
      expect(reactVendorChunks).toHaveLength(1);
      const reactVendorChunk = reactVendorChunks[0];
      if (!reactVendorChunk) throw new Error("expected react-vendor-*.js chunk");
      const reactVendorSources = parseSourceMapSources(readFileSync(join(outDir, "assets", `${reactVendorChunk}.map`), "utf8"));
      expect(reactVendorSources.some((source) => /(?:^|\/)node_modules\/react\//.test(source))).toBe(true);
      expect(reactVendorSources.some((source) => /(?:^|\/)node_modules\/react-dom\//.test(source))).toBe(true);
      expect(reactVendorSources.some((source) => /(?:^|\/)node_modules\/scheduler\//.test(source))).toBe(true);
      const sharedShellUi =
        /(?:^|\/)src\/ui\/(?:chunk-recovery\.ts|components\/(?:modal-isolation\.ts|(?:LazyBoundary|ConfirmDialog|ErrorBoundary|primitives|ui-primitives|Field|Dialog|LiveAnnouncer|icons)\.tsx))$/;
      const leakedUiSources = reactVendorSources.filter((source) => /(?:^|\/)src\/ui\//.test(source) && !sharedShellUi.test(source));
      expect(leakedUiSources, `unexpected src/ui/ modules leaked into ${reactVendorChunk}`).toEqual([]);

      const workspaceChunks = assetFiles.filter((name) => /^Workspace-.+\.js$/.test(name));
      expect(workspaceChunks).toHaveLength(1);
      const workspaceChunk = workspaceChunks[0];
      if (!workspaceChunk) throw new Error("expected Workspace-*.js chunk");
      const workspaceAsset = `assets/${workspaceChunk}`;
      const workspaceBuffer = readFileSync(join(outDir, workspaceAsset));
      expect(workspaceBuffer.length, `${workspaceChunk} exceeded raw ratchet`).toBeLessThan(WORKSPACE_CHUNK_RAW_BUDGET_BYTES);
      expect(gzipSync(workspaceBuffer, { level: 9 }).length, `${workspaceChunk} exceeded gzip ratchet`).toBeLessThan(
        WORKSPACE_CHUNK_GZIP_BUDGET_BYTES,
      );

      const workspaceGraph = collectStaticGraphSources(outDir, [workspaceAsset]);
      expect(workspaceGraph.hits).toEqual([]);

      const expectedStateCodes = [...CALCULATED_STATES].map((code) => code.toLowerCase()).sort();
      expect(expectedStateCodes).toHaveLength(42);
      for (const code of expectedStateCodes) {
        const pattern = new RegExp(`^${code}-[A-Za-z0-9_-]{8}\\.js$`);
        const matches = assetFiles.filter((name) => pattern.test(name));
        expect(matches, `expected emitted state chunk for ${code}`).toHaveLength(1);
        const match = matches[0];
        if (!match) continue;
        const bytes = Buffer.byteLength(readFileSync(join(outDir, "assets", match), "utf8"), "utf8");
        expect(bytes, `expected non-stub state chunk for ${code} (${match})`).toBeGreaterThan(59);
      }

      const localIngestChunks = assetFiles.filter((name) => /^local-ingest-.+\.js$/.test(name));
      expect(localIngestChunks).toHaveLength(1);
      const localIngestChunk = localIngestChunks[0];
      if (!localIngestChunk) throw new Error("expected local-ingest-*.js chunk");
      const localIngestGraph = collectStaticGraphSources(outDir, [`assets/${localIngestChunk}`]);
      for (const parserName of HEAVY_PARSER_BASENAMES) {
        const suffix = `src/parsers/${parserName}`;
        expect(
          localIngestGraph.sources.some((source) => source.endsWith(suffix)),
          `expected ${suffix} in lazy local-ingest chunk graph`,
        ).toBe(true);
      }

      const bundledSources = assetFiles
        .filter((name) => name.endsWith(".js.map"))
        .flatMap((name) => parseSourceMapSources(readFileSync(join(outDir, "assets", name), "utf8")));
      const pdfLibPakoCopies = bundledSources.filter((source) =>
        /node_modules\/(?:pdf-lib|@pdf-lib\/[^/]+)\/node_modules\/pako\/lib\/zlib\/deflate\.js$/.test(source),
      );
      expect(new Set(pdfLibPakoCopies).size, "expected pdf-lib packages to share one bundled pako").toBeLessThanOrEqual(1);

      const standardFontPayloads = bundledSources.filter((source) => /@pdf-lib\/standard-fonts\/.*\.compressed\.json$/.test(source));
      expect(standardFontPayloads, "expected @pdf-lib/standard-fonts compressed payloads to be stripped").toEqual([]);

      const pngDecoderStubs = assetFiles.filter(
        (name) => name.endsWith(".js") && readFileSync(join(outDir, "assets", name), "utf8").includes("PNG embedding is unavailable"),
      );
      expect(pngDecoderStubs, "expected pdf-lib's unused PNG decoder to be left out").toHaveLength(1);

      const standardFontStubs = assetFiles.filter(
        (name) =>
          name.endsWith(".js") &&
          readFileSync(join(outDir, "assets", name), "utf8").includes("Standard font embedding is unavailable in browser builds."),
      );
      expect(standardFontStubs, "expected @pdf-lib/standard-fonts to be replaced with browser stub").toHaveLength(1);

      const strippedPdfLibModules = bundledSources.filter((source) =>
        /node_modules\/pdf-lib\/es\/api\/(?:PDFPage\.js|form\/PDFForm\.js)$/.test(source),
      );
      expect(strippedPdfLibModules, "expected unused pdf-lib editing/form APIs to stay out of browser sourcemaps").toEqual([]);

      const leakedRegistrySources = bundledSources.filter((source) => /(?:^|\/)src\/export\/acroform-year-registry\.ts$/.test(source));
      expect(leakedRegistrySources, "expected acroform-year-registry.ts to stay out of browser sourcemaps").toEqual([]);
      expect(
        assetFiles.filter((name) => /^f8962-fields-.+\.js$/.test(name)),
        "expected no shared f8962-fields chunk in browser output",
      ).toEqual([]);

      const packetChunks = assetFiles.filter((name) => /^acroform-to-filed-packet-.+\.js$/.test(name));
      expect(packetChunks).toHaveLength(1);
      const packetChunk = packetChunks[0];
      if (!packetChunk) throw new Error("expected acroform-to-filed-packet-*.js chunk");
      const packetGraph = collectStaticGraphSources(outDir, [`assets/${packetChunk}`]);
      const leakedPacketMappers = SERVER_ONLY_PACKET_READER_MAPPERS.filter((suffix) =>
        packetGraph.sources.some((source) => source.endsWith(suffix)),
      );
      expect(leakedPacketMappers, "expected server-only federal field mappers out of packet reader graph").toEqual([]);

      const schemasChunks = assetFiles.filter((name) => /^schemas-[A-Za-z0-9_-]{8}\.js$/.test(name));
      expect(schemasChunks).toHaveLength(1);
      const schemasChunk = schemasChunks[0];
      if (!schemasChunk) throw new Error("expected schemas-*.js chunk");
      const schemasCode = readFileSync(join(outDir, "assets", schemasChunk), "utf8");
      expect(schemasCode.includes(".describe("), "expected browser Zod .describe() calls to be stripped").toBe(false);
      expect(schemasCode.includes("Form 3921 Box 5: Number of shares transferred")).toBe(false);
      expect(schemasCode.includes("Oil and gas percentage depletion rate")).toBe(false);

      const budget = checkBundleBudget(outDir);
      expect(budget.ok).toBe(true);
      expect(budget.emittedAssets.some((asset) => asset.label.endsWith(".mjs"))).toBe(true);

      const coreTaxChunk = assetFiles.find((name) => /^tax-[A-Za-z0-9_-]{8}\.js$/.test(name));
      if (!coreTaxChunk) throw new Error("expected tax-*.js chunk");
      expect(readFileSync(join(outDir, "assets", coreTaxChunk)).length, `${coreTaxChunk} exceeded 420 KB raw target`).toBeLessThan(420_000);

      const esChunk = assetFiles.find((name) => /^es-[A-Za-z0-9_-]{8}\.js$/.test(name));
      const probedChunks = [
        coreTaxChunk,
        assetFiles.find((name) => /^tax-breaks-[A-Za-z0-9_-]{8}\.js$/.test(name)),
        assetFiles.find((name) => /^tax-capital-[A-Za-z0-9_-]{8}\.js$/.test(name)),
        assetFiles.find((name) => /^tax-retirement-[A-Za-z0-9_-]{8}\.js$/.test(name)),
        assetFiles.find((name) => /^tax-review-[A-Za-z0-9_-]{8}\.js$/.test(name)),
        esChunk,
      ];
      const chunkUrls = probedChunks
        .filter((name): name is string => typeof name === "string")
        .map((name) => pathToFileURL(resolve(outDir, "assets", name)).href);
      expect(chunkUrls).toHaveLength(6);
      const esChunkUrl = esChunk ? pathToFileURL(resolve(outDir, "assets", esChunk)).href : "";
      const minimalPdf = [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >> endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n");
      const probeScript = [
        'import { Window } from "happy-dom";',
        'const win = new Window({ url: "http://127.0.0.1/" });',
        'win.document.body.innerHTML = "<div id=\\"root\\"></div>";',
        "Object.assign(globalThis, { window: win, document: win.document, location: win.location, HTMLElement: win.HTMLElement });",
        'Object.defineProperty(globalThis, "navigator", { value: win.navigator, configurable: true });',
        `for (const url of ${JSON.stringify(chunkUrls)}) { await import(url); }`,
        `const pdfLib = await import(${JSON.stringify(esChunkUrl)});`,
        'for (const key of ["PDFArray","PDFBool","PDFDict","PDFDocument","PDFHexString","PDFName","PDFNull","PDFNumber","PDFObjectStreamParser","PDFPageLeaf","PDFPageTree","PDFParser","PDFRawStream","PDFRef","PDFString","PDFWriter","PDFXRefStreamParser","ParseSpeeds"]) { if (!pdfLib[key]) throw new Error("missing " + key); }',
        `const sampleBytes = new TextEncoder().encode(${JSON.stringify(minimalPdf)});`,
        "const loaded = await pdfLib.PDFDocument.load(sampleBytes, { updateMetadata: false, capNumbers: true });",
        'if (loaded.isEncrypted !== false || !loaded.context) throw new Error("unexpected loaded document state");',
        "const ctx = await pdfLib.PDFParser.forBytesWithOptions(sampleBytes, pdfLib.ParseSpeeds.Fastest, false, true).parseDocument();",
        "const out = await pdfLib.PDFWriter.forContext(ctx, Number.POSITIVE_INFINITY).serializeToBuffer();",
        'if (!new TextDecoder().decode(out.subarray(0, 5)).startsWith("%PDF-")) throw new Error("invalid serialized PDF header");',
        'let blocked = false; try { pdfLib.PDFDocument.create(); } catch (err) { blocked = String(err).includes("unavailable in browser builds"); }',
        'if (!blocked) throw new Error("expected browser PDFDocument.create() to throw");',
      ].join("\n");
      const probeArgs = "bun" in process.versions ? ["-e", probeScript] : ["--input-type=module", "-e", probeScript];
      const probe = spawnSync(process.execPath, probeArgs, { cwd: ROOT, encoding: "utf8" });
      expect(probe.status, `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`).toBe(0);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 30_000);

  it("enforces tiered raw and gzip budgets across JS and MJS assets in checkBundleBudget", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => errorSpy.mockRestore());
    const dir = mkdtempSync(join(tmpdir(), "taxharness-tiered-budget-"));
    try {
      mkdirSync(join(dir, "assets"), { recursive: true });
      writeFileSync(
        join(dir, "index.html"),
        '<link rel="stylesheet" href="/assets/app.css"><script type="module" src="/assets/main.js"></script>',
      );
      writeFileSync(join(dir, "assets", "app.css"), "body{color:#000}");
      writeFileSync(join(dir, "assets", "main.js"), "console.log('ok');");
      writeFileSync(join(dir, "assets", "Workspace-abc12345.js"), "a".repeat(600_000));
      writeFileSync(join(dir, "assets", "pdf.worker.min-abc12345.mjs"), "b".repeat(1_200_000));
      writeFileSync(join(dir, "assets", "dist-abc12345.js"), "c".repeat(900_000));
      expect(checkBundleBudget(dir).ok).toBe(true);

      writeFileSync(join(dir, "assets", "lazy-raw-over.js"), "x".repeat(DYNAMIC_CHUNK_BUDGET_BYTES + 1));
      const rawOver = checkBundleBudget(dir);
      expect(rawOver.ok).toBe(false);
      expect(rawOver.dynamicChunks.some((chunk) => chunk.label === "assets/lazy-raw-over.js" && !chunk.ok)).toBe(true);
      rmSync(join(dir, "assets", "lazy-raw-over.js"));

      writeFileSync(join(dir, "assets", "worker-over.mjs"), randomBytes(DYNAMIC_CHUNK_BUDGET_BYTES + 1));
      const mjsOver = checkBundleBudget(dir);
      expect(mjsOver.ok).toBe(false);
      expect(mjsOver.dynamicChunks.some((chunk) => chunk.label === "assets/worker-over.mjs" && !chunk.ok)).toBe(true);
      expect(errorSpy).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function flattenPlugins(options: readonly PluginOption[]): PluginOption[] {
  const out: PluginOption[] = [];
  for (const item of options) {
    if (Array.isArray(item)) out.push(...flattenPlugins(item));
    else out.push(item);
  }
  return out;
}

function getStripBrowserZodTransform() {
  const plugins = flattenPlugins(viteConfig.plugins ?? []);
  const plugin = plugins.find(
    (entry): entry is Plugin =>
      typeof entry === "object" && entry !== null && "name" in entry && entry.name === "strip-browser-zod-json-schema",
  );
  if (!plugin?.transform) throw new Error("expected strip-browser-zod-json-schema transform hook");
  return typeof plugin.transform === "function" ? plugin.transform : plugin.transform.handler;
}

describe("strip-browser-zod-json-schema plugin", () => {
  it("preserves exact line numbers when stripping multiline .describe() calls", () => {
    const transform = getStripBrowserZodTransform();
    const input = [
      "export const ExampleSchema = z.object({",
      '  single: z.string().describe("short single-line description"),',
      "  multiDouble: z.number().describe(",
      '    "first line of description",',
      "  ),",
      "  multiSingle: z.boolean()",
      "    .describe(",
      "      'single-quoted multiline description'",
      "    ),",
      "  multiConst: z.string().describe(",
      "    SOME_DESCRIPTION_CONST,",
      "  ),",
      "  afterAll: z.string(),",
      "});",
      "export const sentinel = afterAll;",
    ].join("\n");
    const result = Reflect.apply(transform, {} as ThisParameterType<typeof transform>, [input, "/repo/src/tax/core/schemas-example.ts"]);
    expect(result).not.toBeNull();
    if (!result || typeof result === "string") throw new Error("expected transform result object");
    const output = result.code;
    if (typeof output !== "string") throw new Error("expected transformed code string");

    expect(output).not.toContain(".describe(");
    expect(output).not.toContain("short single-line description");
    expect(output).not.toContain("first line of description");
    expect(output).not.toContain("single-quoted multiline description");
    expect(output).not.toContain("SOME_DESCRIPTION_CONST");

    const inputLines = input.split("\n");
    const outputLines = output.split("\n");
    expect(outputLines.length).toBe(inputLines.length);
    for (const marker of ["  afterAll: z.string(),", "});", "export const sentinel = afterAll;"]) {
      expect(outputLines.indexOf(marker)).toBe(inputLines.indexOf(marker));
    }

    const crlfInput = input.replaceAll("\n", "\r\n");
    const crlfResult = Reflect.apply(transform, {} as ThisParameterType<typeof transform>, [
      crlfInput,
      "/repo/src/tax/core/warning-readiness-policy.ts",
    ]);
    if (!crlfResult || typeof crlfResult === "string" || typeof crlfResult.code !== "string") {
      throw new Error("expected CRLF transform result code");
    }
    const crlfInputLines = crlfInput.split("\r\n");
    const crlfOutputLines = crlfResult.code.split("\r\n");
    expect(crlfOutputLines.length).toBe(crlfInputLines.length);
    expect(crlfOutputLines.indexOf("export const sentinel = afterAll;")).toBe(crlfInputLines.indexOf("export const sentinel = afterAll;"));

    const untouched = Reflect.apply(transform, {} as ThisParameterType<typeof transform>, [input, "/repo/src/tax/engine.ts"]);
    expect(untouched).toBeNull();
  });
});
