import { createRequire } from "node:module";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin, type ProxyOptions } from "vite";

const ZOD_TO_JSON_SCHEMA_STUB = [
  'const u = () => { throw new Error("JSON Schema serialization is unavailable in browser builds."); };',
  "export const createStandardJSONSchemaMethod = () => u;",
  "export const createToJSONSchemaMethod = () => u;",
  "export const extractDefs = u;",
  "export const finalize = u;",
  "export const handleUnrepresentable = u;",
  "export const initializeContext = u;",
  "export const process = u;",
  "export const processSchema = u;",
].join("\n");

const ZOD_JSON_SCHEMA_PROCESSOR_NAMES = [
  "anyProcessor",
  "arrayProcessor",
  "bigintProcessor",
  "booleanProcessor",
  "catchProcessor",
  "customProcessor",
  "dateProcessor",
  "defaultProcessor",
  "enumProcessor",
  "fileProcessor",
  "functionProcessor",
  "intersectionProcessor",
  "lazyProcessor",
  "literalProcessor",
  "mapProcessor",
  "nanProcessor",
  "neverProcessor",
  "nonoptionalProcessor",
  "nullProcessor",
  "nullableProcessor",
  "numberProcessor",
  "objectProcessor",
  "optionalProcessor",
  "pipeProcessor",
  "prefaultProcessor",
  "promiseProcessor",
  "readonlyProcessor",
  "recordProcessor",
  "setProcessor",
  "stringProcessor",
  "successProcessor",
  "symbolProcessor",
  "templateLiteralProcessor",
  "toJSONSchema",
  "transformProcessor",
  "tupleProcessor",
  "undefinedProcessor",
  "unionProcessor",
  "unknownProcessor",
  "voidProcessor",
] as const;

const ZOD_JSON_SCHEMA_PROCESSORS_STUB = [
  'const u = () => { throw new Error("JSON Schema serialization is unavailable in browser builds."); };',
  "export const aggregateChecks = () => ({});",
  "export const allProcessors = {};",
  ...ZOD_JSON_SCHEMA_PROCESSOR_NAMES.map((name) => `export const ${name} = u;`),
].join("\n");

const PDF_LIB_PNG_DECODER_STUB = [
  'const u = () => { throw new Error("PNG embedding is unavailable in browser builds."); };',
  "export default { decode: u, toRGBA8: u };",
].join("\n");

const PDF_LIB_STANDARD_FONTS_STUB = [
  'const u = () => { throw new Error("Standard font embedding is unavailable in browser builds."); };',
  "const e = { canEncodeUnicodeCodePoint: u, encodeUnicodeCodePoint: u };",
  "export const FontNames = {",
  '  Courier: "Courier",',
  '  CourierBold: "Courier-Bold",',
  '  CourierOblique: "Courier-Oblique",',
  '  CourierBoldOblique: "Courier-BoldOblique",',
  '  Helvetica: "Helvetica",',
  '  HelveticaBold: "Helvetica-Bold",',
  '  HelveticaOblique: "Helvetica-Oblique",',
  '  HelveticaBoldOblique: "Helvetica-BoldOblique",',
  '  TimesRoman: "Times-Roman",',
  '  TimesRomanBold: "Times-Bold",',
  '  TimesRomanItalic: "Times-Italic",',
  '  TimesRomanBoldItalic: "Times-BoldItalic",',
  '  Symbol: "Symbol",',
  '  ZapfDingbats: "ZapfDingbats",',
  "};",
  "export const Font = { load: u };",
  "export const Encodings = { Symbol: e, ZapfDingbats: e, WinAnsi: e };",
].join("\n");

const PDF_LIB_UNAVAILABLE_CLASS_STUB = [
  'const u = () => { throw new Error("PDF editing and embedding APIs are unavailable in browser builds."); };',
  "export default class UnavailablePdfLibApi {",
  "  constructor() { u(); }",
  "  static fromDict() { u(); }",
  "  static fromCatalog() { u(); }",
  "  static create() { u(); }",
  "}",
].join("\n");

