import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";

const API_ROUTES = createApp().routes.filter((route) => route.method !== "ALL" && route.path.startsWith("/api/"));

let root = "";
let port = 0;
let child: ChildProcess | undefined;

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const found = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolvePort(found));
    });
  });
}

function send(
  method: string,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; body: string; headers: Record<string, string> }> {
  return new Promise((resolveSend, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, method, path, headers: { connection: "close", ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const responseHeaders: Record<string, string> = {};
        for (const [name, value] of Object.entries(res.headers)) {
          if (typeof value === "string") responseHeaders[name.toLowerCase()] = value;
          else if (Array.isArray(value)) responseHeaders[name.toLowerCase()] = value.join(", ");
        }
        resolveSend({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), headers: responseHeaders });
      });
    });
    req.on("error", reject);
    req.end(method === "GET" ? undefined : "{}");
  });
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "taxharness-guard-"));
  port = await freePort();
  child = spawn("bun", [resolve(process.cwd(), "src/server/local-server.ts")], {
    cwd: root,
    env: { ...process.env, TAXHARNESS_PORT: String(port), TAXHARNESS_PACKAGE_ROOT: root, TAXHARNESS_WORKSPACE_DIR: join(root, "hub") },
    stdio: "ignore",
  });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const up = await send("GET", "/health", { host: `127.0.0.1:${port}` }).catch(() => null);
    if (up) return;
    await delay(50);
  }
  throw new Error("local server did not start");
});

afterAll(async () => {
  if (child && child.exitCode === null) {
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
  rmSync(root, { recursive: true, force: true });
});

describe("local server guard over every registered API route", () => {
  it("refuses hostile hosts, hostile origins and unmarked mutations", async () => {
    expect(API_ROUTES.length).toBeGreaterThan(10);
    for (const { method, path } of API_ROUTES) {
      const target = path.replaceAll(":id", "x");
      const host = `127.0.0.1:${port}`;
      const marked = { host, "x-taxharness-request": "1" };
      const attempts: Array<readonly [Record<string, string>, string]> = [
        [{ ...marked, host: "evil.example" }, "local_host_forbidden"],
        [{ ...marked, origin: "http://evil.example" }, "local_origin_forbidden"],
        [{ ...marked, origin: `http://127.0.0.1:${port === 1 ? 2 : 1}` }, "local_origin_forbidden"],
      ];
      if (method !== "GET") attempts.push([{ host }, "csrf_header_required"]);
      for (const [headers, error] of attempts) {
        const response = await send(method, target, headers);
        expect(response.status, `${method} ${path} ${error}`).toBe(403);
        expect(JSON.parse(response.body)).toEqual({ error });
      }
    }
  });

  it("lets a same-origin marked request through on each loopback spelling", async () => {
    for (const name of ["127.0.0.1", "localhost", "[::1]"]) {
      const host = `${name}:${port}`;
      const response = await send("POST", "/api/calculate", {
        host,
        origin: `http://${host}`,
        "x-taxharness-request": "1",
        "content-type": "application/json",
      });
      expect(response.status, name).toBe(400);
    }
  });

  it("blocks percent-encoded API paths, rejects malformed paths with 400, and keeps API headers", async () => {
    const API_CSP = "default-src 'none'; frame-ancestors 'none'";
    const host = `127.0.0.1:${port}`;
    const marked = { host, origin: `http://${host}`, "x-taxharness-request": "1" };
    for (const path of ["/%61pi/ingest", "/%61pi/export/pdf", "/api%2Fingest"]) {
      const unmarked = await send("POST", path, { host });
      expect(unmarked.status, path).toBe(403);
      expect(JSON.parse(unmarked.body)).toEqual({ error: "csrf_header_required" });
      expect(unmarked.headers["cache-control"]).toBe("no-store");
      expect(unmarked.headers["content-security-policy"]).toBe(API_CSP);

      const hostile = await send("POST", path, { ...marked, host: "evil.example" });
      expect(hostile.status, path).toBe(403);
      expect(JSON.parse(hostile.body)).toEqual({ error: "local_host_forbidden" });
      expect(hostile.headers["cache-control"]).toBe("no-store");
      expect(hostile.headers["content-security-policy"]).toBe(API_CSP);
    }
    for (const path of ["/%ZZ", "/api/%ZZ/ingest"]) {
      const malformed = await send("POST", path, { host });
      expect(malformed.status, path).toBe(400);
      expect(JSON.parse(malformed.body)).toEqual({ error: "invalid_path" });
      expect(malformed.headers["cache-control"]).toBe("no-store");
      expect(malformed.headers["content-security-policy"]).toBe(API_CSP);
    }
    const direct = await createApp().fetch(
      new Request("http://127.0.0.1:8787/%61pi/ingest", { method: "POST", headers: { host: "127.0.0.1:8787" } }),
      {},
    );
    expect(direct.status).toBe(403);
    expect(await direct.json()).toEqual({ error: "csrf_header_required" });
    expect(direct.headers.get("cache-control")).toBe("no-store");
    expect(direct.headers.get("content-security-policy")).toBe(API_CSP);
  });

  it("never runs an API or MCP handler for an alternate path spelling with hostile or unmarked headers", async () => {
    const host = `127.0.0.1:${port}`;
    const refused = [
      "/foo/../api/calculate",
      "/foo/%2e%2e/api/calculate",
      "/mcp/%2e%2e/api/calculate",
      "/api\\calculate",
      "/%61%70%69/calculate",
      "/api/calculate/",
    ];
    for (const path of refused) expect((await send("POST", path, { host })).status, path).toBe(403);
    for (const path of [
      "/%2561pi/calculate",
      "/%41PI/calculate",
      "//api/calculate",
      "/foo/..%2fapi/calculate",
      "/mcp/..%2fapi/calculate",
    ]) {
      const response = await send("POST", path, { host });
      expect(response.body, path).not.toContain("invalid_input");
      expect(response.status, path).toBeGreaterThanOrEqual(404);
    }
    for (const path of ["/%", "/%2", "/api/%2", "/%ff", "/%00"]) expect((await send("POST", path, { host })).status, path).toBe(400);
    for (const path of ["/mcp", "/%6dcp"]) {
      expect((await send("POST", path, { host: "evil.example" })).status, path).toBe(403);
      const crossOrigin = await send("POST", path, { host, origin: "http://evil.example" });
      expect(crossOrigin.status, path).toBe(403);
      expect(crossOrigin.headers["cache-control"], path).toBe("no-store");
    }
  });

  it("refuses an unmarked mutation before reading its body", async () => {
    const request = new Request("http://127.0.0.1:8787/api/calculate", { method: "POST", headers: { host: "127.0.0.1:8787" }, body: "{}" });
    expect((await createApp().fetch(request, {})).status).toBe(403);
    expect(request.bodyUsed).toBe(false);
  });
});
