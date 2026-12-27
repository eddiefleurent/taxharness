import { PDFDict, type PDFDocument, PDFName, PDFRef } from "pdf-lib";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  computeQuarterlyEstimatedTax,
  FORM_1040ES_VOUCHER_FIELDS,
  mapForm1040ESFields,
  type QuarterlyEstimatedTax,
  type QuarterlyEstimatedTaxOptions,
} from "../federal/f1040es-fields.js";
import { form1040VBalanceDueCents, mapForm1040VFields, type PaymentVoucherFiler } from "../federal/f1040v-fields.js";
import { type Form4868Amounts, form4868Amounts, mapForm4868Fields } from "../federal/f4868-fields.js";
import type { FormFieldValues } from "../field-format.js";
import { reconcilePaymentVoucherFields } from "../reconcile/runtime-reconcile-vouchers.js";
import { appendDocumentPages, fillTemplateDocument, type PdfFillDiagnostic, UNYIELDING_PDF_SAVE } from "./pdf-merge.js";
import { createDeterministicPdfDocument } from "./pdf-metadata.js";
import { flattenDocumentForm } from "./pdf-visual-flatten.js";

export interface PaymentVoucherTemplates {
  f1040v?: Uint8Array;
  f4868?: Uint8Array;
  f1040es?: Uint8Array;
}

interface PaymentVoucherOptions extends QuarterlyEstimatedTaxOptions {
  filer?: PaymentVoucherFiler;
  flatten?: boolean;
  strict?: boolean;
  amountPayingCents?: number;
  includeForm1040V?: boolean;
  includeForm4868?: boolean;
  includeForm1040ES?: boolean;
  letIrsCalculatePenalty?: boolean;
}

export type PaymentVoucherFormKey = "f1040v" | "f4868" | "f1040es";

interface FilledPaymentVoucher {
  key: PaymentVoucherFormKey;
  pdf: Uint8Array;
  fieldCount: number;
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
}

interface PaymentVouchersPacket {
  forms: Partial<Record<PaymentVoucherFormKey, Uint8Array>>;
  generatedForms: PaymentVoucherFormKey[];
  fieldCounts: Partial<Record<PaymentVoucherFormKey, number>>;
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  balanceDueCents: number;
  form4868: Form4868Amounts;
  quarterlyEstimatedTax: QuarterlyEstimatedTax;
  totalEstimatedTaxCents: number;
  quarterlyAmountsCents: readonly [number, number, number, number];
  dueDates: readonly [string, string, string, string];
  safeHarbor: QuarterlyEstimatedTax["safeHarbor"];
}

function pageIndicesForFields(doc: PDFDocument, fieldNames: readonly string[]): number[] {
  const wanted = new Set(fieldNames);
  const byRef = new Map(
    doc
      .getForm()
      .getFields()
      .map((field) => [field.ref.toString(), field.getName()]),
  );
  const found = new Set<number>();
  doc.getPages().forEach((page, pageIndex) => {
    const annots = page.node.Annots();
    if (!annots) return;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (!(ref instanceof PDFRef)) continue;
      let dict = doc.context.lookup(ref);
      let rootRef: PDFRef = ref;
      while (dict instanceof PDFDict && dict.has(PDFName.of("Parent"))) {
        const parent = dict.get(PDFName.of("Parent"));
        if (!(parent instanceof PDFRef)) break;
        rootRef = parent;
        dict = doc.context.lookup(parent);
      }
      const name = byRef.get(rootRef.toString()) ?? byRef.get(ref.toString());
      if (name && wanted.has(name)) found.add(pageIndex);
    }
  });
  return [...found].sort((a, b) => a - b);
}

async function fillVoucherPages(
  template: Uint8Array,
  label: string,
  values: FormFieldValues,
  pageFieldNames: readonly string[],
  options: PaymentVoucherOptions,
  taxYear: number,
): Promise<{ pdf: Uint8Array; fieldCount: number; warnings: string[]; diagnostics: PdfFillDiagnostic[]; readback: FormFieldValues }> {
  const filled = await fillTemplateDocument(template, label, values, false, options.strict ?? false, undefined, taxYear);
  const pageIndices = pageIndicesForFields(filled.doc, pageFieldNames);
  if (options.flatten) flattenDocumentForm(filled.doc);
  if (pageIndices.length === 0 || pageIndices.length === filled.doc.getPageCount()) {
    return {
      pdf: await filled.doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }),
      fieldCount: filled.appliedCount,
      warnings: filled.warnings,
      diagnostics: filled.diagnostics,
      readback: filled.readback,
    };
  }
  const extracted = await createDeterministicPdfDocument(taxYear);
  await appendDocumentPages(extracted, filled.doc, pageIndices, { flatten: options.flatten ?? false });
  return {
    pdf: await extracted.save(UNYIELDING_PDF_SAVE),
    fieldCount: filled.appliedCount,
    warnings: filled.warnings,
    diagnostics: filled.diagnostics,
    readback: filled.readback,
  };
}

