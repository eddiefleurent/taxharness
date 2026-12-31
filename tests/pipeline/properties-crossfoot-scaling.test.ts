import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { NormalizedPage } from "../../src/ai/native-pdf/native-pdf-money.js";
import { verifyStatementTotals } from "../../src/ai/native-pdf/native-pdf-statement.js";

type Box = "A" | "B" | "D" | "E" | "G" | "J";

interface BucketSpec {
  broker: string;
  account: string;
  box: Box;
  lots: { proceedsCents: number; basisCents: number; washSaleCents: number }[];
  hasDetails: boolean;
}

function boxMeta(box: Box) {
  return {
    term: box === "A" || box === "B" || box === "G" ? ("short" as const) : ("long" as const),
    covered: box === "A" || box === "D" || box === "G" || box === "J",
    source: box === "G" || box === "J" ? ("crypto" as const) : ("1099-b" as const),
  };
}

function makePage(
  pageIndex: number,
  form1099BSummaries: NonNullable<NormalizedPage["form1099BSummaries"]>,
  capitalLots: NonNullable<NormalizedPage["capitalLots"]>,
) {
  return { pageIndex, page: { form1099BSummaries, capitalLots } as NormalizedPage };
}

function arrayScanWork(run: () => void): number {
  const origFilter = Array.prototype.filter;
  const origSome = Array.prototype.some;
  const origEvery = Array.prototype.every;
  let scanned = 0;
  Object.defineProperty(Array.prototype, "filter", {
    configurable: true,
    writable: true,
    value: function <T>(this: T[], predicate: (value: T, index: number, array: T[]) => unknown, thisArg?: unknown) {
      scanned += this.length;
      return origFilter.call(this, predicate, thisArg);
    },
  });
  Object.defineProperty(Array.prototype, "some", {
    configurable: true,
    writable: true,
    value: function <T>(this: T[], predicate: (value: T, index: number, array: T[]) => unknown, thisArg?: unknown) {
      scanned += this.length;
      return origSome.call(this, predicate, thisArg);
    },
  });
  Object.defineProperty(Array.prototype, "every", {
    configurable: true,
    writable: true,
    value: function <T>(this: T[], predicate: (value: T, index: number, array: T[]) => unknown, thisArg?: unknown) {
      scanned += this.length;
      return origEvery.call(this, predicate, thisArg);
    },
  });
  try {
    run();
  } finally {
    Object.defineProperty(Array.prototype, "filter", { configurable: true, writable: true, value: origFilter });
    Object.defineProperty(Array.prototype, "some", { configurable: true, writable: true, value: origSome });
    Object.defineProperty(Array.prototype, "every", { configurable: true, writable: true, value: origEvery });
  }
  return scanned;
}

function buildScalingStatement(count: number, mode: "distinct-2p" | "distinct-many-p" | "same-acct" | "same-page") {
  const summaries: NonNullable<NormalizedPage["form1099BSummaries"]> = [];
  const lots: NonNullable<NormalizedPage["capitalLots"]> = [];
  for (let i = 0; i < count; i++) {
    const acct = mode === "same-acct" ? "1234" : String(i).padStart(4, "0");
    const box = i % 2 === 0 ? "A" : "D";
    const term = i % 2 === 0 ? ("short" as const) : ("long" as const);
    summaries.push({
      payerOrEmployerName: "Acme Broker",
      accountLast4: acct,
      form8949Box: box,
      term,
      covered: true,
      proceedsCents: 10_000 + i,
      basisCents: 8_000 + i,
      washSaleCents: 0,
      rowCount: 1,
    });
    lots.push({
      payerOrEmployerName: "Acme Broker",
      accountLast4: acct,
      form8949Box: box,
      term,
      covered: true,
      source: "1099-b",
      proceedsCents: 10_000 + i,
      basisCents: 8_000 + i,
      washSaleCents: 0,
    });
  }
  if (mode === "distinct-many-p") {
    return [...summaries.map((s, i) => makePage(i, [s], [])), ...lots.map((l, i) => makePage(count + i, [], [l]))];
  }
  if (mode === "same-page") {
    return [makePage(0, summaries, lots)];
  }
  return [makePage(0, summaries, []), makePage(1, [], lots)];
}

const lotArb = fc.record({
  proceedsCents: fc.integer({ min: 100, max: 500_000 }),
  basisCents: fc.integer({ min: 100, max: 500_000 }),
  washSaleCents: fc.integer({ min: 0, max: 50_000 }),
});

const boxArb = fc.constantFrom<Box>("A", "B", "D", "E", "G", "J");

