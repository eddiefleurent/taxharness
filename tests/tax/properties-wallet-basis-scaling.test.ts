import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { type CapitalAcquisition, CapitalAcquisitionSchema, type CapitalLot, CapitalLotSchema } from "../../src/tax/core/schemas.js";
import { assignWalletBasis, type WalletBasisResult, type WalletLotOptions } from "../../src/tax/crypto-1099da-lots.js";
import { WalletBucketPool } from "../../src/tax/crypto-1099da-pool.js";

interface Buy {
  id: string;
  date: string;
  quantity: number;
  cents?: number;
  wallet?: string;
  symbol?: string;
}

interface Sale extends Omit<Buy, "cents"> {
  proceeds: number;
}

const holding = ({ wallet = "Coinbase", symbol = "BTC", quantity }: Omit<Buy, "cents" | "date" | "id">) => ({
  broker: wallet,
  accountId: "main",
  description: symbol,
  symbol,
  quantity,
});

function acquisition(buy: Buy): CapitalAcquisition {
  return CapitalAcquisitionSchema.parse({
    ...holding(buy),
    id: buy.id,
    dateAcquired: buy.date,
    ...(buy.cents === undefined ? {} : { costBasisCents: buy.cents }),
  });
}

function sale(row: Sale, extra: Partial<CapitalLot> = {}): CapitalLot {
  return CapitalLotSchema.parse({
    ...holding(row),
    id: row.id,
    owner: "primary",
    source: "crypto",
    dateSold: row.date,
    proceedsCents: row.proceeds,
    costBasisCents: 0,
    term: "short",
    covered: false,
    ...extra,
  });
}

const picked = (result: WalletBasisResult) =>
  result.assignments.map((row) => [row.rowId, row.acquisitionId, row.microUnits, row.costBasisCents, row.proceedsCents]);

const short = (result: WalletBasisResult) => result.shortfalls.map((row) => [row.disposalId, row.microUnits, row.proceedsCents]);

const left = (result: WalletBasisResult) => result.remaining.map((row) => [row.acquisitionId, row.microUnits, row.costBasisCents]);

const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0);

const threeBuys = [
  acquisition({ id: "jan", date: "2024-01-10", quantity: 1, cents: 10_000 }),
  acquisition({ id: "feb", date: "2024-02-10", quantity: 1, cents: 30_000 }),
  acquisition({ id: "mar", date: "2024-03-10", quantity: 1, cents: 20_000 }),
];

const oneAndAHalf = [sale({ id: "s", date: "2025-06-01", quantity: 1.5, proceeds: 90_000 })];

