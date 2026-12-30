import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { PDFCheckBox, PDFDocument, PDFDropdown, PDFRadioGroup, PDFTextField } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, describe, expect } from "vitest";
import { form8949RowFields } from "../../src/export/federal/f8949-fields.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { pdfTextPages } from "../../src/parsers/pdf-text-pages.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const FILER = {
  firstName: "Alex",
  lastName: "Sample",
  ssn: "400-00-1234",
  streetAddress: "1 Example St",
  city: "Raleigh",
  state: "NC",
  zip: "27601",
};

const BASE_INPUT = {
  taxYear: 2025,
  filingStatus: "single" as const,
  state: "none" as const,
  roundingMode: "wholeDollar" as const,
  federalDependentCredits: { primaryTin: "work_ssn" as const, specialSituations: false, dependents: [] },
  w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 8_500_000, box2FedWithheldCents: 900_000 }],
  form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
};

const LOT_TAG = fc.stringMatching(/^[A-Z]{2}$/);

const LOTS = fc.array(
  fc.record({
    tag: LOT_TAG,
    term: fc.constantFrom("short" as const, "long" as const),
    covered: fc.boolean(),
    proceedsCents: fc.integer({ min: 0, max: 50_000_000 }),
    costBasisCents: fc.integer({ min: 0, max: 50_000_000 }),
  }),
  { minLength: 1, maxLength: 12 },
);

function buildLots(
  specs: ReadonlyArray<{ tag: string; term: "short" | "long"; covered: boolean; proceedsCents: number; costBasisCents: number }>,
) {
  return specs.map((spec, index) => ({
    id: `lot-${index + 1}`,
    source: "1099-b" as const,
    broker: "Broker",
    description: `LOT${index + 1}${spec.tag}`,
    term: spec.term,
    covered: spec.covered,
    proceedsCents: spec.proceedsCents,
    costBasisCents: spec.costBasisCents,
  }));
}

function snapshot(doc: PDFDocument): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const field of doc.getForm().getFields()) {
    if (field instanceof PDFTextField) fields[field.getName()] = `text:${field.getText() ?? ""}`;
    else if (field instanceof PDFCheckBox) fields[field.getName()] = `check:${field.isChecked()}`;
    else if (field instanceof PDFDropdown) fields[field.getName()] = `dropdown:${field.getSelected().join(",")}`;
    else if (field instanceof PDFRadioGroup) fields[field.getName()] = `radio:${field.getSelected() ?? ""}`;
    else fields[field.getName()] = "other";
  }
  return fields;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const task = getDocument({
    data: bytes,
    standardFontDataUrl: fileURLToPath(new URL("../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url)),
  });
  const pdf = await task.promise;
  try {
    const pages = await pdfTextPages(pdf);
    if (pages === null) throw new Error("Unexpected rotated page in Form 8949 PDF");
    return pages.map((items) => normalize(items.map((item) => item.str).join(" ")));
  } finally {
    await task.destroy();
  }
}

async function exportPacket(input: unknown, flatten: boolean, withFiler: boolean) {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-8949-reuse-"));
  tempDirs.push(outputDir);
  const args: Record<string, unknown> = { input, outputDir, flatten };
  if (withFiler) args.filer = FILER;
  const res = await dispatchLocalFilingPacket(args);
  const payload = JSON.parse(String(res.content[0]?.text ?? "{}")) as { error?: string };
  if (res.isError) throw new Error(payload.error ?? "Packet export failed");
  const federalBytes = new Uint8Array(readFileSync(join(outputDir, "01-federal-1040-packet.pdf")));
  const form8949Bytes = new Uint8Array(readFileSync(join(outputDir, "03-form-8949-freetaxusa.pdf")));
  return { federalBytes, form8949Bytes };
}

const FORM_8949_FIELD = /^f8949(?:_\d+)?\./;
const IDENTITY_NAME_FIELD = /^f8949(?:_\d+)?\.topmostSubform\[0\]\.(?:Page1\[0\]\.f1_01\[0\]|Page2\[0\]\.f2_01\[0\])$/;
const IDENTITY_SSN_FIELD = /^f8949(?:_\d+)?\.topmostSubform\[0\]\.(?:Page1\[0\]\.f1_02\[0\]|Page2\[0\]\.f2_02\[0\])$/;

function normalizeStandaloneFields(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(fields).map(([name, value]) => [FORM_8949_FIELD.test(name) ? name : `f8949.${name}`, value]));
}

