import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { photoPage } from "../../src/ui/upload/photo-page.js";

describe("camera page handoff", () => {
  it("preserves JPEG bytes across portrait, square and landscape page sizes", async () => {
    for (const [width, height] of [
      [300, 600],
      [3200, 2400],
      [1480, 1480],
    ] as const) {
      const bytes = new Uint8Array([255, 216, ...new TextEncoder().encode("endstream\nendobj\nxref"), 0, 255, 217]);
      const page = photoPage(bytes, width, height);
      expect(page.type).toBe("application/pdf");
      const pdf = await PDFDocument.load(await page.arrayBuffer(), { throwOnInvalidObject: true });
      expect(pdf.getPageCount()).toBe(1);
      const first = pdf.getPage(0);
      expect(first.getWidth() / first.getHeight()).toBeCloseTo(width / height, 4);
      const img = first.node.Resources()?.lookup(PDFName.of("XObject"));
      expect(img?.toString()).toContain("/Photo");
      const images = pdf.context
        .enumerateIndirectObjects()
        .map(([, value]) => value)
        .filter(
          (value): value is PDFRawStream => value instanceof PDFRawStream && value.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"),
        );
      expect(images).toHaveLength(1);
      expect(images[0]?.getContents()).toEqual(bytes);
    }
  });
  it("rejects corrupt canvas data or out-of-bounds pages", () => {
    for (const n of [0, NaN, Infinity, -1, 1.5, 3201]) expect(() => photoPage(new Uint8Array([255, 216]), n, 12)).toThrow();
    expect(() => photoPage(new Uint8Array([1, 2]), 32, 32)).toThrow();
  });
});
