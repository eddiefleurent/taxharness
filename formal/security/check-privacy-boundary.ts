import { PDFDocument } from "pdf-lib";
import { app, type Env } from "../../src/server/app.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { triageImageFieldName } from "../../src/ui/upload/client-pdf-triage-images.js";
import { txfFile, txfRecord } from "../../tests/helpers/import-fixtures.js";



const GATEWAY = "https://openrouter.ai";
const BYOK_API_KEY = `sk-or-v1-${"0123456789abcdef".repeat(2)}`;
const KNOWN_NAME = "Zylpha Quindle";
const CASE_ID = "privacy-boundary-case";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) {
      if (key !== undefined && value !== undefined) out[key] = value;
    }
    return out;
  }
  if (isRecord(headers)) {
    for (const [key, value] of Object.entries(headers)) {
      if (typeof value === "string") out[key] = value;
    }
  }
  return out;
}

const SECRETS = [
  "907-65-4321",
  "98-7654321",
  KNOWN_NAME,
  "Zylpha",
  "Quindle",
  "418 Harbor Lane",
  "90311",
  "AB12CD34",
  "filer@zqmail.zq",
  "919-555-0199",
  BYOK_API_KEY,
] as const;

const NUMERIC_SECRET_PATTERNS = new Map<string, RegExp>(
  SECRETS.filter((secret) => /^\d+$/.test(secret)).map((secret) => [secret, new RegExp(`(?<![\\d.])${secret}(?!\\d)`)]),
);

function assertNoSecrets(haystack: string, where: string): void {
  for (const secret of SECRETS) {
    const numericPattern = NUMERIC_SECRET_PATTERNS.get(secret);
    const leaked = numericPattern ? numericPattern.test(haystack) : haystack.includes(secret);
    if (leaked) throw new Error(`${where} leaked seeded value: ${secret}`);
  }
}

function headersWithoutExpectedAuth(url: string, headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const isOpenRouter = url.startsWith(`${GATEWAY}/`);
  for (const [key, value] of Object.entries(headers)) {
    if (isOpenRouter && key.toLowerCase() === "authorization" && value === `Bearer ${BYOK_API_KEY}`) continue;
    out[key] = value;
  }
  return out;
}

export interface PrivacyBoundaryReport {
  traces: number;
  pdfFallbackChecks: number;
  mcpTraces: number;
  concurrentRoundTripPages: number;
  openRouterRequests: number;
  structuredTraces: number;
  failureTraces: number;
  httpTraces: number;
  sinks: { triage: number; extract: number; judge: number };
  serverPdfScope: string;
}

interface CapturedRequest {
  url: string;
  headers: Record<string, string>;
  bodyText: string;
  json: Record<string, unknown>;
  kind: "triage" | "extract" | "escalation";
}

const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };
const interestRead = {
  ...envelope,
  form1099Ints: [{ payerOrEmployerName: "Synthetic Bank", accountLast4: "4321", box1Interest: "12.50" }],
};
const disputeRead = {
  ...envelope,
  form1099Ints: [{ payerOrEmployerName: "Synthetic Bank", accountLast4: "4321", box1Interest: "99.99" }],
};

async function buildPdf(pages: number): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < pages; index++) pdf.addPage([400 + index, 600]);
  const bytes = await pdf.save();
  return Uint8Array.from(bytes);
}

