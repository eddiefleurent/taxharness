#!/usr/bin/env bun
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runStdioServer } from "../mcp/server.js";
import { LOCAL_INGEST_CONCURRENCY } from "../pipeline/index.js";
import { applySecurityHeaders, decodePathname, isLoopbackUrl, localApiGuard, localHostGuard } from "../security/index.js";
import { defaultWorkspaceRoot } from "../workspace/store.js";
import { createApp } from "./app.js";
import { buildIdentity, readDistBuild, readServerSourceStamp } from "./build.js";
import { distFilePath, loadLocalTemplate } from "./paths.js";

const DEFAULT_PORT = 8787;
const DEFAULT_HOST = "127.0.0.1";

const USAGE = [
  "Usage: taxharness [options]",
  "       taxharness mcp [--tool-mode <compact|full>] [--no-ui-bridge]",
  "",
  "Commands:",
  "  mcp             Run the local stdio MCP server",
  "",
  "Options:",
  "  --port <port>   Port to listen on (1-65535; default 8787 or TAXHARNESS_PORT/PORT)",
  "  --host <host>   Host to bind (default 127.0.0.1)",
  "  --help, -h      Show this help message",
  "  --version, -v   Show version and exit",
].join("\n");

export class CliUsageError extends Error {}

export interface LocalServerConfig {
  port: number;
  host: string;
  help: boolean;
  version: boolean;
  packageRoot: string;
}

interface RecordedBuild {
  build?: string;
  assets?: string[];
  source?: string;
  error?: string;
}

function isMissingValue(value: string | undefined): boolean {
  return value === undefined || value.startsWith("--");
}

function parsePort(raw: string, source: string): number {
  const trimmed = raw.trim();
  if (!/^[0-9]+$/.test(trimmed)) {
    throw new CliUsageError(`Invalid ${source} ${JSON.stringify(raw)}: expected a numeric port between 1 and 65535.`);
  }
  const port = Number(trimmed);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new CliUsageError(`Invalid ${source} ${JSON.stringify(raw)}: port must be an integer between 1 and 65535.`);
  }
  return port;
}

function packageRootFor(env: Readonly<Record<string, string | undefined>>): string {
  const override = env.TAXHARNESS_PACKAGE_ROOT?.trim();
  if (override) return resolve(override);
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

export function parseLocalServerArgs(
  argv: readonly string[] = process.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = process.env,
): LocalServerConfig {
  let portFlag: string | undefined;
  let hostFlag: string | undefined;
  let help = false;
  let version = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--version" || arg === "-v") {
      version = true;
      continue;
    }
    if (arg === "--port") {
      const value = argv[index + 1];
      if (isMissingValue(value)) throw new CliUsageError("Missing value for --port.");
      portFlag = value;
      index++;
      continue;
    }
    if (arg.startsWith("--port=")) {
      portFlag = arg.slice("--port=".length);
      continue;
    }
    if (arg === "--host") {
      const value = argv[index + 1];
      if (isMissingValue(value)) throw new CliUsageError("Missing value for --host.");
      hostFlag = value;
      index++;
      continue;
    }
    if (arg.startsWith("--host=")) {
      hostFlag = arg.slice("--host=".length);
      continue;
    }
    throw new CliUsageError(`Unknown option: ${arg}`);
  }
  const packageRoot = packageRootFor(env);
  if (help || version) return { port: DEFAULT_PORT, host: DEFAULT_HOST, help, version, packageRoot };
  const envPort = env.TAXHARNESS_PORT ?? env.PORT;
  const portSource = portFlag !== undefined ? "--port" : env.TAXHARNESS_PORT !== undefined ? "TAXHARNESS_PORT" : "PORT";
  const portRaw = portFlag ?? envPort;
  const port = portRaw === undefined ? DEFAULT_PORT : parsePort(portRaw, portSource);
  const host = (hostFlag ?? DEFAULT_HOST).trim();
  if (host.length === 0) throw new CliUsageError("Invalid --host: expected a non-empty hostname or address.");
  if (/[/?#@\\\s]/.test(host) || !isLoopbackUrl(`http://${host.includes(":") && !host.startsWith("[") ? `[${host}]` : host}`)) {
    throw new CliUsageError(`Invalid --host ${JSON.stringify(host)}: only loopback hosts (127.0.0.1, localhost, ::1) are allowed.`);
  }
  return { port, host: host.replace(/^\[|\]$/g, ""), help: false, version: false, packageRoot };
}

