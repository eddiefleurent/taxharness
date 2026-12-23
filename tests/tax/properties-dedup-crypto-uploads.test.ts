import { describe, expect, it } from "vitest";
import { saleMatchKey } from "../../src/pipeline/cross-format-warnings.js";
import { accountsConflict, dropMatchedByKey } from "../../src/pipeline/structured-digest.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { CapitalLot } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { csvDoc, dollars, ingestPdfWithStructured } from "../helpers/dedup-upload-fixtures.js";
import { envelope } from "../helpers/properties-native-pdf-ingest-helpers.js";
import { runAsyncProperty, SeededRng } from "../helpers/property-harness.js";

interface CryptoLot {
  description: string;
  acquired: string;
  sold: string;
  proceedsCents: number;
  basisCents: number;
}

const pdfLot = (lot: CryptoLot, broker = "COINBASE INC") => ({
  source: "crypto",
  payerOrEmployerName: broker,
  description: lot.description,
  dateAcquired: lot.acquired,
  dateSold: lot.sold,
  term: "long",
  covered: false,
  proceeds: dollars(lot.proceedsCents),
  basis: dollars(lot.basisCents),
  washSale: "0",
});

const cryptoCsv = (lots: readonly CryptoLot[]): string =>
  [
    "Digital Asset Name,Date Acquired,Date Sold,Proceeds,Cost Basis",
    ...lots.map((lot) => `${lot.description},${lot.acquired},${lot.sold},$${dollars(lot.proceedsCents)},$${dollars(lot.basisCents)}`),
  ].join("\n");

const gainOf = (lot: CryptoLot): number => lot.proceedsCents - lot.basisCents;
const reportedGain = (lots: readonly { proceedsCents: number; costBasisCents: number }[]) =>
  sumSafeCents(lots.map((lot) => lot.proceedsCents - lot.costBasisCents));

