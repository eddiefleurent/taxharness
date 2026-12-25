import os from "node:os";

export interface StderrExcerptOptions {
  maxLines?: number;
  maxChars?: number;
  cwd?: string;
}

const DEFAULT_MAX_LINES = 5;
const DEFAULT_MAX_CHARS = 400;
const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");
const CONTROL_CHAR_RE = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`, "g");
const UNIX_PATH_RE = /\/(?:Users|home|tmp|var|private|opt|root|app)(?:\/[^\s:'",)\]]+)+/g;
const WINDOWS_PATH_RE = /[A-Za-z]:\\[^\s:'",)\]]+/g;
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const SECRET_TOKEN_RE = /\b(?:sk|ghp|gho|github_pat)_[A-Za-z0-9_-]{8,}\b|\bsk-[A-Za-z0-9_-]{12,}\b/g;
const SSN_RE = /\b\d{3}-\d{2}-\d{4}\b/g;
const GHA_NEWLINE_ESCAPE_RE = /%0[ad]/gi;

export function isFailOnStderrEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.TAXHARNESS_FAIL_ON_STDERR === "1";
}

export function resolveVitestExitCode(exitCode: number, stderrText: string, failOnStderr: boolean): number {
  if (exitCode !== 0) return exitCode;
  if (failOnStderr && stderrText.trim().length > 0) return 1;
  return 0;
}

export function evaluateVitestStderr(
  exitCode: number,
  stderrText: string,
  failOnStderr: boolean,
): { exitCode: number; unexpectedStderr: boolean } {
  const finalCode = resolveVitestExitCode(exitCode, stderrText, failOnStderr);
  return { exitCode: finalCode, unexpectedStderr: exitCode === 0 && finalCode !== 0 };
}

function redactStderrLine(line: string, cwd: string): string {
  let sanitized = line.replace(ANSI_ESCAPE_RE, "").replace(CONTROL_CHAR_RE, " ");
  for (const [prefix, replacement] of [
    [cwd, "<repo>"],
    [os.homedir(), "<home>"],
    [os.tmpdir(), "<tmp>"],
  ] as const) {
    if (prefix.length > 1) {
      sanitized = sanitized.split(prefix).join(replacement);
    }
  }
  return sanitized
    .replace(UNIX_PATH_RE, "<path>")
    .replace(WINDOWS_PATH_RE, "<path>")
    .replace(BEARER_TOKEN_RE, "Bearer <redacted>")
    .replace(SECRET_TOKEN_RE, "<redacted>")
    .replace(SSN_RE, "<redacted>")
    .replace(GHA_NEWLINE_ESCAPE_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatStderrExcerpt(stderrText: string, options: StderrExcerptOptions = {}): string {
  const maxLines = Math.max(1, options.maxLines ?? DEFAULT_MAX_LINES);
  const maxChars = Math.max(16, options.maxChars ?? DEFAULT_MAX_CHARS);
  const cwd = options.cwd ?? process.cwd();
  const nonEmpty = stderrText
    .split(/\r?\n/)
    .map((line) => redactStderrLine(line, cwd))
    .filter((line) => line.length > 0);
  if (nonEmpty.length === 0) return "";
  const joined = nonEmpty.slice(0, maxLines).join(" | ");
  const truncated = nonEmpty.length > maxLines;
  if (joined.length <= maxChars) {
    if (!truncated) return joined;
    const suffix = ` (+${nonEmpty.length - maxLines} more)`;
    return joined.length + suffix.length <= maxChars ? `${joined}${suffix}` : `${joined.slice(0, maxChars - 3)}...`;
  }
  return `${joined.slice(0, maxChars - 3)}...`;
}

export function formatUnexpectedStderrAnnotation(stderrText: string, options: StderrExcerptOptions = {}): string {
  const excerpt = formatStderrExcerpt(stderrText, options);
  return excerpt.length > 0
    ? `::error::Unexpected stderr output during Vitest run: ${excerpt}`
    : "::error::Unexpected stderr output during Vitest run";
}
