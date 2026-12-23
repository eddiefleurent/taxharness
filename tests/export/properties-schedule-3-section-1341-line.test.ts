import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import { SUPPORTING_FORMS } from "../../src/export/federal/supporting-forms.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile-pdf.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

async function printedRowForField(taxYear: number, fieldName: string): Promise<string> {
  const data = new Uint8Array(readFileSync(resolve(`assets/forms/${taxYear}/f1040s3.pdf`)));
  const doc = await pdfjsLib.getDocument({ data }).promise;
  const page = await doc.getPage(1);
  const widget = (await page.getAnnotations()).find((a) => a.fieldName === fieldName);
  if (!widget) throw new Error(`missing widget ${fieldName}`);
  const bottom: number = widget.rect[1];
  const content = await page.getTextContent();
  return content.items
    .flatMap((item) => ("str" in item ? [item] : []))
    .filter((item) => item.transform[5] >= bottom - 2 && item.transform[5] <= bottom + 16)
    .map((item) => item.str)
    .join(" ")
    .replace(/\s+/g, " ");
}

describe("Schedule 3 Section 1341 credit prints on line 13b", () => {
  for (const taxYear of [2025, 2026] as const) {
    it.skipIf(!existsSync(resolve(`assets/forms/${taxYear}/f1040s3.pdf`)))(
      `writes the ${taxYear} credit beside the printed Section 1341 line and reconciles`,
      async () => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 3_500_000 }],
          irc1341Repayment: { repaidAmountCents: 2_000_000, priorYearTaxReductionCents: 712_300 },
        });
        const result = calculateReturn(input);
        const form = SUPPORTING_FORMS.f1040s3;
        const map = (taxYear === 2026 ? form.mapByYear?.[2026] : undefined) ?? form.map;
        const s3 = map(input, result);

        const rows = await Promise.all(
          Object.entries(s3.text)
            .filter(([, value]) => value === "7,123.00")
            .map(([field]) => printedRowForField(taxYear, field)),
        );
        expect(rows.filter((row) => row.includes("13b"))).toHaveLength(1);
        expect(rows.filter((row) => row.includes("13z") && !row.includes("Add lines"))).toEqual([]);

        const sheet = buildFilingTransferSheet(result);
        expect(sheet.find((row) => row.line === "Sch 3 L13b")?.amountCents).toBe(712_300);
        expect(() => reconcileOfficialPdfFields(input, result, { transferSheet: sheet, supportingForms: { f1040s3: s3 } })).not.toThrow();
      },
    );
  }
});
