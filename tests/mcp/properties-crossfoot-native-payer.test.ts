import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { envelope } from "../helpers/native-pdf-run.js";

const category = { term: "short", form8949Box: "A", covered: true, basis: "80" };
const first = { ...category, payerOrEmployerName: "Synthetic Alpha", accountLast4: "1234", proceeds: "100" };
const second = { ...category, payerOrEmployerName: "Synthetic Beta", accountLast4: "5678", proceeds: "200" };
const detail = { ...category, accountLast4: "1234", source: "1099-b", proceeds: "100" };

async function submit(secondRow = second) {
  const result = await dispatchLocalSubmitExtraction({
    taxYear: 2025,
    documents: [
      { documentId: "one", pageNumber: 1, form1099BSummaries: [first] },
      { documentId: "one", pageNumber: 2, form1099BSummaries: [secondRow] },
      { documentId: "one", pageNumber: 3, capitalLots: [detail] },
    ],
  });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text);
}

describe("native broker designation", () => {
  it("uses a known account owner before positional payer fallback in MCP extraction and the native PDF pipeline", async () => {
    const submitted = await submit();
    expect(submitted.needs_review).toEqual([]);
    expect(
      submitted.draft.capitalLots.map((row: { broker: string; proceedsCents: number }) => [row.broker, row.proceedsCents]).sort(),
    ).toEqual([
      ["Synthetic Alpha", 10000],
      ["Synthetic Beta", 20000],
    ]);
    const { result } = await runPdf([
      { a: { ...envelope, form1099BSummaries: [first] } },
      { a: { ...envelope, form1099BSummaries: [second] } },
      { a: { ...envelope, capitalLots: [detail] } },
    ]);
    expect(result.audit.slice(0, 3).every((page) => page.needsHumanReview === false)).toBe(true);
    expect(
      result.taxInput.capitalLots
        .filter((row) => row.proceedsCents >= 10000)
        .map((row) => [row.broker, row.proceedsCents])
        .sort(),
    ).toEqual([
      ["Synthetic Alpha", 10000],
      ["Synthetic Beta", 20000],
    ]);
  });

  it("binds an anonymous summary to a unique compatible named account in either position", async () => {
    const { payerOrEmployerName: _payer, ...anonymous } = first;
    const alpha = { ...detail, payerOrEmployerName: first.payerOrEmployerName };
    const run = async (pages: object[]) => {
      const response = await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        documents: pages.map((page, index) => ({ ...page, documentId: "one", pageNumber: index + 1 })),
      });
      expect(response.isError).toBeUndefined();
      return JSON.parse(response.content[0]!.text);
    };
    const anon = { form1099BSummaries: [anonymous] };
    const beta = { form1099BSummaries: [second] };
    const named = { capitalLots: [alpha] };
    for (const pages of [
      [anon, beta, named],
      [named, beta, anon],
    ]) {
      const result = await run(pages);
      expect(result.needs_review).toEqual([]);
      expect(
        result.draft.capitalLots.map((lot: { broker: string; proceedsCents: number }) => [lot.broker, lot.proceedsCents]).sort(),
      ).toEqual([
        ["Synthetic Alpha", 10000],
        ["Synthetic Beta", 20000],
      ]);
    }
    const explicit = await run([{ form1099BSummaries: [{ ...anonymous, payerOrEmployerName: "Synthetic Other" }] }, named]);
    expect(explicit.draft.capitalLots.map((lot: { broker: string }) => lot.broker).sort()).toEqual(["Synthetic Alpha", "Synthetic Other"]);
    const unresolved = await run([anon, named, { capitalLots: [{ ...alpha, payerOrEmployerName: "Synthetic Other" }] }]);
    expect(unresolved.draft.capitalLots.map((lot: { broker: string }) => lot.broker).sort()).toEqual([
      "Synthetic Alpha",
      "Synthetic Other",
    ]);
    expect(unresolved.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([1, 2, 3]);
  });

  it("binds an accountless continuation by unique category and amount without guessing another payer", async () => {
    for (const engine of [false, true]) {
      const continuation = engine
        ? { form8949Box: "A", proceedsCents: 10000, costBasisCents: 8000, description: "Synthetic Trade" }
        : { ...detail, accountLast4: undefined };
      for (const secondBox of ["D", "A"]) {
        const beta = { ...second, form8949Box: secondBox, term: secondBox === "D" ? "long" : "short" };
        const docs = [
          { documentId: "one", pageNumber: 1, form1099BSummaries: [first, beta] },
          { documentId: "one", pageNumber: 2, capitalLots: [continuation] },
        ];
        const response = await dispatchLocalSubmitExtraction({ taxYear: 2025, documents: docs });
        const result = JSON.parse(response.content[0]!.text);
        expect(result.needs_review).toEqual([]);
        expect(
          result.draft.capitalLots.map((lot: { broker: string; proceedsCents: number }) => [lot.broker, lot.proceedsCents]).sort(),
        ).toEqual([
          ["Synthetic Alpha", 10000],
          ["Synthetic Beta", 20000],
        ]);
      }
    }
    const { result } = await runPdf([
      { a: { ...envelope, form1099BSummaries: [first, { ...second, form8949Box: "D", term: "long" }] } },
      { a: { ...envelope, capitalLots: [{ ...detail, accountLast4: undefined }] } },
    ]);
    expect(result.audit.slice(0, 2).every((page) => page.needsHumanReview === false)).toBe(true);
    expect(
      result.taxInput.capitalLots
        .filter((lot) => lot.proceedsCents >= 10000)
        .map((lot) => lot.broker)
        .sort(),
    ).toEqual(["Synthetic Alpha", "Synthetic Beta"]);
  });

  it("flags competing compatible owners without importing an unnamed continuation again", async () => {
    const result = await submit({ ...second, accountLast4: first.accountLast4 });
    expect(result.draft.capitalLots).toHaveLength(2);
    expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([1, 2, 3]);
    expect(result.needs_review.every((item: { message: string }) => item.message.includes("ambiguous broker payer"))).toBe(true);
  });
});
