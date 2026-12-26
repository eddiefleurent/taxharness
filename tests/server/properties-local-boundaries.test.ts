import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { app } from "../../src/server/app.js";
import { readDistBuild } from "../../src/server/build.js";
import { CliUsageError, parseLocalServerArgs } from "../../src/server/local-server.js";

function post(path: string, extra: Record<string, string>) {
  return app.request(`http://127.0.0.1:8787${path}`, {
    method: "POST",
    headers: { host: "127.0.0.1:8787", "x-taxharness-request": "1", "content-type": "application/json", ...extra },
    body: "{}",
  });
}

it.each(["/api/calculate", "/api/hub/workspaces", "/mcp", "/mcp/"])(
  "rejects cross-site browser requests to %s without Origin",
  async (path) => {
    expect((await post(path, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  },
);

it.each(["http://127.0.0.1:8787/path", "http://user@127.0.0.1:8787", "http://127.0.0.1:9999"])(
  "rejects invalid origin %s",
  async (origin) => {
    expect((await post("/api/calculate", { origin })).status).toBe(403);
  },
);

it.each(["/api/calculate", "/api/export/pdf", "/api/hub/workspaces", "/api/ingest", "/api/hub/workpaper/verify"])(
  "rejects plain text before parsing %s",
  async (path) => {
    expect((await post(path, { "content-type": "text/plain" })).status).toBe(415);
  },
);

it.each(["127.1", "%6cocalhost", "[::1]:80"])("rejects nonliteral bind argument %s", (host) => {
  expect(() => parseLocalServerArgs(["--host", host], {})).toThrow(CliUsageError);
});

it.each(["index.html", "assets/app.js"])("refuses build metadata from symlinked %s", (file) => {
  const root = mkdtempSync(join(tmpdir(), "build-boundary-"));
  try {
    const dist = join(root, "dist");
    mkdirSync(join(dist, "assets"), { recursive: true });
    const outside = join(root, "outside");
    writeFileSync(outside, "assets/app.js");
    for (const name of ["index.html", "assets/app.js"]) {
      if (file === name) symlinkSync(outside, join(dist, name));
      else writeFileSync(join(dist, name), "assets/app.js");
    }
    expect(() => readDistBuild(dist)).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(["LOCALHOST", "LocalHost"])("normalizes %s before binding", (host) => {
  expect(parseLocalServerArgs(["--host", host], {}).host).toBe("localhost");
});

it.each([
  ["/api/filed-packet/extract", 404],
  ["/api/calculate", 415],
  ["/api/hub/workspaces", 415],
] as const)("checks multipart media types only for registered handlers at %s", async (path, status) => {
  const response = await app.request(path, {
    method: "POST",
    headers: { host: "127.0.0.1:8787", "x-taxharness-request": "1" },
    body: new FormData(),
  });
  expect(response.status).toBe(status);
});

it.each(["localhost", "LOCALHOST"])("serves IPv4 loopback for --host %s", (host) => {
  const root = mkdtempSync(join(tmpdir(), "loopback-"));
  try {
    mkdirSync(join(root, "dist", "assets"), { recursive: true });
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "app.ts"), "");
    writeFileSync(join(root, "dist", "index.html"), "assets/app.js");
    writeFileSync(join(root, "dist", "assets", "app.js"), "");
    const probe = `
      import { parseLocalServerArgs, startServer } from "./src/server/local-server.ts";
      const config = parseLocalServerArgs(["--host", process.env.PROBE_HOST]);
      const listener = startServer({ ...config, port: 0 });
      try {
        const response = await fetch("http://127.0.0.1:" + listener.port + "/health");
        console.log(JSON.stringify([listener.hostname, response.status, (await response.json()).service]));
      } finally {
        await listener.stop(true);
      }
    `;
    const output = execFileSync("bun", ["-e", probe], {
      encoding: "utf8",
      env: { ...process.env, PROBE_HOST: host, TAXHARNESS_PACKAGE_ROOT: root },
      timeout: 10000,
    });
    expect(output.trim().split("\n").at(-1)).toBe(JSON.stringify(["127.0.0.1", 200, "taxharness"]));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
