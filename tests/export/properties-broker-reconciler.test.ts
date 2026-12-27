import { describe, expect, it } from "vitest";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import {
  BROKER_DISPLAY_NAMES,
  brokerFromName,
  readCsv,
  VALIDATED_BROKERS,
  type ValidatedBroker,
  validateBrokerCsv,
  validateBrokerRows,
  validateBrokerTxf,
} from "../../src/parsers/index.js";
import { form8949AdjustmentCents, form8949AdjustmentCode, form8949GainLossCents } from "../../src/tax/core/capital-adjustments.js";
import {
  type CapitalAcquisition,
  type CapitalLot,
  type EquityCompFact,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type W2,
} from "../../src/tax/core/schemas.js";
import { assignWalletBasis, walletKey } from "../../src/tax/crypto-1099da-lots.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyEquityCompFixes, reconcileEquityComp } from "../../src/tax/equity-comp-reconciler.js";
import { type BrokerCase, buildBrokerFixture, generateLotSpecs } from "../helpers/properties-broker-import-parity-helpers.js";
import {
  BROKER_CASES,
  cryptoPortfolio,
  equityCase,
  halfUp,
  MICRO,
  oracleMissingBasis,
  oracleOrdinary,
  oracleWallet,
  plusYears,
  seedRng,
  total,
  WALLETS,
  wealthfrontRows,
} from "../helpers/properties-broker-reconciler-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

