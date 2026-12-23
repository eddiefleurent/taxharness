import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";

const sale = { form8949Box: "A", description: "Synthetic Trade", proceedsCents: 10000, costBasisCents: 8000 };
const totals = { form8949Box: "A", term: "short", covered: true, proceeds: "100", basis: "80" };
const summary = (payerOrEmployerName: string, pageNumber = 1, accountLast4?: string) => ({
  documentId: "one",
  pageNumber,
  form1099BSummaries: [{ ...totals, payerOrEmployerName, accountLast4 }],
});
const detail = (broker?: string, accountId?: string) => ({
  documentId: "one",
  pageNumber: 2,
  capitalLots: [{ ...sale, broker, accountId }],
});
async function submit(documents: object[]) {
  const result = await dispatchLocalSubmitExtraction({ documents, taxYear: 2025 });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text);
}

describe("mixed engine and printed broker evidence", () => {
  it("binds a genuinely absent engine broker to the uniquely identified statement payer", async () => {
    for (const broker of [undefined, "Synthetic Alpha"]) {
      for (const pages of [
        [summary("Synthetic Alpha"), detail(broker)],
        [detail(broker), summary("Synthetic Alpha")],
      ]) {
        const result = await submit(pages);
        expect(result.needs_review).toEqual([]);
        expect(result.draft.capitalLots).toHaveLength(1);
        expect(result.draft.capitalLots[0].broker).toBe("Synthetic Alpha");
      }
    }
    const explicit = await submit([summary("Synthetic Alpha"), detail("Synthetic Other")]);
    expect(explicit.draft.capitalLots.map((lot: { broker: string }) => lot.broker).sort()).toEqual(["Synthetic Alpha", "Synthetic Other"]);
    const fallback = await submit([detail()]);
    expect(fallback.needs_review).toEqual([]);
    expect(fallback.draft.capitalLots[0].broker).toBe("Unknown payer");
  });

  it("does not guess between plausible payers but accepts unique matching account evidence", async () => {
    const pages = [summary("Synthetic Alpha", 1, "1234"), summary("Synthetic Beta", 3, "5678")];
    const ambiguous = await submit([...pages, detail()]);
    expect(ambiguous.draft.capitalLots.map((lot: { broker: string }) => lot.broker).sort()).toEqual(["Synthetic Alpha", "Synthetic Beta"]);
    expect(ambiguous.needs_review).toContainEqual(expect.objectContaining({ pageNumber: 2, code: "ambiguous_broker_payer" }));
    const resolvable = await submit([...pages, detail(undefined, "1234")]);
    expect(resolvable.needs_review).toEqual([]);
    expect(resolvable.draft.capitalLots).toHaveLength(2);
    expect(resolvable.draft.capitalLots.find((lot: { description: string }) => lot.description === "Synthetic Trade")?.broker).toBe(
      "Synthetic Alpha",
    );
  });
});
