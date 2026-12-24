import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}");
}

describe("property: MCP Form 1098-T conflict finding attribution", () => {
  it("flags only the conflicting Form 1098-T document when another submitted student is accepted", async () => {
    await runAsyncProperty({
      name: "mcp-form-1098-t-conflict-attributed-to-contributing-document",
      runs: 20,
      baseSeed: 0x8863_0202,
      generate: (rng) => ({
        existingExpensesCents: rng.cents(3_000, 5_000),
        correctedExpensesCents: rng.cents(1_000, 2_500),
        newExpensesCents: rng.cents(1_000, 6_000),
      }),
      check: async (c) => {
        const base = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "NC",
          form8863: {
            students: [
              {
                id: "1098t-0",
                creditType: "aotc",
                qualifiedExpensesCents: c.existingExpensesCents,
                meetsAotcEligibility: true,
                details: { name: "Alex Smith", institution: "State University", received1098T: true, halfTime: true },
              },
            ],
          },
        });
        const result = payloadOf(
          await dispatchLocalSubmitExtraction({
            draft: base,
            documents: [
              {
                form1098Ts: [
                  {
                    payerOrEmployerName: "State University",
                    recipientName: "Alex Smith",
                    box1PaymentsReceived: (c.correctedExpensesCents / 100).toFixed(2),
                    box8AtLeastHalfTime: true,
                  },
                ],
              },
              {
                form1098Ts: [
                  {
                    payerOrEmployerName: "City College",
                    recipientName: "Jordan Lee",
                    box1PaymentsReceived: (c.newExpensesCents / 100).toFixed(2),
                    box8AtLeastHalfTime: true,
                  },
                ],
              },
            ],
          }),
        );
        const conflicts = (result.needs_review as Array<{ code: string }>).filter(
          (finding) => finding.code === "form_1098t_student_conflict",
        );
        expect(conflicts).toHaveLength(1);
        expect(result.documents).toMatchObject([{ status: "needs_review" }, { status: "applied" }]);
        expect(TaxReturnInputSchema.parse(result.draft).form8863?.students).toHaveLength(2);
      },
    });
  });
});