describe("Rev. Proc. 2024-28 per-wallet 1099-DA basis matcher", () => {
  it("matches the oracle FIFO, HIFO and Specific ID picks and never crosses a wallet or asset", () => {
    runProperty({
      name: "wallet-lot-matcher-oracle",
      runs: 600,
      baseSeed: 0xda_2024,
      generate: cryptoPortfolio,
      check: (p) => {
        const result = assignWalletBasis(p.lots, p.acquisitions, { method: p.method, specificIds: p.specificIds });
        expect(result.assignments.map((a) => ({ disposalId: a.disposalId, acquisitionId: a.acquisitionId, units: a.microUnits }))).toEqual(
          oracleWallet(p),
        );
        const missing = result.shortfalls.flatMap((s) =>
          s.missingBasisAcquisitionId
            ? [{ disposalId: s.disposalId, acquisitionId: s.missingBasisAcquisitionId, units: s.microUnits }]
            : [],
        );
        expect(missing).toEqual(oracleMissingBasis(p));
        const byId = new Map(p.acquisitions.map((a) => [a.id, a]));
        const lotById = new Map(p.lots.map((l) => [l.id, l]));
        for (const a of result.assignments) {
          const acquisition = byId.get(a.acquisitionId)!;
          const sale = lotById.get(a.disposalId)!;
          expect(walletKey(acquisition.broker, acquisition.accountId)).toBe(walletKey(sale.broker, sale.accountId));
          expect(acquisition.symbol).toBe(sale.symbol);
          expect(acquisition.dateAcquired <= sale.dateSold!).toBe(true);
        }
      },
    });
  });

  it("conserves units, proceeds and basis to the cent and leaves other lots untouched", () => {
    runProperty({
      name: "wallet-lot-matcher-conservation",
      runs: 600,
      baseSeed: 0xda_0001,
      generate: cryptoPortfolio,
      check: (p) => {
        const result = assignWalletBasis(p.lots, p.acquisitions, { method: p.method, specificIds: p.specificIds });
        expect(total(result.lots.map((l) => l.proceedsCents))).toBe(total(p.lots.map((l) => l.proceedsCents)));
        for (const acquisition of p.acquisitions) {
          const units = Math.round((acquisition.quantity ?? 0) * MICRO);
          const taken = result.assignments.filter((a) => a.acquisitionId === acquisition.id);
          const unknown = result.shortfalls.filter((s) => s.missingBasisAcquisitionId === acquisition.id);
          let cumulative = total(unknown.map((s) => s.microUnits));
          if (acquisition.costBasisCents === undefined) expect(taken).toEqual([]);
          let cumulativeCents = 0;
          for (const a of taken) {
            cumulative += a.microUnits;
            cumulativeCents += a.costBasisCents;
            expect(cumulativeCents).toBe(halfUp(acquisition.costBasisCents ?? 0, cumulative, units));
          }
          const rest = result.remaining.find((r) => r.acquisitionId === acquisition.id)!;
          expect(rest.microUnits + cumulative).toBe(units);
          if (acquisition.costBasisCents === undefined) expect(rest.costBasisCents).toBeUndefined();
          else expect((rest.costBasisCents ?? 0) + cumulativeCents).toBe(acquisition.costBasisCents);
        }
        for (const sale of p.lots) {
          const rows = [...result.assignments, ...result.shortfalls].filter((row) => row.disposalId === sale.id);
          if (rows.length === 0) {
            expect(result.lots).toContain(sale);
            continue;
          }
          expect(total(rows.map((row) => row.microUnits))).toBe(Math.round((sale.quantity ?? 0) * MICRO));
          expect(total(rows.map((row) => row.proceedsCents))).toBe(sale.proceedsCents);
          const outRows = result.lots.filter((l) => l.id === sale.id || l.id.startsWith(`${sale.id}#lot-`));
          expect(total(outRows.map((l) => l.adjustmentCents ?? 0))).toBe(sale.adjustmentCents ?? 0);
          for (const row of result.assignments.filter((a) => a.disposalId === sale.id)) {
            const out = result.lots.find((l) => l.id === row.rowId)!;
            expect(out.costBasisCents).toBe(row.costBasisCents);
            expect(out.dateAcquired).toBe(row.acquiredDate);
            expect(out.term).toBe(sale.dateSold! > plusYears(row.acquiredDate, 1) ? "long" : "short");
          }
        }
        expect(result.lots.slice(0, p.lots.length).map((l) => l.id)).toEqual(p.lots.map((l) => l.id));
        expect(TaxReturnInputSchema.parse({ taxYear: 2025, capitalLots: result.lots }).capitalLots).toHaveLength(result.lots.length);
      },
    });
  });

  it("gives each wallet the same answer when every other wallet is removed", () => {
    runProperty({
      name: "wallet-lot-matcher-isolation",
      runs: 400,
      baseSeed: 0xda_0002,
      generate: (rng) => ({ p: cryptoPortfolio(rng), wallet: rng.pick(WALLETS) }),
      check: ({ p, wallet }) => {
        const key = walletKey(wallet.broker, wallet.accountId);
        const only = <T extends { broker: string; accountId?: string }>(rows: readonly T[]) =>
          rows.filter((row) => walletKey(row.broker, row.accountId) === key);
        const full = assignWalletBasis(p.lots, p.acquisitions, { method: p.method, specificIds: p.specificIds });
        const alone = assignWalletBasis(only(p.lots), only(p.acquisitions), { method: p.method, specificIds: p.specificIds });
        expect(full.assignments.filter((a) => a.wallet === key)).toEqual(alone.assignments);
        const missing = (result: typeof full, lots: typeof p.lots) =>
          result.shortfalls.filter((s) => s.wallet === key).map(({ lotIndex, ...row }) => ({ ...row, lot: lots[lotIndex] }));
        expect(missing(full, p.lots)).toEqual(missing(alone, only(p.lots)));
      },
    });
  });

  it("assigns nothing new when FIFO or HIFO runs again on its own filled output", () => {
    runProperty({
      name: "wallet-lot-matcher-idempotent",
      runs: 400,
      baseSeed: 0xda_0005,
      generate: (rng) => cryptoPortfolio(rng),
      check: (p) => {
        const acquisitions = p.acquisitions;
        const options = { method: p.method };
        const first = assignWalletBasis(p.lots, acquisitions, options);
        const second = assignWalletBasis(first.lots, acquisitions, options);
        expect(second.assignments).toEqual([]);
        expect(second.lots).toEqual(first.lots);
        expect(second.remaining).toEqual(first.remaining);
      },
    });
  });

  it("splits a disposal across lots by date with exact cents and reports the shortfall", () => {
    const acquisitions: CapitalAcquisition[] = [
      {
        id: "a1",
        broker: "Coinbase",
        accountId: "main",
        description: "BTC",
        symbol: "BTC",
        quantity: 1,
        dateAcquired: "2023-02-01",
        costBasisCents: 2_000_000,
      },
      {
        id: "a2",
        broker: "Coinbase",
        accountId: "main",
        description: "BTC",
        symbol: "BTC",
        quantity: 1,
        dateAcquired: "2025-01-10",
        costBasisCents: 9_000_001,
      },
      {
        id: "x",
        broker: "Coinbase",
        accountId: "vault",
        description: "BTC",
        symbol: "BTC",
        quantity: 5,
        dateAcquired: "2020-01-01",
        costBasisCents: 100,
      },
    ];
    const sale: CapitalLot = {
      id: "d1",
      source: "crypto",
      broker: "Coinbase",
      accountId: "main",
      description: "BTC",
      symbol: "BTC",
      quantity: 2.5,
      term: "short",
      covered: false,
      reportedOn1099B: true,
      dateSold: "2025-03-01",
      proceedsCents: 25_000_000,
      costBasisCents: 0,
      washSaleDisallowedCents: 0,
    };
    const fifo = assignWalletBasis([sale], acquisitions);
    expect(fifo.lots.map((l) => [l.id, l.quantity, l.proceedsCents, l.costBasisCents, l.dateAcquired, l.term])).toEqual([
      ["d1", 1, 10_000_000, 2_000_000, "2023-02-01", "long"],
      ["d1#lot-2", 1, 10_000_000, 9_000_001, "2025-01-10", "short"],
      ["d1#lot-3", 0.5, 5_000_000, 0, undefined, "short"],
    ]);
    expect(fifo.shortfalls).toEqual([
      {
        disposalId: "d1",
        lotIndex: 0,
        rowId: "d1#lot-3",
        wallet: walletKey("Coinbase", "main"),
        assetKey: "BTC",
        microUnits: 500_000,
        proceedsCents: 5_000_000,
      },
    ]);
    const hifo = assignWalletBasis([sale], acquisitions, { method: "hifo" });
    expect(hifo.assignments.map((a) => a.acquisitionId)).toEqual(["a2", "a1"]);
    const specific = assignWalletBasis([sale], acquisitions, { specificIds: { d1: ["x", "a2"] } });
    expect(specific.assignments.map((a) => [a.acquisitionId, a.microUnits])).toEqual([["a2", 1_000_000]]);
  });
});

