import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createBoundedFrameQueue,
  createStdioLineFramer,
  DEFAULT_MAX_PENDING_BYTES,
  DEFAULT_MAX_PENDING_FRAMES,
} from "../../src/mcp/stdio-framing.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

interface TimedMessage {
  ts: number;
  msg: Record<string, unknown>;
}

interface StdioHarness {
  child: ChildProcessWithoutNullStreams;
  responses: TimedMessage[];
  stderr: () => string;
  send: (payload: unknown) => void;
  sendRaw: (raw: string | Buffer) => void;
  waitForId: (id: string | number, timeoutMs?: number) => Promise<TimedMessage>;
  waitForCount: (count: number, timeoutMs?: number) => Promise<TimedMessage[]>;
  closeAndWait: () => Promise<number | null>;
}

function spawnStdioServer(): StdioHarness {
  const child = spawn("bun", [MCP_LOCAL_SERVER, "--no-ui-bridge"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
  const responses: TimedMessage[] = [];
  let stdoutBuf = "";
  let stderrText = "";
  const listeners = new Set<() => void>();

  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    stdoutBuf += chunk;
    for (let idx = stdoutBuf.indexOf("\n"); idx !== -1; idx = stdoutBuf.indexOf("\n")) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (line.length > 0) {
        responses.push({ ts: performance.now(), msg: JSON.parse(line) as Record<string, unknown> });
      }
    }
    for (const notify of listeners) notify();
  });
  child.stderr.on("data", (chunk: string) => {
    stderrText += chunk;
  });

  const send = (payload: unknown): void => {
    child.stdin.write(`${JSON.stringify(payload)}\n`);
  };

  const sendRaw = (raw: string | Buffer): void => {
    child.stdin.write(raw);
  };

  const waitForId = (id: string | number, timeoutMs = 10_000): Promise<TimedMessage> =>
    new Promise((resolveWait, rejectWait) => {
      const check = () => {
        const found = responses.find((entry) => entry.msg.id === id);
        if (found) {
          clearTimeout(timer);
          listeners.delete(check);
          resolveWait(found);
        }
      };
      const timer = setTimeout(() => {
        listeners.delete(check);
        rejectWait(
          new Error(`Timed out waiting for response id=${String(id)}; received=${JSON.stringify(responses.map((r) => r.msg.id))}`),
        );
      }, timeoutMs);
      listeners.add(check);
      check();
    });

  const waitForCount = (count: number, timeoutMs = 10_000): Promise<TimedMessage[]> =>
    new Promise((resolveWait, rejectWait) => {
      const check = () => {
        if (responses.length >= count) {
          clearTimeout(timer);
          listeners.delete(check);
          resolveWait([...responses]);
        }
      };
      const timer = setTimeout(() => {
        listeners.delete(check);
        rejectWait(new Error(`Timed out waiting for ${count} responses; got ${responses.length}`));
      }, timeoutMs);
      listeners.add(check);
      check();
    });

  const closeAndWait = (): Promise<number | null> => {
    child.stdin.end();
    return new Promise((resolveExit, rejectExit) => {
      child.on("error", rejectExit);
      child.on("close", (code) => resolveExit(code));
    });
  };

  return { child, responses, stderr: () => stderrText, send, sendRaw, waitForId, waitForCount, closeAndWait };
}

function busyWaitScript(durationMs: number, returnValue: unknown): string {
  return `const end = Date.now() + ${durationMs}; while (Date.now() < end) {} return ${JSON.stringify(returnValue)};`;
}

