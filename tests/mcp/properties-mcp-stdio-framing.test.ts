import { spawn } from "node:child_process";

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createBoundedFrameQueue,
  createStdioLineFramer,
  DEFAULT_MAX_PENDING_BYTES,
  DEFAULT_MAX_PENDING_FRAMES,
} from "../../src/mcp/stdio-framing.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const ASCII_WHITESPACE_BYTES = new Set([9, 11, 12, 13, 32]);

function oracleFrameStream(stream: Buffer, maxBytes: number): { frames: Buffer[]; oversizedCount: number } {
  const frames: Buffer[] = [];
  let oversizedCount = 0;
  let lineStart = 0;

  const recordLine = (line: Buffer): void => {
    if (line.length > maxBytes) {
      oversizedCount += 1;
      return;
    }
    let onlyWhitespace = true;
    for (const byte of line) {
      if (!ASCII_WHITESPACE_BYTES.has(byte)) {
        onlyWhitespace = false;
        break;
      }
    }
    if (!onlyWhitespace) frames.push(Buffer.from(line));
  };

  for (let i = 0; i < stream.length; i += 1) {
    if (stream[i] === 10) {
      recordLine(stream.subarray(lineStart, i));
      lineStart = i + 1;
    }
  }
  if (lineStart < stream.length) {
    recordLine(stream.subarray(lineStart));
  }
  return { frames, oversizedCount };
}

function splitByOffsets(stream: Buffer, cutPoints: readonly number[]): Buffer[] {
  const sorted = [...cutPoints].map((point) => Math.max(0, Math.min(stream.length, point))).sort((a, b) => a - b);
  const chunks: Buffer[] = [];
  let prev = 0;
  for (const cut of sorted) {
    chunks.push(Buffer.from(stream.subarray(prev, cut)));
    prev = cut;
  }
  chunks.push(Buffer.from(stream.subarray(prev)));
  return chunks;
}

