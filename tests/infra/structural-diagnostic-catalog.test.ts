import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STATIC_DIAGNOSTIC_MESSAGES } from "../../src/redaction/diagnostic-catalog.js";

const ROOT = process.cwd();
const SOURCE_FILE = /\.(?:ts|tsx)$/;
const IMPORT_PATTERN =
  /(?:^|\n)[ \t]*(?:import|export)\s+(type\s+)?(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

function listSource(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listSource(path));
    else if (SOURCE_FILE.test(entry.name)) files.push(path);
  }
  return files.sort();
}

const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

function scanFiles(files: readonly string[], pattern: RegExp): string[] {
  return files.flatMap((file) =>
    read(file)
      .split(/\r?\n/)
      .flatMap((line, index) => (pattern.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : [])),
  );
}

function runtimeSpecifiers(source: string): string[] {
  return [...source.matchAll(IMPORT_PATTERN)].flatMap((match) => (match[1] || !(match[2] ?? match[3]) ? [] : [match[2] ?? match[3] ?? ""]));
}

describe("structural invariant: shared sanitizer diagnostic catalog", () => {
  it("centralizes sanitizer warning messages and caller-label keys in src/redaction/diagnostic-catalog.ts", () => {
    const dupPattern =
      /\b(?:FINDING_MESSAGES|STATIC_MCP_WARNING_MESSAGES|STATIC_DIAGNOSTIC_MESSAGES|ALIAS_LABELS|CALLER_LABEL_KEYS|CALLER_LABEL_POLICIES)\s*[:=]/;
    const sanitizerDirs = [...listSource("src/mcp/core"), ...listSource("src/pipeline/input")];
    expect(scanFiles(sanitizerDirs, dupPattern), "import warning messages and label keys from src/redaction/diagnostic-catalog.ts").toEqual(
      [],
    );
    for (const file of ["src/mcp/core/sanitize.ts", "src/pipeline/input/sanitize.ts"]) {
      expect(runtimeSpecifiers(read(file))).toContain("../../redaction/diagnostic-catalog.js");
    }
    const idMember =
      /\.(?:id|payer|broker|employer|name|securityKey|assetKey|lotId|reportedLotId|csvLotId|lossLotId|replacementLotId|replacementId|dateAcquired|dateSold)\b/;
    const missingCatalog: string[] = [];
    for (const file of listSource("src/tax")) {
      const source = read(file);
      const localAliases = new Set(
        [...source.matchAll(/\bconst\s+([A-Za-z_]\w*)\s*=[^\n;]*\.(?:id|name|payer|broker|employer|description|symbol|cusip)\b/g)].map(
          (match) => match[1] ?? "",
        ),
      );
      for (const match of source.matchAll(/\{\s*code:\s*["']([A-Z][A-Z0-9_]+)["']\s*,\s*message:\s*`([^`]*)`/g)) {
        const code = match[1] ?? "";
        const exprs = [...(match[2] ?? "").matchAll(/\$\{([^}]+)\}/g)].map((expr) => (expr[1] ?? "").trim());
        if (exprs.some((expr) => idMember.test(expr) || localAliases.has(expr)) && !Object.hasOwn(STATIC_DIAGNOSTIC_MESSAGES, code)) {
          missingCatalog.push(`${file}:${code}`);
        }
      }
    }
    expect(missingCatalog, "add static PII-free message to STATIC_DIAGNOSTIC_MESSAGES in src/redaction/diagnostic-catalog.ts").toEqual([]);
  });

  it("routes MCP readiness and filing-plan coded diagnostic lists through sanitizeDiagnostics and shares tax-ID patterns", () => {
    const inputDiagnostics = read("src/mcp/core/input-diagnostics.ts");
    expect(runtimeSpecifiers(inputDiagnostics)).toContain("./sanitize.js");
    expect(inputDiagnostics).toMatch(/\bsanitizeDiagnostics\(\s*readiness\.reasons\b/);
    expect(inputDiagnostics).not.toMatch(/readiness\.reasons\.map\(/);

    const filingTools = read("src/mcp/core/filing-tools.ts");
    expect(runtimeSpecifiers(filingTools)).toContain("./sanitize.js");
    expect(filingTools).toMatch(/\bsanitizeDiagnostics\(\s*plan\.blockingReasons\b/);
    expect(filingTools).toMatch(/\bsanitizeDiagnostics\(\s*plan\.manualSteps\b/);
    expect(filingTools).toMatch(/\bsanitizeDiagnostics\(\s*mcpReturnWarnings\(\s*input\s*,\s*result\.warnings\s*\)/);

    const exportTools = read("src/mcp/core/export-tools.ts");
    expect(exportTools).toMatch(/\bsanitizeDiagnostics\(\s*gate\.readiness\.reasons\b/);
    expect(exportTools).toMatch(/\bsanitizeDiagnostics\(\s*mcpReturnWarnings\(\s*input\s*,\s*result\.warnings\s*\)/);

    const reasoningTools = read("src/mcp/core/reasoning-tools.ts");
    expect(reasoningTools).toMatch(/\breadinessReport\(/);
    expect(reasoningTools).toMatch(/\bsanitizeDiagnostics\(\s*result\.warnings\b/);

    const mcpSanitize = read("src/pipeline/input/sanitize.ts");
    expect(runtimeSpecifiers(mcpSanitize)).toContain("../../redaction/tax-ids.js");
  });
});
