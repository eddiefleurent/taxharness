import { describe, expect, it } from "vitest";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import { WorkbookError } from "../../src/parsers/workbook-core.js";
import { readXlsx } from "../../src/parsers/xlsx.js";
import { WEALTHFRONT_HEADER } from "../helpers/excel-fixtures.js";
import { makeZip, type ZipFixtureEntry } from "../helpers/import-fixtures.js";
import { SeededRng } from "../helpers/property-harness.js";

const TRANSITIONAL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const STRICT_NS = "http://purl.oclc.org/ooxml/officeDocument/relationships";
const TRANSITIONAL_SST_TYPE = `${TRANSITIONAL_NS}/sharedStrings`;
const STRICT_SST_TYPE = `${STRICT_NS}/sharedStrings`;
const TRANSITIONAL_STYLES_TYPE = `${TRANSITIONAL_NS}/styles`;
const STRICT_STYLES_TYPE = `${STRICT_NS}/styles`;
const TRANSITIONAL_WORKSHEET_TYPE = `${TRANSITIONAL_NS}/worksheet`;
const STRICT_WORKSHEET_TYPE = `${STRICT_NS}/worksheet`;

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function excelSerial1900(year: number, month: number, day: number): number {
  return Math.round((Date.UTC(year, month - 1, day) - Date.UTC(1899, 11, 30)) / 86_400_000);
}

function usDate(year: number, month: number, day: number): string {
  return `${String(month).padStart(2, "0")}/${String(day).padStart(2, "0")}/${year}`;
}

function colLetters(col: number): string {
  let n = col + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

interface CustomOoxmlWorkbookOptions {
  nsUri?: string;
  prefix?: string;
  declareOn?: "workbook" | "sheets" | "sheet" | "sheet-after-id" | "none";
  attrName?: string;
  extraWorkbookAttrs?: string;
  extraSheetsAttrs?: string;
  extraSheetAttrs?: string;
  sharedStringsZipPath?: string;
  sharedStringsRelTarget?: string;
  sharedStringsRelType?: string;
  sharedStringsTargetMode?: string;
  stylesZipPath?: string;
  stylesRelTarget?: string;
  stylesRelType?: string;
  stylesTargetMode?: string;
  contentTypesXml?: string;
  worksheetZipPath?: string;
  worksheetRelTarget?: string;
  worksheetRelType?: string;
  extraEntries?: ZipFixtureEntry[];
  acquired: [number, number, number];
  sold: [number, number, number];
  description: string;
  proceedsDollars: number;
  basisDollars: number;
}

function buildBrokerOoxmlXlsx(opts: CustomOoxmlWorkbookOptions): Uint8Array {
  const strings: string[] = [];
  const intern = (text: string): number => {
    const idx = strings.indexOf(text);
    if (idx !== -1) return idx;
    strings.push(text);
    return strings.length - 1;
  };

  const rows: Array<Array<{ kind: "s"; v: number } | { kind: "d"; v: number } | { kind: "n"; v: number }>> = [
    [{ kind: "s", v: intern("Form 1099-B Realized Gains and Losses") }],
    [{ kind: "s", v: intern("Short-Term Covered (Box A)") }],
    WEALTHFRONT_HEADER.map((h) => ({ kind: "s", v: intern(String(h)) })),
    [
      { kind: "s", v: intern(opts.description) },
      { kind: "d", v: excelSerial1900(...opts.acquired) },
      { kind: "d", v: excelSerial1900(...opts.sold) },
      { kind: "n", v: opts.proceedsDollars },
      { kind: "n", v: opts.basisDollars },
      { kind: "s", v: intern("") },
      { kind: "n", v: 0 },
      { kind: "n", v: opts.proceedsDollars - opts.basisDollars },
      { kind: "s", v: intern("Short-Term") },
    ],
  ];

  const sheetData = rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          const ref = `${colLetters(c)}${r + 1}`;
          if (cell.kind === "s") return `<c r="${ref}" t="s"><v>${cell.v}</v></c>`;
          if (cell.kind === "d") return `<c r="${ref}" s="1"><v>${cell.v}</v></c>`;
          return `<c r="${ref}"><v>${cell.v}</v></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");

  const nsDecl = opts.prefix && opts.nsUri ? ` xmlns:${opts.prefix}="${opts.nsUri}"` : "";
  const idAttrName = opts.attrName ?? (opts.prefix ? `${opts.prefix}:id` : "id");
  const wbNs = opts.declareOn === "workbook" ? nsDecl : "";
  const sheetsNs = opts.declareOn === "sheets" ? nsDecl : "";
  const sheetAttrs =
    opts.declareOn === "sheet-after-id"
      ? `name="1099-B" sheetId="1" ${idAttrName}="rId1"${nsDecl}${opts.extraSheetAttrs ?? ""}`
      : `name="1099-B" sheetId="1"${opts.declareOn === "sheet" ? nsDecl : ""} ${idAttrName}="rId1"${opts.extraSheetAttrs ?? ""}`;

  const workbookXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<workbook${wbNs}${opts.extraWorkbookAttrs ?? ""}>` +
    `<sheets${sheetsNs}${opts.extraSheetsAttrs ?? ""}>` +
    `<sheet ${sheetAttrs}/>` +
    "</sheets></workbook>";

  const relTags: string[] = [
    `<Relationship Id="rId1" Type="${opts.worksheetRelType ?? TRANSITIONAL_WORKSHEET_TYPE}" Target="${opts.worksheetRelTarget ?? "worksheets/sheet1.xml"}"/>`,
  ];
  if (opts.sharedStringsRelTarget !== undefined) {
    const mode = opts.sharedStringsTargetMode ? ` TargetMode="${opts.sharedStringsTargetMode}"` : "";
    relTags.push(
      `<Relationship Id="rId2" Type="${opts.sharedStringsRelType ?? TRANSITIONAL_SST_TYPE}" Target="${opts.sharedStringsRelTarget}"${mode}/>`,
    );
  }
  if (opts.stylesRelTarget !== undefined) {
    const mode = opts.stylesTargetMode ? ` TargetMode="${opts.stylesTargetMode}"` : "";
    relTags.push(
      `<Relationship Id="rId3" Type="${opts.stylesRelType ?? TRANSITIONAL_STYLES_TYPE}" Target="${opts.stylesRelTarget}"${mode}/>`,
    );
  }

  const sstXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<sst count="${strings.length}" uniqueCount="${strings.length}">` +
    strings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join("") +
    "</sst>";

  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="mm/dd/yyyy"/></numFmts>' +
    '<cellXfs><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>';

  const entries: ZipFixtureEntry[] = [
    { name: "[Content_Types].xml", content: opts.contentTypesXml ?? "<Types/>", method: 0 },
    { name: "xl/workbook.xml", content: workbookXml, method: 0 },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8"?><Relationships>${relTags.join("")}</Relationships>`,
      method: 0,
    },
    { name: opts.sharedStringsZipPath ?? "xl/sharedStrings.xml", content: sstXml, method: 0 },
    { name: opts.stylesZipPath ?? "xl/styles.xml", content: stylesXml, method: 0 },
    {
      name: opts.worksheetZipPath ?? "xl/worksheets/sheet1.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>${sheetData}</sheetData></worksheet>`,
      method: 0,
    },
    ...(opts.extraEntries ?? []),
  ];
  return makeZip(entries);
}

