import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";

const scope = { term: "short", covered: true, form8949Box: "A", basis: "80" };
const declared = [
  { documentId: "one", pageNumber: 1, form1099BSummaries: [{ ...scope, payerOrEmployerName: "Synthetic Alpha", proceeds: "100" }] },
  { documentId: "one", pageNumber: 2, capitalLots: [{ ...scope, source: "1099-b", proceeds: "100" }] },
  { documentId: "one", pageNumber: 3, form1099BSummaries: [{ ...scope, payerOrEmployerName: "Synthetic Beta", proceeds: "200" }] },
];

async function submit(documents: object[]) {
  const result = await dispatchLocalSubmitExtraction({ documents, taxYear: 2025 });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text);
}

function expectBothBrokers(result: Awaited<ReturnType<typeof submit>>) {
  expect(result.needs_review).toEqual([]);
  expect(result.draft.capitalLots.map((row: { proceedsCents: number; broker: string }) => [row.broker, row.proceedsCents]).sort()).toEqual([
    ["Synthetic Alpha", 10000],
    ["Synthetic Beta", 20000],
  ]);
}

describe("MCP statement page evidence order", () => {
  it("fits unnamed continuation evidence to its declared predecessor in every submission permutation", async () => {
    for (const order of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      expectBothBrokers(await submit(order.map((index) => declared[index]!)));
    }
  });

  it("keeps unnumbered placeholders stable and does not classify them as explicit page retries", async () => {
    const unnumbered = { ...declared[1], pageNumber: undefined };
    expectBothBrokers(await submit([declared[2]!, unnumbered, declared[0]!]));
    expectBothBrokers(await submit(declared.map((row) => ({ ...row, pageNumber: undefined }))));
    const result = await submit([declared[2]!, unnumbered, unnumbered, declared[0]!]);
    expect(result.documents.map((item: { status: string }) => item.status)).not.toContain("duplicate");
    expect(result.draft.capitalLots.filter((row: { proceedsCents: number }) => row.proceedsCents === 10000)).toHaveLength(2);
  });
});
