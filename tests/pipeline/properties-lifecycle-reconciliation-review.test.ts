import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { reconcileSubmittedPages } from "../../src/mcp/submit/crossfoot.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { reconcileIngestRecords } from "../../src/pipeline/broker-pdf-lifecycle.js";
import { dedupeExtractedRecords } from "../../src/pipeline/dedupe.js";
import { attachPersistedLifecycleMeta } from "../../src/pipeline/draft-lifecycle-merge.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { attachRecordLifecycles } from "../../src/pipeline/statement-lifecycle.js";
import type { StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { maskAccountIds } from "../../src/redaction/index.js";
import {
  CapitalLotSchema,
  Form1098Schema,
  Form1099IntSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../../src/tax/core/schemas.js";

function draftOf(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "NC", ...overrides });
}

const NOW = () => "2026-03-20T12:00:00.000Z";

function emptySink(): StructuredImportSink {
  return {
    capitalLots: [],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map(),
    duplicatesDropped: 0,
    importWarnings: [],
    tabularIncomeIdentities: new WeakMap(),
    sources: new WeakMap(),
    sourceFormats: new WeakMap(),
    carryforwardTaxInput: {},
  };
}

describe("lifecycle reconciliation review regressions", () => {
  it("subtracts a superseded incoming Form 1098 once while retaining the other lender", () => {
    const correctedA = Form1098Schema.parse({
      id: "a-corrected",
      lender: "First Bank",
      box1MortgageInterestCents: 1_200_000,
      box2OutstandingPrincipalCents: 40_000_000,
      box6PointsPaidCents: 0,
      box10PropertyTaxesCents: 240_000,
      corrected: true,
      accountLast4: "1111",
    });
    const originalA = Form1098Schema.parse({
      id: "a-original",
      lender: "First Bank",
      box1MortgageInterestCents: 1_000_000,
      box2OutstandingPrincipalCents: 40_000_000,
      box6PointsPaidCents: 0,
      box10PropertyTaxesCents: 200_000,
      accountLast4: "1111",
    });
    const lenderB = Form1098Schema.parse({
      id: "b-original",
      lender: "Second Bank",
      box1MortgageInterestCents: 500_000,
      box2OutstandingPrincipalCents: 20_000_000,
      box6PointsPaidCents: 0,
      box10PropertyTaxesCents: 100_000,
      accountLast4: "2222",
    });
    const base = draftOf({
      form1098s: [correctedA],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 1_200_000,
        realEstateTaxesCents: 240_000,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
      },
    });
    const incoming = draftOf({
      form1098s: [originalA, lenderB],
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 1_500_000,
        realEstateTaxesCents: 300_000,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
      },
    });
    const out = mergeDraftBatch({ taxInput: base, audit: [], importWarnings: [], totalCostUsd: 0 }, { taxInput: incoming });
    expect(out.taxInput.form1098s?.map((record) => record.id)).toEqual(["a-corrected", "b-original"]);
    expect(out.taxInput.scheduleA?.mortgageInterestCents).toBe(1_200_000 + 500_000);
    expect(out.taxInput.scheduleA?.realEstateTaxesCents).toBe(240_000 + 100_000);
  });

  it("does not double count corrected and original 1099-INT copies in draft or structured ingest", () => {
    const cases = [
      { baseCorrected: true, baseAccount: "4321", incomingAccount: undefined },
      { baseCorrected: false, baseAccount: "4321", incomingAccount: "4321" },
      { baseCorrected: true, baseAccount: undefined, incomingAccount: undefined },
    ];
    for (const spec of cases) {
      const baseRecord = Form1099IntSchema.parse({
        id: "base-int",
        payer: "Ally Bank",
        box1InterestCents: 50_000,
        corrected: spec.baseCorrected,
        ...(spec.baseAccount ? { accountLast4: spec.baseAccount } : {}),
      });
      const incomingRecord = Form1099IntSchema.parse({
        id: "incoming-int",
        payer: "Ally Bank",
        box1InterestCents: 50_000,
        corrected: !spec.baseCorrected,
        ...(spec.incomingAccount ? { accountLast4: spec.incomingAccount } : {}),
      });
      const expectedCorrected = true;
      const baseDraft = draftOf({ form1099Ints: [baseRecord] });
      const incomingDraft = draftOf({ form1099Ints: [incomingRecord] });
      const mergedDraft = mergeDraftBatch(
        { taxInput: baseDraft, audit: [], importWarnings: [], totalCostUsd: 0 },
        { taxInput: incomingDraft },
      );
      expect(mergedDraft.taxInput.form1099Ints).toHaveLength(1);
      expect(mergedDraft.taxInput.form1099Ints?.[0]?.corrected ?? false).toBe(expectedCorrected);
      const sink = emptySink();
      sink.structured1099Ints.push(incomingRecord);
      const structured = mergeStructuredIngest({ ...baseDraft, form1099Ints: [baseRecord] }, sink, [], {
        taxYear: 2025,
        filingStatus: "mfj",
        state: "NC",
      });
      const parsed = TaxReturnInputSchema.parse(structured.merged);
      expect(parsed.form1099Ints).toHaveLength(1);
      expect(parsed.form1099Ints?.[0]?.corrected ?? false).toBe(expectedCorrected);
    }
  });

  it("never copies a full brokerage account identifier into masked accountLast4", () => {
    const page = {
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      capitalLots: [
        {
          id: "raw-lot",
          payerOrEmployerName: "Schwab",
          accountLast4: "12345678",
          source: "1099-b",
          description: "5 sh VTI",
          dateAcquired: "2023-01-10",
          dateSold: "2025-04-01",
          term: "long",
          covered: true,
          reportedOn1099B: true,
          proceedsCents: 120_000,
          basisCents: 100_000,
          washSaleCents: 0,
          corrected: false,
        },
      ],
      form1099BSummaries: [],
    };
    const state = { pathDigest: null, extracted: [], counts: {}, findings: [], page, pageNumber: 1 };
    const lots: Array<{ accountLast4?: string }> = [];
    const lifecycles = new WeakMap();
    reconcileSubmittedPages([state as never], lots as never, 2025, [], lifecycles as never);
    expect(lots[0]?.accountLast4).toBe("5678");
    expect(JSON.stringify(maskAccountIds({ capitalLots: lots }))).not.toContain("12345678");
  });

  it("accepts native Form 3921 lifecycle metadata while still rejecting unknown keys", async () => {
    const root = mkdtempSync(join(tmpdir(), "taxharness-lifecycle-3921-"));
    try {
      const result = await dispatchLocalSubmitExtraction(
        {
          taxYear: 2025,
          filingStatus: "single",
          state: "NC",
          documents: [
            {
              sourcePath: "/docs/3921-valid.pdf",
              form3921s: [
                {
                  id: "r1",
                  corporation: "Acme Corp",
                  accountLast4: "1234",
                  ownerHint: "primary",
                  corrected: false,
                  dateGranted: "2022-01-15",
                  dateExercised: "2025-03-10",
                  exercisePricePerShareMicros: 10_000_000,
                  fmvPerShareAtExerciseMicros: 25_000_000,
                  sharesTransferred: 100,
                },
              ],
            },
          ],
        },
        { root, now: NOW },
      );
      expect(result.isError).toBeUndefined();
      const payload = JSON.parse(result.content[0]?.text ?? "{}");
      expect(payload.appliedCount).toBe(1);
      expect(payload.needs_review).toEqual([]);
      expect(payload.draft.isoBargainElementCents).toBe(150_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("ignores lifecycle redaction tokens when persisting accountLast4", () => {
    const tokens = ["<account_1a2b3c4d>", "<ACCOUNT_ab12cd34>", "[PII:account]"];
    for (const token of tokens) {
      const record = Form1099IntSchema.parse({ id: "int-token", payer: "Ally Bank", box1InterestCents: 10_000 });
      const lifecycles = new WeakMap<
        object,
        { lifecycle: "normal"; account: string; recipient: null; documentIndex: number; pageIndex: number }
      >();
      lifecycles.set(record, { lifecycle: "normal", account: token, recipient: null, documentIndex: 0, pageIndex: 0 });
      const [persisted] = attachPersistedLifecycleMeta([record], lifecycles);
      expect(persisted && "accountLast4" in persisted ? persisted.accountLast4 : undefined).toBeUndefined();
    }
  });

  it("keeps unrelated CSV and draft lots when an accountless corrected lot cannot identify them", () => {
    const lotBase = {
      broker: "Vanguard",
      dateAcquired: "2023-01-10",
      dateSold: "2025-04-01",
      term: "long" as const,
      basisReportedToIrs: true,
      source: "1099-b" as const,
    };
    const csv1 = CapitalLotSchema.parse({
      ...lotBase,
      id: "csv-1",
      accountLast4: "1111",
      description: "5 sh VTI",
      proceedsCents: 120_000,
      costBasisCents: 100_000,
    });
    const csv2 = CapitalLotSchema.parse({
      ...lotBase,
      id: "csv-2",
      accountLast4: "2222",
      description: "7 sh VOO",
      proceedsCents: 220_000,
      costBasisCents: 200_000,
    });
    const correctedPdf = CapitalLotSchema.parse({
      ...lotBase,
      id: "pdf-corrected",
      description: "9 sh VTI",
      proceedsCents: 130_000,
      costBasisCents: 100_000,
      corrected: true,
    });
    const structured = {
      structured1099Ints: [],
      structured1099Divs: [],
      capitalLots: [csv1, csv2],
      brokerIdentities: new WeakMap(),
      accountIds: new WeakMap(),
      pdfIncomeIdentities: new WeakMap(),
      tabularIncomeIdentities: new WeakMap(),
      carryforwardTaxInput: {},
      structuredSources: new WeakMap(),
      warnings: [],
      audit: [],
    };
    const lifecycles = new WeakMap();
    attachRecordLifecycles(
      [correctedPdf],
      lifecycles,
      { lifecycle: "corrected", account: null, uniqueAccount: null, recipient: null, continuation: false },
      "normal",
      { documentIndex: 2, pageIndex: 0 },
    );
    const deduped = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [] });
    return reconcileIngestRecords({ deduped, extractedLots: [correctedPdf], structured, lifecycles }).then((out) => {
      expect(out.reconciled.capitalLots.map((lot) => lot.id)).toEqual(["pdf-corrected"]);
      expect(out.tabularLots.map((lot) => lot.id).sort()).toEqual(["csv-1", "csv-2"]);
      expect(out.reconciled.supersededCount).toBe(0);
    });
  });

  it("does not let an accountless corrected draft lot supersede multiple existing statements", () => {
    const baseLot = {
      broker: "Vanguard",
      dateAcquired: "2023-01-10",
      dateSold: "2025-04-01",
      term: "long" as const,
      basisReportedToIrs: true,
      source: "1099-b" as const,
    };
    const base = draftOf({
      capitalLots: [
        CapitalLotSchema.parse({
          ...baseLot,
          id: "base-1",
          accountLast4: "1111",
          description: "5 sh VTI",
          proceedsCents: 120_000,
          costBasisCents: 100_000,
        }),
        CapitalLotSchema.parse({
          ...baseLot,
          id: "base-2",
          accountLast4: "2222",
          description: "7 sh VOO",
          proceedsCents: 220_000,
          costBasisCents: 200_000,
        }),
      ],
    });
    const incoming = draftOf({
      capitalLots: [
        CapitalLotSchema.parse({
          ...baseLot,
          id: "corr",
          description: "9 sh VTI",
          proceedsCents: 130_000,
          costBasisCents: 100_000,
          corrected: true,
        }),
      ],
    });
    const out = mergeDraftBatch({ taxInput: base, audit: [], importWarnings: [], totalCostUsd: 0 }, { taxInput: incoming });
    expect(out.taxInput.capitalLots).toHaveLength(3);
  });
});
