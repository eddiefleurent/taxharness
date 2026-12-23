import { describe, expect, it, vi } from "vitest";
import { type PdfTextItem, reconstructLayoutPage, reconstructLayoutPages } from "../../src/parsers/pdf-layout-grid.js";
import { type PdfDocumentLike, pdfTextPages } from "../../src/parsers/pdf-text-pages.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const CHAR_WIDTH = 7;
const LINE_HEIGHT = 10;
const FONT_HEIGHT = 8;

function layoutItems(text: string): PdfTextItem[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return lines.flatMap((line, index) =>
    [...line.matchAll(/\S+/g)].map((match) => ({
      str: match[0],
      x: match.index! * CHAR_WIDTH,
      y: (lines.length - index) * LINE_HEIGHT,
      width: match[0].length * CHAR_WIDTH,
      height: FONT_HEIGHT,
    })),
  );
}

function randomLayout(rng: SeededRng): string {
  const words = ["Alpha", "7.00", "$1,234.56", "Box", "A", "12/31/25", "Interest", "(1,000.00)", "W"];
  const lines = ["SYNTHETIC LAYOUT STATEMENT 2025"];
  const lineCount = rng.int(3, 12);
  for (let index = 0; index < lineCount; index++) {
    let line = index === 0 ? "" : " ".repeat(rng.int(0, 10));
    const tokens = rng.int(1, 4);
    for (let token = 0; token < tokens; token++) {
      if (token > 0 || line.length > 0) line += " ".repeat(rng.pick([1, 1, 2, 3, 4, 5, 8]));
      line += rng.pick(words);
    }
    lines.push(line.trimEnd());
  }
  return lines.join("\n");
}

