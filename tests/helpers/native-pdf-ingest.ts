import { PDFDocument } from "pdf-lib";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
export async function runPdf(pages: readonly { a: object; triage?: unknown }[]) {
  const pdf = await PDFDocument.create();
  for (const [i] of pages.entries()) pdf.addPage([400 + i, 600]);
  const result = await ingestDocuments(
    [
      { filename: "synthetic.pdf", mimeType: "application/pdf", content: await pdf.save(), uploadIndex: 0 },
      {
        filename: "sales.csv",
        mimeType: "text/csv",
        content: "Symbol,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis\nACME,1,2024-01-01,2025-03-01,5.00,4.00\n",
      },
    ],
    "synthetic",
    2025,
    { ownerHints: { spouseNames: ["Synthetic Employee"] }, transcriptions: new Map([[1, pages.map((p) => p.a)]]) },
  );
  return { result };
}