const PDF_LIB_ACROFORM_STUB = [
  'const u = () => { throw new Error("PDF AcroForm editing is unavailable in browser builds."); };',
  "export class PDFAcroForm { static fromDict() { u(); } static create() { u(); } }",
].join("\n");

const PDF_LIB_BROWSER_DOCUMENT_STUB = [
  'import { EncryptedPDFError } from "./errors";',
  'import { ParseSpeeds } from "./PDFDocumentOptions";',
  'import PDFParser from "../core/parser/PDFParser";',
  'import { assertIs, toUint8Array } from "../utils";',
  'const u = () => { throw new Error("PDF editing and embedding APIs are unavailable in browser builds."); };',
  "export default class PDFDocument {",
  "  constructor(context, ignoreEncryption = false) {",
  "    this.context = context;",
  "    this.catalog = context.lookup(context.trailerInfo.Root);",
  "    this.isEncrypted = !!context.lookup(context.trailerInfo.Encrypt);",
  "    if (!ignoreEncryption && this.isEncrypted) throw new EncryptedPDFError();",
  "  }",
  "  static async load(pdf, options = {}) {",
  "    const { ignoreEncryption = false, parseSpeed = ParseSpeeds.Slow, throwOnInvalidObject = false, capNumbers = false } = options;",
  '    assertIs(pdf, "pdf", ["string", Uint8Array, ArrayBuffer]);',
  '    assertIs(ignoreEncryption, "ignoreEncryption", ["boolean"]);',
  '    assertIs(parseSpeed, "parseSpeed", ["number"]);',
  '    assertIs(throwOnInvalidObject, "throwOnInvalidObject", ["boolean"]);',
  "    const bytes = toUint8Array(pdf);",
  "    const context = await PDFParser.forBytesWithOptions(bytes, parseSpeed, throwOnInvalidObject, capNumbers).parseDocument();",
  "    return new PDFDocument(context, ignoreEncryption);",
  "  }",
  "  static create() { u(); }",
  "  save() { u(); }",
  "  getForm() { u(); }",
  "  getPages() { u(); }",
  "}",
].join("\n");

const PDF_LIB_BROWSER_ENTRY_STUB = [
  'export { EncryptedPDFError } from "./api/errors";',
  'export { ParseSpeeds } from "./api/PDFDocumentOptions";',
  'export { default as PDFDocument } from "./api/PDFDocument";',
  'export { default as PDFArray } from "./core/objects/PDFArray";',
  'export { default as PDFBool } from "./core/objects/PDFBool";',
  'export { default as PDFDict } from "./core/objects/PDFDict";',
  'export { default as PDFHexString } from "./core/objects/PDFHexString";',
  'export { default as PDFName } from "./core/objects/PDFName";',
  'export { default as PDFNull } from "./core/objects/PDFNull";',
  'export { default as PDFNumber } from "./core/objects/PDFNumber";',
  'export { default as PDFRawStream } from "./core/objects/PDFRawStream";',
  'export { default as PDFRef } from "./core/objects/PDFRef";',
  'export { default as PDFString } from "./core/objects/PDFString";',
  'export { default as PDFObjectStreamParser } from "./core/parser/PDFObjectStreamParser";',
  'export { default as PDFPageLeaf } from "./core/structures/PDFPageLeaf";',
  'export { default as PDFPageTree } from "./core/structures/PDFPageTree";',
  'export { default as PDFParser } from "./core/parser/PDFParser";',
  'export { default as PDFWriter } from "./core/writers/PDFWriter";',
  'export { default as PDFXRefStreamParser } from "./core/parser/PDFXRefStreamParser";',
  'export { default as PngEmbedder } from "./core/embedders/PngEmbedder";',
  'export { default as StandardFontEmbedder } from "./core/embedders/StandardFontEmbedder";',
].join("\n");

