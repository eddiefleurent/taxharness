import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PDF } from "@libpdf/core";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { buildAcroFormKidsCyclePdf, buildAcroFormOversizedFieldsPdf } from "../helpers/pdf-hardening-fixtures.js";

const readPages = z.array(z.object({ pageNumber: z.number(), text: z.string(), classification: z.string(), complete: z.boolean() }));
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function fixture(lines: string[], password?: string) {
  const dir = mkdtempSync(join(tmpdir(), "mcp-pages-"));
  dirs.push(dir);
  const path = join(dir, "statement.pdf");
  const doc = await PDFDocument.create();
  for (const line of lines) {
    const page = doc.addPage();
    if (line) page.drawText(line, { x: 10, y: 750, size: 8 });
  }
  const bytes = await doc.save();
  if (password) {
    const protectedPdf = await PDF.load(bytes);
    protectedPdf.setProtection({ algorithm: "AES-256", userPassword: password, ownerPassword: crypto.randomUUID() });
    writeFileSync(path, await protectedPdf.save());
  } else writeFileSync(path, bytes);
  return { dir, path };
}

const ingest = "taxharness_ingest_files";
const submit = "taxharness_submit_extraction";
function stdio(name: string, calls: object[], password = "") {
  const input =
    calls.map((args, id) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } })).join("\n") +
    "\n";
  const run = spawnSync("bun", ["src/mcp/server.ts"], {
    input,
    encoding: "utf8",
    timeout: 20000,
    env: { ...process.env, TAXHARNESS_PDF_PASSWORD: password },
  });
  expect(run.status).toBe(0);
  if (password) expect((run.stdout + run.stderr).includes(password)).toBe(false);
  expect(run.stderr).not.toContain("Private");
  const answers = run.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .sort((a, b) => a.id - b.id);
  expect(answers).toHaveLength(calls.length);
  return answers.map((answer) => answer.result);
}

