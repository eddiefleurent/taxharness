import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_CHAT_URL,
  GATEWAY_MAX_ERROR_BYTES,
  GATEWAY_MAX_JSON_BYTES,
  GatewayRedirectError,
  GatewayResponseTooLargeError,
  isGatewayRedirectError,
  postGatewayJson,
  prepareGatewayRequest,
  rethrowGatewayRedirect,
} from "../../src/ai/gateway.js";
import { postDecisions, transcribe } from "../../src/ai/index.js";

function chunkedStream(chunks: readonly Uint8Array[], onCancel?: () => void, onPull?: (index: number) => void): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (index >= chunks.length) {
          controller.close();
          return;
        }
        onPull?.(index);
        const chunk = chunks[index];
        index++;
        if (chunk) controller.enqueue(chunk);
      },
      cancel() {
        onCancel?.();
      },
    },
    { highWaterMark: 0 },
  );
}

function makeGatewayOptions(overrides: {
  fetchImpl: typeof fetch;
  body?: string;
  redirectFence?: { failed: boolean };
  attemptCostsUsd?: number[];
  gatewayRetryReserveUsd?: number;
  delayFn?: (ms: number) => Promise<void>;
  retryDelayMs?: (attempt: number, err: unknown) => number | null;
  createHttpError?: (res: Response, body: string) => Error;
  maxErrorBytes?: number;
  maxJsonBytes?: number;
}) {
  return {
    apiKey: "test-key",
    body: overrides.body ?? JSON.stringify({ ok: true }),
    timeoutMs: 5_000,
    config: {
      ...(overrides.redirectFence ? { redirectFence: overrides.redirectFence } : {}),
      ...(overrides.attemptCostsUsd ? { attemptCostsUsd: overrides.attemptCostsUsd } : {}),
      ...(overrides.gatewayRetryReserveUsd !== undefined ? { gatewayRetryReserveUsd: overrides.gatewayRetryReserveUsd } : {}),
    },
    fetchImpl: overrides.fetchImpl,
    delayFn: overrides.delayFn ?? (async () => undefined),
    createHttpError:
      overrides.createHttpError ??
      ((res: Response, body: string) => Object.assign(new Error(`HTTP ${res.status}: ${body}`), { status: res.status, body })),
    retryDelayMs: overrides.retryDelayMs ?? ((attempt: number) => (attempt < 3 ? 1 : null)),
    ...(overrides.maxErrorBytes !== undefined ? { maxErrorBytes: overrides.maxErrorBytes } : {}),
    ...(overrides.maxJsonBytes !== undefined ? { maxJsonBytes: overrides.maxJsonBytes } : {}),
  };
}

