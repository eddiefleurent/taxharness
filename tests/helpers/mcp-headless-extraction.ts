import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import type { HeadlessClient } from "./mcp-headless-client.js";

const pageText = [
  "1099-B 2025: two lots; total proceeds 112.12; total basis 65.05",
  "Synthetic Alpha: sale proceeds 101.01; cost basis 60.03",
  "Synthetic Beta: sale proceeds 11.11; cost basis 5.02",
];
const scope = { payerOrEmployerName: "Synthetic Broker", term: "short", covered: false, form8949Box: "B", source: "1099-b" };
const ingest = "taxharness_ingest_files";
const submit = "taxharness_submit_extraction";
const ReadPages = z.array(z.object({ pageNumber: z.number().int(), text: z.string(), complete: z.boolean() }));
const Findings = z.array(z.object({ code: z.string() }));

export async function extractionCrossfoot(client: HeadlessClient, dir: string): Promise<void> {
  const path = join(dir, "synthetic-broker.pdf");
  const pdf = await PDFDocument.create();
  for (const text of pageText) pdf.addPage().drawText(text, { x: 12, y: 720, size: 9 });
  await writeFile(path, await pdf.save(), { flag: "wx", mode: 0o600 });
  const triage = await client.call(ingest, { paths: [path], pdfPages: { mode: "triage" } });
  assert.equal(triage.pageCount, pageText.length);
  const documentId = z.string().min(1).parse(triage.documentId);
  const read = await client.call(ingest, { paths: [path], pdfPages: { mode: "read", documentId, firstPage: 1, lastPage: 3 } });
  assert.deepEqual(
    ReadPages.parse(read.pages),
    pageText.map((text, i) => ({ text, pageNumber: i + 1, complete: true })),
  );

  const summary = (proceeds: string) => ({
    documentId,
    pageNumber: 1,
    form1099BSummaries: [{ ...scope, rowCount: 2, proceeds, basis: "65.05" }],
  });
  const details = [
    { documentId, pageNumber: 2, capitalLots: [{ ...scope, description: "Synthetic Alpha", proceeds: "101.01", basis: "60.03" }] },
    { documentId, pageNumber: 3, capitalLots: [{ ...scope, description: "Synthetic Beta", proceeds: "11.11", basis: "5.02" }] },
  ];
  const base = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" };
  const incomplete = await client.error(submit, { draft: base, documents: details });
  assert.match(z.string().parse(incomplete.error), /Incomplete PDF/);
  const mismatch = await client.call(submit, { draft: base, documents: [summary("113.12"), ...details] });
  assert.ok(Findings.parse(mismatch.needs_review).some((finding) => finding.code === "box_total_mismatch"));
  const documents = [summary("112.12"), ...details];
  const accepted = await client.call(submit, { draft: base, documents });
  assert.deepEqual(accepted.needs_review, []);
  const parsed = TaxReturnInputSchema.parse(accepted.draft);
  assert.equal(parsed.capitalLots.length, 2);
  assert.deepEqual(
    parsed.capitalLots.map((lot) => [lot.description, lot.proceedsCents, lot.costBasisCents]),
    [
      ["Synthetic Alpha", 10_101, 6_003],
      ["Synthetic Beta", 1_111, 502],
    ],
  );
  assert.equal(sumSafeCents(parsed.capitalLots.map((lot) => lot.proceedsCents)), 11_212);
  assert.equal(sumSafeCents(parsed.capitalLots.map((lot) => lot.costBasisCents)), 6_505);
  const duplicate = await client.call(submit, { draft: parsed, documents });
  assert.deepEqual(duplicate.draft, parsed);
  assert.equal(duplicate.appliedCount, 0);
  assert.equal(duplicate.deduplicatedCount, 2);
}
