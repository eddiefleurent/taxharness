import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ExtractedForm1099QSchema,
  FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING,
  NativePageExtractionSchema,
  normalizePageToCents,
  toEngineRecords,
} from "../../src/ai/index.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { mapNativeInfoReturns } from "../../src/pipeline/native-pdf/native-info-return-records.js";

const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };
const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

function nativePage(grossCents: number, earningsCents: number) {
  return normalizePageToCents(
    NativePageExtractionSchema.parse({
      ...envelope,
      form1099Qs: [
        {
          payerOrEmployerName: "State 529 Plan",
          box1GrossDistribution: dollars(grossCents),
          box2Earnings: dollars(earningsCents),
          box3Basis: "0.00",
          box5AccountType: "529",
        },
      ],
    }),
  ).page;
}

describe("Form 1099-Q unconfirmed education review warning", () => {
  it("warns when distributions or earnings are imported without confirmed expenses, exceptions, or rollovers", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        async (grossCents, earningsCents) => {
          const extracted = ExtractedForm1099QSchema.parse({
            id: "q-1",
            owner: "primary",
            box1GrossDistributionCents: grossCents,
            box2EarningsCents: earningsCents,
          });
          const legacyWarnings: string[] = [];
          toEngineRecords({ kind: "1099_q", records: [extracted] }, legacyWarnings);
          const nativeWarnings: string[] = [];
          mapNativeInfoReturns(nativePage(grossCents, earningsCents), "native", undefined, undefined, nativeWarnings);
          const mcp = await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "single",
            documents: [
              {
                form1099Qs: [
                  {
                    payerOrEmployerName: "State 529 Plan",
                    box1GrossDistribution: dollars(grossCents),
                    box2Earnings: dollars(earningsCents),
                    box3Basis: "0.00",
                    box5AccountType: "529",
                  },
                ],
              },
            ],
          });
          expect(mcp.isError).toBeUndefined();
          const payload = mcp.structuredContent;
          if (typeof payload !== "object" || payload === null || !("warnings" in payload)) throw new Error("Missing warnings");
          const warnings = Array.isArray(payload.warnings) ? payload.warnings : [];
          const expected = grossCents > 0 || earningsCents > 0;
          expect(legacyWarnings.includes(FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING)).toBe(expected);
          expect(nativeWarnings.includes(FORM_1099_Q_UNCONFIRMED_REVIEW_WARNING)).toBe(expected);
          expect(
            warnings.some(
              (warning) =>
                typeof warning === "object" &&
                warning !== null &&
                "code" in warning &&
                warning.code === "form_1099_q" &&
                "message" in warning &&
                String(warning.message).includes("1099-Q"),
            ),
          ).toBe(expected);
        },
      ),
      { numRuns: 15 },
    );
  }, 30_000);

  it("warns for an engine-shaped 1099-Q submission until qualified expenses are confirmed", async () => {
    const nativeWarning = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: [{ form1099Qs: [{ payerOrEmployerName: "College Plan", box1GrossDistribution: "1000.00", box2Earnings: "200.00" }] }],
    });
    expect(JSON.stringify(nativeWarning.structuredContent)).toContain("1099-Q");
    const engineWithExpenses = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: [
        {
          form1099Qs: [
            {
              id: "q-confirmed",
              owner: "primary",
              box1GrossDistributionCents: 100_000,
              box2EarningsCents: 20_000,
              qualifiedEducationExpensesCents: 100_000,
            },
          ],
        },
      ],
    });
    const warnings = engineWithExpenses.structuredContent?.warnings;
    const items = Array.isArray(warnings) ? warnings : [];
    expect(items.some((item) => typeof item === "object" && item !== null && "code" in item && item.code === "form_1099_q")).toBe(false);
  });
});
