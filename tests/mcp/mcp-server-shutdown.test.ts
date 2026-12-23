import { spawn } from "node:child_process";

import { describe, expect, it } from "vitest";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

describe("MCP stdio server signal shutdown", () => {
  it("drains queued requests on SIGTERM before exiting cleanly", async () => {
    const scriptPath = MCP_LOCAL_SERVER;
    const child = spawn("bun", [scriptPath, "--no-ui-bridge"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });

    const firstResponse = new Promise<void>((res) => {
      const onData = () => {
        if (stdout.includes('"id":1')) {
          child.stdout.off("data", onData);
          res();
        }
      };
      child.stdout.on("data", onData);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\n`);

    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "taxharness_template", arguments: { taxYear: 2025 } } })}\n`,
    );
    await firstResponse;
    child.kill("SIGTERM");

    const exitCode = await new Promise<number | null>((res, rej) => {
      child.on("error", rej);
      child.on("close", (code) => res(code));
    });
    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    const responses = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(responses.map((r) => r.id)).toContain(1);
    expect(responses.map((r) => r.id)).toContain(2);
  });
});
