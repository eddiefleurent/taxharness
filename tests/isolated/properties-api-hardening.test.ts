import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import {
  INGEST_MAX_FILE_BYTES,
  INGEST_MAX_FILES,
  INGEST_MAX_PAGES,
  INGEST_MAX_TOTAL_BYTES,
  JSON_BODY_MAX_BYTES,
} from "../../src/security/limits.js";
import { app, type Env } from "../../src/server/app.js";
import { quietExpectedErrorLogs } from "../helpers/expected-error-logs.js";
import {
  appendMinimalXref,
  CSV,
  filesForm,
  ingestPost,
  JSON_PATHS,
  jsonPost,
  paddedJson,
  spyFetch,
  VALID_INPUT,
} from "../helpers/hardening-harness.js";
import { makeZip } from "../helpers/import-fixtures.js";
import { runAsyncProperty } from "../helpers/property-harness.js";
import { defaultSyntheticStateTemplate, defaultSyntheticTemplate } from "../helpers/synthetic-templates.js";

async function pdfBytes(pages: number): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.create();
  for (let i = 0; i < pages; i++) pdf.addPage([400, 600]);
  return Uint8Array.from(await pdf.save());
}

const MIB = 1024 * 1024;

describe("API hardening: body, upload and page caps", () => {
  it("Property 62: oversized JSON fails closed with 413 and a body at the cap still parses", async () => {
    await runAsyncProperty({
      name: "json body cap",
      runs: 12,
      baseSeed: 0x1130_0062,
      generate: (rng) => ({ path: rng.pick(JSON_PATHS), extra: rng.int(1, 4096), lie: rng.bool() }),
      check: async ({ path, extra, lie }) => {
        const over = await jsonPost(path, paddedJson(JSON_BODY_MAX_BYTES + extra), {});
        expect(over.status).toBe(413);
        expect(await over.json()).toEqual({ error: "payload_too_large" });
        const declared = await jsonPost(path, "{}", {}, { "content-length": String(JSON_BODY_MAX_BYTES + extra) });
        if (lie) expect(declared.status).toBe(413);
        const atCap = await jsonPost(path, paddedJson(JSON_BODY_MAX_BYTES), {});
        expect(atCap.status).toBe(400);
        expect(await atCap.json()).toMatchObject({ error: "invalid_input" });
      },
    });
  }, 30_000);

  it("Property 62c: upload count, size, type and page caps reject before storage or any AI call", async () => {
    type Case = { kind: "count" | "file" | "total" | "ext" | "pages" | "pdfPages" | "zipPages"; seed: number };
    await runAsyncProperty<Case>({
      name: "ingest caps",
      runs: 14,
      baseSeed: 0x1130_0064,
      generate: (rng) => ({
        kind: rng.pick(["count", "file", "total", "ext", "pages", "pdfPages", "zipPages"] as const),
        seed: rng.int(1, 40),
      }),
      check: async ({ kind, seed }) => {
        const spy = spyFetch();
        const env = { OPENROUTER_API_KEY: "key" };
        try {
          let response: Response;
          if (kind === "count") {
            const files = Array.from({ length: INGEST_MAX_FILES + 1 + (seed % 3) }, (_, i) => ({ name: `f${i}.csv`, content: CSV }));
            response = await ingestPost(filesForm(files), env);
            expect(response.status).toBe(413);
            expect(await response.json()).toEqual({ error: "too_many_files" });
          } else if (kind === "file") {
            response = await ingestPost(filesForm([{ name: "big.csv", content: new Uint8Array(INGEST_MAX_FILE_BYTES + seed) }]), env);
            expect(response.status).toBe(413);
            expect(await response.json()).toEqual({ error: "payload_too_large", filename: "big.csv", documentIndex: 0 });
          } else if (kind === "total") {
            const part = new Uint8Array(Math.floor(INGEST_MAX_TOTAL_BYTES / 3) + MIB);
            response = await ingestPost(filesForm([1, 2, 3].map((i) => ({ name: `p${i}.csv`, content: part }))), env);
            expect(response.status).toBe(413);
            expect(await response.json()).toEqual({ error: "payload_too_large" });
          } else if (kind === "ext") {
            const name = ["evil.exe", "run.js", "noextension", "a.csv.exe", "archive.tar.gz"][seed % 5]!;
            response = await ingestPost(
              filesForm([
                { name: "ok.csv", content: CSV },
                { name, content: "x" },
              ]),
              env,
            );
            expect(response.status).toBe(400);
            expect(await response.json()).toEqual({ error: "unsupported_file_type", filename: name, documentIndex: 1 });
          } else if (kind === "pages") {
            response = await ingestPost(filesForm([{ name: "pages.pdf", content: await pdfBytes(INGEST_MAX_PAGES + 1) }]), env);
            expect(response.status).toBe(413);
            expect(await response.json()).toEqual({ error: "too_many_pages", filename: "pages.pdf", documentIndex: 0 });
          } else if (kind === "zipPages") {
            const archive = makeZip([{ name: "pages.pdf", content: await pdfBytes(INGEST_MAX_PAGES + 1) }]);
            response = await ingestPost(filesForm([{ name: "bundle.zip", content: archive }]), env);
            expect(response.status).toBe(413);
            expect(await response.json()).toEqual({ error: "too_many_pages" });
          } else {
            const pdf = (count: number): Uint8Array<ArrayBuffer> =>
              appendMinimalXref([`%PDF-1.4\n${"<< /Type /Page >>\n".repeat(count)}<< /Type /Pages >>\n`]);
            response = await ingestPost(
              filesForm([
                { name: "a.pdf", content: pdf(INGEST_MAX_PAGES - 1) },
                { name: "b.pdf", content: pdf(2) },
              ]),
              env,
            );
            expect(response.status).toBe(413);
            expect(await response.json()).toEqual({ error: "too_many_pages", filename: "b.pdf", documentIndex: 1 });
          }
          expect(spy.calls()).toBe(0);
        } finally {
          spy.restore();
        }
      },
    });
  }, 30_000);

  it("Property 62d: files inside every cap are accepted, with case-insensitive extensions", async () => {
    await runAsyncProperty({
      name: "ingest within caps",
      runs: 6,
      baseSeed: 0x1130_0065,
      generate: (rng) => ({ ext: rng.pick(["csv", "CSV", "Csv"]), count: rng.int(1, INGEST_MAX_FILES) }),
      check: async ({ ext, count }) => {
        const files = Array.from({ length: count }, (_, i) => ({ name: `lots${i}.${ext}`, content: CSV }));
        const response = await ingestPost(filesForm(files), {});
        expect(response.status).toBe(200);
        const atPageCap = await ingestPost(filesForm([{ name: "pages.pdf", content: await pdfBytes(INGEST_MAX_PAGES) }]), {});
        expect(atPageCap.status).not.toBe(413);
      },
    });
  }, 30_000);

  it("Property 62e: the .txf export, transfer sheet, and filled PDF are never behind billing, and .txf is capped plain text", async () => {
    const env = { LOAD_OFFICIAL_IRS_TEMPLATE: defaultSyntheticTemplate, LOAD_OFFICIAL_STATE_TEMPLATE: defaultSyntheticStateTemplate };
    const body = JSON.stringify(VALID_INPUT);
    const pdf = await jsonPost("/api/export/pdf", body, env);
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toContain("application/pdf");
    const sheet = await jsonPost("/api/export/sheet", body, env);
    expect(sheet.status).toBe(200);
    const response = await jsonPost("/api/export/txf", body, env);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="taxharness-2025.txf"');
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).toMatch(/^V042\r\nATaxHarness\r\nD\d{2}\/\d{2}\/\d{4}\r\n\^/);
    expect(text).not.toMatch(/\d{3}-\d{2}-\d{4}/);
    expect(text).not.toMatch(/\d{2}-\d{7}/);
    const over = await jsonPost("/api/export/txf", paddedJson(JSON_BODY_MAX_BYTES + 1), {});
    expect(over.status).toBe(413);
  });
});

