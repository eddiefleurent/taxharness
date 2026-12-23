import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { crossfootSales } from "../../src/pipeline/crossfoot.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { envelope, models } from "../helpers/native-pdf-run.js";

async function submit(documents: object[]) {
  const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, documents });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]!.text);
}

const scope = { term: "short", covered: true, form8949Box: "A", accountLast4: "1234" };

describe("broker summary precision and evidence", () => {
  it("keeps the more precise cross-page duplicate without collapsing an independent account", async () => {
    const precise = { ...scope, proceeds: "1000.49", basis: "600" };
    const rounded = { ...scope, proceeds: "1000", basis: "600", wholeDollar: true };
    const independent = { ...rounded, accountLast4: "6789" };
    for (const totals of [
      [rounded, precise, independent],
      [precise, rounded, independent],
    ]) {
      const result = await submit(totals.map((row, index) => ({ documentId: "one", pageNumber: index + 1, form1099BSummaries: [row] })));
      expect(result.draft.capitalLots.map((row: { proceedsCents: number }) => row.proceedsCents).sort()).toEqual([100000, 100049]);
      expect(result.needs_review).toEqual([]);
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ code: "crossfoot_rounding", pageNumber: totals.indexOf(rounded) + 1 }),
      );
    }
    const mismatchedCount = await submit([
      { documentId: "one", pageNumber: 2, form1099BSummaries: [precise] },
      { documentId: "one", pageNumber: 3, form1099BSummaries: [{ ...rounded, rowCount: 1 }] },
    ]);
    expect(mismatchedCount.draft.capitalLots).toHaveLength(1);
    expect(mismatchedCount.needs_review).toContainEqual(expect.objectContaining({ pageNumber: 3, code: "box_total_mismatch" }));
  });

  it("deduplicates omitted and explicit zero wash adjustments without conflating missing basis", async () => {
    const printed = { ...scope, proceeds: "1000", basis: "600" };
    const zero = { ...printed, washSale: "0" };
    const distinct = { ...printed, accountLast4: "6789" };
    for (const rows of [
      [printed, zero, distinct],
      [zero, printed, distinct],
    ]) {
      const result = await submit(rows.map((row) => ({ documentId: "one", form1099BSummaries: [row] })));
      expect(result.draft.capitalLots).toHaveLength(2);
      expect(result.needs_review).toEqual([]);
    }
    const incomplete = await submit([
      { documentId: "one", form1099BSummaries: [{ ...printed, basis: undefined }] },
      { documentId: "one", form1099BSummaries: [{ ...printed, basis: "0" }] },
    ]);
    expect(incomplete.needs_review).toContainEqual(expect.objectContaining({ code: "box_total_mismatch" }));
  });

  it("retains precise amounts from an unambiguous cover summary and routing from its rounded copy", async () => {
    const precise = { ...scope, accountLast4: undefined, proceeds: "1000.49", basis: "600" };
    const rounded = { ...scope, proceeds: "1000", basis: "600", wholeDollar: true };
    for (const rows of [
      [precise, rounded],
      [rounded, precise],
    ]) {
      const result = await submit(rows.map((row, index) => ({ documentId: "one", pageNumber: index + 1, form1099BSummaries: [row] })));
      expect(result.needs_review).toEqual([]);
      expect(result.draft.capitalLots).toHaveLength(1);
      expect(result.draft.capitalLots[0]).toMatchObject({ proceedsCents: 100049, costBasisCents: 60000, accountId: "****1234" });
      expect(result.warnings).toContainEqual(
        expect.objectContaining({ code: "crossfoot_rounding", pageNumber: rows.indexOf(rounded) + 1 }),
      );
    }
    const siblings = [
      { ...rounded, proceeds: "500", basis: "300" },
      { ...rounded, accountLast4: "6789", proceeds: "500", basis: "300" },
    ];
    const aggregate = await submit([{ documentId: "one", form1099BSummaries: [{ ...precise, proceeds: "1000" }, ...siblings] }]);
    expect(aggregate.needs_review).toEqual([]);
    expect(aggregate.draft.capitalLots.map((row: { proceedsCents: number }) => row.proceedsCents)).toEqual([50000, 50000]);
  });

  it("does not mark a corroborated summary page as unread when details import on a later page", async () => {
    const totals = { ...envelope, form1099BSummaries: [{ ...scope, rowCount: 1, proceeds: "100", basis: "80" }] };
    const detail = { ...envelope, capitalLots: [{ ...scope, source: "1099-b", proceeds: "100", basis: "80" }] };
    const clean = await runPdf([{ a: totals }, { a: detail }]);
    expect(clean.result.audit[0]).toMatchObject({ outcome: "nothing_to_import", needsHumanReview: false });
    expect(clean.result.audit[0]?.extractionFailure).toBeUndefined();
    const mismatch = await runPdf([{ a: totals }, { a: { ...detail, capitalLots: [{ ...detail.capitalLots[0], proceeds: "101" }] } }]);
    expect(mismatch.result.audit[0]).toMatchObject({ outcome: "unresolved", needsHumanReview: true, extractionFailure: "empty_read" });
  });

  it("retains exact checksum retries while avoiding review for corroborated statement rounding", async () => {
    const printed = { ...scope, proceeds: "100", basis: "80", gainLoss: "19" };
    const totals = { ...envelope, form1099BSummaries: [{ ...printed, wholeDollar: true, rowCount: 1 }] };
    const detail = { ...envelope, capitalLots: [{ ...printed, source: "1099-b" }] };
    const rounded = await runPdf([{ a: totals }, { a: detail }]);
    expect(rounded.calls.some((call) => call.model === models.extractorB && call.pageIndex === 1)).toBe(true);
    expect(rounded.result.audit[1]).toMatchObject({ outcome: "records_extracted", needsHumanReview: false });
    const exact = await runPdf([{ a: { ...totals, form1099BSummaries: [{ ...printed, rowCount: 1 }] } }, { a: detail }]);
    expect(exact.result.audit[1]?.needsHumanReview).toBe(true);
    expect(exact.result.importWarnings.some((warning) => warning.message.includes("Printed gain or loss"))).toBe(true);
  });

  it("includes a paid targeted reread in the page audit total", async () => {
    const entry = { ...envelope, form1099Divs: [{ payerOrEmployerName: "Synthetic", box1bQualifiedDividends: "500" }] };
    const { result, calls } = await runPdf([{ a: entry }]);
    const audit = result.audit[0]!;
    const telemetry = audit.telemetry ?? [];
    expect(calls.some((call) => call.model === models.escalation && call.pageIndex === 0)).toBe(true);
    expect(telemetry.filter((item) => item.stage === "escalation").map((item) => item.estimatedCostUsd)).toEqual([0.002]);
    expect(audit.totalCostUsd).toBeCloseTo(
      telemetry.reduce((total, item) => total + item.estimatedCostUsd, 0),
      10,
    );
  });

  it("does not silently corroborate boxless noncovered amounts against covered detail", async () => {
    const summary = { ...scope, form8949Box: undefined, covered: false, proceeds: "100", basis: "50" };
    const detail = { ...scope, source: "1099-b", proceeds: "100", basis: "50" };
    const sources = [
      { documentId: "one", pageNumber: 2, form1099BSummaries: [summary] },
      { documentId: "one", pageNumber: 3, capitalLots: [detail] },
    ];
    const ambiguous = await submit(sources);
    expect(ambiguous.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([2, 3]);
    expect(ambiguous.draft.capitalLots).toHaveLength(1);
    const corroborated = await submit([
      ...sources,
      { documentId: "one", form1099BSummaries: [{ ...summary, form8949Box: "A", covered: true }] },
    ]);
    expect(corroborated.draft.capitalLots).toHaveLength(2);
    expect(corroborated.needs_review).toEqual([]);
  });

  it("reports an unusable broker row even when other pages import valid detail", async () => {
    const result = await submit([
      { documentId: "one", pageNumber: 3, capitalLots: [{ ...scope, source: "1099-b", gainLoss: "20" }] },
      { documentId: "one", pageNumber: 4, capitalLots: [{ ...scope, source: "1099-b", proceeds: "100", basis: "80" }] },
      { documentId: "one", pageNumber: 5, form1099BSummaries: [{ ...scope, proceeds: "100", basis: "80" }] },
    ]);
    expect(result.draft.capitalLots).toHaveLength(1);
    expect(result.needs_review).toEqual([expect.objectContaining({ pageNumber: 3, code: "empty_read" })]);
  });

  it("cross-foots an explicit engine wash adjustment using the engine's effective amount", async () => {
    const result = await submit([
      { documentId: "one", pageNumber: 2, form1099BSummaries: [{ ...scope, proceeds: "100", basis: "150", washSale: "0", rowCount: 1 }] },
      {
        documentId: "one",
        pageNumber: 3,
        capitalLots: [
          {
            source: "1099-b",
            term: "short",
            covered: true,
            broker: "Synthetic",
            description: "Synthetic",
            accountId: "1234",
            proceedsCents: 10000,
            costBasisCents: 15000,
            adjustmentCode: "W",
            adjustmentCents: 500,
            gainLossCents: -4500,
          },
        ],
      },
    ]);
    expect(result.draft.capitalLots).toHaveLength(1);
    expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([2, 3]);
    expect(result.needs_review.every((item: { message: string }) => item.message.includes("washSale"))).toBe(true);
  });

  it("preserves an explicit engine cents category and warns on contradictory metadata", async () => {
    const detail = { broker: "Synthetic", description: "Synthetic", proceedsCents: 10000, costBasisCents: 8000 };
    const classified = await submit([{ capitalLots: [{ ...detail, form8949Box: "C" }] }]);
    expect(classified.needs_review).toEqual([]);
    expect(classified.draft.capitalLots[0]).toMatchObject({ source: "1099-b", term: "short", covered: false, reportedOn1099B: false });
    const conflicting = await submit([{ capitalLots: [{ ...detail, form8949Box: "I", source: "1099-b", term: "long", covered: true }] }]);
    expect(conflicting.draft.capitalLots[0]).toMatchObject({ source: "crypto", term: "short", covered: false, reportedOn1099B: false });
    expect(conflicting.needs_review).toContainEqual(expect.objectContaining({ code: "box_total_mismatch" }));
  });

  it("applies declared precision to engine gain checks without overlooking exact failures", async () => {
    const engine = {
      ...scope,
      description: "Synthetic sale",
      broker: "Synthetic",
      accountId: "1234",
      proceedsCents: 10000,
      costBasisCents: 8000,
      gainLossCents: 1900,
    };
    for (const wholeDollar of [true, undefined]) {
      const result = await submit([
        {
          documentId: "one",
          pageNumber: 7,
          form1099BSummaries: [{ ...scope, payerOrEmployerName: "Synthetic", proceeds: "100", basis: "80", rowCount: 1, wholeDollar }],
        },
        { documentId: "one", pageNumber: 8, capitalLots: [engine] },
      ]);
      expect(result.draft.capitalLots).toHaveLength(1);
      expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual(wholeDollar ? [] : [8]);
      if (wholeDollar) expect(result.warnings).toContainEqual(expect.objectContaining({ code: "crossfoot_rounding" }));
    }
  });

  it("does not treat absent wash as a zero assertion for a count-only aggregate", async () => {
    const child = { ...scope, proceeds: "100", basis: "120", washSale: "5" };
    for (const washSale of [undefined, "0"]) {
      const result = await submit([
        { documentId: "one", pageNumber: 2, form1099BSummaries: [{ ...scope, form8949Box: undefined, rowCount: 1, washSale }] },
        { documentId: "one", pageNumber: 3, form1099BSummaries: [{ ...child, rowCount: 1 }] },
        { documentId: "one", pageNumber: 4, capitalLots: [{ ...child, source: "1099-b" }] },
      ]);
      expect(result.draft.capitalLots).toHaveLength(1);
      expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual(washSale === undefined ? [] : [2, 3, 4]);
    }
  });

  it("marks missing proceeds as unknown and retains true zero as a valid reported amount", async () => {
    for (const proceeds of [undefined, "0"]) {
      const fields = { ...scope, proceeds, basis: "600" };
      for (const detailed of [true, false]) {
        const result = await submit([
          { documentId: "one", pageNumber: 2, form1099BSummaries: [{ ...fields, rowCount: detailed ? 1 : undefined }] },
          ...(detailed ? [{ documentId: "one", pageNumber: 3, capitalLots: [{ ...fields, source: "1099-b" }] }] : []),
        ]);
        expect(result.draft.capitalLots).toHaveLength(1);
        expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual(
          proceeds === "0" ? [] : detailed ? [2, 3] : [2],
        );
        expect(result.needs_review.every((item: { message: string }) => item.message.includes("missing sale proceeds"))).toBe(true);
      }
    }
  });

  it("warns about independently printed, irreconcilable summaries without adding them together", async () => {
    const exact = { ...scope, proceeds: "1000.49", basis: "600" };
    const rounded = { ...scope, proceeds: "1100", basis: "600", wholeDollar: true };
    const otherBox = { ...rounded, covered: false, form8949Box: "B" };
    for (const rows of [
      [exact, rounded, otherBox],
      [rounded, exact, otherBox],
    ]) {
      const result = await submit(rows.map((row, index) => ({ documentId: "one", pageNumber: index + 2, form1099BSummaries: [row] })));
      expect(result.draft.capitalLots.map((row: { proceedsCents: number }) => row.proceedsCents).sort()).toEqual([100049, 110000]);
      expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([2, 3]);
    }
  });

  it("validates printed local counts after independent detail certification", async () => {
    const external = { ...scope, proceeds: "100", basis: "80", rowCount: 1 };
    const detail = {
      ...envelope,
      capitalLots: [{ ...scope, source: "1099-b", proceeds: "100", basis: "80", gainLoss: "20" }],
      form1099BSummaries: [{ ...external, rowCount: 2 }],
    };
    const { result, calls } = await runPdf(
      [
        { a: detail, triage: { profile: "brokerage_detail", choice: "tax_data", confidence: 1 } },
        { a: { ...envelope, form1099BSummaries: [external] }, triage: { profile: "brokerage_summary", choice: "tax_data", confidence: 1 } },
      ],
      async (_bytes, index) => btoa(String(index)),
    );
    expect(result.audit[0]?.detailGate).toBe("deferred_verified");
    expect(result.audit[0]?.needsHumanReview).toBe(true);
    expect(result.importWarnings.some((warning) => warning.message.includes("Page 1") && warning.message.includes("row count"))).toBe(true);
    expect(calls.some((call) => call.model === models.escalation && call.pageIndex === 0)).toBe(true);
    expect(result.taxInput.capitalLots.filter((row) => row.proceedsCents === 10000)).toHaveLength(1);
  });

  it("checks exact parent amounts against precise conserved details before rounded children", async () => {
    const child = { ...scope, proceeds: "100", basis: "50", wholeDollar: true, rowCount: 1 };
    for (const parentProceeds of ["200.80", "200.00"]) {
      const result = await submit([
        {
          documentId: "one",
          pageNumber: 2,
          form1099BSummaries: [
            {
              ...child,
              accountLast4: undefined,
              form8949Box: undefined,
              proceeds: parentProceeds,
              basis: "100",
              rowCount: 2,
              wholeDollar: undefined,
            },
          ],
        },
        { documentId: "one", pageNumber: 3, form1099BSummaries: [child, { ...child, accountLast4: "6789" }] },
        {
          documentId: "one",
          pageNumber: 4,
          capitalLots: [
            { ...scope, source: "1099-b", proceeds: "100.40", basis: "50" },
            { ...scope, accountLast4: "6789", source: "1099-b", proceeds: "100.40", basis: "50" },
          ],
        },
      ]);
      expect(result.draft.capitalLots.map((row: { proceedsCents: number }) => row.proceedsCents)).toEqual([10040, 10040]);
      expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual(
        parentProceeds === "200.80" ? [] : [2, 3, 4],
      );
    }
  });

  it("reports unapplied broker withholding and market discount even when proceeds reconcile", async () => {
    for (const fields of [{ marketDiscount: "5" }, { fedWithheld: "5" }]) {
      const result = await submit([
        { documentId: "one", pageNumber: 2, form1099BSummaries: [{ ...scope, proceeds: "100", basis: "80", ...fields }] },
        { documentId: "one", pageNumber: 3, capitalLots: [{ ...scope, source: "1099-b", proceeds: "100", basis: "80" }] },
      ]);
      expect(result.draft.capitalLots).toHaveLength(1);
      expect(result.warnings).toEqual([expect.objectContaining({ pageNumber: 2, code: "broker_summary_unapplied" })]);
      expect(result.needs_review).toEqual(result.warnings);
    }
  });

  it("reconciles complementary account and category summaries, but warns on ambiguous recaps", async () => {
    const account = { ...scope, form8949Box: undefined, proceeds: "100.40", basis: "80" };
    const recap = { ...scope, accountLast4: undefined, proceeds: "100", basis: "80", wholeDollar: true };
    for (const rows of [
      [account, recap],
      [recap, account],
    ]) {
      const result = await submit(rows.map((row, index) => ({ documentId: "one", pageNumber: index + 1, form1099BSummaries: [row] })));
      expect(result.needs_review).toEqual([]);
      expect(result.draft.capitalLots).toHaveLength(1);
      expect(result.draft.capitalLots[0]).toMatchObject({ accountId: "****1234", proceedsCents: 10040, covered: true });
      expect(result.warnings).toContainEqual(expect.objectContaining({ code: "crossfoot_rounding", pageNumber: rows.indexOf(recap) + 1 }));
    }
    const uncertain = await submit(
      [account, recap, { ...account, accountLast4: "5678" }].map((row, index) => ({
        documentId: "one",
        pageNumber: index + 1,
        form1099BSummaries: [row],
      })),
    );
    expect(uncertain.draft.capitalLots.map((row: { accountId: string }) => row.accountId).sort()).toEqual(["****1234", "****5678"]);
    expect(uncertain.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([1, 2, 3]);
    const distinct = await submit([
      {
        documentId: "one",
        form1099BSummaries: [
          { ...scope, proceeds: "100", basis: "80" },
          { ...scope, form8949Box: "B", covered: false, proceeds: "100", basis: "80" },
          { ...scope, accountLast4: "5678", proceeds: "100", basis: "80" },
        ],
      },
    ]);
    expect(distinct.draft.capitalLots).toHaveLength(3);
    expect(distinct.needs_review).toEqual([]);
  });

  it("binds unique statement accounts before deduplicating across uploaded broker documents", async () => {
    for (const kind of ["native", "engine"]) {
      const detail =
        kind === "native"
          ? { ...scope, accountLast4: undefined, source: "1099-b", proceeds: "100", basis: "50", payerOrEmployerName: "Synthetic" }
          : { form8949Box: "A", broker: "Synthetic", description: "Synthetic sale", proceedsCents: 10000, costBasisCents: 5000 };
      const rows = ["1111", "2222"].flatMap((accountLast4) => [
        {
          documentId: accountLast4,
          pageNumber: 1,
          form1099BSummaries: [{ ...scope, accountLast4, proceeds: "100", basis: "50", rowCount: 1, payerOrEmployerName: "Synthetic" }],
        },
        { documentId: accountLast4, pageNumber: 2, capitalLots: [detail] },
      ]);
      const result = await submit(rows);
      expect(result.needs_review).toEqual([]);
      expect(result.draft.capitalLots.map((lot: { accountId: string }) => lot.accountId).sort()).toEqual(["****1111", "****2222"]);
      const unresolved = await submit(rows.map((row, index) => ({ ...row, documentId: "same", pageNumber: index + 1 })).slice(0, 3));
      expect(unresolved.needs_review).toContainEqual(expect.objectContaining({ pageNumber: 2, code: "box_total_mismatch" }));
      expect(unresolved.draft.capitalLots[0]?.accountId).toBeUndefined();
    }
  });

  it("reconciles complementary aggregates across accounts or categories without summing the recap", async () => {
    for (const flip of [false, true]) {
      const children = flip
        ? [
            { ...scope, accountLast4: undefined, proceeds: "100", basis: "80" },
            { ...scope, accountLast4: undefined, form8949Box: "B", covered: false, proceeds: "200.40", basis: "130" },
          ]
        : [
            { ...scope, form8949Box: undefined, proceeds: "100", basis: "80" },
            { ...scope, form8949Box: undefined, accountLast4: "5678", proceeds: "200.40", basis: "130" },
          ];
      for (const rounded of [false, true]) {
        const aggregate = {
          ...scope,
          accountLast4: flip ? "1234" : undefined,
          form8949Box: flip ? undefined : "A",
          covered: flip ? undefined : true,
          proceeds: rounded ? "300" : "300.40",
          basis: "210",
          wholeDollar: rounded,
        };
        const distinct = { ...scope, form8949Box: "D", term: "long", proceeds: "300.40", basis: "210", accountLast4: "9999" };
        for (const rows of [
          [aggregate, ...children, distinct],
          [...children, aggregate, distinct],
        ]) {
          const result = await submit(rows.map((row, index) => ({ documentId: "one", pageNumber: index + 1, form1099BSummaries: [row] })));
          expect(result.needs_review).toEqual([]);
          expect(result.draft.capitalLots.map((lot: { proceedsCents: number }) => lot.proceedsCents)).toEqual([10000, 20040, 30040]);
          expect(result.draft.capitalLots.slice(0, 2).map((lot: { accountId: string }) => lot.accountId)).toEqual(
            flip ? ["****1234", "****1234"] : ["****1234", "****5678"],
          );
          expect(result.draft.capitalLots.slice(0, 2).map((lot: { covered: boolean }) => lot.covered)).toEqual(
            flip ? [true, false] : [true, true],
          );
          if (rounded)
            expect(result.warnings).toContainEqual(
              expect.objectContaining({ code: "crossfoot_rounding", pageNumber: rows.indexOf(aggregate) + 1 }),
            );
        }
      }
    }
  });

  it("does not allocate a recap when multiple complementary account assignments fit", async () => {
    const rows = [
      { ...scope, form8949Box: undefined, covered: undefined, proceeds: "300", basis: "210" },
      { ...scope, form8949Box: undefined, covered: undefined, accountLast4: "5678", proceeds: "300", basis: "210" },
      { ...scope, accountLast4: undefined, proceeds: "100", basis: "80" },
      { ...scope, accountLast4: undefined, form8949Box: "B", covered: false, proceeds: "200", basis: "130" },
    ];
    const result = await submit(rows.map((row, index) => ({ documentId: "one", pageNumber: index + 1, form1099BSummaries: [row] })));
    expect(result.draft.capitalLots).toHaveLength(2);
    expect(result.draft.capitalLots.map((row: { accountId: string }) => row.accountId)).toEqual(["****1234", "****5678"]);
    expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([1, 2, 3, 4]);
  });

  it("uses attainable rounded-cent ranges and never allocates a rounding allowance to omitted wash", async () => {
    const rows = Array.from({ length: 100 }, () => ({ proceedsCents: 10000, basisCents: 8000 }));
    const wash = crossfootSales(
      { proceedsCents: 1000000, basisCents: 800000, washSaleCents: 5000, rowCount: 100, wholeDollar: true },
      rows,
    );
    expect(wash).toEqual({ issues: ["washSale"], rounding: [] });
    expect(crossfootSales({ proceedsCents: 10100, wholeDollar: true }, [{ proceedsCents: 10000 }]).issues).toEqual(["proceeds"]);
    expect(crossfootSales({ proceedsCents: -10100, wholeDollar: true }, [{ proceedsCents: -10000 }]).issues).toEqual(["proceeds"]);
    expect(crossfootSales({ proceedsCents: 10100, wholeDollar: true }, [{ proceedsCents: 10050 }]).rounding).toEqual(["proceeds"]);
    expect(crossfootSales({ proceedsCents: 10000, wholeDollar: true }, [{ proceedsCents: 10050 }]).issues).toEqual(["proceeds"]);
    expect(crossfootSales({ proceedsCents: 19900, wholeDollar: true }, rows.slice(0, 2))).toEqual({ issues: [], rounding: ["proceeds"] });
    expect(
      crossfootSales({ proceedsCents: 20000, wholeDollar: true }, [{ proceedsCents: 10000 }, { proceedsCents: 10040 }]).rounding,
    ).toEqual(["proceeds"]);
    const result = await submit([
      {
        documentId: "one",
        pageNumber: 2,
        form1099BSummaries: [{ ...scope, rowCount: 100, proceeds: "10000", basis: "8000", washSale: "50", wholeDollar: true }],
      },
      { documentId: "one", pageNumber: 3, capitalLots: rows.map(() => ({ ...scope, source: "1099-b", proceeds: "100", basis: "80" })) },
    ]);
    expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([2, 3]);
    expect(result.warnings.some((item: { code: string }) => item.code === "crossfoot_rounding")).toBe(false);
  });

  it("flags a nonvoid gain-only row alongside usable sales in both MCP extraction and the native PDF pipeline", async () => {
    const partial = { ...scope, form8949Box: "D", term: "long", gainLoss: "5000" };
    const valid = { ...scope, proceeds: "100", basis: "80", source: "1099-b" };
    for (const key of ["form1099BSummaries", "capitalLots"] as const) {
      const rows = key === "capitalLots" ? [valid, { ...partial, source: "1099-b" }] : [partial, { ...partial, voided: true }];
      const forms = { capitalLots: [valid], [key]: rows };
      const local = await submit([{ pageNumber: 7, ...forms }]);
      expect(local.draft.capitalLots).toHaveLength(1);
      expect(local.needs_review).toEqual([expect.objectContaining({ pageNumber: 7, code: "empty_read" })]);
      const { calls, result } = await runPdf([{ a: { ...envelope, ...forms } }]);
      expect(result.taxInput.capitalLots.filter((lot) => lot.proceedsCents === 10000)).toHaveLength(1);
      expect(result.taxInput.capitalLots.some((lot) => lot.proceedsCents === 500000)).toBe(false);
      expect(result.audit[0]?.needsHumanReview).toBe(true);
      expect(calls.some((call) => call.model === models.escalation && call.pageIndex === 0)).toBe(true);
    }
  });

  it("recognizes conserving N:M partitions without inventing an account-to-category allocation", async () => {
    for (const rounded of [false, true]) {
      const accounts = [
        { ...scope, accountLast4: "1111", covered: undefined, form8949Box: undefined, proceeds: rounded ? "300.40" : "300", basis: "240" },
        { ...scope, accountLast4: "2222", covered: undefined, form8949Box: undefined, proceeds: rounded ? "700.40" : "700", basis: "560" },
      ];
      const categories = [
        { ...scope, accountLast4: undefined, proceeds: "400", basis: "320", wholeDollar: rounded },
        {
          ...scope,
          accountLast4: undefined,
          form8949Box: "B",
          covered: false,
          proceeds: rounded ? "601" : "600",
          basis: "480",
          wholeDollar: rounded,
        },
      ];
      const independent = { ...scope, form8949Box: "D", term: "long", proceeds: "500", basis: "300" };
      for (const rows of [
        [...accounts, ...categories, independent],
        [...categories, ...accounts, independent],
      ]) {
        const result = await submit(rows.map((row, index) => ({ documentId: "one", pageNumber: index + 1, form1099BSummaries: [row] })));
        expect(result.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([1, 2, 3, 4]);
        expect(result.draft.capitalLots).toHaveLength(3);
        expect(
          result.draft.capitalLots
            .slice(0, 2)
            .map((lot: { proceedsCents: number; covered: boolean; accountId?: string }) => [lot.proceedsCents, lot.covered, lot.accountId]),
        ).toEqual([
          [40000, true, undefined],
          [rounded ? 60100 : 60000, false, undefined],
        ]);
      }
    }
  });

  it("treats a term-only recap as possible duplicate evidence against an opposite-term detail", async () => {
    const recap = { ...scope, form8949Box: undefined, covered: undefined, proceeds: "1000", basis: "600" };
    const detail = { ...scope, form8949Box: "D", term: "long", source: "1099-b", proceeds: "1000", basis: "600" };
    const rows = [
      { documentId: "one", pageNumber: 2, form1099BSummaries: [recap] },
      { documentId: "one", pageNumber: 3, capitalLots: [detail] },
    ];
    const ambiguous = await submit(rows);
    expect(ambiguous.draft.capitalLots).toHaveLength(1);
    expect(ambiguous.needs_review.map((item: { pageNumber: number }) => item.pageNumber)).toEqual([2, 3]);
    const independent = await submit([
      ...rows,
      {
        documentId: "one",
        pageNumber: 4,
        form1099BSummaries: [{ ...scope, form8949Box: "D", term: "long", proceeds: "1000", basis: "600" }],
      },
    ]);
    expect(independent.draft.capitalLots).toHaveLength(2);
    expect(independent.needs_review).toEqual([]);
  });

  it("validates a child count separately from the actual detail amounts for a boxless parent", async () => {
    const parent = { ...scope, form8949Box: undefined, proceeds: "1000.49", basis: "600", washSale: "2" };
    const documents = [
      { documentId: "one", pageNumber: 2, form1099BSummaries: [parent] },
      { documentId: "one", pageNumber: 3, form1099BSummaries: [{ ...scope, rowCount: 1 }] },
      { documentId: "one", pageNumber: 4, capitalLots: [{ ...scope, source: "1099-b", proceeds: "1000.49", basis: "600", washSale: "2" }] },
    ];
    const result = await submit(documents);
    expect(result.needs_review).toEqual([]);
    expect(result.draft.capitalLots).toHaveLength(1);
    const incomplete = await submit(documents.slice(0, 2));
    expect(incomplete.needs_review).toContainEqual(expect.objectContaining({ pageNumber: 2, code: "box_total_mismatch" }));
  });
});