describe("wallet basis hand-computed fixtures", () => {
  it.each<[string, WalletLotOptions, unknown[], unknown[]]>([
    [
      "FIFO",
      { method: "fifo" },
      [
        ["s", "jan", 1_000_000, 10_000, 60_000],
        ["s#lot-2", "feb", 500_000, 15_000, 30_000],
      ],
      [
        ["jan", 0, 0],
        ["feb", 500_000, 15_000],
        ["mar", 1_000_000, 20_000],
      ],
    ],
    [
      "HIFO",
      { method: "hifo" },
      [
        ["s", "feb", 1_000_000, 30_000, 60_000],
        ["s#lot-2", "mar", 500_000, 10_000, 30_000],
      ],
      [
        ["jan", 1_000_000, 10_000],
        ["feb", 0, 0],
        ["mar", 500_000, 10_000],
      ],
    ],
    [
      "LIFO by newest-first specific IDs",
      { specificIds: { s: ["mar", "feb", "jan"] } },
      [
        ["s", "mar", 1_000_000, 20_000, 60_000],
        ["s#lot-2", "feb", 500_000, 15_000, 30_000],
      ],
      [
        ["jan", 1_000_000, 10_000],
        ["feb", 500_000, 15_000],
        ["mar", 0, 0],
      ],
    ],
    [
      "Specific ID skipping a lot",
      { method: "hifo", specificIds: { s: ["mar", "jan"] } },
      [
        ["s", "mar", 1_000_000, 20_000, 60_000],
        ["s#lot-2", "jan", 500_000, 5_000, 30_000],
      ],
      [
        ["jan", 500_000, 5_000],
        ["feb", 1_000_000, 30_000],
        ["mar", 0, 0],
      ],
    ],
  ])("assigns %s with a partial-lot split", (_name, options, assignments, remaining) => {
    const result = assignWalletBasis(oneAndAHalf, threeBuys, options);
    expect(picked(result)).toEqual(assignments);
    expect(left(result)).toEqual(remaining);
    expect(short(result)).toEqual([]);
  });

  it("rounds a split purchase half-up on the running total so no cent is lost", () => {
    const result = assignWalletBasis(
      [
        sale({ id: "first", date: "2025-01-01", quantity: 0.5, proceeds: 100 }),
        sale({ id: "second", date: "2025-02-01", quantity: 0.5, proceeds: 100 }),
      ],
      [acquisition({ id: "buy", date: "2024-01-01", quantity: 1, cents: 10_001 })],
    );
    expect(result.assignments.map((row) => row.costBasisCents)).toEqual([5_001, 5_000]);
  });

  it("splits proceeds across three purchases without losing a cent", () => {
    const result = assignWalletBasis([sale({ id: "s", date: "2025-06-01", quantity: 3, proceeds: 10_000 })], threeBuys);
    expect(result.assignments.map((row) => row.proceedsCents)).toEqual([3_333, 3_334, 3_333]);
  });

  it("processes sales by sale date and ignores purchases made after the sale", () => {
    const result = assignWalletBasis(
      [
        sale({ id: "later", date: "2025-06-01", quantity: 1, proceeds: 500 }),
        sale({ id: "earlier", date: "2025-03-01", quantity: 1, proceeds: 400 }),
      ],
      [
        acquisition({ id: "old", date: "2024-01-01", quantity: 1, cents: 100 }),
        acquisition({ id: "future", date: "2025-07-01", quantity: 1, cents: 900 }),
      ],
    );
    expect(picked(result)).toEqual([["earlier", "old", 1_000_000, 100, 400]]);
    expect(short(result)).toEqual([["later", 1_000_000, 500]]);
  });

  it.each(["fifo", "hifo"] as const)("breaks same-date same-price %s ties by purchase id", (method) => {
    const result = assignWalletBasis(
      [sale({ id: "s", date: "2025-01-01", quantity: 1, proceeds: 500 })],
      ["b", "a"].map((id) => acquisition({ id, date: "2024-01-01", quantity: 1, cents: 100 })),
      { method },
    );
    expect(result.assignments.map((row) => row.acquisitionId)).toEqual(["a"]);
  });

  it("ranks HIFO by price per unit, then by earlier date, with unknown cost last", () => {
    const result = assignWalletBasis(
      [sale({ id: "s", date: "2025-01-01", quantity: 5, proceeds: 5_000 })],
      [
        acquisition({ id: "unknown", date: "2024-01-01", quantity: 1 }),
        acquisition({ id: "cheap-bulk", date: "2024-02-01", quantity: 2, cents: 30_000 }),
        acquisition({ id: "dear", date: "2024-04-01", quantity: 1, cents: 20_000 }),
        acquisition({ id: "dear-tie", date: "2024-03-01", quantity: 1, cents: 20_000 }),
      ],
      { method: "hifo" },
    );
    expect(result.assignments.map((row) => row.acquisitionId)).toEqual(["dear-tie", "dear", "cheap-bulk"]);
    expect(result.shortfalls.map((row) => row.missingBasisAcquisitionId)).toEqual(["unknown"]);
  });

  it("takes specific IDs shared by several purchases in submission order", () => {
    const result = assignWalletBasis(
      [sale({ id: "s", date: "2025-01-01", quantity: 1, proceeds: 500 })],
      [
        acquisition({ id: "x", date: "2024-03-01", quantity: 1, cents: 700 }),
        acquisition({ id: "x", date: "2024-01-01", quantity: 1, cents: 400 }),
      ],
      { specificIds: { s: ["x"] } },
    );
    expect(result.assignments.map((row) => row.costBasisCents)).toEqual([700]);
  });

  it("reserves a purchase already identified by a sale with known basis", () => {
    const identified = sale(
      { id: "known", date: "2025-07-01", quantity: 1, proceeds: 800 },
      { costBasisCents: 30_000, dateAcquired: "2024-02-10", basisAcquisitionId: "feb" },
    );
    const result = assignWalletBasis([identified, ...oneAndAHalf], threeBuys, { method: "hifo" });
    expect(picked(result).map((row) => row.slice(0, 4))).toEqual([
      ["s", "mar", 1_000_000, 20_000],
      ["s#lot-2", "jan", 500_000, 5_000],
    ]);
  });

  it("never fills a sale from another wallet or another asset", () => {
    const result = assignWalletBasis(
      [
        sale({ id: "kraken-sale", date: "2025-01-01", quantity: 2, proceeds: 1_000, wallet: "Kraken" }),
        sale({ id: "eth-sale", date: "2025-01-01", quantity: 1, proceeds: 300, symbol: "ETH" }),
      ],
      [
        acquisition({ id: "coinbase-btc", date: "2024-01-01", quantity: 5, cents: 5_000 }),
        acquisition({ id: "kraken-btc", date: "2024-01-01", quantity: 1, cents: 200, wallet: "Kraken" }),
        acquisition({ id: "coinbase-eth", date: "2024-01-01", quantity: 1, cents: 70, symbol: "ETH" }),
      ],
    );
    expect(picked(result)).toEqual([
      ["eth-sale", "coinbase-eth", 1_000_000, 70, 300],
      ["kraken-sale", "kraken-btc", 1_000_000, 200, 500],
    ]);
    expect(short(result)).toEqual([["kraken-sale", 1_000_000, 500]]);
  });

  it("absorbs a one micro-unit rounding residue instead of reporting a shortfall", () => {
    const result = assignWalletBasis(
      [sale({ id: "s", date: "2025-01-01", quantity: 1, proceeds: 3_000 })],
      ["a", "b", "c"].map((id) => acquisition({ id, date: "2024-01-01", quantity: 0.333333, cents: 100 })),
    );
    expect(result.assignments.map((row) => row.microUnits)).toEqual([333_333, 333_333, 333_334]);
    expect(short(result)).toEqual([]);
  });
});

