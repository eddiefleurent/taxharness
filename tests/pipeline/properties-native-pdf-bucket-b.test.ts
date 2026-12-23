import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents, sanitizeSchemaIssues } from "../../src/ai/index.js";
import { buildNativeExtractorRequestBody } from "../../src/ai/native-pdf/native-pdf.js";
import { diffNativePages } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { retryCorrectionPrompt } from "../../src/ai/native-pdf/native-pdf-transport.js";
import {
  dedupeExtractedRecords,
  form1099DivDedupKey,
  form1099GDedupKey,
  form1099IntDedupKey,
  w2DedupKey,
} from "../../src/pipeline/dedupe.js";
import { nativePageRecords, reconcileNativePdfDocuments } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { ownerForRecipient } from "../../src/pipeline/owner.js";
import type { PageStageResult } from "../../src/pipeline/types.js";
import { parse1040Names } from "../helpers/parse-1040-names.js";

type Row = Record<string, unknown>;

function recordsFor(wire: Row, hints?: { primaryNames?: string[]; spouseNames?: string[] }) {
  const parsed = NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...wire });
  const { page } = normalizePageToCents(parsed);
  return nativePageRecords(page, "native-0-0", hints);
}

function onlyBatch(batches: ReturnType<typeof recordsFor>, kind: string) {
  const batch = batches.find((candidate) => candidate.kind === kind);
  expect(batch?.kind).toBe(kind);
  return batch!.records as Array<Record<string, unknown>>;
}

const w2Wire = (extra: Row = {}): Row => ({
  payerOrEmployerName: "Employer",
  employeeName: "Madison M Gray",
  box1Wages: "50000.00",
  box2FedWithheld: "4000.00",
  ...extra,
});

