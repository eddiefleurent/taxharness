import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { envelope, models } from "../helpers/native-pdf-run.js";

const render = async (_docIndex: number, index: number) => btoa(String(index));

describe("shared broker routing and missing evidence", () => {
  it("flags an identifiable unreadable trade alongside a valid trade without duplicating warnings", async () => {
    const valid = { source: "1099-b", term: "short", covered: true, form8949Box: "A", proceeds: "100", basis: "80" };
    const partial = {
      source: "1099-b",
      term: "short",
      description: "Synthetic Partial",
      payerOrEmployerName: "Synthetic Broker",
      quantity: "2",
      dateSold: "2025-07-18",
    };
    const page = {
      ...envelope,
      capitalLots: [
        valid,
        partial,
        { ...partial, voided: true },
        { source: "1099-b", term: "unknown", payerOrEmployerName: "Synthetic Broker" },
      ],
    };
    const { result, calls } = await runPdf([{ a: page }]);
    expect(result.taxInput.capitalLots.filter((lot) => lot.proceedsCents === 10000)).toHaveLength(1);
    expect(result.importWarnings.filter((warning) => warning.message.includes("identified without usable sale amounts"))).toHaveLength(1);
    expect(result.audit[0]?.needsHumanReview).toBe(true);
    expect(calls.some((call) => call.model === models.escalation && call.pageIndex === 0)).toBe(true);
    const submitted = await dispatchLocalSubmitExtraction({ taxYear: 2025, documents: [{ ...page, pageNumber: 7 }] });
    const local = JSON.parse(submitted.content[0]!.text);
    expect(local.needs_review).toEqual([expect.objectContaining({ pageNumber: 7, path: "capitalLots[1]", code: "empty_read" })]);
  });

  it("inherits a uniquely conserved rounded continuation without using it to certify deferred exact reading", async () => {
    const summary = {
      ...envelope,
      form1099BSummaries: [
        {
          payerOrEmployerName: "Synthetic Broker",
          form8949Box: "B",
          covered: false,
          term: "short",
          accountLast4: "1234",
          proceeds: "500",
          basis: "100",
          rowCount: 1,
          wholeDollar: true,
        },
      ],
    };
    const lot = {
      payerOrEmployerName: "Synthetic Broker",
      description: "Synthetic Continuation",
      source: "1099-b",
      term: "short",
      proceeds: "500.12",
      basis: "100",
      gainLoss: "400.12",
    };
    const profile = (name: string) => ({ choice: "tax_data", confidence: 1, profile: name });
    const pages = [
      { a: summary, triage: profile("brokerage_summary") },
      { a: { ...envelope, capitalLots: [lot] }, triage: profile("brokerage_detail") },
    ];
    const { result, calls } = await runPdf(pages, render);
    expect(calls.some((call) => call.model === models.extractorB && call.pageIndex === 1)).toBe(true);
    expect(result.audit[1]).toMatchObject({ detailGate: "deferred_repaired", needsHumanReview: false });
    expect(result.taxInput.capitalLots.find((row) => row.proceedsCents === 50012)).toMatchObject({
      accountId: "****1234",
      source: "1099-b",
      term: "short",
      covered: false,
    });
    const { result: conflicted } = await runPdf(
      [pages[0]!, { ...pages[1]!, a: { ...envelope, capitalLots: [{ ...lot, accountLast4: "5678", covered: false, form8949Box: "B" }] } }],
      render,
    );
    expect(conflicted.taxInput.capitalLots.find((row) => row.proceedsCents === 50012)?.accountId).toBe("****5678");
    expect(conflicted.audit[0]?.needsHumanReview).toBe(true);
  });
});
