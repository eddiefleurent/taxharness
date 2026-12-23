import { PDFDocument, PDFName } from "pdf-lib";
import { expect, it } from "vitest";
import { inspectPdfAcroForm } from "../../src/mcp/ingest/acroform.js";

it.each([false, true])("never attributes an unmatched radio value to a page, reversed=%s", async (reverse) => {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage(), doc.addPage()];
  const field = doc.getForm().createRadioGroup("selection");
  for (const [i, page] of (reverse ? pages.reverse() : pages).entries()) field.addOptionToPage(String(i), page);
  field.acroField.dict.set(PDFName.of("V"), PDFName.of("unknown"));
  const result = await inspectPdfAcroForm(await doc.save({ updateFieldAppearances: false }), 2, 200);
  if (result.kind !== "ok") throw new Error("Expected page summaries");
  for (const page of [1, 2]) expect(result.pages.get(page)).toEqual({ lines: [], visualReview: true });
});
