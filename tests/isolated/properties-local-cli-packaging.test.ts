import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { validateLocalDirPath } from "../../src/mcp/ingest/fs.js";
import { validateLocalFilePath } from "../../src/mcp/io/local-fs.js";
import { app } from "../../src/server/app.js";
import { CliUsageError, parseLocalServerArgs } from "../../src/server/local-server.js";
import { validateOutputDir } from "../../src/workspace/fs-safe.js";
import { spawnLocalServer, stopLocalServer } from "../server/local-server-test-helpers.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const USER_SOURCE_DIR = "src";
const STDIO_SCRIPT = resolve(REPO_ROOT, USER_SOURCE_DIR, "mcp", "server.ts");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function packageBins(): Record<string, string> {
  const parsed: unknown = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
  if (!isRecord(parsed)) throw new Error("package.json must contain an object.");
  const bin = parsed.bin;
  if (typeof bin === "string") return { taxharness: bin };
  if (isRecord(bin) && typeof bin.taxharness === "string") {
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(bin)) {
      if (typeof value === "string") result[key] = value;
    }
    return result;
  }
  throw new Error("package.json must declare bin.taxharness.");
}

const PACKAGE_BINS = packageBins();
const BIN_TARGET = PACKAGE_BINS.taxharness ?? "";
const MCP_BIN_TARGET = PACKAGE_BINS["taxharness-mcp"] ?? "";
const SERVER_SCRIPT = resolve(REPO_ROOT, BIN_TARGET);
const MCP_BIN_SCRIPT = resolve(REPO_ROOT, MCP_BIN_TARGET);

const dirs: string[] = [];
const children: ChildProcess[] = [];

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function cleanEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.TAXHARNESS_PORT;
  delete env.PORT;
  delete env.TAXHARNESS_PACKAGE_ROOT;
  return env;
}

