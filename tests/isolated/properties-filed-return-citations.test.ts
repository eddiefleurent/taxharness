import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extractFiledReturn, resolveNativePdfModels } from "../../src/ai/index.js";
import { createApp } from "../../src/server/app.js";
import { FILED_PACKET_CONSENT_HEADER, FILED_PACKET_CONSENT_VALUE } from "../../src/server/ingest/index.js";
import { rollForwardFromFiledPacket } from "../../src/tax/prior-packet-rollover.js";

const models = resolveNativePdfModels({});

const LEDGER_KIND: Record<string, string> = {
  shortTermLossCarryforward: "shortTerm",
  longTermLossCarryforward: "longTerm",
  passiveLossCarryforward: "passive",
  qbiLossCarryforward: "qbi",
  qbiSstbLossCarryforward: "sstb",
  amtCreditCarryforward: "amt",
  primaryIraBasis: "ira",
};

function respond(content: unknown): Response {
  return Response.json({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }],
    usage: { prompt_tokens: 10, completion_tokens: 10 },
  });
}

function fetchWith(reply: (model: string) => Response) {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const model = String(JSON.parse(String(init?.body)).model);
    calls.push(model);
    return reply(model);
  });
  return { fetchImpl, calls };
}

async function pdfBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([200, 200]);
  return doc.save();
}

