import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

interface SecretRule {
  name: string;
  pattern: RegExp;
  placeholderOk?: boolean;
}

const RULES: SecretRule[] = [
  { name: "private-key", pattern: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g },
  { name: "openrouter-key", pattern: /\bsk-or-v1-[A-Za-z0-9]{32,}/g },
  { name: "openai-key", pattern: /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/g },
  { name: "aws-access-key-id", pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "github-token", pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/g },
  { name: "slack-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{16,}/g },
  { name: "google-api-key", pattern: /\bAIza[A-Za-z0-9_-]{35}\b/g },
  {
    name: "secret-assignment",
    pattern:
      /[A-Za-z0-9_]{0,40}?(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD)[A-Za-z0-9_]{0,40}?\s*[:=]\s*(?<q>["'])(?<value>\$\{\{[^\r\n}]{12,}\}\}|[^"'\s]{16,})\k<q>/gi,
    placeholderOk: true,
  },
];

const GENERIC_SKIP_PREFIXES = ["formal/"];
const GENERIC_SKIP_TESTS_PREFIX = "tests/";
const PLACEHOLDER = /replace|example|placeholder|your[-_]|xxxx|test|fake|dummy|stub|sample|local|parity|none|null|undefined/i;
const TEMPLATE_EXPR = /^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_-]*)*$/;
const SECRET_BASENAMES = new Set([".env", ".dev.vars", ".env.local", ".env.production", ".envrc"]);
const PRIVATE_DIR_PREFIXES = ["data/private/", "tests/fixtures/private/"];
const SKIP_PATHS = new Set(["scripts/lint/lint-secrets.ts", ".gitleaks.toml", "bun.lock"]);
const SKIP_DIRS = new Set(["node_modules", "dist", ".git"]);
const MAX_FILE_BYTES = 1_000_000;

function isIdentStart(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  return (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_";
}

function isIdentPart(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

export function isPureVariableExpansion(value: string): boolean {
  if (value.length === 0) return false;
  if (value.startsWith("${{") && value.endsWith("}}")) {
    return TEMPLATE_EXPR.test(value.slice(3, -2).trim());
  }
  let pos = 0;
  let openBraces = 0;
  while (true) {
    if (value[pos] !== "$") return false;
    pos++;
    if (pos >= value.length) return false;
    if (value[pos] !== "{") {
      if (!isIdentStart(value[pos])) return false;
      pos++;
      while (pos < value.length && isIdentPart(value[pos])) pos++;
      break;
    }
    openBraces++;
    pos++;
    if (!isIdentStart(value[pos])) return false;
    pos++;
    while (pos < value.length && isIdentPart(value[pos])) pos++;
    if (pos >= value.length) return false;
    if (value[pos] === "}") {
      pos++;
      openBraces--;
      break;
    }
    if (value[pos] === ":") pos++;
    const op = value[pos];
    if (op !== "-" && op !== "=" && op !== "+" && op !== "?") return false;
    pos++;
    if (pos >= value.length) return false;
    if (value[pos] === "}") {
      pos++;
      openBraces--;
      break;
    }
  }
  while (openBraces > 0) {
    if (value[pos] !== "}") return false;
    pos++;
    openBraces--;
  }
  return pos === value.length;
}

export interface Finding {
  file: string;
  line: number;
  column: number;
  rule: string;
  preview: string;
}

export function isSecretFilename(file: string): boolean {
  const normalized = file.replace(/\\/g, "/").replace(/^\.\//, "");
  if (PRIVATE_DIR_PREFIXES.some((prefix) => normalized.startsWith(prefix))) return true;
  const base = normalized.split("/").at(-1) ?? normalized;
  if (base.endsWith(".example")) return false;
  return base === ".env" || base.startsWith(".env.") || base === ".envrc" || base === ".dev.vars" || base.startsWith(".dev.vars.");
}

export function scanFilenames(files: string[]): Finding[] {
  return files
    .filter((file) => isSecretFilename(file))
    .map((file) => ({
      file,
      line: 1,
      column: 1,
      rule: "secret-file-committed",
      preview: `${file.split("/").at(-1)} (secret file must not be committed)`,
    }));
}

export function isSkippedPath(file: string): boolean {
  if (SKIP_PATHS.has(file)) return true;
  const parts = file.split("/");
  if (parts.some((part) => SKIP_DIRS.has(part))) return true;
  const base = parts.at(-1) ?? file;
  if (base.endsWith(".lock")) return true;
  return SECRET_BASENAMES.has(base);
}

interface CompiledSecretRule extends SecretRule {
  check: RegExp;
}

const COMPILED_RULES: CompiledSecretRule[] = RULES.map((rule) => ({
  ...rule,
  check: new RegExp(rule.pattern.source, rule.pattern.flags.replace("g", "")),
}));
const SPECIFIC_RULES = COMPILED_RULES.filter((rule) => !rule.placeholderOk);
const GENERIC_RULES = COMPILED_RULES.filter((rule) => rule.placeholderOk);
const SPECIFIC_PREFILTER = new RegExp(SPECIFIC_RULES.map((rule) => `(?:${rule.pattern.source})`).join("|"));
const GENERIC_PREFILTER = /(?:API[_-]?KEY|SECRET|TOKEN|PASSWORD)/i;

export function scanText(file: string, text: string): Finding[] {
  const genericSkipped = GENERIC_SKIP_PREFIXES.some((prefix) => file.startsWith(prefix)) || file.startsWith(GENERIC_SKIP_TESTS_PREFIX);
  const hasSpecific = SPECIFIC_PREFILTER.test(text);
  const hasGeneric = !genericSkipped && GENERIC_PREFILTER.test(text);
  if (!hasSpecific && !hasGeneric) return [];

  const activeRules: CompiledSecretRule[] = [];
  if (hasSpecific) {
    for (const rule of SPECIFIC_RULES) {
      if (rule.check.test(text)) activeRules.push(rule);
    }
  }
  if (hasGeneric) {
    for (const rule of GENERIC_RULES) {
      if (rule.check.test(text)) activeRules.push(rule);
    }
  }
  if (activeRules.length === 0) return [];

  const findings: Finding[] = [];
  const lines = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    for (const rule of activeRules) {
      if (rule.placeholderOk && line.length > 5000) continue;
      for (const match of line.matchAll(rule.pattern)) {
        const value = match.groups?.value ?? match[0];
        if (rule.placeholderOk && (PLACEHOLDER.test(value) || isPureVariableExpansion(value))) continue;
        findings.push({
          file,
          line: i + 1,
          column: match.index + 1,
          rule: rule.name,
          preview: `${value.slice(0, 4)}…(${value.length} chars)`,
        });
      }
    }
  }
  return findings;
}

export function listFiles(staged: boolean): string[] {
  const args = staged ? ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR"] : ["ls-files", "-z"];
  const out = execFileSync("git", args, { encoding: "utf8" });
  return out.split("\0").filter(Boolean).sort();
}

function readStagedBlob(file: string): string {
  return execFileSync("git", ["show", `:${file}`], { encoding: "utf8", maxBuffer: MAX_FILE_BYTES * 4 });
}

export function scanFiles(files: string[], staged: boolean): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const base = file.split("/").at(-1) ?? file;
    const baseIsSecret = SECRET_BASENAMES.has(base) || isSecretFilename(file);
    if (baseIsSecret) {
      findings.push({ file, line: 1, column: 1, rule: "secret-file-committed", preview: `${base} (secret file must not be committed)` });
      continue;
    }
    if (isSkippedPath(file)) continue;
    let text: string;
    try {
      if (staged) {
        text = readStagedBlob(file);
        if (Buffer.byteLength(text, "utf8") > MAX_FILE_BYTES) continue;
      } else {
        if (statSync(file).size > MAX_FILE_BYTES) continue;
        text = readFileSync(file, "utf8");
      }
    } catch (error) {
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code === "ENOENT") continue;
      findings.push({
        file,
        line: 1,
        column: 1,
        rule: "secret-scan-read-error",
        preview: `failed to read file for secret scan: ${error instanceof Error ? error.message.slice(0, 160) : String(error).slice(0, 160)}`,
      });
      continue;
    }
    if (text.includes("\0")) continue;
    findings.push(...scanText(file, text));
  }
  return findings;
}

function main(): void {
  const staged = process.argv.includes("--staged");
  const filenamesOnly = process.argv.includes("--filenames-only");
  const files = listFiles(staged);
  const findings = filenamesOnly ? scanFilenames(files) : scanFiles(files, staged);
  if (findings.length > 0) {
    for (const finding of findings) {
      console.error(`${finding.file}:${finding.line}:${finding.column} [${finding.rule}] ${finding.preview}`);
    }
    console.error(
      `secret-scan: ${findings.length} finding(s) in ${files.length} file(s). Remove the secret, rotate it if it was ever real, and re-stage.`,
    );
    process.exit(1);
  }
  console.log(
    `secret-scan: clean (${files.length} file(s) scanned, built-in fallback rules; install gitleaks via 'make install-gitleaks' for full rulesets)`,
  );
}

if (import.meta.main) main();
