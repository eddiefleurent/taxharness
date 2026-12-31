import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CapitalLotLimitError } from "../../src/pipeline/capital-lot-limit.js";
import { mergeDraftCapitalLots } from "../../src/pipeline/capital-lot-merge.js";
import { mergeDraftBatch, uniqueId } from "../../src/pipeline/return-merge.js";
import { type CapitalLot, CapitalLotSchema, MAX_CAPITAL_LOTS } from "../../src/tax/core/schemas.js";

const BROKER_ALIASES: Record<string, string> = {
  fidelity: "fidelity",
  "fidelity investments": "fidelity",
  "national financial services": "fidelity",
  schwab: "schwab",
  "charles schwab": "schwab",
  vanguard: "vanguard",
  coinbase: "coinbase",
};

const PLACEHOLDER_BROKERS = new Set(["", "unknown", "unknown broker", "n/a", "na", "none", "-"]);
const PLACEHOLDER_ACCOUNTS = new Set(["unknown", "n/a", "na", "none", "redacted", "missing", "unassigned", "-"]);

function oracleDateKey(date: string | undefined): string {
  const text = date?.trim().toLowerCase() ?? "";
  if (text === "inherited") return "inherited";
  const mdy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (!mdy) return text;
  return `${mdy[3]}-${(mdy[1] ?? "").padStart(2, "0")}-${(mdy[2] ?? "").padStart(2, "0")}`;
}

function oracleBrokerKey(broker: string | undefined): string {
  const raw = broker?.trim().toLowerCase() ?? "";
  if (raw === "" || PLACEHOLDER_BROKERS.has(raw)) return "";
  return BROKER_ALIASES[raw] ?? raw;
}

