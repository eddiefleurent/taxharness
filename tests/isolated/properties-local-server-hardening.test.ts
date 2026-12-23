import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { applySecurityHeaders } from "../../src/security/headers.js";
import { localHostGuard } from "../../src/security/local-origin.js";
import { CliUsageError, parseLocalServerArgs, sanitizeHealthBuildError } from "../../src/server/local-server.js";
import { distFilePath } from "../../src/server/paths.js";

const WORKBENCH_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: http://127.0.0.1:* http://localhost:*; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";
const API_CSP = "default-src 'none'; frame-ancestors 'none'";

const BASE_SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
};

const INDEX_HTML = '<script type="module" src="/assets/main-aaa.js"></script><link rel="stylesheet" href="/assets/main-bbb.css">';

const dirs: string[] = [];
const children: ChildProcess[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

function writeFileTree(root: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, contents] of Object.entries(files)) {
    const target = join(root, rel);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, contents);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

async function stopServer(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  if (child.exitCode !== null || child.signalCode !== null) return;
  await exited;
}

interface RawHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function rawHttpRequest(
  port: number,
  method: string,
  path: string,
  headers: Readonly<Record<string, string>>,
  body = "",
): Promise<RawHttpResponse> {
  return new Promise((resolveResponse, reject) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy(new Error("rawHttpRequest timed out"));
    }, 5000);
    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    socket.on("connect", () => {
      const lines = [`${method} ${path} HTTP/1.1`];
      for (const [key, value] of Object.entries(headers)) lines.push(`${key}: ${value}`);
      if (body.length > 0) lines.push(`Content-Length: ${Buffer.byteLength(body)}`);
      lines.push("Connection: close", "", body);
      socket.write(lines.join("\r\n"));
    });
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    socket.on("end", () => {
      clearTimeout(timer);
      const raw = Buffer.concat(chunks).toString("utf8");
      const splitIndex = raw.indexOf("\r\n\r\n");
      if (splitIndex < 0) {
        reject(new Error(`Malformed HTTP response: ${raw}`));
        return;
      }
      const head = raw.slice(0, splitIndex).split("\r\n");
      const statusLine = head[0] ?? "";
      const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})/.exec(statusLine);
      if (!statusMatch?.[1]) {
        reject(new Error(`Invalid HTTP status line: ${statusLine}`));
        return;
      }
      const parsedHeaders: Record<string, string> = {};
      for (const line of head.slice(1)) {
        const colon = line.indexOf(":");
        if (colon > 0) parsedHeaders[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
      }
      resolveResponse({ status: Number(statusMatch[1]), headers: parsedHeaders, body: raw.slice(splitIndex + 4) });
    });
  });
}

async function startLocalServer(
  cwd: string,
  expectedHealthStatus: number,
): Promise<{ child: ChildProcess; port: number; getStderr: () => string }> {
  const port = await freePort();
  const child = spawn("bun", [resolve(process.cwd(), "src/server/local-server.ts")], {
    cwd,
    env: { ...process.env, TAXHARNESS_PORT: String(port), TAXHARNESS_PACKAGE_ROOT: cwd },
    stdio: ["ignore", "ignore", "pipe"],
  });
  children.push(child);
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early: ${stderr}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) });
      await response.text();
      if (response.status === expectedHealthStatus) return { child, port, getStderr: () => stderr };
    } catch {
      await delay(50);
      continue;
    }
    await delay(50);
  }
  throw new Error(`server did not reach /health status ${expectedHealthStatus} within 15s: ${stderr}`);
}

function expectBaseHeaders(headers: Readonly<Record<string, string>>): void {
  for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    expect(headers[name], name).toBe(value);
  }
}

