import { type ChildProcess, spawn } from "node:child_process";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const READY_LINE_RE = /^TaxHarness local server running at (http:\/\/[^\s]+)$/;

export interface SpawnLocalServerOptions {
  script?: string;
  args?: readonly string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs?: number;
  isReady?: (url: string) => Promise<boolean>;
}

export interface StartedLocalServer {
  child: ChildProcess;
  url: string;
  port: number;
  getStdout: () => string;
  getStderr: () => string;
}

export function parseListeningUrl(stdout: string): string | null {
  const lastNewline = stdout.lastIndexOf("\n");
  if (lastNewline < 0) return null;
  const complete = stdout.slice(0, lastNewline);
  for (const rawLine of complete.split(/\r?\n/)) {
    const match = READY_LINE_RE.exec(rawLine.trim());
    if (match?.[1]) return match[1];
  }
  return null;
}

export async function stopLocalServer(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null || child.killed) return;
  const exited = new Promise<void>((resolvePromise) => {
    child.once("exit", () => resolvePromise());
    child.once("close", () => resolvePromise());
    child.once("error", () => resolvePromise());
  });
  const killed = child.kill("SIGKILL");
  if (!killed || child.exitCode !== null || child.signalCode !== null) return;
  await exited;
}

function parsePortFromUrl(url: string): number {
  const port = Number(new URL(url).port);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error(`local server reported an invalid listening URL: ${url}`);
  }
  return port;
}

export async function spawnLocalServer(options: SpawnLocalServerOptions): Promise<StartedLocalServer> {
  const script = options.script ?? resolve(process.cwd(), "src/server/local-server.ts");
  const args = options.args ?? [];
  const timeoutMs = options.timeoutMs ?? 15_000;
  const child = spawn("bun", [script, ...args], { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] });

  let stdout = "";
  let stderr = "";
  let spawnError: Error | null = null;

  child.on("error", (error) => {
    spawnError = error;
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  const deadline = Date.now() + timeoutMs;

  try {
    let url: string | null = null;
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError;
      url = parseListeningUrl(stdout);
      if (url) break;
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`local server exited before reporting listening URL: ${stderr}`);
      }
      await delay(25);
    }
    if (!url) {
      throw new Error(`local server did not report listening URL within ${timeoutMs}ms: ${stderr}`);
    }
    const port = parsePortFromUrl(url);
    if (options.isReady) {
      while (Date.now() < deadline) {
        if (spawnError) throw spawnError;
        if (child.exitCode !== null || child.signalCode !== null) {
          throw new Error(`local server exited before becoming ready: ${stderr}`);
        }
        let ready = false;
        try {
          ready = await options.isReady(url);
        } catch {
          ready = false;
        }
        if (ready) {
          return { child, url, port, getStdout: () => stdout, getStderr: () => stderr };
        }
        await delay(50);
      }
      throw new Error(`local server did not become ready within ${timeoutMs}ms: ${stderr}`);
    }
    return { child, url, port, getStdout: () => stdout, getStderr: () => stderr };
  } catch (error) {
    await stopLocalServer(child);
    throw error;
  }
}