const PDF_LIB_PAKO_STUB =
  'module.exports = { deflate() { throw new Error("PDF stream compression is unavailable in browser builds."); } };';

const PDF_LIB_SCOPED_IMPORTER_PATTERN = /[\\/]node_modules[\\/]@pdf-lib[\\/]/;

function sharePdfLibPakoPlugin(): Plugin {
  const pdfLibManifest = createRequire(import.meta.url).resolve("pdf-lib/package.json");
  return {
    name: "share-pdf-lib-pako",
    apply: "build",
    enforce: "pre",
    resolveId(source, importer, options) {
      if (source !== "pako" || !importer || !PDF_LIB_SCOPED_IMPORTER_PATTERN.test(importer)) return null;
      return this.resolve(source, pdfLibManifest, { ...options, skipSelf: true });
    },
  };
}

function stripUnusedPdfLibAssetsPlugin(): Plugin {
  return {
    name: "strip-unused-pdf-lib-assets",
    apply(config, { command }) {
      return command === "build" && !config.build?.ssr && !process.env.VITEST;
    },
    load(id) {
      const cleanId = id.split("?", 1)[0]?.replaceAll("\\", "/") ?? "";
      if (/\/@pdf-lib\/standard-fonts\/es\/index\.js$/.test(cleanId)) return PDF_LIB_STANDARD_FONTS_STUB;
      if (cleanId.endsWith("/@pdf-lib/upng/UPNG.js")) return PDF_LIB_PNG_DECODER_STUB;
      if (cleanId.endsWith("/pdf-lib/es/index.js")) return PDF_LIB_BROWSER_ENTRY_STUB;
      if (cleanId.endsWith("/pdf-lib/es/api/PDFDocument.js")) return PDF_LIB_BROWSER_DOCUMENT_STUB;
      if (cleanId.endsWith("/pdf-lib/es/core/interactive/ViewerPreferences.js")) return PDF_LIB_UNAVAILABLE_CLASS_STUB;
      if (cleanId.endsWith("/pdf-lib/es/core/acroform/index.js")) return PDF_LIB_ACROFORM_STUB;
      if (cleanId.endsWith("/pako/index.js")) return PDF_LIB_PAKO_STUB;
      return null;
    },
  };
}

const BROWSER_ZOD_DESCRIBE_MODULE_PATTERN = /(?:^|\/)src\/tax\/core\/(?:schemas[^/]*|warning-readiness-policy)\.ts$/;
const ZOD_LITERAL_DESCRIBE_PATTERN = /\.describe\(\s*(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[A-Z][A-Z0-9_]*)\s*,?\s*\)/g;

function stripBrowserZodJsonSchemaPlugin(): Plugin {
  return {
    name: "strip-browser-zod-json-schema",
    apply(config, { command }) {
      return command === "build" && !config.build?.ssr && !process.env.VITEST;
    },
    load(id) {
      const cleanId = id.split("?", 1)[0]?.replaceAll("\\", "/") ?? "";
      if (cleanId.endsWith("/zod/v4/core/json-schema-processors.js")) return ZOD_JSON_SCHEMA_PROCESSORS_STUB;
      if (cleanId.endsWith("/zod/v4/core/to-json-schema.js")) return ZOD_TO_JSON_SCHEMA_STUB;
      return null;
    },
    transform(code, id) {
      const cleanId = id.split("?", 1)[0]?.replaceAll("\\", "/") ?? "";
      if (!BROWSER_ZOD_DESCRIBE_MODULE_PATTERN.test(cleanId)) return null;
      const stripped = code.replace(ZOD_LITERAL_DESCRIBE_PATTERN, (match) => match.replace(/[^\r\n]/g, ""));
      return stripped === code ? null : { code: stripped, map: null };
    },
  };
}

