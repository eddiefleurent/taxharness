import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { INGEST_MAX_FILE_BYTES } from "../../src/security/index.js";
import { createApp } from "../../src/server/app.js";
import {
  FILED_PACKET_CONSENT_HEADER,
  FILED_PACKET_CONSENT_VALUE,
  handleFiledPacketExtract,
} from "../../src/server/ingest/filed-packet-route.js";

const URL = "http://127.0.0.1:8787/api/filed-packet/extract";
const HEADERS = { host: "127.0.0.1:8787", "x-taxharness-request": "1", [FILED_PACKET_CONSENT_HEADER]: FILED_PACKET_CONSENT_VALUE };
const ENV = { OPENROUTER_API_KEY: "test-key" };
const CHUNK_BYTES = 1024 * 1024;

function upload(totalBytes: number, declared?: number, failCancel = false) {
  const chunk = new Uint8Array(CHUNK_BYTES);
  const progress = { sent: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const size = Math.min(CHUNK_BYTES, totalBytes - progress.sent);
      if (size <= 0) return controller.close();
      progress.sent += size;
      controller.enqueue(chunk.subarray(0, size));
    },
    cancel() {
      progress.cancelled = true;
      if (failCancel) throw new Error("stream closed");
    },
  });
  const headers = declared === undefined ? HEADERS : { ...HEADERS, "content-length": String(declared) };
  const init: RequestInit & { duplex: "half" } = { method: "POST", headers, body, duplex: "half" };
  return { request: new Request(URL, init), progress };
}

describe("filed packet upload size cap", () => {
  it("rejects any declared size above the per-file limit without reading the body", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: INGEST_MAX_FILE_BYTES + 1, max: Number.MAX_SAFE_INTEGER }), async (declared) => {
        const { request, progress } = upload(CHUNK_BYTES * 4, declared);
        const response = await handleFiledPacketExtract(request, ENV);
        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({ error: "payload_too_large" });
        expect(progress.sent).toBeLessThan(CHUNK_BYTES * 4);
      }),
      { numRuns: 10 },
    );
  });

  it("stops reading an undeclared or under-declared stream once it passes the limit", async () => {
    for (const declared of [undefined, 10]) {
      const { request, progress } = upload(INGEST_MAX_FILE_BYTES * 2, declared);
      const response = await handleFiledPacketExtract(request, ENV);
      expect(response.status).toBe(413);
      expect(progress.cancelled).toBe(true);
      expect(progress.sent).toBeLessThan(INGEST_MAX_FILE_BYTES + CHUNK_BYTES * 4);
    }
  });

  it("still returns 413 when the source fails during cancellation", async () => {
    for (const mounted of [false, true]) {
      const { request, progress } = upload(INGEST_MAX_FILE_BYTES * 2, 1, true);
      const response = mounted ? await createApp().fetch(request, ENV) : await handleFiledPacketExtract(request, ENV);
      expect(progress.cancelled).toBe(true);
      expect(response.status).toBe(413);
      expect(await response.json()).toEqual({ error: "payload_too_large" });
    }
  });

  it("rejects an oversized upload through the mounted app route", async () => {
    const { request } = upload(INGEST_MAX_FILE_BYTES + 1);
    const response = await createApp().fetch(request, ENV);
    expect(response.status).toBe(413);
  });

  it("still reads an in-limit body and judges its contents", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: CHUNK_BYTES * 2 }), async (size) => {
        const response = await handleFiledPacketExtract(upload(size).request, ENV);
        expect(response.status).toBe(415);
      }),
      { numRuns: 10 },
    );
  });
});
