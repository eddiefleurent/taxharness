import * as fc from "fast-check";
import { expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { bank, envelope } from "../helpers/native-pdf-run.js";

it("requires review for uncertain amounts on otherwise clear pages without exposing field notes", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 1, max: 99999 }), async (amount) => {
      for (const uncertainFields of [[], ["synthetic-private-note"]]) {
        const doc = { ...envelope, uncertainFields, form1099Ints: [{ ...bank, box1Interest: String(amount) }] };
        const { result } = await runPdf([{ a: doc }]);
        const reply = await dispatchLocalSubmitExtraction({ taxYear: 2025, documents: [doc] });
        const submitted = JSON.parse(reply.content[0]!.text);
        expect(result.pagesNeedingReview).toBe(uncertainFields.length);
        expect(result.audit[0]?.needsHumanReview).toBe(uncertainFields.length > 0);
        expect(submitted.needs_review.map((issue: { code: string }) => issue.code)).toEqual(uncertainFields.length ? ["legibility"] : []);
        expect(JSON.stringify([result.importWarnings, submitted])).not.toContain("synthetic-private-note");
      }
    }),
    { numRuns: 8 },
  );
});
