import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { envelope, models } from "../helpers/native-pdf-run.js";

async function submit(documents: object[]) {
  const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, documents });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text);
}

describe("cross-footing payroll withholding", () => {
  it("checks the Social Security cap even without wages, without duplicating findings", async () => {
    const result = await submit([
      { pageNumber: 1, w2s: [{ payerOrEmployerName: "Synthetic", box7SocialSecurityTips: "1000", box4SsWithheld: "12000" }] },
      { pageNumber: 2, w2s: [{ payerOrEmployerName: "Synthetic", box7SocialSecurityTips: "1000", box4SsWithheld: "62" }] },
      { pageNumber: 3, w2s: [{ payerOrEmployerName: "Synthetic", box4SsWithheld: "12", box6MedicareWithheld: "6" }] },
      {
        pageNumber: 4,
        w2s: [
          { payerOrEmployerName: "Synthetic", box7SocialSecurityTips: "1000", box4SsWithheld: "0", box12: [{ code: "A", amount: "62" }] },
        ],
      },
      { pageNumber: 5, w2s: [{ payerOrEmployerName: "Synthetic", box4SsWithheld: "0", box6MedicareWithheld: "0" }] },
    ]);
    expect(result.warnings.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([1, 3, 3]);
    expect(result.warnings[0].message).toContain("annual maximum");
    const engine = await submit([
      {
        pageNumber: 4,
        w2s: [
          {
            employer: "Synthetic",
            owner: "primary",
            box1WagesCents: 100000,
            box2FedWithheldCents: 0,
            box7SocialSecurityTipsCents: 100000,
            socialSecurityTaxWithheldCents: 0,
            box12: [{ code: "A", amountCents: 6200 }],
          },
        ],
      },
    ]);
    expect(engine.warnings).toEqual([]);
  });
  it("rereads only a W-2 whose positive withholding lacks wage evidence", async () => {
    const good = { ...envelope, w2s: [{ payerOrEmployerName: "Synthetic", box7SocialSecurityTips: "1000", box4SsWithheld: "62" }] };
    const bad = { ...envelope, w2s: [{ payerOrEmployerName: "Synthetic", box6MedicareWithheld: "5" }] };
    const { calls, result } = await runPdf([{ a: good }, { a: bad }]);
    expect(calls.filter((call) => call.model === models.escalation).map((call) => call.pageIndex)).toEqual([1]);
    expect(
      result.importWarnings.some((warning) => warning.message.includes("Page 2") && warning.message.includes("Medicare withholding")),
    ).toBe(true);
  });
});