const TAX_SCENARIO_PLAN_IMPORTER_PATTERN = /[\\/]src[\\/]tax[\\/]scenario-plan(?:-[a-z-]+)?\.ts$/;
const BROWSER_SCENARIO_PLAN_ENGINE_QUERY = "?browser-scenario-plan-engine";
const BROWSER_SCENARIO_PLAN_ENGINE_BRIDGE = [
  'import { calculateReturnWithState } from "./index.js";',
  'import { resolveRegisteredStateModule } from "./states/client.js";',
  "export function calculateReturn(rawInput) {",
  "  return calculateReturnWithState(rawInput, resolveRegisteredStateModule);",
  "}",
].join("\n");

function browserScenarioPlanEnginePlugin(): Plugin {
  return {
    name: "browser-scenario-plan-engine",
    apply(config, { command }) {
      return command === "build" && !config.build?.ssr && !process.env.VITEST;
    },
    enforce: "pre",
    resolveId(source, importer) {
      if (source !== "./engine.js" || !importer) return null;
      const cleanImporter = importer.split("?", 1)[0] ?? "";
      if (!TAX_SCENARIO_PLAN_IMPORTER_PATTERN.test(cleanImporter)) return null;
      return `${cleanImporter.replace(/[^\\/]+$/, "engine.ts")}${BROWSER_SCENARIO_PLAN_ENGINE_QUERY}`;
    },
    load(id) {
      if (!id.endsWith(BROWSER_SCENARIO_PLAN_ENGINE_QUERY)) return null;
      return BROWSER_SCENARIO_PLAN_ENGINE_BRIDGE;
    },
  };
}

const ALLOWED_BUILD_WARNING_CODES = new Set<string>([]);
const REACT_VENDOR_MODULE_PATTERN =
  /(?:[\\/]node_modules[\\/](?:react|react-dom|scheduler)[\\/]|[\\/]src[\\/]ui[\\/](?:chunk-recovery\.ts|components[\\/](?:modal-isolation\.ts|(?:LazyBoundary|ConfirmDialog|ErrorBoundary|primitives|Field|Dialog|LiveAnnouncer)\.tsx)))/;
const TAX_BREAKS_PATTERN =
  /[\\/]src[\\/]tax[\\/](?:foreign-assets|(?:business-investor|oil-gas|schedule-c)-breaks|schedule-c-safe-harbors|form-2210-schedule-ai|form-4562-vehicles-costseg|section-83i|individual-break-warnings|opportunity-zones|charitable-gifts|statutory-exclusions|form-1040x-dependents|form-1116-[a-z-]+|form-5695|earned-income-credit-review|deduction-selection|(?:age|business|filing)-consistency-warnings|totals-detail-warnings|w2-withholding-warnings)\./;
const TAX_CAPITAL_PATTERN =
  /[\\/]src[\\/]tax[\\/](?:capital-(?:loss-special|lot-context|warnings)|crypto-1099da-(?:lots|pool)|equity-comp-reconciler|form-(?:1099-da-reconcile|8824-section121|8949-(?:allocation|boxes))|holding-period|home-sale-exclusion|investment-income|involuntary-conversion|pass-through-gains|qsbs|schedule-d|section-(?:1045|1244)|trader-mtm|wash-sale-[a-z-]+)\./;
const TAX_FORMS_PATTERN =
  /[\\/]src[\\/]tax[\\/](?:form-(?:2210|2555|4137-8919|4562|461|4684|4952|6198|6251|6252|6781|7203|8396|8582|8606|8615|8801|8815|8824|8829|8863|8958|8995a|982)|federal-other-taxes)\./;
const TAX_REVIEW_PATTERN =
  /[\\/]src[\\/]tax[\\/](?:quick-check(?:-[a-z-]+)?|second-opinion(?:-lines)?|prior-(?:return-summary|packet-rollover)|filed-(?:1040-text|packet-evidence|values)|cross-check-1040|form-1040x|interview[\\/][a-z-]+)\./;
