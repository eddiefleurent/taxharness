import { describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";

const Payload = z.object({
  needs_review: z.array(z.object({ code: z.string(), message: z.string() })),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
});

describe("local MCP extraction completeness warnings", () => {
  it("reports ambiguous attribution, mismatched summaries, and inconsistent boxes to the caller", async () => {
    const bank = { payerOrEmployerName: "Dual Account Bank" };
    const broker = { payerOrEmployerName: "Summary Broker" };
    const response = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      documents: [
        {
          sourcePath: "/tmp/synthetic-completeness.pdf",
          form1099Ints: [
            { ...bank, accountLast4: "1111", box1Interest: "100.00", box4FedWithheld: "10.00" },
            { ...bank, accountLast4: "2222", box1Interest: "100.00", box4FedWithheld: "10.00" },
            { ...bank, box1Interest: "100.00" },
          ],
          form1099Divs: [
            { ...broker, accountLast4: "3001", box1aOrdinaryDividends: "100.00", box5Section199aDividends: "100.01" },
            { ...broker, accountLast4: "3002", box1aOrdinaryDividends: "200.00" },
            { ...broker, box1aOrdinaryDividends: "450.00", isSummary: true },
          ],
        },
      ],
    });
    expect(response.isError).toBeUndefined();
    const payload = Payload.parse(JSON.parse(response.content[0]?.text ?? "{}"));
    const warnings = payload.warnings.map((warning) => warning.message);
    expect(warnings).toContainEqual(expect.stringMatching(/ambiguous account attribution/));
    expect(warnings).toContainEqual(expect.stringMatching(/does not equal the sum of its numbered accounts/));
    expect(payload.needs_review).toContainEqual(
      expect.objectContaining({ message: expect.stringMatching(/Section 199A dividends exceed ordinary dividends/) }),
    );
  });
});