export function formatCliVersion(packageRoot: string): string {
  const raw = readFileSync(join(packageRoot, "package.json"), "utf8");
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed === "object" && parsed !== null) {
    const name = "name" in parsed && typeof parsed.name === "string" ? parsed.name : "taxharness";
    const version = "version" in parsed && typeof parsed.version === "string" ? parsed.version : "0.0.0";
    return `${name} ${version}`;
  }
  return "taxharness 0.0.0";
}

export function formatListenError(error: unknown, host: string, port: number): string | null {
  if (!isErrno(error, "EADDRINUSE")) return null;
  const displayHost = host.includes(":") ? `[${host}]` : host;
  return `Port ${port} on ${displayHost} is already in use. Stop the other process or restart with \`taxharness --port <other>\`.`;
}

const GENERIC_HEALTH_BUILD_ERROR = "local build is unavailable; check server logs and run `make build`.";
const MISSING_DIST_MESSAGE = "TaxHarness UI build is missing (dist/index.html not found); run `bun run build` or `make build`.";

function missingDistResponse(
  recordedBuild: RecordedBuild,
  paths: { distDir: string; serverSourceDir: string; repoRoot: string },
  req: Request,
): Response {
  if (existsSync(join(paths.distDir, "index.html"))) {
    return applySecurityHeaders(Response.json({ error: "not_found" }, { status: 404, headers: { "Cache-Control": "no-store" } }), req);
  }
  const message = recordedBuild.error ? sanitizeHealthBuildError(recordedBuild.error, paths) : MISSING_DIST_MESSAGE;
  return applySecurityHeaders(
    new Response(`${message}\n`, { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } }),
    req,
  );
}