function post(bytes: Uint8Array): Request {
  return new Request("http://127.0.0.1:4000/api/filed-packet/extract", {
    method: "POST",
    headers: {
      host: "127.0.0.1:4000",
      "x-taxharness-request": "1",
      "content-type": "application/pdf",
      [FILED_PACKET_CONSENT_HEADER]: FILED_PACKET_CONSENT_VALUE,
    },
    body: new Uint8Array(bytes),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Prior-year import: every rolled-over carryover cites the filed page it came from", () => {
  it("Property CR1: each ledger balance read by BYOK extraction keeps the page and printed label of its source line", async () => {
    const kinds = Object.keys(LEDGER_KIND);
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.constantFrom(...kinds), { minLength: 1, maxLength: kinds.length }),
        fc.array(fc.integer({ min: 1, max: 120 }), { minLength: kinds.length, maxLength: kinds.length }),
        fc.array(fc.integer({ min: 1, max: 9_999_999 }), { minLength: kinds.length, maxLength: kinds.length }),
        async (picked, pages, dollars) => {
          const expected = new Map(picked.map((kind, i) => [LEDGER_KIND[kind], { page: pages[i] ?? 1, label: `Printed ${kind}` }]));
          const wire = {
            taxYear: "2025",
            needs_escalation: false,
            lines: [],
            carryovers: picked.map((kind, i) => ({
              kind,
              page: pages[i],
              printedLabel: `Printed ${kind}`,
              printedAmount: `${(dollars[i] ?? 1).toLocaleString("en-US")}.00`,
              legibility: "clear",
            })),
          };
          const { fetchImpl } = fetchWith(() => respond(wire));
          const { draft } = await extractFiledReturn({
            pdfUrl: "data:application/pdf;base64,JVBERg==",
            pageCount: 120,
            models,
            extractor: { apiKey: "test-key", fetchImpl },
          });
          const { carryoverLedger } = rollForwardFromFiledPacket({ ...draft, confirmed: true }, 2026);
          expect(carryoverLedger.entries.length).toBe(picked.length);
          for (const row of carryoverLedger.entries) {
            const want = expected.get(row.kind);
            expect(row.evidence).toEqual([{ page: want?.page, printedLabel: want?.label, legibility: "clear", sourceKind: "byok_pdf" }]);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  it("Property CR2: a combined NOL row and each foreign tax credit vintage carry only their own citations", () => {
    const evidence = (page: number) => ({ page, printedLabel: `Line on page ${page}`, legibility: "degraded" as const });
    const { carryoverLedger } = rollForwardFromFiledPacket(
      {
        taxYear: 2025,
        confirmed: true,
        lines: [],
        warnings: [],
        carryovers: {
          nolPre2018CarryforwardCents: 100,
          nolPost2017CarryforwardCents: 200,
          foreignTaxCreditVintages: [
            { basket: "passive", originYear: 2020, amountCents: 5 },
            { basket: "general", originYear: 2020, amountCents: 7 },
          ],
          citations: [
            { field: "nolPre2018CarryforwardCents", evidence: evidence(3) },
            { field: "nolPost2017CarryforwardCents", evidence: evidence(4) },
            { field: "foreignTaxCreditVintages", originYear: 2020, basket: "general", evidence: evidence(8) },
          ],
        },
      },
      2026,
    );
    const byKind = Object.fromEntries(carryoverLedger.entries.map((row) => [row.kind, row.evidence?.map((e) => e.page)]));
    expect(byKind).toEqual({ nol: [3, 4], ftcPassive: undefined, ftcGeneral: [8] });
  });
});

describe("Prior-year import: BYOK configuration errors are actionable", () => {
  it("Property CR3: rejected keys, missing credits and unavailable models return a named error and a fix", async () => {
    const pdf = await pdfBytes();
    const cases = [
      { status: 401, code: "openrouter_auth_failed", http: 401, hint: "OPENROUTER_API_KEY" },
      { status: 403, code: "openrouter_auth_failed", http: 401, hint: "OPENROUTER_API_KEY" },
      { status: 402, code: "openrouter_credits_exhausted", http: 402, hint: "credits" },
      { status: 404, code: "openrouter_model_unavailable", http: 422, hint: "TAXHARNESS_EXTRACTOR_A_MODEL" },
      { status: 400, code: "openrouter_model_unavailable", http: 422, hint: "zero-data-retention" },
    ];
    for (const c of cases) {
      const { fetchImpl } = fetchWith(() => Response.json({ error: { code: c.status } }, { status: c.status }));
      vi.stubGlobal("fetch", fetchImpl);
      const response = await createApp().fetch(post(pdf), { OPENROUTER_API_KEY: "sk-or-test" });
      const body = await response.json();
      expect(response.status).toBe(c.http);
      expect(body.error).toBe(c.code);
      expect(body.message).toContain(c.hint);
      expect(JSON.stringify(body)).not.toContain("sk-or-test");
    }
  });

  it("Property CR4: a malformed model setting is refused before any bytes leave the machine", async () => {
    const pdf = await pdfBytes();
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("TAXHARNESS_EXTRACTOR_A_MODEL", "TAXHARNESS_EXTRACTOR_B_MODEL", "TAXHARNESS_ESCALATION_MODEL"),
        fc.constantFrom("gpt", "anthropic claude", "/model", "provider/", "https://evil.example/x"),
        async (name, value) => {
          const { fetchImpl, calls } = fetchWith(() => respond({}));
          vi.stubGlobal("fetch", fetchImpl);
          const response = await createApp().fetch(post(pdf), { OPENROUTER_API_KEY: "k", [name]: value });
          const body = await response.json();
          expect(response.status).toBe(422);
          expect(body).toMatchObject({ error: "invalid_openrouter_model" });
          expect(body.message).toContain(name);
          expect(calls).toEqual([]);
        },
      ),
      { numRuns: 15 },
    );
  });

  it("Property CR5: one working reader still yields a draft, so a partial outage is not reported as bad configuration", async () => {
    const pdf = await pdfBytes();
    const { fetchImpl } = fetchWith((model) =>
      model === models.extractorA ? Response.json({}, { status: 401 }) : respond({ taxYear: "2025", needs_escalation: false, lines: [] }),
    );
    vi.stubGlobal("fetch", fetchImpl);
    const response = await createApp().fetch(post(pdf), { OPENROUTER_API_KEY: "k" });
    expect(response.status).toBe(200);
    expect((await response.json()).failedCalls).toBe(1);
  });
});
