import { PDFDocument } from "pdf-lib";
import { app, type Env } from "../../src/server/app.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { txfFile, txfRecord } from "../../tests/helpers/import-fixtures.js";
const SEEDED_SECRET = `sk-or-v1-${"0123456789abcdef".repeat(2)}`;
const KNOWN_NAME = "Zylpha Quindle";
const CASE_ID = "privacy-boundary-case";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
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
  SEEDED_SECRET,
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

export interface PrivacyBoundaryReport {
  traces: number;
  pdfFallbackChecks: number;
  mcpTraces: number;
  structuredTraces: number;
  failureTraces: number;
  httpTraces: number;
  outboundCalls: number;
}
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
    structuredTraces: 0,
    failureTraces: 0,
    httpTraces: 0,
    outboundCalls: 0,
  };
  const env: Env = {};
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (): Promise<Response> => {
      report.outboundCalls++;
      throw new Error("Unexpected outbound request");
    },
    { preconnect: "preconnect" in originalFetch ? originalFetch.preconnect : undefined },
  );
  try {
    const structuredDocs = [
      {
        filename: "capital.csv",
        mimeType: "text/csv" as const,
        content: `Description,Date Acquired,Date Sold,Proceeds (USD),Cost Basis (USD),Term\n${KNOWN_NAME} widgets,2024-01-01,2025-03-01,10.00,9.00,short\n`,
      },
      { filename: "interest.txf", mimeType: "application/x-txf" as const, content: txfFile([txfRecord(287, ["PBank", "$4000.00"], "S")]) },
      {
        filename: "carryforward.json",
        mimeType: "application/json" as const,
        content: JSON.stringify({ schemaVersion: 1, priorTaxYear: 2024 }),
      },
    ];
    for (const doc of structuredDocs) {
      const result = await ingestDocuments([doc], CASE_ID, 2025);
      assertNoSecrets(JSON.stringify(result.importWarnings), "structured warnings");
      assertNoSecrets(JSON.stringify(result.audit), "structured audit");
      report.structuredTraces++;
      report.traces++;
    }

    for (const path of ["/api/ingest", "/api/filed-packet/extract"]) {
      const form = new FormData();
      form.set("taxYear", "2025");
      form.set("filingStatus", "single");
      form.set("state", "NC");
      form.append("files", new Blob([await buildPdf(1)], { type: "application/pdf" }), "synthetic.pdf");
      const res = await app.request("http://localhost" + path, { method: "POST", body: form }, env);
      if (res.status !== (path === "/api/ingest" ? 400 : 404)) throw new Error("Unexpected PDF response " + res.status);
      assertNoSecrets(await res.text(), "PDF response");
      report.pdfFallbackChecks++;
      report.httpTraces++;
      report.failureTraces++;
      report.traces++;
    }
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
      return { status: res.status, body: await res.text(), headers: Object.fromEntries(res.headers.entries()) };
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
                employer: `${KNOWN_NAME} ${SECRETS[0]} ${SEEDED_SECRET}`,
                box1WagesCents: 7_500_000,
                box2FedWithheldCents: 1_000_000,
                box17StateWithheldCents: 250_000,
              },
            ],
          },
        },
      },
    });
    if (mcpValid.status !== 200)
      throw new Error(`/mcp valid tool call must return 200, got ${mcpValid.status}: ${mcpValid.body.slice(0, 200)}`);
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
            filingStatus: `invalid-${KNOWN_NAME}-${SECRETS[0]}-${SEEDED_SECRET}`,
            state: `bad-${SECRETS[5]}-${SECRETS[8]}`,
            w2s: [
              { id: "w2-bad", owner: "primary", employer: `${KNOWN_NAME} ${SEEDED_SECRET}`, box1WagesCents: -100, box2FedWithheldCents: 0 },
            ],
          },
        },
      },
    });
    if (mcpInvalid.status !== 200)
      throw new Error(
        `/mcp validation-error call must return 200 JSON-RPC envelope, got ${mcpInvalid.status}: ${mcpInvalid.body.slice(0, 200)}`,
      );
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
    if (report.outboundCalls !== 0) throw new Error(`/mcp routes made ${report.outboundCalls} outbound fetch calls`);
    report.mcpTraces++;
    report.httpTraces++;
    report.traces++;
  } finally {
    globalThis.fetch = originalFetch;
  }

  return report;
}
if (import.meta.main) {
  console.log(await verifyPrivacyBoundary());
  console.log("RESULT ok");
}