describe("RSU / ESPP / ISO / NSO basis reconciler", () => {
  it("computes ordinary income from the plan rules and conserves ordinary plus capital gain", () => {
    runProperty({
      name: "equity-comp-conservation",
      runs: 800,
      baseSeed: 0xe9_0423,
      generate: (rng) => Array.from({ length: rng.int(1, 6) }, (_, index) => equityCase(rng, index)),
      check: (cases) => {
        const input = { capitalLots: cases.map((c) => c.lot), equityCompFacts: cases.map((c) => c.fact), w2s: [] as W2[] };
        const reconciliation = reconcileEquityComp(input);
        const fixed = applyEquityCompFixes(input);
        cases.forEach((c, index) => {
          const entry = reconciliation.lots[index]!;
          const ordinary = oracleOrdinary(c);
          if (ordinary === undefined) {
            expect(entry.status).toBe("skipped");
            return;
          }
          expect(entry.ordinaryIncomeCents).toBe(ordinary);
          const actualCost = halfUp(c.fact.actualCostCents, Math.round(c.lot.quantity! * MICRO), Math.round(c.fact.quantity! * MICRO));
          expect(entry.correctBasisCents).toBe(actualCost + ordinary);
          const after = fixed.capitalLots[index]!;
          const adjustment = form8949AdjustmentCents(after);
          const adjustedGain = form8949GainLossCents(after.proceedsCents, after.costBasisCents, adjustment);
          expect(ordinary + adjustedGain).toBe(c.lot.proceedsCents - actualCost);
          expect(form8949AdjustmentCode(after)).toBe(adjustment === 0 ? "" : "B");
        });
        expect(reconcileEquityComp(fixed).fixes).toEqual([]);
        expect(applyEquityCompFixes(fixed)).toBe(fixed);
      },
    });
  });

  it("moves Schedule D by exactly the fixed Code B adjustments and clears the warning", () => {
    runProperty({
      name: "equity-comp-return-parity",
      runs: 60,
      baseSeed: 0xe9_0001,
      generate: (rng) => Array.from({ length: rng.int(1, 5) }, (_, index) => equityCase(rng, index)),
      check: (cases) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          capitalLots: cases.map((c) => c.lot),
          equityCompFacts: cases.map((c) => c.fact),
        };
        const parsed = TaxReturnInputSchema.parse(draft);
        const fixes = reconcileEquityComp(parsed).fixes;
        const before = calculateReturn(draft);
        const after = calculateReturn(applyEquityCompFixes(parsed));
        const net = (r: typeof before) => r.federal.scheduleD.netShortTermGainLossCents + r.federal.scheduleD.netLongTermGainLossCents;
        expect(net(after) - net(before)).toBe(total(fixes.map((f) => f.neededAdjustmentCents - f.currentAdjustmentCents)));
        expect(after.invariants).toEqual([]);
        const flagged = (r: typeof before) => r.warnings.filter((w) => w.code === "EQUITY_COMP_BASIS_MISMATCH").length;
        expect(flagged(before)).toBe(fixes.length);
        expect(flagged(after)).toBe(0);
      },
    });
  });

  it("fixes a $0-basis RSU sale against the W-2 Box 14 memo", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 20_000_000,
          box2FedWithheldCents: 0,
          box14Items: [{ code: "RSU", amountCents: 1_500_000 }],
        },
      ],
      capitalLots: [
        {
          id: "rsu-1",
          source: "1099-b",
          broker: "Morgan Stanley",
          description: "100 ACME",
          quantity: 100,
          term: "short",
          covered: false,
          dateAcquired: "2025-03-15",
          dateSold: "2025-08-01",
          proceedsCents: 1_600_000,
          costBasisCents: 0,
          washSaleDisallowedCents: 0,
        },
      ],
      equityCompFacts: [
        { id: "v1", lotId: "rsu-1", plan: "rsu", acquiredDate: "2025-03-15", quantity: 100, acquisitionFmvCents: 1_500_000 },
      ],
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const [entry] = reconcileEquityComp(parsed).lots;
    expect(entry).toMatchObject({
      status: "fix",
      ordinaryIncomeCents: 1_500_000,
      doubleTaxedCents: 1_500_000,
      neededAdjustmentCents: -1_500_000,
    });
    const fixedLot = applyEquityCompFixes(parsed).capitalLots[0]!;
    expect(fixedLot.esppOrdinaryIncomeCents).toBe(1_500_000);
    expect(form8949AdjustmentCode(fixedLot)).toBe("B");
    expect(calculateReturn(applyEquityCompFixes(parsed)).federal.scheduleD.netShortTermGainLossCents).toBe(100_000);
    expect(calculateReturn(draft).warnings.map((w) => w.code)).toContain("EQUITY_COMP_BASIS_MISMATCH");
    expect(calculateReturn(draft).warnings.map((w) => w.code)).not.toContain("EQUITY_COMP_W2_INCOME_UNCONFIRMED");
  });

  it("applies Form 3922 and Form 3921 qualifying and disqualifying rules", () => {
    const base = { source: "1099-b" as const, broker: "E*Trade", description: "ACME", quantity: 10, term: "long" as const, covered: true };
    const lots: CapitalLot[] = [
      {
        ...base,
        id: "espp-q",
        dateAcquired: "2023-01-31",
        dateSold: "2025-06-01",
        proceedsCents: 200_000,
        costBasisCents: 85_000,
        washSaleDisallowedCents: 0,
      },
      {
        ...base,
        id: "espp-d",
        dateAcquired: "2025-01-31",
        dateSold: "2025-06-01",
        proceedsCents: 90_000,
        costBasisCents: 85_000,
        washSaleDisallowedCents: 0,
      },
      {
        ...base,
        id: "iso-q",
        dateAcquired: "2023-03-01",
        dateSold: "2025-06-01",
        proceedsCents: 500_000,
        costBasisCents: 100_000,
        washSaleDisallowedCents: 0,
      },
      {
        ...base,
        id: "iso-d",
        dateAcquired: "2025-01-02",
        dateSold: "2025-06-01",
        proceedsCents: 250_000,
        costBasisCents: 100_000,
        washSaleDisallowedCents: 0,
      },
    ];
    const espp = {
      plan: "espp" as const,
      quantity: 10,
      actualCostCents: 85_000,
      acquisitionFmvCents: 110_000,
      grantFmvCents: 100_000,
      grantDateOptionPriceCents: 85_000,
    };
    const iso = { plan: "iso" as const, quantity: 10, actualCostCents: 100_000, acquisitionFmvCents: 400_000, grantDate: "2022-01-01" };
    const result = reconcileEquityComp({
      w2s: [],
      capitalLots: lots,
      equityCompFacts: [
        { ...espp, id: "f1", lotId: "espp-q", grantDate: "2022-08-01", acquiredDate: "2023-01-31" },
        { ...espp, id: "f2", lotId: "espp-d", grantDate: "2024-08-01", acquiredDate: "2025-01-31" },
        { ...iso, id: "f3", lotId: "iso-q", acquiredDate: "2023-03-01" },
        { ...iso, id: "f4", lotId: "iso-d", acquiredDate: "2025-01-02" },
      ],
    });
    expect(result.lots.map((l) => [l.lotId, l.disposition, l.ordinaryIncomeCents, l.correctBasisCents, l.status])).toEqual([
      ["espp-q", "qualifying", 15_000, 100_000, "fix"],
      ["espp-d", "disqualifying", 25_000, 110_000, "fix"],
      ["iso-q", "qualifying", 0, 100_000, "ok"],
      ["iso-d", "disqualifying", 150_000, 250_000, "fix"],
    ]);
  });

  it("needs more than the full anniversary for a qualifying disposition, counting Feb 29 forward", () => {
    const sale = (id: string, dateAcquired: string, dateSold: string): CapitalLot => ({
      id,
      source: "1099-b",
      broker: "E*Trade",
      description: "ACME",
      quantity: 1,
      term: "long",
      covered: true,
      dateAcquired,
      dateSold,
      proceedsCents: 50_000,
      costBasisCents: 10_000,
      washSaleDisallowedCents: 0,
    });
    const fact = (lotId: string, grantDate: string, acquiredDate: string): EquityCompFact => ({
      id: `f-${lotId}`,
      lotId,
      plan: "iso",
      grantDate,
      acquiredDate,
      quantity: 1,
      actualCostCents: 10_000,
      acquisitionFmvCents: 30_000,
    });
    const result = reconcileEquityComp({
      w2s: [],
      capitalLots: [
        sale("on", "2023-06-01", "2024-06-01"),
        sale("after", "2023-06-01", "2024-06-02"),
        sale("leap", "2020-02-29", "2021-03-01"),
      ],
      equityCompFacts: [
        fact("on", "2021-01-01", "2023-06-01"),
        fact("after", "2021-01-01", "2023-06-01"),
        fact("leap", "2018-01-01", "2020-02-29"),
      ],
    });
    expect(result.lots.map((l) => [l.lotId, l.disposition])).toEqual([
      ["on", "disqualifying"],
      ["after", "qualifying"],
      ["leap", "qualifying"],
    ]);
  });

  it("flags NSO income missing from W-2 Box 12 Code V and skips lots it cannot settle", () => {
    const lot: CapitalLot = {
      id: "nso-1",
      source: "1099-b",
      broker: "Fidelity",
      description: "ACME",
      quantity: 5,
      term: "short",
      covered: true,
      dateAcquired: "2025-02-01",
      dateSold: "2025-05-01",
      proceedsCents: 60_000,
      costBasisCents: 10_000,
      washSaleDisallowedCents: 0,
    };
    const nso: EquityCompFact = {
      id: "n1",
      lotId: "nso-1",
      plan: "nso",
      quantity: 5,
      actualCostCents: 10_000,
      acquisitionFmvCents: 50_000,
    };
    const draft: TaxReturnInputDraft = { taxYear: 2025, capitalLots: [lot], equityCompFacts: [nso] };
    expect(calculateReturn(draft).warnings.map((w) => w.code)).toContain("EQUITY_COMP_W2_INCOME_UNCONFIRMED");
    const withV: TaxReturnInputDraft = {
      ...draft,
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 9_000_000,
          box2FedWithheldCents: 0,
          box12: [{ code: "V", amountCents: 40_000 }],
        },
      ],
    };
    expect(calculateReturn(withV).warnings.map((w) => w.code)).not.toContain("EQUITY_COMP_W2_INCOME_UNCONFIRMED");
    const result = reconcileEquityComp({
      w2s: [],
      capitalLots: [
        { ...lot, quantity: 6 },
        { ...lot, id: "adj", adjustmentCents: 5, adjustmentCode: "B" },
      ],
      equityCompFacts: [nso, { ...nso, id: "n2", lotId: "adj" }, { ...nso, id: "n3", lotId: "missing" }, { ...nso, id: "n4" }],
    });
    expect(result.lots.map((l) => l.reason)).toEqual(["quantity_exceeds_fact", "broker_adjusted", "lot_not_found", "duplicate_fact"]);
  });
});