describe("MCP stdio line framing and bounded backpressure properties", () => {
  it("matches an independent line-splitting oracle across arbitrary chunk splits, CRLF, whitespace, invalid UTF-8, and oversized frames", () => {
    const byteAlphabet = fc.constantFrom(10, 13, 32, 9, 11, 12, 0, 65, 123, 125, 0x80, 0xc3, 0x28, 0xff);
    fc.assert(
      fc.property(
        fc.array(byteAlphabet, { maxLength: 180 }),
        fc.array(fc.integer({ min: 0, max: 180 }), { maxLength: 32 }),
        fc.integer({ min: 1, max: 40 }),
        (bytes, cuts, maxBytes) => {
          const stream = Buffer.from(bytes);
          const chunks = splitByOffsets(stream, cuts);
          const actualFrames: Buffer[] = [];
          let actualOversized = 0;
          const framer = createStdioLineFramer({
            maxBytes,
            onFrame: (frame) => {
              actualFrames.push(frame);
            },
            onOversized: () => {
              actualOversized += 1;
            },
          });
          for (const chunk of chunks) {
            framer.push(chunk);
            chunk.fill(0x58);
          }
          framer.flush();
          const expected = oracleFrameStream(stream, maxBytes);
          expect(actualOversized).toBe(expected.oversizedCount);
          expect(actualFrames.map((frame) => [...frame])).toEqual(expected.frames.map((frame) => [...frame]));
        },
      ),
      { numRuns: 250 },
    );
  });

  it("handles exact maxBytes boundary, oversized whitespace lines, discarding recovery across chunks, and invalid UTF-8 lines", () => {
    const frames: Buffer[] = [];
    let oversized = 0;
    const framer = createStdioLineFramer({
      maxBytes: 8,
      onFrame: (frame) => frames.push(frame),
      onOversized: () => {
        oversized += 1;
      },
    });
    framer.push(Buffer.from("1234567\r\n"));
    framer.push(Buffer.from("         \n"));
    framer.push(Buffer.from("abcdef"));
    framer.push(Buffer.from("ghijk"));
    framer.push(Buffer.from("lmno\nok\n"));
    framer.push(Buffer.from([0x20, 0xff, 0x80, 0x0a]));
    framer.push(Buffer.from("tail-ok"));
    framer.flush();

    expect(oversized).toBe(2);
    expect(frames.map((frame) => [...frame])).toEqual([
      [...Buffer.from("1234567\r")],
      [...Buffer.from("ok")],
      [0x20, 0xff, 0x80],
      [...Buffer.from("tail-ok")],
    ]);
  });

  it("processes 64000-newline bursts in linear time without enqueueing empty frames", () => {
    const frames: Buffer[] = [];
    let oversized = 0;
    const framer = createStdioLineFramer({
      maxBytes: 1024 * 1024,
      onFrame: (frame) => frames.push(frame),
      onOversized: () => {
        oversized += 1;
      },
    });
    const burst = Buffer.concat([Buffer.alloc(64_000, 10), Buffer.from('{"jsonrpc":"2.0","id":1,"method":"ping"}\n')]);
    const startedAt = performance.now();
    framer.push(burst);
    framer.flush();
    const elapsedMs = performance.now() - startedAt;

    expect(oversized).toBe(0);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.toString("utf8")).toBe('{"jsonrpc":"2.0","id":1,"method":"ping"}');
    expect(elapsedMs).toBeLessThan(500);
  });

  it("fires pause and resume callbacks under slow handlers and never drops frames in the active chunk", async () => {
    expect(DEFAULT_MAX_PENDING_FRAMES).toBeGreaterThan(0);
    expect(DEFAULT_MAX_PENDING_BYTES).toBeGreaterThan(0);

    const releases: Array<() => void> = [];
    const processed: string[] = [];
    let pauses = 0;
    let resumes = 0;

    const queue = createBoundedFrameQueue({
      maxPendingFrames: 3,
      resumePendingFrames: 1,
      maxPendingBytes: 1024,
      onPause: () => {
        pauses += 1;
      },
      onResume: () => {
        resumes += 1;
      },
      onFrame: async (frame) => {
        await new Promise<void>((resolveWait) => {
          releases.push(resolveWait);
        });
        processed.push(frame.toString("utf8"));
      },
    });

    const framer = createStdioLineFramer({
      maxBytes: 1024,
      onFrame: (frame) => queue.enqueue(frame),
      onOversized: () => {
        throw new Error("unexpected oversized frame");
      },
    });

    framer.push(Buffer.from("f1\nf2\nf3\nf4\nf5\n"));
    expect(pauses).toBe(1);
    expect(resumes).toBe(0);
    expect(queue.stats()).toEqual({ pendingFrames: 5, pendingBytes: 10, paused: true });

    const drainPromise = queue.drain();
    while (releases.length === 0) await new Promise((r) => setTimeout(r, 1));
    for (let i = 0; i < 4; i += 1) {
      while (releases.length === 0) await new Promise((r) => setTimeout(r, 1));
      releases.shift()!();
      await new Promise((r) => setTimeout(r, 1));
    }
    expect(resumes).toBe(1);
    expect(queue.stats().paused).toBe(false);

    while (releases.length === 0) await new Promise((r) => setTimeout(r, 1));
    releases.shift()!();
    await drainPromise;

    expect(processed).toEqual(["f1", "f2", "f3", "f4", "f5"]);
    expect(queue.stats()).toEqual({ pendingFrames: 0, pendingBytes: 0, paused: false });
  });

  it("applies byte-count backpressure bounds and continues draining after handler errors", async () => {
    const releases: Array<() => void> = [];
    const seen: string[] = [];
    let pauses = 0;
    let resumes = 0;

    const queue = createBoundedFrameQueue({
      maxPendingFrames: 100,
      maxPendingBytes: 16,
      resumePendingBytes: 8,
      onPause: () => {
        pauses += 1;
      },
      onResume: () => {
        resumes += 1;
      },
      onFrame: async (frame) => {
        const text = frame.toString("utf8");
        await new Promise<void>((resolveWait) => {
          releases.push(resolveWait);
        });
        seen.push(text);
        if (text.startsWith("boom")) throw new Error("handler failure");
      },
    });

    queue.enqueue(Buffer.from("boom-12345"));
    expect(pauses).toBe(0);
    queue.enqueue(Buffer.from("ok-67890"));
    expect(pauses).toBe(1);
    expect(queue.stats().paused).toBe(true);

    const drainPromise = queue.drain();
    while (releases.length === 0) await new Promise((r) => setTimeout(r, 1));
    releases.shift()!();
    while (releases.length === 0) await new Promise((r) => setTimeout(r, 1));
    expect(resumes).toBe(1);
    expect(queue.stats().paused).toBe(false);
    releases.shift()!();
    await drainPromise;

    expect(seen).toEqual(["boom-12345", "ok-67890"]);
  });

  it("answers ping quickly over src/mcp/server.ts --no-ui-bridge after 64000 newlines, invalid UTF-8, and CRLF", async () => {
    const child = spawn("bun", [MCP_LOCAL_SERVER, "--no-ui-bridge"], { cwd: process.cwd(), stdio: ["pipe", "pipe", "pipe"] });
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

    const waitForLines = (count: number, timeoutMs: number): Promise<string[]> =>
      new Promise((resolveLines, rejectLines) => {
        const timer = setTimeout(() => {
          rejectLines(new Error(`Timed out waiting for ${count} stdout lines; got: ${stdout}`));
        }, timeoutMs);
        const check = () => {
          const lines = stdout
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
          if (lines.length >= count) {
            clearTimeout(timer);
            child.stdout.off("data", check);
            resolveLines(lines);
          }
        };
        child.stdout.on("data", check);
        check();
      });

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "ping" })}\n`);
    await waitForLines(1, 5_000);

    const startedAt = performance.now();
    child.stdin.write(
      Buffer.concat([
        Buffer.alloc(64_000, 10),
        Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })}\r\n`),
        Buffer.from([0xff, 0xfe, 0x0a]),
        Buffer.from(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}`),
      ]),
    );
    child.stdin.end();

    const lines = await waitForLines(4, 2_000);
    const elapsedMs = performance.now() - startedAt;
    const exitCode = await new Promise<number | null>((resolveExit, rejectExit) => {
      child.on("error", rejectExit);
      child.on("close", (code) => resolveExit(code));
    });

    expect(exitCode).toBe(0);
    expect(stderr).toBe("");
    expect(elapsedMs).toBeLessThan(2_000);

    const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed[0]).toEqual({ jsonrpc: "2.0", id: 0, result: {} });
    expect(parsed[1]).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(parsed[2]).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid UTF-8." } });
    expect(parsed[3]).toEqual({ jsonrpc: "2.0", id: 2, result: {} });
  });
});