describe("API hardening: malformed upload bodies", () => {
  it("Property 62g: an ingest body that is not a readable form answers 400 without an unhandled error or AI call", async () => {
    const fetches = spyFetch();
    const errors = vi.spyOn(console, "error");
    try {
      const requests: RequestInit[] = [
        {},
        { headers: { "content-type": "application/json" }, body: "{}" },
        { headers: { "content-type": "multipart/form-data" }, body: "no boundary" },
        { headers: { "content-type": "multipart/form-data; boundary=x" }, body: "--x truncated 123-45-6789" },
      ];
      for (const init of requests) {
        const response = await app.request("/api/ingest", { method: "POST", ...init }, { OPENROUTER_API_KEY: "key" });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: "invalid_form" });
      }
      expect(errors).not.toHaveBeenCalled();
      expect(fetches.calls()).toBe(0);
    } finally {
      errors.mockRestore();
      fetches.restore();
    }
  });
});

describe("API hardening: filed-return PDF extraction", () => {
  it("Property 62f: the filed-packet route caps the body and refuses non-loopback, unconsented or keyless calls before any AI call", async () => {
    const fetches = spyFetch();
    try {
      const env = { OPENROUTER_API_KEY: "test-key" };
      const pdf = await pdfBytes(2);
      const send = (body: BodyInit, headers: Record<string, string>, target: Env = env) =>
        Promise.resolve(
          app.request("/api/filed-packet/extract", { method: "POST", headers: { "x-taxharness-request": "1", ...headers }, body }, target),
        );
      const loopback = { host: "127.0.0.1:4100" };
      const consent = { ...loopback, "x-taxharness-ai-consent": "openrouter-zdr-filed-return" };
      expect((await send(new Uint8Array(INGEST_MAX_FILE_BYTES + 1), consent)).status).toBe(413);
      expect((await send(pdf, consent, {})).status).toBe(503);
      expect((await send(pdf, {})).status).toBe(403);
      expect((await send(pdf, loopback)).status).toBe(403);
      expect((await send(pdf, { ...consent, host: "taxharness.test" })).status).toBe(403);
      expect((await send(new Uint8Array([1, 2, 3]), consent)).status).toBe(415);
      expect(fetches.calls()).toBe(0);
    } finally {
      fetches.restore();
    }
  });
});

