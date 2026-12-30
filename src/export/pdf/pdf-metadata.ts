import { PDFDocument } from "pdf-lib";

function deterministicPdfDate(taxYear: number): Date {
  return new Date(Date.UTC(taxYear, 11, 31, 0, 0, 0));
}

export function stampDeterministicPdfMetadata(doc: PDFDocument, taxYear: number): void {
  const date = deterministicPdfDate(taxYear);
  doc.setCreationDate(date);
  doc.setModificationDate(date);
  if (!doc.getTitle()?.trim()) {
    doc.setTitle(`TaxHarness ${taxYear} Filing Packet`);
  }
}

export async function createDeterministicPdfDocument(
  taxYear: number,
  options?: Parameters<typeof PDFDocument.create>[0],
): Promise<PDFDocument> {
  const doc = await PDFDocument.create(options);
  stampDeterministicPdfMetadata(doc, taxYear);
  return doc;
}

export async function loadDeterministicPdfDocument(
  bytes: Parameters<typeof PDFDocument.load>[0],
  taxYear: number,
  options?: Parameters<typeof PDFDocument.load>[1],
): Promise<PDFDocument> {
  const doc = await PDFDocument.load(bytes, options);
  stampDeterministicPdfMetadata(doc, taxYear);
  return doc;
}
