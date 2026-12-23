import { describe, expect, it } from "vitest";
import { parseMoneyCents } from "../../src/parsers/amount.js";
import { parseBrokerCsv, parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { cellText, centsToDollarText, floatDollarsToCents, parseExcel1099 } from "../../src/parsers/excel.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { excelSerialToIso } from "../../src/parsers/workbook.js";
import { unpackZip, ZipSafetyError } from "../../src/parsers/zip.js";
import { calculateReturn, roundToWholeDollarsCents } from "../../src/tax/engine.js";
import { type FixtureCell, makeXls, makeXlsx, WEALTHFRONT_HEADER } from "../helpers/excel-fixtures.js";
import { makeZip, txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { dollarText, ROUNDING_MODES, runAsyncProperty, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("Deterministic import properties", () => {
  it("Property 27: round-trips exact signed cents and capital codes in TXF with either line ending", () => {
    runProperty({
      name: "TXF capital lots round-trip",
      runs: 200,
      baseSeed: 42_000,
      generate: (rng) => ({
        basis: rng.int(-10_000, 9_999_999),
        proceeds: rng.int(-10_000, 9_999_999),
        wash: rng.int(0, 10_000),
        code: rng.pick([321, 711, 712, 323, 713, 714]),
        crlf: rng.bool(),
      }),
      check: ({ basis, proceeds, wash, code, crlf }) => {
        const notation = (cents: number) =>
          cents < 0 ? (crlf ? `-$${dollarText(cents, true)}` : `($${dollarText(cents, true)})`) : `$${dollarText(cents, true)}`;
        const input = txfFile(
          [txfRecord(code, ["PABC", "D1/1/2024", "D2/3/2025", `$${notation(basis)}`, `$${notation(proceeds)}`, `$${notation(-wash)}`])],
          crlf ? "\r\n" : "\n",
        );
        const result = parseTxf(input);
        expect(result.capitalLots).toMatchObject([
          {
            costBasisCents: basis,
            proceedsCents: proceeds,
            washSaleDisallowedCents: wash,
            term: [321, 711, 712].includes(code) ? "short" : "long",
            covered: [321, 323].includes(code),
          },
        ]);
        expect(result.capitalLots[0]?.reportedOn1099B).toBe([712, 714].includes(code) ? false : undefined);
        expect(result.warnings).toEqual([]);
      },
    });
  });

  it("Property 28: reads integer cents up to the safe boundary and rejects fractional cents", () => {
    runProperty({
      name: "cent digits and signs",
      runs: 150,
      baseSeed: 43_000,
      generate: (rng) => ({ cents: rng.int(1, Number.MAX_SAFE_INTEGER - 1), negative: rng.bool(), grouped: rng.bool() }),
      check: ({ cents, negative, grouped }) => {
        const digits = dollarText(cents, grouped);
        expect(parseMoneyCents(negative ? `($${digits})` : `$${digits}`)).toBe(negative ? -cents : cents);
        expect(() => parseMoneyCents(`${digits}1`)).toThrow("whole cents");
      },
    });
  });

  it("Property 29: preserves quoted CSV fields, signed cents, coverage, and the box or calendar term", () => {
    runProperty({
      name: "broker CSV term and cents",
      runs: 200,
      baseSeed: 44_000,
      generate: (rng) => ({
        proceeds: rng.int(-500_000, 500_000),
        basis: rng.int(-500_000, 500_000),
        blankBasis: rng.bool(),
        wash: rng.int(0, 50_000),
        box: rng.pick(["A", "B", "D", "E", ""]),
        afterAnniversary: rng.bool(),
      }),
      check: ({ proceeds, basis, blankBasis, wash, box, afterAnniversary }) => {
        const csvMoney = (cents: number) => {
          const text = dollarText(cents, true);
          return cents < 0 ? `"($${text})"` : `"$${text}"`;
        };
        const date = afterAnniversary ? "01/16/2025" : "01/15/2025";
        const csv = [
          "Security,Acquired,Sold,Proceeds,Basis,Wash Sale,Box",
          `"Fund, ""Class A""",01/15/2024,${date},${csvMoney(proceeds)},${blankBasis ? "" : csvMoney(basis)},${csvMoney(-wash)},${box}`,
        ].join("\r\n");
        const term = box ? ("AB".includes(box) ? "short" : "long") : afterAnniversary ? "long" : "short";
        const imported = parseBrokerCsv(csv);
        expect(imported.warnings.some((warning) => /negative cost basis/.test(warning))).toBe(!blankBasis && basis < 0);
        expect(imported.capitalLots).toMatchObject([
          {
            description: 'Fund, "Class A"',
            proceedsCents: proceeds,
            costBasisCents: blankBasis ? 0 : Math.max(0, basis),
            term,
            covered: !blankBasis && (!box || "AD".includes(box)),
            washSaleDisallowedCents: wash,
          },
        ]);
      },
    });
  });

  it("Property 30: enforces ZIP byte and entry limits and rejects unsafe names and dishonest sizes", async () => {
    await runAsyncProperty({
      name: "ZIP safety",
      runs: 50,
      baseSeed: 45_000,
      generate: (rng) => ({
        size: rng.int(2, 1_024),
        count: rng.int(2, 5),
        path: rng.pick(["../", "/root/", "a/../", "C:/", "a\\..\\"]),
        segment: rng.digits(6),
        method: rng.pick([0, 8]),
      }),
      check: async ({ size, count, path, segment, method }) => {
        const entries = Array.from({ length: count }, (_, i) => ({ name: `${segment}/${i}.csv`, content: "A".repeat(size), method }));
        const zip = makeZip(entries);
        const limits = { maxEntries: count, maxEntryBytes: size, maxTotalBytes: count * size };
        expect(await unpackZip(zip, limits)).toHaveLength(count);
        for (const lower of [{ maxEntries: count - 1 }, { maxEntryBytes: size - 1 }, { maxTotalBytes: count * size - 1 }]) {
          await expect(unpackZip(zip, { ...limits, ...lower })).rejects.toBeInstanceOf(ZipSafetyError);
        }
        const first = entries[0]!;
        await expect(unpackZip(makeZip([{ ...first, name: path + first.name }]))).rejects.toBeInstanceOf(ZipSafetyError);
        await expect(unpackZip(makeZip([{ ...first, method: 8, declaredSize: size - 1 }]), limits)).rejects.toBeInstanceOf(ZipSafetyError);
      },
    });
  });

  it("Property 31: deducts the imported early withdrawal penalty without reducing taxable interest", () => {
    runProperty({
      name: "TXF 1099-INT Schedule 1 adjustment",
      runs: 75,
      baseSeed: 46_000,
      generate: (rng) => ({
        interest: rng.int(1_000, 100_000),
        penalty: rng.int(1, 999),
        otherAdjustment: rng.int(0, 999),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
      }),
      check: ({ interest, penalty, otherAdjustment, roundingMode }) => {
        const forms = (includePenalty: boolean) =>
          parseTxf(
            txfFile([
              txfRecord(287, [`$${dollarText(interest, false)}`]),
              ...(includePenalty ? [txfRecord(265, [`$-${dollarText(penalty, false)}`])] : []),
            ]),
          ).form1099Ints;
        const tax = (includePenalty: boolean) =>
          calculateReturn({ taxYear: 2025, form1099Ints: forms(includePenalty), roundingMode, adjustmentsToIncomeCents: otherAdjustment })
            .federal;
        const round = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (cents: number) => cents;
        expect(tax(true).taxableInterestCents).toBe(round(interest));
        expect(tax(false).agiCents - tax(true).agiCents).toBe(round(penalty));
      },
    });
  });

  it("Property 32: Excel float dollars, serial dates, and cent text round-trip exactly; sub-cent floats always fail", () => {
    runProperty({
      name: "Excel numeric and date cells",
      runs: 300,
      baseSeed: 47_000,
      generate: (rng) => ({
        cents: rng.pick([
          rng.int(-99_999_999, 99_999_999),
          rng.int(-1, 1),
          rng.int(1, 9) * 10 ** rng.int(9, 13) + rng.int(0, 99),
          Math.floor(Number.MAX_SAFE_INTEGER / 1024) - rng.int(0, 99),
        ]),
        parts: Array.from({ length: rng.int(2, 6) }, () => rng.int(0, 99_999)),
        subCent: rng.pick([0.001, 0.003, 0.005, 0.007, 0.009]),
        year: rng.int(1901, 2099),
        month: rng.int(1, 12),
        day: rng.int(1, 28),
      }),
      check: ({ cents, parts, subCent, year, month, day }) => {
        const dollars = cents / 100;
        expect(floatDollarsToCents(dollars)).toBe(cents);
        expect(parseMoneyCents(cellText({ kind: "number", value: dollars, date: false }, false))).toBe(cents);
        expect(parseMoneyCents(centsToDollarText(cents))).toBe(cents);
        const floatSum = parts.reduce((sum, part) => sum + part / 100, 0);
        expect(floatDollarsToCents(floatSum)).toBe(parts.reduce((a, b) => a + b, 0));
        if (Math.abs(cents) < 1e9) {
          expect(() => floatDollarsToCents(dollars + subCent)).toThrow("Expected whole cents");
          const rounded = floatDollarsToCents(dollars + subCent, true);
          expect(Math.abs(rounded - (cents + subCent * 100))).toBeLessThanOrEqual(0.5 + 1e-9);
        }
        const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
        const serial1900 = (Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86_400_000;
        expect(excelSerialToIso(serial1900)).toBe(iso);
        expect(excelSerialToIso(serial1900 + 0.75)).toBe(iso);
        expect(excelSerialToIso(serial1900 - 1462, true)).toBe(serial1900 - 1462 >= 1 ? iso : undefined);
        expect(cellText({ kind: "number", value: serial1900, date: true }, false)).toBe(iso.replace(/^(\d+)-(\d+)-(\d+)$/, "$2/$3/$1"));
      },
    });
    expect(excelSerialToIso(60)).toBeUndefined();
    expect(() => floatDollarsToCents(Number.MAX_SAFE_INTEGER / 100)).toThrow("safe cent range");
  });

  it("Property 33: .xls, .xlsx, and CSV give the same integer-cent lots; row order is irrelevant; any 1-cent gain error fails closed", async () => {
    await runAsyncProperty({
      name: "Excel workbook invariance",
      runs: 40,
      baseSeed: 48_000,
      generate: (rng) => ({
        lots: Array.from({ length: rng.int(1, 12) }, (_, i) => {
          const proceeds = rng.cents(0, 50_000);
          const cost = rng.cents(0, 50_000);
          const wash = rng.bool(0.25) && cost > proceeds ? rng.int(1, cost - proceeds) : 0;
          return {
            description: `${rng.int(1, 500)} FUND ${i} ${rng.pick(["ETF", "INDEX", "Ünï", "☃ TR"])}`,
            acquired: rng.bool(0.2)
              ? "Various"
              : `2024-${String(rng.int(1, 12)).padStart(2, "0")}-${String(rng.int(1, 28)).padStart(2, "0")}`,
            sold: `2025-${String(rng.int(1, 12)).padStart(2, "0")}-${String(rng.int(1, 28)).padStart(2, "0")}`,
            proceeds,
            cost,
            wash,
            term: rng.pick(["Short-term", "Long-term"]),
          };
        }),
        order: rng.int(0, 1_000_000),
        splitLimit: rng.pick([8224, 64, 37]),
        padding: rng.pick([0, 5000]),
        corrupt: rng.int(0, 1_000_000),
        delta: rng.pick([-1, 1]),
      }),
      check: async ({ lots, order, splitLimit, padding, corrupt, delta }) => {
        const cellsOf = (l: (typeof lots)[number], gainDelta = 0): FixtureCell[] => [
          l.description,
          l.acquired === "Various" ? "Various" : { date: l.acquired },
          { date: l.sold },
          l.proceeds / 100,
          l.cost / 100,
          l.wash ? "W" : "",
          l.wash / 100,
          (l.proceeds - l.cost + l.wash + gainDelta) / 100,
          l.term,
        ];
        const sheet = (rows: FixtureCell[][]) => [{ name: "All Transactions", rows: [WEALTHFRONT_HEADER, ...rows] }];
        const view = (r: Awaited<ReturnType<typeof parseExcel1099>>) =>
          r.capitalLots.map((l) =>
            JSON.stringify([l.description, l.term, l.covered, l.dateSold, l.proceedsCents, l.costBasisCents, l.washSaleDisallowedCents]),
          );
        const expected = lots.map((l) =>
          JSON.stringify([
            l.description,
            l.term === "Short-term" ? "short" : "long",
            true,
            l.sold.replace(/^(\d+)-(\d+)-(\d+)$/, "$2/$3/$1"),
            l.proceeds,
            l.cost,
            l.wash,
          ]),
        );
        const xls = await parseExcel1099(
          makeXls(sheet(lots.map((l) => cellsOf(l))), { sstSplitLimit: splitLimit, minStreamBytes: padding }),
        );
        const xlsx = await parseExcel1099(makeXlsx(sheet(lots.map((l) => cellsOf(l)))));
        expect(view(xls)).toEqual(expected);
        expect(xlsx.capitalLots).toEqual(xls.capitalLots);
        expect(xls.warnings.filter((w) => w.includes("no coverage column"))).toHaveLength(1);
        const shortLots = lots.filter((l) => l.term === "Short-term");
        if (shortLots.length) {
          const boxB = await parseExcel1099(
            makeXlsx([{ name: "All Transactions", rows: [["Box B"], WEALTHFRONT_HEADER, ...shortLots.map((l) => cellsOf(l))] }]),
          );
          expect(boxB.warnings).toEqual([]);
          expect(boxB.capitalLots.map((l) => [l.covered, l.term])).toEqual(shortLots.map(() => [false, "short"]));
        }
        expect(
          xls.capitalLots.every((l) => [l.proceedsCents, l.costBasisCents, l.washSaleDisallowedCents].every(Number.isSafeInteger)),
        ).toBe(true);

        const csv = [
          WEALTHFRONT_HEADER.join(","),
          ...lots.map((l) =>
            [
              `"${l.description}"`,
              l.acquired === "Various" ? "Various" : l.acquired,
              l.sold,
              centsToDollarText(l.proceeds),
              centsToDollarText(l.cost),
              l.wash ? "W" : "",
              centsToDollarText(l.wash),
              centsToDollarText(l.proceeds - l.cost + l.wash),
              l.term,
            ].join(","),
          ),
        ].join("\n");
        const fromCsv = parseCapitalCsv(csv, "Brokerage").capitalLots;
        expect(fromCsv.map((l) => [l.proceedsCents, l.costBasisCents, l.washSaleDisallowedCents, l.term])).toEqual(
          xls.capitalLots.map((l) => [l.proceedsCents, l.costBasisCents, l.washSaleDisallowedCents, l.term]),
        );

        const permuted = [...lots.keys()].sort((a, b) => ((a * 7919 + order) % 104_729) - ((b * 7919 + order) % 104_729));
        const shuffled = await parseExcel1099(makeXls(sheet(permuted.map((i) => cellsOf(lots[i]!)))));
        expect([...view(shuffled)].sort()).toEqual([...expected].sort());

        const bad = corrupt % lots.length;
        await expect(parseExcel1099(makeXls(sheet(lots.map((l, i) => cellsOf(l, i === bad ? delta : 0)))))).rejects.toThrow(
          `Sheet 1 row ${bad + 2}: Gain differs`,
        );
      },
    });
  });
});

describe("Formal counterexample closures", () => {
  it("Property 39b (Excel 1099-INT CE-5): .xlsx and .xls keep Box 1 and Box 3 separate through federal and NC calculation", async () => {
    await runAsyncProperty({
      name: "Excel 1099-INT Box 1 / Box 3 separation",
      runs: 100,
      baseSeed: 0x1040_0035,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        wages: rng.int(6_000_000, 30_000_000),
        box1: rng.pick([0, rng.int(1, 500_000)]),
        box3: rng.pick([0, rng.int(1, 800_000)]),
      }),
      check: async ({ taxYear, roundingMode, wages, box1, box3 }) => {
        const sheets = [
          {
            name: "Summary",
            rows: [
              ["Form 1099-INT"] as FixtureCell[],
              ["Box 1 Interest income", box1 / 100] as FixtureCell[],
              ["Box 3 Interest on U.S. Savings Bonds and Treasury obligations", box3 / 100] as FixtureCell[],
            ],
          },
        ];
        const round = roundingMode === "wholeDollar" ? roundToWholeDollarsCents : (cents: number) => cents;
        for (const bytes of [makeXlsx(sheets), makeXls(sheets)]) {
          const parsed = await parseExcel1099(bytes, { broker: "Treasury Bank" });
          expect(parsed.form1099Ints).toMatchObject([{ box1InterestCents: box1, box3UsTreasuryInterestCents: box3 }]);
          const res = calculateReturn({
            taxYear,
            roundingMode,
            state: "NC",
            w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: wages, box2FedWithheldCents: 0 }],
            form1099Ints: parsed.form1099Ints,
          });
          expect(res.invariants).toEqual([]);
          expect(res.federal.taxableInterestCents).toBe(round(box1 + box3));
          expect(res.state.lines.find((line) => line.line === "9")?.amountCents).toBe(round(box3));
        }
      },
    });
  });
});