const isoDay = (offset: number): string => new Date(Date.UTC(2024, 0, 1) + offset * 86_400_000).toISOString().slice(0, 10);

const position = {
  wallet: fc.constantFrom("Coinbase", "Kraken"),
  symbol: fc.constantFrom("BTC", "ETH"),
  quarters: fc.integer({ min: 1, max: 8 }),
};

const portfolio = fc.record({
  buys: fc.array(
    fc.record({
      ...position,
      day: fc.integer({ min: 0, max: 60 }),
      quarterCents: fc.option(fc.integer({ min: 1, max: 5_000 }), { nil: undefined, freq: 8 }),
    }),
    { minLength: 1, maxLength: 14 },
  ),
  sales: fc.array(fc.record({ ...position, day: fc.integer({ min: 0, max: 90 }), proceeds: fc.integer({ min: 1, max: 1_000_000 }) }), {
    minLength: 1,
    maxLength: 12,
  }),
});

type Portfolio = typeof portfolio extends fc.Arbitrary<infer T> ? T : never;

function build({ buys, sales }: Portfolio) {
  const bought = buys.map((buy, index) => ({ ...buy, id: `buy-${index}` }));
  const sold = sales.map((row, index) => ({ ...row, id: `sale-${index}` }));
  return {
    bought,
    sold,
    acquisitions: bought.map(({ quarters, day, quarterCents, ...rest }) =>
      acquisition({
        ...rest,
        date: isoDay(day),
        quantity: quarters / 4,
        ...(quarterCents === undefined ? {} : { cents: quarters * quarterCents }),
      }),
    ),
    lots: sold.map(({ quarters, day, ...rest }) => sale({ ...rest, date: isoDay(day), quantity: quarters / 4 })),
  };
}

function expectConserved(given: ReturnType<typeof build>, result: WalletBasisResult): void {
  const { bought, sold, lots } = given;
  const rows = [...result.assignments, ...result.shortfalls];
  const proceeds = total(lots.map((lot) => lot.proceedsCents));
  expect(total(result.lots.map((lot) => lot.proceedsCents))).toBe(proceeds);
  expect(total(rows.map((row) => row.proceedsCents))).toBe(proceeds);
  expect(total(result.lots.map((lot) => lot.costBasisCents))).toBe(total(result.assignments.map((row) => row.costBasisCents)));
  for (const row of sold) {
    expect(total(rows.filter((r) => r.disposalId === row.id).map((r) => r.microUnits))).toBe(row.quarters * 250_000);
  }
  for (const buy of bought) {
    const used = [
      ...result.assignments.filter((row) => row.acquisitionId === buy.id),
      ...result.shortfalls.filter((row) => row.missingBasisAcquisitionId === buy.id),
    ];
    const rest = result.remaining.find((row) => row.acquisitionId === buy.id);
    expect(total(used.map((row) => row.microUnits)) + (rest?.microUnits ?? Number.NaN)).toBe(buy.quarters * 250_000);
    if (buy.quarterCents === undefined) continue;
    const usedCents = total(result.assignments.filter((row) => row.acquisitionId === buy.id).map((row) => row.costBasisCents));
    expect(usedCents + (rest?.costBasisCents ?? Number.NaN)).toBe(buy.quarters * buy.quarterCents);
  }
  for (const row of result.assignments) {
    const buy = bought.find((entry) => entry.id === row.acquisitionId);
    const disposal = sold.find((entry) => entry.id === row.disposalId);
    expect([buy?.wallet, buy?.symbol]).toEqual([disposal?.wallet, disposal?.symbol]);
    expect(buy?.day).toBeLessThanOrEqual(disposal?.day ?? Number.NEGATIVE_INFINITY);
  }
}

