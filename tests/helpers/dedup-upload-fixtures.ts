import { PDFDocument } from "pdf-lib";
import { expect } from "vitest";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import type { IngestDocument } from "../../src/pipeline/types.js";
import { makeXlsx } from "./excel-fixtures.js";
import { patchAwareContent } from "./native-patch-stub.js";

export const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

export interface IncomeRow {
  payer: string;
  account: string;
  cents: number;
}

export function consolidatedCsv(kind: "INT" | "DIV", rows: readonly IncomeRow[]): string {
  const amountHeader = kind === "INT" ? "Int Income" : "Ordinary Div";
  const lines = [`1099-${kind},Payer Name,Account Number,${amountHeader}`];
  for (const row of rows) lines.push(`1099-${kind},"${row.payer}","${row.account}",$${dollars(row.cents)}`);
  return lines.join("\n");
}

export function incomeXlsx(kind: "INT" | "DIV", amounts: number | readonly number[]): ReturnType<typeof makeXlsx> {
  const list = typeof amounts === "number" ? [amounts] : amounts;
  return makeXlsx(
    list.map((cents, index) => ({
      name: `1099-${kind}${index === 0 ? "" : ` ${index + 1}`}`,
      rows:
        kind === "INT"
          ? [["Form 1099-INT"], ["Box 1 Interest income", cents / 100]]
          : [
              ["Box", "Description", "Amount"],
              ["1a", "Total ordinary dividends", cents / 100],
            ],
    })),
  );
}

export const csvDoc = (filename: string, content: string): IngestDocument => ({ filename, mimeType: "text/csv", content });
export const xlsxDoc = (filename: string, content: ReturnType<typeof makeXlsx>): IngestDocument => ({
  filename,
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  content,
});

export async function ingestPdfWithStructured(pagePayload: object, structured: readonly IngestDocument[]) {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 600]);
  const bytes = await pdf.save();
  const fetchImpl: typeof fetch = async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    const content = patchAwareContent(body.messages[1].content[0].text, pagePayload);
    return Response.json({ choices: [{ message: { content } }], usage: { cost: 0.002 } });
  };
  const config = { apiKey: "stub", fetchImpl };
  const documents: IngestDocument[] = [
    { filename: "statement.pdf", mimeType: "application/pdf", content: bytes, uploadIndex: 0 },
    ...structured.map((doc, index) => ({ ...doc, uploadIndex: index + 1 })),
  ];
  const result = await ingestDocuments(documents, "dedup-upload", 2025, {
    decisionsConfig: config,
    extractorConfig: config,
    concurrency: 1,
  });
  expect(result.importWarnings.every((warning) => typeof warning.message === "string")).toBe(true);
  return result;
}