describe("PDF plus CSV crypto lot deduplication", () => {
  it("property: a crypto CSV overlapping a PDF 1099-DA never double-counts the shared lots", async () => {
    await runAsyncProperty({
      name: "pdf plus crypto csv does not double count",
      runs: 6,
      baseSeed: 0xd0_0002,
      generate: (rng) => ({
        shared: {
          description: "0.5 BTC",
          acquired: "2024-01-10",
          sold: "2025-02-15",
          proceedsCents: rng.int(50_000, 900_000),
          basisCents: rng.int(10_000, 40_000),
        },
        extra: {
          description: "2 ETH",
          acquired: "2024-03-05",
          sold: "2025-06-20",
          proceedsCents: rng.int(50_000, 900_000),
          basisCents: rng.int(10_000, 40_000),
        },
      }),
      check: async ({ shared, extra }) => {
        const only = await ingestPdfWithStructured({ ...envelope, capitalLots: [pdfLot(shared)] }, [
          csvDoc("coinbase-crypto.csv", cryptoCsv([shared])),
        ]);
        expect(only.taxInput.capitalLots).toHaveLength(1);
        expect(reportedGain(only.taxInput.capitalLots)).toBe(gainOf(shared));
        expect(only.importWarnings.some((warning) => /digital-asset lot\(s\) matched/.test(warning.message))).toBe(true);
        const both = await ingestPdfWithStructured({ ...envelope, capitalLots: [pdfLot(shared)] }, [
          csvDoc("coinbase-crypto.csv", cryptoCsv([shared, extra])),
        ]);
        expect(both.taxInput.capitalLots).toHaveLength(2);
        expect(reportedGain(both.taxInput.capitalLots)).toBe(gainOf(shared) + gainOf(extra));
      },
    });
  });

  it("keeps genuinely distinct same-asset lots on different dates or amounts", async () => {
    const pdf = { description: "0.5 BTC", acquired: "2024-01-10", sold: "2025-02-15", proceedsCents: 500_000, basisCents: 200_000 };
    const otherDate = { ...pdf, sold: "2025-02-16" };
    const otherAmount = { ...pdf, proceedsCents: 500_001 };
    const result = await ingestPdfWithStructured({ ...envelope, capitalLots: [pdfLot(pdf)] }, [
      csvDoc("coinbase-crypto.csv", cryptoCsv([otherDate, otherAmount])),
    ]);
    expect(result.taxInput.capitalLots).toHaveLength(3);
    expect(reportedGain(result.taxInput.capitalLots)).toBe(gainOf(pdf) + gainOf(otherDate) + gainOf(otherAmount));
  });

  it("keeps MFJ primary and spouse crypto lots separate when asset, dates, and amounts match", () => {
    const lot = (id: string, owner: CapitalLot["owner"]): CapitalLot => ({
      id,
      source: "crypto",
      broker: "Coinbase",
      description: "0.5 BTC",
      dateAcquired: "2024-01-10",
      dateSold: "2025-02-15",
      term: "long",
      covered: false,
      proceedsCents: 500_000,
      costBasisCents: 200_000,
      washSaleDisallowedCents: 0,
      owner,
    });
    const entryOf = (item: CapitalLot) => ({
      key: saleMatchKey(item),
      account: item.accountId ?? "",
      owner: item.owner,
      broker: item.broker,
    });
    const result = dropMatchedByKey([lot("pdf-spouse", "spouse")], [entryOf(lot("csv-primary", "primary"))], entryOf);
    expect(result.kept).toHaveLength(1);
    expect(result.dropped).toHaveLength(0);
  });

  it("deduplicates an unverified PDF crypto lot against a verified CSV crypto lot one-for-one", async () => {
    const shared = { description: "0.5 BTC", acquired: "2024-01-10", sold: "2025-02-15", proceedsCents: 500_000, basisCents: 200_000 };
    const csvWithAccount = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Account",
      `${shared.description},${shared.acquired},${shared.sold},$${dollars(shared.proceedsCents)},$${dollars(shared.basisCents)},acct-123456`,
    ].join("\n");
    const result = await ingestPdfWithStructured({ ...envelope, capitalLots: [pdfLot(shared)] }, [
      csvDoc("coinbase-crypto.csv", csvWithAccount),
    ]);
    expect(result.taxInput.capitalLots).toHaveLength(1);
    expect(reportedGain(result.taxInput.capitalLots)).toBe(gainOf(shared));
  });

  it("property: Coinbase 1099-DA PDF and Kraken CSV with identical sales keep both lots and full gains", async () => {
    await runAsyncProperty({
      name: "cross-exchange identical sales are never deduplicated",
      runs: 6,
      baseSeed: 0xd0_0003,
      generate: (rng) => ({
        shared: {
          description: "0.5 BTC",
          acquired: "2024-01-10",
          sold: "2025-02-15",
          proceedsCents: rng.int(50_000, 900_000),
          basisCents: rng.int(10_000, 40_000),
        },
      }),
      check: async ({ shared }) => {
        const csvVariants: readonly { filename: string; brokerHint?: string }[] = [
          { filename: "kraken-1099-da.csv" },
          { filename: "kraken.csv" },
          { filename: "Kraken CSV.csv" },
          { filename: "transactions.csv", brokerHint: "Kraken" },
        ];
        for (const variant of csvVariants) {
          const doc = {
            ...csvDoc(variant.filename, cryptoCsv([shared])),
            ...(variant.brokerHint ? { brokerHint: variant.brokerHint } : {}),
          };
          const result = await ingestPdfWithStructured({ ...envelope, capitalLots: [pdfLot(shared, "COINBASE INC")] }, [doc]);
          expect(result.taxInput.capitalLots).toHaveLength(2);
          expect(sumSafeCents(result.taxInput.capitalLots.map((lot) => lot.proceedsCents))).toBe(shared.proceedsCents * 2);
          expect(reportedGain(result.taxInput.capitalLots)).toBe(gainOf(shared) * 2);
          const calc = calculateReturn(result.taxInput);
          expect(calc.federal.scheduleD.longTermProceedsCents).toBe(shared.proceedsCents * 2);
          expect(calc.federal.scheduleD.longTermBasisCents).toBe(shared.basisCents * 2);
          expect(calc.federal.scheduleD.netLongTermGainLossCents).toBe(gainOf(shared) * 2);
          expect(result.importWarnings.some((warning) => /digital-asset lot\(s\) matched/.test(warning.message))).toBe(false);
        }
      },
    });
  });

  it("property: Coinbase 1099-DA plus generic transactions.csv and same-exchange duplicates collapse to one sale", async () => {
    await runAsyncProperty({
      name: "same exchange PDF plus CSV or generic filename collapses cleanly",
      runs: 4,
      baseSeed: 0xd0_0004,
      generate: (rng) => ({
        shared: {
          description: "0.5 BTC",
          acquired: "2024-01-10",
          sold: "2025-02-15",
          proceedsCents: rng.int(50_000, 900_000),
          basisCents: rng.int(10_000, 40_000),
        },
      }),
      check: async ({ shared }) => {
        const exchanges = [
          { pdfBroker: "Coinbase", filename: "my-2025-activity-final-v2.csv" },
          { pdfBroker: "Coinbase", filename: "transactions.csv" },
          { pdfBroker: "COINBASE INC", filename: "coinbase-1099-da.csv" },
          { pdfBroker: "Kraken", filename: "trades.csv" },
          { pdfBroker: "Kraken", filename: "kraken-crypto.csv" },
        ];
        for (const exchange of exchanges) {
          const result = await ingestPdfWithStructured({ ...envelope, capitalLots: [pdfLot(shared, exchange.pdfBroker)] }, [
            csvDoc(exchange.filename, cryptoCsv([shared])),
          ]);
          expect(result.taxInput.capitalLots).toHaveLength(1);
          expect(sumSafeCents(result.taxInput.capitalLots.map((lot) => lot.proceedsCents))).toBe(shared.proceedsCents);
          expect(reportedGain(result.taxInput.capitalLots)).toBe(gainOf(shared));
          expect(result.importWarnings.some((warning) => /digital-asset lot\(s\) matched/.test(warning.message))).toBe(true);
        }
      },
    });
  });

  it("property: missing account identifiers never merge distinct known exchanges", () => {
    const rng = new SeededRng(0xd0_0005);
    const brokers = [
      { broker: "COINBASE INC", canonical: "coinbase" },
      { broker: "coinbase-crypto.csv", canonical: "coinbase" },
      { broker: "Kraken", canonical: "kraken" },
      { broker: "kraken-1099-da.csv", canonical: "kraken" },
      { broker: "Charles Schwab", canonical: "schwab" },
      { broker: "schwab-1099-b.csv", canonical: "schwab" },
      { broker: "Fidelity Investments", canonical: "fidelity" },
      { broker: "fidelity-export.csv", canonical: "fidelity" },
    ];
    const lot = (id: string, broker: string): CapitalLot => ({
      id,
      source: "crypto",
      broker,
      description: "0.5 BTC",
      dateAcquired: "2024-01-10",
      dateSold: "2025-02-15",
      term: "long",
      covered: false,
      proceedsCents: 500_000,
      costBasisCents: 200_000,
      washSaleDisallowedCents: 0,
    });
    const entryOf = (item: CapitalLot) => ({
      key: saleMatchKey(item),
      account: item.accountId ?? "",
      owner: item.owner,
      broker: item.broker,
    });
    for (let run = 0; run < 24; run++) {
      const left = rng.pick(brokers);
      const right = rng.pick(brokers.filter((candidate) => candidate.canonical !== left.canonical));
      const distinct = dropMatchedByKey([lot("pdf", left.broker)], [entryOf(lot("csv", right.broker))], entryOf);
      expect(distinct.kept).toHaveLength(1);
      expect(distinct.dropped).toHaveLength(0);
      const reverse = dropMatchedByKey([lot("pdf", right.broker)], [entryOf(lot("csv", left.broker))], entryOf);
      expect(reverse.kept).toHaveLength(1);
      expect(reverse.dropped).toHaveLength(0);
      const same = dropMatchedByKey([lot("pdf", left.broker)], [entryOf(lot("csv", left.broker))], entryOf);
      expect(same.kept).toHaveLength(0);
      expect(same.dropped).toHaveLength(1);
    }
  });
});

