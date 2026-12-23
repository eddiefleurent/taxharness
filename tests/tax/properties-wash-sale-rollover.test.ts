import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildCarryforwardFromReturn } from "../../src/parsers/carryforward.js";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, TaxYearSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form8949Lots } from "../../src/tax/form-8949-allocation.js";
import { applyWashSaleRollover, type PriorDeferredWash } from "../../src/tax/wash-sale-rollover.js";

const MICRO = 1_000_000;

function jdn(y: number, m: number, d: number): number {
  const a = Math.floor((14 - m) / 12);
  const yy = y + 4800 - a;
  const mm = m + 12 * a - 3;
  return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
}

function fromJdn(j: number): [number, number, number] {
  const a = j + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  return [100 * b + d - 4800 + Math.floor(m / 10), m + 3 - 12 * Math.floor(m / 10), e - Math.floor((153 * m + 2) / 5) + 1];
}

const pad = (n: number, w: number) => String(n).padStart(w, "0");
const iso = (j: number) => {
  const [y, m, d] = fromJdn(j);
  return `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
};
const leap = (y: number) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

function heldLongTerm(acquiredJ: number, soldJ: number): boolean {
  const [y, m, d] = fromJdn(acquiredJ + 1);
  const anniversary = m === 2 && d === 29 && !leap(y + 1) ? jdn(y + 1, 3, 1) : jdn(y + 1, m, d);
  return soldJ >= anniversary;
}

const base = (taxYear: number): TaxReturnInputDraft => ({
  taxYear: TaxYearSchema.parse(taxYear),
  filingStatus: "single",
  state: "NC",
  roundingMode: "cents",
});
const sale = (id: string, account: string, quantity: number, acquired: number, sold: number, proceeds: number, cost: number) => ({
  id,
  source: "1099-b" as const,
  broker: account,
  accountId: account,
  description: "XYZ Corp",
  symbol: "XYZ",
  quantity,
  term: "short" as const,
  covered: true,
  washSaleDisallowedCents: 0,
  dateAcquired: iso(acquired),
  dateSold: iso(sold),
  proceedsCents: proceeds,
  costBasisCents: cost,
});

const scenario = fc
  .record({
    year: fc.constantFrom(2023, 2024),
    lossSoldOffset: fc.integer({ min: 31, max: 333 }),
    held: fc.integer({ min: 1, max: 800 }),
    gap: fc.integer({ min: -30, max: 30 }),
    lossShares: fc.integer({ min: 1, max: 40 }),
    replacementShares: fc.integer({ min: 1, max: 50 }),
    lossCents: fc.integer({ min: 100_000, max: 5_000_000 }),
    firstSellShares: fc.integer({ min: 1, max: 50 }),
    firstSellDay: fc.integer({ min: 0, max: 364 }),
    secondSellDay: fc.integer({ min: 0, max: 364 }),
  })
  .map((s) => ({ ...s, firstSellShares: Math.min(s.firstSellShares, s.replacementShares) }));

interface Scenario {
  year: number;
  lossSoldOffset: number;
  held: number;
  gap: number;
  lossShares: number;
  replacementShares: number;
  lossCents: number;
  firstSellShares: number;
  firstSellDay: number;
  secondSellDay: number;
}

function priorYear(s: Scenario) {
  const sold = jdn(s.year, 1, 1) + s.lossSoldOffset;
  const acquired = sold - s.held;
  const replacement = sold + s.gap;
  const input = {
    ...base(s.year),
    capitalLots: [sale("loss", "A1", s.lossShares, acquired, sold, 1_000_000, 1_000_000 + s.lossCents)],
    capitalAcquisitions: [
      {
        id: "buy",
        broker: "A2",
        accountId: "A2",
        description: "XYZ Corp",
        symbol: "XYZ",
        quantity: s.replacementShares,
        dateAcquired: iso(replacement),
        costBasisCents: 500_000,
      },
    ],
  };
  const result = calculateReturn(input);
  return { input, result, sold, acquired, replacement, tackedJ: replacement - (sold - acquired) };
}

function sellReplacement(year: number, shares: number, replacement: number, day: number, extra = {}) {
  return { ...sale("rep", "A2", shares, replacement, jdn(year, 1, 1) + day, 2_000_000, 900_000), ...extra };
}

const washRows = (ledger: { entries: { kind: string; amountCents: number; wash?: { microShares: number } | undefined }[] }) =>
  ledger.entries.filter((row) => row.kind === "wash");

describe("prior-year deferred wash-sale basis rollover", () => {
  it("conserves every deferred cent across two years of partial sales and tacks the §1223(3) holding period", () => {
    fc.assert(
      fc.property(scenario, (s) => {
        const prior = priorYear(s);
        const deferred = prior.result.federal.scheduleD.washSaleChains?.deferred ?? [];
        const matchedMicro = Math.min(s.lossShares, s.replacementShares) * MICRO;
        expect(deferred.map((d) => [d.microShares, d.tackedAcquiredDate, d.replacementAcquiredDate])).toEqual([
          [matchedMicro, iso(prior.tackedJ), iso(prior.replacement)],
        ]);
        const original = BigInt(deferred[0]?.basisAdjustmentCents ?? 0);
        const seed = rollForward(prior.result, TaxReturnInputSchema.parse(prior.input));
        const lot = sellReplacement(s.year + 1, s.firstSellShares, prior.replacement, s.firstSellDay);
        const first = { ...seed, capitalLots: [lot] };
        const withLedger = calculateReturn(first);
        const without = calculateReturn({ ...first, carryoverLedger: undefined });
        const roll = withLedger.federal.scheduleD.washSaleRollover;
        if (!roll) throw new Error("rollover summary missing");
        const soldMicro = s.firstSellShares * MICRO;
        const appliedMicro = Math.min(soldMicro, matchedMicro);
        expect(roll.applied.reduce((n, a) => n + a.microShares, 0)).toBe(appliedMicro);
        const a1 = BigInt(roll.appliedBasisAdjustmentCents);
        expect((a1 * BigInt(matchedMicro) - original * BigInt(appliedMicro)) ** 2n <= BigInt(matchedMicro) ** 2n).toBe(true);
        expect(BigInt(withLedger.federal.scheduleD.combinedCapitalGainLossCents)).toBe(
          BigInt(without.federal.scheduleD.combinedCapitalGainLossCents) - a1,
        );
        for (const a of roll.applied) {
          expect(a.tackedAcquiredDate).toBe(iso(prior.tackedJ));
          expect(a.term).toBe(heldLongTerm(prior.tackedJ, jdn(s.year + 1, 1, 1) + s.firstSellDay) ? "long" : "short");
        }
        const exported = form8949Lots(TaxReturnInputSchema.parse(first), "cents");
        expect(BigInt(exported.reduce((n, l) => n + (l.washBasisAdjustmentCents ?? 0), 0))).toBe(a1);
        expect(exported.filter((l) => l.washBasisAdjustmentCents !== undefined).map((l) => l.dateAcquired)).toEqual(
          roll.applied.map(() => iso(prior.tackedJ)),
        );
        expect(withLedger.invariants).toEqual([]);
        expect(withLedger.warnings.some((w) => w.code === "WASH_SALE_ROLLOVER_APPLIED")).toBe(true);
        const next = rollForward(withLedger, TaxReturnInputSchema.parse(first));
        const carried = washRows(next.carryoverLedger);
        const exportedJson = buildCarryforwardFromReturn(withLedger);
        expect(BigInt(exportedJson.deferredWashSaleBasisCents ?? 0)).toBe(original - a1);
        expect(BigInt(carried.reduce((n, r) => n + r.amountCents, 0))).toBe(original - a1);
        expect(carried.reduce((n, r) => n + (r.wash?.microShares ?? 0), 0)).toBe(matchedMicro - appliedMicro);
        if (s.year + 2 > 2026 || !carried.length) return;
        const left = Math.ceil((matchedMicro - appliedMicro) / MICRO);
        const second = { ...next, capitalLots: [sellReplacement(s.year + 2, left, prior.replacement, s.secondSellDay)] };
        const finalRoll = calculateReturn(second).federal.scheduleD.washSaleRollover;
        const a2 = BigInt(finalRoll?.appliedBasisAdjustmentCents ?? 0);
        const rest = BigInt(finalRoll?.remainingDeferredBasisCents ?? 0);
        expect(a1 + a2 + rest).toBe(original);
        expect(rest).toBe(0n);
      }),
      { numRuns: 60 },
    );
  });

  it("never adds deferred basis again to a sale the broker or user already adjusted", () => {
    fc.assert(
      fc.property(scenario, fc.constantFrom("codeB", "codeW", "manual"), (s, kind) => {
        const prior = priorYear(s);
        const seed = rollForward(prior.result, TaxReturnInputSchema.parse(prior.input));
        const original = prior.result.federal.scheduleD.washSaleChains?.deferredBasisCarryforwardCents ?? 0;
        const adjusted =
          kind === "codeB"
            ? { adjustmentCode: "B", adjustmentCents: -original }
            : kind === "codeW"
              ? { proceedsCents: 800_000, adjustmentCode: "W", adjustmentCents: 50_000 }
              : { washBasisAdjustmentCents: original };
        const lot = sellReplacement(s.year + 1, s.firstSellShares, prior.replacement, s.firstSellDay, adjusted);
        const input = { ...seed, capitalLots: [lot] };
        const result = calculateReturn(input);
        const without = calculateReturn({ ...input, carryoverLedger: undefined });
        const roll = result.federal.scheduleD.washSaleRollover;
        expect(roll?.applied).toEqual([]);
        expect(result.federal.scheduleD.combinedCapitalGainLossCents).toBe(without.federal.scheduleD.combinedCapitalGainLossCents);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((w) => w.code === "WASH_SALE_ROLLOVER_REVIEW")).toBe(true);
        expect(BigInt(roll?.heldBasisCents ?? 0) + BigInt(roll?.remainingDeferredBasisCents ?? 0)).toBe(BigInt(original));
      }),
      { numRuns: 40 },
    );
  });

  it("is idempotent: re-running on rolled lots applies nothing twice", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 1, max: 30 }),
        fc.integer({ min: 0, max: 9_999_999 }),
        (deferredShares, soldShares, cents) => {
          const replacement = jdn(2025, 3, 10);
          const deferred: PriorDeferredWash[] = [
            {
              acquisitionId: "buy",
              lossLotId: "loss",
              securityKey: "XYZ",
              microShares: deferredShares * MICRO,
              basisAdjustmentCents: cents,
              tackedAcquiredDate: "2024-11-02",
              replacementAcquiredDate: iso(replacement),
            },
          ];
          const lots = [sale("rep", "A2", soldShares, replacement, jdn(2026, 6, 1), 3_000_000, 1_000_000)];
          const once = applyWashSaleRollover(lots, deferred);
          const total = (rows: { proceedsCents: number; costBasisCents: number }[], key: "proceedsCents" | "costBasisCents") =>
            rows.reduce((n, r) => n + BigInt(r[key]), 0n);
          expect(total(once.lots, "proceedsCents")).toBe(3_000_000n);
          expect(total(once.lots, "costBasisCents")).toBe(1_000_000n);
          expect(BigInt(once.appliedBasisAdjustmentCents) + BigInt(once.remainingDeferredBasisCents)).toBe(BigInt(cents));
          expect(once.lots.reduce((n, l) => n + Math.round((l.quantity ?? 0) * MICRO), 0)).toBe(soldShares * MICRO);
          const twice = applyWashSaleRollover(once.lots, deferred);
          expect(twice.applied).toEqual([]);
          expect(twice.lots.map((l) => l.washBasisAdjustmentCents ?? 0)).toEqual(once.lots.map((l) => l.washBasisAdjustmentCents ?? 0));
        },
      ),
    );
  });
});
