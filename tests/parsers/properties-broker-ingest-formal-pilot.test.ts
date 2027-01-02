import { spawnSync } from "node:child_process";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildXlsx, encodeCsv, formatMoney } from "../../formal/parsers/broker-ingest-algebra-cases.js";
import { type BrokerIngestParsers, verifyBrokerIngestAlgebra } from "../../formal/parsers/check-broker-ingest-algebra.js";
import { parseCapitalCsv, parseExcel1099, parseTxf } from "../../src/parsers/index.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { form8949AdjustmentCents, form8949AdjustmentCode, form8949GainLossCents } from "../../src/tax/index.js";

const MD_HEADERS = [
  "1f Accrued Market Discount",
  "Box 1f Accrued Market Discount",
  "Accrued Market Discount",
  "Market Discount",
  "1f Market Discount",
] as const;

function oracleNetGainWithDiscount(proceeds: number, basis: number, wash: number, marketDiscount: number): number {
  const adjustedBasis = basis + marketDiscount;
  const economicLoss = Math.max(0, adjustedBasis - proceeds);
  const effectiveWash = Math.min(wash, economicLoss);
  return proceeds - basis + effectiveWash - marketDiscount;
}

describe("formal pilot #3: bounded multi-broker ingest conservation and zero-silent-drop algebra", () => {
  it("passes the exhaustive bounded checker with 0 counterexamples within 2.0s via API and CLI", async () => {
    const report = await verifyBrokerIngestAlgebra();
    expect(report.counterexamples).toEqual([]);
    expect(report.cases).toBeGreaterThanOrEqual(200);
    expect(report.conservationChecks).toBeGreaterThanOrEqual(80);
    expect(report.invarianceChecks).toBeGreaterThanOrEqual(140);
    expect(report.zeroSilentDropChecks).toBeGreaterThanOrEqual(20);
    expect(report.durationMs).toBeLessThanOrEqual(2_000);

    const proc = spawnSync("bun", ["formal/parsers/check-broker-ingest-algebra.ts"], { encoding: "utf8", timeout: 2_000 });
    expect(proc.status).toBe(0);
    expect(proc.signal).toBeNull();
    expect(proc.stdout).toContain("RESULT ok");
    const msMatch = /\b(\d+)ms\)/.exec(proc.stdout);
    expect(msMatch?.[1]).toMatch(/^\d+$/);
    expect(Number(msMatch?.[1])).toBeLessThanOrEqual(2_000);
  });

  it("catches every injected conservation, invariance, and zero-silent-drop retro-mutant", async () => {
    const mutants: ReadonlyArray<{ name: string; overrides: Partial<BrokerIngestParsers>; match: RegExp }> = [
      {
        name: "csv 1-cent proceeds drift",
        overrides: {
          parseCapitalCsv: (input, broker, filename, options) => {
            const res = parseCapitalCsv(input, broker, filename, options);
            const first = res.capitalLots[0];
            if (first) res.capitalLots[0] = { ...first, proceedsCents: first.proceedsCents + 1 };
            return res;
          },
        },
        match: /proceeds=/,
      },
      {
        name: "xlsx 1-cent cost-basis drift",
        overrides: {
          parseExcel1099: async (bytes, options) => {
            const res = await parseExcel1099(bytes, options);
            const first = res.capitalLots[0];
            if (first) res.capitalLots[0] = { ...first, costBasisCents: first.costBasisCents + 1 };
            return res;
          },
        },
        match: /xlsx:.*basis=/,
      },
      {
        name: "txf 1-cent proceeds drift",
        overrides: {
          parseTxf: (input, options) => {
            const res = parseTxf(input, options);
            const first = res.capitalLots[0];
            if (first) res.capitalLots[0] = { ...first, proceedsCents: first.proceedsCents - 1 };
            return res;
          },
        },
        match: /txf:.*proceeds=/,
      },
      {
        name: "dropped wash-sale adjustment",
        overrides: {
          parseCapitalCsv: (input, broker, filename, options) => {
            const res = parseCapitalCsv(input, broker, filename, options);
            res.capitalLots = res.capitalLots.map((l) => ({ ...l, washSaleDisallowedCents: 0 }));
            return res;
          },
        },
        match: /wash=/,
      },
      {
        name: "dropped Box 1f accrued market-discount adjustment",
        overrides: {
          parseCapitalCsv: (input, broker, filename, options) => {
            const res = parseCapitalCsv(input, broker, filename, options);
            res.capitalLots = res.capitalLots.map((l) => {
              if (!l.adjustmentCode?.includes("D")) return l;
              const { adjustmentCents: _a, adjustmentCode: _c, ...rest } = l;
              return rest;
            });
            return res;
          },
        },
        match: /marketDiscount=/,
      },
      {
        name: "negative-proceeds sign flip",
        overrides: {
          parseCapitalCsv: (input, broker, filename, options) => {
            const res = parseCapitalCsv(input, broker, filename, options);
            res.capitalLots = res.capitalLots.map((l) => ({ ...l, proceedsCents: Math.abs(l.proceedsCents) }));
            return res;
          },
        },
        match: /proceeds=/,
      },
      {
        name: "dropped untagged 1099-INT and 1099-DIV income",
        overrides: {
          parseCapitalCsv: (input, broker, filename, options) => {
            const res = parseCapitalCsv(input, broker, filename, options);
            return {
              ...res,
              ...(res.form1099Ints ? { form1099Ints: res.form1099Ints.map((r) => ({ ...r, box1InterestCents: 0 })) } : {}),
              ...(res.form1099Divs ? { form1099Divs: res.form1099Divs.map((r) => ({ ...r, box1aOrdinaryDividendsCents: 0 })) } : {}),
            };
          },
        },
        match: /intBox1=|divBox1a=/,
      },
      {
        name: "silent drop of malformed CSV row",
        overrides: {
          parseCapitalCsv: (input, broker, filename, options) => {
            if (input.includes("not-a-num")) return { capitalLots: [], warnings: [] };
            return parseCapitalCsv(input, broker, filename, options);
          },
        },
        match: /zero-silent-drop:csv-malformed-amount/,
      },
      {
        name: "silent drop of XLSX unsupported box and formula error warnings",
        overrides: {
          parseExcel1099: async (bytes, options) => {
            const res = await parseExcel1099(bytes, options);
            return { ...res, warnings: [] };
          },
        },
        match: /zero-silent-drop:xlsx-unsupported-int-box/,
      },
      {
        name: "silent drop of TXF unsupported reference code warning",
        overrides: {
          parseTxf: (input, options) => {
            const res = parseTxf(input, options);
            return { ...res, warnings: [] };
          },
        },
        match: /zero-silent-drop:txf-unsupported-code/,
      },
      {
        name: "BOM canonical invariance break",
        overrides: {
          parseCapitalCsv: (input, broker, filename, options) => {
            const res = parseCapitalCsv(input, broker, filename, options);
            if (input.startsWith("\uFEFF")) res.capitalLots = res.capitalLots.slice(1);
            return res;
          },
        },
        match: /bom|canonical invariance/,
      },
    ];

    for (const mutant of mutants) {
      const report = await verifyBrokerIngestAlgebra(mutant.overrides);
      expect(report.counterexamples.length, `mutant "${mutant.name}" escaped`).toBeGreaterThan(0);
      expect(
        report.counterexamples.some((ce) => mutant.match.test(ce)),
        `mutant "${mutant.name}" did not match ${mutant.match}; got=${report.counterexamples.join("; ")}`,
      ).toBe(true);
    }
  });

  it("conserves Form 1099-B Box 1f accrued market discount across CSV and XLSX and rejects conflicting adjustments", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...MD_HEADERS),
        fc.constantFrom("plain", "currency", "neg-dollar") as fc.Arbitrary<"plain" | "currency" | "neg-dollar">,
        fc.integer({ min: 1_000, max: 500_000 }),
        fc.integer({ min: 1_000, max: 500_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        fc.boolean(),
        async (mdHeader, style, proceeds, basis, rawWash, marketDiscount, includeGainCol) => {
          const maxLoss = Math.max(0, basis + marketDiscount - proceeds);
          const wash = Math.min(rawWash, maxLoss);
          const gain = oracleNetGainWithDiscount(proceeds, basis, wash, marketDiscount);
          const headers = [
            "Description",
            "Date Acquired",
            "Date Sold",
            "Proceeds",
            "Cost Basis",
            "Wash Sale Loss Disallowed",
            mdHeader,
            ...(includeGainCol ? ["Gain/Loss"] : []),
            "Covered",
            "Term",
          ];
          const row = [
            "Corporate Bond",
            "01/15/2021",
            "06/20/2025",
            formatMoney(proceeds, style),
            formatMoney(basis, style),
            formatMoney(wash, style),
            formatMoney(marketDiscount, style),
            ...(includeGainCol ? [formatMoney(gain, style)] : []),
            "Yes",
            "Long",
          ];
          const csvRes = parseCapitalCsv(encodeCsv([headers, row]), "Fidelity", "bond.csv");
          const xlsRes = await parseExcel1099(buildXlsx([{ name: "1099-B", rows: [headers, row] }]), { broker: "Fidelity" });
          for (const res of [csvRes, xlsRes]) {
            expect(res.capitalLots).toHaveLength(1);
            const lot = res.capitalLots[0]!;
            expect(lot.proceedsCents).toBe(proceeds);
            expect(lot.costBasisCents).toBe(basis);
            expect(lot.washSaleDisallowedCents).toBe(wash);
            expect(lot.adjustmentCode).toBe("D");
            expect(lot.adjustmentCents).toBe(-marketDiscount);
            expect(form8949AdjustmentCode(lot)).toBe(wash > 0 ? "DW" : "D");
            expect(form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot))).toBe(gain);
            expect(res.warnings.some((w) => /Box 1f accrued market discount/i.test(w))).toBe(true);
          }

          const zeroRow = [
            "Equity Stock",
            "01/15/2021",
            "06/20/2025",
            formatMoney(proceeds, style),
            formatMoney(basis, style),
            formatMoney(0, style),
            formatMoney(0, style),
            ...(includeGainCol ? [formatMoney(proceeds - basis, style)] : []),
            "Yes",
            "Long",
          ];
          const zeroRes = parseCapitalCsv(encodeCsv([headers, zeroRow]), "Fidelity", "stock.csv");
          expect(zeroRes.capitalLots[0]?.adjustmentCode).toBeUndefined();
          expect(zeroRes.capitalLots[0]?.adjustmentCents).toBeUndefined();
          expect(zeroRes.warnings).toEqual([]);
        },
      ),
      { numRuns: 40, seed: 0x1099b1f3 },
    );

    const agreedCsv = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Code(s),Amount of Adjustment,1f Accrued Market Discount,Covered,Term",
      "Bond A,01/01/2021,05/01/2025,$100.00,$80.00,D,($5.00),$5.00,Yes,Long",
      "Bond B,01/01/2021,05/01/2025,$100.00,$80.00,O,($1.25),$5.00,Yes,Long",
    ].join("\n");
    const agreed = parseCapitalCsv(agreedCsv, "Broker");
    expect(sumSafeCents(agreed.capitalLots.map((l) => l.adjustmentCents ?? 0))).toBe(-1_125);
    expect(agreed.capitalLots.map((l) => l.adjustmentCode)).toEqual(["D", "DO"]);

    expect(() =>
      parseCapitalCsv(
        "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Code(s),Amount of Adjustment,1f Accrued Market Discount\nBond,01/01/2021,05/01/2025,100.00,80.00,D,-5.00,4.00\n",
        "Broker",
      ),
    ).toThrow(/Market discount columns disagree/);
    expect(() =>
      parseCapitalCsv(
        "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Code(s),Amount of Adjustment\nBond,01/01/2021,05/01/2025,100.00,80.00,D,5.00\n",
        "Broker",
      ),
    ).toThrow(/Market discount adjustment must be negative/);
  });
});
