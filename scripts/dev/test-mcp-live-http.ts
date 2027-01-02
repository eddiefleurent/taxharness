import { spawn } from "node:child_process";
import { resolve } from "node:path";
import {
  EXPECTED_HTTP_TOOL_COUNT,
  EXPORT_INPUT,
  HTTP_TOOLS_LIST_MAX_BYTES,
  type LiveCheckContext,
  parseJsonRpc,
  parseRpc,
  postJson,
  readArray,
  readFirstContentText,
  readRecord,
} from "./test-mcp-live-shared.js";

const READY_LINE_RE = /^TaxHarness local server running at (http:\/\/[^\s]+)$/;

function parseListeningUrl(stdout: string): string | null {
  const lastNewline = stdout.lastIndexOf("\n");
  if (lastNewline < 0) return null;
  const complete = stdout.slice(0, lastNewline);
  for (const rawLine of complete.split(/\r?\n/)) {
    const match = READY_LINE_RE.exec(rawLine.trim());
    if (match?.[1]) return match[1];
  }
  return null;
}

export async function runHttp(ctx: LiveCheckContext): Promise<void> {
  const { check, noPii } = ctx;
  const child = spawn("bun", [resolve(process.cwd(), "src/server/local-server.ts")], {
    cwd: process.cwd(),
    env: { ...process.env, TAXHARNESS_PORT: "0" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdoutLog = "";
  let serverLog = "";
  child.stdout.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    stdoutLog += text;
    serverLog += text;
  });
  child.stderr.on("data", (chunk: Buffer) => {
    serverLog += chunk.toString();
  });
  try {
    let base: string | null = null;
    let ready = false;
    for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
      if (child.exitCode !== null || child.signalCode !== null) break;
      base ??= parseListeningUrl(stdoutLog);
      if (base) {
        try {
          const probe = await postJson(base, { jsonrpc: "2.0", id: 0, method: "ping" });
          ready = probe.status === 200;
          await probe.text();
        } catch {
          ready = false;
        }
      }
      if (!ready) await new Promise((done) => setTimeout(done, 250));
    }
    check("http server ready", ready && base !== null, serverLog.slice(0, 200));
    if (!ready || !base) return;
    const hasSecHeaders = (r: Response) =>
      (r.headers.get("cache-control") ?? "").includes("no-store") &&
      (r.headers.get("content-security-policy") ?? "").includes("default-src 'none'");
    const init = await postJson(base, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } });
    check("http initialize 200 + version header", init.status === 200 && init.headers.get("mcp-protocol-version") === "2025-11-25");
    check("http initialize no-store + CSP", hasSecHeaders(init));
    await init.text();
    const notification = await postJson(base, { jsonrpc: "2.0", method: "notifications/initialized" });
    check("http notifications/initialized 202 empty", notification.status === 202 && (await notification.text()) === "");
    const list = await postJson(base, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const listBody = parseRpc(await list.json());
    const httpTools = readArray(listBody.result, "tools");
    check(`http tools/list has ${EXPECTED_HTTP_TOOL_COUNT} tools`, httpTools.length === EXPECTED_HTTP_TOOL_COUNT, String(httpTools.length));
    const httpBytes = Buffer.byteLength(JSON.stringify(listBody.result ?? {}));
    check(`http tools/list under ${HTTP_TOOLS_LIST_MAX_BYTES} bytes`, httpBytes < HTTP_TOOLS_LIST_MAX_BYTES, String(httpBytes));
    for (const name of ["taxharness_calculate", "taxharness_transfer_sheet", "taxharness_txf"]) {
      const response = await postJson(base, {
        jsonrpc: "2.0",
        id: name,
        method: "tools/call",
        params: { name, arguments: { input: EXPORT_INPUT, intent: "http smoke check" } },
      });
      const text = await response.text();
      check(`http ${name} 200`, response.status === 200);
      noPii(`http ${name}`, text);
      check(`http ${name} intent not echoed`, !text.includes("http smoke check"));
      const body = parseJsonRpc(text);
      check(
        `http ${name} structured parity`,
        JSON.stringify(readRecord(body.result, "structuredContent")) === JSON.stringify(JSON.parse(readFirstContentText(body.result))),
      );
    }
    const resource = await postJson(base, { jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "taxharness://catalog" } });
    check("http resources/read catalog", JSON.stringify(await resource.json()).includes("taxharness_txf"));
    const prompt = await postJson(base, {
      jsonrpc: "2.0",
      id: 4,
      method: "prompts/get",
      params: { name: "tax_interview", arguments: { taxYear: "2025" } },
    });
    check("http prompts/get tax_interview", JSON.stringify(await prompt.json()).includes("taxharness_txf"));
    const meta2026 = { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } };
    const valid2026 = await postJson(
      base,
      { jsonrpc: "2.0", id: 5, method: "tools/list", params: meta2026 },
      { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" },
    );
    check("http 2026 valid Mcp-Method 200", valid2026.status === 200);
    await valid2026.text();
    for (const [label, id, headers] of [
      ["missing Mcp-Method", 6, { "MCP-Protocol-Version": "2026-07-28" }],
      ["mismatched Mcp-Method", 7, { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "ping" }],
    ] as const) {
      const res = await postJson(base, { jsonrpc: "2.0", id, method: "tools/list", params: meta2026 }, headers);
      check(`http 2026 ${label} 400 -32020`, res.status === 400 && parseRpc(await res.json()).error?.code === -32020);
    }
    const badVersion = await postJson(base, { jsonrpc: "2.0", id: 8, method: "ping" }, { "MCP-Protocol-Version": "1999-01-01" });
    check("http unsupported version 400 -32022", badVersion.status === 400 && parseRpc(await badVersion.json()).error?.code === -32022);
    const evilOrigin = await postJson(base, { jsonrpc: "2.0", id: 9, method: "ping" }, { Origin: "https://evil.example.com" });
    check("http unknown Origin 403 no-store CSP", evilOrigin.status === 403 && hasSecHeaders(evilOrigin));
    await evilOrigin.text();
    const options = await fetch(`${base}/mcp`, { method: "OPTIONS", headers: { Origin: base } });
    check("http OPTIONS 204 CORS", options.status === 204 && options.headers.get("access-control-allow-origin") === base);
    const httpMethods = ["GET", "DELETE", "PUT", "PATCH", "HEAD"];
    for (const method of httpMethods) {
      const response = await fetch(`${base}/mcp`, { method });
      check(`http ${method} 405`, response.status === 405);
      await response.text();
    }
    const spoofed = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "text/plain; profile=application/json", Accept: "application/json" },
      body: "{}",
    });
    check("http spoofed Content-Type 415", spoofed.status === 415);
    await spoofed.text();
    let pulls = 0;
    const chunk = new Uint8Array(64 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls > 32) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const oversizedInit: RequestInit = Object.assign(
      { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: stream },
      { duplex: "half" },
    );
    const oversized = await fetch(`${base}/mcp`, oversizedInit);
    check("http chunked over 512 KiB 413", oversized.status === 413, `pulls=${pulls}`);
    await oversized.text();
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      await Promise.race([new Promise((done) => child.once("exit", done)), new Promise((done) => setTimeout(done, 3000))]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
  }
}