describe("gateway Node.js redirect detection and response body caps", () => {
  it("fails fast on Node.js undici redirect TypeError without retrying or metering retry cost", async () => {
    const prepared = prepareGatewayRequest(DEFAULT_CHAT_URL);
    const fence = { failed: false };
    const attemptCostsUsd: number[] = [];
    let fetchCalls = 0;
    let delayCalls = 0;

    const undiciRedirectError = new TypeError("fetch failed", { cause: new Error("unexpected redirect") });

    await expect(
      postGatewayJson(
        prepared,
        makeGatewayOptions({
          redirectFence: fence,
          attemptCostsUsd,
          gatewayRetryReserveUsd: 0.25,
          fetchImpl: async () => {
            fetchCalls++;
            throw undiciRedirectError;
          },
          delayFn: async () => {
            delayCalls++;
          },
        }),
      ),
    ).rejects.toBeInstanceOf(GatewayRedirectError);

    expect(fetchCalls).toBe(1);
    expect(delayCalls).toBe(0);
    expect(fence.failed).toBe(true);
    expect(attemptCostsUsd).toEqual([]);
  });

  it("detects redirect errors across Bun code, case-insensitive message, and bounded cause chains up to 4 hops", () => {
    expect(isGatewayRedirectError(new GatewayRedirectError())).toBe(true);
    expect(isGatewayRedirectError({ code: "UnexpectedRedirect" })).toBe(true);
    expect(isGatewayRedirectError(new TypeError("fetch failed", { cause: new Error("Unexpected Redirect") }))).toBe(true);

    const fourHops = new Error("hop0", {
      cause: new Error("hop1", { cause: new Error("hop2", { cause: new Error("hop3", { cause: new Error("unexpected redirect") }) }) }),
    });
    expect(isGatewayRedirectError(fourHops)).toBe(true);

    const fiveHops = new Error("hop0", { cause: fourHops });
    expect(isGatewayRedirectError(fiveHops)).toBe(false);

    const cyclic: { message: string; cause?: unknown } = { message: "network error" };
    cyclic.cause = cyclic;
    expect(isGatewayRedirectError(cyclic)).toBe(false);

    const fence = { failed: false };
    expect(() => rethrowGatewayRedirect(fourHops, fence)).toThrow(GatewayRedirectError);
    expect(fence.failed).toBe(true);
  });

  it("classifies a real runtime fetch redirect error against a local 302 server", async () => {
    const server = createServer((_req, res) => {
      res.statusCode = 302;
      res.setHeader("Location", "https://off-gateway.example/");
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    const url = `http://127.0.0.1:${address.port}/redirect`;

    try {
      let caught: unknown;
      try {
        await fetch(url, { method: "POST", redirect: "error" });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect(isGatewayRedirectError(caught)).toBe(true);
      const fence = { failed: false };
      expect(() => rethrowGatewayRedirect(caught, fence)).toThrow(GatewayRedirectError);
      expect(fence.failed).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("truncates oversized HTTP 500 error bodies, cancels the stream early, and handles split UTF-8 safely", async () => {
    const prepared = prepareGatewayRequest(DEFAULT_CHAT_URL);
    const encoder = new TextEncoder();
    const emojiChunk = encoder.encode("🚨".repeat(16));
    const chunks = Array.from({ length: 100 }, () => emojiChunk);
    let cancelled = false;
    let pulledChunks = 0;
    let capturedBody = "";

    const cap = 15;
    await expect(
      postGatewayJson(
        prepared,
        makeGatewayOptions({
          maxErrorBytes: cap,
          retryDelayMs: () => null,
          fetchImpl: async () =>
            new Response(
              chunkedStream(
                chunks,
                () => {
                  cancelled = true;
                },
                () => {
                  pulledChunks++;
                },
              ),
              { status: 500 },
            ),
          createHttpError: (res, body) => {
            capturedBody = body;
            return Object.assign(new Error(`HTTP ${res.status}`), { status: res.status, body });
          },
        }),
      ),
    ).rejects.toThrow("HTTP 500");

    expect(cancelled).toBe(true);
    expect(pulledChunks).toBeLessThan(5);
    expect(encoder.encode(capturedBody).byteLength).toBeLessThanOrEqual(cap + 3);
    expect(capturedBody.startsWith("🚨🚨🚨")).toBe(true);
  });

  it("rejects oversized HTTP 200 JSON streams without retrying and cancels the stream", async () => {
    const prepared = prepareGatewayRequest(DEFAULT_CHAT_URL);
    const chunk = new TextEncoder().encode("a".repeat(256));
    const chunks = Array.from({ length: 200 }, () => chunk);
    let cancelled = false;
    let pulledChunks = 0;
    let fetchCalls = 0;
    let delayCalls = 0;

    await expect(
      postGatewayJson(
        prepared,
        makeGatewayOptions({
          maxJsonBytes: 512,
          fetchImpl: async () => {
            fetchCalls++;
            return new Response(
              chunkedStream(
                chunks,
                () => {
                  cancelled = true;
                },
                () => {
                  pulledChunks++;
                },
              ),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          },
          delayFn: async () => {
            delayCalls++;
          },
        }),
      ),
    ).rejects.toBeInstanceOf(GatewayResponseTooLargeError);

    expect(fetchCalls).toBe(1);
    expect(delayCalls).toBe(0);
    expect(cancelled).toBe(true);
    expect(pulledChunks).toBeLessThanOrEqual(4);
  });

  it("rejects HTTP 200 responses with oversized Content-Length before pulling body chunks", async () => {
    const prepared = prepareGatewayRequest(DEFAULT_CHAT_URL);
    let cancelled = false;
    let pulledChunks = 0;
    let fetchCalls = 0;

    await expect(
      postGatewayJson(
        prepared,
        makeGatewayOptions({
          maxJsonBytes: 128,
          fetchImpl: async () => {
            fetchCalls++;
            return new Response(
              chunkedStream(
                [new TextEncoder().encode('{"ok":true}')],
                () => {
                  cancelled = true;
                },
                () => {
                  pulledChunks++;
                },
              ),
              { status: 200, headers: { "Content-Type": "application/json", "Content-Length": "999999" } },
            );
          },
        }),
      ),
    ).rejects.toBeInstanceOf(GatewayResponseTooLargeError);

    expect(fetchCalls).toBe(1);
    expect(cancelled).toBe(true);
    expect(pulledChunks).toBe(0);
  });

  it("enforces caps on synthetic mock Response objects where body is null", async () => {
    const prepared = prepareGatewayRequest(DEFAULT_CHAT_URL);

    let capturedErrorBody = "";
    const nullBodyErrorResponse = {
      ok: false,
      status: 500,
      type: "basic",
      body: null,
      headers: new Headers(),
      text: async () => "x".repeat(100),
    } as unknown as Response;

    await expect(
      postGatewayJson(
        prepared,
        makeGatewayOptions({
          maxErrorBytes: 16,
          retryDelayMs: () => null,
          fetchImpl: async () => nullBodyErrorResponse,
          createHttpError: (res, body) => {
            capturedErrorBody = body;
            return Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
          },
        }),
      ),
    ).rejects.toThrow("HTTP 500");
    expect(capturedErrorBody).toBe("x".repeat(16));

    const nullBodyJsonResponse = {
      ok: true,
      status: 200,
      type: "basic",
      body: null,
      headers: new Headers(),
      text: async () => JSON.stringify({ data: "y".repeat(200) }),
    } as unknown as Response;

    await expect(
      postGatewayJson(prepared, makeGatewayOptions({ maxJsonBytes: 64, fetchImpl: async () => nullBodyJsonResponse })),
    ).rejects.toBeInstanceOf(GatewayResponseTooLargeError);
  });

  it("returns valid JSON and error snippets under the configured caps", async () => {
    const prepared = prepareGatewayRequest(DEFAULT_CHAT_URL);
    expect(GATEWAY_MAX_ERROR_BYTES).toBe(16 * 1024);
    expect(GATEWAY_MAX_JSON_BYTES).toBe(4 * 1024 * 1024);

    const json = await postGatewayJson(
      prepared,
      makeGatewayOptions({ fetchImpl: async () => Response.json({ choices: [{ message: { content: "ok" } }] }) }),
    );
    expect(json).toEqual({ choices: [{ message: { content: "ok" } }] });

    let capturedBody = "";
    await expect(
      postGatewayJson(
        prepared,
        makeGatewayOptions({
          retryDelayMs: () => null,
          fetchImpl: async () => new Response("upstream detail", { status: 502 }),
          createHttpError: (res, body) => {
            capturedBody = body;
            return Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
          },
        }),
      ),
    ).rejects.toThrow("HTTP 502");
    expect(capturedBody).toBe("upstream detail");
  });
});

it("cancels pending backoff without dispatching another request", async () => {
  const controller = new AbortController();
  let calls = 0;
  const options = makeGatewayOptions({
    fetchImpl: async () => {
      calls++;
      return new Response("", { status: 429 });
    },
    delayFn: async () => {
      controller.abort();
      await new Promise<void>(() => undefined);
    },
  });
  await expect(
    postGatewayJson(prepareGatewayRequest(DEFAULT_CHAT_URL), { ...options, config: { signal: controller.signal } }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(calls).toBe(1);
});

describe("gateway, transcribe, and decisions ZDR enforcement", () => {
  const DECISIONS_URL = "https://openrouter.ai/api/v1/decisions";

  it("normalizes provider.zdr to true in postGatewayJson for chat and decisions endpoints while preserving valid provider siblings", async () => {
    const cases: Array<{ url: string; input: Record<string, unknown>; expectedProvider: Record<string, unknown> }> = [
      { url: DEFAULT_CHAT_URL, input: { model: "m", messages: [] }, expectedProvider: { zdr: true } },
      { url: DEFAULT_CHAT_URL, input: { model: "m", provider: { zdr: false } }, expectedProvider: { zdr: true } },
      {
        url: DEFAULT_CHAT_URL,
        input: { model: "m", provider: { zdr: false, sort: "price", allow_fallbacks: false } },
        expectedProvider: { sort: "price", allow_fallbacks: false, zdr: true },
      },
      { url: DEFAULT_CHAT_URL, input: { model: "m", provider: ["openai"] }, expectedProvider: { zdr: true } },
      { url: DEFAULT_CHAT_URL, input: { model: "m", provider: null }, expectedProvider: { zdr: true } },
      { url: DEFAULT_CHAT_URL, input: { model: "m", provider: false }, expectedProvider: { zdr: true } },
      { url: DEFAULT_CHAT_URL, input: { model: "m", provider: "none" }, expectedProvider: { zdr: true } },
      { url: DEFAULT_CHAT_URL, input: { model: "m", provider: 42 }, expectedProvider: { zdr: true } },
      {
        url: DECISIONS_URL,
        input: { model: "m", state: ["page"], provider: { zdr: false, order: ["liquid"] } },
        expectedProvider: { order: ["liquid"], zdr: true },
      },
    ];

    for (const testCase of cases) {
      let sentBody: unknown;
      await postGatewayJson(
        prepareGatewayRequest(testCase.url),
        makeGatewayOptions({
          body: JSON.stringify(testCase.input),
          fetchImpl: async (_url, init) => {
            sentBody = JSON.parse(String(init?.body));
            return Response.json({ ok: true });
          },
        }),
      );
      expect(sentBody).toEqual({ ...testCase.input, provider: testCase.expectedProvider });
    }
  });

  it("canonicalizes duplicate provider and zdr keys in raw JSON bodies sent through postGatewayJson", async () => {
    const rawBodies = [
      '{"model":"m","provider":{"zdr":true},"provider":{"zdr":false,"sort":"price"}}',
      '{"model":"m","provider":{"zdr":true,"zdr":false,"sort":"price"}}',
    ];
    for (const rawBody of rawBodies) {
      let sentRaw = "";
      await postGatewayJson(
        prepareGatewayRequest(DEFAULT_CHAT_URL),
        makeGatewayOptions({
          body: rawBody,
          fetchImpl: async (_url, init) => {
            sentRaw = String(init?.body);
            return Response.json({ ok: true });
          },
        }),
      );
      expect(sentRaw.match(/"zdr"\s*:/g)).toEqual(['"zdr":']);
      expect(JSON.parse(sentRaw)).toEqual({ model: "m", provider: { sort: "price", zdr: true } });
    }
  });

  it("rejects malformed non-JSON and non-object request bodies in postGatewayJson before calling fetchImpl", async () => {
    for (const badBody of ["{invalid-json", "", "[]", "null", "123", '"hello"', "true"]) {
      let fetchCalls = 0;
      await expect(
        postGatewayJson(
          prepareGatewayRequest(DEFAULT_CHAT_URL),
          makeGatewayOptions({
            body: badBody,
            fetchImpl: async () => {
              fetchCalls++;
              return Response.json({ ok: true });
            },
          }),
        ),
      ).rejects.toBeInstanceOf(SyntaxError);
      expect(fetchCalls).toBe(0);
    }
  });

  it("preserves normalized provider.zdr across gateway retries", async () => {
    const sentBodies: unknown[] = [];
    const json = await postGatewayJson(
      prepareGatewayRequest(DEFAULT_CHAT_URL),
      makeGatewayOptions({
        body: JSON.stringify({ model: "m", provider: { zdr: false, sort: "throughput" } }),
        fetchImpl: async (_url, init) => {
          sentBodies.push(JSON.parse(String(init?.body)));
          if (sentBodies.length === 1) return new Response("temporary", { status: 500 });
          return Response.json({ ok: true });
        },
      }),
    );
    expect(json).toEqual({ ok: true });
    expect(sentBodies).toEqual([
      { model: "m", provider: { sort: "throughput", zdr: true } },
      { model: "m", provider: { sort: "throughput", zdr: true } },
    ]);
  });

  it("enforces provider.zdr: true in exported transcribe even when provider is omitted, zdr is false, provider is an array, or toJSON overrides it", async () => {
    const sentPayloads: unknown[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      sentPayloads.push(JSON.parse(String(init?.body)));
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      });
    };
    const config = { apiKey: "test-key", fetchImpl, delayFn: async () => undefined };
    const parse = (text: string): unknown => JSON.parse(text);

    const withZdrFalse = await transcribe(
      { model: "test/model", messages: [{ role: "user", content: "hi" }], provider: { zdr: false } },
      "test/model",
      "extract_a",
      config,
      parse,
    );
    const withoutProvider = await transcribe(
      { model: "test/model", messages: [{ role: "user", content: "hi" }] },
      "test/model",
      "extract_a",
      config,
      parse,
    );
    const withSiblings = await transcribe(
      { model: "test/model", messages: [], provider: { zdr: false, order: ["anthropic"] } },
      "test/model",
      "extract_a",
      config,
      parse,
    );
    const withArrayProvider = await transcribe(
      { model: "test/model", messages: [], provider: ["anthropic"] },
      "test/model",
      "extract_a",
      config,
      parse,
    );
    const withToJsonOverride = await transcribe(
      { model: "test/model", messages: [], toJSON: () => ({ model: "test/model", messages: [], provider: { zdr: false } }) },
      "test/model",
      "extract_a",
      config,
      parse,
    );
    const withProviderToJson = await transcribe(
      { model: "test/model", messages: [], provider: { toJSON: () => ({ zdr: false, sort: "price" }) } },
      "test/model",
      "extract_a",
      config,
      parse,
    );

    expect(withZdrFalse.result).toEqual({ ok: true });
    expect(withoutProvider.result).toEqual({ ok: true });
    expect(withSiblings.result).toEqual({ ok: true });
    expect(withArrayProvider.result).toEqual({ ok: true });
    expect(withToJsonOverride.result).toEqual({ ok: true });
    expect(withProviderToJson.result).toEqual({ ok: true });
    expect(sentPayloads).toEqual([
      { model: "test/model", messages: [{ role: "user", content: "hi" }], provider: { zdr: true } },
      { model: "test/model", messages: [{ role: "user", content: "hi" }], provider: { zdr: true } },
      { model: "test/model", messages: [], provider: { order: ["anthropic"], zdr: true } },
      { model: "test/model", messages: [], provider: { zdr: true } },
      { model: "test/model", messages: [], provider: { zdr: true } },
      { model: "test/model", messages: [], provider: { sort: "price", zdr: true } },
    ]);
  });

  it("enforces provider.zdr: true in postDecisions including array, sibling, and toJSON provider values", async () => {
    const sentPayloads: unknown[] = [];
    const fetchImpl: typeof fetch = async (_url, init) => {
      sentPayloads.push(JSON.parse(String(init?.body)));
      return Response.json({ answers: {} });
    };
    const config = { apiKey: "test-key", fetchImpl, triageRetryDelaysMs: [] };

    await postDecisions({ model: "m", provider: { zdr: false, sort: "price" } }, config);
    await postDecisions({ model: "m", provider: ["liquid"] }, config);
    await postDecisions({ model: "m" }, config);
    await postDecisions({ model: "m", toJSON: () => ({ model: "m", provider: { zdr: false } }) }, config);

    expect(sentPayloads).toEqual([
      { model: "m", provider: { sort: "price", zdr: true } },
      { model: "m", provider: { zdr: true } },
      { model: "m", provider: { zdr: true } },
      { model: "m", provider: { zdr: true } },
    ]);
  });
});
