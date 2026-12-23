import { describe, expect, it } from "vitest";
import { app, type Env } from "../../src/server/app.js";

const BASE = "http://127.0.0.1";

async function post(body: unknown, env: Env = {}, headers: Record<string, string> = {}): Promise<Response> {
  return app.fetch(
    new Request(`${BASE}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    env,
  );
}

function expectApiHeaders(response: Response): void {
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
}

describe("remote Streamable HTTP MCP transport", () => {
  it("handles POST initialize, notifications, tools/list, tools/call, and server/discover", async () => {
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } });
    expect(init.status).toBe(200);
    expect(init.headers.get("mcp-protocol-version")).toBe("2025-11-25");
    expectApiHeaders(init);
    expect(await init.json()).toMatchObject({
      id: 1,
      result: { protocolVersion: "2025-11-25", capabilities: { tools: {}, resources: {}, prompts: {} } },
    });

    const notification = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(notification.status).toBe(202);
    expect(await notification.text()).toBe("");

    const list = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(list.status).toBe(200);
    const listJson = (await list.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listJson.result.tools).toHaveLength(11);
    expect(listJson.result.tools.some((tool) => tool.name === "taxharness_filing_packet")).toBe(false);

    const call = await post({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "taxharness_template", arguments: { taxYear: 2025 } },
    });
    expect(call.status).toBe(200);
    const callJson = (await call.json()) as { result: { structuredContent: Record<string, unknown>; content: Array<{ text: string }> } };
    expect(callJson.result.structuredContent.taxYear).toBe(2025);
    expect(JSON.parse(callJson.result.content[0]!.text)).toEqual(callJson.result.structuredContent);

    const discover = await post(
      { jsonrpc: "2.0", id: 4, method: "server/discover", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } },
      {},
      { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "server/discover" },
    );
    expect(discover.status).toBe(200);
    expect(discover.headers.get("mcp-protocol-version")).toBe("2026-07-28");
    const discovered = await discover.json();
    expect(discovered).toMatchObject({ id: 4, result: { resultType: "complete" } });
    expect(discovered.result).not.toHaveProperty("cacheScope");
  });

  it("rejects unknown browser Origin with 403 and serves no-store MCP responses", async () => {
    const badOrigin = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, {}, { Origin: "https://evil.example.com" });
    expect(badOrigin.status).toBe(403);
    expectApiHeaders(badOrigin);
    expect(JSON.stringify(await badOrigin.json())).not.toContain("evil.example.com");

    const allowedOrigin = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, {}, { Origin: BASE });
    expect(allowedOrigin.status).toBe(200);
    expect(allowedOrigin.headers.get("access-control-allow-origin")).toBe(BASE);
    expect(allowedOrigin.headers.get("vary")).toContain("Origin");

    const otherOrigin = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, {}, { Origin: "https://agent.example.com" });
    expect(otherOrigin.status).toBe(403);

    const otherLoopbackPort = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, {}, { Origin: "http://127.0.0.1:5173" });
    expect(otherLoopbackPort.status).toBe(403);

    const noOrigin = await post({ jsonrpc: "2.0", id: 1, method: "ping" });
    expect(noOrigin.status).toBe(200);

    const optionsBad = await app.fetch(
      new Request(`${BASE}/mcp`, { method: "OPTIONS", headers: { Origin: "https://evil.example.com" } }),
      {},
    );
    expect(optionsBad.status).toBe(403);
    expectApiHeaders(optionsBad);

    const options = await app.fetch(new Request(`${BASE}/mcp`, { method: "OPTIONS", headers: { Origin: BASE } }), {});
    expect(options.status).toBe(204);
    expect(options.headers.get("access-control-allow-origin")).toBe(BASE);
    expect(options.headers.get("access-control-allow-methods")).toContain("POST");
    expect(options.headers.get("access-control-allow-headers")).toContain("MCP-Protocol-Version");
    expect(options.headers.get("access-control-expose-headers")).toContain("MCP-Protocol-Version");
    expect(options.headers.get("access-control-max-age")).toBe("600");
    expectApiHeaders(options);
  });

  it("returns 405 for GET, DELETE, PUT, PATCH, and HEAD with Allow and no-store headers", async () => {
    for (const method of ["GET", "DELETE", "PUT", "PATCH", "HEAD"]) {
      const response = await app.fetch(new Request(`${BASE}/mcp`, { method }), {});
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST, OPTIONS");
      expectApiHeaders(response);
    }
  });

  it("validates protocol version header, 2026 Mcp-Method/Mcp-Name headers, and JSON-RPC error envelopes", async () => {
    const badHeader = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, {}, { "MCP-Protocol-Version": "1999-01-01" });
    expect(badHeader.status).toBe(400);
    expectApiHeaders(badHeader);
    expect(await badHeader.json()).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32022, data: { supportedVersions: expect.arrayContaining(["2025-11-25", "2026-07-28"]) } },
    });

    const mismatch = await post(
      { jsonrpc: "2.0", id: 2, method: "ping", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2025-11-25" } } },
      {},
      { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "ping" },
    );
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toMatchObject({ jsonrpc: "2.0", id: 2, error: { code: -32020 } });

    const missingMethodHeader = await post(
      { jsonrpc: "2.0", id: 3, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } },
      {},
      { "MCP-Protocol-Version": "2026-07-28" },
    );
    expect(missingMethodHeader.status).toBe(400);
    expect(await missingMethodHeader.json()).toMatchObject({ jsonrpc: "2.0", id: 3, error: { code: -32020 } });

    const mismatchedMethodHeader = await post(
      { jsonrpc: "2.0", id: 4, method: "tools/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" } } },
      {},
      { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "ping" },
    );
    expect(mismatchedMethodHeader.status).toBe(400);
    expect(await mismatchedMethodHeader.json()).toMatchObject({ jsonrpc: "2.0", id: 4, error: { code: -32020 } });

    const mismatchedNameHeader = await post(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "taxharness_template",
          arguments: { taxYear: 2025 },
          _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28" },
        },
      },
      {},
      { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "taxharness_calculate" },
    );
    expect(mismatchedNameHeader.status).toBe(400);
    expect(await mismatchedNameHeader.json()).toMatchObject({ jsonrpc: "2.0", id: 5, error: { code: -32020 } });

    const headerOnly2026 = await post(
      { jsonrpc: "2.0", id: 6, method: "tools/list" },
      {},
      { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/list" },
    );
    expect(headerOnly2026.status).toBe(200);
    expect(headerOnly2026.headers.get("mcp-protocol-version")).toBe("2026-07-28");
    const listed2026 = await headerOnly2026.json();
    expect(listed2026).toMatchObject({ result: { ttlMs: 3600000 } });
    expect(listed2026.result).not.toHaveProperty("cacheScope");
  });

  it("returns 415, 406, 400 for malformed JSON, and 413 for oversized payloads, all no-store", async () => {
    const wrongType = await app.fetch(
      new Request(`${BASE}/mcp`, { method: "POST", headers: { "Content-Type": "text/plain", Accept: "application/json" }, body: "{}" }),
      {},
    );
    expect(wrongType.status).toBe(415);
    expectApiHeaders(wrongType);

    const wrongAccept = await post({ jsonrpc: "2.0", id: 1, method: "ping" }, {}, { Accept: "text/html" });
    expect(wrongAccept.status).toBe(406);
    expectApiHeaders(wrongAccept);

    const malformed = await post("{not json");
    expect(malformed.status).toBe(400);
    expectApiHeaders(malformed);
    expect(await malformed.json()).toMatchObject({ error: { code: -32700 } });

    const oversized = await post(`{"jsonrpc":"2.0","id":1,"method":"ping","pad":"${"x".repeat(512 * 1024)}"}`);
    expect(oversized.status).toBe(413);
    expectApiHeaders(oversized);

    const spoofedType = await app.fetch(
      new Request(`${BASE}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "text/plain; profile=application/json", Accept: "application/json" },
        body: "{}",
      }),
      {},
    );
    expect(spoofedType.status).toBe(415);
    expectApiHeaders(spoofedType);

    let pulledChunks = 0;
    const chunk = new Uint8Array(64 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulledChunks += 1;
        if (pulledChunks > 32) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
      },
    });
    const streamedOversized = await app.fetch(
      new Request(`${BASE}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: stream,
        duplex: "half",
      } as RequestInit),
      {},
    );
    expect(streamedOversized.status).toBe(413);
    expect(pulledChunks).toBeLessThan(15);
    expectApiHeaders(streamedOversized);

    const batch = await post([{ jsonrpc: "2.0", id: 1, method: "ping" }]);
    expect(batch.status).toBe(400);
    expect(batch.headers.get("cache-control")).toContain("no-store");
    expect(await batch.json()).toMatchObject({ error: { code: -32600 } });
  });

  it("never echoes employer PII over HTTP", async () => {
    const secretEmployer = "Acme Secret Payroll Holdings LLC 123-45-6789";
    const response = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "taxharness_calculate",
        arguments: {
          input: {
            taxYear: 2025,
            filingStatus: "single",
            state: "NC",
            w2s: [{ id: "w2-1", owner: "primary", employer: secretEmployer, box1WagesCents: 9500000, box2FedWithheldCents: 1500000 }],
          },
        },
      },
    });
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain(secretEmployer);
    expect(text).not.toContain("123-45-6789");
  });
  it("exports transfer sheet and TXF over HTTP without echoing caller labels", async () => {
    const exportInput = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-secret",
          owner: "primary",
          employer: "Acme Secret Payroll 123-45-6789",
          box1WagesCents: 9500000,
          box2FedWithheldCents: 1500000,
        },
      ],
      form1099Ints: [
        {
          id: "i-secret",
          owner: "primary",
          payer: "Secret Bank 123-45-6789",
          box1InterestCents: 10000,
          box2EarlyWithdrawalPenaltyCents: 0,
          box3UsTreasuryInterestCents: 0,
          box8TaxExemptInterestCents: 0,
          box4FedWithheldCents: 0,
        },
      ],
    };
    for (const name of ["taxharness_transfer_sheet", "taxharness_txf"]) {
      const response = await post({ jsonrpc: "2.0", id: name, method: "tools/call", params: { name, arguments: { input: exportInput } } });
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain("Acme Secret Payroll");
      expect(text).not.toContain("Secret Bank");
      expect(text).not.toContain("123-45-6789");
      const json = JSON.parse(text) as { result: { structuredContent: Record<string, unknown>; content: Array<{ text: string }> } };
      expect(JSON.parse(json.result.content[0]!.text)).toEqual(json.result.structuredContent);
      if (name === "taxharness_txf") expect(json.result.structuredContent.txf as string).toContain("PPayer 1");
      else expect(json.result.structuredContent.markdown as string).toContain("Adjusted Gross Income (AGI)");
    }
  });
});