describe("API hardening: headers, generic errors and production auth", () => {
  const REQUIRED = {
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "no-referrer",
    "permissions-policy": "camera=(), microphone=(), geolocation=()",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
  };

  function expectSecurityHeaders(response: Response, api: boolean): void {
    for (const [name, value] of Object.entries(REQUIRED)) expect(response.headers.get(name)).toBe(value);
    if (api) {
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("content-security-policy")).toBe("default-src 'none'; frame-ancestors 'none'");
    }
  }

  it("Property 64: every /api response carries the security headers and HSTS only over HTTPS", async () => {
    await runAsyncProperty({
      name: "security headers",
      runs: 20,
      baseSeed: 0x1130_0068,
      generate: (rng) => ({
        path: rng.pick([
          "/api/calculate",
          "/api/export/sheet",
          "/api/export/txf",
          "/api/export/pdf",
          "/api/ingest",
          "/api/filed-packet/extract",
          "/api/hub/workspaces",
          "/api/hub/workspaces/r2025-abc/events",
          "/api/hub/workpaper/verify",
          "/api/missing",
          "/health",
        ]),
        method: rng.pick(["GET", "POST"]),
        https: rng.bool(),
      }),
      check: async ({ path, method, https }) => {
        const response = await Promise.resolve(appRequest(`${https ? "https" : "http"}://taxharness.test${path}`, method));
        expectSecurityHeaders(response, path.startsWith("/api/"));
        const hsts = response.headers.get("strict-transport-security");
        expect(hsts).toBe(https ? "max-age=31536000; includeSubDomains" : null);
      },
    });
  });

  it("Property 64b: unhandled errors return only internal_error and never echo messages, SQL or stack text", async () => {
    quietExpectedErrorLogs();
    await runAsyncProperty({
      name: "generic onError",
      runs: 10,
      baseSeed: 0x1130_0069,
      generate: (rng) => ({ secret: `SELECT ssn FROM vault WHERE ssn='${rng.digits(3)}-${rng.digits(2)}-${rng.digits(4)}'` }),
      check: async ({ secret }) => {
        const boom = (): never => {
          throw new Error(secret);
        };
        const response = await jsonPost("/api/export/pdf?form=8949", JSON.stringify(VALID_INPUT), { LOAD_OFFICIAL_IRS_TEMPLATE: boom });
        expect(response.status).toBe(500);
        const text = await response.text();
        expect(JSON.parse(text)).toEqual({ error: "internal_error" });
        expect(text).not.toContain("SELECT");
        expect(text).not.toMatch(/\d{3}-\d{2}-\d{4}/);
        expect(text).not.toContain("at ");
        expectSecurityHeaders(response, true);
      },
    });
  });
});
function appRequest(url: string, method: string, headers: Record<string, string> = {}, body?: string, env: Env = {}): Promise<Response> {
  return Promise.resolve(app.request(url, { method, headers, ...(method === "POST" && body !== undefined ? { body } : {}) }, env));
}
