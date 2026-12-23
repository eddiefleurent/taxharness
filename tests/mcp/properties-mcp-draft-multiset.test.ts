import { expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

it("preserves equal 1099-Q distributions through unrelated submissions and replay", async () => {
  const distribution = { box1GrossDistributionCents: 50000 };
  const form1099Qs = [
    { ...distribution, id: "a" },
    { ...distribution, id: "b" },
  ];
  const draft = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NC", form1099Qs });
  for (const documents of [[], [{ form1099Qs }]]) {
    const result = await dispatchLocalSubmitExtraction({ draft, documents });
    expect(result.structuredContent).toMatchObject({ draft: { form1099Qs: draft.form1099Qs }, appliedCount: 0 });
  }
});
