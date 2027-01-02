import { describe, expect, it } from "vitest";
import {
  auditProvisional2026Params,
  checkLiveGovSources,
  citationHasOfficialGovUrl,
  isOfficialGovUrl,
  PROVISIONAL_2026_GOV_SOURCES,
} from "../../scripts/verify/verify-provisional-2026-gov.js";
import { PROVISIONAL_2026_PARAMS, type ProvisionalParamEntry } from "../../src/tax/states/provisional-params.js";

function hostnameOf(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

describe("verify-provisional-2026-gov", () => {
  it("passes offline validation against the repository registry and docs/VERIFICATION_GAPS.md", () => {
    const report = auditProvisional2026Params();
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.total).toBe(Object.keys(PROVISIONAL_2026_PARAMS).length);
    expect(report.confirmed.map((entry) => entry.code)).toEqual(
      expect.arrayContaining([
        "AR_ADDITIONAL_CREDIT_2026_ESTIMATE",
        "AR_LOW_INCOME_TABLE_2026_ESTIMATE",
        "AR_TAX_TABLES_2026_ESTIMATE",
        "CA_CALEITC_YCTC_2026_ESTIMATE",
        "MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE",
      ]),
    );
    expect(PROVISIONAL_2026_GOV_SOURCES.DC_CHILDLESS_EITC_2026_ESTIMATE.url).toBe(
      "https://otr.cfo.dc.gov/page/individual-income-tax-forms",
    );
    expect(PROVISIONAL_2026_GOV_SOURCES.DC_STANDARD_DEDUCTION_2026_ESTIMATE.url).toBe(
      "https://otr.cfo.dc.gov/page/individual-income-tax-forms",
    );
    expect(PROVISIONAL_2026_GOV_SOURCES.MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE.url).toBe(
      "https://www.michigan.gov/taxes/-/media/Project/Websites/taxes/Forms/IIT/TY2026/Schedule-1.pdf",
    );
    expect(report.unconfirmed.map((entry) => entry.code)).toContain("ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE");
    for (const entry of report.unconfirmed) {
      expect(entry.target === null).toBe(false);
      expect(isOfficialGovUrl(entry.target?.url ?? "")).toBe(true);
    }
  });

  it("fails when a confirmed entry lacks sourceCitation, publicationTitle, verifiedDate, or a .gov citation URL", () => {
    const missingMetadata: Record<string, ProvisionalParamEntry> = {
      ...PROVISIONAL_2026_PARAMS,
      NY_IT214_2026_ESTIMATE: {
        ...PROVISIONAL_2026_PARAMS.NY_IT214_2026_ESTIMATE,
        sourceCitation: "",
        publicationTitle: "",
        verifiedDate: "not-a-date",
      },
      OR_MULTNOMAH_PFA_2026_RATE_REVIEW: {
        ...PROVISIONAL_2026_PARAMS.OR_MULTNOMAH_PFA_2026_RATE_REVIEW,
        sourceCitation: "https://example.com/non-gov-source",
      },
    };
    const report = auditProvisional2026Params({ params: missingMetadata });
    expect(report.ok).toBe(false);
    expect(report.errors).toContain("NY_IT214_2026_ESTIMATE: confirmed entry is missing sourceCitation");
    expect(report.errors).toContain("NY_IT214_2026_ESTIMATE: confirmed entry is missing publicationTitle");
    expect(report.errors).toContain("NY_IT214_2026_ESTIMATE: confirmed entry verifiedDate must be YYYY-MM-DD");
    expect(report.errors).toContain("OR_MULTNOMAH_PFA_2026_RATE_REVIEW: confirmed entry sourceCitation must include an https:// .gov URL");
  });

  it("fails when docs/VERIFICATION_GAPS.md is missing an entry code or has stale confirmed/blocking counts", () => {
    const report = auditProvisional2026Params({
      verificationGapsText: "Tracked in `src/tax/states/provisional-params.ts` (2 confirmed, 9 blocking pending official 2026 forms)",
    });
    expect(report.ok).toBe(false);
    expect(report.errors.some((error) => error.includes("AR_TAX_TABLES_2026_ESTIMATE: missing from docs/VERIFICATION_GAPS.md"))).toBe(true);
    expect(report.errors.some((error) => error.includes("reports (2 confirmed, 9 blocking)"))).toBe(true);
  });

  it("validates .gov URL helpers and opt-in live source checks with a mocked fetch implementation", async () => {
    expect(isOfficialGovUrl("https://www.oregon.gov/dor/forms/Pages/default.aspx")).toBe(true);
    expect(isOfficialGovUrl("http://www.oregon.gov/dor/")).toBe(false);
    expect(isOfficialGovUrl("https://oregon.gov.example.com/dor/")).toBe(false);
    expect(citationHasOfficialGovUrl("NY Tax Law § 606(e); https://www.tax.ny.gov/pit/credits/real_property_tax_credit.htm")).toBe(true);
    expect(citationHasOfficialGovUrl("https://example.org/tax")).toBe(false);

    const calls: Array<{ url: string; method: string; userAgent?: string }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      calls.push({ url, method, userAgent: headers.get("user-agent") ?? undefined });
      const host = hostnameOf(url);
      if (method === "HEAD" && (host === "arkansas.gov" || host.endsWith(".arkansas.gov"))) {
        return new Response(null, { status: 405 });
      }
      if (method === "HEAD" && (host === "michigan.gov" || host.endsWith(".michigan.gov"))) {
        return new Response(null, { status: 403 });
      }
      return new Response(null, { status: 200 });
    };

    const results = await checkLiveGovSources(
      [
        {
          code: "AR_TAX_TABLES_2026_ESTIMATE",
          state: "AR",
          taxYear: 2026,
          parameter: "SCHEDULES[2026]",
          status: "provisional",
          target: PROVISIONAL_2026_GOV_SOURCES.AR_TAX_TABLES_2026_ESTIMATE,
        },
        {
          code: "DC_STANDARD_DEDUCTION_2026_ESTIMATE",
          state: "DC",
          taxYear: 2026,
          parameter: "DC_STANDARD",
          status: "carried_over",
          target: PROVISIONAL_2026_GOV_SOURCES.DC_STANDARD_DEDUCTION_2026_ESTIMATE,
        },
        {
          code: "MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE",
          state: "MI",
          taxYear: 2026,
          parameter: "MI_SENIOR_INVESTMENT_CAP_SINGLE",
          status: "confirmed",
          target: PROVISIONAL_2026_GOV_SOURCES.MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE,
        },
      ],
      fakeFetch,
    );
    expect(results).toEqual([
      { url: PROVISIONAL_2026_GOV_SOURCES.AR_TAX_TABLES_2026_ESTIMATE.url, ok: true, status: 200 },
      { url: PROVISIONAL_2026_GOV_SOURCES.DC_STANDARD_DEDUCTION_2026_ESTIMATE.url, ok: true, status: 200 },
      { url: PROVISIONAL_2026_GOV_SOURCES.MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE.url, ok: true, status: 200 },
    ]);
    expect(calls.some((call) => call.method === "GET" && hostnameOf(call.url).endsWith(".arkansas.gov"))).toBe(true);
    expect(
      calls.some(
        (call) => call.method === "GET" && hostnameOf(call.url).endsWith(".michigan.gov") && call.userAgent?.includes("Mozilla/5.0"),
      ),
    ).toBe(true);
  });
});
