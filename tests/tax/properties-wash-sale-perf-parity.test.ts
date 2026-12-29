import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import { rateToRational, roundRationalHalfUpToCents } from "../../src/tax/core/money.js";
import { type CapitalAcquisition, type CapitalLot, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { collectWarnings } from "../../src/tax/guards.js";
import { dayNumber, parseDate } from "../../src/tax/holding-period.js";
import { buildReturnProvenance } from "../../src/tax/provenance/line-provenance.js";
import { scheduleDReturnInput } from "../../src/tax/schedule-d.js";
import { applyWashSaleChains, chainedCapitalLots, type WashSaleChainResult } from "../../src/tax/wash-sale-chains.js";
import { buildUndatedIndex, type Holding, hasUndatedReplacement, type Undated } from "../../src/tax/wash-sale-holdings.js";
import { analyzeCrossAccountWashSales, SHARE_SCALE, shareUnits } from "../../src/tax/wash-sale-ledger.js";

function referenceParseDate(value: string): { year: number; month: number; day: number } | undefined {
  const trimmed = value.trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  const us = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})$/.exec(trimmed);
  if (!iso && !us) return undefined;
  let year = Number(iso?.[1] ?? us?.[3]);
  if (us?.[3]?.length === 2) year += year < 70 ? 2000 : 1900;
  const month = Number(iso?.[2] ?? us?.[1]);
  const day = Number(iso?.[3] ?? us?.[2]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return undefined;
  }
  return { year, month, day };
}

function referenceDayNumber(value: string | undefined): number | undefined {
  const date = value && referenceParseDate(value);
  return date ? Date.UTC(date.year, date.month - 1, date.day) / 86_400_000 : undefined;
}

function makeLot(id: string, overrides: Partial<CapitalLot>): CapitalLot {
  return {
    id,
    source: "1099-b",
    broker: "Schwab",
    accountId: "S-1",
    accountType: "Individual",
    description: "ACME Corp",
    symbol: "ACME",
    term: "short",
    covered: true,
    quantity: 10,
    dateAcquired: "2025-01-10",
    dateSold: "2025-02-10",
    proceedsCents: 100_000,
    costBasisCents: 150_000,
    washSaleDisallowedCents: 0,
    ...overrides,
  };
}

function makeReturn(filingStatus: "single" | "mfj" | "mfs", lots: CapitalLot[]): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    taxpayer: { firstName: "Pat", lastName: "Doe", age: 40 },
    w2s: [],
    capitalLots: lots,
    capitalAcquisitions: [],
    roundingMode: "cents",
  } as TaxReturnInputDraft;
}

function emptyChain(lots: CapitalLot[]): WashSaleChainResult {
  return {
    lots,
    links: [],
    deferred: [],
    appliedDisallowedCents: 0,
    deferredBasisCarryforwardCents: 0,
    permanentIraDisallowedCents: 0,
    eligibleIds: new Set(),
  };
}

