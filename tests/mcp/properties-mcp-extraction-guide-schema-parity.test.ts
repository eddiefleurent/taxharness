import { describe, expect, it } from "vitest";
import { EXTRACTION_RECORDS_GUIDE_URI, readMcpResource } from "../../src/mcp/core/resources.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

function extractJsonExamples(markdown: string): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  const pattern = /```json\n([\s\S]*?)\n```/g;
  for (const match of markdown.matchAll(pattern)) {
    const raw = match[1]?.trim();
    if (!raw) continue;
    blocks.push(JSON.parse(raw) as Record<string, unknown>);
  }
  return blocks;
}

describe("Property: extraction-records guide and TaxReturnInput schema stay aligned", () => {
  it("documents ssa1099s and form1098s, clarifies form8949Box scope, and every guide JSON example imports cleanly", async () => {
    const guide = readMcpResource(EXTRACTION_RECORDS_GUIDE_URI, true);
    expect(guide.ok).toBe(true);
    if (!guide.ok) return;
    const text = guide.content.text;
    expect(Buffer.byteLength(text)).toBeLessThan(6_000);

    expect(text).toContain("### `ssa1099s`");
    expect(text).toContain("box5NetBenefitsCents");
    expect(text).toContain("### `form1098s`");
    expect(text).toContain("box1MortgageInterestCents");
    expect(text).toContain("scheduleA");

    expect(text).toMatch(/form8949Box[\s\S]{0,160}taxharness_submit_extraction/i);
    expect(text).toMatch(/form8949Box[\s\S]{0,220}TaxReturnInput/i);

    const examples = extractJsonExamples(text);
    expect(examples.length).toBeGreaterThanOrEqual(8);
    expect(examples.some((ex) => Array.isArray(ex.ssa1099s))).toBe(true);
    expect(examples.some((ex) => Array.isArray(ex.form1098s))).toBe(true);

    for (const example of examples) {
      const res = await dispatchLocalSubmitExtraction({ taxYear: 2025, documents: [example] });
      expect(res.isError).not.toBe(true);
      const payload = res.structuredContent as {
        appliedCount: number;
        needs_review: unknown[];
        warnings: Array<{ code: string; message: string }>;
        draft: unknown;
      };
      expect(payload.needs_review).toEqual([]);
      expect(payload.appliedCount).toBeGreaterThanOrEqual(1);
      expect(TaxReturnInputSchema.safeParse(payload.draft).success).toBe(true);
      if (Array.isArray(example.form1098s)) {
        const f1098Warning = payload.warnings.find((w) => w.code === "form_1098");
        expect(f1098Warning?.message).toMatch(/Schedule A/i);
        expect(f1098Warning?.message).toMatch(/automatically|populated/i);
      }
    }
  });

  it("aligns TaxReturnInput JSON schema descriptions for capitalLots boxes and scheduleCBusinesses pairing", () => {
    const schemaRes = readMcpResource("taxharness://schema/tax-return-input", true);
    expect(schemaRes.ok).toBe(true);
    if (!schemaRes.ok) return;
    const schema = JSON.parse(schemaRes.content.text) as {
      properties?: {
        capitalLots?: { items?: { properties?: Record<string, { description?: string }> } };
        scheduleCBusinesses?: { description?: string };
      };
    };
    const lotProps = schema.properties?.capitalLots?.items?.properties ?? {};
    expect(Object.hasOwn(lotProps, "form8949Box")).toBe(false);
    const reportedDesc = lotProps.reportedOn1099B?.description ?? "";
    const coveredDesc = lotProps.covered?.description ?? "";
    expect(`${coveredDesc} ${reportedDesc}`).toContain("Form 8949");
    expect(`${coveredDesc} ${reportedDesc}`).toContain("form8949Box");

    const schCDesc = schema.properties?.scheduleCBusinesses?.description ?? "";
    expect(schCDesc).toContain("form1099Necs");
    expect(schCDesc).toContain("grossReceiptsCents");
  });
});
