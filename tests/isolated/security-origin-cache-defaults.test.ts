import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { clearDecryptCache, decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { applySecurityHeaders } from "../../src/security/headers.js";
import { localApiGuard, localHostGuard } from "../../src/security/local-origin.js";
import { parseIngestForm } from "../../src/server/ingest/ingest-form.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

describe("local HTTP origin port guard and security headers", () => {
  it("enforces the bound port on Host and Origin when expectedPort is provided", () => {
    const okReq = new Request("http://127.0.0.1:8787/api/calculate", {
      method: "POST",
      headers: { host: "127.0.0.1:8787", origin: "http://localhost:8787", "x-taxharness-request": "1" },
    });
    expect(localHostGuard(okReq, 8787)).toBeNull();
    expect(localApiGuard(okReq, 8787)).toBeNull();

    const wrongHostPort = new Request("http://127.0.0.1:8787/api/calculate", {
      method: "POST",
      headers: { host: "127.0.0.1:9999", origin: "http://127.0.0.1:8787", "x-taxharness-request": "1" },
    });
    expect(localHostGuard(wrongHostPort, 8787)?.status).toBe(403);
    expect(localApiGuard(wrongHostPort, 8787)?.status).toBe(403);

    const wrongOriginPort = new Request("http://127.0.0.1:8787/api/calculate", {
      method: "POST",
      headers: { host: "127.0.0.1:8787", origin: "http://127.0.0.1:5173", "x-taxharness-request": "1" },
    });
    expect(localHostGuard(wrongOriginPort, 8787)).toBeNull();
    expect(localApiGuard(wrongOriginPort, 8787)?.status).toBe(403);
  });

  it("treats an omitted port as the scheme default", () => {
    const request = (host: string, origin: string) => new Request("http://localhost/api/x", { headers: { host, origin } });
    expect(localApiGuard(request("localhost", "http://localhost"), 80)).toBeNull();
    expect(localApiGuard(request("localhost", "https://localhost"), 80)?.status).toBe(403);
    expect(localApiGuard(request("localhost", "http://localhost"), 8787)?.status).toBe(403);
    expect(localApiGuard(request("[::1]:8787", "http://[::1]:8787"), 8787)).toBeNull();
  });

  it("sets Cross-Origin-Opener-Policy and Cross-Origin-Resource-Policy to same-origin", () => {
    const req = new Request("http://127.0.0.1:8787/health");
    const res = applySecurityHeaders(Response.json({ ok: true }), req);
    expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  });

  it("applies API CSP and no-store to percent-encoded API paths and malformed path encodings", () => {
    for (const path of ["/%61pi/ingest", "/api%2Fingest", "/%ZZ", "/api/%ZZ/ingest"]) {
      const req = new Request(`http://127.0.0.1:8787${path}`);
      const res = applySecurityHeaders(Response.json({ ok: true }), req);
      expect(res.headers.get("content-security-policy"), path).toBe("default-src 'none'; frame-ancestors 'none'");
      expect(res.headers.get("cache-control"), path).toBe("no-store");
    }
  });
});

describe("pdf-decrypt cache scoping", () => {
  test("does not cache non-template PDFs by default and supports opt-in template caching with clearDecryptCache", async () => {
    clearDecryptCache();
    const templatePath = resolve(process.cwd(), "assets/forms/2025/f1040.pdf");
    const bytes = new Uint8Array(readFileSync(templatePath));

    const uncachedA = await decryptPdfIfEncrypted(bytes);
    const uncachedB = await decryptPdfIfEncrypted(bytes);
    if (uncachedA !== bytes) {
      expect(uncachedA).not.toBe(uncachedB);
    }

    const cachedA = await decryptPdfIfEncrypted(bytes, { cache: true });
    const cachedB = await decryptPdfIfEncrypted(bytes, { cache: true });
    expect(cachedA).toBe(cachedB);

    clearDecryptCache();
    const afterClear = await decryptPdfIfEncrypted(bytes, { cache: true });
    if (cachedA !== bytes) {
      expect(afterClear).not.toBe(cachedA);
    }
  });
});

describe("default state and removal of vestigial result.nc", () => {
  it("defaults omitted state to none and omits top-level nc on TaxCalculationResult", () => {
    const parsed = TaxReturnInputSchema.parse({ taxYear: 2025 });
    expect(parsed.state).toBe("none");

    const result = calculateReturn({ taxYear: 2025 });
    expect(result.state).toMatchObject({ code: "none", status: "federal_only", totalTaxCents: 0 });
    expect("nc" in result).toBe(false);
  });

  it("does not assume North Carolina when an upload omits the state", async () => {
    const form = new FormData();
    form.append("files", new File(["Symbol,Quantity"], "lots.csv", { type: "text/csv" }));
    const parsed = await parseIngestForm(form);
    expect(parsed).not.toBeInstanceOf(Response);
    if (!(parsed instanceof Response)) expect(parsed.options.state).toBe("none");
  });
});