describe("Wash-sale chain sharing and date parsing parity", () => {
  it("preserves rawChain from scheduleDReturnInput and matches direct capitalWarnings across single, mfj, and mfs with spouse cross-account wash sales", () => {
    const primaryLoss = makeLot("primary-loss", {
      owner: "primary",
      broker: "Schwab",
      accountId: "P-1",
      dateAcquired: "2025-01-05",
      dateSold: "2025-03-01",
      proceedsCents: 80_000,
      costBasisCents: 120_000,
    });
    const spouseReplacement = makeLot("spouse-repl", {
      owner: "spouse",
      broker: "Fidelity",
      accountId: "S-2",
      dateAcquired: "2025-03-10",
      dateSold: "2025-06-01",
      proceedsCents: 140_000,
      costBasisCents: 100_000,
    });
    const spouseLoss = makeLot("spouse-loss", {
      owner: "spouse",
      broker: "Fidelity",
      accountId: "S-2",
      symbol: "BETA",
      description: "BETA Inc",
      dateAcquired: "2025-01-05",
      dateSold: "2025-04-01",
      proceedsCents: 70_000,
      costBasisCents: 100_000,
    });
    const primaryReplacement = makeLot("primary-repl", {
      owner: "primary",
      broker: "Schwab",
      accountId: "P-1",
      symbol: "BETA",
      description: "BETA Inc",
      dateAcquired: "2025-04-10",
      dateSold: "2025-07-01",
      proceedsCents: 110_000,
      costBasisCents: 90_000,
    });
    const lots = [primaryLoss, spouseReplacement, spouseLoss, primaryReplacement];

    for (const status of ["single", "mfj", "mfs"] as const) {
      const draft = makeReturn(status, lots);
      const parsed = TaxReturnInputSchema.parse(draft);
      const includesSpouse = status === "mfj";
      const { chain, rawChain } = scheduleDReturnInput(parsed, includesSpouse);
      const expectedRaw = applyWashSaleChains(parsed.capitalLots, parsed.capitalAcquisitions);
      expect(rawChain).toEqual(expectedRaw);
      if (includesSpouse) {
        expect(chain).toBe(rawChain);
      } else {
        expect(rawChain.links.length).toBeGreaterThan(chain.links.length);
      }

      const result = calculateReturnWithState(draft);
      const directCapitalWarnings = capitalWarnings(parsed.capitalLots, parsed.capitalAcquisitions, !includesSpouse);
      const sharedCapitalWarnings = capitalWarnings(parsed.capitalLots, parsed.capitalAcquisitions, !includesSpouse, rawChain);
      expect(sharedCapitalWarnings).toEqual(directCapitalWarnings);

      const engineCapitalWarnings = result.warnings.filter((w) =>
        [
          "CAPITAL_LOT_INVALID_DATE",
          "CAPITAL_LOT_DATE_ORDER",
          "WASH_SALE_CHAIN_APPLIED",
          "CROSS_ACCOUNT_WASH_SALE_POSSIBLE",
          "FORM_1099_DA_DUPLICATE_DISPOSAL",
          "FORM_1099_DA_PROCEEDS_MISMATCH",
          "FORM_1099_DA_MISSING_BASIS",
        ].includes(w.code),
      );
      expect(engineCapitalWarnings).toEqual(directCapitalWarnings);

      const bypassed = collectWarnings(parsed, parsed.w2s, includesSpouse, emptyChain(parsed.capitalLots));
      expect(bypassed.filter((w) => w.code === "WASH_SALE_CHAIN_APPLIED")).toEqual([]);
      expect(directCapitalWarnings.filter((w) => w.code === "WASH_SALE_CHAIN_APPLIED").length).toBeGreaterThan(0);
    }
  });

  it("reuses precomputed chainedLots in buildReturnProvenance and falls back when omitted", () => {
    const loss = makeLot("loss-1", {
      broker: "Schwab",
      accountId: "A-1",
      dateAcquired: "2025-01-05",
      dateSold: "2025-03-01",
      proceedsCents: 80_000,
      costBasisCents: 110_000,
    });
    const repl = makeLot("repl-1", {
      broker: "Fidelity",
      accountId: "B-2",
      dateAcquired: "2025-03-10",
      dateSold: "2025-06-01",
      proceedsCents: 130_000,
      costBasisCents: 100_000,
    });
    const parsed = TaxReturnInputSchema.parse(makeReturn("single", [loss, repl]));
    const result = calculateReturnWithState(parsed);
    const chainedLots = chainedCapitalLots(parsed);

    const withPrecomputed = buildReturnProvenance(parsed, result, chainedLots);
    const withFallback = buildReturnProvenance(parsed, result);
    expect(withPrecomputed).toEqual(withFallback);

    const withEmptyOverride = buildReturnProvenance(parsed, result, []);
    const emptyLine7 = withEmptyOverride.federal.find((l) => l.form === "Form 1040" && l.line === "7a")!;
    expect(emptyLine7.given.filter((g) => g.id.startsWith("lot."))).toEqual([]);
  });

  it("matches Date.UTC parseDate and dayNumber on all boundary dates", () => {
    const cases = [
      "2024-02-29",
      "2025-02-29",
      "2000-02-29",
      "1900-02-29",
      "2100-02-29",
      "0400-02-29",
      "0100-02-29",
      "0100-01-01",
      "0099-12-31",
      "0050-06-15",
      "0000-01-01",
      "9999-12-31",
      "1970-01-01",
      "1969-12-31",
      "01/15/00",
      "12/31/69",
      "01/01/70",
      "02/29/24",
      "02/29/25",
      "12-31-99",
      "01/15/0050",
      "01/15/0100",
      "2025-00-10",
      "2025-13-01",
      "2025-04-31",
      "2025-02-30",
      "2025-1-5",
      "2024-2-29",
      "2025-2-29",
      "  2025-03-15  ",
      "\t03/15/25\n",
      "VARIOUS",
      "INHERITED",
      "",
      "not-a-date",
    ];
    for (const input of cases) {
      expect(parseDate(input)).toEqual(referenceParseDate(input));
      expect(dayNumber(input)).toBe(referenceDayNumber(input));
    }
    expect(dayNumber(undefined)).toBeUndefined();
  });

  it("matches Date.UTC parseDate and dayNumber across randomized ISO and US date strings", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 9999 }),
        fc.integer({ min: 0, max: 13 }),
        fc.integer({ min: 0, max: 32 }),
        fc.constantFrom("iso", "us4-slash", "us4-dash", "us2-slash", "us2-dash"),
        fc.constantFrom("", " ", "\t"),
        (year, month, day, format, pad) => {
          const y4 = String(year).padStart(4, "0");
          const y2 = String(year % 100).padStart(2, "0");
          const m = String(month).padStart(2, "0");
          const d = String(day).padStart(2, "0");
          const raw =
            format === "iso"
              ? `${y4}-${m}-${d}`
              : format === "us4-slash"
                ? `${m}/${d}/${y4}`
                : format === "us4-dash"
                  ? `${m}-${d}-${y4}`
                  : format === "us2-slash"
                    ? `${m}/${d}/${y2}`
                    : `${m}-${d}-${y2}`;
          const value = `${pad}${raw}${pad}`;
          expect(parseDate(value)).toEqual(referenceParseDate(value));
          expect(dayNumber(value)).toBe(referenceDayNumber(value));
        },
      ),
      { numRuns: 500 },
    );
  });

  it("matches linear undatedReplacement scan across randomized multi-account undated entries", () => {
    const undatedArb = fc.record<Undated>({
      security: fc.constantFrom("VTI", "SPY", "AAPL"),
      account: fc.constantFrom("", "A", "B", "C", "D"),
      soldDay: fc.option(fc.integer({ min: 19_000, max: 20_500 }), { nil: undefined }),
    });
    const saleArb = fc.record({
      security: fc.constantFrom("VTI", "SPY", "AAPL", "QQQ"),
      account: fc.constantFrom("", "A", "B", "C", "D"),
      soldDay: fc.option(fc.integer({ min: 19_000, max: 20_500 }), { nil: undefined }),
    });

    fc.assert(
      fc.property(fc.array(undatedArb, { maxLength: 30 }), fc.array(saleArb, { maxLength: 20 }), (entries, sales) => {
        const index = buildUndatedIndex(entries);
        for (const sale of sales) {
          const expected = entries.some(
            (entry) =>
              entry.security === sale.security &&
              entry.account !== sale.account &&
              (entry.soldDay === undefined || sale.soldDay === undefined || entry.soldDay >= sale.soldDay - 30),
          );
          const actual = hasUndatedReplacement(index, sale as Holding);
          expect(actual).toBe(expected);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("matches rateToRational shareUnits on integer, fractional, boundary, and half-up tie inputs", () => {
    const referenceShareUnits = (quantity: number | undefined): number | undefined => {
      if (quantity === undefined || !Number.isFinite(quantity) || quantity <= 0) return undefined;
      const quantityRate = rateToRational(quantity);
      const scaledNum = quantityRate.num * BigInt(SHARE_SCALE);
      const maxRoundingNum = quantityRate.den * (2n * BigInt(Number.MAX_SAFE_INTEGER) + 1n);
      if (2n * scaledNum >= maxRoundingNum) return undefined;
      const units = roundRationalHalfUpToCents(scaledNum, quantityRate.den);
      return Number.isSafeInteger(units) && units > 0 ? units : undefined;
    };

    const maxIntQty = Math.floor(Number.MAX_SAFE_INTEGER / SHARE_SCALE);
    const cases: Array<number | undefined> = [
      undefined,
      0,
      -0,
      -1,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1,
      10,
      100_000,
      maxIntQty,
      maxIntQty + 1,
      Number.MAX_SAFE_INTEGER / SHARE_SCALE,
      0.0000001,
      0.0000004,
      0.000000499999,
      0.0000005,
      0.000000500001,
      0.0000006,
      0.1 + 0.2,
      1.0000004,
      1.0000005,
      1.0000006,
      10.123456,
      10.1234564,
      10.1234565,
      10.1234566,
      99_999.9999995,
      100_000.1234565,
      1_234_567.8901235,
      9_007_199_254.74099,
      Number("9007199254.740991"),
      9_007_199_254.740992,
    ];
    for (const qty of cases) {
      expect(shareUnits(qty)).toBe(referenceShareUnits(qty));
    }

    fc.assert(
      fc.property(
        fc.oneof(
          fc.integer({ min: 1, max: maxIntQty + 10 }),
          fc.double({ min: 1e-8, max: 1e9, noNaN: true, noDefaultInfinity: true }),
          fc.integer({ min: 0, max: 1_000_000 }).map((n) => (n + 0.5) / SHARE_SCALE),
          fc.integer({ min: 0, max: 1_000_000 }).map((n) => (n + 0.4999) / SHARE_SCALE),
          fc.integer({ min: 0, max: 1_000_000 }).map((n) => (n + 0.5001) / SHARE_SCALE),
        ),
        (qty) => {
          expect(shareUnits(qty)).toBe(referenceShareUnits(qty));
        },
      ),
      { numRuns: 1000 },
    );
  });

  it("nets same-day sold inventory before matching a cross-account acquisition", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10 }), fc.boolean(), (sold, ira) => {
        const loss = makeLot("loss", {});
        const disposal = makeLot("disposed", {
          source: "crypto",
          accountId: "B",
          quantity: sold,
          dateAcquired: "2025-02-10",
          dateSold: "2025-02-20",
        });
        const buy: CapitalAcquisition = {
          id: "buy",
          broker: "Schwab",
          accountId: "B",
          accountType: ira ? "IRA" : "Individual",
          symbol: "ACME",
          description: "ACME Corp",
          quantity: 10,
          dateAcquired: "2025-02-10",
        };
        const chain = applyWashSaleChains([loss, disposal], [buy]);
        const expected = (10 - sold) * 5000;
        expect(chain.appliedDisallowedCents).toBe(expected);
        expect(chain.permanentIraDisallowedCents).toBe(ira ? expected : 0);
        expect(chain.deferredBasisCarryforwardCents).toBe(ira ? 0 : expected);
      }),
    );
  });

  it("preserves exact eligibleIds and date warnings on single-account fast path", () => {
    const validLoss = makeLot("sa-loss", {
      broker: "Schwab",
      accountId: "SCH-1",
      dateAcquired: "2025-01-10",
      dateSold: "2025-02-10",
      proceedsCents: 80_000,
      costBasisCents: 100_000,
    });
    const validRep = makeLot("sa-rep", {
      broker: "Schwab",
      accountId: "SCH-1",
      dateAcquired: "2025-02-15",
      dateSold: "2025-05-01",
      proceedsCents: 120_000,
      costBasisCents: 100_000,
    });
    const invertedLot = makeLot("sa-inv", {
      broker: "Schwab",
      accountId: "SCH-1",
      dateAcquired: "2025-04-01",
      dateSold: "2025-03-01",
      proceedsCents: 90_000,
      costBasisCents: 100_000,
    });
    const cryptoLot = makeLot("sa-crypto", {
      source: "crypto",
      broker: "Coinbase",
      accountId: "CB-1",
      symbol: "BTC",
      description: "Bitcoin",
      dateAcquired: "2025-01-01",
      dateSold: "2025-03-01",
    });
    const acq: CapitalAcquisition = {
      id: "sa-acq",
      broker: "Schwab",
      accountId: "SCH-1",
      accountType: "Individual",
      symbol: "ACME",
      description: "ACME Corp",
      quantity: 5,
      dateAcquired: "2025-02-20",
    };
    const chain = applyWashSaleChains([validLoss, validRep, invertedLot, cryptoLot], [acq]);
    expect(chain.links).toEqual([]);
    expect(chain.deferred).toEqual([]);
    expect(chain.appliedDisallowedCents).toBe(0);
    expect(chain.eligibleIds).toEqual(new Set(["lot:sa-loss", "lot:sa-rep", "acquisition:sa-acq"]));

    const warnings = capitalWarnings([validLoss, validRep, invertedLot, cryptoLot], [acq], false, chain);
    expect(warnings.map((w) => w.code)).toEqual(["CAPITAL_LOT_DATE_ORDER"]);
  });

  it("emits identical WASH_SALE_CHAIN_APPLIED and CROSS_ACCOUNT_WASH_SALE_POSSIBLE warnings on mixed multi-account returns", () => {
    const chainedLoss = makeLot("loss-chained", {
      broker: "Schwab",
      accountId: "A-1",
      symbol: "ACME",
      quantity: 10,
      dateAcquired: "2025-01-05",
      dateSold: "2025-02-10",
      proceedsCents: 80_000,
      costBasisCents: 100_000,
    });
    const chainedRep = makeLot("rep-chained", {
      broker: "Fidelity",
      accountId: "B-1",
      symbol: "ACME",
      quantity: 10,
      dateAcquired: "2025-02-15",
      dateSold: "2025-06-01",
      proceedsCents: 130_000,
      costBasisCents: 100_000,
    });
    const unchainedLoss = makeLot("loss-unchained", {
      broker: "Schwab",
      accountId: "A-1",
      symbol: "ACME",
      quantity: undefined,
      dateAcquired: "2025-01-06",
      dateSold: "2025-02-12",
      proceedsCents: 75_000,
      costBasisCents: 95_000,
    });
    const extraRep = makeLot("rep-extra", {
      broker: "Fidelity",
      accountId: "B-1",
      symbol: "ACME",
      quantity: 5,
      dateAcquired: "2025-02-18",
      dateSold: "2025-07-01",
      proceedsCents: 60_000,
      costBasisCents: 50_000,
    });
    const singleAcctOnly = makeLot("single-only", {
      broker: "Vanguard",
      accountId: "V-1",
      symbol: "VTI",
      description: "Vanguard Total Stock",
      quantity: 20,
      dateAcquired: "2025-01-02",
      dateSold: "2025-03-01",
      proceedsCents: 180_000,
      costBasisCents: 200_000,
    });
    const lots = [chainedLoss, chainedRep, unchainedLoss, extraRep, singleAcctOnly];
    const draft = makeReturn("single", lots);
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturnWithState(draft);
    const directWarnings = capitalWarnings(parsed.capitalLots, parsed.capitalAcquisitions, true);
    const engineCapitalWarnings = result.warnings.filter((w) =>
      ["WASH_SALE_CHAIN_APPLIED", "CROSS_ACCOUNT_WASH_SALE_POSSIBLE"].includes(w.code),
    );
    expect(engineCapitalWarnings).toEqual(directWarnings);
    expect(engineCapitalWarnings.some((w) => w.code === "WASH_SALE_CHAIN_APPLIED")).toBe(true);
    expect(engineCapitalWarnings.some((w) => w.code === "CROSS_ACCOUNT_WASH_SALE_POSSIBLE")).toBe(true);
    expect(analyzeCrossAccountWashSales(parsed.capitalLots, parsed.capitalAcquisitions).matches.length).toBeGreaterThan(0);
  });

  const perfLot = (
    id: string,
    acct: string | undefined,
    acq: string,
    sold: string,
    proceeds: number,
    basis: number,
    qty = 1,
    extra: Partial<CapitalLot> = {},
  ) =>
    makeLot(id, {
      broker: acct === "A-1" ? "Schwab" : "Fidelity",
      accountId: acct,
      quantity: qty,
      dateAcquired: acq,
      dateSold: sold,
      proceedsCents: proceeds,
      costBasisCents: basis,
      ...extra,
    });

  it("avoids quadratic reserve scans with N-1 blockers while keeping blocker-stop parity", () => {
    const lots: CapitalLot[] = [
      ...Array.from({ length: 4_000 }, (_, i) =>
        perfLot(`blk-${i}`, "A-1", "2025-02-01", "2025-02-10", 9_000, 10_000, 1, { washSaleDisallowedCents: 1_000, adjustmentCode: "W" }),
      ),
      perfLot("a-rep", "A-1", "2025-02-05", "2025-06-01", 25_000, 20_000, 2),
      perfLot("b-loss", "B-1", "2025-01-20", "2025-02-08", 8_000, 10_000),
    ];
    const start = performance.now();
    const chain = applyWashSaleChains(lots);
    expect(performance.now() - start).toBeLessThan(1_500);
    expect(chain.links).toEqual([]);
    expect(chain.appliedDisallowedCents).toBe(0);
  });

  it("splits one large replacement across thousands of loss lots in near-linear time with exact conservation", () => {
    const count = 4_000;
    const lots: CapitalLot[] = [
      perfLot("big-rep", "B-1", "2025-02-15", "2025-06-01", (count + 5) * 12_000, (count + 5) * 10_000, count + 5),
      ...Array.from({ length: count }, (_, i) =>
        perfLot(`loss-${String(i).padStart(4, "0")}`, "A-1", "2025-01-10", "2025-02-10", 8_000, 10_000),
      ),
    ];
    const start = performance.now();
    const chain = applyWashSaleChains(lots);
    expect(performance.now() - start).toBeLessThan(1_500);
    expect(chain.links).toHaveLength(count);
    expect(chain.appliedDisallowedCents).toBe(count * 2_000);
    const repPieces = chain.lots.filter((l) => l.id === "big-rep" || l.id.startsWith("big-rep#wash-"));
    expect(repPieces).toHaveLength(count + 1);
    expect(repPieces.reduce((sum, l) => sum + l.costBasisCents, 0)).toBe((count + 5) * 10_000);
    expect(repPieces.reduce((sum, l) => sum + (l.washBasisAdjustmentCents ?? 0), 0)).toBe(count * 2_000);
  });

  it("path-compresses interleaved dead cross-account lots in chains and ledger without skipping missing-account entries", () => {
    const drainer = perfLot("0000-drain", "A-1", "2024-12-01", "2025-01-05", 1_000, 10_000, 2_000);
    const lots: CapitalLot[] = [drainer];
    for (let i = 0; i < 2_000; i++) {
      const tag = String(i).padStart(4, "0");
      lots.push(
        perfLot(`${tag}-a`, "A-1", "2025-02-01", "2025-02-15", 8_000, 10_000),
        perfLot(`${tag}-b`, "B-1", "2025-02-01", "2025-02-10", 12_000, 10_000),
      );
    }
    const midUnacct = perfLot("1000-u", undefined, "2025-02-10", "2025-06-01", 12_000, 10_000);
    const tailRep = perfLot("9999-z", "B-1", "2025-02-20", "2025-06-01", 12_000, 10_000);
    const t0 = performance.now();
    const chain = applyWashSaleChains([...lots, tailRep]);
    expect(performance.now() - t0).toBeLessThan(1_500);
    expect(chain.links.filter((l) => l.lossLotId !== "0000-drain").map((l) => [l.lossLotId, l.replacementId])).toEqual([
      ["0000-a", "9999-z"],
    ]);

    const t1 = performance.now();
    const ledger = analyzeCrossAccountWashSales([...lots, midUnacct, tailRep]);
    expect(performance.now() - t1).toBeLessThan(1_500);
    expect(ledger.matches.filter((m) => m.lossLotId !== "0000-drain").map((m) => [m.lossLotId, m.replacementLotId])).toEqual([
      ["0000-a", "1000-u"],
      ["0001-a", "9999-z"],
    ]);
  });
});