describe("Bucket B2 native PDF", () => {
  it("accepts descriptive Box 12 codes without rejecting the page", () => {
    const parsed = NativePageExtractionSchema.parse({
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      w2s: [
        w2Wire({
          box12: [
            { code: "CASDI", amount: "10.00" },
            { code: "SDI", amount: "20.00" },
            { code: "VP", amount: "30.00" },
          ],
        }),
      ],
    });
    const { page } = normalizePageToCents(parsed);
    expect(page.w2s?.[0]?.box12?.map((entry) => entry.code)).toEqual(["CASDI", "SDI", "VP"]);
    const [record] = onlyBatch(recordsFor({ w2s: parsed.w2s }), "w2");
    expect(record?.box12).toEqual([
      { code: "CASDI", amountCents: 1000 },
      { code: "SDI", amountCents: 2000 },
      { code: "VP", amountCents: 3000 },
    ]);
  });

  it("wires Box 19 NYC and Yonkers and sums only explicit NY Box 14 pretax codes", () => {
    const wire = w2Wire({
      locals: [
        { box19LocalWithheld: "100.00", box20LocalityName: "New_York_City" },
        { box19LocalWithheld: "50.00", box20LocalityName: "NYC" },
        { box19LocalWithheld: "25.00", box20LocalityName: "Yonkers" },
      ],
      box14Items: [
        { code: "414HSUB", amount: "200.00" },
        { code: "IRC125", amount: "300.00" },
        { code: "NYC_125_TAXABLE", amount: "10.00" },
        { code: "OTHER", amount: "999.00" },
      ],
    });
    const [record] = onlyBatch(recordsFor({ w2s: [wire] }), "w2");
    expect(record?.box19NycWithheldCents).toBe(15000);
    expect(record?.box19YonkersWithheldCents).toBe(2500);
    expect(record?.box14NyPretaxCents).toBe(21000);
    expect(record?.box14Items).toHaveLength(4);
    const changed = onlyBatch(
      recordsFor({ w2s: [w2Wire({ locals: [{ box19LocalWithheld: "100.00", box20LocalityName: "New York City" }] })] }),
      "w2",
    )[0];
    expect(w2DedupKey(record as never)).not.toBe(w2DedupKey(changed as never));
    const deduped = dedupeExtractedRecords({
      w2s: [record as never, { ...record, id: "copy" } as never],
      form1099Ints: [],
      form1099Divs: [],
    });
    expect(deduped.w2s).toHaveLength(1);
    expect(deduped.duplicatesDropped).toBe(1);
  });

  it("does not add generic Section 125 Box 14 to NY pretax and warns, while explicit NY codes still populate it", () => {
    for (const code of ["IRC125", "125"]) {
      const parsed = NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        w2s: [w2Wire({ box14Items: [{ code, amount: "300.00" }] })],
      });
      const [generic] = onlyBatch(recordsFor({ w2s: parsed.w2s }), "w2");
      expect(generic?.box14NyPretaxCents ?? 0).toBe(0);
      const page = normalizePageToCents(parsed).page;
      const result = {
        nativePage: page,
        importWarnings: [],
        unsupportedForms: [],
        pagesNeedingReview: 0,
        audit: { needsHumanReview: false, outcome: "unresolved" },
      } as unknown as PageStageResult;
      reconcileNativePdfDocuments(
        [{ filename: "x.pdf", documentIndex: 0, pageIndex: 0, page: "", isPdf: true }],
        [result],
        undefined,
        "mfj",
      );
      expect(result.importWarnings.some((w) => w.message.includes("generic Section 125"))).toBe(true);
      expect(result.importWarnings.some((w) => w.message.includes("NYC flexible benefits program"))).toBe(true);
    }
    for (const [code, cents] of [
      ["414HSUB", 20000],
      ["IRC125S", 15000],
      ["NYC_125_TAXABLE", 1000],
      ["414(H)", 5000],
    ] as const) {
      const [explicit] = onlyBatch(recordsFor({ w2s: [w2Wire({ box14Items: [{ code, amount: (cents / 100).toFixed(2) }] })] }), "w2");
      expect(explicit?.box14NyPretaxCents).toBe(cents);
    }
  });

  it("carries INT Box 17 and DIV Box 16 state withholding into records and dedupe keys", () => {
    const intWire: Row = { payerOrEmployerName: "Bank", box1Interest: "100.00", states: [{ state: "NY", stateTaxWithheld: "5.00" }] };
    const divWire: Row = {
      payerOrEmployerName: "Broker",
      box1aOrdinaryDividends: "100.00",
      states: [{ state: "CA", stateTaxWithheld: "7.00" }],
    };
    const [intRecord] = onlyBatch(recordsFor({ form1099Ints: [intWire] }), "1099_int");
    const [divRecord] = onlyBatch(recordsFor({ form1099Divs: [divWire] }), "1099_div");
    expect(intRecord).toMatchObject({ state: "NY", box17StateWithholdingCents: 500 });
    expect(divRecord).toMatchObject({ state: "CA", box16StateWithholdingCents: 700 });
    expect(form1099IntDedupKey(intRecord as never)).not.toBe(form1099IntDedupKey({ ...intRecord, state: "CA" } as never));
    expect(form1099DivDedupKey(divRecord as never)).not.toBe(
      form1099DivDedupKey({ ...divRecord, box16StateWithholdingCents: 701 } as never),
    );
  });

  it("maps 1099-G, 1099-K, W-2G, and 1098-E through schema, money, records, and dedupe", () => {
    const batches = recordsFor({
      form1099Gs: [
        {
          payerOrEmployerName: "State Agency",
          box1Unemployment: "1000.00",
          box4FedWithheld: "50.00",
          states: [{ state: "NY", stateTaxWithheld: "25.00" }],
        },
      ],
      form1099Ks: [
        {
          payerOrEmployerName: "Marketplace",
          box1aGrossAmount: "2000.00",
          box4FedWithheld: "60.00",
          box8StateWithheld: "30.00",
          state: "CA",
        },
      ],
      formW2Gs: [
        { payerOrEmployerName: "Casino", box1GrossWinnings: "500.00", box4FedWithheld: "125.00", box15StateWithheld: "20.00", state: "GA" },
      ],
      form1098Es: [{ payerOrEmployerName: "Lender", box1StudentLoanInterest: "300.00" }],
    });
    const [g] = onlyBatch(batches, "1099_g");
    const [k] = onlyBatch(batches, "1099_k");
    const [w2g] = onlyBatch(batches, "w2_g");
    const [e] = onlyBatch(batches, "form_1098e");
    expect(g).toMatchObject({
      payerName: "State Agency",
      box1UnemploymentCents: 100000,
      box4FederalWithholdingCents: 5000,
      box11StateWithholdingCents: 2500,
      state: "NY",
    });
    expect(k).toMatchObject({ payerName: "Marketplace", box1aGrossAmountCents: 200000, box8StateWithholdingCents: 3000, state: "CA" });
    expect(w2g).toMatchObject({ box1GrossWinningsCents: 50000, box15StateWithholdingCents: 2000, state: "GA" });
    expect(e).toMatchObject({ lenderName: "Lender", box1StudentLoanInterestCents: 30000 });
    const deduped = dedupeExtractedRecords({
      w2s: [],
      form1099Ints: [],
      form1099Divs: [],
      form1099Gs: [g as never, { ...g, id: "copy-g" } as never],
      form1099Ks: [k as never],
      formW2Gs: [w2g as never],
      form1098Es: [e as never],
    });
    expect(deduped.form1099Gs).toHaveLength(1);
    expect(deduped.form1099Ks).toHaveLength(1);
    expect(deduped.formW2Gs).toHaveLength(1);
    expect(deduped.form1098Es).toHaveLength(1);
    expect(deduped.duplicatesDropped).toBe(1);
  });

  it("matches owners tolerating middle initials and uses recipientName for spouse 1099s", () => {
    const hints = { primaryNames: ["Madison Gray"], spouseNames: ["Sam Rivera"] };
    expect(ownerForRecipient("Madison M Gray", hints, undefined)).toEqual({ owner: "primary", uncertain: false });
    expect(ownerForRecipient("Madison Gray", { primaryNames: ["Madison M Gray"] }, undefined)).toEqual({
      owner: "primary",
      uncertain: false,
    });
    expect(ownerForRecipient("Sam Q Rivera", hints, undefined)).toEqual({ owner: "spouse", uncertain: false });
    const [w2] = onlyBatch(recordsFor({ w2s: [w2Wire()] }, hints), "w2");
    expect(w2?.owner).toBe("primary");
    expect(w2?.ownerUncertain).toBe(false);
    const [rRecord] = onlyBatch(
      recordsFor(
        {
          form1099Rs: [
            { payerOrEmployerName: "Fidelity", recipientName: "Sam Q Rivera", box1GrossDistribution: "700.00", box7DistributionCode: "7" },
          ],
        },
        hints,
      ),
      "1099_r",
    );
    expect(rRecord?.owner).toBe("spouse");
    const [necRecord] = onlyBatch(
      recordsFor({ form1099Necs: [{ payerOrEmployerName: "Client", recipientName: "SAM RIVERA", box1NonemployeeComp: "800.00" }] }, hints),
      "1099_nec",
    );
    expect(necRecord?.owner).toBe("spouse");
    const [miscRecord] = onlyBatch(
      recordsFor({ form1099Miscs: [{ payerOrEmployerName: "Studio", recipientName: "Madison Gray", box3OtherIncome: "900.00" }] }, hints),
      "1099_misc",
    );
    expect(miscRecord?.owner).toBe("primary");
  });

  it("parses primary and spouse names from 1040 text layouts", () => {
    const columns = parse1040Names(
      [
        "1 Your first name and middle initial Last name",
        "MADISON M GRAY",
        "2 Your spouse's first name and middle initial Last name",
        "SAM Q RIVERA",
      ].join("\n"),
    );
    expect(columns).toEqual({ primaryNames: ["Madison M Gray"], spouseNames: ["Sam Q Rivera"] });
    const splitColumns = parse1040Names(
      [
        "Your first name and middle initial",
        "Madison M",
        "Last name",
        "Gray",
        "Your spouse's first name and middle initial",
        "Sam",
        "Last name",
        "Rivera",
      ].join("\n"),
    );
    expect(splitColumns).toEqual({ primaryNames: ["Madison M Gray"], spouseNames: ["Sam Rivera"] });
  });
});