describe("verifyStatementTotals indexed reconciliation and scaling", () => {
  it("reconciles multi-broker, multi-account, and mixed summary/detail statements against an independent sum oracle", () => {
    const bucketArb: fc.Arbitrary<BucketSpec> = fc.record({
      broker: fc.constantFrom("Alpha Securities", "Beta Brokerage", "Gamma Clearing"),
      account: fc.constantFrom("1001", "2002", "3003", "4004"),
      box: boxArb,
      lots: fc.array(lotArb, { minLength: 1, maxLength: 3 }),
      hasDetails: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.array(bucketArb, { minLength: 1, maxLength: 10 }), (rawBuckets) => {
        const deduped = new Map<string, BucketSpec>();
        for (const bucket of rawBuckets) {
          const key = `${bucket.broker}|${bucket.account}|${bucket.box}`;
          if (!deduped.has(key)) deduped.set(key, bucket);
        }
        const buckets = [...deduped.values()];
        const pages: ReturnType<typeof makePage>[] = [];
        let pageIndex = 0;
        let expectedProceeds = 0;
        let expectedBasis = 0;
        let expectedKeptCount = 0;
        const detailBackedSummaryPages: number[] = [];
        const detailPages: number[] = [];
        for (const bucket of buckets) {
          const meta = boxMeta(bucket.box);
          const sumProceeds = bucket.lots.reduce((acc, row) => acc + row.proceedsCents, 0);
          const sumBasis = bucket.lots.reduce((acc, row) => acc + row.basisCents, 0);
          const sumWash = bucket.lots.reduce((acc, row) => acc + row.washSaleCents, 0);
          expectedProceeds += sumProceeds;
          expectedBasis += sumBasis;
          const summaryPage = pageIndex++;
          pages.push(
            makePage(
              summaryPage,
              [
                {
                  payerOrEmployerName: bucket.broker,
                  accountLast4: bucket.account,
                  form8949Box: bucket.box,
                  term: meta.term,
                  covered: meta.covered,
                  proceedsCents: sumProceeds,
                  basisCents: sumBasis,
                  washSaleCents: sumWash,
                  ...(bucket.hasDetails ? { rowCount: bucket.lots.length } : {}),
                },
              ],
              [],
            ),
          );
          if (bucket.hasDetails) {
            detailBackedSummaryPages.push(summaryPage);
            expectedKeptCount += bucket.lots.length;
            const dPage = pageIndex++;
            detailPages.push(dPage);
            pages.push(
              makePage(
                dPage,
                [],
                bucket.lots.map((row) => ({
                  payerOrEmployerName: bucket.broker,
                  accountLast4: bucket.account,
                  form8949Box: bucket.box,
                  term: meta.term,
                  covered: meta.covered,
                  source: meta.source,
                  proceedsCents: row.proceedsCents,
                  basisCents: row.basisCents,
                  washSaleCents: row.washSaleCents,
                })),
              ),
            );
          } else {
            expectedKeptCount += 1;
          }
        }
        const result = verifyStatementTotals(pages);
        expect(result.mismatches.size).toBe(0);
        expect(result.kept.length).toBe(expectedKeptCount);
        expect(result.kept.reduce((acc, row) => acc + (row.proceedsCents ?? 0), 0)).toBe(expectedProceeds);
        expect(result.kept.reduce((acc, row) => acc + (row.basisCents ?? 0), 0)).toBe(expectedBasis);
        for (const p of detailBackedSummaryPages) expect(result.corroborated.has(p)).toBe(true);
        for (const p of detailPages) expect(result.verifiedPages.has(p)).toBe(true);
      }),
      { numRuns: 60 },
    );
  });

  it("isolates a single perturbed bucket mismatch without contaminating other accounts or brokers", () => {
    fc.assert(
      fc.property(
        fc.array(lotArb, { minLength: 1, maxLength: 3 }),
        fc.array(lotArb, { minLength: 1, maxLength: 3 }),
        fc.integer({ min: 1, max: 5_000 }),
        (cleanLots, badLots, drift) => {
          const sum = (rows: typeof cleanLots, key: "proceedsCents" | "basisCents" | "washSaleCents") =>
            rows.reduce((acc, row) => acc + row[key], 0);
          const pages = [
            makePage(
              0,
              [
                {
                  payerOrEmployerName: "Acme Broker",
                  accountLast4: "1111",
                  form8949Box: "A",
                  term: "short",
                  covered: true,
                  proceedsCents: sum(cleanLots, "proceedsCents"),
                  basisCents: sum(cleanLots, "basisCents"),
                  washSaleCents: sum(cleanLots, "washSaleCents"),
                  rowCount: cleanLots.length,
                },
              ],
              [],
            ),
            makePage(
              1,
              [],
              cleanLots.map((row) => ({
                payerOrEmployerName: "Acme Broker",
                accountLast4: "1111",
                form8949Box: "A",
                term: "short",
                covered: true,
                source: "1099-b",
                ...row,
              })),
            ),
            makePage(
              2,
              [
                {
                  payerOrEmployerName: "Acme Broker",
                  accountLast4: "2222",
                  form8949Box: "D",
                  term: "long",
                  covered: true,
                  proceedsCents: sum(badLots, "proceedsCents") + drift,
                  basisCents: sum(badLots, "basisCents"),
                  washSaleCents: sum(badLots, "washSaleCents"),
                  rowCount: badLots.length,
                },
              ],
              [],
            ),
            makePage(
              3,
              [],
              badLots.map((row) => ({
                payerOrEmployerName: "Acme Broker",
                accountLast4: "2222",
                form8949Box: "D",
                term: "long",
                covered: true,
                source: "1099-b",
                ...row,
              })),
            ),
          ];
          const result = verifyStatementTotals(pages);
          expect(result.mismatches.has(0)).toBe(false);
          expect(result.mismatches.has(1)).toBe(false);
          expect(result.verifiedPages.has(1)).toBe(true);
          expect(result.mismatches.has(2)).toBe(true);
          expect(result.mismatches.has(3)).toBe(true);
          expect(result.reasons.get(2)?.has("proceeds")).toBe(true);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("handles unnumbered accounts, account inheritance, and blank broker names identically", () => {
    fc.assert(
      fc.property(
        fc.array(lotArb, { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        fc.constantFrom("", "Solo Broker"),
        (lots, inherit, broker) => {
          const sumProceeds = lots.reduce((acc, row) => acc + row.proceedsCents, 0);
          const sumBasis = lots.reduce((acc, row) => acc + row.basisCents, 0);
          const sumWash = lots.reduce((acc, row) => acc + row.washSaleCents, 0);
          const pages = [
            makePage(
              0,
              [
                {
                  ...(broker ? { payerOrEmployerName: broker } : {}),
                  accountLast4: "9876",
                  form8949Box: "A",
                  term: "short",
                  covered: true,
                  proceedsCents: sumProceeds,
                  basisCents: sumBasis,
                  washSaleCents: sumWash,
                  rowCount: lots.length,
                },
              ],
              [],
            ),
            makePage(
              1,
              [],
              lots.map((row) => ({ ...(broker ? { payerOrEmployerName: broker } : {}), term: "unknown", source: "1099-b", ...row })),
            ),
          ];
          const result = verifyStatementTotals(pages, inherit ? new Set() : new Set([1]), inherit);
          expect(result.mismatches.size).toBe(0);
          expect(result.corroborated.has(0)).toBe(true);
          expect(result.verifiedPages.has(1)).toBe(true);
          expect(result.kept.every((row) => row.account === "9876" && row.form8949Box === "A")).toBe(true);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("verifies reported proceeds when the unreported basis sum overflows the safe integer range", () => {
    const basis = 6_000_000_000_000_000;
    const pages = [
      makePage(
        0,
        [
          {
            payerOrEmployerName: "Acme Broker",
            accountLast4: "1001",
            form8949Box: "A",
            term: "short",
            covered: true,
            proceedsCents: 200_000,
            rowCount: 2,
          },
        ],
        [],
      ),
      makePage(
        1,
        [],
        [
          {
            payerOrEmployerName: "Acme Broker",
            accountLast4: "1001",
            form8949Box: "A",
            term: "short",
            covered: true,
            source: "1099-b",
            proceedsCents: 100_000,
            basisCents: basis,
            washSaleCents: 0,
          },
          {
            payerOrEmployerName: "Acme Broker",
            accountLast4: "1001",
            form8949Box: "A",
            term: "short",
            covered: true,
            source: "1099-b",
            proceedsCents: 100_000,
            basisCents: basis,
            washSaleCents: 0,
          },
        ],
      ),
    ];
    const result = verifyStatementTotals(pages);
    expect(result.mismatches.size).toBe(0);
    expect(result.kept).toHaveLength(2);
    expect(result.corroborated.has(0)).toBe(true);
  });

  it.each([
    ["distinct accounts across two pages", "distinct-2p", 0],
    ["distinct accounts across separate pages", "distinct-many-p", 0],
    ["same account with conflicting summaries", "same-acct", 2],
    ["same-page headers and capital lots", "same-page", 0],
  ] as const)("scales linearly up to 2,000 summaries and 2,000 lots: %s", (_label, mode, expectedMismatches) => {
    const smallPages = buildScalingStatement(250, mode);
    const largePages = buildScalingStatement(2_000, mode);
    let smallResult: ReturnType<typeof verifyStatementTotals> | undefined;
    let largeResult: ReturnType<typeof verifyStatementTotals> | undefined;
    const smallWork = arrayScanWork(() => {
      smallResult = verifyStatementTotals(smallPages);
    });
    const largeWork = arrayScanWork(() => {
      largeResult = verifyStatementTotals(largePages);
    });
    expect(smallResult?.kept.length).toBe(250);
    expect(largeResult?.kept.length).toBe(2_000);
    expect(smallResult?.mismatches.size).toBe(expectedMismatches);
    expect(largeResult?.mismatches.size).toBe(expectedMismatches);
    expect(smallWork).toBeGreaterThan(0);
    expect(largeWork / smallWork).toBeLessThan(12);
  });
});
