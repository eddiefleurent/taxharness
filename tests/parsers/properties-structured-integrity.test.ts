import { expect, it } from "vitest";
import { parseMoneyCents } from "../../src/parsers/amount.js";
import { readCsv } from "../../src/parsers/csv-reader.js";
import { createWorkbookBudget } from "../../src/parsers/workbook-core.js";
import { readXlsx, streamXlsx } from "../../src/parsers/xlsx.js";
import { decodeXmlText } from "../../src/parsers/xlsx-xml.js";
import { makeZip } from "../helpers/import-fixtures.js";

function workbook(cell: string, corrupt?: string) {
  const parts = [
    ["xl/workbook.xml", '<workbook><sheets><sheet name="S" r:id="r1"/></sheets></workbook>'],
    ["xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="r1" Target="worksheets/s.xml"/></Relationships>'],
    ["xl/sharedStrings.xml", "<sst><si><t>First</t></si></sst>"],
    ["xl/worksheets/s.xml", `<worksheet><sheetData><row>${cell}</row></sheetData></worksheet>`],
  ] as const;
  return makeZip(
    parts.map(([name, xml]) => {
      const content = new TextEncoder().encode(name === corrupt ? xml.replaceAll(">", "> ") : xml);
      if (name === corrupt) content[xml.indexOf(">") + 1] = 255;
      return { name, content };
    }),
  );
}

it.each(["xl/sharedStrings.xml", "xl/worksheets/s.xml"])("reports invalid UTF-8 in %s", async (part) => {
  await expect(readXlsx(workbook("<c/>", part))).rejects.toThrow(/UTF-8/i);
});

it.each(["", "0x0", "0e0", "-0", "0.0"])("never aliases malformed shared index %j to the first string", async (index) => {
  await expect(readXlsx(workbook(`<c t="s"><v> ${index} </v></c>`))).rejects.toThrow(/shared string index/i);
});

it.each(["0x10", "0b11", "0o77", "1e-999"])("rejects nondecimal or underflowing worksheet value %s", async (value) => {
  await expect(readXlsx(workbook(`<c><v>${value}</v></c>`))).rejects.toThrow(/number/i);
});

it.each(["WE1", "A1048576", "XFD1048576"])("ignores formatted blanks at %s but rejects populated cells", async (ref) => {
  const cell = `<c r="${ref}" s="1"`;
  const result = await readXlsx(workbook(`<c r="A1"><v>42</v></c>${cell}/>`));
  expect(result.sheets[0]?.rows).toEqual([[expect.objectContaining({ value: 42 })]]);
  await expect(readXlsx(workbook(`${cell}><v>0</v></c>`))).rejects.toThrow(/range/);
});

it("ignores a trailing formatted row beyond the populated row limit", async () => {
  const result = await readXlsx(workbook('<c><v>42</v></c></row><row r="1048576"><c r="A1048576" s="1"/>'));
  expect(result.sheets[0]?.rows).toHaveLength(1);
});

it("keeps unknown XML entities literal", () => {
  expect(decodeXmlText("&constructor;&amp;")).toBe("&constructor;&");
});

it.each([" ", "\t"])("bounds CSV padding on both sides of quoted fields %j", (space) => {
  const options = { bounds: { maxFieldChars: 4 } };
  for (const value of [`${space.repeat(5)}"a"`, `"a"${space.repeat(5)}`]) {
    expect(() => readCsv(value, options)).toThrow(/character limit/);
  }
});

it("rejects a nonzero subcent after a long run of zeros", () => {
  const start = performance.now();
  expect(() => parseMoneyCents(`1.${"0".repeat(65000)}1`)).toThrow(/whole cents/);
  expect(performance.now() - start).toBeLessThan(1000);
});

it("preserves quoted content at each padding boundary and rejects the next character", () => {
  for (let limit = 1; limit <= 64; limit++) {
    const options = { bounds: { maxFieldChars: limit } };
    const pad = " ".repeat(limit);
    const content = '"'.repeat(limit);
    const quoted = `"${content.repeat(2)}"`;
    expect(readCsv(`${pad}${quoted}${pad}`, options)).toEqual([[content]]);
    expect(() => readCsv(` ${pad}${quoted}`, options)).toThrow(/character limit/);
    expect(() => readCsv(`${quoted}${pad} `, options)).toThrow(/character limit/);
  }
});

it("streams row two before reading row three after a distant formatting-only row", async () => {
  const bytes = workbook(
    '<c><v>1</v></c></row><row r="1048576"><c r="A1048576" s="1"/></row><row r="2"><c><v>2</v></c></row><row r="3"><c><v>3</v></c>',
  );
  const workbookBudget = createWorkbookBudget();
  const emissions: number[][] = [];
  await streamXlsx(
    bytes,
    { workbookBudget },
    {
      onSheetStart: () => undefined,
      onRow(index) {
        emissions.push([index, workbookBudget.cells]);
      },
    },
  );
  expect(emissions).toEqual([
    [0, 1],
    [1, 2],
    [2, 3],
  ]);
});