describe("1099-INT ownerHint and refund-only 1099-G extraction properties", () => {
  it("falls back to ownerHint for INT when recipientName is inconclusive", () => {
    const hints = { primaryNames: ["Madison Gray"], spouseNames: ["Sam Rivera"] };
    const [spouseInt] = onlyBatch(
      recordsFor(
        { form1099Ints: [{ payerOrEmployerName: "Bank", recipientName: "Unknown Person", ownerHint: "spouse", box1Interest: "10.00" }] },
        hints,
      ),
      "1099_int",
    );
    expect(spouseInt?.owner).toBe("spouse");
    const [jointInt] = onlyBatch(
      recordsFor({ form1099Ints: [{ payerOrEmployerName: "Bank", ownerHint: "joint", box1Interest: "10.00" }] }, hints),
      "1099_int",
    );
    expect(jointInt?.owner).toBe("joint");
  });

  it("preserves a refund-only 1099-G Box 2 and Box 3", () => {
    const [g] = onlyBatch(
      recordsFor({ form1099Gs: [{ payerOrEmployerName: "State Agency", box2StateLocalRefund: "800.00", box3RefundTaxYear: 2024 }] }),
      "1099_g",
    );
    expect(g).toMatchObject({ box2StateLocalRefundCents: 80000, box3RefundYear: 2024, box1UnemploymentCents: 0 });
  });

  it("keeps distinct refund-only 1099-Gs through the dedupe key", () => {
    const [g] = onlyBatch(
      recordsFor({ form1099Gs: [{ payerOrEmployerName: "State Agency", box2StateLocalRefund: "800.00", box3RefundTaxYear: 2024 }] }),
      "1099_g",
    );
    expect(form1099GDedupKey(g as never)).not.toBe(form1099GDedupKey({ ...g, box2StateLocalRefundCents: 90000 } as never));
    expect(form1099GDedupKey(g as never)).not.toBe(form1099GDedupKey({ ...g, box3RefundYear: 2023 } as never));
    const deduped = dedupeExtractedRecords({
      w2s: [],
      form1099Ints: [],
      form1099Divs: [],
      form1099Gs: [g as never, { ...g, id: "copy-g", box2StateLocalRefundCents: 900_00 } as never],
    });
    expect(deduped.form1099Gs).toHaveLength(2);
  });

  it("maps W-2G Box 2 date won and Box 5 transaction and requests them in both prompts", async () => {
    const { buildPatchJudgePrompt, NATIVE_PDF_EXTRACT_SYSTEM_PROMPT } = await import("../../src/ai/native-pdf/native-pdf-prompts.js");
    expect(NATIVE_PDF_EXTRACT_SYSTEM_PROMPT).toContain("box2DateWon");
    expect(NATIVE_PDF_EXTRACT_SYSTEM_PROMPT).toContain("box5Transaction");
    expect(NATIVE_PDF_EXTRACT_SYSTEM_PROMPT).not.toContain("box7Transaction");
    expect(NATIVE_PDF_EXTRACT_SYSTEM_PROMPT).toContain('"state"(6),"stateIdLast4"(7)');
    expect(NATIVE_PDF_EXTRACT_SYSTEM_PROMPT).toContain('"state"(13),"stateIdLast4"(13),"stateIncome"(14),"stateTaxWithheld"(15)');
    const patch = buildPatchJudgePrompt({
      taxYear: 2025,
      pageNumber: 1,
      totalPages: 1,
      candidateA: "{}",
      candidateB: "{}",
      flaggedKeys: ["formW2Gs"],
      diffFields: [],
    });
    expect(patch).toContain("box2DateWon");
    expect(patch).toContain("box5Transaction");
    const [w2g] = onlyBatch(
      recordsFor({
        formW2Gs: [{ payerOrEmployerName: "Casino", box1GrossWinnings: "1200.00", box2DateWon: "2025-01-15", box5Transaction: "lottery" }],
      }),
      "w2_g",
    );
    expect(w2g).toMatchObject({ box2DateWon: "2025-01-15", box5Transaction: "lottery" });
    expect(w2g).not.toHaveProperty("box7Transaction");
  });

  it("keeps distinct W-2G jackpots on different dates through dedupe", () => {
    const rows = onlyBatch(
      recordsFor({
        formW2Gs: [
          { payerOrEmployerName: "Casino", box1GrossWinnings: "1200.00", box2DateWon: "2025-01-15" },
          { payerOrEmployerName: "Casino", box1GrossWinnings: "1200.00", box2DateWon: "2025-06-20" },
        ],
      }),
      "w2_g",
    );
    const deduped = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], formW2Gs: rows as never });
    expect(deduped.formW2Gs).toHaveLength(2);
    expect(deduped.formW2Gs.map((r) => r.box2DateWon)).toEqual(["2025-01-15", "2025-06-20"]);
  });

  it("disputes W-2 reads that disagree only on locality name", () => {
    const pageFor = (locality: string) => {
      const parsed = NativePageExtractionSchema.parse({
        pageKind: "tax_form",
        taxYear: 2025,
        legibility: "clear",
        w2s: [w2Wire({ locals: [{ box19LocalWithheld: "500.00", box20LocalityName: locality }] })],
      });
      return normalizePageToCents(parsed).page;
    };
    expect(diffNativePages(pageFor("NYC"), pageFor("Yonkers"))).not.toEqual([]);
    expect(diffNativePages(pageFor("nyc"), pageFor("NYC"))).toEqual([]);
  });

  it("warns on multiple state rows for INT instead of silently truncating", () => {
    const parsed = NativePageExtractionSchema.parse({
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      form1099Ints: [
        {
          payerOrEmployerName: "Bank",
          box1Interest: "100.00",
          states: [
            { state: "NY", stateTaxWithheld: "5.00" },
            { state: "CA", stateTaxWithheld: "3.00" },
          ],
        },
      ],
    });
    const page = normalizePageToCents(parsed).page;
    const result = {
      nativePage: page,
      importWarnings: [],
      unsupportedForms: [],
      pagesNeedingReview: 0,
      audit: { needsHumanReview: false, outcome: "unresolved" },
    } as unknown as PageStageResult;
    reconcileNativePdfDocuments([{ filename: "x.pdf", documentIndex: 0, pageIndex: 0, page: "", isPdf: true }], [result], undefined, "mfj");
    expect(result.importWarnings.some((w) => w.message.includes("multiple state rows"))).toBe(true);
  });

  it("warns and flags human review on multi-state 1099-R, 1099-NEC, and 1099-MISC without warning on single or empty states", () => {
    const cases: ReadonlyArray<readonly [string, string, Row]> = [
      ["Form 1099-R", "form1099Rs", { payerOrEmployerName: "Fidelity", box1GrossDistribution: "1000.00", box7DistributionCode: "7" }],
      ["Form 1099-NEC", "form1099Necs", { payerOrEmployerName: "Client", box1NonemployeeComp: "2000.00" }],
      ["Form 1099-MISC", "form1099Miscs", { payerOrEmployerName: "Studio", box3OtherIncome: "3000.00" }],
    ];
    const runReconcile = (key: string, row: Row) => {
      const parsed = NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", [key]: [row] });
      const page = normalizePageToCents(parsed).page;
      const result: PageStageResult = {
        audit: {
          filename: "x.pdf",
          pageIndex: 0,
          triage: { formType: "tax_data", formTypeConfidence: 1, route: "extract", model: "test", costUsd: 0 },
          skippedAsNoise: false,
          modelUsed: "test",
          escalated: false,
          recordsExtracted: 0,
          totalCostUsd: 0,
          needsHumanReview: false,
          outcome: "nothing_to_import",
        },
        telemetry: [],
        disagreements: [],
        importWarnings: [],
        unsupportedForms: [],
        records: null,
        nativePage: page,
        pageIdentity: "native-pdf",
        pagesNeedingReview: 0,
        costUsd: 0,
        extractedPage: null,
      };
      reconcileNativePdfDocuments(
        [{ filename: "x.pdf", documentIndex: 0, pageIndex: 0, page: "", isPdf: true }],
        [result],
        undefined,
        "mfj",
      );
      return result;
    };
    for (const [label, key, baseRow] of cases) {
      const multi = runReconcile(key, {
        ...baseRow,
        states: [
          { state: "NY", stateTaxWithheld: "50.00" },
          { state: "CA", stateTaxWithheld: "30.00" },
        ],
      });
      expect(multi.importWarnings.some((w) => w.message.includes(`A ${label} shows multiple state rows`))).toBe(true);
      expect(multi.pagesNeedingReview).toBe(1);
      expect(multi.audit.needsHumanReview).toBe(true);
      const [multiRecord] = multi.nativeRecords?.[0]?.records ?? [];
      expect(multiRecord).toMatchObject({ state: "NY", stateWithheldCents: 5000 });

      const stateCases: ReadonlyArray<{ states: Row[]; expected: Row | null }> = [
        { states: [{ state: "NY", stateTaxWithheld: "50.00" }], expected: { state: "NY", stateWithheldCents: 5000 } },
        { states: [], expected: null },
      ];
      for (const { states, expected } of stateCases) {
        const clean = runReconcile(key, { ...baseRow, states });
        expect(clean.importWarnings.some((w) => w.message.includes("multiple state rows"))).toBe(false);
        expect(clean.pagesNeedingReview).toBe(0);
        expect(clean.audit.needsHumanReview).toBe(false);
        const [record] = clean.nativeRecords?.[0]?.records ?? [];
        if (expected) expect(record).toMatchObject(expected);
        else expect(record).not.toHaveProperty("stateWithheldCents");
      }
    }
  });

  it("requests json_object mode and builds a PII-safe retry correction prompt", () => {
    expect(buildNativeExtractorRequestBody("data:application/pdf;base64,x", "prompt", "model").response_format).toEqual({
      type: "json_object",
    });
    const err = Object.assign(new Error("bad 123-45-6789 SecretName"), {
      issues: [
        { path: ["w2s", 0, "box1Wages"], code: "invalid_type", expected: "string", message: "expected string received 123-45-6789" },
      ],
    });
    const issues = sanitizeSchemaIssues(err);
    const retryPrompt = retryCorrectionPrompt("prompt", { schemaIssues: issues } as never);
    expect(retryPrompt).toContain("w2s.*.box1Wages");
    expect(retryPrompt).not.toContain("123-45-6789");
    expect(retryPrompt).not.toContain("SecretName");
    expect(retryPrompt).not.toBe("prompt");
  });
});