describe("MCP stdio control-plane bypass, cancellation, and tool-lane serialization", () => {
  it("answers ping, tools/list, resources/*, prompts/*, initialize, server/discover, and parse errors while a 1500ms code sandbox runs", async () => {
    const server = spawnStdioServer();
    try {
      server.send({ jsonrpc: "2.0", id: "warmup", method: "ping" });
      await server.waitForId("warmup", 5_000);

      const codeSentAt = performance.now();
      server.send({
        jsonrpc: "2.0",
        id: "code-1",
        method: "tools/call",
        params: { name: "taxharness_code_execute", arguments: { code: busyWaitScript(1_500, { ok: true }) } },
      });

      await new Promise((r) => setTimeout(r, 150));

      const controlRequests = [
        { id: "ctrl-ping", method: "ping" },
        { id: "ctrl-init", method: "initialize", params: { protocolVersion: "2025-11-25" } },
        { id: "ctrl-discover", method: "server/discover" },
        { id: "ctrl-tools", method: "tools/list" },
        { id: "ctrl-res-list", method: "resources/list" },
        { id: "ctrl-res-read", method: "resources/read", params: { uri: "taxharness://catalog" } },
        { id: "ctrl-prompts-list", method: "prompts/list" },
      ] as const;

      for (const req of controlRequests) {
        server.send({ jsonrpc: "2.0", ...req });
      }
      server.sendRaw("{not-valid-json\n");

      const ctrlResults = await Promise.all(controlRequests.map((req) => server.waitForId(req.id, 1_000)));

      const parseErr = await new Promise<TimedMessage>((resolveErr, rejectErr) => {
        const timer = setTimeout(() => rejectErr(new Error("Timed out waiting for parse error")), 1_000);
        const poll = setInterval(() => {
          const found = server.responses.find((r) => r.msg.id === null);
          if (found) {
            clearInterval(poll);
            clearTimeout(timer);
            resolveErr(found);
          }
        }, 5);
      });

      const codeResult = await server.waitForId("code-1", 10_000);
      const codeElapsedMs = codeResult.ts - codeSentAt;

      expect(codeElapsedMs).toBeGreaterThanOrEqual(1_400);
      for (const res of ctrlResults) {
        expect(res.ts).toBeLessThan(codeResult.ts);
        expect("result" in res.msg).toBe(true);
      }
      expect(parseErr.ts).toBeLessThan(codeResult.ts);
      expect(parseErr.msg).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON." } });

      const exitCode = await server.closeAndWait();
      expect(exitCode).toBe(0);
      expect(server.stderr()).toBe("");
    } finally {
      server.child.kill("SIGKILL");
    }
  }, 20_000);

  it("aborts an active taxharness_code_execute worker on notifications/cancelled, suppresses its response, and unblocks queued tool calls", async () => {
    const server = spawnStdioServer();
    try {
      server.send({ jsonrpc: "2.0", id: 0, method: "ping" });
      await server.waitForId(0, 5_000);

      server.send({
        jsonrpc: "2.0",
        id: 101,
        method: "tools/call",
        params: { name: "taxharness_code_execute", arguments: { code: busyWaitScript(10_000, "should-not-finish") } },
      });
      server.send({
        jsonrpc: "2.0",
        id: 102,
        method: "tools/call",
        params: { name: "taxharness_tool_search", arguments: { query: "template" } },
      });
      server.send({
        jsonrpc: "2.0",
        id: 103,
        method: "tools/call",
        params: { name: "taxharness_tool_search", arguments: { query: "calculate" } },
      });

      await new Promise((r) => setTimeout(r, 250));

      server.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 102, reason: "cancel queued" } });
      server.send({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 101, reason: "cancel active" } });

      const afterCancel = await server.waitForId(103, 2_000);

      expect("result" in afterCancel.msg).toBe(true);

      await new Promise((r) => setTimeout(r, 150));
      const ids = server.responses.map((r) => r.msg.id);
      expect(ids).not.toContain(101);
      expect(ids).not.toContain(102);
      expect(ids).toContain(103);

      const exitCode = await server.closeAndWait();
      expect(exitCode).toBe(0);
      expect(server.stderr()).toBe("");
    } finally {
      server.child.kill("SIGKILL");
    }
  }, 20_000);

  it("aborts an active taxharness_code_execute worker on SIGTERM and exits cleanly without waiting for the script", async () => {
    const server = spawnStdioServer();
    try {
      server.send({ jsonrpc: "2.0", id: "boot", method: "ping" });
      await server.waitForId("boot", 5_000);

      server.send({
        jsonrpc: "2.0",
        id: "long-script",
        method: "tools/call",
        params: { name: "taxharness_code_execute", arguments: { code: busyWaitScript(10_000, "never") } },
      });

      await new Promise((r) => setTimeout(r, 250));
      server.child.kill("SIGTERM");

      const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
        const timer = setTimeout(() => rejectExit(new Error("Timed out waiting for SIGTERM shutdown")), 2_500);
        server.child.on("error", (err) => {
          clearTimeout(timer);
          rejectExit(err);
        });
        server.child.on("close", (code) => {
          clearTimeout(timer);
          resolveExit(code);
        });
      });

      expect(exitCode).toBe(0);
      expect(server.stderr()).toBe("");
    } finally {
      server.child.kill("SIGKILL");
    }
  }, 20_000);

  it("executes queued tools/call requests strictly in FIFO order across bursts exceeding DEFAULT_MAX_PENDING_FRAMES", async () => {
    const server = spawnStdioServer();
    try {
      server.send({ jsonrpc: "2.0", id: "ready", method: "ping" });
      await server.waitForId("ready", 5_000);

      const burstCount = DEFAULT_MAX_PENDING_FRAMES + 16;
      const expectedIds: number[] = [];
      const lines: string[] = [];
      for (let i = 1; i <= burstCount; i += 1) {
        expectedIds.push(i);
        lines.push(
          JSON.stringify({
            jsonrpc: "2.0",
            id: i,
            method: "tools/call",
            params: { name: "taxharness_tool_search", arguments: { query: `template` } },
          }),
        );
      }

      server.sendRaw(`${lines.join("\n")}\n`);
      const all = await server.waitForCount(1 + burstCount, 15_000);
      const toolIds = all.slice(1).map((entry) => entry.msg.id);

      expect(toolIds).toEqual(expectedIds);

      const exitCode = await server.closeAndWait();
      expect(exitCode).toBe(0);
      expect(server.stderr()).toBe("");
    } finally {
      server.child.kill("SIGKILL");
    }
  }, 20_000);

  it("preserves bounded queue FIFO and pause/resume backpressure invariants across arbitrary frame batches", async () => {
    expect(DEFAULT_MAX_PENDING_FRAMES).toBeGreaterThan(0);
    expect(DEFAULT_MAX_PENDING_BYTES).toBeGreaterThan(0);

    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 6 }),
        fc.array(fc.stringMatching(/^[a-z0-9]{1,8}$/), { minLength: 1, maxLength: 20 }),
        async (maxPendingFrames, payloads) => {
          const releases: Array<() => void> = [];
          const processed: string[] = [];
          let pauses = 0;
          let resumes = 0;

          const queue = createBoundedFrameQueue({
            maxPendingFrames,
            maxPendingBytes: 64 * 1024,
            onPause: () => {
              pauses += 1;
            },
            onResume: () => {
              resumes += 1;
            },
            onFrame: async (frame) => {
              await new Promise<void>((resolveStep) => {
                releases.push(resolveStep);
              });
              processed.push(frame.toString("utf8"));
            },
          });

          const framer = createStdioLineFramer({
            maxBytes: 1024,
            onFrame: (frame) => queue.enqueue(frame),
            onOversized: () => {
              throw new Error("unexpected oversized");
            },
          });

          framer.push(Buffer.from(`${payloads.join("\n")}\n`));
          if (payloads.length >= maxPendingFrames) {
            expect(pauses).toBe(1);
            expect(queue.stats().paused).toBe(true);
          }

          const drained = queue.drain();
          for (let i = 0; i < payloads.length; i += 1) {
            while (releases.length === 0) await new Promise((r) => setTimeout(r, 1));
            releases.shift()!();
          }
          await drained;

          expect(processed).toEqual(payloads);
          expect(resumes).toBe(pauses);
          expect(queue.stats()).toEqual({ pendingFrames: 0, pendingBytes: 0, paused: false });
        },
      ),
      { numRuns: 25 },
    );
  });

  it("completes pipelined control-plane and invalid frames in arrival order before trailing tools/call frames", async () => {
    const server = spawnStdioServer();
    try {
      const controlMethods = ["ping", "tools/list", "resources/list", "prompts/list"] as const;
      await fc.assert(
        fc.asyncProperty(fc.array(fc.constantFrom(...controlMethods, "invalid-id"), { minLength: 2, maxLength: 6 }), async (kinds) => {
          const baseCount = server.responses.length;
          const prefix = `pipe-${baseCount}`;
          const expectedIds: Array<string | null> = [];
          const lines: string[] = [];
          for (let i = 0; i < kinds.length; i += 1) {
            const kind = kinds[i];
            if (kind === "invalid-id") {
              lines.push(JSON.stringify({ jsonrpc: "2.0", id: true, method: "tools/list" }));
              expectedIds.push(null);
            } else {
              const id = `${prefix}-ctrl-${i}`;
              lines.push(JSON.stringify({ jsonrpc: "2.0", id, method: kind }));
              expectedIds.push(id);
            }
          }
          const toolId = `${prefix}-tool`;
          lines.push(
            JSON.stringify({
              jsonrpc: "2.0",
              id: toolId,
              method: "tools/call",
              params: { name: "taxharness_tool_search", arguments: { category: "ui" } },
            }),
          );
          expectedIds.push(toolId);

          server.sendRaw(`${lines.join("\n")}\n`);
          const all = await server.waitForCount(baseCount + expectedIds.length, 10_000);
          const slice = all.slice(baseCount, baseCount + expectedIds.length);
          expect(slice.map((entry) => entry.msg.id)).toEqual(expectedIds);
        }),
        { numRuns: 10 },
      );

      const exitCode = await server.closeAndWait();
      expect(exitCode).toBe(0);
      expect(server.stderr()).toBe("");
    } finally {
      server.child.kill("SIGKILL");
    }
  }, 20_000);
});