function expectNothingBetterLeftBehind(
  given: ReturnType<typeof build>,
  result: WalletBasisResult,
  outranks: (a: (typeof given.bought)[number], b: (typeof given.bought)[number]) => boolean,
): void {
  const unused = new Set(result.remaining.filter((row) => row.microUnits > 0).map((row) => row.acquisitionId));
  for (const disposal of given.sold) {
    const eligible = given.bought.filter(
      (buy) => buy.wallet === disposal.wallet && buy.symbol === disposal.symbol && buy.day <= disposal.day,
    );
    const rows = [...result.assignments, ...result.shortfalls].filter((row) => row.disposalId === disposal.id);
    for (const row of rows) {
      const source = "acquisitionId" in row ? row.acquisitionId : row.missingBasisAcquisitionId;
      const chosen = eligible.find((buy) => buy.id === source);
      expect(eligible.filter((buy) => unused.has(buy.id) && (!chosen || outranks(buy, chosen)))).toEqual([]);
    }
  }
}

const basisOf = (result: WalletBasisResult): number => total(result.assignments.map((row) => row.costBasisCents));

describe("wallet basis invariants over random portfolios", () => {
  it("conserves proceeds, units and basis, honors the method's priority, and HIFO never yields less basis", async () => {
    await fc.assert(
      fc.property(portfolio, (raw) => {
        const given = build(raw);
        const fifo = assignWalletBasis(given.lots, given.acquisitions, { method: "fifo" });
        const hifo = assignWalletBasis(given.lots, given.acquisitions, { method: "hifo" });
        const newestFirst = [...given.bought].sort((a, b) => b.day - a.day).map((buy) => buy.id);
        const lifo = assignWalletBasis(given.lots, given.acquisitions, {
          specificIds: Object.fromEntries(given.sold.map((row) => [row.id, newestFirst])),
        });
        for (const result of [fifo, hifo, lifo]) expectConserved(given, result);
        expectNothingBetterLeftBehind(given, fifo, (a, b) => a.day < b.day);
        expectNothingBetterLeftBehind(given, hifo, (a, b) => (a.quarterCents ?? 0) > (b.quarterCents ?? 0));
        expectNothingBetterLeftBehind(given, lifo, (a, b) => a.day > b.day);
        expect(basisOf(hifo)).toBeGreaterThanOrEqual(basisOf(fifo));
        expect(basisOf(hifo)).toBeGreaterThanOrEqual(basisOf(lifo));
      }),
      { numRuns: 200, seed: 0x51eeb451 },
    );
  });
});

const LARGE = 5_000;

const scaledPrice = (index: number): number => 100_000 + ((index * 7_919) % 50_000);

describe("wallet basis at scale", () => {
  it("drains a 5,000-lot HIFO heap within an n log n comparison budget", () => {
    let comparisons = 0;
    const entries = Array.from({ length: LARGE }, (_, index) => ({
      acquisition: { id: String(index) },
      submittedId: String(index),
      acquiredDay: index,
      units: 1,
      cents: scaledPrice(index),
      takenUnits: 0,
    }));
    const pool = new WalletBucketPool(
      entries,
      (a, b) => a.acquiredDay - b.acquiredDay,
      (a, b) => {
        comparisons += 1;
        return b.cents - a.cents;
      },
    );
    const drained: number[] = [];
    for (let index = 0; index < LARGE; index += 1) {
      for (const entry of pool.eligibleByHeap(LARGE)) {
        entry.takenUnits = entry.units;
        drained.push(entry.cents);
        break;
      }
    }
    expect(drained).toEqual(entries.map((entry) => entry.cents).sort((a, b) => b - a));
    expect(comparisons).toBeLessThan(3 * LARGE * Math.log2(LARGE));
  });

  it.each(["fifo", "hifo"] as const)("assigns 5,000 sales against 5,000 purchases by %s", { timeout: 30_000 }, (method) => {
    const acquisitions = Array.from({ length: LARGE }, (_, index) =>
      acquisition({ id: `buy-${index}`, date: isoDay(index % 360), quantity: 1, cents: scaledPrice(index) }),
    );
    const lots = Array.from({ length: LARGE }, (_, index) =>
      sale({ id: `sale-${index}`, date: isoDay(400 + (index % 360)), quantity: 1, proceeds: 150_000 }),
    );
    const result = assignWalletBasis(lots, acquisitions, { method });
    expect(result.assignments).toHaveLength(LARGE);
    expect(result.shortfalls).toEqual([]);
    expect(basisOf(result)).toBe(total(acquisitions.map((row) => row.costBasisCents ?? 0)));
    expect(total(result.remaining.map((row) => row.microUnits))).toBe(0);
  });
});
