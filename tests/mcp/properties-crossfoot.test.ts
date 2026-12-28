import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { verifyStatementTotals, verifyW2Identities } from "../../src/ai/native-pdf/native-pdf-verifier.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { crossfootBoxes, crossfootSales } from "../../src/pipeline/crossfoot.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { envelope, page } from "../helpers/native-pdf-run.js";

const summary = {
  term: "short" as const,
  covered: true,
  form8949Box: "A",
  rowCount: 2,
  proceeds: "32.10",
  basis: "28.40",
  washSale: "0.30",
};
const lot = {
  term: "short" as const,
  covered: true,
  source: "1099-b" as const,
  form8949Box: "A",
  proceeds: "12.10",
  basis: "8.40",
  washSale: "0.30",
};
const other = { ...lot, proceeds: "20", basis: "20", washSale: "0" };
async function submit(documents: object[]) {
  const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, documents });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text);
}

describe("shared cross-footing", () => {
  it("detects dropped rows, transposed digits, sign flips and altered totals across all Form 8949 categories", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 49 }), fc.integer({ min: 2, max: 9 }), (n, digit) => {
        for (const box of "ABCDEFGHIJKL") {
          const source = box < "G" ? "1099-b" : "crypto";
          const term = "ABCGHI".includes(box) ? "short" : "long";
          const covered = "ADGJ".includes(box);
          const common = { term, covered, form8949Box: box };
          const rows = Array.from({ length: n }, (_, i) => ({
            pageIndex: i + 1,
            page: page({ capitalLots: [{ ...common, source, proceeds: String(digit * 10 + 1), basis: "5", washSale: "0.10" }] }),
          }));
          const header = (count: number, proceeds: number, basis: number, washSale: number) => ({
            pageIndex: 0,
            page: page({
              form1099BSummaries: [
                { ...common, rowCount: count, proceeds: String(proceeds), basis: String(basis), washSale: washSale.toFixed(2) },
              ],
            }),
          });
          const total = n * (digit * 10 + 1);
          const clean = header(n, total, n * 5, n / 10);
          expect(verifyStatementTotals([clean, ...rows]).mismatches.size).toBe(0);
          expect(verifyStatementTotals([clean, ...rows.slice(1)]).mismatches.has(0)).toBe(true);
          for (const bad of [
            header(n, total - (digit * 10 + 1) + (10 + digit), n * 5, n / 10),
            header(n, total, -n * 5, n / 10),
            header(n, total, n * 5, n / 10 + 0.01),
            header(n + 1, total, n * 5, n / 10),
          ]) {
            const result = verifyStatementTotals([bad, ...rows]);
            expect(result.mismatches.size).toBe(n + 1);
          }
        }
      }),
      { numRuns: 10 },
    );
  });
  it("permits declared whole-dollar drift but never a count discrepancy", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 49 }), (drift) => {
        const rows = [{ proceedsCents: 10000 + drift, basisCents: 0 }];
        const sales = { rowCount: 1, proceedsCents: 10000, basisCents: 0 };
        expect(crossfootSales({ ...sales, wholeDollar: true }, rows)).toEqual({ issues: [], rounding: ["proceeds"] });
        expect(crossfootSales(sales, rows).issues).toEqual(["proceeds"]);
        expect(crossfootSales({ ...sales, wholeDollar: true, rowCount: 2 }, rows).issues).toEqual(["row count"]);
      }),
    );
  });
  it("separates categories with the same holding period and coverage", () => {
    const boxes = ["B", "C", "H", "I"];
    const pages = boxes.map((box, i) => ({
      pageIndex: i,
      page: page({
        capitalLots: [{ ...lot, form8949Box: box, source: i > 1 ? "crypto" : "1099-b", covered: false, proceeds: String(i + 1) }],
        form1099BSummaries: [{ ...summary, covered: false, form8949Box: box, rowCount: 1, proceeds: String(i + 1), basis: lot.basis }],
      }),
    }));
    expect(verifyStatementTotals(pages).mismatches.size).toBe(0);
  });
  it("keeps W-2 tips in the Social Security base and accounts for Additional Medicare withholding", () => {
    const payroll = page({
      w2s: [
        {
          box3SsWages: "1000",
          box7SocialSecurityTips: "200",
          box4SsWithheld: "74.40",
          box5MedicareWages: "210000",
          box6MedicareWithheld: "3135",
        },
      ],
    });
    expect(verifyW2Identities(payroll.w2s!, 2025)).toEqual([]);
  });
  it("checks printed boxes without inventing unreported taxable distributions", () => {
    expect(
      crossfootBoxes(
        page({
          form1099Rs: [{ box1GrossDistribution: "100", box2bTaxableNotDetermined: true }],
          form1099Ints: [{ box1Interest: "10", box3UsTreasuryInterest: "50", box4FedWithheld: "15" }],
        }),
      ),
    ).toEqual([]);
    expect(
      crossfootBoxes(
        page({
          w2s: [{ box1Wages: "2", box2FedWithheld: "3" }],
          form1099Divs: [{ box1aOrdinaryDividends: "5", box1bQualifiedDividends: "6" }],
          form1099Ints: [{ box1Interest: "10", box4FedWithheld: "11" }],
          form1099Rs: [{ box1GrossDistribution: "20", box2aTaxableAmount: "21", box4FedWithheld: "22" }],
        }),
      ),
    ).toHaveLength(5);
  });
  it("reconciles one local statement across page numbers and never imports an overlapping summary twice", async () => {
    const docs = [
      { documentId: "source", pageNumber: 4, form1099BSummaries: [summary] },
      { documentId: "source", pageNumber: 9, capitalLots: [lot] },
      { documentId: "source", pageNumber: 11, capitalLots: [other] },
    ];
    const clean = await submit(docs);
    expect(clean.needs_review).toEqual([]);
    expect(clean.draft.capitalLots).toHaveLength(2);
    const dropped = await submit(docs.slice(0, 2));
    expect(dropped.needs_review.map((v: { pageNumber: number }) => v.pageNumber)).toEqual([4, 9]);
    expect(dropped.warnings).toEqual(dropped.needs_review);
    expect(dropped.draft.capitalLots).toHaveLength(1);
  });
  it("uses repeated counted summaries as review evidence without importing their amounts twice", async () => {
    const counted = { ...summary, rowCount: 1 };
    const { rowCount: _, ...uncounted } = counted;
    const result = await submit([
      { documentId: "same", pageNumber: 2, form1099BSummaries: [uncounted] },
      { documentId: "same", pageNumber: 3, form1099BSummaries: [counted] },
    ]);
    expect(result.draft.capitalLots).toHaveLength(1);
    expect(result.needs_review).toContainEqual(expect.objectContaining({ pageNumber: 3, code: "box_total_mismatch" }));
  });
  it("checks redundant broader summary counts", () => {
    const narrow = { ...summary, rowCount: 1, proceeds: lot.proceeds, basis: lot.basis };
    const result = verifyStatementTotals([
      { pageIndex: 0, page: page({ form1099BSummaries: [{ ...narrow, form8949Box: undefined, covered: undefined, rowCount: 2 }] }) },
      { pageIndex: 1, page: page({ form1099BSummaries: [narrow], capitalLots: [lot] }) },
    ]);
    expect(result.reasons.get(0)).toEqual(new Set(["row count"]));
    expect(result.kept).toHaveLength(1);
  });
  it("checks rounded gain against precise details, not independently rounded summary operands", () => {
    const result = verifyStatementTotals([
      {
        pageIndex: 0,
        page: page({
          form1099BSummaries: [{ ...summary, rowCount: 1, proceeds: "100", basis: "80", washSale: "0", gainLoss: "19", wholeDollar: true }],
          capitalLots: [{ ...lot, proceeds: "99.51", basis: "80.49", washSale: "0" }],
        }),
      },
    ]);
    expect(result.mismatches.size).toBe(0);
    expect(result.rounded.has(0)).toBe(true);
  });
  it("uses independent reported gains or bounded display arithmetic on rounded rows", async () => {
    for (const gainLoss of ["19", undefined]) {
      const result = await submit([
        {
          documentId: "one",
          form1099BSummaries: [
            { ...summary, rowCount: 2, proceeds: "200", basis: "160", washSale: "0", gainLoss: "38", wholeDollar: true },
          ],
          capitalLots: Array.from({ length: 2 }, () => ({ ...lot, proceeds: "100", basis: "80", washSale: "0", gainLoss })),
        },
      ]);
      expect(result.needs_review).toEqual([]);
      expect(result.draft.capitalLots).toHaveLength(2);
    }
  });
  it("does not double-count an uncorroborated equal-total category mismatch", async () => {
    const expected = { ...summary, rowCount: undefined, proceeds: "1000", basis: "600", washSale: "0" };
    const detail = { ...lot, form8949Box: "B", covered: false, proceeds: "1000", basis: "600", washSale: "0" };
    const clean = await submit([
      { documentId: "one", form1099BSummaries: [expected, { ...expected, form8949Box: "B", covered: false }] },
      { documentId: "one", capitalLots: [detail] },
    ]);
    expect(clean.draft.capitalLots).toHaveLength(2);
    expect(clean.needs_review).toEqual([]);
    const mismatched = await submit([
      { documentId: "one", pageNumber: 4, form1099BSummaries: [expected] },
      { documentId: "one", pageNumber: 7, capitalLots: [detail] },
    ]);
    expect(mismatched.draft.capitalLots).toHaveLength(1);
    expect(mismatched.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([4, 7]);
  });
  it("does not use a broad parent subtotal as independent support for a conflicting box", async () => {
    const expected = { ...summary, rowCount: undefined, proceeds: "1000", basis: "600", washSale: "0" };
    const parent = { ...expected, form8949Box: undefined, covered: undefined };
    const detail = { ...lot, form8949Box: "B", covered: false, proceeds: "1000", basis: "600", washSale: "0" };
    const documents = [
      { documentId: "one", pageNumber: 2, form1099BSummaries: [expected] },
      { documentId: "one", pageNumber: 3, form1099BSummaries: [parent] },
      { documentId: "one", pageNumber: 4, capitalLots: [detail] },
    ];
    const result = await submit(documents);
    expect(result.draft.capitalLots).toHaveLength(1);
    expect(result.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([2, 4]);
    const supported = await submit([
      documents[0]!,
      { documentId: "one", pageNumber: 3, form1099BSummaries: [{ ...parent, proceeds: "2000", basis: "1200" }] },
      documents[2]!,
      { documentId: "one", form1099BSummaries: [{ ...expected, form8949Box: "B", covered: false }] },
    ]);
    expect(supported.draft.capitalLots).toHaveLength(2);
    expect(supported.needs_review).toEqual([]);
  });
  it("imports only disjoint explicit summary buckets, not their boxless rollup", async () => {
    const boxB = { ...summary, rowCount: undefined, covered: false, form8949Box: "B", proceeds: "100", basis: "50", washSale: "0" };
    const result = await submit([
      { documentId: "one", form1099BSummaries: [boxB, { ...boxB, form8949Box: "C" }] },
      { documentId: "one", form1099BSummaries: [{ ...boxB, form8949Box: undefined, proceeds: "200", basis: "100" }] },
    ]);
    expect(result.needs_review).toEqual([]);
    expect(result.draft.capitalLots.map((row: { proceedsCents: number }) => row.proceedsCents)).toEqual([10000, 10000]);
  });
  it("uses the explicit box classification and reports contradictory terms or coverage", async () => {
    const result = await submit([
      {
        documentId: "same",
        pageNumber: 2,
        form1099BSummaries: [{ ...summary, form8949Box: "D", covered: false, rowCount: 1, proceeds: lot.proceeds, basis: lot.basis }],
      },
      { documentId: "same", pageNumber: 3, capitalLots: [{ ...lot, form8949Box: "D", covered: false }] },
    ]);
    expect(result.draft.capitalLots).toHaveLength(1);
    expect(result.draft.capitalLots[0]).toMatchObject({ term: "long", covered: true });
    expect(result.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([2, 3]);
  });
  it("flags contradictory explicit zero counts without warning about undetailed totals with absent counts", async () => {
    const printed = { ...summary, proceeds: "100", basis: "50" };
    for (const count of [undefined, 0, 2]) {
      const result = await submit([{ form1099BSummaries: [{ ...printed, rowCount: count }] }]);
      expect(result.draft.capitalLots).toHaveLength(1);
      expect(result.needs_review).toHaveLength(count === undefined ? 0 : 1);
    }
  });
  it("cross-foots rounded subtotal amounts without importing the parent as another trade", async () => {
    const child = { ...summary, rowCount: undefined, proceeds: "100", basis: "50", washSale: "0", wholeDollar: true };
    for (const [proceeds, wholeDollar, hard] of [
      ["199", true, false],
      ["199", undefined, true],
      ["190", true, true],
    ] as const) {
      const result = await submit([
        { documentId: "one", pageNumber: 2, form1099BSummaries: [child] },
        { documentId: "one", pageNumber: 3, form1099BSummaries: [{ ...child, form8949Box: "B", covered: false }] },
        {
          documentId: "one",
          pageNumber: 4,
          form1099BSummaries: [{ ...child, form8949Box: undefined, covered: undefined, proceeds, basis: "100", wholeDollar }],
        },
        { documentId: "one", pageNumber: 5, form1099BSummaries: [{ ...child, form8949Box: "D", term: "long" }] },
      ]);
      expect(result.draft.capitalLots.map((row: { proceedsCents: number }) => row.proceedsCents)).toEqual([10000, 10000, 10000]);
      expect(result.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual(hard ? [2, 3, 4] : []);
      if (!hard) expect(result.warnings).toContainEqual(expect.objectContaining({ code: "crossfoot_rounding", pageNumber: 4 }));
    }
  });
  it("reports cross-category overlap even when the only amount match is bounded rounding", async () => {
    const expected = { ...summary, rowCount: undefined, proceeds: "100", basis: "50", washSale: "0", wholeDollar: true };
    const detail = { ...lot, form8949Box: "B", covered: false, proceeds: "100.45", basis: "50", washSale: "0" };
    const result = await submit([
      { documentId: "one", pageNumber: 2, form1099BSummaries: [expected] },
      { documentId: "one", pageNumber: 5, capitalLots: [detail] },
    ]);
    expect(result.draft.capitalLots.map((row: { proceedsCents: number }) => row.proceedsCents)).toEqual([10045]);
    expect(result.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([2, 5]);
  });
  it("uses the explicit box source for conservation and reviews the conflicting source label", async () => {
    const result = await submit([
      { documentId: "one", pageNumber: 2, form1099BSummaries: [{ ...summary, rowCount: 1, proceeds: lot.proceeds, basis: lot.basis }] },
      { documentId: "one", pageNumber: 3, capitalLots: [{ ...lot, source: "crypto" }] },
    ]);
    expect(result.draft.capitalLots).toHaveLength(1);
    expect(result.draft.capitalLots[0].source).toBe("1099-b");
    expect(result.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([2, 3]);
  });
  it("validates a parent over independent child summaries when only one child has detail", async () => {
    const child = { ...summary, rowCount: undefined, proceeds: "100", basis: "50", washSale: "0" };
    const documents = [
      { documentId: "one", pageNumber: 2, form1099BSummaries: [child, { ...child, covered: false, form8949Box: "B" }] },
      {
        documentId: "one",
        pageNumber: 3,
        form1099BSummaries: [{ ...child, covered: undefined, form8949Box: undefined, proceeds: "200", basis: "100" }],
      },
      { documentId: "one", pageNumber: 4, capitalLots: [{ ...lot, proceeds: "100", basis: "50", washSale: "0" }] },
    ];
    const result = await submit(documents);
    expect(result.draft.capitalLots).toHaveLength(2);
    expect(result.needs_review).toEqual([]);
    Object.assign(documents[0]!.form1099BSummaries![1]!, { rowCount: 1 });
    const counted = await submit(documents);
    expect(counted.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([2]);
  });
  it("imports the uniquely established reporting category for unboxed detail rows", async () => {
    for (const form8949Box of ["B", "C", "I"]) {
      const source = form8949Box === "I" ? "crypto" : "1099-b";
      const printed = { ...summary, form8949Box, covered: undefined, rowCount: 1, proceeds: lot.proceeds, basis: lot.basis };
      const detail = { ...lot, form8949Box: undefined, covered: undefined, source };
      const result = await submit([
        { documentId: "one", pageNumber: 2, form1099BSummaries: [printed] },
        { documentId: "one", pageNumber: 3, capitalLots: [detail] },
      ]);
      expect(result.needs_review).toEqual([]);
      expect(result.draft.capitalLots).toHaveLength(1);
      const [sale] = result.draft.capitalLots;
      expect(sale).toMatchObject({ term: "short", covered: false, source });
      expect(sale.reportedOn1099B).toBe(form8949Box === "B" ? undefined : false);
      const unresolved = await submit([{ pageNumber: 3, capitalLots: [detail] }]);
      expect(unresolved.needs_review).toContainEqual(expect.objectContaining({ pageNumber: 3, code: "box_total_mismatch" }));
    }
  });
  it("reconciles boxless crypto and mixed-source parent totals without importing a stock duplicate", async () => {
    for (const secondBox of ["H", "B"]) {
      const child = { ...summary, rowCount: undefined, proceeds: "100", basis: "50", washSale: "0" };
      const documents = [
        {
          documentId: "one",
          form1099BSummaries: [
            { ...child, form8949Box: "G" },
            { ...child, covered: false, form8949Box: secondBox },
          ],
        },
        {
          documentId: "one",
          form1099BSummaries: [{ ...child, covered: undefined, form8949Box: undefined, proceeds: "200", basis: "100" }],
        },
      ];
      const detail = {
        documentId: "one",
        capitalLots: [{ ...lot, form8949Box: "G", source: "crypto", proceeds: "100", basis: "50", washSale: "0" }],
      };
      for (const rows of [documents, [...documents, detail]]) {
        const result = await submit(rows);
        expect(result.needs_review).toEqual([]);
        expect(
          result.draft.capitalLots.map((entry: { source: string; proceedsCents: number }) => [entry.source, entry.proceedsCents]).sort(),
        ).toEqual(
          [
            ["crypto", 10000],
            [secondBox === "H" ? "crypto" : "1099-b", 10000],
          ].sort(),
        );
      }
      const direct = await submit([
        { ...documents[1], form1099BSummaries: [{ ...child, covered: undefined, form8949Box: undefined }] },
        detail,
      ]);
      expect(direct.needs_review).toEqual([]);
      expect(direct.draft.capitalLots).toHaveLength(1);
      expect(direct.draft.capitalLots[0].source).toBe("crypto");
    }
  });
  it("reviews opposite-term buckets when amounts independently conserve, without duplicating sales", async () => {
    for (const precise of ["1000", "1000.45"]) {
      const expected = { ...summary, rowCount: undefined, proceeds: "1000", basis: "600", washSale: "0", wholeDollar: true };
      const detail = { ...lot, form8949Box: "D", term: "long", proceeds: precise, basis: "600", washSale: "0" };
      const docs = [
        { documentId: "one", pageNumber: 2, form1099BSummaries: [expected] },
        { documentId: "one", pageNumber: 3, capitalLots: [detail, { ...lot, form8949Box: "E", term: "long", covered: false }] },
      ];
      const ambiguous = await submit(docs);
      expect(ambiguous.draft.capitalLots).toHaveLength(2);
      expect(ambiguous.needs_review.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([2, 3]);
      const distinct = await submit([
        ...docs,
        { documentId: "one", form1099BSummaries: [{ ...expected, form8949Box: "D", term: "long", proceeds: precise }] },
      ]);
      expect(distinct.draft.capitalLots).toHaveLength(3);
      expect(distinct.needs_review).toEqual([]);
      const separate = await submit([
        { ...docs[0], form1099BSummaries: [{ ...expected, accountLast4: "1234" }] },
        { ...docs[1], capitalLots: [{ ...detail, accountLast4: "6789" }] },
      ]);
      expect(separate.draft.capitalLots).toHaveLength(2);
      expect(separate.needs_review).toEqual([]);
    }
  });
  it("does not certify a detail with no category against two incomparable summaries", () => {
    const detail = { ...lot, form8949Box: undefined, covered: false };
    const boxB = { ...summary, rowCount: 1, proceeds: detail.proceeds, basis: detail.basis, covered: false, form8949Box: "B" };
    const boxC = { ...boxB, form8949Box: "C" };
    const pages = [
      { pageIndex: 0, page: page({ form1099BSummaries: [boxB] }) },
      { pageIndex: 1, page: page({ form1099BSummaries: [boxC] }) },
      { pageIndex: 2, page: page({ capitalLots: [detail] }) },
    ];
    const ambiguous = verifyStatementTotals(pages);
    expect(ambiguous.verifiedPages.size).toBe(0);
    expect([...ambiguous.mismatches].sort()).toEqual([0, 1, 2]);
    expect(ambiguous.reasons.get(2)).toEqual(new Set(["ambiguous broker bucket"]));
    const clear = verifyStatementTotals([
      ...pages.slice(0, 2),
      {
        pageIndex: 2,
        page: page({
          capitalLots: [
            { ...detail, form8949Box: "B" },
            { ...detail, form8949Box: "C" },
          ],
        }),
      },
      {
        pageIndex: 3,
        page: page({
          form1099BSummaries: [{ ...boxB, form8949Box: undefined, rowCount: 2, proceeds: "24.20", basis: "16.80", washSale: "0.60" }],
        }),
      },
    ]);
    expect(clear.mismatches.size).toBe(0);
    expect(clear.verifiedPages.has(2)).toBe(true);
    expect(clear.kept).toHaveLength(2);
  });
  it("accepts independently rounded summary-only gain without changing the exact check", async () => {
    const printed = { ...summary, rowCount: undefined, proceeds: "100", basis: "80", washSale: undefined, gainLoss: "19" };
    const rounded = await submit([{ form1099BSummaries: [{ ...printed, wholeDollar: true }] }]);
    expect(rounded.needs_review).toEqual([]);
    expect(rounded.draft.capitalLots).toHaveLength(1);
    expect(rounded.warnings).toContainEqual(expect.objectContaining({ code: "crossfoot_rounding" }));
    const exact = await submit([{ form1099BSummaries: [printed] }]);
    expect(exact.needs_review).toContainEqual(expect.objectContaining({ code: "box_total_mismatch" }));
  });
  it("agrees on engine and native form boxes, including all three renamed cross-foot operands", async () => {
    for (const withheld of [24, 301]) {
      const native = await submit([
        {
          w2s: [
            {
              payerOrEmployerName: "Synthetic",
              box1Wages: "100",
              box3SsWages: "100",
              box7SocialSecurityTips: "100",
              box4SsWithheld: "12.40",
              box5MedicareWages: "200",
              box6MedicareWithheld: "2.90",
              box2FedWithheld: String(withheld),
            },
          ],
          form1099Divs: [
            {
              payerOrEmployerName: "Synthetic",
              box1aOrdinaryDividends: "0",
              box2aCapitalGainDistributions: "100",
              box12ExemptInterestDividends: "200",
              box4FedWithheld: String(withheld),
            },
          ],
          form1099Ints: [
            { payerOrEmployerName: "Synthetic", box1Interest: "200", box3UsTreasuryInterest: "100", box4FedWithheld: String(withheld) },
          ],
          form1099Rs: [
            {
              payerOrEmployerName: "Synthetic",
              box1GrossDistribution: "300",
              box2aTaxableAmount: "200",
              box4FedWithheld: String(withheld),
            },
          ],
        },
      ]);
      const engine = await submit([
        {
          w2s: [
            {
              employer: "Synthetic",
              owner: "primary",
              box1WagesCents: 10000,
              box3SsWagesCents: 10000,
              box7SocialSecurityTipsCents: 10000,
              socialSecurityTaxWithheldCents: 1240,
              box5MedicareWagesCents: 20000,
              box6MedicareWithheldCents: 290,
              box2FedWithheldCents: withheld * 100,
            },
          ],
          form1099Divs: [
            {
              payer: "Synthetic",
              box1aOrdinaryDividendsCents: 0,
              box2aCapitalGainDistCents: 10000,
              exemptInterestDividendsCents: 20000,
              box4FedWithheldCents: withheld * 100,
            },
          ],
          form1099Ints: [
            { payer: "Synthetic", box1InterestCents: 20000, box3UsTreasuryInterestCents: 10000, box4FedWithheldCents: withheld * 100 },
          ],
          form1099Rs: [
            { payer: "Synthetic", box1GrossDistributionCents: 30000, box2aTaxableAmountCents: 20000, box4FedWithheldCents: withheld * 100 },
          ],
        },
      ]);
      const boxWarnings = (result: typeof native) => result.warnings.map((entry: { message: string }) => entry.message).sort();
      expect(boxWarnings(engine)).toEqual(boxWarnings(native));
      expect(boxWarnings(engine)).toHaveLength(withheld === 24 ? 1 : 5);
      expect(engine.warnings.filter((entry: { code: string }) => entry.code === "owner_uncertain")).toHaveLength(1);
    }
  });
  it("preserves repeated identical trades within one reconciled statement but not on resubmission", async () => {
    const documents = [
      { documentId: "one", form1099BSummaries: [{ ...summary, proceeds: "24.20", basis: "16.80", washSale: "0.60" }] },
      { documentId: "one", capitalLots: [lot, lot] },
    ];
    const result = await submit(documents);
    expect(result.needs_review).toEqual([]);
    expect(result.draft.capitalLots).toHaveLength(2);
    const repeated = await dispatchLocalSubmitExtraction({ draft: result.draft, documents });
    expect(JSON.parse(repeated.content[0]!.text).draft.capitalLots).toHaveLength(2);
  });
  it("reports engine-cent failures against the precise submitted page", async () => {
    const result = await submit([
      { pageNumber: 7, form1099Rs: [{ payer: "Synthetic", box1GrossDistributionCents: 100, box2aTaxableAmountCents: 101 }] },
    ]);
    expect(result.needs_review).toContainEqual(expect.objectContaining({ pageNumber: 7, code: "box_total_mismatch" }));
    expect(result.draft.form1099Rs[0].box2aTaxableAmountCents).toBe(101);
  });
  it("reports missing material anchor boxes on the exact local page and preserves legitimate blanks", async () => {
    const result = await submit([
      { pageNumber: 4, form1099Divs: [{ payerOrEmployerName: "Synthetic", box1bQualifiedDividends: "500" }] },
      { pageNumber: 9, form1099Rs: [{ payerOrEmployerName: "Synthetic", box2aTaxableAmount: "100" }] },
      {
        pageNumber: 10,
        form1099Divs: [
          { payerOrEmployerName: "Synthetic", box1bQualifiedDividends: "0", box2aCapitalGainDistributions: "60", box4FedWithheld: "10" },
        ],
      },
      { pageNumber: 11, form1099Rs: [{ payerOrEmployerName: "Synthetic", box1GrossDistribution: "100", box2bTaxableNotDetermined: true }] },
      { pageNumber: 12, form1099Ints: [{ payerOrEmployerName: "Synthetic", box3UsTreasuryInterest: "100", box4FedWithheld: "10" }] },
    ]);
    const isOwner = (entry: { code: string }) => entry.code === "owner_uncertain";
    const boxes = result.warnings.filter((entry: { code: string }) => !isOwner(entry));
    expect(result.warnings.filter(isOwner).map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([9, 11]);
    expect(boxes.map((entry: { pageNumber: number }) => entry.pageNumber)).toEqual([4, 9]);
    expect(boxes[0].message).toContain("amount for ordinary dividends is missing");
    expect(boxes[1].message).toContain("amount for the gross distribution is missing");
    const engine = await submit([
      { pageNumber: 4, form1099Divs: [{ payer: "Synthetic", box1bQualifiedDividendsCents: 50000 }] },
      { pageNumber: 9, form1099Rs: [{ payer: "Synthetic", box2aTaxableAmountCents: 10000 }] },
    ]);
    expect(engine.draft.form1099Rs).toEqual([]);
    expect(engine.warnings.filter(isOwner)).toEqual([]);
    expect(engine.warnings.filter((entry: { code: string }) => !isOwner(entry)).map((entry: { message: string }) => entry.message)).toEqual(
      boxes.map((entry: { message: string }) => entry.message),
    );
  });
  it("requests a native PDF reread when qualified dividend income cannot be anchored", async () => {
    const bad = { ...envelope, form1099Divs: [{ payerOrEmployerName: "Synthetic", box1bQualifiedDividends: "500" }] };
    const good = {
      ...envelope,
      form1099Rs: [{ payerOrEmployerName: "Synthetic", box1GrossDistribution: "100", box2bTaxableNotDetermined: true }],
    };
    const { result } = await runPdf([{ a: good }, { a: bad }]);
    expect(
      result.importWarnings.some(
        (warning) => warning.message.includes("Page 2") && warning.message.includes("amount for ordinary dividends is missing"),
      ),
    ).toBe(true);
  });
  it("re-reads only an inconsistent page through the single-page extraction gateway", async () => {
    const bad = {
      ...envelope,
      form1099Divs: [{ payerOrEmployerName: "Synthetic", box1aOrdinaryDividends: "10", box1bQualifiedDividends: "11" }],
    };
    const good = { ...envelope, form1099Ints: [{ payerOrEmployerName: "Synthetic", box1Interest: "20" }] };
    const { result } = await runPdf([{ a: good }, { a: bad }]);
    expect(result.importWarnings.some((w) => w.message.includes("Page 2") && w.message.includes("qualified dividends"))).toBe(true);
  });
});