interface KeyPoolEntry {
  key: string;
  account: string;
  owner?: CapitalLot["owner"];
  broker?: string;
}

const ORACLE_BROKER_GROUPS: ReadonlyMap<string, string> = new Map([
  ["", ""],
  ["transactions.csv", ""],
  ["my-2025-activity-final-v2.csv", ""],
  ["Coinbase", "coinbase"],
  ["coinbase-1099-da.csv", "coinbase"],
  ["Kraken", "kraken"],
  ["kraken.csv", "kraken"],
  ["Charles Schwab", "schwab"],
]);

function oracleBrokersConflict(left: string | undefined, right: string | undefined): boolean {
  const leftGroup = ORACLE_BROKER_GROUPS.get(left ?? "") ?? left ?? "";
  const rightGroup = ORACLE_BROKER_GROUPS.get(right ?? "") ?? right ?? "";
  return leftGroup !== "" && rightGroup !== "" && leftGroup !== rightGroup;
}

function linearDropMatchedByKey<T>(
  incoming: readonly T[],
  pool: readonly KeyPoolEntry[],
  entryOf: (record: T) => KeyPoolEntry,
): { kept: T[]; dropped: T[] } {
  const claimed = new Set<number>();
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const record of incoming) {
    const entry = entryOf(record);
    const index = pool.findIndex(
      (candidate, position) =>
        !claimed.has(position) &&
        candidate.key === entry.key &&
        !accountsConflict(candidate.account, entry.account) &&
        !oracleBrokersConflict(candidate.broker, entry.broker) &&
        !(candidate.owner && entry.owner && candidate.owner !== entry.owner),
    );
    if (index < 0) {
      kept.push(record);
      continue;
    }
    claimed.add(index);
    dropped.push(record);
  }
  return { kept, dropped };
}