const TAX_SCENARIO_PLAN_PATTERN = /[\\/]src[\\/]tax[\\/]scenario-plan(?:-[a-z-]+)?\./;
const TAX_STATE_HELPERS_PATTERN =
  /(?:[\\/]src[\\/]tax[\\/]states[\\/](?:apportionment-ratio|brackets|credit-advisory-warnings|joint-spouse|move-dates|own-state-refund|jurisdictions[\\/]or-federal-subtraction|provisional-params)|[\\/]src[\\/]tax[\\/]core[\\/]box14-ny|[\\/]src[\\/]tax[\\/]federal-state-(?:allocations|context))\./;

function failOnUnexpectedBuildWarning(warning: { code?: string; message?: string }): void {
  if (warning.code && ALLOWED_BUILD_WARNING_CODES.has(warning.code)) return;
  const code = warning.code ? `[${warning.code}] ` : "";
  throw new Error(`Unexpected Vite/Rolldown build warning: ${code}${warning.message ?? String(warning)}`);
}

const LOCAL_SERVER_ORIGIN = "http://127.0.0.1:8787";

const LOCAL_SERVER_PROXY: ProxyOptions = {
  target: LOCAL_SERVER_ORIGIN,
  changeOrigin: true,
  configure(proxy) {
    proxy.on("proxyReq", (proxyReq, req) => {
      if (req.headers.origin === `http://${req.headers.host}`) proxyReq.setHeader("origin", LOCAL_SERVER_ORIGIN);
    });
  },
};

export default defineConfig({
  define: { __TAXHARNESS_BUILD__: JSON.stringify(process.env.GITHUB_SHA || new Date().toISOString()) },

  envDir: process.env.TAXHARNESS_DISABLE_DOTENV === "1" ? false : undefined,
  plugins: [
    react(),
    sharePdfLibPakoPlugin(),
    stripUnusedPdfLibAssetsPlugin(),
    stripBrowserZodJsonSchemaPlugin(),
    browserScenarioPlanEnginePlugin(),
  ],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    modulePreload: { polyfill: false },
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      input: { main: "index.html" },
      onwarn(warning) {
        failOnUnexpectedBuildWarning(warning);
      },
      output: {
        codeSplitting: {
          groups: [
            { name: "react-vendor", test: REACT_VENDOR_MODULE_PATTERN, priority: 20 },
            { name: "tax-breaks", test: TAX_BREAKS_PATTERN, priority: 10, includeDependenciesRecursively: false },
            { name: "tax-capital", test: TAX_CAPITAL_PATTERN, priority: 10, includeDependenciesRecursively: false },
            { name: "tax-forms", test: TAX_FORMS_PATTERN, priority: 10, includeDependenciesRecursively: false },
            { name: "tax-provenance", test: /[\\/]src[\\/]tax[\\/]provenance[\\/]/, priority: 10, includeDependenciesRecursively: false },
            { name: "tax-retirement", test: /[\\/]form-5329/, priority: 10, includeDependenciesRecursively: false },
            { name: "tax-review", test: TAX_REVIEW_PATTERN, priority: 10, includeDependenciesRecursively: false },
            { name: "tax-scenario-plan", test: TAX_SCENARIO_PLAN_PATTERN, priority: 10, includeDependenciesRecursively: false },
            { name: "tax-state-helpers", test: TAX_STATE_HELPERS_PATTERN, priority: 10, includeDependenciesRecursively: false },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem,key,p12,pfx,cer,der}",
        ".npmrc",
        ".yarnrc.yml",
        "**/.git/**",
        "**/data/private/**",
        "**/tests/fixtures/private/**",
        "**/.dev.vars*",
      ],
    },
    proxy: { "/api": LOCAL_SERVER_PROXY, "/health": LOCAL_SERVER_PROXY },
  },
});
