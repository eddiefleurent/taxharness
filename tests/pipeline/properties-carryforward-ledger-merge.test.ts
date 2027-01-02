import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { PriorYearCarryforward } from "../../src/parsers/index.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { applyCarryforwardImport } from "../../src/pipeline/structured-carryforward.js";
import { type CarryoverLedger, CarryoverLedgerSchema, type CarryRow } from "../../src/tax/core/continuity.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { applyCarryforwardToInput, importCarryforwardJson } from "../../src/workspace/carryforward.js";

const TY2025_PLUS: readonly TaxYear[] = [2025, 2026];

function baseCarryforward(priorTaxYear: number, overrides: Partial<PriorYearCarryforward> = {}): PriorYearCarryforward {
  return {
    schemaVersion: 1,
    priorTaxYear,
    shortTermLossCarryforwardCents: 0,
    longTermLossCarryforwardCents: 0,
    amtCreditCarryforwardCents: 0,
    passiveActivityLossCarryforwardCents: 0,
    charitableContributionCarryoverCents: 0,
    qbiLossCarryforwardCents: 0,
    ...overrides,
  };
}

function makeLedger(
  sourceYear: number,
  entries: CarryRow[],
  options: {
    provenance?: "calculated" | "user_attested";
    reviewed?: boolean;
    expectedDocuments?: CarryoverLedger["expectedDocuments"];
    warnings?: string[];
  } = {},
): CarryoverLedger {
  const provenance = options.provenance ?? "user_attested";
  const warnings = options.warnings ?? (provenance === "user_attested" ? ["Verify prior-year carryover ledger before filing."] : []);
  return {
    version: 1,
    ...(options.reviewed !== undefined ? { reviewed: options.reviewed } : {}),
    sourceYear,
    provenance,
    entries,
    expectedDocuments: options.expectedDocuments ?? [],
    warnings,
  };
}

function makeWashRow(acquisitionId: string, lossLotId: string, amountCents: number): CarryRow {
  return {
    kind: "wash",
    amountCents,
    provenance: "user_attested",
    wash: { acquisitionId, lossLotId, securityKey: "AAPL", microShares: 1_000_000, tackedAcquiredDate: "2024-06-15" },
  };
}

function oracleRowId(row: CarryRow): string {
  return [
    row.kind,
    row.originYear ?? "",
    row.source ?? "",
    row.lossCategory ?? "",
    row.kind === "wash" ? (row.wash?.acquisitionId ?? "") : "",
    row.kind === "wash" ? (row.wash?.lossLotId ?? "") : "",
  ].join("|");
}

function oracleVintageId(v: { basket: string; taxYear: number }): string {
  return `${v.basket}|${v.taxYear}`;
}

