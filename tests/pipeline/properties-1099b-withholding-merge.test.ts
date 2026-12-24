import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { previewBrokerImport } from "../../src/pipeline/broker-import-preview.js";
import { reconcileIngestRecords } from "../../src/pipeline/broker-pdf-lifecycle.js";
import { type DraftMergeBase, type DraftMergeOutcome, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { CapitalLotSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { assignWalletBasis } from "../../src/tax/crypto-1099da-lots.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

type LotDraft = NonNullable<TaxReturnInputDraft["capitalLots"]>[number];

function lot(index: number, fields: Partial<LotDraft> = {}): LotDraft {
  return {
    id: `lot-${index}`,
    source: "1099-b",
    broker: "Synthetic Broker",
    accountId: "ACCT-4321",
    description: `Holding ${index}`,
    symbol: `S${index}`,
    quantity: 10,
    term: "short",
    covered: true,
    dateAcquired: "2025-01-10",
    dateSold: "2025-06-16",
    proceedsCents: 200_000,
    costBasisCents: 150_000,
    ...fields,
  };
}

const withheld = (federal: number, state: number): Partial<LotDraft> => ({
  box4FedWithheldCents: federal,
  state: "NC",
  box16StateWithholdingCents: state,
});

const batch = (capitalLots: LotDraft[], extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "cents",
  capitalLots,
  ...extra,
});

const start = (taxInput: TaxReturnInputDraft): DraftMergeBase => ({
  taxInput,
  audit: [],
  fileKeys: [],
  importWarnings: [],
  totalCostUsd: 0,
});

const next = (outcome: DraftMergeOutcome): DraftMergeBase => ({
  taxInput: outcome.taxInput,
  audit: outcome.audit,
  fileKeys: outcome.fileKeys,
  importWarnings: outcome.importWarnings,
  totalCostUsd: outcome.totalCostUsd,
});

function payments(input: TaxReturnInputDraft) {
  const result = calculateReturn(TaxReturnInputSchema.parse(input));
  return [result.federal.totalWithheldCents, result.state.withholdingCents];
}

const conflict = /different Form 1099-B or 1099-DA tax withholding/;

const scheduleA = {
  stateAndLocalTaxesCents: 0,
  mortgageInterestCents: 2_500_000,
  realEstateTaxesCents: 300_000,
  mortgageAverageBalanceCents: 0,
  charitableCashCents: 0,
  charitableNonCashCents: 0,
  medicalExpensesCents: 0,
  otherItemizedCents: 0,
};

describe("property: merging duplicate sales counts 1099-B withholding once", () => {
  it("gives the same payments whichever copy of the sale carries the withholding and however often it is imported", () => {
    runProperty({
      name: "lot-withholding-batch-merge",
      runs: 60,
      baseSeed: 0x1099_b101,
      generate: (rng) => ({
        rows: Array.from({ length: rng.int(1, 4) }, () => ({ federal: rng.cents(1, 900), state: rng.cents(1, 90) })),
        firstHas: rng.bool(),
        secondHas: rng.bool(),
      }),
      check: ({ rows, firstHas, secondHas }) => {
        const bare = rows.map((_, index) => lot(index));
        const full = rows.map((row, index) => lot(index, withheld(row.federal, row.state)));
        const first = mergeDraftBatch(start(batch([])), { taxInput: batch(firstHas ? full : bare), fileKeys: ["one"] });
        const second = mergeDraftBatch(next(first), { taxInput: batch(secondHas ? full : bare), fileKeys: ["two"] });
        const third = mergeDraftBatch(next(second), { taxInput: batch(full), fileKeys: ["three"] });
        const expected = [rows.reduce((sum, row) => sum + row.federal, 0), rows.reduce((sum, row) => sum + row.state, 0)];
        expect(second.taxInput.capitalLots).toHaveLength(rows.length);
        expect(payments(second.taxInput)).toEqual(firstHas || secondHas ? expected : [0, 0]);
        expect(third.taxInput.capitalLots).toHaveLength(rows.length);
        expect(payments(third.taxInput)).toEqual(expected);
        expect(third.importWarnings.some((warning) => conflict.test(warning.message))).toBe(false);
      },
    });
  });

  it("keeps the first amount and warns when two copies of one sale disagree", () => {
    const first = mergeDraftBatch(start(batch([])), { taxInput: batch([lot(0, withheld(10_000, 2_000))]), fileKeys: ["one"] });
    const second = mergeDraftBatch(next(first), { taxInput: batch([lot(0, withheld(11_000, 2_000))]), fileKeys: ["two"] });
    expect(second.taxInput.capitalLots).toHaveLength(1);
    expect(payments(second.taxInput)).toEqual([10_000, 2_000]);
    expect(second.importWarnings.filter((warning) => conflict.test(warning.message))).toHaveLength(1);
  });

  it("deducts lot state withholding once on Schedule A across repeated imports", () => {
    const sales = batch([lot(0, withheld(10_000, 25_000))]);
    const lender = batch([], { scheduleA });
    const base = mergeDraftBatch(start(batch([])), { taxInput: lender, fileKeys: ["lender"] });
    const once = mergeDraftBatch(next(base), { taxInput: sales, fileKeys: ["sales"] });
    const twice = mergeDraftBatch(next(once), { taxInput: sales, fileKeys: ["sales-copy"] });
    for (const outcome of [once, twice]) expect(outcome.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(25_000);

    const bareFirst = mergeDraftBatch(next(base), { taxInput: batch([lot(0)]), fileKeys: ["bare"] });
    const filled = mergeDraftBatch(next(bareFirst), { taxInput: sales, fileKeys: ["sales"] });
    expect(filled.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(25_000);

    const mixedBase = mergeDraftBatch(next(base), { taxInput: batch([lot(0), lot(1, withheld(5_000, 10_000))]), fileKeys: ["mixed-1"] });
    expect(mixedBase.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(10_000);
    const mixedFilled = mergeDraftBatch(next(mixedBase), {
      taxInput: batch([lot(0, withheld(10_000, 25_000)), lot(1, withheld(5_000, 10_000))]),
      fileKeys: ["mixed-2"],
    });
    expect(mixedFilled.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(35_000);
  });

  it("credits crypto withholding to the matched owner, account, or broker when otherwise identical sales exist", async () => {
    const variants: Array<[Partial<LotDraft>, Partial<LotDraft>]> = [
      [{ owner: "primary" }, { owner: "spouse" }],
      [{ accountId: "11112222" }, { accountId: "33334444" }],
      [{ broker: "Coinbase" }, { broker: "Kraken" }],
    ];
    const crypto = (id: string, fields: Partial<LotDraft>) =>
      CapitalLotSchema.parse(lot(0, { id, source: "crypto", symbol: "BTC", description: "BTC", accountId: undefined, ...fields }));
    for (const [left, right] of variants) {
      for (const csvOrder of [
        [left, right],
        [right, left],
      ]) {
        for (const target of [left, right]) {
          const { tabularLots, reconciled } = await reconcileIngestRecords({
            deduped: { w2s: [], form1099Ints: [], form1099Divs: [] },
            extractedLots: [crypto("pdf", { ...target, ...withheld(7_000, 900) })],
            structured: {
              structured1099Ints: [],
              structured1099Divs: [],
              capitalLots: csvOrder.map((fields, index) => crypto(`csv-${index}`, fields)),
              pdfIncomeIdentities: new WeakMap(),
              tabularIncomeIdentities: new WeakMap(),
            },
            lifecycles: new WeakMap(),
          });
          expect(reconciled.capitalLots).toEqual([]);
          expect(tabularLots.map((row) => [row.box4FedWithheldCents ?? 0, row.box16StateWithholdingCents ?? 0])).toEqual(
            csvOrder.map((fields) => (fields === target ? [7_000, 900] : [0, 0])),
          );
        }
      }
    }
  });

  it("carries withholding across cross-format PDF/CSV lot deduplication and recognizes split crypto lots on re-import", async () => {
    const csvLot = CapitalLotSchema.parse(lot(0, { accountId: "12345678" }));
    const pdfLot = CapitalLotSchema.parse(lot(0, { id: "pdf-0", accountId: "12345678", ...withheld(12_000, 3_000) }));
    const reconciled = await reconcileIngestRecords({
      deduped: { w2s: [], form1099Ints: [], form1099Divs: [] },
      extractedLots: [pdfLot],
      structured: {
        structured1099Ints: [],
        structured1099Divs: [],
        capitalLots: [csvLot],
        pdfIncomeIdentities: new WeakMap(),
        tabularIncomeIdentities: new WeakMap(),
      },
      lifecycles: new WeakMap(),
    });
    const combined = [...reconciled.tabularLots, ...reconciled.reconciled.capitalLots];
    expect(combined).toHaveLength(1);
    expect(payments(batch(combined))).toEqual([12_000, 3_000]);

    const csv = [
      "1a Code for digital asset,1b Name of digital asset,1c Number of units,Date Sold,Proceeds,Cost Basis,Box",
      "BTC,BTC,2,2025-06-16,2000.00,,H",
    ].join("\n");
    const file = { name: "exchange-1099da.csv", bytes: new TextEncoder().encode(csv) };
    const calc = async (draft: TaxReturnInputDraft) => calculateReturn(TaxReturnInputSchema.parse(draft));
    const initial = await previewBrokerImport([file], batch([]), calc);
    expect(initial.lots).toHaveLength(1);
    const imported = CapitalLotSchema.parse({ ...initial.lots[0], ...withheld(9_000, 1_500) });
    const split = assignWalletBasis(
      [imported],
      [
        {
          id: "a1",
          broker: imported.broker,
          symbol: imported.symbol,
          description: imported.description,
          quantity: 1,
          dateAcquired: "2025-01-10",
          costBasisCents: 40_000,
        },
        {
          id: "a2",
          broker: imported.broker,
          symbol: imported.symbol,
          description: imported.description,
          quantity: 1,
          dateAcquired: "2025-01-20",
          costBasisCents: 50_000,
        },
      ],
    );
    expect(split.lots).toHaveLength(2);
    const preview = await previewBrokerImport([file], batch(split.lots), calc);
    expect(preview.rows).toHaveLength(1);
    expect(preview.rows[0]?.status).toBe("on_return");
  });
});

async function submit(args: Record<string, unknown>) {
  const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, ...args });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}");
}

describe("property: MCP submissions count 1099-B withholding once", () => {
  it("keeps the amounts on new sales and does not repeat them on replay", async () => {
    await runAsyncProperty({
      name: "lot-withholding-mcp-replay",
      runs: 20,
      baseSeed: 0x1099_b102,
      generate: (rng) => ({ federal: rng.cents(1, 900), state: rng.cents(1, 90), firstHas: rng.bool() }),
      check: async ({ federal, state, firstHas }) => {
        const doc = (row: LotDraft) => ({ sourcePath: "/tmp/broker.pdf", capitalLots: [{ ...row, id: undefined }] });
        const full = lot(0, withheld(federal, state));
        const asNc = (draft: TaxReturnInputDraft) => ({ ...draft, filingStatus: "single" as const, state: "NC" as const });
        const first = await submit({ documents: [doc(firstHas ? full : lot(0))] });
        expect(payments(asNc(first.draft))).toEqual(firstHas ? [federal, state] : [0, 0]);
        const second = await submit({ draft: first.draft, documents: [doc(full)] });
        expect(second.draft.capitalLots).toHaveLength(1);
        expect(payments(asNc(second.draft))).toEqual([federal, state]);
        expect(second.warnings.some((warning: { message: string }) => conflict.test(warning.message))).toBe(false);
        const third = await submit({ draft: second.draft, documents: [doc(lot(0, withheld(federal + 100, state)))] });
        expect(payments(asNc(third.draft))).toEqual([federal, state]);
        expect(third.warnings.filter((warning: { message: string }) => conflict.test(warning.message))).toHaveLength(1);
      },
    });
  });

  it("leaves summary-level broker withholding for manual review", async () => {
    const scope = { payerOrEmployerName: "Synthetic Broker", term: "short", covered: true, form8949Box: "A" };
    const response = await submit({
      documents: [
        { documentId: "one", pageNumber: 1, form1099BSummaries: [{ ...scope, proceeds: "2000", basis: "1500", fedWithheld: "48" }] },
        { documentId: "one", pageNumber: 2, capitalLots: [{ ...scope, source: "1099-b", proceeds: "2000", basis: "1500" }] },
      ],
    });
    expect(response.warnings.map((warning: { code: string }) => warning.code)).toEqual(["broker_summary_unapplied"]);
    expect(payments({ ...response.draft, filingStatus: "single", state: "NC" })).toEqual([0, 0]);
  });
});