describe("filing packet Form 8949 reuse", () => {
  for (const withFiler of [false, true]) {
    test(`matches standalone Form 8949 fields and checkboxes ${withFiler ? "with" : "without"} filer`, async () => {
      await fc.assert(
        fc.asyncProperty(LOTS, async (specs) => {
          const lots = buildLots(specs);
          const input = { ...BASE_INPUT, capitalLots: lots };
          const { federalBytes, form8949Bytes } = await exportPacket(input, false, withFiler);
          const federal = await PDFDocument.load(federalBytes, { ignoreEncryption: true });
          const standalone = await PDFDocument.load(form8949Bytes, { ignoreEncryption: true });
          const standaloneFields = normalizeStandaloneFields(snapshot(standalone));
          const federalFields = Object.fromEntries(Object.entries(snapshot(federal)).filter(([name]) => FORM_8949_FIELD.test(name)));
          expect(Object.keys(standaloneFields).length).toBeGreaterThan(0);
          expect(federalFields).toEqual(standaloneFields);

          const nameFields = Object.keys(standaloneFields).filter((name) => IDENTITY_NAME_FIELD.test(name));
          const ssnFields = Object.keys(standaloneFields).filter((name) => IDENTITY_SSN_FIELD.test(name));
          expect(nameFields.length).toBeGreaterThan(0);
          expect(ssnFields.length).toBe(nameFields.length);
          for (const field of nameFields) {
            expect(standaloneFields[field]).toBe(withFiler ? "text:Alex Sample" : "text:");
          }
          for (const field of ssnFields) {
            expect(standaloneFields[field]).toBe(withFiler ? "text:400-00-1234" : "text:");
          }
        }),
        { numRuns: 2 },
      );
    });

    test(`matches standalone flattened Form 8949 pages ${withFiler ? "with" : "without"} filer`, async () => {
      await fc.assert(
        fc.asyncProperty(LOTS, async (specs) => {
          const lots = buildLots(specs);
          const input = { ...BASE_INPUT, capitalLots: lots };
          const { federalBytes, form8949Bytes } = await exportPacket(input, true, withFiler);
          const federal = await PDFDocument.load(federalBytes, { ignoreEncryption: true });
          const standalone = await PDFDocument.load(form8949Bytes, { ignoreEncryption: true });
          expect(federal.getForm().getFields()).toHaveLength(0);
          expect(standalone.getForm().getFields()).toHaveLength(0);

          const federalPages = await pageTexts(federalBytes);
          const standalonePages = await pageTexts(form8949Bytes);
          expect(standalonePages.length).toBeGreaterThan(0);
          const federalText = federalPages.join("\n");
          const standaloneText = standalonePages.join("\n");
          for (const page of standalonePages) {
            if (page.length > 0) expect(federalText).toContain(page);
          }
          for (const lot of lots) expect(standaloneText).toContain(lot.description);
          if (withFiler) {
            expect(standaloneText).toContain("Alex Sample");
            expect(standaloneText).toContain("400-00-1234");
          }
        }),
        { numRuns: 2 },
      );
    });
  }

  test("writes standalone Form 8949 when a taxable home sale is the only capital transaction", async () => {
    const outputDir = mkdtempSync(join(tmpdir(), "taxharness-8949-home-sale-"));
    tempDirs.push(outputDir);
    const input = {
      ...BASE_INPUT,
      homeSale: { salePriceCents: 68_000_000, adjustedBasisCents: 36_000_000, ownershipMonths: 36, useMonths: 36 },
    };
    const res = await dispatchLocalFilingPacket({ input, outputDir });
    const payload = JSON.parse(String(res.content[0]?.text ?? "{}")) as { error?: string };
    if (res.isError) throw new Error(payload.error ?? "Packet export failed");
    const standalone = await PDFDocument.load(new Uint8Array(readFileSync(join(outputDir, "03-form-8949-freetaxusa.pdf"))), {
      ignoreEncryption: true,
    });
    const row = form8949RowFields(2, 0);
    const form = standalone.getForm();
    expect(form.getTextField(`f8949.${row.description}`).getText()).toBe("Sale of main home (Sec. 121)");
    expect(form.getTextField(`f8949.${row.dateSold}`).getText() ?? "").toBe("");
    expect(form.getTextField(`f8949.${row.dateSold}`).getText() ?? "").not.toBe("12/31/2025");
  });

  test("does not stamp standalone Form 8949 when federal packet has a manual step", async () => {
    const input = {
      ...BASE_INPUT,
      capitalLots: buildLots([{ tag: "AB", term: "long", covered: true, proceedsCents: 5_000_000, costBasisCents: 3_000_000 }]),
      federalDependentCredits: {
        ...BASE_INPUT.federalDependentCredits,
        dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
      },
    };
    const { federalBytes, form8949Bytes } = await exportPacket(input, false, true);
    const federalText = (await pageTexts(federalBytes)).join("\n");
    const form8949Text = (await pageTexts(form8949Bytes)).join("\n");
    expect(federalText).toContain("MANUAL COMPLETION REQUIRED");
    expect(form8949Text).not.toContain("MANUAL COMPLETION REQUIRED");
  });
});