describe("unified carryforward ledger and vintage merges", () => {
  it("repro 1: reconciles conflicting second-file ledger against retained first-file scalar in applyCarryforwardImport", () => {
    const sink: { carryforwards?: PriorYearCarryforward[]; carryforwardTaxInput?: Partial<TaxReturnInputDraft>; taxYear?: TaxYear } = {
      taxYear: 2025,
    };
    const warnings: string[] = [];
    const warn = (message: string) => warnings.push(message);

    applyCarryforwardImport(sink, baseCarryforward(2024, { shortTermLossCarryforwardCents: 100_000 }), {}, warn);
    applyCarryforwardImport(
      sink,
      baseCarryforward(2024, { shortTermLossCarryforwardCents: 500_000 }),
      {
        carryoverLedger: makeLedger(2024, [
          { kind: "shortTerm", amountCents: 500_000, provenance: "user_attested" },
          { kind: "qbi", amountCents: 75_000, provenance: "user_attested" },
        ]),
        foreignTaxCreditVintages: [{ taxYear: 2024, amountCents: 30_000, basket: "general" }],
      },
      warn,
    );

    expect(sink.carryforwardTaxInput?.priorShortTermLossCarryforwardCents).toBe(100_000);
    const ledger = sink.carryforwardTaxInput?.carryoverLedger;
    expect(ledger?.entries.some((e) => e.kind === "shortTerm" && e.amountCents === 500_000)).toBe(false);
    expect(ledger?.entries.find((e) => e.kind === "qbi")?.amountCents).toBe(75_000);
    expect(sink.carryforwardTaxInput?.foreignTaxCreditVintages).toEqual([{ taxYear: 2024, amountCents: 30_000, basket: "general" }]);
    expect(warnings.length).toBeGreaterThan(0);
    for (const w of warnings) expect(w).not.toMatch(/\$\d/);
  });

  it("repro 2: retains distinct carryoverLedger rows and foreignTaxCreditVintages across mergeDraftBatch and stays idempotent", () => {
    const base = {
      taxInput: {
        taxYear: 2025 as const,
        carryoverLedger: makeLedger(2024, [{ kind: "shortTerm", amountCents: 100_000, originYear: 2024, provenance: "calculated" }], {
          provenance: "calculated",
          warnings: [],
        }),
        foreignTaxCreditVintages: [{ taxYear: 2023, amountCents: 20_000, basket: "passive" as const }],
      },
      audit: [],
      fileKeys: ["batch1.json:1"],
      importWarnings: [],
      totalCostUsd: 0,
    };
    const incoming = {
      taxInput: {
        taxYear: 2025 as const,
        carryoverLedger: makeLedger(2024, [{ kind: "qbi", amountCents: 80_000, originYear: 2024, provenance: "calculated" }], {
          provenance: "calculated",
          warnings: [],
        }),
        foreignTaxCreditVintages: [{ taxYear: 2024, amountCents: 35_000, basket: "general" as const }],
      },
      fileKeys: ["batch2.json:2"],
    };

    const merged = mergeDraftBatch(base, incoming);
    expect(merged.taxInput.carryoverLedger?.entries.map((e) => e.kind)).toEqual(["shortTerm", "qbi"]);
    expect(merged.taxInput.foreignTaxCreditVintages).toEqual([
      { taxYear: 2023, amountCents: 20_000, basket: "passive" },
      { taxYear: 2024, amountCents: 35_000, basket: "general" },
    ]);
    expect(merged.carryforwardChanged).toBe(true);

    const remerged = mergeDraftBatch(
      {
        taxInput: merged.taxInput,
        audit: merged.audit,
        fileKeys: merged.fileKeys,
        importWarnings: merged.importWarnings,
        totalCostUsd: merged.totalCostUsd,
      },
      incoming,
    );
    expect(remerged.stats.changed).toBe(false);
    expect(remerged.taxInput).toBe(merged.taxInput);
  });

  it("repro 3: merges matchingLedger onto existing draft in workspace without wiping unrelated qbi row and honors clearedKinds", () => {
    const existing: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      carryoverLedger: makeLedger(2024, [
        { kind: "qbi", amountCents: 120_000, provenance: "user_attested" },
        { kind: "longTerm", amountCents: 40_000, provenance: "user_attested" },
      ]),
      foreignTaxCreditVintages: [{ taxYear: 2023, amountCents: 15_000, basket: "passive" }],
    };

    const merged = applyCarryforwardToInput(existing, baseCarryforward(2024, { shortTermLossCarryforwardCents: 90_000 }), {
      carryoverLedger: makeLedger(2024, [{ kind: "shortTerm", amountCents: 90_000, provenance: "user_attested" }]),
      foreignTaxCreditVintages: [{ taxYear: 2024, amountCents: 25_000, basket: "general" }],
    });

    expect(CarryoverLedgerSchema.safeParse(merged.carryoverLedger).success).toBe(true);
    expect(merged.carryoverLedger?.entries.find((e) => e.kind === "qbi")?.amountCents).toBe(120_000);
    expect(merged.carryoverLedger?.entries.find((e) => e.kind === "longTerm")?.amountCents).toBe(40_000);
    expect(merged.carryoverLedger?.entries.find((e) => e.kind === "shortTerm")?.amountCents).toBe(90_000);
    expect(merged.foreignTaxCreditVintages).toEqual([
      { taxYear: 2023, amountCents: 15_000, basket: "passive" },
      { taxYear: 2024, amountCents: 25_000, basket: "general" },
    ]);

    const cleared = applyCarryforwardToInput(merged, baseCarryforward(2024, { shortTermLossCarryforwardCents: 0 }), {
      explicitLossFields: { shortTerm: true },
      carryoverLedger: makeLedger(2024, [{ kind: "amt", amountCents: 12_000, provenance: "user_attested" }]),
    });
    expect(cleared.carryoverLedger?.entries.some((e) => e.kind === "shortTerm")).toBe(false);
    expect(cleared.carryoverLedger?.entries.find((e) => e.kind === "qbi")?.amountCents).toBe(120_000);
    expect(cleared.carryoverLedger?.entries.find((e) => e.kind === "amt")?.amountCents).toBe(12_000);
  });

  it("property: conserves disjoint carryover rows (including wash lots) and FTC vintages across mergeDraftBatch with idempotency", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TY2025_PLUS),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        (taxYear, stAmt, qbiAmt, washA, washB, ftcA, ftcB) => {
          const sourceYear = taxYear - 1;
          const rowsA: CarryRow[] = [
            { kind: "shortTerm", amountCents: stAmt, originYear: sourceYear, provenance: "user_attested" },
            makeWashRow("acq-1", "lot-1", washA),
          ];
          const rowsB: CarryRow[] = [
            { kind: "qbi", amountCents: qbiAmt, originYear: sourceYear, provenance: "user_attested" },
            makeWashRow("acq-2", "lot-2", washB),
          ];
          const vintagesA = [{ taxYear: sourceYear - 1, amountCents: ftcA, basket: "passive" as const }];
          const vintagesB = [{ taxYear: sourceYear, amountCents: ftcB, basket: "general" as const }];

          const base = {
            taxInput: {
              taxYear,
              carryoverLedger: makeLedger(sourceYear, rowsA, { expectedDocuments: [{ form: "brokerage", issuer: "Broker A" }] }),
              foreignTaxCreditVintages: vintagesA,
            },
            audit: [],
            fileKeys: ["a.json:1"],
            importWarnings: [],
            totalCostUsd: 0,
          };
          const batch = {
            taxInput: {
              taxYear,
              carryoverLedger: makeLedger(sourceYear, rowsB, {
                expectedDocuments: [
                  { form: "brokerage", issuer: "Broker A" },
                  { form: "primaryW2", issuer: "Employer B" },
                ],
              }),
              foreignTaxCreditVintages: vintagesB,
            },
            fileKeys: ["b.json:2"],
          };

          const merged = mergeDraftBatch(base, batch);
          expect(CarryoverLedgerSchema.safeParse(merged.taxInput.carryoverLedger).success).toBe(true);

          const expectedById = new Map([...rowsA, ...rowsB].map((r) => [oracleRowId(r), r.amountCents]));
          const actualEntries = merged.taxInput.carryoverLedger?.entries ?? [];
          expect(actualEntries.length).toBe(expectedById.size);
          for (const [id, amt] of expectedById) {
            expect(actualEntries.find((r) => oracleRowId(r) === id)?.amountCents).toBe(amt);
          }

          expect(merged.taxInput.carryoverLedger?.expectedDocuments).toEqual([
            { form: "brokerage", issuer: "Broker A" },
            { form: "primaryW2", issuer: "Employer B" },
          ]);

          const expectedVintages = new Map([...vintagesA, ...vintagesB].map((v) => [oracleVintageId(v), v.amountCents]));
          const actualVintages = merged.taxInput.foreignTaxCreditVintages ?? [];
          expect(actualVintages.length).toBe(expectedVintages.size);
          for (const [id, amt] of expectedVintages) {
            expect(actualVintages.find((v) => oracleVintageId(v) === id)?.amountCents).toBe(amt);
          }

          const twice = mergeDraftBatch(
            {
              taxInput: merged.taxInput,
              audit: merged.audit,
              fileKeys: merged.fileKeys,
              importWarnings: merged.importWarnings,
              totalCostUsd: merged.totalCostUsd,
            },
            batch,
          );
          expect(twice.stats.changed).toBe(false);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("property: keep_existing preserves existing amounts on same-key conflicts while adding disjoint rows and emitting warnings", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TY2025_PLUS),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        (taxYear, baseAmt, delta, disjointQbi, baseFtc, ftcDelta) => {
          const sourceYear = taxYear - 1;
          const base = {
            taxInput: {
              taxYear,
              carryoverLedger: makeLedger(sourceYear, [
                { kind: "charityCash", amountCents: baseAmt, originYear: sourceYear, provenance: "user_attested" },
              ]),
              foreignTaxCreditVintages: [{ taxYear: sourceYear, amountCents: baseFtc, basket: "passive" as const }],
            },
            audit: [],
            fileKeys: ["a.json:1"],
            importWarnings: [],
            totalCostUsd: 0,
          };
          const batch = {
            taxInput: {
              taxYear,
              carryoverLedger: makeLedger(sourceYear, [
                { kind: "charityCash", amountCents: baseAmt + delta, originYear: sourceYear, provenance: "user_attested" },
                { kind: "qbi", amountCents: disjointQbi, originYear: sourceYear, provenance: "user_attested" },
              ]),
              foreignTaxCreditVintages: [
                { taxYear: sourceYear, amountCents: baseFtc + ftcDelta, basket: "passive" as const },
                { taxYear: sourceYear - 1, amountCents: disjointQbi, basket: "general" as const },
              ],
            },
            fileKeys: ["b.json:2"],
          };

          const merged = mergeDraftBatch(base, batch);
          const entries = merged.taxInput.carryoverLedger?.entries ?? [];
          expect(entries.find((e) => e.kind === "charityCash")?.amountCents).toBe(baseAmt);
          expect(entries.find((e) => e.kind === "qbi")?.amountCents).toBe(disjointQbi);

          const vintages = merged.taxInput.foreignTaxCreditVintages ?? [];
          expect(vintages.find((v) => v.basket === "passive" && v.taxYear === sourceYear)?.amountCents).toBe(baseFtc);
          expect(vintages.find((v) => v.basket === "general" && v.taxYear === sourceYear - 1)?.amountCents).toBe(disjointQbi);

          expect(merged.importWarnings.some((w) => w.filename === "Carryover Ledger")).toBe(true);
          expect(merged.importWarnings.some((w) => w.filename === "Foreign Tax Credit")).toBe(true);
          for (const w of merged.importWarnings) expect(w.message).not.toMatch(/\$\d/);

          const twice = mergeDraftBatch(
            {
              taxInput: merged.taxInput,
              audit: merged.audit,
              fileKeys: merged.fileKeys,
              importWarnings: merged.importWarnings,
              totalCostUsd: merged.totalCostUsd,
            },
            batch,
          );
          expect(twice.stats.changed).toBe(false);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("property: applyCarryforwardImport never produces scalar-ledger contradictions while conserving non-conflicting rows", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TY2025_PLUS),
        fc.integer({ min: 100, max: 2_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 100, max: 2_000_000 }),
        fc.integer({ min: 100, max: 500_000 }),
        (taxYear, st1, delta, qbi2, ftc2) => {
          const priorTaxYear = taxYear - 1;
          const sink: { carryforwards?: PriorYearCarryforward[]; carryforwardTaxInput?: Partial<TaxReturnInputDraft>; taxYear?: TaxYear } =
            { taxYear };
          const warnings: string[] = [];

          applyCarryforwardImport(sink, baseCarryforward(priorTaxYear, { shortTermLossCarryforwardCents: st1 }), {}, (m) =>
            warnings.push(m),
          );
          applyCarryforwardImport(
            sink,
            baseCarryforward(priorTaxYear, { shortTermLossCarryforwardCents: st1 + delta }),
            {
              carryoverLedger: makeLedger(priorTaxYear, [
                { kind: "shortTerm", amountCents: st1 + delta, provenance: "user_attested" },
                { kind: "qbi", amountCents: qbi2, provenance: "user_attested" },
              ]),
              foreignTaxCreditVintages: [{ taxYear: priorTaxYear, amountCents: ftc2, basket: "passive" }],
            },
            (m) => warnings.push(m),
          );

          const draft = sink.carryforwardTaxInput;
          expect(draft?.priorShortTermLossCarryforwardCents).toBe(st1);
          expect(draft?.priorQbiLossCarryforwardCents).toBe(qbi2);
          const stRows = (draft?.carryoverLedger?.entries ?? []).filter((e) => e.kind === "shortTerm");
          if (stRows.length > 0) {
            const stSum = stRows.reduce((acc, r) => acc + r.amountCents, 0);
            expect(stSum).toBe(st1);
          }
          expect(draft?.carryoverLedger?.entries.find((e) => e.kind === "qbi")?.amountCents).toBe(qbi2);
          expect(draft?.foreignTaxCreditVintages).toEqual([{ taxYear: priorTaxYear, amountCents: ftc2, basket: "passive" }]);
          expect(CarryoverLedgerSchema.safeParse(draft?.carryoverLedger).success).toBe(true);
          expect(warnings.length).toBeGreaterThan(0);
          for (const w of warnings) expect(w).not.toMatch(/\$\d/);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("property: workspace importCarryforwardJson merges matchingLedger with overwrite_incoming, preserves unrelated rows, and respects schema caps", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TY2025_PLUS),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 100, max: 500_000 }),
        fc.boolean(),
        (taxYear, existingQbi, existingSt, incomingSt, existingFtc, incomingFtc, clearSt) => {
          const priorTaxYear = taxYear - 1;
          const existing: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            priorShortTermLossCarryforwardCents: existingSt,
            priorQbiLossCarryforwardCents: existingQbi,
            carryoverLedger: makeLedger(
              priorTaxYear,
              [
                { kind: "qbi", amountCents: existingQbi, provenance: "user_attested" },
                { kind: "shortTerm", amountCents: existingSt, provenance: "user_attested" },
              ],
              { expectedDocuments: [{ form: "brokerage", issuer: "Existing Broker" }] },
            ),
            foreignTaxCreditVintages: [{ taxYear: priorTaxYear - 1, amountCents: existingFtc, basket: "passive" }],
          };
          const incomingPayload = {
            schemaVersion: 1,
            priorTaxYear,
            ...(clearSt ? { shortTermLossCarryforwardCents: 0 } : { shortTermLossCarryforwardCents: incomingSt }),
            carryoverLedger: makeLedger(priorTaxYear, [{ kind: "shortTerm", amountCents: incomingSt, provenance: "user_attested" }], {
              expectedDocuments: [
                { form: "brokerage", issuer: "Existing Broker" },
                { form: "interest", issuer: "New Bank" },
              ],
            }),
            foreignTaxCreditVintages: [{ taxYear: priorTaxYear, amountCents: incomingFtc, basket: "general" }],
          };

          const result = importCarryforwardJson(existing, JSON.stringify(incomingPayload));
          expect(result.ok).toBe(true);
          if (!result.ok) return;

          expect(TaxReturnInputSchema.safeParse(result.nextInput).success).toBe(true);
          const ledger = result.nextInput.carryoverLedger;
          expect(CarryoverLedgerSchema.safeParse(ledger).success).toBe(true);
          expect(ledger?.entries.find((e) => e.kind === "qbi")?.amountCents).toBe(existingQbi);
          if (clearSt) {
            expect(ledger?.entries.some((e) => e.kind === "shortTerm")).toBe(false);
            expect(result.nextInput.priorShortTermLossCarryforwardCents).toBe(0);
          } else {
            expect(ledger?.entries.find((e) => e.kind === "shortTerm")?.amountCents).toBe(incomingSt);
            expect(result.nextInput.priorShortTermLossCarryforwardCents).toBe(incomingSt);
          }
          expect(ledger?.expectedDocuments).toEqual([
            { form: "brokerage", issuer: "Existing Broker" },
            { form: "interest", issuer: "New Bank" },
          ]);
          expect((ledger?.warnings.length ?? 0) > 0 && (ledger?.warnings.length ?? 0) <= 32).toBe(true);
          expect(result.nextInput.foreignTaxCreditVintages).toEqual([
            { taxYear: priorTaxYear - 1, amountCents: existingFtc, basket: "passive" },
            { taxYear: priorTaxYear, amountCents: incomingFtc, basket: "general" },
          ]);
        },
      ),
      { numRuns: 40 },
    );
  });
});
