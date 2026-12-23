import { describe, expect, it } from "vitest";
import {
  buildImageExtractorRequestBody,
  buildSyntheticFixturePdf,
  gradeExtractedPages,
  runPdfVsImageEval,
} from "../../scripts/eval/eval-pdf-vs-image.js";
import type { NormalizedPage } from "../../src/ai/index.js";

describe("eval-pdf-vs-image offline harness", () => {
  it("runs offline mode deterministically across native-PDF and rendered-JPEG transports", async () => {
    const summary = await runPdfVsImageEval({ live: false });
    expect(summary.mode).toBe("offline");
    expect(summary.totalCostUsd).toBe(0);
    expect(summary.rows.length).toBeGreaterThanOrEqual(3);

    const formats = new Set(summary.rows.map((row) => row.format));
    expect(formats.has("pdf")).toBe(true);
    expect(formats.has("jpeg")).toBe(true);

    for (const row of summary.rows) {
      expect(row.ok).toBe(true);
      expect(row.errors).toEqual([]);
      expect(row.mismatches).toEqual([]);
      expect(row.matched).toBe(16);
      expect(row.total).toBe(16);
      expect(row.accuracyPct).toBe(100);
      expect(row.promptTokens).toBeGreaterThan(0);
      expect(row.completionTokens).toBeGreaterThan(0);
      expect(row.costUsd).toBe(0);
    }
  });

  it("builds a valid 2-page synthetic PDF fixture", async () => {
    const bytes = await buildSyntheticFixturePdf();
    expect(bytes.byteLength).toBeGreaterThan(1000);
    expect(new TextDecoder().decode(bytes.subarray(0, 5))).toBe("%PDF-");
  });

  it("builds an image request body with provider.zdr=true and no file-parser plugin", () => {
    const body = buildImageExtractorRequestBody(
      "data:image/jpeg;base64,/9j/2w==",
      "Extract page 1",
      "deepseek/deepseek-v4.1-flash-1017",
    ) as { model: string; provider: { zdr: boolean }; plugins?: unknown; messages: { role: string; content: unknown }[] };
    expect(body.model).toBe("deepseek/deepseek-v4.1-flash-1017");
    expect(body.provider).toEqual({ zdr: true });
    expect(body.plugins).toBeUndefined();
    const userContent = body.messages[1]?.content as { type: string; image_url?: { url: string } }[];
    expect(userContent[1]).toEqual({ type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/2w==" } });
  });

  it("reports field mismatches accurately when grading degraded extractions", () => {
    const partialW2: NormalizedPage = { pageKind: "tax_form", taxYear: 2025, legibility: "clear", w2s: [{ box1WagesCents: 999_999 }] };
    const graded = gradeExtractedPages([partialW2, undefined]);
    expect(graded.total).toBe(16);
    expect(graded.matched).toBe(1);
    expect(graded.mismatches.some((entry) => entry.startsWith("w2.box1WagesCents"))).toBe(true);
    expect(graded.mismatches.some((entry) => entry.startsWith("1099int.box1InterestCents"))).toBe(true);
  });

  it("refuses live mode when gateway credentials are missing", async () => {
    await expect(runPdfVsImageEval({ live: true, env: {} })).rejects.toThrow("Live mode requires OPENROUTER_API_KEY");
  });
});
