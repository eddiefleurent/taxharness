import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseMoneyCents } from "../../src/parsers/amount.js";
import { parseBrokerCsv, parseCapitalCsv, parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { validateBrokerCsv } from "../../src/parsers/broker-export-validate.js";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form8949Box } from "../../src/tax/form-8949-boxes.js";
import { type FixtureSheet, makeXls, makeXlsx } from "../helpers/excel-fixtures.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const usd = (cents: number): string => {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  const frac = String(abs % 100).padStart(2, "0");
  return neg ? `($${whole}.${frac})` : `$${whole}.${frac}`;
};

const q = (cell: string): string => `"${cell.replaceAll('"', '""')}"`;

function oracleHoldingPeriod(acquiredIso: string, soldIso: string): "short" | "long" {
  const [ay, am, ad] = acquiredIso.split("-").map(Number) as [number, number, number];
  const [sy, sm, sd] = soldIso.split("-").map(Number) as [number, number, number];
  return Date.UTC(sy, sm - 1, sd) > Date.UTC(ay + 1, am - 1, ad) ? "long" : "short";
}

function oracleDigitalBox(term: "short" | "long", brokerReported: boolean, covered: boolean): string {
  if (!brokerReported) return term === "short" ? "I" : "L";
  if (covered) return term === "short" ? "G" : "J";
  return term === "short" ? "H" : "K";
}

function parseCsvAllModes(csv: string, broker = "Brokerage", filename = "report.csv") {
  const streamed = parseCapitalCsv(csv, broker, filename);
  const materialized = parseCapitalRows(readCsv(csv), broker, filename);
  expect(materialized).toEqual(streamed);
  return streamed;
}