function oracleIsMasked(accountId: string | undefined): boolean {
  const norm = accountId?.trim().toLowerCase() ?? "";
  if (norm === "") return false;
  if (/[*•#]/.test(norm)) return true;
  const stripped = norm.replace(/[- \t_.]/g, "");
  if (/^[x*•#]{2,}\d+$/.test(stripped)) return true;
  const digits = norm.replace(/\D/g, "");
  if (/x/.test(norm) && digits.length <= 4) return true;
  return /^\d{1,4}$/.test(stripped);
}

function oracleIsVerified(lot: CapitalLot): boolean {
  const broker = lot.broker.trim().toLowerCase();
  if (PLACEHOLDER_BROKERS.has(broker)) return false;
  const acct = lot.accountId?.trim().toLowerCase() ?? "";
  if (acct === "" || PLACEHOLDER_ACCOUNTS.has(acct) || oracleIsMasked(acct)) return false;
  const stripped = acct.replace(/[^\p{L}\p{N}]/gu, "");
  return stripped !== "" && !/^\d{1,4}$/.test(stripped);
}

function oracleAccountsConflict(left: string | undefined, right: string | undefined): boolean {
  const a = left?.trim().toLowerCase() ?? "";
  const b = right?.trim().toLowerCase() ?? "";
  if (a === "" || b === "") return false;
  const da = a.replace(/\D/g, "");
  const db = b.replace(/\D/g, "");
  if (da === "" || db === "") return a !== b;
  if (da.length > 4 && db.length > 4) return da !== db;
  const width = Math.min(4, da.length, db.length);
  return da.slice(-width) !== db.slice(-width);
}

function oracleNameWithNumber(left: string, right: string): boolean {
  const isNum = (v: string) => v.replace(/\D/g, "").length >= 4;
  const isName = (v: string) => /\p{L}/u.test(v) && !isNum(v);
  return (isName(left) && isNum(right)) || (isName(right) && isNum(left));
}

function oracleExactKey(lot: CapitalLot, overrideAccount?: string | null): string {
  const acct = overrideAccount === null ? "" : (overrideAccount ?? lot.accountId ?? "").trim().toLowerCase();
  const normBroker = lot.broker.trim().toLowerCase().replace(/\s+/g, " ");
  return JSON.stringify([
    lot.source,
    normBroker,
    lot.description,
    lot.accountType ?? null,
    lot.term,
    lot.covered,
    lot.reportedOn1099B !== false,
    lot.dateAcquired !== undefined ? oracleDateKey(lot.dateAcquired) : null,
    lot.dateSold !== undefined ? oracleDateKey(lot.dateSold) : null,
    lot.proceedsCents,
    lot.costBasisCents,
    lot.washSaleDisallowedCents ?? 0,
    lot.owner ?? "primary",
    acct || null,
    lot.corrected === true,
  ]);
}

function oracleSaleKey(lot: CapitalLot): string {
  return JSON.stringify([
    lot.description.trim().replace(/\s+/g, " ").toLowerCase(),
    oracleDateKey(lot.dateAcquired),
    oracleDateKey(lot.dateSold),
    lot.term,
    lot.covered,
    lot.proceedsCents,
    lot.costBasisCents,
    lot.washSaleDisallowedCents ?? 0,
    lot.source === "1099-b" ? (lot.reportedOn1099B === false ? 0 : 1) : null,
  ]);
}

function oracleUniqueId(id: string, taken: Set<string>): string {
  if (!taken.has(id)) return id;
  let suffix = 2;
  while (taken.has(`${id}~${suffix}`)) suffix += 1;
  return `${id}~${suffix}`;
}

function oracleMergeCapitalLots(
  existing: readonly CapitalLot[],
  incoming: readonly CapitalLot[],
  options: { replayBatch: boolean; filename: string },
) {
  const replayCounts = new Map<string, number>();
  const replayBare: Array<{ key: string; bareKey: string; accountId: string }> = [];
  for (const lot of existing) {
    const key = oracleExactKey(lot);
    replayCounts.set(key, (replayCounts.get(key) ?? 0) + 1);
    if (lot.accountId) {
      replayBare.push({ key, bareKey: oracleExactKey(lot, null), accountId: lot.accountId });
    }
  }
  const dupCounts = new Map<string, number>();
  const candidates = existing.map((lot) => {
    const exactKey = oracleExactKey(lot);
    dupCounts.set(exactKey, (dupCounts.get(exactKey) ?? 0) + 1);
    return {
      lot,
      exactKey,
      saleKey: oracleSaleKey(lot),
      account: lot.accountId?.trim() || lot.accountLast4?.trim() || "",
      brokerKey: oracleBrokerKey(lot.broker),
      corrected: lot.corrected === true,
      claimed: false,
    };
  });
  const records: CapitalLot[] = [...existing];
  const taken = new Set(existing.map((lot) => lot.id));
  let skipped = 0;
  let verifiedDropped = 0;
  let maskedKept = 0;
  let unverifiedKept = 0;
  let renamedKept = 0;
  let added = 0;

  for (const lot of incoming) {
    const key = oracleExactKey(lot);
    if (options.replayBatch) {
      const rem = replayCounts.get(key) ?? 0;
      if (rem > 0) {
        replayCounts.set(key, rem - 1);
        skipped += 1;
        continue;
      }
      if (!lot.accountId || oracleIsMasked(lot.accountId)) {
        const bareKey = oracleExactKey(lot, null);
        const matched = replayBare.find(
          (entry) =>
            entry.bareKey === bareKey && (replayCounts.get(entry.key) ?? 0) > 0 && !oracleAccountsConflict(lot.accountId, entry.accountId),
        );
        if (matched) {
          replayCounts.set(matched.key, (replayCounts.get(matched.key) ?? 0) - 1);
          skipped += 1;
          continue;
        }
      }
    } else {
      const rem = dupCounts.get(key) ?? 0;
      if (rem > 0) {
        dupCounts.set(key, rem - 1);
        const exact = candidates.find((c) => !c.claimed && c.exactKey === key);
        if (exact) exact.claimed = true;
        if (oracleIsVerified(lot)) {
          skipped += 1;
          verifiedDropped += 1;
          continue;
        }
        if (oracleIsMasked(lot.accountId)) maskedKept += 1;
        else unverifiedKept += 1;
      } else {
        const saleKey = oracleSaleKey(lot);
        const account = lot.accountId?.trim() || lot.accountLast4?.trim() || "";
        const brokerKey = oracleBrokerKey(lot.broker);
        const verified = oracleIsVerified(lot);
        const corrected = lot.corrected === true;
        const sameSale = (c: (typeof candidates)[number]) =>
          !c.claimed &&
          c.corrected === corrected &&
          c.lot.source === lot.source &&
          c.saleKey === saleKey &&
          (c.lot.owner === undefined || lot.owner === undefined || c.lot.owner === lot.owner) &&
          (c.brokerKey === "" || brokerKey === "" || c.brokerKey === brokerKey);
        const cand = candidates.find(
          (c) => sameSale(c) && !oracleAccountsConflict(c.account, account) && (!verified || !oracleIsVerified(c.lot)),
        );
        const renamed = cand ? undefined : candidates.find((c) => sameSale(c) && oracleNameWithNumber(c.account, account));
        const overlap = cand ?? renamed;
        if (overlap) {
          overlap.claimed = true;
          if (renamed) renamedKept += 1;
          else if (oracleIsMasked(lot.accountId) || oracleIsMasked(overlap.lot.accountId)) maskedKept += 1;
          else unverifiedKept += 1;
        }
      }
    }
    const id = oracleUniqueId(lot.id, taken);
    taken.add(id);
    records.push(id !== lot.id ? { ...lot, id } : lot);
    added += 1;
  }

  const label = options.filename;
  const tail = "cannot establish the same account. Compare the source files before filing.";
  const warnings: Array<{ filename: string; message: string }> = [];
  if (maskedKept > 0) {
    warnings.push({
      filename: label,
      message: `${maskedKept} lot(s) in ${label} match an earlier lot except for a masked account identifier. TaxHarness kept them because a masked identifier ${tail}`,
    });
  }
  if (unverifiedKept > 0) {
    warnings.push({
      filename: label,
      message: `${unverifiedKept} lot(s) in ${label} match an earlier lot but have no verified account identifier. TaxHarness kept them because the same account cannot be established. Compare the source files before filing.`,
    });
  }
  if (renamedKept > 0) {
    warnings.push({
      filename: label,
      message: `${renamedKept} lot(s) in ${label} may duplicate an earlier lot: one copy identifies the account by name and the other by number. TaxHarness kept both because the name ${tail}`,
    });
  }
  if (verifiedDropped > 0) {
    warnings.push({
      filename: label,
      message: `${verifiedDropped} lot(s) in ${label} duplicate lots from an earlier upload and were dropped. Check that the uploaded files do not overlap.`,
    });
  }
  return { rows: records, added, skipped, warnings };
}

function makeLot(index: number, overrides: Partial<CapitalLot> = {}): CapitalLot {
  return CapitalLotSchema.parse({
    id: `lot-${index}`,
    source: "1099-b",
    broker: "Fidelity",
    description: `ASSET-${index}`,
    dateAcquired: "2024-01-10",
    dateSold: "2025-03-15",
    proceedsCents: 10_000 + index,
    costBasisCents: 8_000,
    washSaleDisallowedCents: 0,
    term: "long",
    covered: true,
    reportedOn1099B: true,
    ...overrides,
  });
}

function measureMergeWork(run: () => void): { setHasCalls: number; toLowerCalls: number } {
  const origHas = Set.prototype.has;
  const origLower = String.prototype.toLowerCase;
  let setHasCalls = 0;
  let toLowerCalls = 0;
  Object.defineProperty(Set.prototype, "has", {
    value: function (this: Set<unknown>, value: unknown) {
      setHasCalls += 1;
      return origHas.call(this, value);
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(String.prototype, "toLowerCase", {
    value: function (this: string) {
      toLowerCalls += 1;
      return origLower.call(this);
    },
    configurable: true,
    writable: true,
  });
  try {
    run();
  } finally {
    Object.defineProperty(Set.prototype, "has", { value: origHas, configurable: true, writable: true });
    Object.defineProperty(String.prototype, "toLowerCase", { value: origLower, configurable: true, writable: true });
  }
  return { setHasCalls, toLowerCalls };
}

describe("indexed capital-lot merge equivalence and non-quadratic scaling", () => {
  it("property: mergeDraftCapitalLots matches brute-force oracle across collisions, missing dates, masked accounts, and distinct brokers", async () => {
    const lotSpecArb = fc.record({
      id: fc.constantFrom("lot-1", "lot-1~2", "lot-1~3", "lot-2", "shared"),
      source: fc.constantFrom("1099-b" as const, "crypto" as const),
      broker: fc.constantFrom("Fidelity", "Fidelity Investments", "Schwab", "Charles Schwab", "Vanguard", "Unknown", "N/A"),
      description: fc.constantFrom("AAPL", "MSFT", "BTC"),
      dateAcquired: fc.constantFrom(undefined, "2024-01-10", "01/10/2024", "VARIOUS", "INHERITED"),
      dateSold: fc.constantFrom(undefined, "2025-03-15", "03/15/2025"),
      proceedsCents: fc.constantFrom(10_000, 20_000),
      costBasisCents: fc.constantFrom(8_000, 12_000),
      accountId: fc.constantFrom(
        undefined,
        "ACCT-00001234",
        "ACCT-00005678",
        "****1234",
        "xxxx1234",
        "1234",
        "5678",
        "Taxable Brokerage",
        "Individual Joint",
        "unknown",
      ),
      accountLast4: fc.constantFrom(undefined, "1234", "5678"),
      owner: fc.constantFrom(undefined, "primary" as const, "spouse" as const, "joint" as const),
      reportedOn1099B: fc.boolean(),
    });

    await fc.assert(
      fc.property(
        fc.array(lotSpecArb, { minLength: 0, maxLength: 18 }),
        fc.array(lotSpecArb, { minLength: 0, maxLength: 18 }),
        fc.boolean(),
        (existingSpecs, incomingSpecs, replayBatch) => {
          const toLot = (spec: (typeof existingSpecs)[number]) =>
            CapitalLotSchema.parse({
              id: spec.id,
              source: spec.source,
              broker: spec.broker,
              description: spec.description,
              ...(spec.dateAcquired !== undefined ? { dateAcquired: spec.dateAcquired } : {}),
              ...(spec.dateSold !== undefined ? { dateSold: spec.dateSold } : {}),
              proceedsCents: spec.proceedsCents,
              costBasisCents: spec.costBasisCents,
              washSaleDisallowedCents: 0,
              term: "long",
              covered: true,
              reportedOn1099B: spec.reportedOn1099B,
              ...(spec.accountId !== undefined ? { accountId: spec.accountId } : {}),
              ...(spec.accountLast4 !== undefined ? { accountLast4: spec.accountLast4 } : {}),
              ...(spec.owner !== undefined ? { owner: spec.owner } : {}),
            });

          const existing = existingSpecs.map(toLot);
          const incoming = incomingSpecs.map(toLot);
          const actual = mergeDraftCapitalLots(
            { taxInput: { capitalLots: existing }, fileKeys: ["base.csv"] },
            { taxInput: { capitalLots: incoming }, fileKeys: replayBatch ? ["base.csv"] : ["incoming.csv"] },
            { uploadMap: replayBatch ? [0] : [1], filesAdded: replayBatch ? 0 : 1, offset: 1, resolveId: uniqueId },
          );
          const expected = oracleMergeCapitalLots(existing, incoming, { replayBatch, filename: replayBatch ? "base.csv" : "incoming.csv" });

          expect(actual.rows).toEqual(expected.rows);
          expect(actual.added).toBe(expected.added);
          expect(actual.skipped).toBe(expected.skipped);
          expect(actual.warnings).toEqual(expected.warnings);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("property: stateful uniqueId matches stateless suffix probing across arbitrary collision sequences", async () => {
    await fc.assert(
      fc.property(
        fc.array(fc.constantFrom("a", "a~2", "a~3", "b", "b~2", "c"), { minLength: 0, maxLength: 10 }),
        fc.array(fc.constantFrom("a", "a~2", "b", "c"), { minLength: 1, maxLength: 40 }),
        (initial, incoming) => {
          const statelessTaken = new Set<string>(initial);
          const statefulTaken = new Set<string>(initial);
          const nextSuffix = new Map<string, number>();
          const statelessOut: string[] = [];
          const statefulOut: string[] = [];

          for (const id of incoming) {
            const s1 = oracleUniqueId(id, statelessTaken);
            statelessTaken.add(s1);
            statelessOut.push(s1);

            const s2 = uniqueId(id, statefulTaken, nextSuffix);
            statefulTaken.add(s2);
            statefulOut.push(s2);
          }

          expect(statefulOut).toEqual(statelessOut);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("scales non-quadratically at 5,000 existing x 5,000 incoming lots with colliding record IDs", () => {
    const buildWorkload = (count: number) => {
      const existing = Array.from({ length: count }, (_, i) =>
        makeLot(i, {
          id: "colliding-lot-id",
          broker: i % 2 === 0 ? "Fidelity" : "Schwab",
          accountId: i % 3 === 0 ? "****1234" : `ACCT-0000${1000 + (i % 50)}`,
          proceedsCents: 10_000 + i,
          costBasisCents: 5_000 + i,
        }),
      );
      const incoming = Array.from({ length: count }, (_, i) =>
        makeLot(count + i, {
          id: "colliding-lot-id",
          broker: i % 2 === 0 ? "Fidelity Investments" : "Charles Schwab",
          accountId: i % 3 === 0 ? "xxxx1234" : `ACCT-0000${2000 + (i % 50)}`,
          proceedsCents: 50_000 + i,
          costBasisCents: 25_000 + i,
        }),
      );
      return { existing, incoming };
    };

    const measureCount = (count: number) => {
      const { existing, incoming } = buildWorkload(count);
      let result: ReturnType<typeof mergeDraftCapitalLots> | undefined;
      const work = measureMergeWork(() => {
        result = mergeDraftCapitalLots(
          { taxInput: { capitalLots: existing }, fileKeys: ["broker-a.csv"] },
          { taxInput: { capitalLots: incoming }, fileKeys: ["broker-b.csv"] },
          { uploadMap: [1], filesAdded: 1, offset: 1, resolveId: uniqueId },
        );
      });
      expect(result?.rows).toHaveLength(count * 2);
      expect(result?.added).toBe(count);
      expect(result?.skipped).toBe(0);
      expect(result?.rows?.[count]?.id).toBe("colliding-lot-id~2");
      expect(result?.rows?.[count * 2 - 1]?.id).toBe(`colliding-lot-id~${count + 1}`);
      return work;
    };

    const small = measureCount(500);
    const large = measureCount(MAX_CAPITAL_LOTS);
    expect(small.setHasCalls).toBeGreaterThan(0);
    expect(small.toLowerCalls).toBeGreaterThan(0);
    expect(large.setHasCalls / small.setHasCalls).toBeLessThan(12);
    expect(large.toLowerCalls / small.toLowerCalls).toBeLessThan(12);

    const sameSaleMeasure = (count: number) => {
      const sameSaleExisting = Array.from({ length: count }, (_, i) =>
        makeLot(i, {
          id: "same-sale-id",
          description: "AAPL",
          proceedsCents: 10_000,
          costBasisCents: 8_000,
          accountId: i % 2 === 0 ? "****1234" : `ACCT-0000${1000 + (i % 10)}`,
        }),
      );
      const sameSaleIncoming = Array.from({ length: count }, (_, i) =>
        makeLot(count + i, {
          id: "same-sale-id",
          description: "AAPL",
          proceedsCents: 10_000,
          costBasisCents: 8_000,
          accountId: i % 2 === 0 ? "xxxx1234" : "Taxable Brokerage",
        }),
      );
      let sameSaleMerged: ReturnType<typeof mergeDraftCapitalLots> | undefined;
      const work = measureMergeWork(() => {
        sameSaleMerged = mergeDraftCapitalLots(
          { taxInput: { capitalLots: sameSaleExisting }, fileKeys: ["same-a.csv"] },
          { taxInput: { capitalLots: sameSaleIncoming }, fileKeys: ["same-b.csv"] },
          { uploadMap: [1], filesAdded: 1, offset: 1, resolveId: uniqueId },
        );
      });
      expect(sameSaleMerged?.rows).toHaveLength(count * 2);
      expect(sameSaleMerged?.warnings.length).toBeGreaterThan(0);
      return work;
    };

    const sameSaleSmall = sameSaleMeasure(500);
    const sameSaleLarge = sameSaleMeasure(MAX_CAPITAL_LOTS);
    expect(sameSaleLarge.setHasCalls / sameSaleSmall.setHasCalls).toBeLessThan(12);
    expect(sameSaleLarge.toLowerCalls / sameSaleSmall.toLowerCalls).toBeLessThan(12);
  });

  it("enforces lot cap without quadratic ID probing when 5,000 existing x 5,000 incoming lots share colliding IDs", () => {
    const baseInput = { taxYear: 2025 as const, filingStatus: "single" as const, state: "NC" as const };
    const existing = Array.from({ length: MAX_CAPITAL_LOTS }, (_, i) =>
      makeLot(i, { id: "dup-id", accountId: "ACCT-00001234", proceedsCents: 10_000 + i }),
    );
    const incomingDistinct = Array.from({ length: MAX_CAPITAL_LOTS }, (_, i) =>
      makeLot(MAX_CAPITAL_LOTS + i, { id: "dup-id", accountId: "ACCT-00005678", proceedsCents: 90_000 + i }),
    );

    const work = measureMergeWork(() => {
      expect(() =>
        mergeDraftBatch(
          { taxInput: { ...baseInput, capitalLots: existing }, audit: [], fileKeys: ["a.csv"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: { ...baseInput, capitalLots: incomingDistinct }, fileKeys: ["b.csv"] },
        ),
      ).toThrow(CapitalLotLimitError);
    });
    expect(work.setHasCalls).toBeLessThan(MAX_CAPITAL_LOTS * 20);
  });
});
