import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { applySpecialFormAssemblies } from "../../src/mcp/submit/special.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { createNativeRecordSinks } from "../../src/pipeline/ingest-records.js";
import { assembleSpecialForms, dedupeSpecialForms, mapNativeSpecialForms } from "../../src/pipeline/native-pdf/native-special-forms.js";
import { assemblePostExtractionRecords, createNativeAssemblyMeta } from "../../src/pipeline/post-extract-assembly.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { mergeScheduleK1Lists, scheduleK1DetailKey } from "../../src/pipeline/schedule-k1-merge.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { ScheduleK1DetailSchema } from "../../src/tax/core/schemas-k1.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { patchAwareContent } from "../helpers/native-patch-stub.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };

const dollars = (cents: number): string =>
  `${cents < 0 ? "-" : ""}${Math.trunc(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

const SIGNED = [
  ["k1OrdinaryBusiness", "ordinaryBusinessCents"],
  ["k1NetRentalRealEstate", "netRentalRealEstateCents"],
  ["k1OtherNetRental", "otherNetRentalCents"],
  ["k1NetShortTermCapitalGain", "netShortTermCapitalGainCents"],
  ["k1NetLongTermCapitalGain", "netLongTermCapitalGainCents"],
  ["k1NetSection1231Gain", "netSection1231GainCents"],
  ["k1OtherIncomeLoss", "otherIncomeLossCents"],
  ["k1SelfEmploymentEarnings", "selfEmploymentEarningsCents"],
  ["k1AmtAdjustment", "amtAdjustmentCents"],
  ["k1QbiIncome", "qbiIncomeCents"],
] as const;

const UNSIGNED = [
  ["k1Interest", "interestCents"],
  ["k1Royalties", "royaltiesCents"],
  ["k1Section179", "section179Cents"],
  ["k1OtherDeductions", "otherDeductionsCents"],
  ["k1ForeignTaxesPaid", "foreignTaxesPaidCents"],
  ["k1TaxExemptIncome", "taxExemptIncomeCents"],
  ["k1NondeductibleExpenses", "nondeductibleExpensesCents"],
  ["k1Distributions", "distributionsCents"],
  ["k1QbiW2Wages", "qbiW2WagesCents"],
  ["k1QbiUbia", "qbiUbiaCents"],
] as const;

interface K1Case {
  form: "1065" | "1120S" | "1041";
  printedForm: string;
  signed: number[];
  unsigned: number[];
  ordinaryDividends: number;
  qualifiedDividends: number;
  guaranteed: number;
}

function genCase(rng: SeededRng): K1Case {
  const form = rng.pick(["1065", "1120S", "1041"] as const);
  const printedForm = form === "1120S" ? rng.pick(["1120-S", "1120S", "Form 1120-S"]) : form;
  const ordinaryDividends = rng.int(0, 500_000);
  return {
    form,
    printedForm,
    signed: SIGNED.map(() => rng.int(-5_000_000, 5_000_000)),
    unsigned: UNSIGNED.map(() => rng.int(0, 2_000_000)),
    ordinaryDividends,
    qualifiedDividends: rng.int(0, ordinaryDividends),
    guaranteed: form === "1065" ? rng.int(0, 3_000_000) : 0,
  };
}

function rowOf(c: K1Case): Record<string, unknown> {
  const row: Record<string, unknown> = {
    payerOrEmployerName: "Synthetic Partners LP",
    accountLast4: "1234",
    k1Form: c.printedForm,
    k1OrdinaryDividends: dollars(c.ordinaryDividends),
    k1QualifiedDividends: dollars(c.qualifiedDividends),
  };
  SIGNED.forEach(([field], i) => {
    row[field] = dollars(c.signed[i] ?? 0);
  });
  UNSIGNED.forEach(([field], i) => {
    row[field] = dollars(c.unsigned[i] ?? 0);
  });
  if (c.guaranteed > 0) row.k1GuaranteedPayments = dollars(c.guaranteed);
  return row;
}

function assembledFrom(pages: readonly Record<string, unknown>[]) {
  const special = pages.map((page, pageIndex) => {
    const { page: normalized, issues } = normalizePageToCents(NativePageExtractionSchema.parse(page));
    expect(issues).toEqual([]);
    return mapNativeSpecialForms(normalized, { documentIndex: 1, pageIndex });
  });
  const assembled = assemblePostExtractionRecords({
    sinks: createNativeRecordSinks(),
    capitalLots: [],
    specialForms: special,
    meta: createNativeAssemblyMeta(),
  });
  return { ...assembleSpecialForms([assembled.reconciled]), dropped: assembled.specialFormsDuplicatesDropped };
}

async function onePagePdf(width: number): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.addPage([width, 600]);
  return pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
}

function offlineFetch(payload: object): typeof fetch {
  return async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    const content = patchAwareContent(body.messages[1].content[0].text, payload);
    return Response.json({ choices: [{ message: { content } }], usage: { cost: 0.001 } });
  };
}

describe("Schedule K-1 native extraction", () => {
  it("transcribes every printed K-1 amount into the matching scheduleK1s cents field", () => {
    runProperty<K1Case>({
      name: "k1 transcription",
      runs: 60,
      baseSeed: 0x6b31,
      generate: genCase,
      check: (c) => {
        const result = assembledFrom([{ ...envelope, scheduleK1s: [rowOf(c)] }]);
        const k1 = result.scheduleK1s?.[0];
        expect(result.scheduleK1s).toHaveLength(1);
        expect(k1?.form).toBe(c.form);
        expect(k1?.entityName).toBe("Synthetic Partners LP");
        for (const [i, [, key]] of SIGNED.entries()) expect(k1?.[key]).toBe(c.signed[i]);
        for (const [i, [, key]] of UNSIGNED.entries()) expect(k1?.[key]).toBe(c.unsigned[i]);
        expect(k1?.ordinaryDividendsCents).toBe(c.ordinaryDividends);
        expect(k1?.qualifiedDividendsCents).toBe(c.qualifiedDividends);
        expect(k1?.guaranteedPaymentsCents).toBe(c.guaranteed);
        expect(k1?.materialParticipation).toBe(false);
        expect(k1?.priorSuspendedPassiveLossCents).toBe(0);
        expect(ScheduleK1DetailSchema.safeParse(k1).success).toBe(true);
        expect(result.warnings.some((w) => w.message.includes("Imported 1 Schedule K-1"))).toBe(true);
      },
    });
  });

  it("collapses an identical K-1 read twice and keeps distinct K-1s", () => {
    runProperty<readonly [K1Case, K1Case]>({
      name: "k1 dedupe",
      runs: 25,
      baseSeed: 0x6b32,
      generate: (rng) => [genCase(rng), genCase(rng)] as const,
      check: ([a, b]) => {
        const rowA = rowOf(a);
        const rowB = { ...rowOf(b), payerOrEmployerName: "Second Entity Inc" };
        const result = assembledFrom([
          { ...envelope, scheduleK1s: [rowA] },
          { ...envelope, scheduleK1s: [rowA, rowB] },
        ]);
        expect(result.scheduleK1s?.map((k1) => k1.entityName)).toEqual(["Synthetic Partners LP", "Second Entity Inc"]);
        expect(new Set(result.scheduleK1s?.map((k1) => k1.id)).size).toBe(2);
        expect(result.dropped).toBe(1);
      },
    });
  });

  it("refuses a K-1 with no printed form type or inconsistent dividends and warns instead", () => {
    const noForm = { payerOrEmployerName: "Unknown Form LLC", k1OrdinaryBusiness: "100.00" };
    const badDividends = { payerOrEmployerName: "Bad Div LP", k1Form: "1065", k1OrdinaryDividends: "10.00", k1QualifiedDividends: "20.00" };
    const result = assembledFrom([{ ...envelope, scheduleK1s: [noForm, badDividends] }]);
    expect(result.scheduleK1s).toBeUndefined();
    expect(result.warnings.filter((w) => w.message.includes("was not imported"))).toHaveLength(2);
  });

  it("warns that a Final K-1 needs a disposition decision without assuming one", () => {
    const row = { payerOrEmployerName: "Closing Fund LP", k1Form: "1065", k1FinalK1: true, k1OrdinaryBusiness: "-2500.00" };
    const result = assembledFrom([{ ...envelope, scheduleK1s: [row] }]);
    expect(result.scheduleK1s?.[0]?.disposedInFull).toBe(false);
    expect(result.scheduleK1s?.[0]?.ordinaryBusinessCents).toBe(-250_000);
    expect(result.warnings.some((w) => w.message.includes("Final K-1"))).toBe(true);
  });

  it("drops voided K-1 rows and rejects a negative amount in an unsigned box", () => {
    const voided = { payerOrEmployerName: "Void LP", k1Form: "1065", voided: true, k1Interest: "5.00" };
    expect(assembledFrom([{ ...envelope, scheduleK1s: [voided] }]).scheduleK1s).toBeUndefined();
    const { issues } = normalizePageToCents(
      NativePageExtractionSchema.parse({
        ...envelope,
        scheduleK1s: [{ payerOrEmployerName: "Neg LP", k1Form: "1065", k1Interest: "-5.00" }],
      }),
    );
    expect(issues.map((i) => i.reason)).toContain("unexpected_negative");
  });

  it("merges K-1 batches without duplicating identical rows and keeps ids unique", () => {
    runProperty<readonly [K1Case, K1Case]>({
      name: "k1 merge",
      runs: 25,
      baseSeed: 0x6b33,
      generate: (rng) => [genCase(rng), genCase(rng)] as const,
      check: ([a, b]) => {
        const first = assembledFrom([{ ...envelope, scheduleK1s: [rowOf(a)] }]).scheduleK1s ?? [];
        const second =
          assembledFrom([{ ...envelope, scheduleK1s: [rowOf(a), { ...rowOf(b), payerOrEmployerName: "Other Co" }] }]).scheduleK1s ?? [];
        const merged = mergeScheduleK1Lists(first, second) ?? [];
        expect(merged).toHaveLength(2);
        expect(new Set(merged.map((k1) => k1.id)).size).toBe(2);
        expect(mergeScheduleK1Lists(merged, merged)).toEqual(merged);
        expect(mergeScheduleK1Lists(undefined, undefined)).toBeUndefined();
      },
    });
  });
});

describe("Schedule K-1 BYOK ingest with an offline extraction fixture", () => {
  it("routes an extracted partnership K-1 into scheduleK1s and the four-tier waterfall", async () => {
    const payload = {
      ...envelope,
      scheduleK1s: [
        {
          payerOrEmployerName: "Offline Fixture Partners",
          k1Form: "1065",
          k1OrdinaryBusiness: "-12000.00",
          k1Interest: "350.25",
          k1Distributions: "1000.00",
        },
      ],
    };
    const config = { apiKey: "stub", fetchImpl: offlineFetch(payload) };
    const result = await ingestDocuments(
      [{ filename: "k1.pdf", mimeType: "application/pdf", content: await onePagePdf(410), uploadIndex: 0 }],
      "k1-offline-fixture",
      2025,
      { decisionsConfig: config, extractorConfig: config, concurrency: 1, filingStatus: "single", state: "none" },
    );
    const k1 = result.taxInput.scheduleK1s?.[0];
    expect(result.taxInput.scheduleK1s).toHaveLength(1);
    expect(result.recordSources.scheduleK1s).toEqual({ 0: { uploadIndex: 0, physicalPage: 1 } });
    expect(k1?.form).toBe("1065");
    expect(k1?.ordinaryBusinessCents).toBe(-1_200_000);
    expect(k1?.interestCents).toBe(35_025);
    expect(k1?.distributionsCents).toBe(100_000);
    const calc = calculateReturn(TaxReturnInputSchema.parse(result.taxInput));
    expect(calc.invariants).toEqual([]);
    const row = calc.federal.scheduleK1Waterfall?.rows[0];
    expect(row?.form).toBe("1065");
    expect(row?.passiveSuspendedCents).toBe(1_200_000);
    expect(row?.passiveAllowedLossCents).toBe(0);
  });
});

describe("Schedule K-1 local MCP tools", () => {
  it("submits a K-1 through taxharness_submit_extraction and reports the waterfall from taxharness_calculate", async () => {
    const res = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "single",
      documents: [{ formType: "k-1", record: { payerOrEmployerName: "MCP Fixture LP", k1Form: "1065", k1OrdinaryBusiness: "-4000.00" } }],
    });
    expect(res.isError).toBeUndefined();
    const body = res.structuredContent;
    const draft = TaxReturnInputSchema.parse(body && typeof body === "object" && "draft" in body ? body.draft : undefined);
    expect(draft.scheduleK1s?.[0]?.ordinaryBusinessCents).toBe(-400_000);
    const calc = dispatchToolCall("taxharness_calculate", { input: draft }).structuredContent;
    const summary = calc && typeof calc === "object" && "passThrough" in calc ? calc.passThrough : undefined;
    expect(JSON.stringify(summary)).not.toContain("MCP Fixture LP");
    expect(summary).toMatchObject({
      scheduleK1Waterfall: { rows: [{ index: 0, form: "1065", passiveSuspendedCents: 400_000, passiveAllowedLossCents: 0 }] },
    });
  });

  it("reports Form 8801 credit use and carryforward in taxharness_calculate", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
      priorYearAmtCreditCents: 500_000,
    });
    const calc = dispatchToolCall("taxharness_calculate", { input }).structuredContent;
    const summary = calc && typeof calc === "object" && "passThrough" in calc ? calc.passThrough : undefined;
    const f = calculateReturn(input).federal.form8801;
    expect(f?.priorCreditAvailableCents).toBe(500_000);
    expect(summary).toMatchObject({
      form8801: {
        priorCreditAvailableCents: 500_000,
        creditAllowedCents: f?.creditAllowedCents,
        carryforwardCents: 500_000 - (f?.creditAllowedCents ?? 0),
        nextYearCreditAvailableCents: f?.nextYearCreditAvailableCents,
      },
    });
  });

  it("preserves two 50/50 spousal K-1s across single and sequential merges and keeps full income and QBI", async () => {
    const baseRow = {
      payerOrEmployerName: "Equal Split Partners LP",
      k1Form: "1065",
      k1OrdinaryBusiness: "50000.00",
      k1QbiIncome: "50000.00",
    };
    const primaryRow = { ...baseRow, recipientName: "Jordan Primary", accountLast4: "1111" };
    const spouseRow = { ...baseRow, recipientName: "Alex Spouse", accountLast4: "2222" };

    const singleBatch = assembledFrom([{ ...envelope, scheduleK1s: [primaryRow, spouseRow] }]);
    expect(singleBatch.scheduleK1s).toHaveLength(2);
    expect(singleBatch.scheduleK1s?.map((k) => k.recipientName)).toEqual(["Jordan Primary", "Alex Spouse"]);
    expect(singleBatch.scheduleK1s?.map((k) => k.accountLast4)).toEqual(["1111", "2222"]);

    const mergedSingle = mergeScheduleK1Lists(undefined, singleBatch.scheduleK1s) ?? [];
    expect(mergedSingle).toHaveLength(2);
    expect(mergeScheduleK1Lists(mergedSingle, mergedSingle)).toEqual(mergedSingle);
    expect(scheduleK1DetailKey(mergedSingle[0] ?? { id: "a" })).not.toBe(scheduleK1DetailKey(mergedSingle[1] ?? { id: "b" }));

    const first = assembledFrom([{ ...envelope, scheduleK1s: [primaryRow] }]).scheduleK1s ?? [];
    const second = assembledFrom([{ ...envelope, scheduleK1s: [spouseRow] }]).scheduleK1s ?? [];
    const emptyBase = {
      taxInput: TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj" }),
      audit: [],
      importWarnings: [],
      totalCostUsd: 0,
    };
    const afterFirst = mergeDraftBatch(emptyBase, {
      taxInput: { taxYear: 2025, scheduleK1s: first },
      records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {}, scheduleK1s: { 0: { uploadIndex: 0, physicalPage: 1 } } },
    });
    expect(afterFirst.stats.recordsAdded).toBe(1);
    expect(afterFirst.stats.duplicatesSkipped).toBe(0);
    expect(afterFirst.records.scheduleK1s).toEqual({ 0: { uploadIndex: 0, physicalPage: 1 } });

    const afterSecond = mergeDraftBatch(
      {
        taxInput: afterFirst.taxInput,
        audit: afterFirst.audit,
        recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {}, scheduleK1s: afterFirst.records.scheduleK1s },
        importWarnings: afterFirst.importWarnings,
        totalCostUsd: afterFirst.totalCostUsd,
      },
      {
        taxInput: { taxYear: 2025, scheduleK1s: second },
        records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {}, scheduleK1s: { 0: { uploadIndex: 1, physicalPage: 1 } } },
      },
      { remapSource: (src) => ({ ...src, uploadIndex: src.uploadIndex + 10 }) },
    );
    expect(afterSecond.stats.recordsAdded).toBe(1);
    expect(afterSecond.stats.duplicatesSkipped).toBe(0);
    expect(afterSecond.taxInput.scheduleK1s).toHaveLength(2);
    expect(afterSecond.records.scheduleK1s).toEqual({ 0: { uploadIndex: 0, physicalPage: 1 }, 1: { uploadIndex: 11, physicalPage: 1 } });

    const calc = calculateReturn(TaxReturnInputSchema.parse(afterSecond.taxInput));
    expect(calc.invariants).toEqual([]);
    expect(calc.federal.scheduleK1Waterfall?.rows).toHaveLength(2);
    expect(calc.federal.agiCents).toBe(10_000_000);
    expect((afterSecond.taxInput.scheduleK1s ?? []).reduce((sum, k1) => sum + (k1.qbiIncomeCents ?? 0), 0)).toBe(10_000_000);

    const idempotent = mergeDraftBatch(
      {
        taxInput: afterSecond.taxInput,
        audit: afterSecond.audit,
        recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {}, scheduleK1s: afterSecond.records.scheduleK1s },
        importWarnings: afterSecond.importWarnings,
        totalCostUsd: afterSecond.totalCostUsd,
      },
      { taxInput: { taxYear: 2025, scheduleK1s: afterSecond.taxInput.scheduleK1s } },
    );
    expect(idempotent.stats.recordsAdded).toBe(0);
    expect(idempotent.stats.duplicatesSkipped).toBe(2);
    expect(idempotent.taxInput.scheduleK1s).toHaveLength(2);
    expect(idempotent.importWarnings.some((w) => w.message.includes("Skipped 2 duplicate Schedule K-1"))).toBe(true);

    const mcpSubmit = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      documents: [
        { formType: "k-1", record: primaryRow },
        { formType: "k-1", record: spouseRow },
      ],
    });
    expect(mcpSubmit.isError).toBeUndefined();
    const mcpBody = mcpSubmit.structuredContent;
    expect(mcpBody && typeof mcpBody === "object" && "appliedCount" in mcpBody ? mcpBody.appliedCount : undefined).toBe(2);
    const mcpDraft = TaxReturnInputSchema.parse(mcpBody && typeof mcpBody === "object" && "draft" in mcpBody ? mcpBody.draft : undefined);
    expect(mcpDraft.scheduleK1s).toHaveLength(2);
  });

  it("scopes dedupeSpecialForms by documentIndex when identity metadata is missing and warns on drops", () => {
    const bareRow = { payerOrEmployerName: "No Metadata LP", k1Form: "1065", k1OrdinaryBusiness: "50000.00" };
    const { page: normalized } = normalizePageToCents(NativePageExtractionSchema.parse({ ...envelope, scheduleK1s: [bareRow] }));
    const doc1 = mapNativeSpecialForms(normalized, { documentIndex: 1, pageIndex: 0 });
    const doc2 = mapNativeSpecialForms(normalized, { documentIndex: 2, pageIndex: 0 });
    const crossDoc = dedupeSpecialForms([doc1, doc2]);
    expect(crossDoc.scheduleK1s).toHaveLength(2);
    expect(crossDoc.k1DuplicatesDropped).toBe(0);
    expect(crossDoc.warnings).toEqual([]);

    const sameDocDup = mapNativeSpecialForms(normalized, { documentIndex: 1, pageIndex: 1 });
    const sameDoc = assembleSpecialForms([doc1, sameDocDup]);
    expect(sameDoc.scheduleK1s).toHaveLength(1);
    expect(sameDoc.duplicatesDropped).toBe(1);
    expect(sameDoc.warnings.some((w) => w.message.includes("Dropped 1 duplicate Schedule K-1"))).toBe(true);
  });

  it("reports exact appliedCount, per-doc docApplied, and duplicate skip warnings in applySpecialFormAssemblies", () => {
    const rowA = { payerOrEmployerName: "Alpha LP", recipientName: "Jordan Primary", k1Form: "1065", k1OrdinaryBusiness: "50000.00" };
    const rowB = { payerOrEmployerName: "Alpha LP", recipientName: "Alex Spouse", k1Form: "1065", k1OrdinaryBusiness: "50000.00" };
    const pageA = mapNativeSpecialForms(normalizePageToCents(NativePageExtractionSchema.parse({ ...envelope, scheduleK1s: [rowA] })).page, {
      documentIndex: 1,
      pageIndex: 0,
    });
    const pageB = mapNativeSpecialForms(normalizePageToCents(NativePageExtractionSchema.parse({ ...envelope, scheduleK1s: [rowB] })).page, {
      documentIndex: 2,
      pageIndex: 0,
    });
    const nativeBoth = { form1099Ltcs: [], form1099Cs: [], scheduleK1s: [...(pageA.scheduleK1s ?? []), ...(pageB.scheduleK1s ?? [])] };
    const emptyDraft = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj" });
    const warningsFirst: Array<{ code: string; message: string }> = [];
    const firstRes = applySpecialFormAssemblies({
      draft: emptyDraft,
      native: nativeBoth,
      engineSpecial: { form1099Ltcs: [], form1099Cs: [] },
      docStates: [
        { pathDigest: "doc-a", findings: [] },
        { pathDigest: "doc-b", findings: [] },
      ],
      specialContrib: [
        { form1099Ltc: false, form1099C: false, scheduleK1: true, scheduleK1Records: pageA.scheduleK1s },
        { form1099Ltc: false, form1099C: false, scheduleK1: true, scheduleK1Records: pageB.scheduleK1s },
      ],
      allFindings: [],
      warningsList: warningsFirst,
    });
    expect(firstRes.appliedCount).toBe(2);
    expect(firstRes.docApplied).toEqual([true, true]);
    expect(firstRes.specialFields.scheduleK1s).toHaveLength(2);

    const existingA = assembleSpecialForms([pageA]).scheduleK1s ?? [];
    const draftWithA = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", scheduleK1s: existingA });
    const warningsPartial: Array<{ code: string; message: string }> = [];
    const partialRes = applySpecialFormAssemblies({
      draft: draftWithA,
      native: nativeBoth,
      engineSpecial: { form1099Ltcs: [], form1099Cs: [] },
      docStates: [
        { pathDigest: "doc-a", findings: [] },
        { pathDigest: "doc-b", findings: [] },
      ],
      specialContrib: [
        { form1099Ltc: false, form1099C: false, scheduleK1: true, scheduleK1Records: pageA.scheduleK1s },
        { form1099Ltc: false, form1099C: false, scheduleK1: true, scheduleK1Records: pageB.scheduleK1s },
      ],
      allFindings: [],
      warningsList: warningsPartial,
    });
    expect(partialRes.appliedCount).toBe(1);
    expect(partialRes.docApplied).toEqual([false, true]);
    expect(partialRes.specialFields.scheduleK1s).toHaveLength(2);
    expect(warningsPartial.some((w) => w.message.includes("Skipped 1 duplicate Schedule K-1"))).toBe(true);
  });

  it("redacts recipientName alongside entityName in MCP export tools", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { dependents: [] },
      scheduleK1s: [
        {
          id: "k1-redact-1",
          entityName: "Secret Partners LLC",
          recipientName: "Casey Privateperson",
          accountLast4: "9876",
          form: "1065",
          materialParticipation: true,
          ordinaryBusinessCents: 2_500_000,
        },
      ],
    });
    const sheet = dispatchToolCall("taxharness_transfer_sheet", { input });
    expect(sheet.isError).toBeUndefined();
    const sheetText = JSON.stringify(sheet.structuredContent);
    expect(sheetText).not.toContain("Secret Partners LLC");
    expect(sheetText).not.toContain("Casey Privateperson");

    const txf = dispatchToolCall("taxharness_txf", { input });
    expect(txf.isError).toBeUndefined();
    const txfText = JSON.stringify(txf.structuredContent);
    expect(txfText).not.toContain("Secret Partners LLC");
    expect(txfText).not.toContain("Casey Privateperson");
  });
});