const triage = { mode: "triage" };
describe("local paginated PDF intake", () => {
  it("conserves 50 original pages and reconciles broker and digital sales once across ranges", { timeout: 60000 }, async () => {
    const lines = Array.from({ length: 50 }, (_, index) => {
      if (index === 49) return "This page intentionally left blank";
      if (index === 0) return "Private 1099-B 24 lots 240.24 basis 192.00";
      if (index === 25) return "Private 1099-DA 23 lots 230.23 basis 184.00";
      return `Private lot ${index + 1} proceeds 10.01 cost basis 8.00`;
    });
    const { path } = await fixture(lines);
    const paths = [path];
    const [plan] = stdio(ingest, [{ paths, pdfPages: triage }]);
    expect(JSON.stringify(plan)).not.toContain("Private");
    const { documentId, pageCount, pages } = plan.structuredContent;
    expect(pageCount).toBe(50);
    expect(pages[0].classification).toBe("1099-b");
    expect(pages[25].classification).toBe("1099-da");
    expect(pages[49].classification).toBe("possible_noise");
    const chunks = stdio(
      ingest,
      Array.from({ length: 10 }, (_, i) => ({ paths, pdfPages: { mode: "read", documentId, firstPage: i * 5 + 1, lastPage: i * 5 + 5 } })),
    );
    const all = chunks.flatMap((c) => readPages.parse(c.structuredContent.pages));
    expect(all.map((p) => p.pageNumber)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect(all.map((p) => p.text)).toEqual(lines);
    expect(all.every((p) => p.complete)).toBe(true);
    const documents = all.map(({ pageNumber, text }) => {
      const page = { documentId, pageNumber };
      if (text === lines[49]) return { ...page, pageKind: "noise" };
      const scope = {
        payerOrEmployerName: "Synthetic",
        term: "short",
        covered: false,
        ...(pageNumber < 26 ? { form8949Box: "B", source: "1099-b" } : { form8949Box: "H", source: "crypto" }),
      };
      if (pageNumber === 1 || pageNumber === 26) {
        const [, , count, , proceeds, , basis] = text.split(" ");
        return { ...page, form1099BSummaries: [{ ...scope, rowCount: Number(count), proceeds, basis }] };
      }
      const [, , description, , proceeds, , , basis] = text.split(" ");
      return { ...page, capitalLots: [{ ...scope, description, proceeds, basis }] };
    });
    if (!documents[0] || !("form1099BSummaries" in documents[0])) throw new Error("Expected a printed summary");
    const badSummary = { ...documents[0], form1099BSummaries: [{ ...documents[0].form1099BSummaries[0], proceeds: "240.25" }] };
    const [ok, bad, ...incomplete] = stdio(submit, [
      { documents },
      { documents: [badSummary, ...documents.slice(1)] },
      { documents: documents.slice(1) },
      { documents: [...documents, documents[1]] },
      { documents: [{ documentId, pageNumber: 1 }, ...documents.slice(1)] },
      { documents: [{ ...documents[0], sourcePath: path }, ...documents.slice(1)] },
    ]);
    expect(ok.structuredContent.needs_review).toEqual([]);
    const lots = z
      .array(z.object({ source: z.string(), proceedsCents: z.number(), costBasisCents: z.number() }))
      .parse(ok.structuredContent.draft.capitalLots);
    expect(lots).toHaveLength(47);
    expect(lots.filter((row) => row.source === "crypto")).toHaveLength(23);
    expect(lots.reduce((sum, row) => sum + row.proceedsCents, 0)).toBe(47047);
    expect(lots.reduce((sum, row) => sum + row.costBasisCents, 0)).toBe(37600);
    expect(bad.structuredContent.needs_review).toContainEqual(expect.objectContaining({ code: "box_total_mismatch" }));
    for (const failure of incomplete) {
      expect(failure.isError).toBe(true);
      expect(failure.structuredContent).toBeUndefined();
    }
  });

  it("stages a dense 21-page statement over real stdio and returns bounded result chunks", { timeout: 30000 }, async () => {
    const lines = Array.from({ length: 21 }, (_, i) =>
      i === 0
        ? "1099-B summary 400 lots, proceeds 4004.00 basis 3200.00"
        : Array.from({ length: 20 }, (_, j) => `Lot ${(i - 1) * 20 + j} proceeds 10.01 basis 8.00`).join("\n"),
    );
    const { path } = await fixture(lines);
    const [triaged] = stdio(ingest, [{ paths: [path], pdfPages: triage }]);
    const { documentId } = triaged.structuredContent;
    const proc = spawn("bun", ["src/mcp/server.ts"]);
    const messages = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
    const exchange = async (method: string, params: object) => {
      const frame = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
      expect(Buffer.byteLength(frame)).toBeLessThan(12300);
      proc.stdin.write(`${frame}\n`);
      const next = await messages.next();
      if (next.done) throw new Error("Unexpected server exit");
      expect(Buffer.byteLength(next.value)).toBeLessThan(12500);
      return JSON.parse(next.value).result;
    };
    const request = async (batch: object) => {
      const wire = await exchange("tools/call", { name: submit, arguments: { batch } });
      return { structuredContent: JSON.parse(wire.content[0].text), isError: wire.isError };
    };
    try {
      const initialized = await exchange("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "text-only-test", version: "1.0" },
      });
      expect(initialized.protocolVersion).toBe("2024-11-05");
      const {
        structuredContent: { token },
      } = await request({ action: "start", documentId, taxYear: 2025 });
      const append = (documents: object[]) => request({ action: "append", token, documents });
      const finish = () => request({ action: "finalize", token });
      expect((await finish()).isError).toBe(true);
      const scope = { source: "1099-b", payerOrEmployerName: "Synthetic", term: "short", covered: false, form8949Box: "B" };
      expect(
        (
          await append([
            { documentId, pageNumber: 1, form1099BSummaries: [{ ...scope, rowCount: 400, proceeds: "4004.00", basis: "3200.00" }] },
          ])
        ).structuredContent.pagesComplete,
      ).toBe(1);
      const read = stdio(
        ingest,
        Array.from({ length: 20 }, (_, i) => ({
          paths: [path],
          pdfPages: { mode: "read", documentId, firstPage: i + 2, lastPage: i + 2 },
        })),
      );
      for (const [index, r] of read.entries()) {
        const { pageNumber, text } = r.structuredContent.pages[0];
        expect(pageNumber).toBe(index + 2);
        const rows = z
          .string()
          .parse(text)
          .split("\n")
          .map((line) => {
            const [, description, , proceeds, , basis] = line.trim().split(" ");
            return { ...scope, description, proceeds, basis };
          });
        const page = { documentId, pageNumber };
        if (index === 0) {
          expect((await append([{ ...page, documentId: "different", capitalLots: rows }])).isError).toBe(true);
          if (!rows[0]) throw new Error("Missing first row");
          rows[1] = rows[0];
          expect((await append([{ ...page, fragmentIndex: 0, complete: false, formType: "1099-b", record: rows[0] }])).isError).toBe(true);
          expect((await append([{ ...page, formType: "1099-b", record: rows[0], capitalLots: [rows[0]] }])).isError).toBe(true);
          const first = [{ ...page, fragmentIndex: 0, complete: false, capitalLots: rows.slice(0, 10) }];
          const ack = await append(first);
          expect(ack.structuredContent.pagesComplete).toBe(1);
          expect(await append(first)).toEqual(ack);
          expect((await append([{ ...first[0], capitalLots: rows.slice(1, 11) }])).isError).toBe(true);
          expect((await append([{ ...page, fragmentIndex: 2, capitalLots: rows.slice(10) }])).isError).toBe(true);
          expect((await append([{ ...page, fragmentIndex: 1, formType: "1099-b", record: rows[10] }])).isError).toBe(true);
          const last = [{ ...page, fragmentIndex: 1, capitalLots: rows.slice(10) }];
          const completed = await append(last);
          expect(completed.structuredContent.pagesComplete).toBe(2);
          expect(await append(last)).toEqual(completed);
          expect(await append(first)).toEqual(ack);
          expect((await append([{ ...page, capitalLots: rows }])).isError).toBe(true);
        } else expect((await append([{ ...page, capitalLots: rows }])).structuredContent.pagesComplete).toBe(pageNumber);
      }
      expect((await finish()).structuredContent).toEqual({ appliedCount: 400, reviewCount: 0, warningCount: 0, resultOffset: 0 });
      expect((await finish()).isError).toBe(true);
      let offset: number | null = 0;
      let json = "";
      while (offset !== null) {
        const part: { json: string; nextOffset: number | null } = (await request({ action: "read", token, offset })).structuredContent;
        json += part.json;
        offset = part.nextOffset;
      }
      expect(json.length).toBeGreaterThan(12000);
      const output = JSON.parse(json);
      expect(output.documents.map((page: { pageNumber: number }) => page.pageNumber)).toEqual(Array.from({ length: 21 }, (_, i) => i + 1));
      expect(new Set(output.draft.capitalLots.map((lot: { description: string }) => lot.description)).size).toBe(399);
      expect(output.draft.capitalLots).toHaveLength(400);
      expect(output.draft.capitalLots.reduce((sum: number, lot: { proceedsCents: number }) => sum + lot.proceedsCents, 0)).toBe(400400);
      expect((await request({ action: "discard", token })).structuredContent).toEqual({ discarded: true });
      expect((await request({ action: "read", token, offset: 0 })).isError).toBe(true);
    } finally {
      proc.stdin.end();
      proc.kill();
    }
  });

  it("rejects empty prior Forms 1040 and wrong-year numbered page evidence", async () => {
    const { path } = await fixture(["1099-B", "Prior Form 1040"]);
    const [plan] = stdio(ingest, [{ paths: [path], pdfPages: triage }]);
    const { documentId } = plan.structuredContent;
    const sale = {
      documentId,
      pageNumber: 1,
      taxYear: 2025,
      capitalLots: [
        {
          source: "1099-b",
          term: "short",
          covered: false,
          proceeds: "10.01",
          basis: "8.00",
          form8949Box: "B",
          payerOrEmployerName: "Synthetic",
        },
      ],
    };
    const prior = { documentId, pageNumber: 2, taxYear: 2024, priorYearForm1040: { totalTax: "25.00" } };
    const [wrong, empty, correct] = stdio(submit, [
      { taxYear: 2026, documents: [sale, prior] },
      { documents: [sale, { ...prior, priorYearForm1040: {} }] },
      { documents: [sale, prior] },
    ]);
    expect(wrong.isError).toBe(true);
    expect(empty.isError).toBe(true);
    expect(correct.structuredContent.draft.taxYear).toBe(2025);
    expect(correct.structuredContent.draft.form2210.priorYearTaxCents).toBe(2500);
  });

  it("exposes only explicitly requested plaintext after local unlock and keeps scanned pages visible", { timeout: 60000 }, async () => {
    const password = crypto.randomUUID();
    const { path, dir } = await fixture(["Private one", "", "Private three"], password);
    const paths = [path];
    const request = { paths, pdfPages: triage };
    expect(stdio(ingest, [request], "incorrect")[0].isError).toBe(true);
    const [plan] = stdio(ingest, [request], password);
    expect(JSON.stringify(plan)).not.toContain("Private");
    const { documentId, pages } = plan.structuredContent;
    expect(pages[1].classification).toBe("visual_review");
    const range = { mode: "read", documentId, firstPage: 2, lastPage: 3 };
    const [part, ...errors] = stdio(
      ingest,
      [
        { paths, pdfPages: range },
        { paths, pdfPages: { ...range, password: "never" } },
        { paths, pdfPages: range, outputPath: join(dir, "draft.json") },
      ],
      password,
    );
    expect(JSON.stringify(part)).not.toContain("Private one");
    expect(part.structuredContent.pages.map((page: { text: string }) => page.text)).toEqual(["", "Private three"]);
    expect(errors.map((error) => error.isError)).toEqual([true, true]);
    expect(readdirSync(dir)).toEqual(["statement.pdf"]);
  });

  it("resumes dense text without gaps and rejects stale or invalid ranges", async () => {
    const dense = "A".repeat(12000) + "B".repeat(200);
    const { path } = await fixture([dense, "End"]);
    const call = (pdfPages: object) => dispatchLocalIngestFiles({ paths: [path], pdfPages });
    const documentId = (await call(triage)).structuredContent?.documentId;
    const range = { mode: "read", documentId, firstPage: 1, lastPage: 2 };
    const result = (await call(range)).structuredContent;
    expect(result?.nextRange).toEqual({ ...range, offset: 12000 });
    const next = (await call(z.looseObject({}).parse(result?.nextRange))).structuredContent;
    expect(next?.nextRange).toBeUndefined();
    const parts = [...readPages.parse(result?.pages), ...readPages.parse(next?.pages)];
    expect(parts.map((p) => p.text).join("")).toBe(`${dense}End`);
    for (const change of [
      { firstPage: 0 },
      { firstPage: 1.5 },
      { firstPage: 2, lastPage: 1 },
      { lastPage: 3 },
      { lastPage: 6 },
      { offset: 15000 },
    ]) {
      expect((await call({ ...range, ...change })).isError).toBe(true);
    }
    const replacement = await PDFDocument.create();
    replacement.addPage();
    replacement.addPage();
    writeFileSync(path, await replacement.save());
    expect((await call(range)).isError).toBe(true);
  });

  it("extracts populated Form 1099-INT AcroForm text fields in read mode without leaking them in triage", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-acroform-1099-"));
    dirs.push(dir);
    const path = join(dir, "1099-int.pdf");
    const doc = await PDFDocument.create();
    const page = doc.addPage([612, 792]);
    page.drawText("Form 1099-INT Interest Income", { x: 40, y: 740, size: 12 });
    page.drawText("Payer Name", { x: 40, y: 700, size: 10 });
    page.drawText("Box 1 Interest income", { x: 40, y: 660, size: 10 });
    page.drawText("Box 4 Federal income tax withheld", { x: 40, y: 620, size: 10 });
    const form = doc.getForm();
    const payer = form.createTextField("payer_name");
    payer.setText("First National Bank");
    payer.addToPage(page, { x: 200, y: 695, width: 220, height: 18 });
    const box1 = form.createTextField("box1_interest");
    box1.setText("1,234.56");
    box1.addToPage(page, { x: 200, y: 655, width: 120, height: 18 });
    const box4 = form.createTextField("box4_fed_withheld");
    box4.setText("100.00");
    box4.addToPage(page, { x: 200, y: 615, width: 120, height: 18 });
    writeFileSync(path, await doc.save({ updateFieldAppearances: false }));

    const call = (pdfPages: object) => dispatchLocalIngestFiles({ paths: [path], pdfPages });
    const triaged = await call(triage);
    expect(triaged.isError).toBeUndefined();
    const triageJson = JSON.stringify(triaged);
    expect(triageJson).not.toContain("First National Bank");
    expect(triageJson).not.toContain("1,234.56");
    expect(triageJson).not.toContain("100.00");
    expect(triageJson).not.toContain("payer_name");
    expect(triaged.structuredContent?.pages).toEqual([{ pageNumber: 1, classification: "other_1099" }]);

    const documentId = triaged.structuredContent?.documentId;
    const read = await call({ mode: "read", documentId, firstPage: 1, lastPage: 1 });
    expect(read.isError).toBeUndefined();
    const pages = readPages.parse(read.structuredContent?.pages);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.complete).toBe(true);
    expect(pages[0]?.classification).toBe("other_1099");
    expect(pages[0]?.text).toContain("Form 1099-INT Interest Income");
    expect(pages[0]?.text).toContain("payer_name: First National Bank");
    expect(pages[0]?.text).toContain("box1_interest: 1,234.56");
    expect(pages[0]?.text).toContain("box4_fed_withheld: 100.00");
    expect(pages[0]?.text.indexOf("payer_name:")).toBeLessThan(pages[0]?.text.indexOf("box1_interest:") ?? -1);
    expect(pages[0]?.text.indexOf("box1_interest:")).toBeLessThan(pages[0]?.text.indexOf("box4_fed_withheld:") ?? -1);
  });

  it("extracts checkboxes, radio groups, dropdowns per page and paginates dense AcroForm text deterministically", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-acroform-controls-"));
    dirs.push(dir);
    const path = join(dir, "controls.pdf");
    const doc = await PDFDocument.create();
    const page1 = doc.addPage([612, 792]);
    const page2 = doc.addPage([612, 792]);
    page1.drawText("Taxpayer Elections", { x: 40, y: 740, size: 12 });
    page2.drawText("Brokerage Statement", { x: 40, y: 740, size: 12 });
    const form = doc.getForm();

    const checkedBox = form.createCheckBox("fatca_filing");
    checkedBox.addToPage(page1, { x: 40, y: 700, width: 14, height: 14 });
    checkedBox.check();

    const customBox = form.createCheckBox("custom_status");
    customBox.addToPage(page1, { x: 40, y: 670, width: 14, height: 14 });
    customBox.acroField.dict.set(PDFName.of("V"), PDFName.of("Single"));
    customBox.acroField.getWidgets()[0]?.setAppearanceState(PDFName.of("Single"));

    const uncheckedBox = form.createCheckBox("foreign_account");
    uncheckedBox.addToPage(page1, { x: 40, y: 640, width: 14, height: 14 });

    const radio = form.createRadioGroup("filing_status");
    radio.addOptionToPage("MFJ", page1, { x: 40, y: 600, width: 14, height: 14 });
    radio.addOptionToPage("HOH", page1, { x: 120, y: 600, width: 14, height: 14 });
    radio.select("MFJ");

    const dropdown = form.createDropdown("state_code");
    dropdown.addOptions(["CA", "NY", "NC"]);
    dropdown.select("NC");
    dropdown.addToPage(page2, { x: 40, y: 700, width: 80, height: 18 });

    const formHint = form.createTextField("form_header");
    formHint.setText("Form 1099-B Consolidated");
    formHint.addToPage(page2, { x: 40, y: 660, width: 200, height: 18 });

    const notes1 = form.createTextField("notes_part_1");
    notes1.setText("X".repeat(3500));
    notes1.addToPage(page2, { x: 40, y: 620, width: 200, height: 18 });
    const notes2 = form.createTextField("notes_part_2");
    notes2.setText("Y".repeat(3500));
    notes2.addToPage(page2, { x: 40, y: 580, width: 200, height: 18 });
    const notes3 = form.createTextField("notes_part_3");
    notes3.setText("Z".repeat(3500));
    notes3.addToPage(page2, { x: 40, y: 540, width: 200, height: 18 });
    const notes4 = form.createTextField("notes_part_4");
    notes4.setText("W".repeat(2500));
    notes4.addToPage(page2, { x: 40, y: 500, width: 200, height: 18 });

    writeFileSync(path, await doc.save({ updateFieldAppearances: false }));

    const call = (pdfPages: object) => dispatchLocalIngestFiles({ paths: [path], pdfPages });
    const triaged = await call(triage);
    expect(triaged.isError).toBeUndefined();
    expect(JSON.stringify(triaged)).not.toContain("MFJ");
    expect(JSON.stringify(triaged)).not.toContain("Single");
    expect(triaged.structuredContent?.pages).toEqual([
      { pageNumber: 1, classification: "review" },
      { pageNumber: 2, classification: "1099-b" },
    ]);

    const documentId = triaged.structuredContent?.documentId;
    const first = (await call({ mode: "read", documentId, firstPage: 1, lastPage: 2 })).structuredContent;
    expect(first?.nextRange).not.toBeUndefined();
    const second = (await call(z.looseObject({}).parse(first?.nextRange))).structuredContent;
    expect(second?.nextRange).toBeUndefined();

    const firstPages = readPages.parse(first?.pages);
    const secondPages = readPages.parse(second?.pages);
    const page1Text = firstPages.find((p) => p.pageNumber === 1)?.text ?? "";
    const page2Text = [...firstPages, ...secondPages]
      .filter((p) => p.pageNumber === 2)
      .map((p) => p.text)
      .join("");

    expect(page1Text).toContain("fatca_filing: checked");
    expect(page1Text).toContain("custom_status: checked (Single)");
    expect(page1Text).toContain("filing_status: MFJ");
    expect(page1Text).not.toContain("foreign_account");
    expect(page1Text).not.toContain("state_code");

    expect(page2Text).toContain("state_code: NC");
    expect(page2Text).toContain("form_header: Form 1099-B Consolidated");
    expect(page2Text).toContain("X".repeat(3500));
    expect(page2Text).toContain("W".repeat(2500));
  });

  it("classifies XFA-only and undecodable widget pages as visual_review without leaking plaintext", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-acroform-xfa-"));
    dirs.push(dir);

    const xfaPath = join(dir, "xfa-only.pdf");
    const xfaDoc = await PDFDocument.create();
    const xfaPage = xfaDoc.addPage([612, 792]);
    xfaPage.drawText("Form 1099-INT Please wait for XFA viewer", { x: 40, y: 740, size: 12 });
    const xfaStream = xfaDoc.context.flateStream("<xdp:xdp><xfa:datasets><Secret>PrivateXFA</Secret></xfa:datasets></xdp:xdp>");
    const xfaStreamRef = xfaDoc.context.register(xfaStream);
    const xfaAcroForm = xfaDoc.context.obj({ Fields: [], XFA: xfaStreamRef });
    xfaDoc.catalog.set(PDFName.of("AcroForm"), xfaDoc.context.register(xfaAcroForm));
    writeFileSync(xfaPath, await xfaDoc.save());

    const xfaTriage = await dispatchLocalIngestFiles({ paths: [xfaPath], pdfPages: triage });
    expect(xfaTriage.isError).toBeUndefined();
    expect(JSON.stringify(xfaTriage)).not.toContain("PrivateXFA");
    expect(JSON.stringify(xfaTriage)).not.toContain("Please wait");
    expect(xfaTriage.structuredContent?.pages).toEqual([{ pageNumber: 1, classification: "visual_review" }]);

    const corruptPath = join(dir, "corrupt-widget.pdf");
    const corruptDoc = await PDFDocument.create();
    const cPage1 = corruptDoc.addPage([612, 792]);
    const cPage2 = corruptDoc.addPage([612, 792]);
    cPage1.drawText("Form 1099-INT Page 1", { x: 40, y: 740, size: 12 });
    cPage2.drawText("Form 1099-INT Page 2", { x: 40, y: 740, size: 12 });
    const cForm = corruptDoc.getForm();
    const badField = cForm.createTextField("broken_value");
    badField.addToPage(cPage1, { x: 40, y: 700, width: 120, height: 18 });
    badField.acroField.dict.set(PDFName.of("V"), PDFDict.withContext(corruptDoc.context));
    const goodField = cForm.createTextField("payer_name");
    goodField.setText("Good Bank");
    goodField.addToPage(cPage2, { x: 40, y: 700, width: 120, height: 18 });
    writeFileSync(corruptPath, await corruptDoc.save({ updateFieldAppearances: false }));

    const corruptTriage = await dispatchLocalIngestFiles({ paths: [corruptPath], pdfPages: triage });
    expect(corruptTriage.isError).toBeUndefined();
    expect(JSON.stringify(corruptTriage)).not.toContain("Good Bank");
    expect(corruptTriage.structuredContent?.pages).toEqual([
      { pageNumber: 1, classification: "visual_review" },
      { pageNumber: 2, classification: "other_1099" },
    ]);
  });

  it("fails safely on cyclic and oversized AcroForm trees without returning blank labels as complete", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-acroform-adversarial-"));
    dirs.push(dir);
    const cases = [
      { name: "cyclic.pdf", bytes: buildAcroFormKidsCyclePdf() },
      { name: "oversized.pdf", bytes: buildAcroFormOversizedFieldsPdf(10_001) },
    ];
    for (const item of cases) {
      const path = join(dir, item.name);
      writeFileSync(path, item.bytes);
      const triaged = await dispatchLocalIngestFiles({ paths: [path], pdfPages: triage });
      expect(triaged.isError).toBeUndefined();
      expect(triaged.structuredContent?.pages).toEqual([{ pageNumber: 1, classification: "visual_review" }]);
      const documentId = triaged.structuredContent?.documentId;
      const read = await dispatchLocalIngestFiles({ paths: [path], pdfPages: { mode: "read", documentId, firstPage: 1, lastPage: 1 } });
      expect(read.isError).toBe(true);
      expect(read.structuredContent).toBeUndefined();
    }
  });
});