afterEach(async () => {
  for (const child of children.splice(0)) await stopServer(child);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("distFilePath symlink containment and missing-file handling", () => {
  it("resolves regular files inside dist and falls back to dist/index.html when safe", () => {
    const root = makeTempDir("taxharness-paths-ok-");
    const dist = join(root, "dist");
    writeFileTree(dist, {
      "index.html": "<html>home</html>",
      "assets/app.js": "console.log(1);",
      "nested/index.html": "<html>nested</html>",
      "about.html": "<html>about</html>",
    });
    expect(distFilePath(dist, "/")).toBe(join(dist, "index.html"));
    expect(distFilePath(dist, "/assets/app.js")).toBe(join(dist, "assets", "app.js"));
    expect(distFilePath(dist, "/nested")).toBe(join(dist, "nested", "index.html"));
    expect(distFilePath(dist, "/about")).toBe(join(dist, "about.html"));
    expect(distFilePath(dist, "/client-route")).toBe(join(dist, "index.html"));
  });

  it("rejects direct file symlinks, intermediate directory symlinks, traversal, and missing or symlinked index.html", () => {
    const root = makeTempDir("taxharness-paths-sym-");
    const dist = join(root, "dist");
    const outsideDir = join(root, "outside");
    writeFileTree(outsideDir, { "secret.txt": "TOP_SECRET_DATA", "nested.js": "export const secret = true;" });
    writeFileTree(dist, { "index.html": "<html>safe</html>" });
    symlinkSync(join(outsideDir, "secret.txt"), join(dist, "leak.txt"));
    symlinkSync(outsideDir, join(dist, "assets"), "dir");

    expect(distFilePath(dist, "/leak.txt")).toBeNull();
    expect(distFilePath(dist, "/assets/nested.js")).toBeNull();
    expect(distFilePath(dist, "/../outside/secret.txt")).toBeNull();

    unlinkSync(join(dist, "index.html"));
    expect(distFilePath(dist, "/")).toBeNull();
    expect(distFilePath(dist, "/leak.txt")).toBeNull();
    expect(distFilePath(dist, "/assets/nested.js")).toBeNull();

    symlinkSync(join(outsideDir, "secret.txt"), join(dist, "index.html"));
    expect(distFilePath(dist, "/")).toBeNull();
    expect(distFilePath(dist, "/anything")).toBeNull();
    expect(distFilePath(join(root, "nonexistent-dist"), "/")).toBeNull();
  });
});

describe("sanitizeHealthBuildError and header helpers", () => {
  it("strips absolute distDir, serverSourceDir, and repoRoot paths while preserving missing asset names", () => {
    const paths = {
      repoRoot: "/Users/alice/private/taxharness",
      distDir: "/Users/alice/private/taxharness/dist",
      serverSourceDir: "/Users/alice/private/taxharness/src",
    };

    const missingIndex = sanitizeHealthBuildError(
      `dist/index.html is missing at ${paths.distDir}/index.html; run \`make build\` in this worktree.`,
      paths,
    );
    expect(missingIndex).toBe("dist/index.html is missing at dist/index.html; run `make build` in this worktree.");
    expect(missingIndex).not.toContain("/Users/alice");

    const unreadableSrc = sanitizeHealthBuildError(
      `server source file blocked.ts is unreadable at ${paths.serverSourceDir} (EACCES); start the server from this worktree.`,
      paths,
    );
    expect(unreadableSrc).toBe("server source file blocked.ts is unreadable at src (EACCES); start the server from this worktree.");
    expect(unreadableSrc).not.toContain("/Users/alice");

    const missingAssets = sanitizeHealthBuildError(
      "dist/ is missing assets referenced by index.html: assets/main-bbb.css; run `make build`.",
      paths,
    );
    expect(missingAssets).toBe("dist/ is missing assets referenced by index.html: assets/main-bbb.css; run `make build`.");

    const unexpectedAbs = sanitizeHealthBuildError("ENOENT: open '/var/secret/token.pem'", paths);
    expect(unexpectedAbs).not.toContain("/var/secret");
    expect(unexpectedAbs).toContain("local build is unavailable");
  });

  it("applies strict API CSP + no-store to /health and workbench CSP to non-API documents", () => {
    const healthRes = applySecurityHeaders(Response.json({ ok: true }), new Request("http://127.0.0.1:8787/health"));
    expect(healthRes.headers.get("content-security-policy")).toBe(API_CSP);
    expect(healthRes.headers.get("cache-control")).toBe("no-store");
    for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) {
      expect(healthRes.headers.get(name)).toBe(value);
    }

    const docRes = applySecurityHeaders(new Response("<html></html>"), new Request("http://127.0.0.1:8787/"));
    expect(docRes.headers.get("content-security-policy")).toBe(WORKBENCH_CSP);
    for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) {
      expect(docRes.headers.get(name)).toBe(value);
    }

    const malformedReq = new Request("http://127.0.0.1:8787/health");
    Object.defineProperty(malformedReq, "url", { value: "http://127.0.0.1:badport/health" });
    const malformedRes = applySecurityHeaders(Response.json({ error: "local_host_forbidden" }, { status: 403 }), malformedReq);
    expect(malformedRes.headers.get("content-security-policy")).toBe(API_CSP);
    expect(malformedRes.headers.get("cache-control")).toBe("no-store");
    for (const [name, value] of Object.entries(BASE_SECURITY_HEADERS)) {
      expect(malformedRes.headers.get(name)).toBe(value);
    }
  });

  it("rejects backslash in Host header and CLI --host flag", () => {
    for (const badHost of ["127.0.0.1\\evil.example", "localhost\\@evil.example", "evil.example\\127.0.0.1"]) {
      const blocked = localHostGuard(new Request("http://127.0.0.1:8787/health", { headers: { host: badHost } }));
      expect(blocked?.status, badHost).toBe(403);
      expect(() => parseLocalServerArgs(["--host", badHost], {})).toThrow(CliUsageError);
    }
  });
});