export async function fillForm1040VPdf(
  result: TaxCalculationResult,
  template: Uint8Array,
  filer?: PaymentVoucherFiler,
  options: PaymentVoucherOptions = {},
): Promise<FilledPaymentVoucher | null> {
  const values = mapForm1040VFields(result, filer ?? options.filer, options.letIrsCalculatePenalty);
  if (!values) return null;
  const { readback, ...filled } = await fillVoucherPages(
    template,
    "Form 1040-V",
    values,
    Object.keys(values.text),
    options,
    options.taxYear ?? result.federal.taxYear,
  );
  if (options.strict) reconcilePaymentVoucherFields("f1040v", result, readback, options);
  return { key: "f1040v", ...filled };
}

export async function fillForm4868Pdf(
  result: TaxCalculationResult,
  template: Uint8Array,
  filer?: PaymentVoucherFiler,
  options: PaymentVoucherOptions = {},
): Promise<FilledPaymentVoucher> {
  const values = mapForm4868Fields(result, filer ?? options.filer, { amountPayingCents: options.amountPayingCents });
  const { readback, ...filled } = await fillVoucherPages(
    template,
    "Form 4868",
    values,
    Object.keys(values.text),
    options,
    options.taxYear ?? result.federal.taxYear,
  );
  if (options.strict) reconcilePaymentVoucherFields("f4868", result, readback, options);
  return { key: "f4868", ...filled };
}

export async function fillForm1040ESPdf(
  result: TaxCalculationResult,
  template: Uint8Array,
  filer?: PaymentVoucherFiler,
  options: PaymentVoucherOptions = {},
): Promise<FilledPaymentVoucher | null> {
  const values = mapForm1040ESFields(result, filer ?? options.filer, options);
  if (!values) return null;
  const amountFields = FORM_1040ES_VOUCHER_FIELDS.map((fields) => fields.amount);
  const { readback, ...filled } = await fillVoucherPages(
    template,
    "Form 1040-ES",
    values,
    amountFields,
    options,
    options.taxYear ?? result.federal.taxYear,
  );
  if (options.strict) reconcilePaymentVoucherFields("f1040es", result, readback, options);
  return { key: "f1040es", ...filled };
}

export async function buildPaymentVouchersPacket(
  input: TaxReturnInputDraft | undefined,
  result: TaxCalculationResult,
  templates: PaymentVoucherTemplates,
  options: PaymentVoucherOptions = {},
): Promise<PaymentVouchersPacket> {
  const quarterlyOptions: QuarterlyEstimatedTaxOptions = { ...options, ...(input ? { taxYear: options.taxYear ?? input.taxYear } : {}) };
  const quarterlyEstimatedTax = computeQuarterlyEstimatedTax(result, quarterlyOptions);
  const letIrsCalculatePenalty = options.letIrsCalculatePenalty ?? input?.form2210?.letIrsCalculatePenalty;
  const balanceDueCents = form1040VBalanceDueCents(result, letIrsCalculatePenalty);
  const amounts4868 = form4868Amounts(result, { amountPayingCents: options.amountPayingCents });
  const packet: PaymentVouchersPacket = {
    forms: {},
    generatedForms: [],
    fieldCounts: {},
    warnings: [],
    diagnostics: [],
    balanceDueCents,
    form4868: amounts4868,
    quarterlyEstimatedTax,
    totalEstimatedTaxCents: quarterlyEstimatedTax.totalEstimatedTaxCents,
    quarterlyAmountsCents: quarterlyEstimatedTax.quarterlyAmountsCents,
    dueDates: quarterlyEstimatedTax.dueDates,
    safeHarbor: quarterlyEstimatedTax.safeHarbor,
  };
  const attach = (filled: FilledPaymentVoucher) => {
    packet.forms[filled.key] = filled.pdf;
    packet.generatedForms.push(filled.key);
    packet.fieldCounts[filled.key] = filled.fieldCount;
    packet.warnings.push(...filled.warnings);
    packet.diagnostics.push(...filled.diagnostics);
  };
  if (options.includeForm1040V !== false && balanceDueCents > 0) {
    if (templates.f1040v) {
      const filled = await fillForm1040VPdf(result, templates.f1040v, options.filer, { ...options, letIrsCalculatePenalty });
      if (filled) attach(filled);
    } else packet.warnings.push("Form 1040-V template not provided; skipped.");
  }
  if (options.includeForm4868 !== false) {
    if (templates.f4868) attach(await fillForm4868Pdf(result, templates.f4868, options.filer, options));
    else packet.warnings.push("Form 4868 template not provided; skipped.");
  }
  if (options.includeForm1040ES !== false && quarterlyEstimatedTax.thresholdMet) {
    if (templates.f1040es) {
      const filled = await fillForm1040ESPdf(result, templates.f1040es, options.filer, quarterlyOptions);
      if (filled) attach(filled);
    } else packet.warnings.push("Form 1040-ES template not provided; skipped.");
  }
  return packet;
}