describe("PDF layout grid fail-closed boundaries", () => {
  const anchor = (): PdfTextItem[] => layoutItems("SYNTHETIC LAYOUT STATEMENT 2025 AMOUNTS");

  it("fails closed instead of dropping non-whitespace items with invalid geometry", () => {
    runProperty({
      name: "invalid geometry fails closed",
      runs: 80,
      baseSeed: 0x1a2b3c,
      generate: (rng) => {
        const field = rng.pick(["x", "y", "width", "height"] as const);
        const value =
          field === "x" || field === "y"
            ? rng.pick([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])
            : rng.pick([0, -rng.int(1, 10), Number.NaN, Number.POSITIVE_INFINITY]);
        const item: PdfTextItem = { str: rng.pick(["-", "123", "$1,234.56", "Alpha"]), x: 10, y: 20, width: 20, height: 8 };
        item[field] = value;
        return [...anchor(), item];
      },
      check: (items) => expect(reconstructLayoutPages([items])).toBeNull(),
    });
  });

  it("fails closed on zero-width and overlapping numeric items", () => {
    expect(reconstructLayoutPages([[...anchor(), { str: "100.00", x: 20, y: 0, width: 0, height: 8 }]])).toBeNull();
    runProperty({
      name: "overlapping numeric items fail closed",
      runs: 80,
      baseSeed: 0x0ddba11,
      generate: (rng) => {
        const left = rng.pick(["100.00", "$1,234.56", "(1,000.00)", "12"]);
        const right = rng.pick(["200.00", "$9,999.99", "34"]);
        const charWidth = rng.pick([6, 7, 8]);
        const start = rng.int(0, 40);
        const first: PdfTextItem = { str: left, x: start, y: 0, width: left.length * charWidth, height: 8 };
        const second: PdfTextItem = {
          str: right,
          x: start + first.width - rng.int(2, 8),
          y: 0,
          width: right.length * charWidth,
          height: 8,
        };
        return [...anchor(), first, second];
      },
      check: (items) => expect(reconstructLayoutPage(items)).toBeNull(),
    });
  });

  it("joins zero-gap numeric fragments only for the panel layout", () => {
    runProperty({
      name: "split numeric runs keep the full amount for the panel",
      runs: 80,
      baseSeed: 0x0ddba12,
      generate: (rng) => {
        const left = rng.pick(["12", "20", "100", "7"]);
        const right = rng.pick(["345", "25", "00", "8"]);
        const charWidth = rng.pick([6, 7, 8]);
        const start = rng.int(0, 40);
        const first: PdfTextItem = { str: left, x: start, y: 0, width: left.length * charWidth, height: 8 };
        const second: PdfTextItem = { str: right, x: start + first.width, y: 0, width: right.length * charWidth, height: 8 };
        return { items: [...anchor(), first, second], joined: left + right };
      },
      check: ({ items, joined }) => {
        expect(reconstructLayoutPage(items)).toBeNull();
        const text = reconstructLayoutPage(items, { mode: "drop-rotated" });
        expect(text).not.toBeNull();
        expect(text!.split("\n").at(-1)!.trim()).toBe(joined);
      },
    });
    const splitYear = [
      ...anchor(),
      { str: "20", x: 298, y: 40, width: 25.28, height: 20 },
      { str: "25", x: 323.28, y: 40, width: 26.72, height: 20 },
    ];
    expect(reconstructLayoutPage(splitYear)).toBeNull();
    expect(reconstructLayoutPage(splitYear, { mode: "drop-rotated" })!.split("\n")[0]!.trim()).toBe("2025");
  });

  it("fails closed instead of fusing a decimal amount onto a preceding digit run", () => {
    runProperty({
      name: "decimal fragments never join an integer run",
      runs: 80,
      baseSeed: 0x0ddba14,
      generate: (rng) => {
        const left = rng.pick(["1234", "12", "0", "99"]);
        const right = rng.pick(["5.00", "0.01", "345.67", "9.99"]);
        const charWidth = rng.pick([6, 7, 8]);
        const tolerance = Math.floor(charWidth * 0.15);
        const gap = rng.int(-tolerance, tolerance);
        const start = rng.int(0, 40);
        const first: PdfTextItem = { str: left, x: start, y: 0, width: left.length * charWidth, height: 8 };
        const second: PdfTextItem = { str: right, x: start + first.width + gap, y: 0, width: right.length * charWidth, height: 8 };
        return [...anchor(), first, second];
      },
      check: (items) => {
        expect(reconstructLayoutPage(items)).toBeNull();
        expect(reconstructLayoutPage(items, { mode: "drop-rotated" })).toBeNull();
      },
    });
  });

  it("fails closed when two punctuated amounts touch at zero gap", () => {
    const start = 20;
    expect(
      reconstructLayoutPage(
        [...anchor(), { str: "1,000", x: start, y: 0, width: 35, height: 8 }, { str: "2,000", x: start + 35, y: 0, width: 35, height: 8 }],
        { mode: "drop-rotated" },
      ),
    ).toBeNull();
    expect(
      reconstructLayoutPage(
        [...anchor(), { str: "Line 1", x: start, y: 0, width: 42, height: 8 }, { str: "2,000", x: start + 42, y: 0, width: 35, height: 8 }],
        { mode: "drop-rotated" },
      ),
    ).toBeNull();
    runProperty({
      name: "punctuated amounts never fuse",
      runs: 80,
      baseSeed: 0x0ddba13,
      generate: (rng) => {
        const left = rng.pick(["$1,000", "1,000", "(1,000)", "€1.000", "1.000,00", "1,000.00", "$2"]);
        const right = rng.pick(["2,000", "$2,000", "2.000,00", "(2,000)", "2,000.00"]);
        const charWidth = rng.pick([6, 7, 8]);
        const start = rng.int(0, 40);
        const first: PdfTextItem = { str: left, x: start, y: 0, width: left.length * charWidth, height: 8 };
        const second: PdfTextItem = { str: right, x: start + first.width, y: 0, width: right.length * charWidth, height: 8 };
        return [...anchor(), first, second];
      },
      check: (items) => {
        expect(reconstructLayoutPage(items)).toBeNull();
        expect(reconstructLayoutPage(items, { mode: "drop-rotated" })).toBeNull();
      },
    });
  });

  it("fails closed when touching numeric fragments are not one text run", () => {
    const start = 20;
    const taller = [
      ...anchor(),
      { str: "12", x: start, y: 0, width: 14, height: 8 },
      { str: "345", x: start + 14, y: 0, width: 21, height: 12 },
    ];
    const spaced = [
      ...anchor(),
      { str: "12", x: start, y: 0, width: 14, height: 8 },
      { str: "345", x: start + 14 + 1.2, y: 0, width: 21, height: 8 },
    ];
    expect(reconstructLayoutPage(taller)).toBeNull();
    expect(reconstructLayoutPage(taller, { mode: "drop-rotated" })).toBeNull();
    expect(reconstructLayoutPage(spaced)).toBeNull();
    expect(reconstructLayoutPage(spaced, { mode: "drop-rotated" })).toBeNull();
  });

  it("keeps physically adjacent glyph chunks together", () => {
    runProperty({
      name: "adjacent chunks concatenate",
      runs: 80,
      baseSeed: 0xada9ce7,
      generate: (rng) => {
        const [prefix, suffix] = rng.pick([
          ["-", "123.45"],
          ["$", "1,234.56"],
          ["1,234", ".56"],
          ["(", "1,000.00"],
        ] as const);
        const charWidth = rng.int(5, 9);
        const x = rng.int(0, 60);
        const items: PdfTextItem[] = [
          ...anchor(),
          { str: prefix, x, y: 0, width: prefix.length * charWidth, height: 8 },
          { str: suffix, x: x + prefix.length * charWidth, y: 0, width: suffix.length * charWidth, height: 8 },
        ];
        return { items, joined: prefix + suffix };
      },
      check: ({ items, joined }) => {
        const pages = reconstructLayoutPages([items]);
        expect(pages).not.toBeNull();
        expect(pages![0]).toContain(joined);
      },
    });
  });

  it("drops rotated text only in drop-rotated mode and fails closed in strict mode", () => {
    runProperty({
      name: "rotated items are dropped only for the panel",
      runs: 80,
      baseSeed: 0x0a071,
      generate: (rng) => {
        const layout = randomLayout(rng);
        const skew = rng.pick([0.01, -0.5, 1, 2]);
        const transform = rng.bool() ? [1, skew, 0, 1, 10, 20] : [1, 0, skew, 1, 10, 20];
        const rotated: PdfTextItem = {
          str: rng.pick(["123.45", "$1,234.56", "Form"]),
          x: rng.int(0, 80),
          y: rng.int(0, 40),
          width: 40,
          height: 8,
          transform,
        };
        return { layout, rotated };
      },
      check: ({ layout, rotated }) => {
        const base = reconstructLayoutPage(layoutItems(layout), { mode: "drop-rotated" });
        expect(base).not.toBeNull();
        expect(reconstructLayoutPage([...layoutItems(layout), rotated], { mode: "drop-rotated" })).toBe(base);
        expect(reconstructLayoutPage([...layoutItems(layout), rotated])).toBeNull();
        expect(reconstructLayoutPage([...layoutItems(layout), rotated], { mode: "strict" })).toBeNull();
      },
    });
  });

  it("returns null instead of an empty page when all text is rotated", () => {
    const rotated = layoutItems("ROTATED MARGIN LABEL WITH TEXT").map((item) => ({ ...item, transform: [0, 1, -1, 0, 10, 20] as const }));
    expect(reconstructLayoutPage(rotated, { mode: "drop-rotated" })).toBeNull();
    expect(reconstructLayoutPage(rotated)).toBeNull();
    expect(reconstructLayoutPages([rotated], { mode: "drop-rotated" })).toBeNull();
  });

  it("fails closed on extreme x coordinates and oversized line widths", () => {
    const base: PdfTextItem = { str: "Anchor", x: 10, y: 20, width: 42, height: 8 };
    expect(reconstructLayoutPage([base, { str: "Far", x: 1e8, y: 20, width: 21, height: 8 }])).toBeNull();
    expect(reconstructLayoutPage([base, { str: "Huge", x: 1e12, y: 20, width: 28, height: 8 }])).toBeNull();
    expect(
      reconstructLayoutPage([
        { str: "Left", x: -1e308, y: 20, width: 28, height: 8 },
        { str: "Right", x: 1e308, y: 20, width: 35, height: 8 },
      ]),
    ).toBeNull();
    expect(reconstructLayoutPage([base, { str: "Over", x: 400, y: 20, width: 28, height: 8 }], { maxLineLength: 40 })).toBeNull();
    runProperty({
      name: "extreme x coordinates always fail closed without allocating huge strings",
      runs: 80,
      baseSeed: 0x5c011e,
      generate: (rng) => {
        const exponent = rng.int(6, 15);
        const factor = rng.int(1, 9);
        const sign = rng.bool() ? 1 : -1;
        const farX = sign * factor * 10 ** exponent;
        const items: PdfTextItem[] = [
          { str: "Left", x: rng.int(0, 50), y: 100, width: 28, height: 8 },
          { str: "Right", x: farX, y: 100, width: 35, height: 8 },
        ];
        return items;
      },
      check: (items) => {
        expect(reconstructLayoutPage(items)).toBeNull();
        expect(reconstructLayoutPage(items, { mode: "drop-rotated" })).toBeNull();
      },
    });
  });

  it("fails closed when page item or character budgets are exceeded in reconstructLayoutPage", () => {
    const manyItems: PdfTextItem[] = Array.from({ length: 50 }, (_, index) => ({
      str: "A",
      x: 10,
      y: 1000 - index * 12,
      width: 7,
      height: 8,
    }));
    expect(reconstructLayoutPage(manyItems, { maxPageItems: 50 })).not.toBeNull();
    expect(reconstructLayoutPage(manyItems, { maxPageItems: 49 })).toBeNull();
    expect(reconstructLayoutPage(manyItems, { maxPageChars: 99 })).not.toBeNull();
    expect(reconstructLayoutPage(manyItems, { maxPageChars: 98 })).toBeNull();
    runProperty({
      name: "reconstructLayoutPage rejects pages exceeding maxPageItems or maxPageChars",
      runs: 60,
      baseSeed: 0x17e450,
      generate: (rng) => {
        const count = rng.int(5, 30);
        const token = "X".repeat(rng.int(2, 10));
        const items: PdfTextItem[] = Array.from({ length: count }, (_, index) => ({
          str: token,
          x: 10,
          y: 1000 - index * 12,
          width: token.length * 7,
          height: 8,
        }));
        const expectedChars = count * token.length + (count - 1);
        return { items, count, expectedChars };
      },
      check: ({ items, count, expectedChars }) => {
        expect(reconstructLayoutPage(items, { maxPageItems: count, maxPageChars: expectedChars })).not.toBeNull();
        expect(reconstructLayoutPage(items, { maxPageItems: count - 1 })).toBeNull();
        expect(reconstructLayoutPage(items, { maxPageChars: expectedChars - 1 })).toBeNull();
      },
    });
  });

  it("fails closed when page item or character budgets are exceeded in pdfTextPages", async () => {
    const makeDoc = (items: { str: string; transform: number[]; width: number; height: number }[]) => {
      const cleanup = vi.fn();
      const doc: PdfDocumentLike = { numPages: 1, getPage: async () => ({ rotate: 0, getTextContent: async () => ({ items }), cleanup }) };
      return { doc, cleanup };
    };
    const items = Array.from({ length: 10 }, (_, index) => ({
      str: "12345",
      transform: [1, 0, 0, 1, 10, 100 - index * 10],
      width: 35,
      height: 8,
    }));
    const ok = makeDoc(items);
    const extracted = await pdfTextPages(ok.doc, 10, { maxPageItems: 10, maxPageChars: 50 });
    expect(extracted).not.toBeNull();
    expect(extracted?.[0]).toHaveLength(10);
    expect(ok.cleanup).toHaveBeenCalledTimes(1);

    const overItems = makeDoc(items);
    expect(await pdfTextPages(overItems.doc, 10, { maxPageItems: 9, maxPageChars: 50 })).toBeNull();
    expect(overItems.cleanup).toHaveBeenCalledTimes(1);

    const overChars = makeDoc(items);
    expect(await pdfTextPages(overChars.doc, 10, { maxPageItems: 10, maxPageChars: 49 })).toBeNull();
    expect(overChars.cleanup).toHaveBeenCalledTimes(1);

    const defaultOverItems = makeDoc(
      Array.from({ length: 20_001 }, () => ({ str: "a", transform: [1, 0, 0, 1, 10, 10], width: 7, height: 8 })),
    );
    expect(await pdfTextPages(defaultOverItems.doc)).toBeNull();
    expect(defaultOverItems.cleanup).toHaveBeenCalledTimes(1);

    const defaultOverChars = makeDoc([{ str: "a".repeat(250_001), transform: [1, 0, 0, 1, 10, 10], width: 7, height: 8 }]);
    expect(await pdfTextPages(defaultOverChars.doc)).toBeNull();
    expect(defaultOverChars.cleanup).toHaveBeenCalledTimes(1);
  });
});