describe("local server live HTTP hardening", () => {
  it("enforces loopback Host, security headers, workbench CSP, symlink containment, and ENOENT handling across routes", async () => {
    const cwd = makeTempDir("taxharness-srv-ok-");
    const dist = join(cwd, "dist");
    const outside = join(cwd, "outside");
    writeFileTree(dist, { "index.html": INDEX_HTML, "assets/main-aaa.js": "console.log('ok');", "assets/main-bbb.css": "body{}" });
    writeFileTree(outside, { "secret.txt": "OUTSIDE_SECRET_DO_NOT_LEAK" });
    symlinkSync(join(outside, "secret.txt"), join(dist, "symlink-leak.txt"));
    symlinkSync(outside, join(dist, "linked-dir"), "dir");
    symlinkSync(resolve(process.cwd(), "src"), join(cwd, "src"), "dir");

    const { child, port } = await startLocalServer(cwd, 200);
    try {
      const healthOk = await rawHttpRequest(port, "GET", "/health", { Host: `127.0.0.1:${port}` });
      expect(healthOk.status).toBe(200);
      expectBaseHeaders(healthOk.headers);
      expect(healthOk.headers["cache-control"]).toBe("no-store");
      expect(healthOk.headers["content-security-policy"]).toBe(API_CSP);

      const docOk = await rawHttpRequest(port, "GET", "/", { Host: `127.0.0.1:${port}` });
      expect(docOk.status).toBe(200);
      expectBaseHeaders(docOk.headers);
      expect(docOk.headers["content-security-policy"]).toBe(WORKBENCH_CSP);
      expect(docOk.body).toBe(INDEX_HTML);

      for (const route of ["/health", "/", "/mcp", "/api/calculate"]) {
        for (const hostileHost of ["evil.example", "127.0.0.1\\evil.example", "localhost\\@evil.example", "127.0.0.1:badport"]) {
          const blocked = await rawHttpRequest(port, route === "/health" || route === "/" ? "GET" : "POST", route, { Host: hostileHost });
          expect(blocked.status, `${route} ${hostileHost}`).toBe(403);
          expect(JSON.parse(blocked.body)).toEqual({ error: "local_host_forbidden" });
          expect(blocked.headers["cache-control"]).toBe("no-store");
          expectBaseHeaders(blocked.headers);
        }
      }

      const csrfBlocked = await rawHttpRequest(
        port,
        "POST",
        "/api/calculate",
        { Host: `127.0.0.1:${port}`, "Content-Type": "application/json" },
        "{}",
      );
      expect(csrfBlocked.status).toBe(403);
      expect(JSON.parse(csrfBlocked.body)).toEqual({ error: "csrf_header_required" });
      expectBaseHeaders(csrfBlocked.headers);
      expect(csrfBlocked.headers["content-security-policy"]).toBe(API_CSP);

      const symFile = await rawHttpRequest(port, "GET", "/symlink-leak.txt", { Host: `127.0.0.1:${port}` });
      expect(symFile.body).not.toContain("OUTSIDE_SECRET_DO_NOT_LEAK");
      expect(symFile.status).toBe(404);

      const symDir = await rawHttpRequest(port, "GET", "/linked-dir/secret.txt", { Host: `127.0.0.1:${port}` });
      expect(symDir.body).not.toContain("OUTSIDE_SECRET_DO_NOT_LEAK");
      expect(symDir.status).toBe(404);

      unlinkSync(join(dist, "index.html"));
      const missingAfterDelete = await rawHttpRequest(port, "GET", "/", { Host: `127.0.0.1:${port}` });
      expect(missingAfterDelete.status).toBe(503);
      expect(missingAfterDelete.headers["content-type"]).toContain("text/plain");
      expect(missingAfterDelete.body).toMatch(/bun run build|make build/);
      expect(missingAfterDelete.body).not.toContain(cwd);
      expect(missingAfterDelete.headers["cache-control"]).toBe("no-store");
      expectBaseHeaders(missingAfterDelete.headers);
      expect(missingAfterDelete.headers["content-security-policy"]).toBe(WORKBENCH_CSP);
    } finally {
      await stopServer(child);
    }
  }, 30_000);

  it("sanitizes /health and GET / 503 build errors while keeping absolute paths in startup stderr", async () => {
    const cwd = makeTempDir("taxharness-srv-broken-");
    symlinkSync(resolve(process.cwd(), "src"), join(cwd, "src"), "dir");

    const { child, port, getStderr } = await startLocalServer(cwd, 503);
    try {
      const health = await rawHttpRequest(port, "GET", "/health", { Host: `127.0.0.1:${port}` });
      expect(health.status).toBe(503);
      expectBaseHeaders(health.headers);
      expect(health.headers["cache-control"]).toBe("no-store");
      expect(health.headers["content-security-policy"]).toBe(API_CSP);
      const payload = JSON.parse(health.body);
      expect(payload.ok).toBe(false);
      expect(payload.service).toBe("taxharness");
      expect(typeof payload.error).toBe("string");
      expect(payload.error).not.toContain(cwd);
      expect(payload.error).toContain("dist/index.html");
      expect(getStderr()).toContain(join(cwd, "dist", "index.html"));

      const home = await rawHttpRequest(port, "GET", "/", { Host: `127.0.0.1:${port}` });
      expect(home.status).toBe(503);
      expect(home.headers["content-type"]).toContain("text/plain");
      expect(home.body).toMatch(/bun run build|make build/);
      expect(home.body).not.toContain(cwd);
      expect(home.headers["cache-control"]).toBe("no-store");
      expectBaseHeaders(home.headers);
      expect(home.headers["content-security-policy"]).toBe(WORKBENCH_CSP);
    } finally {
      await stopServer(child);
    }
  }, 30_000);
});