describe("property: OOXML relationship namespace prefixes and workbook part targets", () => {
  it("resolves arbitrary relationship prefixes, scopes, and custom sharedStrings/styles targets against an independent oracle", async () => {
    const rng = new SeededRng(0x000e_2025);
    const prefixes = ["r", "rel", "ns1", "ooxmlRel", "x"];
    const scopes: ReadonlyArray<"workbook" | "sheets" | "sheet" | "sheet-after-id"> = ["workbook", "sheets", "sheet", "sheet-after-id"];
    const sstTargets: ReadonlyArray<{ zipPath: string; relTarget?: string }> = [
      { zipPath: "xl/sharedStrings.xml" },
      { zipPath: "xl/strings.xml", relTarget: "strings.xml" },
      { zipPath: "xl/strings.xml", relTarget: "/xl/strings.xml" },
      { zipPath: "xl/strings.xml", relTarget: "xl/strings.xml" },
      { zipPath: "custom/sst-main.xml", relTarget: "../custom/sst-main.xml" },
    ];
    const stylesTargets: ReadonlyArray<{ zipPath: string; relTarget?: string }> = [
      { zipPath: "xl/styles.xml" },
      { zipPath: "xl/styles1.xml", relTarget: "styles1.xml" },
      { zipPath: "xl/styles1.xml", relTarget: "/xl/styles1.xml" },
      { zipPath: "xl/styles1.xml", relTarget: "xl/styles1.xml" },
      { zipPath: "custom/styles-main.xml", relTarget: "../custom/styles-main.xml" },
    ];

    for (let run = 0; run < 40; run++) {
      const strict = rng.bool();
      const prefix = rng.pick(prefixes);
      const declareOn = rng.pick(scopes);
      const sst = rng.pick(sstTargets);
      const sty = rng.pick(stylesTargets);
      const acqYear = rng.pick([2024, 2025]);
      const acqMonth = rng.int(1, 6);
      const acqDay = rng.int(1, 28);
      const soldYear = 2025;
      const soldMonth = rng.int(7, 12);
      const soldDay = rng.int(1, 28);
      const proceedsDollars = rng.int(1000, 9000);
      const basisDollars = rng.int(500, 8000);
      const description = `10 sh VTI Lot ${run + 1}`;

      const bytes = buildBrokerOoxmlXlsx({
        nsUri: strict ? STRICT_NS : TRANSITIONAL_NS,
        prefix,
        declareOn,
        sharedStringsZipPath: sst.zipPath,
        sharedStringsRelTarget: sst.relTarget,
        sharedStringsRelType: strict ? STRICT_SST_TYPE : TRANSITIONAL_SST_TYPE,
        stylesZipPath: sty.zipPath,
        stylesRelTarget: sty.relTarget,
        stylesRelType: strict ? STRICT_STYLES_TYPE : TRANSITIONAL_STYLES_TYPE,
        worksheetRelType: strict ? STRICT_WORKSHEET_TYPE : TRANSITIONAL_WORKSHEET_TYPE,
        acquired: [acqYear, acqMonth, acqDay],
        sold: [soldYear, soldMonth, soldDay],
        description,
        proceedsDollars,
        basisDollars,
      });

      const wb = await readXlsx(bytes);
      expect(wb.sheets).toHaveLength(1);
      expect(wb.sheets[0]?.name).toBe("1099-B");
      expect(wb.sheets[0]?.rows[3]?.[0]).toEqual({ kind: "string", text: description });
      expect(wb.sheets[0]?.rows[3]?.[1]).toEqual({
        kind: "number",
        value: excelSerial1900(acqYear, acqMonth, acqDay),
        raw: String(excelSerial1900(acqYear, acqMonth, acqDay)),
        date: true,
      });

      const parsed = await parseExcel1099(bytes, { broker: "Wealthfront" });
      expect(parsed.capitalLots).toHaveLength(1);
      expect(parsed.capitalLots[0]?.description).toBe(description);
      expect(parsed.capitalLots[0]?.dateAcquired).toBe(usDate(acqYear, acqMonth, acqDay));
      expect(parsed.capitalLots[0]?.dateSold).toBe(usDate(soldYear, soldMonth, soldDay));
      expect(parsed.capitalLots[0]?.proceedsCents).toBe(proceedsDollars * 100);
      expect(parsed.capitalLots[0]?.costBasisCents).toBe(basisDollars * 100);
    }
  });

  it("supports legacy fallback without xmlns declarations while ignoring unrelated namespace prefixes and respecting shadowing", async () => {
    const noNsRId = buildBrokerOoxmlXlsx({
      declareOn: "none",
      attrName: "r:id",
      acquired: [2024, 4, 15],
      sold: [2025, 4, 15],
      description: "10 sh VOO Legacy",
      proceedsDollars: 2500,
      basisDollars: 2000,
    });
    const legacyParsed = await parseExcel1099(noNsRId, { broker: "Wealthfront" });
    expect(legacyParsed.capitalLots[0]?.dateAcquired).toBe("04/15/2024");
    expect(legacyParsed.capitalLots[0]?.dateSold).toBe("04/15/2025");

    const noNsUnprefixedId = buildBrokerOoxmlXlsx({
      declareOn: "none",
      attrName: "id",
      acquired: [2024, 4, 15],
      sold: [2025, 4, 15],
      description: "10 sh VOO Bare",
      proceedsDollars: 2600,
      basisDollars: 2100,
    });
    const bareParsed = await parseExcel1099(noNsUnprefixedId, { broker: "Wealthfront" });
    expect(bareParsed.capitalLots[0]?.description).toBe("10 sh VOO Bare");

    const unrelatedPrefix = buildBrokerOoxmlXlsx({
      nsUri: "http://example.com/unrelated",
      prefix: "other",
      declareOn: "workbook",
      acquired: [2024, 4, 15],
      sold: [2025, 4, 15],
      description: "Unrelated Prefix",
      proceedsDollars: 1000,
      basisDollars: 900,
    });
    await expect(readXlsx(unrelatedPrefix)).rejects.toThrow(WorkbookError);
    await expect(readXlsx(unrelatedPrefix)).rejects.toThrow(/Missing worksheet relationship/i);

    const shadowedOuter = buildBrokerOoxmlXlsx({
      nsUri: TRANSITIONAL_NS,
      prefix: "rel",
      declareOn: "workbook",
      extraSheetsAttrs: ' xmlns:rel="http://example.com/shadowed"',
      acquired: [2024, 4, 15],
      sold: [2025, 4, 15],
      description: "Shadowed Prefix",
      proceedsDollars: 1000,
      basisDollars: 900,
    });
    await expect(readXlsx(shadowedOuter)).rejects.toThrow(/Missing worksheet relationship/i);

    const shadowedRWithValidRel = buildBrokerOoxmlXlsx({
      nsUri: TRANSITIONAL_NS,
      prefix: "rel",
      declareOn: "sheet",
      extraWorkbookAttrs: ' xmlns:r="http://example.com/not-rels"',
      extraSheetAttrs: ' r:id="rIdWrong"',
      sharedStringsZipPath: "xl/strings.xml",
      sharedStringsRelTarget: "strings.xml",
      stylesZipPath: "xl/styles1.xml",
      stylesRelTarget: "styles1.xml",
      acquired: [2024, 4, 15],
      sold: [2025, 4, 15],
      description: "10 sh VTI Shadowed R",
      proceedsDollars: 3200,
      basisDollars: 2800,
    });
    const shadowedRParsed = await parseExcel1099(shadowedRWithValidRel, { broker: "Wealthfront" });
    expect(shadowedRParsed.capitalLots[0]?.description).toBe("10 sh VTI Shadowed R");
    expect(shadowedRParsed.capitalLots[0]?.dateAcquired).toBe("04/15/2024");
    expect(shadowedRParsed.capitalLots[0]?.dateSold).toBe("04/15/2025");
  });

  it("rejects external, empty, and path-traversal targets on sharedStrings and styles relationships", async () => {
    const badCases: ReadonlyArray<{ opts: Partial<CustomOoxmlWorkbookOptions>; pattern: RegExp }> = [
      {
        opts: { sharedStringsRelTarget: "https://example.com/strings.xml", sharedStringsTargetMode: "External" },
        pattern: /Invalid sharedStrings relationship/,
      },
      { opts: { stylesRelTarget: "https://example.com/styles.xml", stylesTargetMode: "External" }, pattern: /Invalid styles relationship/ },
      {
        opts: { sharedStringsRelTarget: "strings.xml", sharedStringsTargetMode: "external" },
        pattern: /Invalid sharedStrings relationship/,
      },
      { opts: { stylesRelTarget: "styles.xml", stylesTargetMode: "external" }, pattern: /Invalid styles relationship/ },
      { opts: { sharedStringsRelTarget: "" }, pattern: /Invalid sharedStrings relationship/ },
      { opts: { sharedStringsRelTarget: "   " }, pattern: /Invalid sharedStrings relationship/ },
      { opts: { stylesRelTarget: "" }, pattern: /Invalid styles relationship/ },
      { opts: { stylesRelTarget: "   " }, pattern: /Invalid styles relationship/ },
      { opts: { sharedStringsRelTarget: "../../etc/passwd" }, pattern: /Invalid sharedStrings target path/ },
      { opts: { stylesRelTarget: "../../etc/passwd" }, pattern: /Invalid styles target path/ },
      { opts: { worksheetRelTarget: "../../etc/passwd" }, pattern: /Invalid worksheet target path/ },
    ];

    for (const { opts: bad, pattern } of badCases) {
      const bytes = buildBrokerOoxmlXlsx({
        nsUri: TRANSITIONAL_NS,
        prefix: "rel",
        declareOn: "workbook",
        acquired: [2024, 4, 15],
        sold: [2025, 4, 15],
        description: "Bad Rel Target",
        proceedsDollars: 1000,
        basisDollars: 900,
        ...bad,
      });
      await expect(readXlsx(bytes)).rejects.toThrow(WorkbookError);
      await expect(readXlsx(bytes)).rejects.toThrow(pattern);
    }
  });

  it("loads referenced non-.xml parts with content-type overrides while enforcing zip budgets", async () => {
    const contentTypesXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Override PartName="/xl/strings.data" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/xl/styles.part" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.dat" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      "</Types>";

    const bytes = buildBrokerOoxmlXlsx({
      nsUri: TRANSITIONAL_NS,
      prefix: "rel",
      declareOn: "workbook",
      contentTypesXml,
      sharedStringsZipPath: "xl/strings.data",
      sharedStringsRelTarget: "strings.data",
      stylesZipPath: "xl/styles.part",
      stylesRelTarget: "styles.part",
      worksheetZipPath: "xl/worksheets/sheet1.dat",
      worksheetRelTarget: "worksheets/sheet1.dat",
      acquired: [2024, 5, 10],
      sold: [2025, 6, 12],
      description: "15 sh VTI NonXmlPart",
      proceedsDollars: 4100,
      basisDollars: 3500,
    });

    const parsed = await parseExcel1099(bytes, { broker: "Wealthfront" });
    expect(parsed.capitalLots).toHaveLength(1);
    expect(parsed.capitalLots[0]?.description).toBe("15 sh VTI NonXmlPart");
    expect(parsed.capitalLots[0]?.dateAcquired).toBe("05/10/2024");
    expect(parsed.capitalLots[0]?.dateSold).toBe("06/12/2025");

    await expect(
      readXlsx(bytes, { zipBudget: { maxEntries: 3, maxTotalBytes: 1_000_000, usedEntries: 0, usedBytes: 0, exceeded: false } }),
    ).rejects.toThrow(/Invalid \.xlsx container/i);
  });

  it("trims surrounding whitespace on relationship targets and falls back to standard paths for stale links", async () => {
    const padded = buildBrokerOoxmlXlsx({
      nsUri: TRANSITIONAL_NS,
      prefix: "rel",
      declareOn: "workbook",
      sharedStringsZipPath: "xl/strings.xml",
      sharedStringsRelTarget: "  strings.xml\t",
      stylesZipPath: "xl/styles1.xml",
      stylesRelTarget: "\n /xl/styles1.xml  ",
      worksheetZipPath: "xl/worksheets/sheet1.xml",
      worksheetRelTarget: "  worksheets/sheet1.xml  ",
      acquired: [2024, 2, 14],
      sold: [2025, 3, 18],
      description: "8 sh QQQ PaddedTarget",
      proceedsDollars: 3600,
      basisDollars: 3000,
    });
    const paddedParsed = await parseExcel1099(padded, { broker: "Wealthfront" });
    expect(paddedParsed.capitalLots[0]?.description).toBe("8 sh QQQ PaddedTarget");
    expect(paddedParsed.capitalLots[0]?.dateAcquired).toBe("02/14/2024");
    expect(paddedParsed.capitalLots[0]?.dateSold).toBe("03/18/2025");

    const staleBoth = buildBrokerOoxmlXlsx({
      nsUri: TRANSITIONAL_NS,
      prefix: "rel",
      declareOn: "workbook",
      sharedStringsZipPath: "xl/sharedStrings.xml",
      sharedStringsRelTarget: "missing-strings.xml",
      stylesZipPath: "xl/styles.xml",
      stylesRelTarget: "styles1.xml",
      acquired: [2024, 8, 1],
      sold: [2025, 9, 2],
      description: "12 sh IVV StaleLinks",
      proceedsDollars: 5200,
      basisDollars: 4700,
    });
    const staleParsed = await parseExcel1099(staleBoth, { broker: "Wealthfront" });
    expect(staleParsed.capitalLots[0]?.description).toBe("12 sh IVV StaleLinks");
    expect(staleParsed.capitalLots[0]?.dateAcquired).toBe("08/01/2024");
    expect(staleParsed.capitalLots[0]?.dateSold).toBe("09/02/2025");

    const wrongFallbackStyles =
      '<?xml version="1.0" encoding="UTF-8"?><styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="0"/></cellXfs></styleSheet>';
    const preferredBeatsFallback = buildBrokerOoxmlXlsx({
      nsUri: TRANSITIONAL_NS,
      prefix: "rel",
      declareOn: "workbook",
      sharedStringsZipPath: "xl/strings-live.xml",
      sharedStringsRelTarget: "strings-live.xml",
      stylesZipPath: "xl/styles-live.xml",
      stylesRelTarget: "styles-live.xml",
      extraEntries: [
        { name: "xl/sharedStrings.xml", content: "<sst/>", method: 0 },
        { name: "xl/styles.xml", content: wrongFallbackStyles, method: 0 },
      ],
      acquired: [2024, 1, 20],
      sold: [2025, 1, 25],
      description: "5 sh VTI LivePreferred",
      proceedsDollars: 1500,
      basisDollars: 1200,
    });
    const preferredParsed = await parseExcel1099(preferredBeatsFallback, { broker: "Wealthfront" });
    expect(preferredParsed.capitalLots[0]?.description).toBe("5 sh VTI LivePreferred");
    expect(preferredParsed.capitalLots[0]?.dateAcquired).toBe("01/20/2024");
    expect(preferredParsed.capitalLots[0]?.dateSold).toBe("01/25/2025");
  });
});
