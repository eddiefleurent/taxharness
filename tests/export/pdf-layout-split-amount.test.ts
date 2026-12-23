import { describe, expect, it } from "vitest";
import { type PdfTextItem, reconstructLayoutPage } from "../../src/parsers/pdf-layout-grid.js";
import { parseFiled1040LinesFromText } from "../../src/tax/filed-1040-text.js";
import { parsePriorYear1040Text } from "../../src/tax/prior-return-summary.js";

const CHAR_WIDTH = 7;
const LINE_Y = 10;
const LINE_HEIGHT = 8;

function lineWithSplitAmount(label: string, left: string, right: string): string {
  const labelWidth = label.length * CHAR_WIDTH;
  const gap = CHAR_WIDTH * 2;
  const items: PdfTextItem[] = [
    { str: label, x: 0, y: LINE_Y, width: labelWidth, height: LINE_HEIGHT },
    { str: left, x: labelWidth + gap, y: LINE_Y, width: left.length * CHAR_WIDTH, height: LINE_HEIGHT },
    { str: right, x: labelWidth + gap + left.length * CHAR_WIDTH, y: LINE_Y, width: right.length * CHAR_WIDTH, height: LINE_HEIGHT },
  ];
  const text = reconstructLayoutPage(items, { mode: "drop-rotated" });
  expect(text).not.toBeNull();
  return text!;
}

describe("split 1040 amounts across layout and parsing", () => {
  it("keeps a zero-gap split amount whole for the filed and prior-year parsers", () => {
    const line = lineWithSplitAmount("Adjusted gross income . . . . 11a", "12", "345");
    expect(line).toContain("12345");
    expect(line).not.toContain("12 345");

    const filed = parseFiled1040LinesFromText(`Form 1040 2025\n${line}`);
    expect(filed.line11AgiCents).toBe(1_234_500);

    const prior = parsePriorYear1040Text(`Form 1040 2025\n${line}`);
    if (!prior.ok) throw new Error(prior.error);
    expect(prior.summary.agiCents).toBe(1_234_500);
  });

  it("fails closed instead of fusing an integer fragment with a decimal amount at gap zero or within the adjacency tolerance", () => {
    const label = "Adjusted gross income . . . . 11a";
    const labelWidth = label.length * CHAR_WIDTH;
    const amountX = labelWidth + CHAR_WIDTH * 2;
    for (const gap of [0, CHAR_WIDTH * 0.1, CHAR_WIDTH * -0.1]) {
      const items: PdfTextItem[] = [
        { str: label, x: 0, y: LINE_Y, width: labelWidth, height: LINE_HEIGHT },
        { str: "1234", x: amountX, y: LINE_Y, width: 4 * CHAR_WIDTH, height: LINE_HEIGHT },
        { str: "5.00", x: amountX + 4 * CHAR_WIDTH + gap, y: LINE_Y, width: 4 * CHAR_WIDTH, height: LINE_HEIGHT },
      ];
      expect(reconstructLayoutPage(items, { mode: "drop-rotated" })).toBeNull();
      expect(reconstructLayoutPage(items, { mode: "strict" })).toBeNull();
    }
  });

  it("keeps a split total-tax amount whole for both parsers", () => {
    const line = lineWithSplitAmount("Total tax . . . . 24", "9", "100");
    expect(line).toContain("9100");

    expect(parseFiled1040LinesFromText(`Form 1040 2025\nTotal income 9,100\nTaxable income 9,100\n${line}`).line24TotalTaxCents).toBe(
      910_000,
    );
    const prior = parsePriorYear1040Text(`Form 1040 2025\n${line}`);
    if (!prior.ok) throw new Error(prior.error);
    expect(prior.summary.totalTaxCents).toBe(910_000);
  });
});
