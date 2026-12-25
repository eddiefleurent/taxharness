import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { mergePriorReturnSummaries } from "../../src/pipeline/prior-return.js";
import { INGEST_MAX_PAGES } from "../../src/security/pdf-preflight.js";
import {
  MAX_TRIAGE_IMAGE_BYTES,
  parseIngestForm,
  parseTriageImages,
  renderPageImageFromTriageImages,
} from "../../src/server/ingest/ingest-form.js";
import { triageImageFieldName } from "../../src/ui/upload/client-pdf-triage-images.js";
import { patchAwareContent } from "../helpers/native-patch-stub.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { detail, envelope, interest, read, summary } from "../helpers/properties-native-pdf-ingest-helpers.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

describe("Native PDF tax document extraction", () => {
  it("property: multi-page prior-year summaries fill missing fields and take carryforward maxima", async () => {
    const formatCents = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
    await runAsyncProperty({
      name: "multi-page prior return merge",
      runs: 6,
      baseSeed: 0x77c11,
      generate: (rng) => ({
        agiB: rng.int(1, 99_999_99),
        totalTaxA: rng.int(1, 9_999_99),
        shortA: rng.int(0, 999_999),
        longA: rng.int(0, 999_999),
        longB: rng.int(0, 999_999),
        qbiB: rng.int(0, 999_999),
        charitableA: rng.int(0, 999_999),
        charitableB: rng.int(0, 999_999),
        dependentB: rng.int(0, 5),
      }),
      check: async (input) => {
        const pageA = {
          ...envelope,
          pageKind: "prior_year_return",
          taxYear: 2024,
          priorYearForm1040: {
            variant: "1040",
            totalTax: formatCents(input.totalTaxA),
            shortTermLossCarryforward: formatCents(input.shortA),
            longTermLossCarryforward: formatCents(input.longA),
            charitableCarryover: formatCents(input.charitableA),
            detectedPayers: ["Bank A"],
          },
        };
        const pageB = {
          ...envelope,
          pageKind: "prior_year_return",
          taxYear: 2024,
          priorYearForm1040: {
            variant: "1040",
            filingStatus: "single",
            dependentCount: input.dependentB,
            adjustedGrossIncome: formatCents(input.agiB),
            longTermLossCarryforward: formatCents(input.longB),
            qbiLossCarryforward: formatCents(input.qbiB),
            charitableCarryover: formatCents(input.charitableB),
            detectedPayers: ["Bank B"],
            hadBrokerage: true,
          },
        };
        const { result } = await runPdf([{ a: pageA }, { a: pageB }]);
        const prior = result.priorReturnSummary;
        expect(prior).toMatchObject({
          priorTaxYear: 2024,
          filingStatus: "single",
          dependentCount: input.dependentB,
          agiCents: input.agiB,
          totalTaxCents: input.totalTaxA,
          shortTermLossCarryforwardCents: input.shortA,
          longTermLossCarryforwardCents: Math.max(input.longA, input.longB),
          qbiLossCarryforwardCents: input.qbiB,
          charitableCarryoverCents: Math.max(input.charitableA, input.charitableB),
          hadBrokerage: true,
        });
        expect(prior?.detectedPayers).toEqual(expect.arrayContaining(["Bank A", "Bank B"]));
        expect(result.audit.filter((entry) => entry.skipReason === "prior_year_1040")).toHaveLength(2);
      },
    });
  });

  it("property: yearless page 2 inherits document prior tax year and merges total tax and carryforwards", async () => {
    const formatCents = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
    await runAsyncProperty({
      name: "yearless page 2 prior return inheritance",
      runs: 6,
      baseSeed: 0x77c22,
      generate: (rng) => ({
        agi: rng.int(100_000, 99_999_99),
        totalTax: rng.int(10_000, 9_999_99),
        shortTerm: rng.int(1, 999_999),
        longTerm: rng.int(1, 999_999),
        qbi: rng.int(1, 999_999),
        charitable: rng.int(1, 999_999),
        dependents: rng.int(0, 4),
      }),
      check: async (input) => {
        const page1 = {
          ...envelope,
          pageKind: "prior_year_return",
          taxYear: 2024,
          priorYearForm1040: {
            variant: "1040",
            filingStatus: "mfj",
            dependentCount: input.dependents,
            adjustedGrossIncome: formatCents(input.agi),
            detectedPayers: ["Bank One"],
          },
        };
        const page2 = {
          ...envelope,
          pageKind: "prior_year_return",
          taxYear: null,
          priorYearForm1040: {
            variant: "1040",
            totalTax: formatCents(input.totalTax),
            shortTermLossCarryforward: formatCents(input.shortTerm),
            longTermLossCarryforward: formatCents(input.longTerm),
            qbiLossCarryforward: formatCents(input.qbi),
            charitableCarryover: formatCents(input.charitable),
            detectedPayers: ["Broker Two"],
            hadBrokerage: true,
          },
        };
        const { result } = await runPdf([{ a: page1 }, { a: page2 }]);
        expect(result.priorReturnSummary).toMatchObject({
          source: "native_pdf",
          priorTaxYear: 2024,
          filingStatus: "mfj",
          dependentCount: input.dependents,
          agiCents: input.agi,
          totalTaxCents: input.totalTax,
          shortTermLossCarryforwardCents: input.shortTerm,
          longTermLossCarryforwardCents: input.longTerm,
          qbiLossCarryforwardCents: input.qbi,
          charitableCarryoverCents: input.charitable,
          hadBrokerage: true,
        });
        expect(result.priorReturnSummary?.detectedPayers).toEqual(expect.arrayContaining(["Bank One", "Broker Two"]));
        expect(result.taxInput).toMatchObject({
          priorShortTermLossCarryforwardCents: input.shortTerm,
          priorLongTermLossCarryforwardCents: input.longTerm,
          priorQbiLossCarryforwardCents: input.qbi,
          form2210: { priorYearAgiCents: input.agi, priorYearTaxCents: input.totalTax },
        });
        expect(result.audit).toMatchObject([
          { skipReason: "prior_year_1040", outcome: "nothing_to_import", needsHumanReview: false },
          { skipReason: "prior_year_1040", outcome: "nothing_to_import", needsHumanReview: false },
        ]);
        expect(result.importWarnings.filter((w) => w.filename !== "sales.csv")).toEqual([]);
      },
    });
  });

  it("property: mergePriorReturnSummaries merges yearless summaries while scoping different explicit years out", () => {
    const base = {
      source: "native_pdf" as const,
      shortTermLossCarryforwardCents: 0,
      longTermLossCarryforwardCents: 0,
      qbiLossCarryforwardCents: 0,
      charitableCarryoverCents: 0,
      detectedPayers: [] as string[],
      hadBrokerage: false,
      hadBankInterest: false,
      hadSideGig: false,
      hadRetirement: false,
    };
    runProperty({
      name: "mergePriorReturnSummaries yearless merge and explicit year isolation",
      runs: 40,
      baseSeed: 0x88d33,
      generate: (rng) => ({
        agi2024: rng.int(100_000, 9_999_999),
        taxYearless: rng.int(10_000, 999_999),
        stYearless: rng.int(1, 500_000),
        ltYearless: rng.int(1, 500_000),
        qbiYearless: rng.int(1, 500_000),
        charityYearless: rng.int(1, 500_000),
        olderTax: rng.int(10_000, 999_999),
        olderCarry: rng.int(600_000, 999_999),
      }),
      check: (v) => {
        const dated2024 = { ...base, priorTaxYear: 2024, filingStatus: "mfj" as const, agiCents: v.agi2024, detectedPayers: ["Payer A"] };
        const yearless = {
          ...base,
          totalTaxCents: v.taxYearless,
          shortTermLossCarryforwardCents: v.stYearless,
          longTermLossCarryforwardCents: v.ltYearless,
          qbiLossCarryforwardCents: v.qbiYearless,
          charitableCarryoverCents: v.charityYearless,
          detectedPayers: ["Payer B"],
          hadBrokerage: true,
        };
        const older2023 = {
          ...base,
          priorTaxYear: 2023,
          agiCents: v.agi2024 + 50_000,
          totalTaxCents: v.olderTax,
          shortTermLossCarryforwardCents: v.olderCarry,
          longTermLossCarryforwardCents: v.olderCarry,
          qbiLossCarryforwardCents: v.olderCarry,
          charitableCarryoverCents: v.olderCarry,
        };
        const merged = mergePriorReturnSummaries([yearless, older2023, dated2024]);
        expect(merged?.summary).toMatchObject({
          priorTaxYear: 2024,
          filingStatus: "mfj",
          agiCents: v.agi2024,
          totalTaxCents: v.taxYearless,
          shortTermLossCarryforwardCents: v.stYearless,
          longTermLossCarryforwardCents: v.ltYearless,
          qbiLossCarryforwardCents: v.qbiYearless,
          charitableCarryoverCents: v.charityYearless,
          hadBrokerage: true,
        });
        expect(merged?.conflicts).toEqual([]);

        const allYearless = mergePriorReturnSummaries([
          { ...base, filingStatus: "single" as const, agiCents: v.agi2024, shortTermLossCarryforwardCents: v.stYearless },
          yearless,
        ]);
        expect(allYearless?.summary.priorTaxYear).toBeUndefined();
        expect(allYearless?.summary).toMatchObject({
          filingStatus: "single",
          agiCents: v.agi2024,
          totalTaxCents: v.taxYearless,
          shortTermLossCarryforwardCents: v.stYearless,
          longTermLossCarryforwardCents: v.ltYearless,
          qbiLossCarryforwardCents: v.qbiYearless,
          charitableCarryoverCents: v.charityYearless,
        });
        expect(allYearless?.conflicts).toEqual([]);
      },
    });
  });

  it("property: same-year prior-1040 pages with conflicting carryforwards/AGI emit an importWarning naming the fields", async () => {
    const formatCents = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
    await runAsyncProperty({
      name: "prior-year multi-page conflict warning",
      runs: 4,
      baseSeed: 0x519a7,
      generate: (rng) => ({
        longA: rng.int(1, 999_999),
        longDelta: rng.int(1, 999_999),
        agiA: rng.int(1, 99_999_99),
        agiDelta: rng.int(1, 99_999_99),
        shortB: rng.int(1, 999_999),
      }),
      check: async ({ longA, longDelta, agiA, agiDelta, shortB }) => {
        const page = (longCents: number, agiCents: number, shortCents: number) => ({
          ...envelope,
          pageKind: "prior_year_return",
          taxYear: 2024,
          priorYearForm1040: {
            variant: "1040",
            adjustedGrossIncome: formatCents(agiCents),
            longTermLossCarryforward: formatCents(longCents),
            shortTermLossCarryforward: formatCents(shortCents),
          },
        });
        const { result } = await runPdf([{ a: page(longA, agiA, 0) }, { a: page(longA + longDelta, agiA + agiDelta, shortB) }]);
        const warning = result.importWarnings.find((w) => w.message.includes("Conflicting prior-year Form 1040"));
        expect(warning?.message).toContain("longTermLossCarryforwardCents");
        expect(warning?.message).toContain("agiCents");
        expect(warning?.message).toContain("2024");
        expect(warning?.message).toContain("Review before filing");
        expect(result.priorReturnSummary?.longTermLossCarryforwardCents).toBe(longA + longDelta);
        expect(result.priorReturnSummary?.shortTermLossCarryforwardCents).toBe(shortB);
      },
    });
  });

  it("property: a two-year-back prior-year 1040 surfaces a summary but is not applied to the filing-year input", async () => {
    const formatCents = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
    await runAsyncProperty({
      name: "two-year-back prior-year 1040",
      runs: 6,
      baseSeed: 0x20235,
      generate: (rng) => ({ agiCents: rng.int(1, 99_999_99), totalTaxCents: rng.int(1, 9_999_99), longTermCents: rng.int(1, 999_999) }),
      check: async ({ agiCents, totalTaxCents, longTermCents }) => {
        const page = {
          ...envelope,
          pageKind: "prior_year_return",
          taxYear: 2023,
          priorYearForm1040: {
            variant: "1040",
            filingStatus: "mfj",
            dependentCount: 2,
            adjustedGrossIncome: formatCents(agiCents),
            totalTax: formatCents(totalTaxCents),
            longTermLossCarryforward: `(${formatCents(longTermCents)})`,
          },
        };
        const { result } = await runPdf([{ a: page }]);
        expect(result.priorReturnSummary).toMatchObject({
          source: "native_pdf",
          priorTaxYear: 2023,
          agiCents,
          totalTaxCents,
          longTermLossCarryforwardCents: longTermCents,
        });
        expect(result.audit[0]).toMatchObject({ skipReason: "prior_year_1040", outcome: "nothing_to_import", recordsExtracted: 0 });
        expect(result.taxInput.priorLongTermLossCarryforwardCents).toBe(0);
        expect(result.taxInput.form2210).toBeUndefined();
      },
    });
  });

  it("collapses a partial composite-statement 1099-INT/DIV read into the richer read of the same account", async () => {
    const full = { ...interest, box3UsTreasuryInterest: "3.00" };
    const { result } = await runPdf([
      { a: { ...envelope, form1099Ints: [{ ...interest, box2EarlyWithdrawalPenalty: "0.00" }] } },
      { a: { ...envelope, form1099Ints: [full] } },
      { a: { ...envelope, form1099Ints: [{ payerOrEmployerName: "Other Bank", box1Interest: "99.00" }] } },
      {
        a: {
          ...envelope,
          form1099Ints: [
            { payerOrEmployerName: "Unknown payer", accountLast4: "4321", box1Interest: "12.50", box3UsTreasuryInterest: "3.00" },
          ],
        },
      },
      { a: { ...envelope, form1099Ints: [{ ...interest, accountLast4: "8765", box1Interest: "12.50" }] } },
      { a: { ...envelope, form1099Ints: [{ ...interest, accountLast4: "8765", box1Interest: "12.50", box4FedWithheld: "1.00" }] } },
      {
        a: {
          ...envelope,
          form1099Divs: [{ payerOrEmployerName: "Synthetic Fund", accountLast4: "1111", box1aOrdinaryDividends: "20.00" }],
        },
      },
      {
        a: {
          ...envelope,
          form1099Divs: [
            {
              payerOrEmployerName: "Synthetic Fund",
              accountLast4: "1111",
              box1aOrdinaryDividends: "20.00",
              box2aCapitalGainDistributions: "5.00",
            },
          ],
        },
      },
    ]);
    const ints = result.taxInput.form1099Ints.map((r) => [
      r.payer,
      r.box1InterestCents,
      r.box3UsTreasuryInterestCents,
      r.box4FedWithheldCents,
    ]);
    expect(ints).toHaveLength(3);
    expect(ints).toContainEqual(["Synthetic Bank", 1250, 300, 0]);
    expect(ints).toContainEqual(["Synthetic Bank", 1250, 0, 100]);
    expect(ints).toContainEqual(["Other Bank", 9900, 0, 0]);
    expect(result.taxInput.form1099Divs).toHaveLength(1);
    expect(result.taxInput.form1099Divs[0]).toMatchObject({ box1aOrdinaryDividendsCents: 2000, box2aCapitalGainDistCents: 500 });
  });

  it("never merges 1099-INT reads with conflicting known accounts or conflicting nonzero boxes", async () => {
    const { result } = await runPdf([
      { a: read },
      { a: { ...envelope, form1099Ints: [{ ...interest, accountLast4: "9999" }] } },
      { a: { ...envelope, form1099Ints: [{ ...interest, box3UsTreasuryInterest: "3.00" }] } },
      { a: { ...envelope, form1099Ints: [{ ...interest, box3UsTreasuryInterest: "4.00" }] } },
    ]);
    expect(result.taxInput.form1099Ints.map((r) => [r.box3UsTreasuryInterestCents])).toHaveLength(3);
  });

  it("keeps each distinct W-2 Box 12 code once across the four copies of a W-2 on a page", async () => {
    const box12 = [
      { code: "D", amount: "1500.00" },
      { code: "DD", amount: "9000.00" },
      { code: "C", amount: "40.00" },
    ];
    const copy = (copyLabel: string) => ({
      payerOrEmployerName: "Synthetic Employer",
      employeeName: "Synthetic Employee",
      copyLabel,
      box1Wages: "5150.94",
      box12,
    });
    const { result } = await runPdf([
      { a: { ...envelope, w2s: ["Copy B", "Copy C", "Copy 2", "Copy 2"].map(copy) } },
      { a: { ...envelope, w2s: [copy("Copy B")] } },
    ]);
    expect(result.taxInput.w2s).toHaveLength(1);
    expect(result.taxInput.w2s[0]?.box12?.map((e) => e.code)).toEqual(["D", "DD", "C"]);
  });

  it("backfills a leading empty-payer summary from the next payer in a multi-payer PDF", async () => {
    const { result } = await runPdf([
      { a: { ...envelope, form1099BSummaries: [{ ...summary, term: "long", proceeds: "111", basis: "10" }] } },
      { a: { ...envelope, capitalLots: [{ ...detail, payerOrEmployerName: "Broker B", proceeds: "222", basis: "20" }] } },
      { a: { ...envelope, capitalLots: [{ ...detail, payerOrEmployerName: "Broker C", proceeds: "333", basis: "30" }] } },
    ]);
    const native = result.taxInput.capitalLots.filter((lot) => lot.id.startsWith("native-sale-"));
    expect(native.find((lot) => lot.proceedsCents === 11100)).toMatchObject({ broker: "Broker B" });
    expect(native).toMatchObject([
      { broker: "Broker B", proceedsCents: 11100 },
      { broker: "Broker B", proceedsCents: 22200 },
      { broker: "Broker C", proceedsCents: 33300 },
    ]);
  });

  it("prefers a same-page detail payer for a summary over the previous page's payer", async () => {
    const { result } = await runPdf([
      { a: { ...envelope, capitalLots: [{ ...detail, payerOrEmployerName: "Broker A", proceeds: "100", basis: "10" }] } },
      {
        a: {
          ...envelope,
          form1099BSummaries: [{ ...summary, term: "long", proceeds: "999", basis: "99" }],
          capitalLots: [{ ...detail, payerOrEmployerName: "Broker B", proceeds: "222", basis: "20" }],
        },
      },
    ]);
    const native = result.taxInput.capitalLots.filter((lot) => lot.id.startsWith("native-sale-"));
    expect(native.find((lot) => lot.proceedsCents === 99900)).toMatchObject({ broker: "Broker B" });
  });

  it.each([
    ["summary only", [[{ ...envelope, form1099BSummaries: [summary] }]], ["Unknown broker", 10000, 7500, 1]],
    [
      "detail only",
      [[{ ...envelope, capitalLots: [{ ...detail, payerOrEmployerName: "Synthetic Broker" }] }]],
      ["Synthetic Broker", 10000, 7500, 1],
    ],
    [
      "inherited leading summary",
      [
        [{ ...envelope, form1099BSummaries: [summary] }],
        [{ ...envelope, capitalLots: [{ ...detail, payerOrEmployerName: "Synthetic Broker", covered: false }] }],
      ],
      ["Synthetic Broker", 10000, 7500, 2],
    ],
    [
      "triplicated grand total",
      [
        [
          {
            ...envelope,
            form1099BSummaries: [
              { ...summary, term: "unknown", covered: null },
              { ...summary, covered: null },
              { ...summary, payerOrEmployerName: "Synthetic Broker" },
            ],
          },
        ],
      ],
      ["Synthetic Broker", 10000, 7500, 1],
    ],
  ] as const)("reconciles broker sales for %s", async (_label, packets, [broker, proceedsCents, costBasisCents, physicalPage]) => {
    const { result } = await runPdf(packets.map(([a]) => ({ a })));
    const native = result.taxInput.capitalLots.filter((lot) => lot.id.startsWith("native-sale-"));
    expect(native).toMatchObject([{ broker, proceedsCents, costBasisCents }]);
    expect(result.recordSources.capitalLots[1]).toEqual({ uploadIndex: 0, physicalPage, format: "ai-pdf" });
  });

  function bytesOf(values: readonly number[]): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(values.length);
    values.forEach((value, index) => {
      bytes[index] = value;
    });
    return bytes;
  }

  function jpegTagged(pageIndex: number): Uint8Array<ArrayBuffer> {
    return bytesOf([0xff, 0xd8, 0xff, 0xe0, 0x30 + pageIndex, 0xff, 0xd9]);
  }

  async function twoPagePdfBytes(): Promise<Uint8Array<ArrayBuffer>> {
    const pdf = await PDFDocument.create();
    pdf.addPage([400, 600]);
    pdf.addPage([401, 600]);
    const saved = await pdf.save();
    const bytes = new Uint8Array(saved.length);
    bytes.set(saved);
    return bytes;
  }

  it("parses multipart triage JPEGs strictly and fails open on invalid or oversized images", async () => {
    const form = new FormData();
    form.set("taxYear", "2025");
    const pdfFile = new File([await twoPagePdfBytes()], "synthetic.pdf", { type: "application/pdf" });
    form.append("files", pdfFile);
    form.append(triageImageFieldName(0, 1), new File([jpegTagged(0)], "page-1.jpg", { type: "image/jpeg" }));
    form.append(triageImageFieldName(0, 2), new File([bytesOf([0x89, 0x50, 0x4e, 0x47])], "page-2.jpg", { type: "image/jpeg" }));
    const oversized = new Uint8Array(MAX_TRIAGE_IMAGE_BYTES + 1);
    oversized.set([0xff, 0xd8, 0xff, 0xe0]);
    form.append(triageImageFieldName(0, 3), new File([oversized], "page-3.jpg", { type: "image/jpeg" }));
    form.append(triageImageFieldName(9, 1), new File([jpegTagged(0)], "page-1.jpg", { type: "image/jpeg" }));
    form.append(
      triageImageFieldName(0, INGEST_MAX_PAGES + 1),
      new File([jpegTagged(0)], `page-${INGEST_MAX_PAGES + 1}.jpg`, { type: "image/jpeg" }),
    );
    form.append(triageImageFieldName(0, 0), new File([jpegTagged(0)], "page-0.jpg", { type: "image/jpeg" }));

    const byFile = await parseTriageImages(form, [pdfFile]);
    expect([...(byFile.get(0)?.keys() ?? [])]).toEqual([0]);
    expect(Array.from(atob(byFile.get(0)!.get(0)!), (ch) => ch.charCodeAt(0))).toEqual([...jpegTagged(0)]);

    const parsed = await parseIngestForm(form);
    if (parsed instanceof Response) throw new Error(await parsed.text());
    const uploadIndex = parsed.docs[0]?.uploadIndex;
    if (uploadIndex === undefined) throw new Error("expected uploadIndex");
    const renderPageImage = renderPageImageFromTriageImages(parsed.triageImages);
    await expect(renderPageImage(uploadIndex, 0)).resolves.toBe(byFile.get(0)?.get(0));
    await expect(renderPageImage(uploadIndex, 1)).resolves.toBeNull();
    await expect(renderPageImage(uploadIndex, 2)).resolves.toBeNull();
    await expect(renderPageImage(99, 0)).resolves.toBeNull();
  });

  it.each([
    [
      "1099-b",
      { ...detail, payerOrEmployerName: "Synthetic Broker", description: "10 SH ACME", dateAcquired: "2024-01-10", dateSold: "2025-02-15" },
    ],
    [
      "crypto",
      {
        ...detail,
        source: "crypto",
        payerOrEmployerName: "Synthetic Exchange",
        description: "0.5 BTC",
        dateAcquired: "2024-01-10",
        dateSold: "2025-02-15",
      },
    ],
  ] as const)("keeps identical %s lots across two native PDF documents and emits an overlap warning", async (source, lotRow) => {
    const singlePagePdf = async (width: number) => {
      const pdf = await PDFDocument.create();
      pdf.addPage([width, 600]);
      return pdf.save();
    };
    const [pdfA, pdfB] = await Promise.all([singlePagePdf(400), singlePagePdf(401)]);
    const pagePayload = { ...envelope, capitalLots: [lotRow] };
    const fetchImpl: typeof fetch = async (_url, options) => {
      const body = JSON.parse(String(options?.body));
      const content = patchAwareContent(body.messages[1].content[0].text, pagePayload);
      return Response.json({ choices: [{ message: { content } }], usage: { cost: 0.002 } });
    };
    const config = { apiKey: "stub", fetchImpl };
    const result = await ingestDocuments(
      [
        { filename: "broker-a.pdf", mimeType: "application/pdf", content: pdfA, uploadIndex: 0 },
        { filename: "broker-b.pdf", mimeType: "application/pdf", content: pdfB, uploadIndex: 1 },
      ],
      "synthetic-cross-doc-lots",
      2025,
      { decisionsConfig: config, extractorConfig: config, concurrency: 2 },
    );
    expect(result.taxInput.capitalLots).toHaveLength(2);
    expect(result.taxInput.capitalLots.map((lot) => [lot.source, lot.proceedsCents, lot.costBasisCents])).toEqual([
      [source, 10000, 7500],
      [source, 10000, 7500],
    ]);
    expect(result.duplicatesDropped).toBe(0);
    expect(result.importWarnings.some((w) => w.message.includes("Possible PDF sales overlap"))).toBe(true);
  });
});