export async function verifyPrivacyBoundary(): Promise<PrivacyBoundaryReport> {
  const report: PrivacyBoundaryReport = {
    traces: 0,
    pdfFallbackChecks: 0,
    mcpTraces: 0,
    concurrentRoundTripPages: 0,
    openRouterRequests: 0,
    structuredTraces: 0,
    failureTraces: 0,
    httpTraces: 0,
    sinks: { triage: 0, extract: 0, judge: 0 },
    serverPdfScope: "native PDF sent directly to OpenRouter (https://openrouter.ai, provider.zdr: true); no server PDF conversion",
  };



  const noFetch: typeof fetch = async () => {
    throw new Error("structured import must not call a model");
  };
  const structuredDocs = [
    {
      filename: "capital.csv",
      mimeType: "text/csv" as const,
      content: `Description,Date Acquired,Date Sold,Proceeds (USD),Cost Basis (USD),Term\n${KNOWN_NAME} widgets,2024-01-01,2025-03-01,10.00,9.00,short\n`,
    },
    {
      filename: "interest.txf",
      mimeType: "application/x-txf" as const,
      content: txfFile([txfRecord(287, ["PBank", "$4000.00"], "S")]),
    },
    {
      filename: "carryforward.json",
      mimeType: "application/json" as const,
      content: JSON.stringify({ schemaVersion: 1, priorTaxYear: 2024 }),
    },
  ];
  for (const doc of structuredDocs) {
    const result = await ingestDocuments([doc], CASE_ID, 2025, {
      decisionsConfig: { apiKey: BYOK_API_KEY, fetchImpl: noFetch },
      extractorConfig: { apiKey: BYOK_API_KEY, fetchImpl: noFetch },
    });
    assertNoSecrets(JSON.stringify(result.importWarnings), "structured warnings");
    assertNoSecrets(JSON.stringify(result.audit), "structured audit");
    if (result.telemetry.length > 0) throw new Error("structured import produced model telemetry");
    report.structuredTraces++;
    report.traces++;
  }


  const runNative = async (opts: {
    pages: number;
    dispute?: boolean;
    triageError?: boolean;
    skip?: boolean;
    concurrency?: number;
  }) => {
    const captured: CapturedRequest[] = [];

    const fetchImpl: typeof fetch = async (url, options) => {
      const bodyText = String(options?.body ?? "");
      const parsed: unknown = JSON.parse(bodyText);
      if (!isRecord(parsed)) throw new Error("expected JSON object request body");
      const json = parsed;
      const headers = normalizeHeaders(options?.headers);
      const isTriage = String(url).endsWith("/api/v1/decisions");
      const model = typeof json.model === "string" ? json.model : "";
      const kind = isTriage ? "triage" : model.includes("sonnet") ? "escalation" : "extract";
      captured.push({ url: String(url), headers, bodyText, json, kind });
      if (isTriage && opts.triageError) return new Response("synthetic error", { status: 503 });
      if (isTriage) {
        const choice = opts.skip ? "skip" : "tax_data";
        return Response.json({
          answers: { page_route: { choice, probabilities: { [choice]: opts.skip ? 0.95 : 0.98 } } },
          usage: { cost: 0.001 },
        });
      }
      const content = opts.dispute && extractCount(captured) % 2 === 0 ? disputeRead : interestRead;
      return Response.json({
        choices: [{ message: { content: JSON.stringify(content) } }],
        usage: { cost: 0.002 },
      });
    };
    const extractCount = (reqs: CapturedRequest[]) => reqs.filter((r) => r.kind === "extract").length;
    const config = { apiKey: BYOK_API_KEY, fetchImpl };
    const bytes = await buildPdf(opts.pages);
    const result = await ingestDocuments(
      [{ filename: "synthetic.pdf", mimeType: "application/pdf", content: bytes, uploadIndex: 0 }],
      CASE_ID,
      2025,
      {
        decisionsConfig: config,
        extractorConfig: config,
        concurrency: opts.concurrency ?? 1,
        renderPageImage: async () => `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64")}`,
      },
    );

    for (const req of captured) {
      if (!req.url.startsWith(`${GATEWAY}/`)) throw new Error(`request escaped OpenRouter: ${req.url}`);
      if (!isRecord(req.json.provider) || req.json.provider.zdr !== true) throw new Error("request without provider.zdr");
      const { provider: _p, ...rest } = req.json;
      assertNoSecrets(
        JSON.stringify({ ...rest, headers: headersWithoutExpectedAuth(req.url, req.headers), messages: stripFileData(rest) }),
        "native request",
      );
      report.openRouterRequests++;
      if (req.kind === "triage") report.sinks.triage++;
      else if (req.kind === "extract") report.sinks.extract++;
      else report.sinks.judge++;
    }
    report.pdfFallbackChecks++;
    report.traces++;
    return { captured, result };
  };


  await runNative({ pages: 1 });

  const disputed = await runNative({ pages: 1, dispute: true });
  if (!disputed.captured.some((r) => r.kind === "escalation")) throw new Error("disputed native read must escalate");

  await runNative({ pages: 1, triageError: true });
  report.failureTraces++;

  const skipped = await runNative({ pages: 1, skip: true });
  if (skipped.captured.some((r) => r.kind === "extract")) throw new Error("skip route must not extract");

  const concurrent = await runNative({ pages: 4, concurrency: 4 });
  report.concurrentRoundTripPages += 4;
  void concurrent;



  {
    const env: Env = {
      OPENROUTER_API_KEY: BYOK_API_KEY,
      TAXHARNESS_INGEST_CONCURRENCY: "1",
    };

    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x30, 0xff, 0xd9]);
    const jpegB64 = Buffer.from(jpegBytes).toString("base64");
    const buildHttpForm = async (): Promise<FormData> => {
      const form = new FormData();
      form.set("taxYear", "2025");
      form.set("filingStatus", "single");
      form.set("state", "NC");
      form.append("files", new Blob([await buildPdf(1)], { type: "application/pdf" }), "synthetic.pdf");
      form.append(triageImageFieldName(0, 1), new File([jpegBytes], "page-1.jpg", { type: "image/jpeg" }));
      return form;
    };
    const originalFetch = globalThis.fetch;
    const captured: Array<{ url: string; headers: Record<string, string>; bodyText: string }> = [];
    const installFetch = (mode: "ok" | "redirect") => {
      let calls = 0;
      const mockedFetch: typeof fetch = Object.assign(
        async (url: string | URL | Request, options?: RequestInit): Promise<Response> => {
          calls++;
          const bodyText = String(options?.body ?? "");
          captured.push({ url: String(url), headers: normalizeHeaders(options?.headers), bodyText });
          if (mode === "redirect")
            return Response.redirect(`https://off-gateway.example/${encodeURIComponent(SECRETS[0])}/${encodeURIComponent(KNOWN_NAME)}`, 302);
          if (String(url).endsWith("/api/v1/decisions")) {
            return Response.json({
              answers: { page_route: { choice: "tax_data", probabilities: { tax_data: 0.98 } } },
              usage: { cost: 0.001 },
            });
          }
          return Response.json({
            choices: [{ message: { content: JSON.stringify(interestRead) } }],
            usage: { cost: 0.002 },
          });
        },
        { preconnect: "preconnect" in originalFetch ? originalFetch.preconnect : undefined },
      );
      globalThis.fetch = mockedFetch;
      return () => calls;
    };

    try {

      captured.length = 0;
      const okCalls = installFetch("ok");
      const okRes = await app.request(
        "http://localhost/api/ingest",
        {
          method: "POST",
          headers: { "x-taxharness-request": "1", origin: "http://localhost" },
          body: await buildHttpForm(),
        },
        env,
      );
      const okText = await okRes.text();
      if (okRes.status !== 200) throw new Error(`HTTP ingest happy path must succeed, got ${okRes.status}: ${okText.slice(0, 200)}`);
      assertNoSecrets(okText, "HTTP ingest response");
      assertNoSecrets(JSON.stringify(Object.fromEntries(okRes.headers.entries())), "HTTP ingest response headers");
      if (okCalls() === 0) throw new Error("HTTP ingest made no OpenRouter calls");
      const triageReq = captured.find((r) => r.url.endsWith("/api/v1/decisions"));
      if (!triageReq) throw new Error("HTTP ingest never sent the parsed triage JPEG to OpenRouter decisions endpoint");
      if (!triageReq.bodyText.includes(jpegB64))
        throw new Error("OpenRouter triage request does not carry the multipart JPEG parsed by parseTriageImages");
      for (const req of captured) {
        if (!req.url.startsWith(`${GATEWAY}/`)) throw new Error(`HTTP request escaped OpenRouter: ${req.url}`);
        assertNoSecrets(req.bodyText, "HTTP ingest outbound body");
        assertNoSecrets(JSON.stringify(headersWithoutExpectedAuth(req.url, req.headers)), "HTTP ingest outbound headers");
      }
      report.httpTraces++;
      report.traces++;




      captured.length = 0;
      installFetch("redirect");
      const refusedRes = await app.request(
        "http://localhost/api/ingest",
        {
          method: "POST",
          headers: { "x-taxharness-request": "1", origin: "http://localhost" },
          body: await buildHttpForm(),
        },
        env,
      );
      const refusedText = await refusedRes.text();
      if (refusedRes.status === 200) throw new Error(`refused-gateway HTTP ingest must fail closed, got 200: ${refusedText.slice(0, 200)}`);
      assertNoSecrets(refusedText, "refused-gateway HTTP response");
      assertNoSecrets(JSON.stringify(Object.fromEntries(refusedRes.headers.entries())), "refused-gateway HTTP headers");
      for (const req of captured) {
        if (!req.url.startsWith(`${GATEWAY}/`)) throw new Error(`refused-gateway request escaped OpenRouter: ${req.url}`);
        assertNoSecrets(req.bodyText, "refused-gateway outbound body");
        assertNoSecrets(JSON.stringify(headersWithoutExpectedAuth(req.url, req.headers)), "refused-gateway outbound headers");
      }
      report.httpTraces++;
      report.failureTraces++;
      report.traces++;



      let mcpFetchCalls = 0;
      globalThis.fetch = Object.assign(
        async (): Promise<Response> => {
          mcpFetchCalls++;
          throw new Error("/mcp route must not make outbound fetch calls");
        },
        { preconnect: "preconnect" in originalFetch ? originalFetch.preconnect : undefined },
      );

      const postMcp = async (payload: unknown): Promise<{ status: number; body: string; headers: Record<string, string> }> => {
        const res = await app.request(
          "http://localhost/mcp",
          {
            method: "POST",
            headers: { "Content-Type": "application/json", Accept: "application/json", Origin: "http://localhost" },
            body: JSON.stringify(payload),
          },
          env,
        );
        return {
          status: res.status,
          body: await res.text(),
          headers: Object.fromEntries(res.headers.entries()),
        };
      };

      const mcpValid = await postMcp({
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
              w2s: [
                {
                  id: "w2-1",
                  owner: "primary",
                  employer: `${KNOWN_NAME} ${SECRETS[0]} ${BYOK_API_KEY}`,
                  box1WagesCents: 7_500_000,
                  box2FedWithheldCents: 1_000_000,
                  box17StateWithheldCents: 250_000,
                },
              ],
            },
          },
        },
      });
      if (mcpValid.status !== 200) throw new Error(`/mcp valid tool call must return 200, got ${mcpValid.status}: ${mcpValid.body.slice(0, 200)}`);
      const mcpValidJson: unknown = JSON.parse(mcpValid.body);
      if (!isRecord(mcpValidJson) || !isRecord(mcpValidJson.result) || mcpValidJson.result.isError === true) {
        throw new Error(`/mcp valid tool call failed unexpectedly: ${mcpValid.body.slice(0, 200)}`);
      }
      assertNoSecrets(mcpValid.body, "/mcp valid response");
      assertNoSecrets(JSON.stringify(mcpValid.headers), "/mcp valid response headers");
      report.mcpTraces++;
      report.httpTraces++;
      report.traces++;

      const mcpInvalid = await postMcp({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "taxharness_validate",
          arguments: {
            input: {
              taxYear: 2025,
              filingStatus: `invalid-${KNOWN_NAME}-${SECRETS[0]}-${BYOK_API_KEY}`,
              state: `bad-${SECRETS[5]}-${SECRETS[8]}`,
              w2s: [
                {
                  id: "w2-bad",
                  owner: "primary",
                  employer: `${KNOWN_NAME} ${BYOK_API_KEY}`,
                  box1WagesCents: -100,
                  box2FedWithheldCents: 0,
                },
              ],
            },
          },
        },
      });
      if (mcpInvalid.status !== 200)
        throw new Error(`/mcp validation-error call must return 200 JSON-RPC envelope, got ${mcpInvalid.status}: ${mcpInvalid.body.slice(0, 200)}`);
      const mcpInvalidJson: unknown = JSON.parse(mcpInvalid.body);
      const invalidStructured =
        isRecord(mcpInvalidJson) && isRecord(mcpInvalidJson.result) && isRecord(mcpInvalidJson.result.structuredContent)
          ? mcpInvalidJson.result.structuredContent
          : null;
      if (!invalidStructured || invalidStructured.ok !== false) {
        throw new Error(`/mcp validation-error call must report ok: false, got: ${mcpInvalid.body.slice(0, 200)}`);
      }
      assertNoSecrets(mcpInvalid.body, "/mcp validation-error response");
      assertNoSecrets(JSON.stringify(mcpInvalid.headers), "/mcp validation-error response headers");
      if (mcpFetchCalls !== 0) throw new Error(`/mcp routes made ${mcpFetchCalls} outbound fetch calls`);
      report.mcpTraces++;
      report.httpTraces++;
      report.traces++;
    } finally {
      globalThis.fetch = originalFetch;
    }
  }
  if (report.sinks.triage === 0 || report.sinks.extract === 0 || report.sinks.judge === 0)
    throw new Error(`expected triage/extract/escalation coverage, got ${JSON.stringify(report.sinks)}`);
  return report;
}

function stripFileData(json: Record<string, unknown>): unknown {
  const clone: unknown = structuredClone(json);
  if (!isRecord(clone)) return clone;
  const messages = clone.messages;
  if (Array.isArray(messages)) {
    const second = messages[1];
    const content = isRecord(second) ? second.content : undefined;
    if (Array.isArray(content)) {
      for (const part of content) {
        if (isRecord(part) && isRecord(part.file)) part.file.file_data = "";
      }
    }
  }
  if (Array.isArray(clone.state)) {
    clone.state = clone.state.map((s: unknown) => (typeof s === "string" ? s : "image"));
  }
  return clone;
}

const isMain = import.meta.main;
if (isMain) {
  const report = await verifyPrivacyBoundary();
  console.log(
    `traces ${report.traces} mcp ${report.mcpTraces} structured ${report.structuredTraces} failures ${report.failureTraces} ` +
      `openRouterRequests ${report.openRouterRequests} httpTraces ${report.httpTraces} ` +
      `sinks triage ${report.sinks.triage} extract ${report.sinks.extract} judge ${report.sinks.judge}`,
  );
  console.log("RESULT ok");
}