function tryRealpath(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

export function sanitizeHealthBuildError(error: string, paths: { distDir: string; serverSourceDir: string; repoRoot: string }): string {
  const replacements: Array<readonly [string, string]> = [];
  const addPath = (raw: string, label: string) => {
    if (raw.length > 0) replacements.push([raw, label]);
    const real = tryRealpath(raw);
    if (real && real !== raw) replacements.push([real, label]);
  };
  addPath(paths.distDir, "dist");
  addPath(paths.serverSourceDir, "src");
  addPath(paths.repoRoot, ".");
  replacements.sort((a, b) => b[0].length - a[0].length);
  let sanitized = error;
  for (const [needle, label] of replacements) {
    if (sanitized.includes(needle)) sanitized = sanitized.replaceAll(needle, label);
  }
  if (/(?:^|[\s:'"(])(?:\/|[A-Za-z]:\\)/.test(sanitized)) return GENERIC_HEALTH_BUILD_ERROR;
  return sanitized;
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

function recordBuild(distDir: string, sourceDir: string): RecordedBuild {
  try {
    const dist = readDistBuild(distDir);
    const source = readServerSourceStamp(sourceDir);
    return { build: buildIdentity(dist.stamp, source), assets: dist.assets, source };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

declare const Bun: { serve(options: { hostname: string; port: number; fetch(req: Request): Promise<Response> | Response }): unknown };

function startServer(config: LocalServerConfig): void {
  const repoRoot = config.packageRoot;
  const distDir = resolve(repoRoot, "dist");
  const serverSourceDir = resolve(repoRoot, "src");
  const recordedBuild = recordBuild(distDir, serverSourceDir);
  if (recordedBuild.error) {
    process.stderr.write(`/health will report 503 until this is fixed: ${recordedBuild.error}\n`);
  }
  const app = createApp();
  const hubRoot = defaultWorkspaceRoot();
  try {
    Bun.serve({
      hostname: config.host,
      port: config.port,
      async fetch(req: Request) {
        const blockedHost = localHostGuard(req, config.port);
        if (blockedHost) return applySecurityHeaders(blockedHost, req);
        const url = new URL(req.url);
        const pathname = decodePathname(url.pathname);
        if (pathname === null) {
          return applySecurityHeaders(
            Response.json({ error: "invalid_path" }, { status: 400, headers: { "Cache-Control": "no-store" } }),
            req,
          );
        }
        if (pathname === "/health") {
          if (recordedBuild.error) {
            const error = sanitizeHealthBuildError(recordedBuild.error, { distDir, serverSourceDir, repoRoot });
            return applySecurityHeaders(Response.json({ ok: false, service: "taxharness", error }, { status: 503 }), req);
          }
          return applySecurityHeaders(
            Response.json({
              ok: true,
              service: "taxharness",
              build: recordedBuild.build,
              assets: recordedBuild.assets,
              source: recordedBuild.source,
            }),
            req,
          );
        }
        if (pathname === "/api" || pathname.startsWith("/api/") || pathname === "/mcp" || pathname.startsWith("/mcp/")) {
          if (pathname === "/api" || pathname.startsWith("/api/")) {
            const blocked = localApiGuard(req, config.port);
            if (blocked) return applySecurityHeaders(blocked, req);
          }
          return app.fetch(req, {
            LOAD_OFFICIAL_IRS_TEMPLATE: async (key, taxYear) => {
              return loadLocalTemplate(repoRoot, taxYear ?? 2025, key);
            },
            LOAD_OFFICIAL_STATE_TEMPLATE: async (key, taxYear) => {
              return loadLocalTemplate(repoRoot, taxYear ?? 2025, key, true);
            },
            OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
            TAXHARNESS_INGEST_CONCURRENCY: process.env.TAXHARNESS_INGEST_CONCURRENCY ?? String(LOCAL_INGEST_CONCURRENCY),
            TAXHARNESS_EXTRACTOR_A_MODEL: process.env.TAXHARNESS_EXTRACTOR_A_MODEL,
            TAXHARNESS_EXTRACTOR_B_MODEL: process.env.TAXHARNESS_EXTRACTOR_B_MODEL,
            TAXHARNESS_ESCALATION_MODEL: process.env.TAXHARNESS_ESCALATION_MODEL,
            TAXHARNESS_TRIAGE_MODEL: process.env.TAXHARNESS_TRIAGE_MODEL,
            TAXHARNESS_HUB_ROOT: hubRoot,
          });
        }

        const target = distFilePath(distDir, pathname);
        if (target === null) {
          return missingDistResponse(recordedBuild, { distDir, serverSourceDir, repoRoot }, req);
        }
        const ext = extname(target);
        try {
          return applySecurityHeaders(
            new Response(readFileSync(target), { headers: { "Content-Type": MIME[ext] ?? "application/octet-stream" } }),
            req,
          );
        } catch (error) {
          if (isErrno(error, "ENOENT")) {
            return missingDistResponse(recordedBuild, { distDir, serverSourceDir, repoRoot }, req);
          }
          throw error;
        }
      },
    });
  } catch (error) {
    const message = formatListenError(error, config.host, config.port);
    if (message) {
      process.stderr.write(`taxharness: ${message}\n`);
      process.exitCode = 1;
      return;
    }
    throw error;
  }
  process.stdout.write(
    `TaxHarness local server running at http://${config.host.includes(":") ? `[${config.host}]` : config.host}:${config.port}\n`,
  );
}

if (import.meta.main) {
  const rawArgs = process.argv.slice(2);
  if (rawArgs[0] === "mcp") {
    runStdioServer(rawArgs.slice(1), process.env);
  } else {
    try {
      const config = parseLocalServerArgs(rawArgs, process.env);
      if (config.help) process.stdout.write(`${USAGE}\n`);
      else if (config.version) process.stdout.write(`${formatCliVersion(config.packageRoot)}\n`);
      else startServer(config);
    } catch (error) {
      if (error instanceof CliUsageError) {
        process.stderr.write(`taxharness: ${error.message}\nRun \`taxharness --help\` for usage.\n`);
        process.exitCode = 1;
      } else {
        throw error;
      }
    }
  }
}
