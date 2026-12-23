import { describe, expect, it } from "vitest";
import { parseMoneyCents } from "../../src/parsers/amount.js";
import { cellText } from "../../src/parsers/excel.js";
import {
  createZipBudget,
  inspectZipEntries,
  parseCapitalCsv,
  parseExcel1099,
  parseTxf,
  unpackZip,
  ZipSafetyError,
} from "../../src/parsers/index.js";
import { IngestRowLimitError } from "../../src/parsers/row-limit.js";
import { readWorkbook, WorkbookError } from "../../src/parsers/workbook.js";
import { calculateReturn, sumSafeCents } from "../../src/tax/engine.js";
import { makeXlsx } from "../helpers/excel-fixtures.js";
import { makeZip, txfFile, txfRecord } from "../helpers/import-fixtures.js";
import { dollarText, runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const q = (cell: string): string => `"${cell.replaceAll('"', '""')}"`;

describe("structured TXF and broker CSV/XLSX parser hardening properties", () => {
  it("Property W4-6: TXF codes 490 and 491 map taxable/tax-exempt interest with review warnings, respect S-over-D dedup, and preserve alternate profile", () => {
    runProperty({
      name: "TXF 490/491 standard and alternate treatment",
      runs: 100,
      baseSeed: 0x4201_0001,
      generate: (rng) => ({
        c490: rng.cents(10, 25_000),
        c491: rng.cents(10, 25_000),
        c287: rng.cents(0, 15_000),
        includeDuplicateDetail: rng.bool(0.5),
      }),
      check: ({ c490, c491, c287, includeDuplicateDetail }) => {
        const records = [
          txfRecord(490, [`$${dollarText(c490, false)}`, "PFederal Bond Trust"], "S"),
          txfRecord(491, [`$${dollarText(c491, false)}`, "PMuni Bond Trust"], "S"),
          ...(c287 > 0 ? [txfRecord(287, [`$${dollarText(c287, false)}`, "PFederal Bond Trust"], "S")] : []),
          ...(includeDuplicateDetail
            ? [
                txfRecord(490, [`$${dollarText(c490, false)}`, "PFederal Bond Trust"], "D"),
                txfRecord(491, [`$${dollarText(c491, false)}`, "PMuni Bond Trust"], "D"),
              ]
            : []),
        ];
        const parsed = parseTxf(txfFile(records));
        expect(parsed.warnings).toHaveLength(2);
        expect(parsed.warnings.some((w) => w.includes("(N490)") && w.includes("state exemption"))).toBe(true);
        expect(parsed.warnings.some((w) => w.includes("(N491)") && w.includes("state taxability"))).toBe(true);

        const fedBond = parsed.form1099Ints.find((f) => f.payer === "Federal Bond Trust");
        const muniBond = parsed.form1099Ints.find((f) => f.payer === "Muni Bond Trust");
        expect(fedBond?.box1InterestCents).toBe(sumSafeCents([c490, c287]));
        expect(muniBond?.box1InterestCents).toBe(0);
        expect(muniBond?.box8TaxExemptInterestCents).toBe(c491);

        const calc = calculateReturn({ taxYear: 2025, form1099Ints: parsed.form1099Ints });
        expect(calc.invariants).toEqual([]);
        expect(calc.federal.taxableInterestCents).toBe(sumSafeCents([c490, c287]));
        expect(calc.federal.taxExemptInterestCents).toBe(c491);

        const altParsed = parseTxf(
          txfFile([txfRecord(490, [`$${dollarText(c490, false)}`], "S"), txfRecord(491, [`$${dollarText(c491, false)}`], "S")]),
          { referenceProfile: "alternate-brokerage" },
        );
        expect(altParsed.warnings).toEqual([]);
        expect(altParsed.form1099Divs).toMatchObject([{ box2aCapitalGainDistCents: c490, box7ForeignTaxPaidCents: c491 }]);
      },
    });
  });

  it("Property W4-7: TXF noncovered and unreported codes (711-716) and missing-basis covered codes preserve covered=false and exact cents", () => {
    const noncoveredCodes = [
      { code: 711, term: "short" as const, unreported: false },
      { code: 713, term: "long" as const, unreported: false },
      { code: 715, term: undefined, unreported: false },
      { code: 712, term: "short" as const, unreported: true },
      { code: 714, term: "long" as const, unreported: true },
      { code: 716, term: undefined, unreported: true },
    ] as const;

    runProperty({
      name: "TXF noncovered and unreported capital lots",
      runs: 120,
      baseSeed: 0x4202_0001,
      generate: (rng) => ({
        spec: rng.pick(noncoveredCodes),
        basisCents: rng.bool(0.25) ? null : rng.cents(100, 40_000),
        proceedsCents: rng.cents(100, 40_000),
        washCents: rng.bool(0.3) ? rng.cents(1, 2_000) : 0,
        isLongDates: rng.bool(),
      }),
      check: ({ spec, basisCents, proceedsCents, washCents, isLongDates }) => {
        const acquired = isLongDates ? "D01/10/2023" : "D02/10/2025";
        const sold = "D08/15/2025";
        const amounts = [
          basisCents === null ? "$" : `$${dollarText(basisCents, false)}`,
          `$${dollarText(proceedsCents, false)}`,
          ...(washCents > 0 ? [`$${dollarText(washCents, false)}`] : []),
        ];
        const parsed = parseTxf(txfFile([txfRecord(spec.code, ["PNONCOV", acquired, sold, ...amounts])]));
        expect(parsed.capitalLots).toHaveLength(1);
        const lot = parsed.capitalLots[0]!;
        expect(lot.covered).toBe(false);
        expect(lot.term).toBe(spec.term ?? (isLongDates ? "long" : "short"));
        expect(lot.reportedOn1099B).toBe(spec.unreported ? false : undefined);
        expect(lot.proceedsCents).toBe(proceedsCents);
        expect(lot.costBasisCents).toBe(basisCents ?? 0);
        expect(lot.washSaleDisallowedCents).toBe(washCents);

        const missingCovered = parseTxf(txfFile([txfRecord(323, ["PCOV", acquired, sold, "$", `$${dollarText(proceedsCents, false)}`])]));
        expect(missingCovered.capitalLots[0]?.covered).toBe(false);
        expect(missingCovered.warnings).toHaveLength(1);
      },
    });
  });

  it("Property W4-8: edge-case broker CSV and XLSX header dialects, timestamps, trailing commas, net proceeds, and wash/fee cells conserve cents identically", async () => {
    const netHeaders = ["1d Net Proceeds", "Net Proceeds (Box 1d)", "Proceeds After Fees", "Proceeds Net of Commission"] as const;
    const basisHeaders = ["Adj. Cost Basis", "1e Cost or Other Basis (USD)", "Cost Basis (1g)"] as const;
    const washHeaders = ["1g Wash Sale", "Wash Sale Disallowed (1g)", "Wash Sale Loss Disallowed (USD)"] as const;
    const feeHeaders = ["Commissions and Fees", "Fee and Commission", "Commission (USD)"] as const;
    const acquiredHeaders = ["Date Acquired (UTC)", "Acq. Date", "Date Acquired (1b)"] as const;
    const soldHeaders = ["Date Sold (UTC)", "Date Sold (1e)", "Timestamp (UTC)"] as const;

    await runAsyncProperty({
      name: "edge-case CSV/XLSX dialect parity and fee/wash hardening",
      runs: 40,
      baseSeed: 0x4203_0001,
      generate: (rng) => ({
        netHeader: rng.pick(netHeaders),
        basisHeader: rng.pick(basisHeaders),
        washHeader: rng.pick(washHeaders),
        feeHeader: rng.pick(feeHeaders),
        acquiredHeader: rng.pick(acquiredHeaders),
        soldHeader: rng.pick(soldHeaders),
        netProceeds: rng.cents(100, 35_000),
        basis: rng.cents(100, 35_000),
        fee: rng.cents(1, 500),
        wash: rng.bool(0.5) ? rng.cents(1, 1_500) : 0,
        codePlaceholder: rng.pick(["N/A", "None", "--", ""]),
        coveredText: rng.pick(["Basis reported to the IRS", "Covered Short-Term", "Noncovered Long-Term", "Basis not reported to the IRS"]),
      }),
      check: async ({
        netHeader,
        basisHeader,
        washHeader,
        feeHeader,
        acquiredHeader,
        soldHeader,
        netProceeds,
        basis,
        fee,
        wash,
        codePlaceholder,
        coveredText,
      }) => {
        const isCovered = coveredText.startsWith("Basis reported") || coveredText.startsWith("Covered");
        const isLong = coveredText.includes("Long-Term");
        const acquired = isLong ? "2022/03/14" : "2025-02-01 09:30:00 +0000";
        const sold = "2025-09-15 16:00:00 UTC";
        const headers = [
          "Security Description",
          acquiredHeader,
          soldHeader,
          netHeader,
          basisHeader,
          feeHeader,
          washHeader,
          "Codes",
          "Covered",
        ];
        const row = [
          "VTI ETF",
          acquired,
          sold,
          `$${dollarText(netProceeds, true)}`,
          `$${dollarText(basis, true)}`,
          `$${dollarText(fee, true)}`,
          wash > 0 ? `($${dollarText(wash, true)})` : "N/A",
          wash > 0 ? "W" : codePlaceholder,
          coveredText,
        ];
        const csvLines = [
          `${headers.join(",")}`,
          `${row.map(q).join(",")},`,
          `${["Total", "--", "N/A", `$${dollarText(netProceeds, true)}`, `$${dollarText(basis, true)}`, "$0.00", "$0.00", "", ""].map(q).join(",")}`,
        ].join("\n");
        const csvRes = parseCapitalCsv(csvLines, "Brokerage", "edge-export.csv");
        expect(csvRes.capitalLots).toHaveLength(1);

        const xlsxRes = await parseExcel1099(makeXlsx([{ name: "1099-B", rows: [headers, row] }]), {
          broker: "Brokerage",
          filename: "edge-export.xlsx",
        });
        expect(xlsxRes.capitalLots).toHaveLength(1);

        for (const lot of [csvRes.capitalLots[0]!, xlsxRes.capitalLots[0]!]) {
          expect(lot.proceedsCents).toBe(netProceeds);
          expect(lot.costBasisCents).toBe(basis);
          expect(lot.washSaleDisallowedCents).toBe(wash);
          expect(lot.covered).toBe(isCovered);
          expect(lot.term).toBe(isLong ? "long" : "short");
          expect(lot.dateAcquired).toBe(isLong ? "2022-03-14" : "2025-02-01");
          expect(lot.dateSold).toBe("2025-09-15");
          expect(lot.adjustmentCode).toBe(wash > 0 ? "W" : undefined);
        }

        const boolWashCsv = [
          "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale,Covered",
          `AAPL,2025-01-10,2025-06-10,1000.00,900.00,No,Yes`,
          `Total,None,None,1000.00,900.00,No,`,
        ].join("\n");
        const boolWash = parseCapitalCsv(boolWashCsv, "Brokerage", "generic.csv");
        expect(boolWash.capitalLots).toHaveLength(1);
        expect(boolWash.capitalLots[0]?.washSaleDisallowedCents).toBe(0);
      },
    });
  });

  it("aggregates same-payer TXF 490 and 491 into separate box1 and box8 with both warnings", () => {
    const txf = [
      "V042",
      "ATaxHarnessTest",
      "D01/15/2026",
      "^",
      "TD",
      "N490",
      "C1",
      "L1",
      "$123.45",
      "PHarborline Bank",
      "^",
      "TD",
      "N491",
      "C1",
      "L1",
      "$67.89",
      "PHarborline Bank",
      "^",
    ].join("\n");
    const parsed = parseTxf(txf, { broker: "Harborline Bank" });
    expect(parsed.form1099Ints).toHaveLength(1);
    expect(parsed.form1099Ints[0]?.box1InterestCents).toBe(12_345);
    expect(parsed.form1099Ints[0]?.box8TaxExemptInterestCents).toBe(6_789);
    expect(parsed.warnings.some((w) => /490/.test(w))).toBe(true);
    expect(parsed.warnings.some((w) => /491/.test(w))).toBe(true);
  });

  it("fails closed in linear time on 20,000 unclosed XLSX XML tags (<row>, <c>, <si>, <rPh>, <t>)", async () => {
    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`;
    const validSheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData/></worksheet>`;

    const pack = (parts: { sheet?: string; shared?: string }) =>
      makeZip([
        { name: "xl/workbook.xml", content: workbookXml, method: 8 },
        { name: "xl/_rels/workbook.xml.rels", content: relsXml, method: 8 },
        ...(parts.shared ? [{ name: "xl/sharedStrings.xml", content: parts.shared, method: 8 }] : []),
        { name: "xl/worksheets/sheet1.xml", content: parts.sheet ?? validSheet, method: 8 },
      ]);

    const cases: Array<{ label: string; build: (count: number) => Uint8Array }> = [
      {
        label: "unclosed <row>",
        build: (n) =>
          pack({ sheet: `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>${"<row>".repeat(n)}</sheetData></worksheet>` }),
      },
      {
        label: "unclosed <c>",
        build: (n) =>
          pack({
            sheet: `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1">${"<c>".repeat(n)}</row></sheetData></worksheet>`,
          }),
      },
      { label: "unclosed <si>", build: (n) => pack({ shared: `<?xml version="1.0" encoding="UTF-8"?><sst>${"<si>".repeat(n)}</sst>` }) },
      {
        label: "unclosed <rPh>",
        build: (n) => pack({ shared: `<?xml version="1.0" encoding="UTF-8"?><sst><si>${"<rPh>".repeat(n)}</si></sst>` }),
      },
      {
        label: "unclosed <t>",
        build: (n) => pack({ shared: `<?xml version="1.0" encoding="UTF-8"?><sst><si>${"<t>".repeat(n)}</si></sst>` }),
      },
    ];

    for (const testCase of cases) {
      const small = testCase.build(5_000);
      const large = testCase.build(20_000);

      await expect(parseExcel1099(small)).rejects.toBeInstanceOf(WorkbookError);
      await expect(parseExcel1099(large)).rejects.toBeInstanceOf(WorkbookError);

      const medianOfThree = async (bytes: Uint8Array) => {
        const samples: number[] = [];
        for (let runIndex = 0; runIndex < 3; runIndex++) {
          const start = performance.now();
          await expect(parseExcel1099(bytes)).rejects.toBeInstanceOf(WorkbookError);
          samples.push(performance.now() - start);
        }
        samples.sort((a, b) => a - b);
        return samples[1]!;
      };

      const smallMs = await medianOfThree(small);
      const largeMs = await medianOfThree(large);

      expect(largeMs, `${testCase.label} took ${largeMs.toFixed(1)}ms`).toBeLessThan(200);
      expect(largeMs / Math.max(smallMs, 1), `${testCase.label} scaling ratio`).toBeLessThan(8);
    }

    const rowBudgetArchive = pack({
      sheet: `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>${"<row />".repeat(50)}</sheetData></worksheet>`,
    });
    await expect(parseExcel1099(rowBudgetArchive, { rowBudget: { max: 10, used: 0 } })).rejects.toBeInstanceOf(IngestRowLimitError);
  });

  it("preserves namespaced tags, self-closing whitespace, quoted '>' attributes, phonetic runs, and case-insensitive parts", async () => {
    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?><x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><x:workbookPr date1904="true" /><x:sheets><x:sheet name="Gains &gt; 0 > Net" sheetId="1" r:id="rId1" /></x:sheets></x:workbook>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?><ns:Relationships><ns:Relationship Id="rId1" Target="worksheets/sheet1.xml" /></ns:Relationships>`;
    const stylesXml = `<?xml version="1.0" encoding="UTF-8"?><x:styleSheet><x:numFmts count="1"><x:numFmt numFmtId="164" formatCode="&quot;>&quot;yyyy-mm-dd" /></x:numFmts><x:cellXfs count="2"><x:xf numFmtId="0" /><x:xf numFmtId="164" /></x:cellXfs></x:styleSheet>`;
    const sharedXml = `<?xml version="1.0" encoding="UTF-8"?><x:sst><x:si><x:r><x:t>Alpha</x:t></x:r><x:rPh sb="0" eb="5"><x:t>IGNORED</x:t></x:rPh><x:r><x:t xml:space="preserve"> Fund</x:t></x:r></x:si><x:si /><x:si><x:t /><x:rPh /><x:t>Beta</x:t></x:si></x:sst>`;
    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?><x:worksheet><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" t="s"><x:v>1</x:v></x:c><x:c r="C1" t="inlineStr"><x:is><x:r><x:t>In</x:t></x:r><x:rPh sb="0" eb="2"><x:t>PH</x:t></x:rPh><x:r><x:t>line</x:t></x:r></x:is></x:c><x:c r="D1" s="1"><x:v>44197</x:v></x:c><x:c r="E1" /></x:row><x:row r="2" /></x:sheetData></x:worksheet>`;

    const zip = makeZip([
      { name: "XL/WORKBOOK.XML", content: workbookXml, method: 8 },
      { name: "XL/_RELS/WORKBOOK.XML.RELS", content: relsXml, method: 8 },
      { name: "XL/STYLES.XML", content: stylesXml, method: 8 },
      { name: "XL/SHAREDSTRINGS.XML", content: sharedXml, method: 8 },
      { name: "XL/WORKSHEETS/SHEET1.XML", content: sheetXml, method: 8 },
    ]);

    const wb = await readWorkbook(zip);
    expect(wb.format).toBe("xlsx");
    expect(wb.date1904).toBe(true);
    expect(wb.sheets).toHaveLength(1);
    expect(wb.sheets[0]?.name).toBe("Gains > 0 > Net");
    expect(wb.sheets[0]?.rows[0]).toEqual([
      { kind: "string", text: "Alpha Fund" },
      { kind: "string", text: "" },
      { kind: "string", text: "Inline" },
      { kind: "number", value: 44197, raw: "44197", date: true },
    ]);
  });

  it("fails closed on ambiguous cell value markup instead of silently choosing a different amount", async () => {
    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`;
    const pack = (sheet: string, shared?: string) =>
      makeZip([
        { name: "xl/workbook.xml", content: workbookXml, method: 8 },
        { name: "xl/_rels/workbook.xml.rels", content: relsXml, method: 8 },
        ...(shared ? [{ name: "xl/sharedStrings.xml", content: shared, method: 8 }] : []),
        { name: "xl/worksheets/sheet1.xml", content: sheet, method: 8 },
      ]);
    const sheet = (cells: string) =>
      `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1">${cells}</row></sheetData></worksheet>`;

    const cases: Array<{ label: string; bytes: Uint8Array }> = [
      { label: "duplicate numeric <v>", bytes: pack(sheet(`<c r="A1"><v>1</v><v>2</v></c>`)) },
      {
        label: "duplicate shared-string <v>",
        bytes: pack(
          sheet(`<c r="A1" t="s"><v>0</v><v>1</v></c>`),
          `<?xml version="1.0" encoding="UTF-8"?><sst><si><t>one</t></si><si><t>two</t></si></sst>`,
        ),
      },
      { label: "element nested inside <v>", bytes: pack(sheet(`<c r="A1"><v>1<x/>2</v></c>`)) },
      { label: "comment splitting <v>", bytes: pack(sheet(`<c r="A1"><v>1<!--c-->2</v></c>`)) },
      { label: "duplicate <is>", bytes: pack(sheet(`<c r="A1" t="inlineStr"><is><t>a</t></is><is><t>b</t></is></c>`)) },
    ];

    for (const testCase of cases) {
      await expect(readWorkbook(testCase.bytes), testCase.label).rejects.toBeInstanceOf(WorkbookError);
    }
  });

  it("Property: random sheet grids round-trip through the linear XLSX scanner (shared and inline strings)", async () => {
    type ExpectedCell = { kind: "string"; text: string } | { kind: "number"; value: number; raw?: string; date: boolean };
    const alphabet = [..."abZ09 &<>\"'$,-./:;+=%()[]{}#@!?~ é€→税😀"];
    const text = (rng: { int: (min: number, max: number) => number; pick: <T>(items: readonly T[]) => T }): string => {
      let out = "";
      for (let i = rng.int(0, 12); i > 0; i--) out += rng.pick(alphabet);
      return out;
    };
    await runAsyncProperty({
      name: "xlsx scanner round-trips generated grids",
      runs: 40,
      baseSeed: 0x58_31_0001,
      generate: (rng) => {
        const inlineStrings = rng.bool();
        const sheetName = `S ${rng.pick(["&", "<", ">", "'", '"', "税"])}${rng.digits(2)}`;
        const rows: Array<Array<string | number | null | { date: string }>> = [];
        for (let r = rng.int(1, 6); r > 0; r--) {
          const row: Array<string | number | null | { date: string }> = [];
          for (let c = rng.int(1, 5); c > 0; c--) {
            const kind = rng.int(0, 3);
            if (kind === 0) row.push(null);
            else if (kind === 1) row.push(text(rng));
            else if (kind === 2) row.push(rng.bool() ? rng.int(-1_000_000, 1_000_000) : rng.int(-9_999_999, 9_999_999) / 100);
            else {
              const y = rng.int(1995, 2030);
              const m = rng.int(1, 12);
              const d = rng.int(1, 28);
              row.push({ date: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` });
            }
          }
          rows.push(row);
        }
        return { inlineStrings, sheetName, rows };
      },
      check: async ({ inlineStrings, sheetName, rows }) => {
        const expected: Array<Array<ExpectedCell | undefined>> = [];
        rows.forEach((row, r) => {
          row.forEach((cell, col) => {
            if (cell === null) return;
            if (typeof cell === "string") {
              expected[r] ??= [];
              expected[r]![col] = { kind: "string", text: cell };
            } else if (typeof cell === "number") {
              expected[r] ??= [];
              expected[r]![col] = { kind: "number", value: cell, raw: String(cell), date: false };
            } else {
              const [y, m, d] = cell.date.split("-").map(Number) as [number, number, number];
              const serial = (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000;
              expected[r] ??= [];
              expected[r]![col] = { kind: "number", value: serial, raw: String(serial), date: true };
            }
          });
        });
        const wb = await readWorkbook(makeXlsx([{ name: sheetName, rows }], { inlineStrings }));
        expect(wb.format).toBe("xlsx");
        expect(wb.date1904).toBe(false);
        expect(wb.sheets).toHaveLength(1);
        expect(wb.sheets[0]?.name).toBe(sheetName);
        expect(wb.sheets[0]?.rows).toEqual(expected);
      },
    });
  });

  it("Property: truncated or unclosed XLSX XML always fails closed with a typed error in bounded time", async () => {
    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`;
    const body = `<sheetData><row r="1"><c r="A1"><v>1</v></c><c r="B1" t="str"><v>x</v></c></row></sheetData>`;
    const document = `<?xml version="1.0" encoding="UTF-8"?><worksheet>${body}</worksheet>`;
    const pack = (sheet: string, shared?: string) =>
      makeZip([
        { name: "xl/workbook.xml", content: workbookXml, method: 8 },
        { name: "xl/_rels/workbook.xml.rels", content: relsXml, method: 8 },
        ...(shared ? [{ name: "xl/sharedStrings.xml", content: shared, method: 8 }] : []),
        { name: "xl/worksheets/sheet1.xml", content: sheet, method: 8 },
      ]);

    await runAsyncProperty({
      name: "truncated xml fails closed",
      runs: 40,
      baseSeed: 0x58_31_0002,
      generate: (rng) => {
        const kind = rng.int(0, 3);
        if (kind === 0) return { bytes: pack(document.slice(0, rng.int(10, document.length - 1))) };
        if (kind === 1) {
          const tag = rng.pick(["row", "c", "si", "t", "rPh", "v", "is"]);
          return {
            bytes: pack(
              `<?xml version="1.0" encoding="UTF-8"?><worksheet>${body.replace("</sheetData>", `${`<${tag}>`.repeat(rng.int(1, 400))}</sheetData>`)}</worksheet>`,
            ),
          };
        }
        if (kind === 2)
          return { bytes: pack(`<?xml version="1.0" encoding="UTF-8"?><worksheet>${body.replace("</row>", "</cell>")}</worksheet>`) };
        return {
          bytes: pack(document, `<?xml version="1.0" encoding="UTF-8"?><sst><si><t>ok</t></si>${"<si>".repeat(rng.int(1, 400))}</sst>`),
        };
      },
      check: async ({ bytes }) => {
        const start = performance.now();
        await expect(readWorkbook(bytes)).rejects.toBeInstanceOf(WorkbookError);
        expect(performance.now() - start).toBeLessThan(1_000);
      },
    });
  });

  it("Property: numeric cell raw text is preserved verbatim so integer-cent parsing never sees float drift", async () => {
    const workbookXml = `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const relsXml = `<?xml version="1.0" encoding="UTF-8"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`;
    await runAsyncProperty({
      name: "numeric raw text preservation",
      runs: 60,
      baseSeed: 0x58_31_0003,
      generate: (rng) => {
        const sign = rng.pick(["", "-", ""]);
        const whole = String(rng.int(0, 9)) + rng.digits(rng.int(0, 14));
        const fraction = rng.bool() ? `.${rng.pick(["0", "5", "07", "99", rng.digits(2)])}` : "";
        return `${sign}${whole}${fraction}`;
      },
      check: async (raw) => {
        const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1"><v>${raw}</v></c></row></sheetData></worksheet>`;
        const bytes = makeZip([
          { name: "xl/workbook.xml", content: workbookXml, method: 8 },
          { name: "xl/_rels/workbook.xml.rels", content: relsXml, method: 8 },
          { name: "xl/worksheets/sheet1.xml", content: sheet, method: 8 },
        ]);
        const cell = (await readWorkbook(bytes)).sheets[0]?.rows[0]?.[0];
        expect(cell).toMatchObject({ kind: "number", raw, date: false });
        expect(cellText(cell, false)).toBe(raw);
        if (cell?.kind === "number") {
          const isSafe = !Number.isInteger(Number(raw)) || Math.abs(Number(raw)) * 100 <= Number.MAX_SAFE_INTEGER;
          if (!isSafe) expect(() => parseMoneyCents(raw)).toThrow(/safe cent/);
        }
      },
    });
  });

  it("Property: shared ZipBudget enforces exact cumulative entry and byte caps across archives and header inspection matches unpackZip", async () => {
    await runAsyncProperty({
      name: "shared ZipBudget cumulative bounds",
      runs: 60,
      baseSeed: 0x58_31_0004,
      generate: (rng) => {
        const archiveCount = rng.int(2, 4);
        const archives = Array.from({ length: archiveCount }, (_, a) => {
          const entryCount = rng.int(1, 4);
          return Array.from({ length: entryCount }, (_, e) => ({
            name: `a${a}/f${e}.csv`,
            content: "x".repeat(rng.int(10, 200)),
            method: 0,
          }));
        });
        const totalEntries = archives.reduce((sum, a) => sum + a.length, 0);
        const totalBytes = archives.reduce((sum, a) => sum + a.reduce((s, e) => s + e.content.length, 0), 0);
        const mode = rng.pick(["exact", "over_entries", "over_bytes"] as const);
        return { archives, totalEntries, totalBytes, mode };
      },
      check: async ({ archives, totalEntries, totalBytes, mode }) => {
        const zips = archives.map((entries) => makeZip(entries));
        const maxEntries = mode === "over_entries" ? totalEntries - 1 : totalEntries;
        const maxTotalBytes = mode === "over_bytes" ? totalBytes - 1 : totalBytes;
        const inspectBudget = createZipBudget(maxEntries, maxTotalBytes);
        const unpackBudget = createZipBudget(maxEntries, maxTotalBytes);
        if (mode === "exact") {
          const inspected = zips.flatMap((z) => inspectZipEntries(z, undefined, undefined, false, inspectBudget));
          const unpacked: Array<{ filename: string; content: Uint8Array }> = [];
          for (const z of zips) unpacked.push(...(await unpackZip(z, undefined, undefined, false, unpackBudget)));
          expect(inspected.map((e) => [e.filename, e.size])).toEqual(unpacked.map((f) => [f.filename, f.content.byteLength]));
          expect(inspectBudget.usedEntries).toBe(totalEntries);
          expect(inspectBudget.usedBytes).toBe(totalBytes);
        } else {
          expect(() => {
            for (const z of zips) inspectZipEntries(z, undefined, undefined, false, inspectBudget);
          }).toThrow(ZipSafetyError);
          await expect(
            (async () => {
              for (const z of zips) await unpackZip(z, undefined, undefined, false, unpackBudget);
            })(),
          ).rejects.toBeInstanceOf(ZipSafetyError);
        }
      },
    });
  });
});