describe("broker export dialect validation", () => {
  it("accepts every supported broker's CSV and XLSX layout with exact totals", () => {
    runProperty({
      name: "broker-export-validation",
      runs: 40,
      baseSeed: 0xb4_0001,
      generate: (rng) => ({ seed: rng.int(1, 2 ** 30), count: rng.int(1, 15) }),
      check: ({ seed, count }) => {
        for (const [broker, label] of Object.entries(BROKER_CASES) as [Exclude<ValidatedBroker, "wealthfront">, BrokerCase][]) {
          const fixture = buildBrokerFixture(label, generateLotSpecs(seedRng(seed), count, false));
          const csv = validateBrokerCsv(fixture.csv, broker, `${broker}.csv`);
          const xlsx = validateBrokerRows(
            fixture.sheets[0]!.rows.map((row) => row.map((cell) => (cell === null ? "" : String(cell)))),
            broker,
            "xlsx",
          );
          for (const result of [csv, xlsx]) {
            expect(result.issues).toEqual([]);
            expect(result.lotCount).toBe(count);
            expect(result.proceedsCents).toBe(fixture.expectedProceedsCents);
            expect(result.costBasisCents).toBe(fixture.expectedBasisCents);
            expect(result.washSaleCents).toBe(fixture.expectedWashCents);
          }
        }
        const wealthfront = wealthfrontRows(seedRng(seed));
        const result = validateBrokerRows(wealthfront.rows, "wealthfront", "xlsx");
        expect(result.issues).toEqual([]);
        expect([result.proceedsCents, result.costBasisCents, result.washSaleCents]).toEqual([
          wealthfront.proceeds,
          wealthfront.basis,
          wealthfront.wash,
        ]);
      },
    });
  });

  it("reports a missing column, a mismatched dialect and an unreadable TXF", () => {
    const fixture = buildBrokerFixture("Fidelity", generateLotSpecs(seedRng(7), 3, false));
    const rows = readCsv(fixture.csv);
    const proceedsAt = rows[0]!.indexOf("Proceeds");
    const dropped = rows.map((row) => row.filter((_, index) => index !== proceedsAt));
    const missing = validateBrokerRows(dropped, "fidelity", "csv");
    expect(missing.ok).toBe(false);
    expect(missing.missingColumns).toEqual(["proceeds"]);
    expect(validateBrokerCsv(fixture.csv, "schwab").issues.map((issue) => issue.code)).toEqual(["dialect_mismatch"]);
    expect(validateBrokerTxf("not a txf", "vanguard").issues.map((issue) => issue.code)).toEqual(["parse_failed"]);
    expect(VALIDATED_BROKERS.map((broker) => brokerFromName(BROKER_DISPLAY_NAMES[broker]))).toEqual([...VALIDATED_BROKERS]);
  });

  it("validates a TXF export round trip to the same totals", () => {
    const lots: CapitalLot[] = generateLotSpecs(seedRng(11), 6, false).map((spec, index) => ({
      id: `t-${index}`,
      source: "1099-b",
      broker: "Vanguard",
      description: spec.name,
      term: spec.term,
      covered: true,
      dateAcquired: spec.acquired,
      dateSold: spec.sold,
      proceedsCents: spec.proceedsCents,
      costBasisCents: spec.basisCents,
      washSaleDisallowedCents: 0,
    }));
    const input = TaxReturnInputSchema.parse({ taxYear: 2025, capitalLots: lots });
    const result = validateBrokerTxf(exportTxf(input, calculateReturn(input)), "vanguard");
    expect(result.issues).toEqual([]);
    expect(result.lotCount).toBe(lots.length);
    expect(result.proceedsCents).toBe(total(lots.map((l) => l.proceedsCents)));
    expect(result.costBasisCents).toBe(total(lots.map((l) => l.costBasisCents)));
  });
});
