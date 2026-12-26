import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = process.cwd();
const SOURCE_FILE = /\.(?:ts|tsx)$/;
const IMPORT_PATTERN =
  /(?:^|\n)[ \t]*(?:import|export)\s+(type\s+)?(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

const listSource = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? listSource(join(dir, e.name)) : SOURCE_FILE.test(e.name) ? [join(dir, e.name)] : []))
    .sort();
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
const scanFiles = (files: readonly string[], pattern: RegExp): string[] =>
  files.flatMap((file) =>
    read(file)
      .split(/\r?\n/)
      .flatMap((line, i) => (pattern.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : [])),
  );
const runtimeSpecifiers = (source: string): string[] =>
  [...source.matchAll(IMPORT_PATTERN)].flatMap((m) => (m[1] ? [] : [(m[2] ?? m[3])!]));
const allSpecifiers = (source: string): string[] => [...source.matchAll(IMPORT_PATTERN)].map((m) => (m[2] ?? m[3])!);
function resolveLocal(fromFile: string, specifier: string): string | null {
  const base = resolve(ROOT, dirname(fromFile), specifier.replace(/\.js$/, ""));
  return [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((c) => existsSync(c))
    ? relative(ROOT, [`${base}.ts`, `${base}.tsx`, join(base, "index.ts")].find((c) => existsSync(c))!)
    : null;
}
const git = (...args: string[]) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8" });

function balancedFrom(source: string, open: number, close = "}"): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === source[open]) depth++;
    if (source[i] === close && --depth === 0) return i;
  }
  throw new Error("unbalanced braces");
}

function enclosingObjectStart(source: string, index: number): number {
  let depth = 0;
  for (let i = index - 1; i >= 0; i--) {
    if (source[i] === "}") depth++;
    if (source[i] === "{") {
      if (depth === 0) return i;
      depth--;
    }
  }
  throw new Error("no enclosing object");
}

const EXCLUDED_EXPORT = new Set(
  "federal/f1040es-fields federal/f1040s8-fields federal/f1040v-fields federal/f1040x-field-map federal/f4868-fields federal/irs-field-maps federal/txf-capital-amounts states/nj-1040-widget-split states/pynr-mn-ut-field-maps states/state-acroform-registry states/state-worksheet-pdf"
    .split(" ")
    .map((p) => `src/export/${p}.ts`),
);
const SHARED_UI =
  "src/ai/native-pdf/native-pdf-summary-evidence.ts src/export/acroform-years.ts src/export/schedule-descriptors.ts src/export/transfer-sheet.ts src/export/transfer-sheet-supporting.ts src/export/parse-export-input.ts src/security/pdf-decrypt-core.ts src/security/pdf-decrypt-legacy.ts src/security/pdf-preflight.ts src/security/pdf-preflight-content-budget.ts src/security/pdf-preflight-content-scan.ts src/security/pdf-preflight-lexer.ts src/security/pdf-preflight-indirect.ts src/security/pdf-preflight-streams.ts src/security/pdf-preflight-xref.ts src/security/pdf-preflight-xref-decode.ts src/security/pdf-unlock.ts src/redaction/diagnostic-catalog.ts src/redaction/normalize.ts src/pipeline/broker-lot-reconcile.ts src/pipeline/cross-format-warnings.ts src/pipeline/capital-lot-limit.ts src/pipeline/capital-lot-merge.ts src/pipeline/copy-supersession.ts src/pipeline/draft-lifecycle-merge.ts src/pipeline/draft-same-amount-match.ts src/pipeline/import-warnings.ts src/pipeline/iso-merge.ts src/pipeline/lot-withholding-merge.ts src/pipeline/multi-account-summary.ts src/pipeline/multi-account-summary-state.ts src/pipeline/partial-reads.ts src/pipeline/return-merge.ts src/pipeline/return-merge-schedule-a.ts src/pipeline/schedule-a-merge.ts src/pipeline/schedule-k1-merge.ts src/pipeline/special-forms-assembly.ts src/pipeline/special-forms-merge.ts src/pipeline/statement-lifecycle.ts src/pipeline/statement-lifecycle-index.ts src/pipeline/statement-scope.ts src/pipeline/structured-digest.ts src/pipeline/broker-import-preview.ts src/pipeline/filing-progress.ts src/pipeline/line-provenance-graph.ts src/pipeline/structured-import.ts src/security/document-format.ts src/pipeline/triage-image-limits.ts src/workspace/carryforward.ts src/workspace/filed-archive-schema.ts src/workspace/import-sources.ts src/workspace/return-edits.ts src/workspace/return-options.ts src/workspace/return-snapshot.ts src/workspace/return-snapshot-schemas.ts src/workspace/three-way-merge.ts";
const ROOT_EXPORT =
  /^src\/export\/(?:export-gate|export-readiness|filing-plan-state-amendments|readiness-headers|state-filing-portals|field-format|readiness-matrix-2026|acroform-(?:manifest|to-filed-packet|year-registry|packet-(?:sources|federal-sources|source-kit)))\.ts$/;