describe("indexed dropMatchedByKey pool", () => {
  it("property: matches linear pool.findIndex oracle across random keys, owners, and account formats", () => {
    const rng = new SeededRng(0xd0_2001);
    const keys = ["lot-k0", "lot-k1", "lot-k2"];
    const owners: CapitalLot["owner"][] = [undefined, "primary", "spouse", "joint"];
    const accounts = ["", "123456789", "999996789", "123450000", "6789", "789", "89", "9", "xx-6789", "wallet-a", "WALLET-A", "wallet-b"];
    const brokers = [
      "",
      "transactions.csv",
      "my-2025-activity-final-v2.csv",
      "Coinbase",
      "coinbase-1099-da.csv",
      "Kraken",
      "kraken.csv",
      "Charles Schwab",
    ];
    for (let run = 0; run < 40; run++) {
      const pool: KeyPoolEntry[] = Array.from({ length: rng.int(0, 35) }, () => ({
        key: rng.pick(keys),
        account: rng.pick(accounts),
        owner: rng.pick(owners),
        broker: rng.pick(brokers),
      }));
      const incoming = Array.from({ length: rng.int(0, 35) }, (_, idx) => ({
        id: `lot-${idx}`,
        key: rng.pick(keys),
        account: rng.pick(accounts),
        owner: rng.pick(owners),
        broker: rng.pick(brokers),
      }));
      const actual = dropMatchedByKey(incoming, pool, (item) => item);
      const expected = linearDropMatchedByKey(incoming, pool, (item) => item);
      expect(actual.kept.map((item) => item.id)).toEqual(expected.kept.map((item) => item.id));
      expect(actual.dropped.map((item) => item.id)).toEqual(expected.dropped.map((item) => item.id));
    }
  });

  it("scales linearly on 5,000+5,000 crypto lots with shared and distinct keys", () => {
    const count = 5_000;
    const pool: KeyPoolEntry[] = Array.from({ length: count }, (_, i) => ({
      key: `BTC|2024-01-10|2025-02-15|${100_000 + (i % 10)}|50000`,
      account: String(100_000_000 + i),
      owner: i % 2 === 0 ? "primary" : "spouse",
    }));
    const incoming: (KeyPoolEntry & { id: string })[] = Array.from({ length: count }, (_, i) => ({
      id: `pdf-${i}`,
      key: `BTC|2024-01-10|2025-02-15|${100_000 + (i % 10)}|50000`,
      account: i < count / 2 ? String(100_000_000 + i) : String(200_000_000 + i),
      owner: i % 2 === 0 ? "primary" : "spouse",
    }));
    const start = performance.now();
    const result = dropMatchedByKey(incoming, pool, (item) => item);
    const elapsedMs = performance.now() - start;
    expect(result.dropped).toHaveLength(count / 2);
    expect(result.kept).toHaveLength(count / 2);
    expect(elapsedMs).toBeLessThan(2_000);
  });
});