async function startServer(
  cwd: string,
  extraEnv: Readonly<Record<string, string>> = {},
  args: readonly string[] = ["--host", "127.0.0.1", "--port", "0"],
): Promise<{ child: ChildProcess; url: string; port: number }> {
  const started = await spawnLocalServer({
    script: SERVER_SCRIPT,
    args,
    cwd,
    env: { ...cleanEnv(), ...extraEnv },
    isReady: async (url) => {
      const response = await fetch(`${url}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
        signal: AbortSignal.timeout(500),
      });
      await response.text();
      return response.status === 200;
    },
  });
  children.push(started.child);
  return { child: started.child, url: started.url, port: started.port };
}

const SIMPLE_INPUT = {
  taxYear: 2025,
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 10_000_000, box2FedWithheldCents: 2_000_000 }],
};

afterEach(async () => {
  for (const child of children.splice(0)) await stopLocalServer(child);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("local CLI packaging and package-root path resolution", () => {
  it("declares executable CLI bin targets with shebangs for taxharness and taxharness-mcp", () => {
    expect(MCP_BIN_TARGET).not.toBe("");
    for (const binTarget of [BIN_TARGET, MCP_BIN_TARGET]) {
      const target = resolve(REPO_ROOT, binTarget);
      expect(existsSync(target)).toBe(true);
      const firstLine = readFileSync(target, "utf8").split(/\r?\n/, 1)[0] ?? "";
      expect(firstLine).toMatch(/^#!\/(?:usr\/bin\/env\s+)?(?:bun|node)\b/);
      expect(statSync(target).mode & 0o111).not.toBe(0);
    }
  });

  it("keeps package.json private for clone-only installs without publish or hook-mutating fields and declares @libpdf/core at runtime", () => {
    const parsed: unknown = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
    if (!isRecord(parsed)) throw new Error("package.json must contain an object.");
    expect(parsed.private).toBe(true);
    expect(parsed.files).toBeUndefined();
    const scripts = isRecord(parsed.scripts) ? parsed.scripts : {};
    expect(scripts.prepack).toBeUndefined();
    expect(scripts.prepare).toBeUndefined();
    const deps = isRecord(parsed.dependencies) ? parsed.dependencies : {};
    const devDeps = isRecord(parsed.devDependencies) ? parsed.devDependencies : {};
    expect(deps["@libpdf/core"]).toBe("0.5.4");
    expect(devDeps["@libpdf/core"]).toBeUndefined();
    const engines = isRecord(parsed.engines) ? parsed.engines : {};
    expect(engines.bun).toBe(">=1.5.0");
  });

  it("returns HTTP 503 with build guidance on GET / when dist/index.html is missing and serves 200 once built", async () => {
    const pkgRoot = tempDir("taxharness-missing-dist-");
    const { child, url } = await startServer(pkgRoot, { TAXHARNESS_PACKAGE_ROOT: pkgRoot });
    try {
      const missing = await fetch(`${url}/`);
      expect(missing.status).toBe(503);
      expect(missing.headers.get("content-type")).toContain("text/plain");
      expect(missing.headers.get("cache-control")).toContain("no-store");
      const body = await missing.text();
      expect(body).toMatch(/bun run build|make build/);
      expect(body).not.toContain(pkgRoot);

      mkdirSync(join(pkgRoot, "dist"), { recursive: true });
      writeFileSync(join(pkgRoot, "dist", "index.html"), "<!doctype html><title>TaxHarness</title>");
      const built = await fetch(`${url}/`);
      expect(built.status).toBe(200);
      expect(built.headers.get("content-type")).toContain("text/html");
      expect(await built.text()).toContain("<title>TaxHarness</title>");
      const missingAsset = await fetch(`${url}/assets/missing.js`);
      expect(missingAsset.status).toBe(404);
      expect(await missingAsset.json()).toEqual({ error: "not_found" });
    } finally {
      await stopLocalServer(child);
    }
  }, 30_000);

  it("launches from a temp CWD outside the repo and resolves package assets instead of CWD decoys", async () => {
    const cwd = tempDir("taxharness-cli-cwd-");
    mkdirSync(join(cwd, "dist"), { recursive: true });
    writeFileSync(join(cwd, "dist", "index.html"), '<script type="module" src="/assets/cwd-decoy.js"></script>');
    mkdirSync(join(cwd, "assets", "forms", "2025"), { recursive: true });
    writeFileSync(join(cwd, "assets", "forms", "2025", "f1040.pdf"), "not a real pdf");
    const { child, url } = await startServer(cwd);
    try {
      const slashPing = await fetch(`${url}/mcp/`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "ping" }),
      });
      expect(slashPing.status).toBe(200);
      expect(await slashPing.json()).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
      expect(slashPing.headers.get("cache-control")).toContain("no-store");

      const calc = await fetch(`${url}/api/calculate`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-taxharness-request": "1" },
        body: JSON.stringify(SIMPLE_INPUT),
      });
      expect(calc.status).toBe(200);
      expect(isRecord(await calc.json())).toBe(true);

      if (existsSync(join(REPO_ROOT, "dist", "index.html"))) {
        const home = await fetch(`${url}/`);
        expect(home.status).toBe(200);
        expect(await home.text()).not.toContain("cwd-decoy.js");
      }

      if (existsSync(join(REPO_ROOT, "assets", "forms", "2025", "f1040.pdf"))) {
        const pdf = await fetch(`${url}/api/export/pdf`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-taxharness-request": "1" },
          body: JSON.stringify(SIMPLE_INPUT),
        });
        expect(pdf.status).toBe(200);
        expect(pdf.headers.get("content-type")).toContain("application/pdf");
        const bytes = new Uint8Array(await pdf.arrayBuffer());
        expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
      }
    } finally {
      await stopLocalServer(child);
    }
  }, 30_000);

  it("rejects non-numeric and out-of-range CLI ports cleanly", () => {
    for (const bad of ["not-a-port", "80abc", "", "-1", "65536", "1.5"]) {
      const result = spawnSync("bun", [SERVER_SCRIPT, "--port", bad], { cwd: REPO_ROOT, env: cleanEnv(), encoding: "utf8", timeout: 5000 });
      expect(result.status, bad).not.toBe(0);
      expect(result.stderr).toMatch(/Invalid --port/);
      expect(result.stderr).toMatch(/numeric port between 0 and 65535|integer between 0 and 65535/);
      expect(result.stderr).not.toContain("NaN");
      expect(result.stderr).not.toContain("SyntaxError");
    }
    const missing = spawnSync("bun", [SERVER_SCRIPT, "--port"], { cwd: REPO_ROOT, env: cleanEnv(), encoding: "utf8", timeout: 5000 });
    expect(missing.status).not.toBe(0);
    expect(missing.stderr).toContain("Missing value for --port");
    const badEnv = spawnSync("bun", [SERVER_SCRIPT], {
      cwd: REPO_ROOT,
      env: { ...cleanEnv(), TAXHARNESS_PORT: "abc" },
      encoding: "utf8",
      timeout: 5000,
    });
    expect(badEnv.status).not.toBe(0);
    expect(badEnv.stderr).toMatch(/Invalid TAXHARNESS_PORT/);
  }, 30_000);

  it("accepts port 0 via --port and TAXHARNESS_PORT and binds a non-zero loopback port", async () => {
    expect(parseLocalServerArgs(["--port", "0"], {}).port).toBe(0);
    expect(parseLocalServerArgs([], { TAXHARNESS_PORT: "0" }).port).toBe(0);
    const cwd = tempDir("taxharness-port-zero-");
    const flagServer = await startServer(cwd, { TAXHARNESS_PACKAGE_ROOT: cwd }, ["--host", "127.0.0.1", "--port", "0"]);
    try {
      expect(flagServer.port).toBeGreaterThan(0);
      expect(flagServer.port).toBeLessThanOrEqual(65535);
      expect(flagServer.url).toBe(`http://127.0.0.1:${flagServer.port}`);
    } finally {
      await stopLocalServer(flagServer.child);
    }
    const envServer = await startServer(cwd, { TAXHARNESS_PACKAGE_ROOT: cwd, TAXHARNESS_PORT: "0" }, ["--host", "127.0.0.1"]);
    try {
      expect(envServer.port).toBeGreaterThan(0);
      expect(envServer.port).toBeLessThanOrEqual(65535);
      expect(envServer.url).toBe(`http://127.0.0.1:${envServer.port}`);
    } finally {
      await stopLocalServer(envServer.child);
    }
  }, 30_000);

  it("normalizes trailing-slash MCP routes to the canonical endpoint", async () => {
    const initBody = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "initialize", params: { protocolVersion: "2025-11-25" } });
    const headers = { "Content-Type": "application/json", Accept: "application/json" };
    const canonical = await app.fetch(new Request("http://127.0.0.1/mcp", { method: "POST", headers, body: initBody }), {});
    const trailing = await app.fetch(new Request("http://127.0.0.1/mcp/", { method: "POST", headers, body: initBody }), {});
    expect(canonical.status).toBe(200);
    expect(trailing.status).toBe(200);
    expect(await trailing.json()).toEqual(await canonical.json());
    expect(trailing.headers.get("cache-control")).toContain("no-store");
    expect(trailing.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("rejects non-loopback --host values", () => {
    for (const host of ["0.0.0.0", "::", "192.168.1.5", "example.com", "127.0.0.1@evil.com"]) {
      expect(() => parseLocalServerArgs(["--host", host], {})).toThrow(CliUsageError);
    }
    for (const host of ["127.0.0.1", "localhost", "::1", "[::1]"]) {
      expect(parseLocalServerArgs(["--host", host], {}).host).toBe(host.replace(/[[\]]/g, ""));
    }
  });

  it("handles --help cleanly without starting the server", () => {
    const result = spawnSync("bun", [SERVER_SCRIPT, "--help"], {
      cwd: REPO_ROOT,
      env: { ...cleanEnv(), TAXHARNESS_PORT: "not-valid" },
      encoding: "utf8",
      timeout: 5000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Usage: taxharness [options]");
    expect(result.stdout).toContain("taxharness mcp");
    expect(result.stdout).toContain("--port");
    expect(result.stdout).toContain("--host");
    expect(result.stderr).toBe("");
  });

  it("keeps write guards tied to the package root while allowing user files outside it from another CWD", () => {
    const cwd = tempDir("taxharness-cli-guards-");
    const prevCwd = process.cwd();
    try {
      const userSourceDir = join(cwd, USER_SOURCE_DIR);
      mkdirSync(userSourceDir, { recursive: true });
      const userFile = join(userSourceDir, "return.json");
      writeFileSync(userFile, JSON.stringify(SIMPLE_INPUT));
      process.chdir(cwd);
      expect(validateLocalFilePath(userFile, "inputPath").ok).toBe(true);
      expect(validateOutputDir(userSourceDir).ok).toBe(true);
      expect(validateLocalDirPath(userSourceDir, "directories").ok).toBe(true);
      expect(validateOutputDir(join(cwd, "out")).ok).toBe(true);

      expect(validateLocalFilePath(resolve(REPO_ROOT, USER_SOURCE_DIR, "server", "local-server.ts"), "inputPath").ok).toBe(false);
      expect(validateOutputDir(resolve(REPO_ROOT, USER_SOURCE_DIR)).ok).toBe(false);
      expect(validateLocalDirPath(resolve(REPO_ROOT, USER_SOURCE_DIR), "directories").ok).toBe(false);
      expect(validateLocalFilePath(resolve(REPO_ROOT, "assets", "forms", "2025", "f1040.pdf"), "inputPath").ok).toBe(false);
      expect(validateOutputDir(resolve(REPO_ROOT, ".git")).ok).toBe(false);
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("runs the stdio MCP server from another CWD and accepts user inputPath files there", async () => {
    const cwd = tempDir("taxharness-cli-stdio-");
    const userSourceDir = join(cwd, USER_SOURCE_DIR);
    mkdirSync(userSourceDir, { recursive: true });
    const inputPath = join(userSourceDir, "return.json");
    writeFileSync(inputPath, JSON.stringify(SIMPLE_INPUT));
    const result = await new Promise<{ stdout: string; stderr: string; exitCode: number | null }>((resolvePromise, rejectPrompt) => {
      const child = spawn("bun", [STDIO_SCRIPT], { cwd, env: cleanEnv(), stdio: ["pipe", "pipe", "pipe"] });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        rejectPrompt(new Error("stdio server timed out"));
      }, 15_000);
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        rejectPrompt(error);
      });
      child.on("close", (exitCode) => {
        clearTimeout(timer);
        resolvePromise({ stdout, stderr, exitCode });
      });
      child.stdin.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "taxharness_validate", arguments: { inputPath } },
        })}\n`,
      );
      child.stdin.end();
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toContain('"ok":true');
    expect(result.stdout).not.toContain('"isError":true');
  });

  it("launches stdio MCP via taxharness mcp and enforces shared protocol validation and 2026-07-28 cache fields", async () => {
    const runStdio = (args: readonly string[], lines: readonly string[]) =>
      new Promise<{ stdout: string; stderr: string; exitCode: number | null }>((resolvePromise, rejectPromise) => {
        const child = spawn("bun", [...args], { cwd: REPO_ROOT, env: cleanEnv(), stdio: ["pipe", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          rejectPromise(new Error("stdio server timed out"));
        }, 15_000);
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
          stderr += chunk;
        });
        child.on("error", (error) => {
          clearTimeout(timer);
          rejectPromise(error);
        });
        child.on("close", (exitCode) => {
          clearTimeout(timer);
          resolvePromise({ stdout, stderr, exitCode });
        });
        child.stdin.write(`${lines.join("\n")}\n`);
        child.stdin.end();
      });

    const frames = [
      JSON.stringify({ jsonrpc: "2.0", id: true, method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "1999-01-01" } },
      }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
        params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } },
      }),
      JSON.stringify({ jsonrpc: "2.0", method: "tools/list" }),
      JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "taxharness_ui_bridge_start", arguments: { workspace: "ws" } },
      }),
    ];

    const subcommand = await runStdio([SERVER_SCRIPT, "mcp", "--tool-mode", "full", "--no-ui-bridge"], frames);
    expect(subcommand.exitCode).toBe(0);
    expect(subcommand.stderr).toBe("");
    const responses: Array<Record<string, unknown>> = subcommand.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(responses).toHaveLength(4);
    const byId = new Map(responses.map((response) => [response.id, response]));
    expect(byId.get(null)).toMatchObject({ id: null, error: { code: -32600 } });
    expect(byId.get(2)).toMatchObject({ id: 2, error: { code: -32022 } });
    expect(byId.get(3)).toMatchObject({ id: 3, result: { ttlMs: 3600000 } });
    expect(byId.get(3)).toHaveProperty("result.tools.length", 36);
    expect(byId.get(4)).toMatchObject({ id: 4, result: { isError: true } });

    const directCompact = await runStdio(
      [MCP_BIN_SCRIPT, "--no-ui-bridge"],
      [
        JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "taxharness_tool_search", arguments: { category: "ui" } },
        }),
      ],
    );
    expect(directCompact.exitCode).toBe(0);
    expect(directCompact.stderr).toBe("");
    const compactResponses: Array<Record<string, unknown>> = directCompact.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(compactResponses).toHaveLength(2);
    const compactById = new Map(compactResponses.map((response) => [response.id, response]));
    expect(compactById.get(1)).toHaveProperty("result.tools.length", 3);
    expect(JSON.stringify(compactById.get(1))).not.toMatch(/"ui"/);
    expect(compactById.get(2)).toMatchObject({ id: 2, result: { isError: true } });
  }, 30_000);
});