describe("TY2026 Form 1099-DA and multi-broker CSV/XLSX parser hardening", () => {
  it("parses standalone gross-proceeds-only 1099-DA exports without a Cost Basis column and TY2026 DTI basis-reported exports in CSV and XLSX", async () => {
    const dtis = [
      { code: "4H95J0R2X", name: "Bitcoin" },
      { code: "X9J9K872S", name: "Ethereum" },
      { code: "20J63Z4N3", name: "Solana" },
    ] as const;

    await runAsyncProperty({
      name: "1099-da gross-proceeds-only vs ty2026 covered dti parity",
      runs: 25,
      baseSeed: 0x2026_da01,
      generate: (rng) => ({
        asset: rng.pick(dtis),
        dtiHeader: rng.pick(["DTI", "Digital Token Identifier", "Box 1a Code for Digital Asset", "1a DTI"] as const),
        proceeds1: rng.cents(500, 250_000),
        proceeds2: rng.cents(500, 250_000),
        basis2: rng.cents(500, 250_000),
        longTerm1: rng.bool(0.5),
        longTerm2: rng.bool(0.5),
        covered2: rng.bool(0.5),
      }),
      check: async ({ asset, dtiHeader, proceeds1, proceeds2, basis2, longTerm1, longTerm2, covered2 }) => {
        const acq1 = longTerm1 ? "2023-03-10" : "2025-02-10";
        const sold1 = "2025-11-15";
        const ty2025Header = [
          dtiHeader,
          "Box 1b Name of Digital Asset",
          "Box 1c Number of Units",
          "Box 1d Date Acquired",
          "Box 1e Date Sold or Disposed of",
          "Box 1f Proceeds",
          "Box 9 Noncovered Security",
        ];
        const ty2025Row = [asset.code, asset.name, "0.5", acq1, sold1, usd(proceeds1), "Yes"];
        const ty2025Csv = [ty2025Header.map(q).join(","), ty2025Row.map(q).join(",")].join("\n");
        const csv2025 = parseCsvAllModes(ty2025Csv, "Coinbase", "ty2025-1099da.csv");
        const xlsx2025 = await parseExcel1099(makeXlsx([{ name: "1099-DA", rows: [ty2025Header, ty2025Row] }]), {
          broker: "Coinbase",
          filename: "ty2025-1099da.xlsx",
        });

        for (const res of [csv2025, xlsx2025]) {
          expect(res.capitalLots).toHaveLength(1);
          const lot = res.capitalLots[0]!;
          expect(lot.source).toBe("crypto");
          expect(lot.symbol).toBe(asset.code);
          expect(lot.description).toBe(`${asset.code} - ${asset.name}`);
          expect(lot.quantity).toBe(0.5);
          expect(lot.covered).toBe(false);
          expect(lot.proceedsCents).toBe(proceeds1);
          expect(lot.costBasisCents).toBe(0);
          expect(form8949Box(lot)).toBe(longTerm1 ? "K" : "H");
          expect(res.warnings.some((w) => /missing cost basis/i.test(w))).toBe(true);
        }

        const acq2 = longTerm2 ? "2024-01-15" : "2026-01-15";
        const sold2 = "2026-10-20";
        const ty2026Header = [
          dtiHeader,
          "Box 1b Name of Digital Asset",
          "Box 1c Number of Units",
          "Box 1d Date Acquired",
          "Box 1e Date Sold or Disposed",
          "Box 1f Proceeds",
          "Box 1g Cost or Other Basis",
          "Box 2 Basis Reported to IRS",
        ];
        const ty2026Row = [asset.code, asset.name, "1.25", acq2, sold2, usd(proceeds2), usd(basis2), covered2 ? "Yes" : "No"];
        const ty2026Csv = [ty2026Header.map(q).join(","), ty2026Row.map(q).join(",")].join("\n");
        const csv2026 = parseCsvAllModes(ty2026Csv, "Kraken", "ty2026-1099da.csv");
        const xlsx2026 = await parseExcel1099(makeXlsx([{ name: "1099-DA", rows: [ty2026Header, ty2026Row] }]), {
          broker: "Kraken",
          filename: "ty2026-1099da.xlsx",
        });

        const expectedBox = oracleDigitalBox(longTerm2 ? "long" : "short", true, covered2);
        for (const res of [csv2026, xlsx2026]) {
          expect(res.capitalLots).toHaveLength(1);
          const lot = res.capitalLots[0]!;
          expect(lot.source).toBe("crypto");
          expect(lot.symbol).toBe(asset.code);
          expect(lot.covered).toBe(covered2);
          expect(lot.proceedsCents).toBe(proceeds2);
          expect(lot.costBasisCents).toBe(basis2);
          expect(form8949Box(lot)).toBe(expectedBox);
        }
      },
    });
  });

  it("maps broker-reported vs non-broker columns and Code G/H/I/J/K/L box expressions with conflict rejection and warnings", () => {
    const boxLabels = [
      { raw: "Code G", box: "G" },
      { raw: "BoxH", box: "H" },
      { raw: "Form 8949 (I)", box: "I" },
      { raw: "Long-Term Basis Reported (J)", box: "J" },
      { raw: "Long-Term Noncovered (K)", box: "K" },
      { raw: "1099-DA (L)", box: "L" },
    ] as const;

    fc.assert(
      fc.property(
        fc.constantFrom(...boxLabels),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 1_000, max: 500_000 }),
        fc.integer({ min: 1_000, max: 500_000 }),
        (boxSpec, isLong, isCovered, proceedsCents, basisCents) => {
          const isShortBox = "GHI".includes(boxSpec.box);
          const acqForBox = isShortBox ? "2026-02-01" : "2024-02-01";
          const boxCsv = [
            "1a Code for Digital Asset,1b Name of Digital Asset,1d Date Acquired,1e Date Sold,1f Proceeds,1g Cost or Other Basis,1099-DA Box",
            `4H95J0R2X,Bitcoin,${acqForBox},2026-11-10,${q(usd(proceedsCents))},${q(usd(basisCents))},${q(boxSpec.raw)}`,
          ].join("\n");
          const boxParsed = parseCsvAllModes(boxCsv, "Exchange", "boxes.csv");
          expect(boxParsed.capitalLots).toHaveLength(1);
          expect(form8949Box(boxParsed.capitalLots[0]!)).toBe(boxSpec.box);

          const acq = isLong ? "2024-01-10" : "2026-01-10";
          const mixedCsv = [
            "1a Code for Digital Asset,1b Name of Digital Asset,1d Date Acquired,1e Date Sold,1f Proceeds,1g Cost or Other Basis,2 Basis Reported to IRS,Reported on 1099-DA",
            `4H95J0R2X,Bitcoin,${acq},2026-10-15,${q(usd(proceedsCents))},${q(usd(basisCents))},${isCovered ? "Yes" : "No"},Broker-Reported`,
            `X9J9K872S,Ethereum,${acq},2026-10-15,${q(usd(proceedsCents))},${q(usd(basisCents))},${isCovered ? "Yes" : "No"},Self-Custody`,
          ].join("\n");
          const mixed = parseCsvAllModes(mixedCsv, "CoinTracker", "mixed-broker.csv");
          expect(mixed.capitalLots).toHaveLength(2);
          const brokerLot = mixed.capitalLots[0]!;
          const nonBrokerLot = mixed.capitalLots[1]!;
          expect(brokerLot.reportedOn1099B).toBe(true);
          expect(brokerLot.covered).toBe(isCovered);
          expect(form8949Box(brokerLot)).toBe(oracleDigitalBox(isLong ? "long" : "short", true, isCovered));
          expect(nonBrokerLot.reportedOn1099B).toBe(false);
          expect(nonBrokerLot.covered).toBe(false);
          expect(form8949Box(nonBrokerLot)).toBe(oracleDigitalBox(isLong ? "long" : "short", false, false));
          if (isCovered) {
            expect(mixed.warnings.some((w) => /non-broker/i.test(w))).toBe(true);
          }
        },
      ),
      { numRuns: 30 },
    );

    const conflictCsv = [
      "1a Code for Digital Asset,1d Date Acquired,1e Date Sold,1f Proceeds,1g Cost or Other Basis,1099-DA Box,Reported on 1099-DA",
      "BTC,2026-01-10,2026-06-15,5000.00,4000.00,Code G,Non-Broker",
    ].join("\n");
    expect(() => parseCapitalCsv(conflictCsv, "Exchange", "conflict.csv")).toThrow(/conflicts with broker-reported status/i);

    const unknownStatusCsv = [
      "1a Code for Digital Asset,1d Date Acquired,1e Date Sold,1f Proceeds,1g Cost or Other Basis,Reported on 1099-DA",
      "BTC,2026-01-10,2026-06-15,5000.00,4000.00,PendingReview",
    ].join("\n");
    const unknownParsed = parseCsvAllModes(unknownStatusCsv, "Exchange", "unknown-status.csv");
    expect(unknownParsed.warnings.some((w) => /unknown broker-reported status/i.test(w))).toBe(true);
  });

  it("parses parenthesized, accounting-spaced, and Unicode-minus dollar forms accurately while rejecting double signs", () => {
    runProperty({
      name: "accounting-spaced and parenthesized money oracle",
      runs: 100,
      baseSeed: 0x2026_da02,
      generate: (rng) => ({
        absCents: rng.cents(1, 50_000_000),
        form: rng.pick([
          { fmt: (s: string) => `($${s})`, sign: -1 },
          { fmt: (s: string) => `$(${s})`, sign: -1 },
          { fmt: (s: string) => `$ (${s})`, sign: -1 },
          { fmt: (s: string) => `($ ${s})`, sign: -1 },
          { fmt: (s: string) => `-$ ${s}`, sign: -1 },
          { fmt: (s: string) => `$ -${s}`, sign: -1 },
          { fmt: (s: string) => `- $${s}`, sign: -1 },
          { fmt: (s: string) => `\u2212$${s}`, sign: -1 },
          { fmt: (s: string) => `$\u2212${s}`, sign: -1 },
          { fmt: (s: string) => `$ ${s}`, sign: 1 },
          { fmt: (s: string) => `+$ ${s}`, sign: 1 },
        ] as const),
      }),
      check: ({ absCents, form }) => {
        const grouped = `${Math.floor(absCents / 100).toLocaleString("en-US")}.${String(absCents % 100).padStart(2, "0")}`;
        const parsed = parseMoneyCents(form.fmt(grouped));
        expect(parsed).toBe(form.sign * absCents);
        expect(Object.is(parsed, -0)).toBe(false);
      },
    });

    for (const malformed of ["(-$100.00)", "($-100.00)", "$(-100.00)", "-($100.00)", "+($100.00)", "$ (-100.00)", "($+100.00)"]) {
      expect(() => parseMoneyCents(malformed)).toThrow("Invalid dollar amount");
    }

    const lossCsv = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Adjustment Code,Adjustment Amount,Gain/Loss,Box",
      '"AAPL",01/15/2026,06/10/2026,"$ 1,200.00","$ 2,434.56",B,"$(100.00)","($ 1,334.56)",A',
    ].join("\n");
    const res = parseCsvAllModes(lossCsv, "Schwab", "schwab.csv");
    expect(res.capitalLots).toHaveLength(1);
    expect(res.capitalLots[0]).toMatchObject({
      proceedsCents: 120_000,
      costBasisCents: 243_456,
      adjustmentCode: "B",
      adjustmentCents: -10_000,
    });
  });

  it("handles BOM, preamble metadata, split short/long-term and 1099-DA sections, and trailing totals without double-counting across CSV and XLSX", async () => {
    const totalVariants = [
      "Covered Short-Term Total",
      "Noncovered Long-Term Total",
      "Short-Term Summary",
      "1099-DA Total",
      "Digital Asset Summary",
      "ST Total",
      "LT Subtotal",
      "Account Summary",
      "Grand Total",
    ] as const;

    await runAsyncProperty({
      name: "multi-section csv and xlsx conservation without double counting totals",
      runs: 25,
      baseSeed: 0x2026_da03,
      generate: (rng) => ({
        repeatHeaders: rng.bool(0.5),
        includeUnlabeledTotal: rng.bool(0.5),
        stTotalLabel: rng.pick(totalVariants),
        ltTotalLabel: rng.pick(totalVariants),
        daTotalLabel: rng.pick(totalVariants),
        p1: rng.cents(10_000, 150_000),
        b1: rng.cents(10_000, 150_000),
        p2: rng.cents(10_000, 150_000),
        b2: rng.cents(10_000, 150_000),
        p3: rng.cents(10_000, 150_000),
        b3: rng.cents(10_000, 150_000),
        p4: rng.cents(10_000, 150_000),
        b4: rng.cents(10_000, 150_000),
      }),
      check: async ({ repeatHeaders, includeUnlabeledTotal, stTotalLabel, ltTotalLabel, daTotalLabel, p1, b1, p2, b2, p3, b3, p4, b4 }) => {
        const header = ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Gain/Loss"];
        const rows: string[][] = [
          ["Example Multi-Broker Consolidated Statement"],
          ["Account Number: XXXX-9876"],
          ["Tax Year: 2026"],
          ["Short-Term Transactions — Code A"],
          header,
          ["AAPL", "01/15/2026", "06/10/2026", usd(p1), usd(b1), usd(p1 - b1)],
          [stTotalLabel, "", "", usd(p1), usd(b1), usd(p1 - b1)],
          ["Long-Term Transactions — Code E"],
          ...(repeatHeaders ? [header] : []),
          ["MSFT", "Various", "08/20/2026", usd(p2), usd(b2), usd(p2 - b2)],
          [ltTotalLabel, "--", "N/A", usd(p2), usd(b2), usd(p2 - b2)],
          ["Form 1099-DA — Short-Term Digital Assets — Code G"],
          ...(repeatHeaders ? [header] : []),
          ["BTC", "2026-01-10", "2026-09-15", usd(p3), usd(b3), usd(p3 - b3)],
          ["Form 1099-DA — Long-Term Transactions Not Reported to You on Form 1099-DA"],
          ...(repeatHeaders ? [header] : []),
          ["ETH", "2024-03-01", "2026-11-20", usd(p4), usd(b4), usd(p4 - b4)],
          [daTotalLabel, "", "", usd(sumSafeCents([p3, p4])), usd(sumSafeCents([b3, b4])), usd(sumSafeCents([p3 - b3, p4 - b4]))],
          ...(includeUnlabeledTotal
            ? [
                [
                  "",
                  "",
                  "",
                  usd(sumSafeCents([p1, p2, p3, p4])),
                  usd(sumSafeCents([b1, b2, b3, b4])),
                  usd(sumSafeCents([p1 - b1, p2 - b2, p3 - b3, p4 - b4])),
                ],
              ]
            : []),
        ];

        const csvText = `\uFEFF${rows.map((r) => r.map(q).join(",")).join("\r\n")}`;
        const csvRes = parseCsvAllModes(csvText, "Example Broker", "consolidated-2026.csv");
        const sheets: FixtureSheet[] = [{ name: "Summary", rows }];
        const xlsxRes = await parseExcel1099(makeXlsx(sheets), { broker: "Example Broker", filename: "consolidated-2026.xlsx" });
        const xlsRes = await parseExcel1099(makeXls(sheets), { broker: "Example Broker", filename: "consolidated-2026.xls" });
        expect(xlsRes).toEqual(xlsxRes);

        const expectedProceeds = sumSafeCents([p1, p2, p3, p4]);
        const expectedBasis = sumSafeCents([b1, b2, b3, b4]);
        const expectedGain = sumSafeCents([p1 - b1, p2 - b2, p3 - b3, p4 - b4]);
        const expectedTotalsSkipped = includeUnlabeledTotal ? 4 : 3;

        for (const res of [csvRes, xlsxRes]) {
          expect(res.capitalLots).toHaveLength(4);
          expect(sumSafeCents(res.capitalLots.map((l) => l.proceedsCents))).toBe(expectedProceeds);
          expect(sumSafeCents(res.capitalLots.map((l) => l.costBasisCents))).toBe(expectedBasis);
          expect(res.capitalLots.map((l) => [l.description, l.source, form8949Box(l)])).toEqual([
            ["AAPL", "1099-b", "A"],
            ["MSFT", "1099-b", "E"],
            ["BTC", "crypto", "G"],
            ["ETH", "crypto", "L"],
          ]);
          expect(res.warnings.filter((w) => /skipped (?:a total|an unlabeled summary\/total) row/i.test(w))).toHaveLength(
            expectedTotalsSkipped,
          );
          const calc = calculateReturn({ taxYear: 2026, filingStatus: "single", capitalLots: res.capitalLots });
          expect(calc.invariants).toEqual([]);
          expect(calc.federal.scheduleD.combinedCapitalGainLossCents).toBe(expectedGain);
        }
      },
    });
  });

  it("skips trailing total rows in consolidated 1099-DIV/1099-INT sections without double-counting and warns on every skipped or ambiguous row", () => {
    const consolidatedCsv = [
      "\uFEFFConsolidated Tax Statement 2026",
      "Account: XXXX-1111",
      "1099-DIV,PAYER NAME 1,ORDINARY DIV,QUALIFIED DIV,STATE",
      "1099-DIV,Total Return Fund,300.00,200.00,CA",
      "1099-DIV,Vanguard Index,150.00,100.00,CA",
      "1099-DIV,Total Dividends,450.00,300.00,",
      "1099-INT,PAYER NAME 1,INTEREST INCOME,STATE",
      "1099-INT,Ally Bank,80.00,CA",
      "1099-INT,Grand Total,80.00,",
      "1099-DA,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term",
      "1099-DA,Bitcoin,2026-01-10,2026-08-15,5000.00,4000.00,Short-Term",
      "1099-DA,,,,5000.00,4000.00,Short-Term Total",
    ].join("\n");

    const parsed = parseCsvAllModes(consolidatedCsv, "Broker", "consolidated.csv");
    expect(parseBrokerCsv(consolidatedCsv, "Broker")).toEqual(parsed);
    expect(parsed.form1099Divs).toHaveLength(2);
    expect(sumSafeCents(parsed.form1099Divs?.map((d) => d.box1aOrdinaryDividendsCents) ?? [])).toBe(45_000);
    expect(parsed.form1099Divs?.[0]?.payer).toBe("Total Return Fund");
    expect(parsed.form1099Ints).toHaveLength(1);
    expect(parsed.form1099Ints?.[0]?.box1InterestCents).toBe(8_000);
    expect(parsed.capitalLots).toHaveLength(1);
    expect(parsed.capitalLots[0]?.proceedsCents).toBe(500_000);
    expect(parsed.warnings.some((w) => /skipped a total row in 1099-DIV/i.test(w))).toBe(true);
    expect(parsed.warnings.some((w) => /skipped a total row in 1099-INT/i.test(w))).toBe(true);
    expect(parsed.warnings.some((w) => /skipped a total row/i.test(w))).toBe(true);

    const ambiguousCsv = [
      "Short-Term Transactions — Box A",
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis",
      "AAPL,01/10/2026,05/10/2026,1000.00,800.00",
      "Short-Term and Long-Term Transactions",
      "VTI,01/10/2022,06/15/2026,2000.00,1500.00",
      "Form 1099-MISC",
      "Royalties,500.00",
    ].join("\n");
    const amb = parseCsvAllModes(ambiguousCsv, "Broker", "ambiguous.csv");
    expect(amb.capitalLots.map((l) => [l.description, l.term])).toEqual([
      ["AAPL", "short"],
      ["VTI", "long"],
    ]);
    expect(amb.warnings.some((w) => /ambiguous section banner/i.test(w))).toBe(true);
    expect(amb.warnings.some((w) => /unsupported 1099-MISC/i.test(w))).toBe(true);
  });

  it("normalizes mixed date formats across CSV and XLSX and emits structured warnings for Various without term and invalid dates", async () => {
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
    const formatDate = (y: number, m: number, d: number, style: number): string => {
      const mm = String(m).padStart(2, "0");
      const dd = String(d).padStart(2, "0");
      const yy = String(y).slice(-2);
      const mon = months[m - 1]!;
      switch (style) {
        case 0:
          return `${mm}/${dd}/${y}`;
        case 1:
          return `${y}-${mm}-${dd}`;
        case 2:
          return `${dd}-${mon}-${yy}`;
        case 3:
          return `${mon} ${d}, ${y} 14:30:00 UTC`;
        default:
          return `${y}.${mm}.${dd}`;
      }
    };

    await runAsyncProperty({
      name: "mixed date formats and unrecognized date warnings",
      runs: 25,
      baseSeed: 0x2026_da04,
      generate: (rng) => ({
        acqYear: rng.pick([2023, 2024, 2026] as const),
        acqMonth: rng.int(1, 5),
        acqDay: rng.int(1, 28),
        soldMonth: rng.int(6, 12),
        soldDay: rng.int(1, 28),
        acqStyle: rng.int(0, 4),
        soldStyle: rng.int(0, 4),
        proceeds: rng.cents(1_000, 100_000),
        basis: rng.cents(1_000, 100_000),
      }),
      check: async ({ acqYear, acqMonth, acqDay, soldMonth, soldDay, acqStyle, soldStyle, proceeds, basis }) => {
        const acqIso = `${acqYear}-${String(acqMonth).padStart(2, "0")}-${String(acqDay).padStart(2, "0")}`;
        const soldIso = `2026-${String(soldMonth).padStart(2, "0")}-${String(soldDay).padStart(2, "0")}`;
        const expectedTerm = oracleHoldingPeriod(acqIso, soldIso);
        const header = ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Covered"];
        const rows = [
          header,
          [
            "BTC",
            formatDate(acqYear, acqMonth, acqDay, acqStyle),
            formatDate(2026, soldMonth, soldDay, soldStyle),
            usd(proceeds),
            usd(basis),
            "Yes",
          ],
          ["ETH", "Various", formatDate(2026, soldMonth, soldDay, soldStyle), usd(proceeds), usd(basis), "No"],
          ["SOL", "13/45/2026", "TBD", usd(proceeds), usd(basis), "No"],
        ];

        const csv = rows.map((r) => r.map(q).join(",")).join("\n");
        const csvRes = parseCsvAllModes(csv, "Broker", "dates.csv");
        const xlsxRes = await parseExcel1099(makeXlsx([{ name: "1099-B", rows }]), { broker: "Broker", filename: "dates.xlsx" });

        for (const res of [csvRes, xlsxRes]) {
          expect(res.capitalLots).toHaveLength(3);
          expect(res.capitalLots[0]?.term).toBe(expectedTerm);
          expect(res.capitalLots[1]?.dateAcquired).toBe("Various");
          expect(res.capitalLots[1]?.term).toBe("short");
          expect(res.warnings.some((w) => /unknown holding period/i.test(w))).toBe(true);
          expect(res.warnings.some((w) => /invalid acquired date/i.test(w))).toBe(true);
          expect(res.warnings.some((w) => /invalid sold date/i.test(w))).toBe(true);
        }
      },
    });
  });

  it("accepts DTI purchase-history CSVs as crypto acquisitions while recognizing gross-proceeds-only DTI disposition tables", async () => {
    const dtis = [
      { code: "4H95J0R2X", name: "Bitcoin" },
      { code: "X9J9K872S", name: "Ethereum" },
      { code: "20J63Z4N3", name: "Solana" },
    ] as const;

    await runAsyncProperty({
      name: "dti purchase imports and gross-proceeds-only 1099-da tables",
      runs: 20,
      baseSeed: 0x2026_da05,
      generate: (rng) => ({
        asset: rng.pick(dtis),
        dtiHeader: rng.pick(["DTI", "DTI Code", "Digital Token Identifier"] as const),
        basis: rng.cents(1_000, 200_000),
        proceeds: rng.cents(1_000, 200_000),
      }),
      check: async ({ asset, dtiHeader, basis, proceeds }) => {
        const purchaseCsv = [
          `Date Acquired,Asset,Quantity,Cost Basis,${q(dtiHeader)}`,
          `2026-01-15,${asset.name},0.5,${q(usd(basis))},${asset.code}`,
        ].join("\n");
        const acqRes = parseCsvAllModes(purchaseCsv, "Brokerage", "purchases.csv");
        expect(acqRes.capitalLots).toHaveLength(0);
        expect(acqRes.capitalAcquisitions).toHaveLength(1);
        expect(acqRes.capitalAcquisitions?.[0]).toMatchObject({
          source: "crypto",
          symbol: asset.code,
          quantity: 0.5,
          dateAcquired: "2026-01-15",
          costBasisCents: basis,
        });

        const saleHeader = [dtiHeader, "Asset Name", "Quantity", "Date Acquired", "Date Sold", "Proceeds"];
        const saleRow = [asset.code, asset.name, "0.5", "2024-01-10", "2025-11-15", usd(proceeds)];
        const saleCsv = [saleHeader.map(q).join(","), saleRow.map(q).join(",")].join("\n");
        const csvSale = parseCsvAllModes(saleCsv, "Brokerage", "dti-sales.csv");
        const xlsxSale = await parseExcel1099(makeXlsx([{ name: "Dispositions", rows: [saleHeader, saleRow] }]), {
          broker: "Brokerage",
          filename: "dti-sales.xlsx",
        });
        for (const res of [csvSale, xlsxSale]) {
          expect(res.capitalLots).toHaveLength(1);
          expect(res.capitalLots[0]).toMatchObject({
            source: "crypto",
            symbol: asset.code,
            proceedsCents: proceeds,
            costBasisCents: 0,
            covered: false,
          });
          expect(res.warnings.some((w) => /missing cost basis/i.test(w))).toBe(true);
        }
        const validated = validateBrokerCsv(saleCsv, "robinhood", "dti-sales.csv");
        expect(validated.ok).toBe(true);
        expect(validated.missingColumns).toEqual([]);
        expect(validated.lotCount).toBe(1);
      },
    });
  });

  it("parses untagged 1099-DIV and 1099-INT tables and box rows after capital lots and warns on unrecognized income sections", () => {
    runProperty({
      name: "untagged 1099-div and 1099-int sections after capital lots",
      runs: 24,
      baseSeed: 0x2026_da06,
      generate: (rng) => ({
        form: rng.pick(["DIV", "INT"] as const),
        layout: rng.pick(["two_col_table", "multi_col_table", "box_rows"] as const),
        banner: rng.pick(["bare", "form_prefix"] as const),
        payer: rng.pick(["Vanguard", "Total Energies", "Ally Bank"] as const),
        proceeds: rng.cents(1_000, 100_000),
        basis: rng.cents(1_000, 100_000),
        primaryCents: rng.cents(500, 50_000),
        secondaryCents: rng.cents(100, 20_000),
      }),
      check: ({ form, layout, banner, payer, proceeds, basis, primaryCents, secondaryCents }) => {
        const heading = banner === "bare" ? `1099-${form}` : `Form 1099-${form}`;
        const lines = [
          "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered",
          `10 MSFT,2025-01-10,2026-04-20,${q(usd(proceeds))},${q(usd(basis))},Yes`,
          heading,
        ];
        if (layout === "two_col_table") {
          lines.push(form === "DIV" ? "Payer,Ordinary Div" : "Payer,Interest Income");
          lines.push(`${q(payer)},${q(usd(primaryCents))}`);
          lines.push(`Grand Total,${q(usd(primaryCents))}`);
        } else if (layout === "multi_col_table") {
          lines.push(form === "DIV" ? "Payer,Ordinary Dividends,Qualified Dividends" : "Payer,Interest Income,US Treasury Interest");
          lines.push(`${q(payer)},${q(usd(primaryCents))},${q(usd(secondaryCents))}`);
        } else {
          lines.push(`Payer,${q(payer)}`);
          lines.push(form === "DIV" ? `Ordinary Dividends,${q(usd(primaryCents))}` : `Interest Income,${q(usd(primaryCents))}`);
          if (form === "DIV") lines.push(`Qualified Dividends,${q(usd(secondaryCents))}`);
          else lines.push(`US Treasury Interest,${q(usd(secondaryCents))}`);
        }
        const res = parseCsvAllModes(lines.join("\n"), "Brokerage", "mixed.csv");
        expect(res.capitalLots).toHaveLength(1);
        expect(res.capitalLots[0]?.proceedsCents).toBe(proceeds);
        if (form === "DIV") {
          expect(res.form1099Divs).toHaveLength(1);
          expect(res.form1099Divs?.[0]?.payer).toBe(payer);
          expect(res.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(primaryCents);
          if (layout !== "two_col_table") expect(res.form1099Divs?.[0]?.box1bQualifiedDividendsCents).toBe(secondaryCents);
        } else {
          expect(res.form1099Ints).toHaveLength(1);
          expect(res.form1099Ints?.[0]?.payer).toBe(payer);
          expect(res.form1099Ints?.[0]?.box1InterestCents).toBe(primaryCents);
          if (layout !== "two_col_table") expect(res.form1099Ints?.[0]?.box3UsTreasuryInterestCents).toBe(secondaryCents);
        }
        const unsupportedCsv = [
          "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered",
          `10 MSFT,2025-01-10,2026-04-20,${q(usd(proceeds))},${q(usd(basis))},Yes`,
          heading,
          "Custom Field,Notes",
          "Unmapped Entry,See Statement",
        ].join("\n");
        const unsupportedRes = parseCsvAllModes(unsupportedCsv, "Brokerage", "mixed-unsupported.csv");
        expect(unsupportedRes.capitalLots).toHaveLength(1);
        expect(unsupportedRes.warnings.some((w) => new RegExp(`1099-${form}`, "i").test(w) && /unsupported|ignored/i.test(w))).toBe(true);
      },
    });
  });
});
