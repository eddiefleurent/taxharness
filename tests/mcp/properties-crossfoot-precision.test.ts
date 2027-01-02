import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";

async function submit(rows: object[], detail?: object) {
  const documents: object[] = rows.map((row, index) => ({ documentId: "one", pageNumber: index + 1, form1099BSummaries: [row] }));
  if (detail) documents.push({ documentId: "one", pageNumber: rows.length + 1, capitalLots: [detail] });
  const response = await dispatchLocalSubmitExtraction({ taxYear: 2025, documents });
  expect(response.isError).toBeUndefined();
  return JSON.parse(response.content[0]!.text);
}

const short = { term: "short" as const, payerOrEmployerName: "Synthetic Broker" };
const children = [
  { ...short, form8949Box: "A", covered: true, proceeds: "100", basis: "80", wholeDollar: true },
  { ...short, form8949Box: "B", covered: false, proceeds: "200", basis: "130", wholeDollar: true },
];

describe("amount evidence across statement precision levels", () => {
  it("does not double-import a precise parent or invent exact child allocations", async () => {
    for (const accountLast4 of ["1234", undefined]) {
      for (const proceeds of ["300.60", "450.00"]) {
        const parent = { ...short, accountLast4, proceeds, basis: "210" };
        const result = await submit([parent, ...children]);
        expect(result.draft.capitalLots.map((row: { proceedsCents: number }) => row.proceedsCents)).toEqual([10000, 20000]);
        expect(result.needs_review.map((row: { pageNumber: number }) => row.pageNumber)).toEqual([1, 2, 3]);
        expect(result.needs_review.some((row: { message: string }) => row.message.includes("precise subtotal cannot be allocated"))).toBe(
          proceeds === "300.60",
        );
        if (accountLast4 && proceeds === "300.60")
          expect(result.draft.capitalLots.every((row: { accountId: string }) => row.accountId === "****1234")).toBe(true);
      }
    }
    const preciseTranche = await submit([
      { ...short, form8949Box: "A", accountLast4: "1234", proceeds: "100.30", basis: "80" },
      children[0]!,
    ]);
    expect(preciseTranche.draft.capitalLots).toHaveLength(1);
    expect(preciseTranche.draft.capitalLots[0]).toMatchObject({ proceedsCents: 10030, accountId: "****1234" });
    expect(preciseTranche.needs_review).toEqual([]);
  });

  it("treats hard monetary mutations as disagreement within a partition, not additional sales", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 500 }), fc.boolean(), async (delta, reversed) => {
        const accounts = [
          { ...short, accountLast4: "1111", proceeds: "300", basis: "240" },
          { ...short, accountLast4: "2222", proceeds: "700", basis: "560" },
        ];
        const boxes = [
          { ...short, form8949Box: "A", proceeds: "400", basis: "320" },
          { ...short, form8949Box: "B", proceeds: ((60000 + delta) / 100).toFixed(2), basis: "480" },
        ];
        const independent = { ...short, form8949Box: "D", term: "long", proceeds: "200", basis: "150" };
        const result = await submit([...(reversed ? [...boxes, ...accounts] : [...accounts, ...boxes]), independent]);
        expect(result.draft.capitalLots.map((lot: { proceedsCents: number }) => lot.proceedsCents)).toEqual([40000, 60000 + delta, 20000]);
        expect(result.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([1, 2, 3, 4]);
        expect(result.needs_review.every((entry: { message: string }) => entry.message.includes("partitions disagree on totals"))).toBe(
          true,
        );
      }),
      { numRuns: 12 },
    );
  });

  it("recognizes complementary partitions where only part of the coverage allocation is known", async () => {
    const result = await submit([
      { ...short, accountLast4: "1111", covered: true, proceeds: "300", basis: "240" },
      { ...short, accountLast4: "2222", proceeds: "700", basis: "560" },
      { ...short, form8949Box: "A", proceeds: "400", basis: "320" },
      { ...short, form8949Box: "B", proceeds: "600", basis: "480" },
    ]);
    expect(
      result.draft.capitalLots.map((lot: { proceedsCents: number; accountId?: string }) => [lot.proceedsCents, lot.accountId]),
    ).toEqual([
      [40000, undefined],
      [60000, undefined],
    ]);
    expect(result.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([1, 2, 3, 4]);
  });

  it("deduplicates explicit page retransmissions before cross-footing without collapsing printed trades", async () => {
    const lot = { ...short, source: "1099-b", form8949Box: "A", proceeds: "100", basis: "80" };
    const page = { documentId: "one", pageNumber: 4, capitalLots: [lot, lot] };
    const send = async (documents: object[]) => {
      const response = await dispatchLocalSubmitExtraction({ taxYear: 2025, documents });
      expect(response.isError).toBeUndefined();
      return JSON.parse(response.content[0]!.text);
    };
    const repeated = await send([page, { capitalLots: [lot, lot], pageNumber: 4, documentId: "one" }]);
    expect(repeated.draft.capitalLots).toHaveLength(2);
    expect(repeated.needs_review).toEqual([]);
    expect(repeated.documents[1].status).toBe("duplicate");
    const conflict = await send([page, { ...page, capitalLots: [{ ...lot, proceeds: "101" }] }]);
    expect(conflict.draft.capitalLots.map((row: { proceedsCents: number }) => row.proceedsCents)).toEqual([10000, 10000]);
    expect(conflict.needs_review).toEqual([expect.objectContaining({ pageNumber: 4, code: "conflicting_page_submission" })]);
    expect((await send([page, { ...page, pageNumber: 5 }])).draft.capitalLots).toHaveLength(4);
    const unnumbered = { documentId: "one", capitalLots: [lot, lot] };
    expect((await send([unnumbered, unnumbered])).draft.capitalLots).toHaveLength(4);
  });

  it("merges account and coverage evidence even when neither summary names a box", async () => {
    const account = { ...short, accountLast4: "1234", proceeds: "1000.35", basis: "800" };
    const coverage = { ...short, covered: true, proceeds: "1000", basis: "800", wholeDollar: true };
    for (const rows of [
      [account, coverage],
      [coverage, account],
    ]) {
      const result = await submit(rows);
      expect(result.needs_review).toEqual([]);
      expect(result.draft.capitalLots).toHaveLength(1);
      expect(result.draft.capitalLots[0]).toMatchObject({ accountId: "****1234", covered: true, proceedsCents: 100035 });
      expect(result.draft.capitalLots[0].reportedOn1099B).toBeUndefined();
    }
    const conflicting = await submit([account, { ...coverage, proceeds: "1002", wholeDollar: false }]);
    expect(conflicting.draft.capitalLots).toHaveLength(1);
    expect(conflicting.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([1, 2]);
    const separate = await submit([
      { ...account, covered: false },
      { ...coverage, accountLast4: "5678", form8949Box: "A" },
      { ...coverage, accountLast4: "1234", form8949Box: "A" },
    ]);
    expect(separate.needs_review).toEqual([]);
    expect(separate.draft.capitalLots).toHaveLength(3);
  });

  it("uses known term on a complementary recap without defaulting an unknown account subtotal to short", async () => {
    const account = { ...short, term: "unknown", accountLast4: "1234", proceeds: "1000.40", basis: "700" };
    const long = { ...short, term: "long", proceeds: "1000", basis: "700", wholeDollar: true };
    for (const rows of [
      [account, long],
      [long, account],
    ]) {
      const result = await submit(rows);
      expect(result.needs_review).toEqual([
        expect.objectContaining({
          pageNumber: rows.indexOf(account) + 1,
          code: "box_total_mismatch",
          message: expect.stringContaining("unresolved Form 8949 category"),
        }),
      ]);
      expect(result.draft.capitalLots).toHaveLength(1);
      expect(result.draft.capitalLots[0]).toMatchObject({ accountId: "****1234", term: "long", proceedsCents: 100040 });
    }
    const independent = await submit([{ ...account, term: "short" }, long]);
    expect(independent.needs_review).toEqual([
      expect.objectContaining({
        pageNumber: 1,
        code: "box_total_mismatch",
        message: expect.stringContaining("unresolved Form 8949 category"),
      }),
      expect.objectContaining({
        pageNumber: 2,
        code: "box_total_mismatch",
        message: expect.stringContaining("unresolved Form 8949 category"),
      }),
    ]);
    expect(independent.draft.capitalLots.map((lot: { term: string }) => lot.term)).toEqual(["short", "long"]);
    const ambiguous = await submit([account, long, { ...long, term: "short" }]);
    expect(ambiguous.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([1, 2, 3]);
    expect(ambiguous.draft.capitalLots.map((lot: { accountId?: string }) => lot.accountId)).toEqual([undefined, undefined]);
  });

  it("conserves displayed wash before its tax-engine economic-loss clamp", async () => {
    for (const explicit of [undefined, 500]) {
      const result = await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        documents: [
          {
            documentId: "one",
            pageNumber: 2,
            form1099BSummaries: [
              { ...short, form8949Box: "A", proceeds: "100", basis: "80", washSale: explicit === undefined ? "0" : "5", rowCount: 1 },
            ],
          },
          {
            documentId: "one",
            pageNumber: 3,
            capitalLots: [
              {
                broker: "Synthetic Broker",
                description: "Synthetic Trade",
                form8949Box: "A",
                proceedsCents: 10000,
                costBasisCents: 8000,
                washSaleDisallowedCents: 5000,
                ...(explicit === undefined ? {} : { adjustmentCode: "W", adjustmentCents: explicit }),
              },
            ],
          },
        ],
      });
      const output = JSON.parse(result.content[0]!.text);
      expect(output.draft.capitalLots).toHaveLength(1);
      expect(output.draft.capitalLots[0].washSaleDisallowedCents).toBe(5000);
      expect(output.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual(explicit === undefined ? [2, 3] : []);
    }
  });

  it("merges source and coverage from two compatible summaries of the same known account", async () => {
    const core = { ...short, accountLast4: "1234", proceeds: "1000.40", basis: "500" };
    const source = { ...core, source: "crypto" };
    const coverage = { ...core, proceeds: "1000", covered: true, wholeDollar: true };
    for (const rows of [
      [source, coverage],
      [coverage, source],
    ]) {
      const result = await submit(rows);
      expect(result.needs_review).toEqual([]);
      expect(result.draft.capitalLots).toHaveLength(1);
      expect(result.draft.capitalLots[0]).toMatchObject({ source: "crypto", accountId: "****1234", covered: true, proceedsCents: 100040 });
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ code: "crossfoot_rounding", pageNumber: rows.indexOf(coverage) + 1 }),
      );
    }
    const conflict = await submit([source, { ...coverage, proceeds: "1100", wholeDollar: false }]);
    expect(conflict.draft.capitalLots).toHaveLength(1);
    expect(conflict.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([1, 2]);
    const independent = await submit([
      { ...source, covered: false },
      { ...coverage, source: "1099-b" },
      { ...coverage, accountLast4: "5678" },
    ]);
    expect(independent.needs_review).toEqual([]);
    expect(independent.draft.capitalLots).toHaveLength(3);
    const ambiguous = await submit([source, coverage, { ...coverage, covered: false }]);
    expect(ambiguous.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([1, 2, 3]);
    expect(ambiguous.draft.capitalLots.map((row: { covered: boolean }) => row.covered)).toEqual([true, false]);
  });

  it("does not add an incomplete recap on top of complete complementary sale evidence", async () => {
    const account = { ...short, accountLast4: "1234", proceeds: "50000" };
    const box = { ...short, form8949Box: "B", covered: false, proceeds: "50000", basis: "40000" };
    for (const partial of [account, { ...account, proceeds: undefined, basis: "40000" }, { ...account, proceeds: "50000.40" }]) {
      for (const rows of [
        [partial, { ...box, wholeDollar: true }],
        [{ ...box, wholeDollar: true }, partial],
      ]) {
        const result = await submit(rows);
        expect(result.draft.capitalLots).toHaveLength(1);
        expect(result.draft.capitalLots[0]).toMatchObject({ proceedsCents: 5000000, costBasisCents: 4000000, covered: false });
        expect(result.draft.capitalLots[0].accountId).toBeUndefined();
        expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([1, 2]);
        expect(result.needs_review.every((item: { message: string }) => item.message.includes("summary overlap"))).toBe(true);
      }
    }
    const standalone = await submit([account]);
    expect(standalone.draft.capitalLots).toHaveLength(1);
    expect(standalone.needs_review).toContainEqual(expect.objectContaining({ pageNumber: 1, code: "missing_cost_basis" }));
    const distinct = await submit([account, { ...box, accountLast4: "5678" }]);
    expect(distinct.draft.capitalLots.map((lot: { accountId: string }) => lot.accountId).sort()).toEqual(["****1234", "****5678"]);
    expect(distinct.needs_review).toEqual([
      expect.objectContaining({ pageNumber: 1, code: "missing_cost_basis" }),
      expect.objectContaining({
        pageNumber: 1,
        code: "box_total_mismatch",
        message: expect.stringContaining("unresolved Form 8949 category"),
      }),
    ]);
  });

  it("reviews a conflicting unique scope but retains independently supported different activity", async () => {
    const account = { ...short, accountLast4: "1234", covered: true, proceeds: "100", basis: "80" };
    const category = { ...short, form8949Box: "A", covered: true, proceeds: "101", basis: "80" };
    const conflict = await submit([account, category]);
    expect(conflict.draft.capitalLots).toHaveLength(1);
    expect(conflict.needs_review.map((row: { pageNumber: number }) => row.pageNumber)).toEqual([1, 2]);
    const unique = await submit([account, { ...category, proceeds: "100" }]);
    expect(unique.draft.capitalLots).toHaveLength(1);
    expect(unique.draft.capitalLots[0].accountId).toBe("****1234");
    expect(unique.needs_review).toEqual([]);
    const independent = await submit([account, category], { ...category, source: "1099-b", accountLast4: "5678" });
    expect(independent.draft.capitalLots.map((row: { accountId: string }) => row.accountId).sort()).toEqual(["****1234", "****5678"]);
    expect(independent.needs_review).toEqual([]);
  });

  it("accepts exact Form 8949 code B and BW lots while flagging adjusted gain mismatches", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 10_000, max: 100_000 }),
        fc.integer({ min: 10_000, max: 100_000 }),
        fc.integer({ min: 100, max: 20_000 }),
        fc.integer({ min: 100, max: 5_000 }),
        fc.integer({ min: 1, max: 500 }),
        async (proceeds, basis, basisAdj, wash, delta) => {
          const baseLot = {
            broker: "Synthetic Broker",
            description: "Adjusted Equity Lot",
            form8949Box: "A",
            proceedsCents: proceeds,
            costBasisCents: basis,
          };
          const codeBAdj = -basisAdj;
          const codeBwAdj = -basisAdj + wash;
          const submitLot = async (lot: object) => {
            const response = await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              documents: [{ documentId: "adj-doc", pageNumber: 1, capitalLots: [lot] }],
            });
            expect(response.isError).toBeUndefined();
            return JSON.parse(response.content[0]!.text);
          };

          for (const exactLot of [
            { ...baseLot, adjustmentCode: "B", adjustmentCents: codeBAdj, gainLossCents: proceeds - basis + codeBAdj },
            {
              ...baseLot,
              washSaleDisallowedCents: wash,
              adjustmentCode: "BW",
              adjustmentCents: codeBwAdj,
              gainLossCents: proceeds - basis + codeBwAdj,
            },
          ]) {
            const output = await submitLot(exactLot);
            expect(output.documents[0].status).toBe("applied");
            expect(output.needs_review).toEqual([]);
            expect(output.warnings.some((w: { code: string }) => w.code === "box_total_mismatch")).toBe(false);
          }

          for (const mismatchedLot of [
            { ...baseLot, adjustmentCode: "B", adjustmentCents: codeBAdj, gainLossCents: proceeds - basis + codeBAdj + delta },
            {
              ...baseLot,
              washSaleDisallowedCents: wash,
              adjustmentCode: "BW",
              adjustmentCents: codeBwAdj,
              gainLossCents: proceeds - basis + codeBwAdj + delta,
            },
          ]) {
            const output = await submitLot(mismatchedLot);
            expect(output.documents[0].status).toBe("needs_review");
            expect(output.needs_review).toContainEqual(expect.objectContaining({ code: "box_total_mismatch" }));
          }
        },
      ),
      { numRuns: 15 },
    );
  });
});