const EXPOSED = new Map(
  "src/ai=index.ts native-pdf/native-pdf-summary-evidence.ts;src/export=index.ts export-readiness.ts workpaper/workpaper-bundle.ts workpaper/workpaper-verify.ts transfer-sheet.ts acroform-years.ts acroform-to-filed-packet.ts filing-plan/filing-plan.ts state-filing-portals.ts;src/mcp/core=server.ts http.ts sanitize.ts;src/mcp=server.ts;src/parsers=index.ts zip.ts carryforward.ts pdf-layout-grid.ts pdf-text-pages.ts;src/redaction=index.ts diagnostic-catalog.ts tax-ids.ts;src/pipeline=input/sanitize.ts input/parse-input.ts input/unknown-keys.ts index.ts broker-import-preview.ts filing-progress.ts line-provenance-graph.ts types.ts dedupe.ts structured-import.ts cross-format-warnings.ts return-merge.ts schedule-a-merge.ts triage-image-limits.ts capital-lot-limit.ts;src/security=index.ts document-format.ts json-guard.ts pdf-decrypt-core.ts pdf-decrypt-legacy.ts pdf-preflight.ts pdf-unlock.ts;src/workspace=hub.ts hub-service.ts store.ts fs-safe.ts local-templates.ts lock.ts lineage.ts diff.ts carryforward.ts filed-archive-schema.ts import-sources.ts return-edits.ts return-options.ts return-snapshot.ts three-way-merge.ts;src/tax=index.ts interview/plan.ts carryover-hydration.ts carryover-ledger.ts filed-packet-evidence.ts engine.ts filed-1040-text.ts form-8606.ts prior-return-summary.ts results.ts scope-fences.ts schedule-k1-routing.ts pass-through-transfer-lines.ts;src/tax/core=index.ts guards.ts schemas.ts schemas-forms.ts schemas-individual-breaks.ts schemas-info-returns.ts schemas-pass-through.ts schemas-k1.ts zip.ts info-return-totals.ts charitable-gifts.ts money.ts line-math.ts capital-adjustments.ts capital-lot-withholding.ts params.ts params-years.ts filing-status-labels.ts state-types.ts engine-warning.ts standard-deduction.ts self-employment.ts individual-adjustments.ts individual-breaks-params.ts eic.ts eic-params.ts form-2441.ts form-8863.ts form-8889.ts box14-ny.ts form-8962.ts form-1099r-helpers.ts w2-box12-evidence.ts tapers.ts social-security.ts;src/tax/states=index.ts client.ts registry.ts apportionment.ts move-dates.ts mn-tables.ts provisional-params.ts"
    .split(";")
    .map((entry) => entry.split("=") as [string, string]),
);

describe("structural invariant: src/ui stays a lean static bundle", () => {
  const uiRoots = listSource("src/ui");
  const reachable = new Set<string>();
  const packages = new Set<string>();
  const packageImporters = new Map<string, Set<string>>();
  const queue = [...uiRoots];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (reachable.has(file)) continue;
    reachable.add(file);
    for (const specifier of runtimeSpecifiers(read(file))) {
      if (!specifier.startsWith(".")) {
        packages.add(specifier);
        const importers = packageImporters.get(specifier) ?? new Set<string>();
        importers.add(file);
        packageImporters.set(specifier, importers);
        continue;
      }
      const target = resolveLocal(file, specifier);
      if (target) queue.push(target);
    }
  }

  it("reaches only UI, tax, and approved browser-safe shared modules at runtime", () => {
    const shared = new Set(SHARED_UI.split(" "));
    const browserSafeExport = (file: string) =>
      !EXCLUDED_EXPORT.has(file) &&
      (file === "src/export/amendments/state-amendment-resident-maps.ts" ||
        (/^src\/export\/filing-plan\/filing-plan(?:-[a-z-]+)?\.ts$/.test(file) && file !== "src/export/filing-plan/filing-plan-types.ts") ||
        /^src\/export\/pdf\/pdf-(?:acroform-(?:strings|structure)|raw-(?:lex|objects|strings))\.ts$/.test(file) ||
        file.startsWith("src/export/federal/") ||
        (file.startsWith("src/export/states/") && !file.startsWith("src/export/states/state-reconcile")) ||
        ROOT_EXPORT.test(file));
    const allowed = (file: string) =>
      ["src/ui/", "src/tax/", "src/security/json-guard.ts", "src/parsers/"].some((dir) => file.startsWith(dir)) ||
      /^src\/pipeline\/dedupe(?:-[a-z0-9-]+)?\.ts$/.test(file) ||
      shared.has(file) ||
      browserSafeExport(file);
    const offenders = [...reachable].filter((file) => !allowed(file));
    expect(offenders, "src/ui runtime dependencies must stay within the browser-safe module allowlist").toEqual([]);
  });

  it("imports only the approved browser packages", () => {
    const approved = new Set(["react", "react/jsx-runtime", "react-dom", "react-dom/client", "zod"]);
    const pdfApproved = new Map([
      ["pdf-lib", ["src/security/pdf-unlock.ts", "src/security/pdf-preflight.ts"]],
      ["pdfjs-dist", ["src/ui/upload/browser-pdf-loader.ts"]],
      ["pdfjs-dist/build/pdf.worker.min.mjs?url", ["src/ui/upload/browser-pdf-loader.ts"]],
    ]);
    const offenders = [...packages].filter((name) => !approved.has(name) && !pdfApproved.has(name));
    expect(offenders, "only approved browser packages may enter the cold-entry bundle").toEqual([]);
    const misplaced = [...pdfApproved].flatMap(([name, files]) =>
      [...(packageImporters.get(name) ?? [])].filter((importer) => !files.includes(importer)).map((importer) => `${importer} -> ${name}`),
    );
    expect(misplaced, "PDF dependencies may enter only through their audited modules").toEqual([]);
  });
});

