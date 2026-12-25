import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { fitsInWidgetBox, fitTextToWidget } from "../../src/export/pdf/pdf-text-fit.js";
import { truncatePdfTextToWidth, wrapPdfTextLines } from "../../src/export/pdf/pdf-text-layout.js";
import { runProperty, SeededRng } from "../helpers/property-harness.js";

function makeProse(rng: SeededRng, length: number): string {
  const tokens = ["AVATAR", "VANGUARD", "To", "Wo", "Ta", "Va", "Yo", "TOTAL", "STOCK", "MARKET", "ETF", "LONG-TERM", "W.A.V.E."];
  let out = "";
  while (out.length < length) {
    const token = rng.pick(tokens);
    out = out.length === 0 ? token : `${out} ${token}`;
  }
  return out.slice(0, length).trimEnd();
}

describe("Linear glyph-width PDF layout properties", () => {
  it("matches pdf-lib widthOfTextAtSize oracle across kerning pairs, spaces, and unbroken tokens", async () => {
    const doc = await PDFDocument.create();
    const font = doc.embedStandardFont(StandardFonts.Helvetica);
    const bold = doc.embedStandardFont(StandardFonts.HelveticaBold);

    runProperty({
      name: "wrapPdfTextLines and truncatePdfTextToWidth respect widthOfTextAtSize",
      runs: 60,
      baseSeed: 0x7e47_0001,
      generate: (rng) => ({
        useBold: rng.bool(0.5),
        fontSize: rng.pick([5, 6.5, 8, 9.5, 12]),
        maxWidth: rng.int(40, 260),
        text: rng.bool(0.3)
          ? "X".repeat(rng.int(10, 140))
          : `${makeProse(rng, rng.int(15, 220))}${rng.bool(0.3) ? `\n${makeProse(rng, rng.int(5, 80))}` : ""}`,
      }),
      check: ({ useBold, fontSize, maxWidth, text }) => {
        const activeFont = useBold ? bold : font;
        const wrapped = wrapPdfTextLines(text, activeFont, fontSize, maxWidth);
        expect(wrapped.length).toBeGreaterThan(0);
        for (const line of wrapped) {
          if (line.length > 1) {
            expect(activeFont.widthOfTextAtSize(line, fontSize)).toBeLessThanOrEqual(maxWidth + 1e-6);
          }
        }

        const truncated = truncatePdfTextToWidth(text, activeFont, fontSize, maxWidth);
        expect(activeFont.widthOfTextAtSize(truncated, fontSize)).toBeLessThanOrEqual(maxWidth + 1e-6);
      },
    });
  });

  it("fits and truncates 4,000-character multiline and spaceless inputs with bounded glyph-width calls", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    const font = doc.embedStandardFont(StandardFonts.Helvetica);
    const rng = new SeededRng(0x7e47_0002);

    const longMultiline = makeProse(rng, 4000);
    const longSpaceless = "W".repeat(4000);
    const longNonWinAnsi = `東京 ${makeProse(rng, 3990)}`;

    const warmupField = doc.getForm().createTextField("warmup");
    warmupField.enableMultiline();
    warmupField.addToPage(page, { x: 10, y: 10, width: 180, height: 36 });
    fitTextToWidget(warmupField, "WARMUP TEXT", font);

    const mlField = doc.getForm().createTextField("ml_4000");
    mlField.enableMultiline();
    mlField.addToPage(page, { x: 10, y: 60, width: 180, height: 36 });

    const widthSpy = vi.spyOn(font, "widthOfTextAtSize");
    try {
      widthSpy.mockClear();
      const mlRes = fitTextToWidget(mlField, longMultiline, font);
      const mlCalls = widthSpy.mock.calls.length;

      expect(mlRes.truncated).toBe(true);
      expect(mlRes.numericTruncation).toBe(false);
      expect(mlField.getText()?.endsWith("...")).toBe(true);
      expect(fitsInWidgetBox(mlField.getText() ?? "", font, 5, 178, 34, true)).toBe(true);
      expect(mlCalls).toBeLessThanOrEqual(4500);

      widthSpy.mockClear();
      const slRes = fitTextToWidget(mlField, longSpaceless, font);
      const slCalls = widthSpy.mock.calls.length;

      expect(slRes.truncated).toBe(true);
      expect(mlField.getText()?.endsWith("...")).toBe(true);
      expect(slCalls).toBeLessThanOrEqual(4500);

      widthSpy.mockClear();
      const uniRes = fitTextToWidget(mlField, longNonWinAnsi, font);
      const uniCalls = widthSpy.mock.calls.length;

      expect(uniRes.replacedUnsupported).toBe(true);
      expect(uniRes.truncated).toBe(true);
      expect(mlField.getText()?.startsWith("?? ")).toBe(true);
      expect(uniCalls).toBeLessThanOrEqual(4500);

      const singleField = doc.getForm().createTextField("single_4000");
      singleField.addToPage(page, { x: 10, y: 110, width: 180, height: 16 });
      widthSpy.mockClear();
      const singleRes = fitTextToWidget(singleField, longMultiline, font);
      const singleCalls = widthSpy.mock.calls.length;

      expect(singleRes.truncated).toBe(true);
      expect(singleField.getText()?.endsWith("...")).toBe(true);
      expect(font.widthOfTextAtSize(singleField.getText() ?? "", 5)).toBeLessThan(178);
      expect(singleCalls).toBeLessThanOrEqual(4500);

      widthSpy.mockClear();
      const wrappedSpaceless = wrapPdfTextLines(longSpaceless, font, 9, 240);
      const wrapSpacelessCalls = widthSpy.mock.calls.length;

      expect(wrappedSpaceless.length).toBeGreaterThan(20);
      for (const line of wrappedSpaceless) {
        expect(font.widthOfTextAtSize(line, 9)).toBeLessThanOrEqual(240 + 1e-6);
      }
      expect(wrapSpacelessCalls).toBeLessThanOrEqual(4500);

      widthSpy.mockClear();
      const wrappedProse = wrapPdfTextLines(longMultiline, font, 9, 240);
      const wrapProseCalls = widthSpy.mock.calls.length;

      expect(wrappedProse.length).toBeGreaterThan(20);
      for (const line of wrappedProse) {
        expect(font.widthOfTextAtSize(line, 9)).toBeLessThanOrEqual(240 + 1e-6);
      }
      expect(wrapProseCalls).toBeLessThanOrEqual(4500);

      widthSpy.mockClear();
      const truncated = truncatePdfTextToWidth(longMultiline, font, 9, 180);
      const truncateCalls = widthSpy.mock.calls.length;

      expect(truncated.endsWith("...")).toBe(true);
      expect(font.widthOfTextAtSize(truncated, 9)).toBeLessThanOrEqual(180 + 1e-6);
      expect(truncateCalls).toBeLessThanOrEqual(4500);
    } finally {
      widthSpy.mockRestore();
    }
  });

  it("preserves exact-width worksheet text and tries the minimum size for fractional defaults", async () => {
    const doc = await PDFDocument.create();
    const font = doc.embedStandardFont(StandardFonts.Helvetica);
    const width = font.widthOfTextAtSize("W", 9);
    expect(truncatePdfTextToWidth("W", font, 9, width)).toBe("W");
    const field = doc.getForm().createTextField("fractional");
    field.addToPage(doc.addPage(), { x: 10, y: 10, width: 50, height: 20, borderWidth: 0 });
    field.acroField.setDefaultAppearance("/Helv 5.25 Tf 0 g");
    const value = "W".repeat(10);
    expect(fitTextToWidget(field, value, font).truncated).toBe(false);
    expect(field.getText()).toBe(value);
  });

  it("blocks numeric truncation even when min-size pre-check fails", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 200]);
    const font = doc.embedStandardFont(StandardFonts.Helvetica);
    const numField = doc.getForm().createTextField("tiny_num");
    numField.addToPage(page, { x: 10, y: 10, width: 20, height: 14 });
    numField.acroField.setDefaultAppearance("/Helv 8 Tf 0 g");

    const res = fitTextToWidget(numField, "999,999,999.99", font);
    expect(res).toMatchObject({ truncated: false, numericTruncation: true, zeroSizeWidget: false });
    expect(numField.getText()).toBe("999,999,999.99");
  });
});
