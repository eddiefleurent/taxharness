import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { assertServerBuild, buildIdentity, type DistBuild, readDistBuild, readServerSourceStamp } from "../../src/server/build.js";

const dirs: string[] = [];
const children: ChildProcess[] = [];

function makeDist(indexHtml: string, assets: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-build-"));
  dirs.push(dir);
  writeFileSync(join(dir, "index.html"), indexHtml);
  for (const asset of assets) {
    const target = join(dir, asset);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "");
  }
  return dir;
}

function makeSource(contents: string): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-source-"));
  dirs.push(dir);
  writeFileSync(join(dir, "server.ts"), contents);
  return dir;
}

function writeIndex(distDir: string, indexHtml: string, assets: string[]): void {
  mkdirSync(distDir, { recursive: true });
  writeFileSync(join(distDir, "index.html"), indexHtml);
  for (const asset of assets) {
    const target = join(distDir, asset);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "");
  }
}

function asHealth(build: DistBuild, source: string) {
  return { ok: true, build: buildIdentity(build.stamp, source), assets: build.assets, source };
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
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

async function startServer(cwd: string): Promise<{ child: ChildProcess; url: string }> {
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
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited before becoming healthy: ${stderr}`);
    let healthy = false;
    try {
      const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(500) });
      healthy = response.ok;
    } catch {
      healthy = false;
    }
    if (healthy) return { child, url };
    await delay(50);
  }
  throw new Error(`server did not become healthy within 15s: ${stderr}`);
}

async function readHealth(url: string): Promise<unknown> {
  const response = await fetch(`${url}/health`, { signal: AbortSignal.timeout(5000) });
  return response.json();
}

const INDEX = '<script type="module" src="/assets/main-aaa.js"></script><link rel="stylesheet" href="/assets/main-bbb.css">';
const STALE_INDEX = '<script type="module" src="/assets/main-aaa.js"></script><link rel="stylesheet" href="/assets/main-old.css">';
const REBUILT_INDEX = '<script type="module" src="/assets/main-ccc.js"></script><link rel="stylesheet" href="/assets/main-ddd.css">';

afterEach(async () => {
  for (const child of children.splice(0)) await stopServer(child);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("dist build freshness", () => {
  it("rejects an index.html with no asset references", () => {
    const dist = makeDist('<div id="root"></div>');
    expect(() => readDistBuild(dist)).toThrow(/references no assets/);
  });

  it("rejects a dist whose referenced asset file is missing", () => {
    const dist = makeDist(INDEX, ["assets/main-aaa.js"]);
    expect(() => readDistBuild(dist)).toThrow(/main-bbb\.css/);
  });

  it("accepts a matching local and server build", () => {
    const source = readServerSourceStamp(makeSource("same"));
    const local = readDistBuild(makeDist(INDEX, ["assets/main-aaa.js", "assets/main-bbb.css"]));
    expect(local.assets).toEqual(["assets/main-aaa.js", "assets/main-bbb.css"]);
    expect(() => assertServerBuild(local, source, asHealth(local, source), "http://127.0.0.1:8787")).not.toThrow();
  });

  it("rejects a CSS-only stale server build with the same JavaScript", () => {
    const source = readServerSourceStamp(makeSource("same"));
    const local = readDistBuild(makeDist(INDEX, ["assets/main-aaa.js", "assets/main-bbb.css"]));
    const server = readDistBuild(makeDist(STALE_INDEX, ["assets/main-aaa.js", "assets/main-old.css"]));
    expect(() => assertServerBuild(local, source, asHealth(server, source), "http://127.0.0.1:8787")).toThrow(/serves a stale build/);
  });

  it("rejects a server running stale source when the dist assets match", () => {
    const source = readServerSourceStamp(makeSource("current"));
    const staleSource = readServerSourceStamp(makeSource("stale"));
    const local = readDistBuild(makeDist(INDEX, ["assets/main-aaa.js", "assets/main-bbb.css"]));
    expect(() => assertServerBuild(local, source, asHealth(local, staleSource), "http://127.0.0.1:8787")).toThrow(/stale server source/);
  });

  it.skipIf(typeof process.getuid === "function" && process.getuid() === 0)(
    "names an unreadable source file instead of leaking a raw errno",
    () => {
      const source = makeSource("readable");
      const blocked = join(source, "blocked.ts");
      writeFileSync(blocked, "secret");
      chmodSync(blocked, 0o000);
      try {
        expect(() => readServerSourceStamp(source)).toThrow(
          /server source file blocked\.ts is unreadable at .* \(EACCES\); start the server from this worktree\./,
        );
      } finally {
        chmodSync(blocked, 0o644);
      }
    },
  );

  it("rejects an unknown server build stamp", () => {
    const source = readServerSourceStamp(makeSource("same"));
    const local = readDistBuild(makeDist(INDEX, ["assets/main-aaa.js", "assets/main-bbb.css"]));
    expect(() =>
      assertServerBuild(local, source, { ok: true, build: "unknown", assets: local.assets, source }, "http://127.0.0.1:8787"),
    ).toThrow(/concrete build stamp/);
    expect(() =>
      assertServerBuild(
        local,
        source,
        { ok: true, build: buildIdentity(local.stamp, source), assets: local.assets, source: "unknown" },
        "http://127.0.0.1:8787",
      ),
    ).toThrow(/concrete server source stamp/);
  });

  it("surfaces the server's missing-dist error instead of passing", () => {
    const source = readServerSourceStamp(makeSource("same"));
    const local = readDistBuild(makeDist(INDEX, ["assets/main-aaa.js", "assets/main-bbb.css"]));
    expect(() =>
      assertServerBuild(
        local,
        source,
        { ok: false, error: "dist/ is missing assets referenced by index.html: assets/main-bbb.css; run `make build`." },
        "http://127.0.0.1:8787",
      ),
    ).toThrow(/main-bbb\.css/);
  });

  it("keeps the startup build identity after dist/index.html changes", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "taxharness-live-"));
    dirs.push(cwd);
    writeIndex(join(cwd, "dist"), INDEX, ["assets/main-aaa.js", "assets/main-bbb.css"]);
    symlinkSync(resolve(process.cwd(), "src"), join(cwd, "src"), "dir");
    const source = readServerSourceStamp(resolve(process.cwd(), "src"));
    const { child, url } = await startServer(cwd);
    try {
      const first = await readHealth(url);
      const recorded = readDistBuild(join(cwd, "dist"));
      expect(() => assertServerBuild(recorded, source, first, url)).not.toThrow();

      writeIndex(join(cwd, "dist"), REBUILT_INDEX, ["assets/main-ccc.js", "assets/main-ddd.css"]);
      const rebuilt = readDistBuild(join(cwd, "dist"));

      const second = await readHealth(url);
      expect(second).toEqual(first);
      expect(() => assertServerBuild(rebuilt, source, second, url)).toThrow(/serves a stale build/);
    } finally {
      await stopServer(child);
    }
  }, 30_000);

  it("keeps the startup source stamp after a src file changes", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "taxharness-live-"));
    dirs.push(cwd);
    writeIndex(join(cwd, "dist"), INDEX, ["assets/main-aaa.js", "assets/main-bbb.css"]);
    const srcCopy = join(cwd, "src");
    cpSync(resolve(process.cwd(), "src"), srcCopy, { recursive: true });
    const source = readServerSourceStamp(srcCopy);
    const { child, url } = await startServer(cwd);
    try {
      const first = await readHealth(url);
      expect(() => assertServerBuild(readDistBuild(join(cwd, "dist")), source, first, url)).not.toThrow();

      writeFileSync(join(srcCopy, "server", "build.ts"), "export const SOURCE_PROBE = 1;\n");
      const mutated = readServerSourceStamp(srcCopy);
      expect(mutated).not.toBe(source);

      const second = await readHealth(url);
      expect(second).toEqual(first);
      expect(() => assertServerBuild(readDistBuild(join(cwd, "dist")), mutated, second, url)).toThrow(/stale server source/);
    } finally {
      await stopServer(child);
    }
  }, 30_000);
});