describe("structural invariant: ZDR on every OpenRouter request", () => {
  const networkCallers = (pattern: RegExp) => listSource("src").filter((file) => pattern.test(read(file)));

  it("confines OpenRouter URLs to the two audited client modules and outbound fetches to the gateway module", () => {
    expect(networkCallers(/openrouter\.ai/)).toEqual(["src/ai/decisions.ts", "src/ai/gateway.ts"]);
    expect(networkCallers(/\bfetchFn\(|\bfetchImpl\(/)).toEqual(["src/ai/gateway.ts"]);
    const rawFetch = networkCallers(/(?<![.\w])fetch\(/).filter((file) => /^src\/(?:ai|pipeline|parsers|tax)\//.test(file));
    expect(rawFetch, "call the model through postDecisions or the gateway helpers so ZDR is applied").toEqual([]);
  });

  it("enforces redirect fencing and provider.zdr normalization at the shared transport boundary", () => {
    const gateway = read("src/ai/gateway.ts");
    const calls = [...gateway.matchAll(/\bfetchFn\(url,\s*\{/g)];
    expect(calls.length).toBe(1);
    const open = gateway.indexOf("{", calls[0]!.index!);
    const options = gateway.slice(open, balancedFrom(gateway, open) + 1);
    for (const p of [/\.\.\.\(redirect \? \{ redirect \} : \{\}\)/, /\bbody,/]) expect(options).toMatch(p);
    expect(options.match(/\bredirect\b/g)).toHaveLength(2);
    expect(options).not.toMatch(/\bbody:\s*options\.body\b/);
    for (const p of [/const redirect = gatewayRedirect\(\)/, /function normalizeGatewayJsonBody[\s\S]*?withProviderZdr\(/])
      expect(gateway).toMatch(p);
    const normIdx = gateway.indexOf("const body = normalizeGatewayJsonBody(options.body)");
    expect(normIdx > -1 && normIdx < gateway.indexOf("for (let attempt")).toBe(true);
    for (const file of ["src/ai/decisions.ts", "src/ai/native-pdf/native-pdf-transport.ts"])
      expect(read(file)).toMatch(/JSON\.stringify\(withProviderZdr\(body\)\)/);
  });

  it("registers exported/private request builders, guards wrapper spreads, and enforces provider.zdr: true", () => {
    const aiFiles = listSource("src/ai");
    const builderRe = /(?:export\s+)?(?:async\s+)?function\s+(build\w*RequestBody|requestBody)\b/g;
    const builders = aiFiles.flatMap((file) => [...read(file).matchAll(builderRe)].map((m) => `${file}:${m[1]}`));
    expect(builders).toEqual([
      "src/ai/filed-return-extract.ts:requestBody",
      "src/ai/native-pdf/native-pdf-triage.ts:buildNativeTriageRequestBody",
      "src/ai/native-pdf/native-pdf.ts:buildNativeExtractorRequestBody",
    ]);
    let [wrapperSpreads, providerSites] = [0, 0];
    for (const file of aiFiles) {
      const src = read(file);
      for (const m of src.matchAll(/\.\.\.build\w*RequestBody\s*\(/g)) {
        wrapperSpreads++;
        const close = balancedFrom(src, m.index! + m[0].length - 1, ")");
        expect(src.slice(close + 1, balancedFrom(src, enclosingObjectStart(src, m.index!))), file).not.toMatch(/\bprovider\b|\.\.\./);
      }
      for (const m of src.matchAll(/(?<!\.)\bprovider\s*:\s*/g)) {
        providerSites++;
        const open = m.index! + m[0].length;
        expect(src[open], `${file}: provider must be an object literal ending with zdr: true`).toBe("{");
        const close = balancedFrom(src, open);
        expect(src.slice(open, close + 1), `${file}: provider must end with zdr: true`).toMatch(/zdr:\s*true\s*\}$/);
        expect(src.slice(close + 1, balancedFrom(src, enclosingObjectStart(src, m.index!))), file).not.toMatch(/\.\.\./);
      }
    }
    expect([wrapperSpreads, providerSites]).toEqual([1, 3]);
  });
});

describe("structural invariant: extraction never invents a zero", () => {
  it("has no numeric default, catch, or prefault in any src/ai schema", () => {
    const offenders = scanFiles(listSource("src/ai"), /\.(?:default|catch|prefault)\(\s*-?\d/);
    expect(offenders, "null for blank, 0 only for printed zero; convert in toEngineRecords").toEqual([]);
  });
});

describe("structural invariant: no regex/text-layout IRS PDF form parsers", () => {
  it("forbids searchable-* files and parseSearchable* parsers in src/parsers/ and scripts/dev/", () => {
    const files = ["src/parsers", "scripts/dev"].flatMap((dir) => listSource(dir));
    const bannedNames = files.filter(
      (f) => /^searchable-.*\.ts$/.test(f.split("/").pop()!) || /(?:^|\/)mcp-ingest-(?:pdf|records)\.ts$/.test(f),
    );
    expect(bannedNames, "regex IRS PDF form parsers must never return; structured files + LLM extraction only").toEqual([]);
    const banned = /\bparseSearchable\w*\b|\bSearchable\w*ParseResult\b|\bsplitSearchableFormSections\b|\bisSearchableW2Text\b/;
    expect(scanFiles(files, banned), "no parseSearchable* parsers; PDFs/images go to LLM via needs_ai_or_manual_review").toEqual([]);
  });
});

describe("structural invariant: private and sensitive paths stay out of git", () => {
  it.each([
    "data/private/2025/example.pdf",
    "tests/fixtures/private/2025-golden.json",
    ".env",
    ".env.production",
    "reports/eval.json",
    "node_modules",
    "dist/index.html",
    "statement.pdf",
    "lots.csv",
    "example.taxharness.json",
    "taxharness-workpaper-2025-full.zip",
    "filed-2025-example.json",
    "demo.txf",
    "example.xlsx",
  ])("gitignores %s", (path) => {
    const result = git("check-ignore", "--no-index", "-q", path);
    expect(result.status, `${path} must match a .gitignore rule`).toBe(0);
  });

  it("tracks only allowlisted exceptions to the private-data file rules", () => {
    const listing = git("ls-files", "-z");
    expect(listing.status).toBe(0);
    const forbidden = /^(?:data\/private\/|tests\/fixtures\/private\/|reports\/)|(?:^|\/)\.(?:dev\.vars|env(?:\.[^/]+)?)$|\.(?:pdf|csv)$/i;
    const allowed = new Set([".env.example", "scripts/eval/taxcalcbench/key-corrections.csv"]);
    const tracked = listing.stdout.split("\0").filter((file) => file && !allowed.has(file) && forbidden.test(file));
    expect(tracked, "remove these from git with `git rm --cached`; they must never be committed").toEqual([]);
  });
});

describe("structural invariant: canonical leaf constants stay pure and unduplicated", () => {
  it("keeps leaf modules pure and forbids UI/script copies", () => {
    for (const file of ["src/export/acroform-years.ts", "src/redaction/diagnostic-catalog.ts"]) {
      expect(runtimeSpecifiers(read(file)), `${file} must have zero runtime imports`).toEqual([]);
    }
    const uiPattern =
      /\b(?:export\s+)?const\s+(?:FILING_STATUS_LABELS|TAX_YEARS|ACROFORM_EXPORT_YEAR)\b|<option\s+value=["'](?:single|mfj|hoh|mfs)["']/;
    expect(scanFiles(listSource("src/ui"), uiPattern), "import canonical constants from leaf modules").toEqual([]);
    const fetchForms = read("scripts/dev/fetch-forms.sh");
    expect(fetchForms).not.toMatch(/\b2025\b/);
    expect(fetchForms).toContain("src/export/acroform-years.ts");
  });
});

describe("structural invariant: API routes are registered for hardening and generic errors", () => {
  function extractRoutes(file: string, routerVar: string, prefix: string): string[] {
    const source = read(file);
    const pattern = new RegExp(`\\b${routerVar}\\.(get|post|put|delete|patch)\\(\\s*["']([^"']+)["']`, "g");
    return [...source.matchAll(pattern)]
      .map((m) => {
        const path = `${prefix}${m[2]!}`;
        return `${m[1]!.toUpperCase()} ${path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path}`;
      })
      .sort();
  }

  function mountedApiRoutes(): string[] {
    return [...extractRoutes("src/server/app.ts", "app", "").filter((r) => r.includes(" /api/"))].sort();
  }

  it("registers every /api route so new routes get body caps, loopback guards, and properties-api-hardening coverage", () => {
    const routes = mountedApiRoutes();
    expect(
      routes,
      "new /api route detected: add bodyLimit, loopback guards, and a case in tests/properties-api-hardening.test.ts before registering here",
    ).toEqual([
      "DELETE /api/hub/workspaces/:id",
      "GET /api/hub/workspaces",
      "GET /api/hub/workspaces/:id",
      "GET /api/hub/workspaces/:id/diff",
      "GET /api/hub/workspaces/:id/events",
      "PATCH /api/hub/households/:id",
      "PATCH /api/hub/workspaces/:id",
      "POST /api/calculate",
      "POST /api/export/pdf",
      "POST /api/export/sheet",
      "POST /api/export/txf",
      "POST /api/filed-packet/extract",
      "POST /api/hub/workpaper/verify",
      "POST /api/hub/workspaces",
      "POST /api/hub/workspaces/:id/roll-forward",
      "POST /api/hub/workspaces/:id/workpaper",
      "POST /api/ingest",
    ]);
  });

  it("wires app.onError to genericErrorHandler returning internal_error only", () => {
    expect(read("src/server/app.ts")).toMatch(/\bapp\.onError\(genericErrorHandler\)/);
    expect(read("src/security/headers.ts")).toMatch(/error:\s*["']internal_error["']/);
  });
});

describe("structural invariant: cross-module imports use exposed surfaces and flow down layers", () => {
  const exposed = EXPOSED;
  const layers =
    "src/redaction,src/security,src/tax/core|src/tax/states|src/tax|src/ai,src/export,src/parsers|src/mcp/core,src/pipeline,src/workspace|src/ui|src/server,src/mcp".split(
      "|",
    );
  const componentOf = (file: string): string => {
    if (file.startsWith("src/mcp/core/")) return "src/mcp/core";
    if (file.startsWith("src/tax/core/")) return "src/tax/core";
    if (file.startsWith("src/tax/states/")) return "src/tax/states";
    const parts = file.split("/");
    return parts.length > 2 ? `src/${parts[1]}` : "src/(root)";
  };
  const layerOf = (component: string): number => layers.findIndex((layer) => layer.split(",").includes(component));

  it("enters another module only through its exposed files (src/tax/index.ts or the exposed tax/core/states leaves) and never imports up a layer", () => {
    const missingExposed = [...exposed].flatMap(([dir, list]) =>
      list
        .split(" ")
        .map((f) => `${dir}/${f}`)
        .filter((full) => !existsSync(join(ROOT, full))),
    );
    expect(missingExposed, "remove nonexistent entries from exposed").toEqual([]);
    const offenders: string[] = [];
    for (const file of listSource("src")) {
      for (const specifier of allSpecifiers(read(file))) {
        if (!specifier.startsWith(".")) continue;
        const target = resolveLocal(file, specifier);
        if (!target) continue;
        const from = componentOf(file);
        const to = componentOf(target);
        if (from === to) continue;
        const surfaceOk =
          from === "src/mcp" || (target.startsWith(`${to}/`) && (exposed.get(to) ?? "").split(" ").includes(target.slice(to.length + 1)));
        if (!surfaceOk || layerOf(to) === -1 || layerOf(to) > layerOf(from)) offenders.push(`${file} -> ${target}`);
      }
    }
    expect(offenders, "cross-module imports via exposed surface (src/tax/index.ts or exposed leaves), higher-to-lower only").toEqual([]);
  });

  it("keeps src/tax/states/ free of imports from src/tax/ root (may only import src/tax/core/ and src/tax/states/)", () => {
    const offenders = listSource("src/tax/states").flatMap((file) =>
      allSpecifiers(read(file)).flatMap((spec) => {
        const target = spec.startsWith(".") ? resolveLocal(file, spec) : null;
        return target && /^src\/tax\/(?!core\/|states\/)/.test(target) ? [`${file} -> ${target}`] : [];
      }),
    );
    expect(offenders, "src/tax/states/ may only import from src/tax/core/ and src/tax/states/").toEqual([]);
  });
});

describe("structural invariant: backend layers never import the browser Workbench", () => {
  it("keeps src/{mcp,server,workspace,pipeline,tax,export} off src/ui", () => {
    const backend = ["mcp", "server", "workspace", "pipeline", "tax", "export"].flatMap((dir) => listSource(`src/${dir}`));
    expect(backend.length).toBeGreaterThan(0);
    const offenders = backend.flatMap((file) =>
      allSpecifiers(read(file))
        .filter((specifier) => specifier.startsWith(".") && (resolveLocal(file, specifier) ?? specifier).startsWith("src/ui/"))
        .map((specifier) => `${file} -> ${specifier}`),
    );
    expect(offenders, "move shared domain logic into src/workspace or src/pipeline instead of importing src/ui").toEqual([]);
  });
});

describe("structural invariant: the portable MCP core stays free of Node and local-only modules", () => {
  it("keeps src/mcp/core off node: builtins and off local MCP adapters and src/workspace", () => {
    const offenders = listSource("src/mcp/core").flatMap((file) =>
      allSpecifiers(read(file)).flatMap((s) => {
        const t = s.startsWith(".") ? (resolveLocal(file, s) ?? s) : s;
        return s.startsWith("node:") || /(?:^|\/)workspace\//.test(t) || /^src\/mcp\/(?!core\/)/.test(t) ? [`${file} -> ${s}`] : [];
      }),
    );
    expect(offenders).toEqual([]);
  });
});

describe("structural invariant: federal engine modules read taxParamsFor instead of branching on filingStatus", () => {
  it("forbids filingStatus equality or switch branches in core federal calculation modules", () => {
    const allowed = new Set([
      "src/tax/earned-income-credit-review.ts",
      "src/tax/guards.ts",
      "src/tax/core/params.ts",
      "src/tax/scope-fences.ts",
    ]);
    const federalFiles = listSource("src/tax").filter((file) => !file.startsWith("src/tax/states/") && !allowed.has(file));
    const offenders = scanFiles(federalFiles, /\bfilingStatus\s*[!=]==|\bswitch\s*\([^)]*filingStatus/);
    expect(offenders, "use taxParamsFor(taxYear, filingStatus), not filingStatus branches").toEqual([]);
  });
});

describe("structural invariant: agent instructions stay minimal and executable-first", () => {
  it("keeps AGENTS.md under 2500 bytes and validates skills/*/SKILL.md frontmatter", () => {
    const agentsBytes = Buffer.byteLength(read("AGENTS.md"), "utf8");
    expect(agentsBytes, "keep AGENTS.md <=2500 bytes; prefer lints/types/tests over prose").toBeLessThanOrEqual(2500);

    const skillDir = join(ROOT, "skills");
    expect(existsSync(skillDir), "skills/ directory must exist").toBe(true);
    const skillDirs = readdirSync(skillDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(skillDirs.length).toBeGreaterThan(0);
    for (const dirName of skillDirs) {
      const file = `skills/${dirName}/SKILL.md`;
      expect(existsSync(join(ROOT, file)), `${file} must exist`).toBe(true);
      const match = read(file).match(/^---\r?\n([\s\S]*?)\r?\n---/);
      expect(match, `${file} must declare YAML frontmatter`).not.toBeNull();
      const frontmatter = parse(match?.[1] ?? "");
      expect(frontmatter?.name, file).toBe(dirName);
      expect(frontmatter?.description, file).toMatch(/\S/);
      if (dirName === "file-return") expect(frontmatter["disable-model-invocation"], file).toBe(true);
    }
    expect(skillDirs).toContain("file-return");
  });
});

describe("structural invariant: living docs stay bounded and free of changelogs", () => {
  it("keeps docs/VERIFICATION_GAPS.md <= 12000 bytes without Verified Today or changelog prose", () => {
    const gaps = read("docs/VERIFICATION_GAPS.md");
    expect(Buffer.byteLength(gaps, "utf8"), "keep docs/VERIFICATION_GAPS.md <= 12000 bytes").toBeLessThanOrEqual(12000);
    expect(gaps).not.toContain("## 1. Verified Today");
    expect(gaps).not.toContain("- **Verified:**");
    expect(gaps).not.toContain("### Changelog");
  });

  it("keeps docs/ROADMAP.md <= 8000 bytes and ticks only whole named initiatives", () => {
    const roadmap = read("docs/ROADMAP.md");
    expect(Buffer.byteLength(roadmap, "utf8"), "keep docs/ROADMAP.md <= 8000 bytes").toBeLessThanOrEqual(8000);
    const ticked = roadmap.split("\n").filter((line) => /\[[xX]\]/.test(line));
    expect(ticked.filter((line) => !/^- \[x\] \*\*[^*]+:\*\* \S/.test(line))).toEqual([]);
  });
});

describe("structural invariant: src/ stays free of TypeScript escape hatches", () => {
  it("forbids as any, : any, @ts-ignore, @ts-nocheck, and @ts-expect-error in src/", () => {
    const pattern = /\bas\s+any\b|:\s*any\b|<\s*any\s*>|,\s*any\s*>|\bany\[\]|@ts-(?:ignore|nocheck|expect-error)\b/;
    expect(scanFiles(listSource("src"), pattern), "use narrow types/guards/Zod instead of any or @ts-* suppressions").toEqual([]);
  });

  it("ratchets `as unknown as` in src/ so double casts never spread", () => {
    const sites = scanFiles(listSource("src"), /\bas\s+unknown\s+as\b/);
    expect(sites, `remove double casts: ${sites.join(", ")}`).toEqual([]);
  });
});

describe("structural invariant: src/tax stays a pure deterministic functional core", () => {
  const taxFiles = listSource("src/tax");

  it("reaches only src/tax and zod at runtime", () => {
    const badFiles: string[] = [];
    const badPackages: string[] = [];
    for (const file of taxFiles) {
      for (const specifier of runtimeSpecifiers(read(file))) {
        if (!specifier.startsWith(".")) {
          if (specifier !== "zod") badPackages.push(`${file} -> ${specifier}`);
          continue;
        }
        const target = resolveLocal(file, specifier);
        if (target && !target.startsWith("src/tax/")) badFiles.push(`${file} -> ${target}`);
      }
    }
    expect(badFiles, "src/tax must not import server, UI, AI, or IO modules").toEqual([]);
    expect(badPackages, "src/tax may depend only on zod at runtime").toEqual([]);
  });

  it("never invokes wall-clock time, randomness, network fetch, or WebCrypto", () => {
    const impure =
      /\b(?:Date\.now|Math\.random|performance\.now|crypto\.)|\bnew\s+Date\(\s*\)|\b(?:window|globalThis)\.fetch\(|(?<![.\w])fetch\(/;
    expect(
      scanFiles(taxFiles, impure),
      "keep src/tax deterministic; pass inputs explicitly instead of reading clocks, RNG, or network",
    ).toEqual([]);
  });
});

describe("structural invariant: UI network boundaries", () => {
  it("confines every fetch() call under src/ui/ to src/ui/shared/local-client.ts", () => {
    const callers = listSource("src/ui").filter((file) => /\b(?:window|globalThis)\.fetch\(|(?<![.\w])fetch\(/.test(read(file)));
    expect(callers, "route all browser HTTP calls through src/ui/shared/local-client.ts so loopback headers apply").toEqual([
      "src/ui/shared/local-client.ts",
      "src/ui/workbench/local-bridge.ts",
    ]);
  });
});

describe("structural invariant: formal verification avoids fake-proof smells", () => {
  const formalDir = "formal";
  const z3Modules = readdirSync(join(ROOT, formalDir, "z3"))
    .filter((name) => name.endsWith(".py"))
    .sort()
    .map((name) => `${formalDir}/z3/${name}`);

  it("keeps a single Z3 AST without duplicate *_py() or concrete rounding mirrors", () => {
    expect(z3Modules.length).toBeGreaterThan(0);
    const mirrorRe = /^\s*def\s+(?:\w+_py|_?line_int)\s*\(|\(\s*(?:abs\([^)]+\)|[\w.]+)\s*\+\s*50\s*\)\s*\/\/\s*100/;
    expect(scanFiles(z3Modules, mirrorRe), "use concrete_cents() on Z3 AST instead of Python mirrors").toEqual([]);
  });

  it("requires at least one expect_counterexample() call in every formal/z3/*.py module calling prove()", () => {
    const missingMutants = z3Modules.filter((file) => /\bprove\s*\(/.test(read(file)) && !/\bexpect_counterexample\s*\(/.test(read(file)));
    expect(missingMutants, "every formal/z3/*.py module calling prove() must call expect_counterexample()").toEqual([]);
  });

  it("forbids self-tautological src/ oracle imports in export and state checkers", () => {
    const exportSrc = listSource(`${formalDir}/export`).map(read).join("\n");
    expect(exportSrc).not.toMatch(/\b(?:hsaScheduleTwoAmounts|taxableAmountFor1099R|isIraDistribution|isCoveredTraditionalDistribution)\b/);
    const stateSrc = read(`${formalDir}/states/check-state-tax.ts`);
    const fnStart = stateSrc.indexOf("function verifyApportionmentAndOstc");
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = stateSrc.indexOf("\nfunction ", fnStart + 1);
    const fnBody = fnEnd === -1 ? stateSrc.slice(fnStart) : stateSrc.slice(fnStart, fnEnd);
    expect(fnBody, "use an independent BigInt oracle in verifyApportionmentAndOstc").not.toMatch(/\bapplyRationalRate\b/);
  });

  it("forbids post-hoc string-literal and mock-body mutant theater in TS formal checkers", () => {
    const theater = /assert\.throws\(\s*\(\)\s*=>\s*assert\.equal\(\s*["']|\b(?:injectRawIdentifier|stripProviderZdr)\b/;
    expect(scanFiles(listSource(formalDir), theater), "remove fake mutant theater in TS formal checkers").toEqual([]);
  });
});

describe("structural invariant: tests verify real behavior without mock, source-grep, or weak-assertion smells", () => {
  const testFiles = listSource("tests").filter(
    (file) => /\.test\.tsx?$/.test(file) && file !== "tests/infra/structural-invariants.test.ts",
  );
  const scanLines = (pattern: RegExp) => scanFiles(testFiles, pattern);

  it("forbids vi.mock, snapshot matchers, and literal-vs-literal tautologies in tests/", () => {
    expect(scanLines(/\bvi\.mock\s*\(/), "do not use vi.mock; pass explicit seams or real harnesses").toEqual([]);
    expect(scanLines(/\.toMatch(?:Inline)?Snapshot\s*\(/), "assert explicit values or invariants instead of snapshots").toEqual([]);
    const tautology =
      /\bexpect\(\s*(?:true|false|null|undefined|-?\d+(?:\.\d+)?|["'][^"']*["'])\s*\)\.(?:toBe|toEqual|toStrictEqual)\(\s*(?:true|false|null|undefined|-?\d+(?:\.\d+)?|["'][^"']*["'])\s*\)/;
    expect(scanLines(tautology), "remove literal-vs-literal tautology assertions").toEqual([]);
  });

  it("forbids readFileSync of src/ paths in tests/", () => {
    const offenders = testFiles.filter((file) => {
      const source = read(file);
      return /\breadFileSync\b/.test(source) && /\b(?:readFileSync|resolve|join)\([^\n]*["'`](?:\.\.\/)*src(?:\/|["'`])/.test(source);
    });
    expect(offenders, "structural rules belong in tests/infra/structural-invariants.test.ts").toEqual([]);
  });

  it("enforces src/ui bundle boundary (no eval, pdf-lib, filing-pack, parsers, tax barrels, or node/bun builtins)", () => {
    const uiFiles = listSource("src/ui");
    expect(uiFiles.length).toBeGreaterThan(0);
    const offenders = uiFiles.flatMap((file) =>
      allSpecifiers(read(file)).flatMap((spec) => {
        const target = spec.startsWith(".") ? resolveLocal(file, spec) : null;
        const bad =
          spec.includes("/eval/") ||
          spec.includes("pdf-lib") ||
          spec.includes("filing-pack") ||
          /^(?:node|bun):/.test(spec) ||
          target === "src/tax/engine.ts" ||
          target === "src/tax/states/index.ts" ||
          (target === "src/parsers/index.ts" && file !== "src/ui/upload/local-ingest.ts") ||
          (target?.startsWith("src/parsers/") &&
            !/^src\/parsers\/(?:carryforward|pdf-layout-grid|pdf-text-pages|zip|index)\.ts$/.test(target));
        return bad ? [`${file} -> ${target ?? spec}`] : [];
      }),
    );
    expect(offenders).toEqual([]);
  });

  it("forbids weak truthy and defined matchers in tests/", () => {
    expect(scanLines(/\.toBeTruthy\s*\(/), "assert concrete values or formats instead of .toBeTruthy()").toEqual([]);
    expect(scanLines(/\.toBeDefined\s*\(/), "assert concrete values instead of weak defined matchers").toEqual([]);
  });
});

describe("structural invariant: test filenames describe domains", () => {
  it("forbids chronological wave/round/track/tier/pr test filenames", () => {
    const pattern = /(?:^|\/)[^/]*-(?:wave|round\d|track\d|tier\d|pr\d)[^/]*\.test\.tsx?$/;
    expect(listSource("tests").filter((file) => pattern.test(file))).toEqual([]);
  });
  it("uses dark-theme tokens and full-width .control-advanced chevron in workspace.css", () => {
    const readCss = (file: string): string =>
      read(file).replace(/^@import\s+["']([^"']+)["'];\s*$/gm, (_, rel: string) =>
        readCss(`${file.slice(0, file.lastIndexOf("/") + 1)}${rel.replace(/^\.\//, "")}`),
      );
    const css = readCss("src/ui/workbench/workspace.css"),
      styles = read("src/ui/styles/base.css");
    for (const p of [
      /\.local-only-parse-note\s*\{[^}]*color:\s*var\(--success\);/s,
      /\.control-advanced > summary::before/,
      /\.control-advanced\[open\] > summary::before/,
    ])
      expect(css).toMatch(p);
    expect(css).toMatch(
      /@media \(min-width: 640px\)\s*\{[\s\S]*?\.control-wide\s*\{\s*grid-column:\s*auto;\s*\}[\s\S]*?\.control-advanced\s*\{\s*grid-column:\s*1 \/ -1;\s*\}/,
    );
    for (const p of [/--muted-foreground:\s*#b4b4bd;/, /--subtle-foreground:\s*#94949e;/, /--placeholder-foreground:\s*#94949e;/])
      expect(styles).toMatch(p);
    expect(styles.match(/--badge-(?:accent|success|warning|danger)-(?:border|bg|fg):/g)).toHaveLength(12);
    expect([
      ...styles.matchAll(
        /\.badge-(accent|success|warning|danger)\s*\{[^}]*var\(--badge-\1-border\);[^}]*var\(--badge-\1-bg\);[^}]*var\(--badge-\1-fg\);/gs,
      ),
    ]).toHaveLength(4);
    expect(css).toMatch(
      /\.file-chip-remove\s*\{[^}]*width:\s*1\.75rem;[^}]*height:\s*1\.75rem;[^}]*min-width:\s*24px;[^}]*min-height:\s*24px;/s,
    );
  });
});
