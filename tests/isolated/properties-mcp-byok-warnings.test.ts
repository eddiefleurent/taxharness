import * as fc from "fast-check";
import { expect, it, vi } from "vitest";
import { runByokPdfIngest } from "../../src/mcp/ingest/byok.js";
import { ingestLimitsFor } from "../../src/security/limits.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

it("keeps private labels and credentials out of both BYOK warning fields", async () => {
  const key = "synthetic-test-credential";
  vi.stubEnv("OPENROUTER_API_KEY", key);
  try {
    await fc.assert(
      fc.asyncProperty(fc.nat(), async (id) => {
        const payer = `Private Bank ${id}`;
        const base = { taxYear: 2025, filingStatus: "single", state: "CA" } as const;
        const result = await runByokPdfIngest({
          ...base,
          baseDraft: base,
          limits: ingestLimitsFor(true),
          pdfDocs: [{ filename: "sample.pdf", mimeType: "application/pdf", content: new Uint8Array([1]) }],
          ingestFn: async () => ({
            taxInput: TaxReturnInputSchema.parse({
              ...base,
              form1099Ints: [{ id: "test", owner: "primary", payer, box1InterestCents: 100 }],
            }),
            audit: [],
            recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
            totalCostUsd: 0,
            duplicatesDropped: 0,
            telemetry: [],
            disagreements: [],
            pagesNeedingReview: 0,
            importWarnings: [{ filename: `${payer} ${key}.pdf`, message: `Review ${payer} ${key}` }],
          }),
        });
        if (!result.ok) throw new Error(result.error);
        expect(result.warnings).toHaveLength(1);
        expect(JSON.stringify(result.warnings)).not.toContain(payer);
        expect(JSON.stringify(result.warnings)).not.toContain(key);
      }),
      { numRuns: 20 },
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
