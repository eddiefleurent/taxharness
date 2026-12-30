import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect } from "vitest";
import { applyFilerToPrefixedStatePacket } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { pdfTextPages } from "../../src/parsers/pdf-text-pages.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const REMINDER = "Spouse name and SSN (required on MFS Form 1040)";

const primary = {
  firstName: "Tess",
  lastName: "Example",
  ssn: "900-11-2222",
  streetAddress: "100 Sample Rd",
  city: "Boston",
  state: "MA",
  zip: "02108",
};

const letters = fc
  .array(fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz"), { minLength: 1, maxLength: 10 })
  .map((chars) => `Q${chars.join("")}`);

const spouse = fc.record({
  spouseFirstName: letters,
  spouseLastName: letters,
  spouseSsn: fc.integer({ min: 0, max: 999_999 }).map((n) => `900${String(n).padStart(6, "0")}`),
});

const returnInput = (filingStatus: string, state: string, wages: number) => ({
  taxYear: 2025,
  filingStatus,
  state,
  roundingMode: "wholeDollar",
  ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wages, box2FedWithheldCents: Math.floor(wages / 5) }],
});

async function withPacket<T>(
  input: Record<string, unknown>,
  filer: Record<string, unknown>,
  check: (result: { isError: boolean; text: string; dir: string }) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "mfs-spouse-pii-"));
  try {
    const response = await dispatchLocalFilingPacket({ input, filer, outputDir: dir });
    return await check({ isError: response.isError === true, text: String(response.content[0]?.text), dir });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function form1040(dir: string) {
  const form = (await PDFDocument.load(await readFile(join(dir, "01-federal-1040-packet.pdf")))).getForm();
  return (field: string) => form.getTextField(`f1040.topmostSubform[0].Page1[0].${field}`).getText() ?? "";
}

async function stateField(dir: string, code: string, field: string): Promise<string> {
  const form = (await PDFDocument.load(await readFile(join(dir, `02-state-${code}-packet.pdf`)))).getForm();
  return form.getTextField(field).getText() ?? "";
}

async function coverText(dir: string): Promise<string> {
  const task = getDocument({
    data: new Uint8Array(await readFile(join(dir, "00-cover-checklist.pdf"))),
    standardFontDataUrl: fileURLToPath(new URL("../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url)),
  });
  const pdf = await task.promise;
  try {
    const pages = await pdfTextPages(pdf);
    if (pages === null) throw new Error("Unexpected rotated page in cover checklist PDF");
    return pages
      .flat()
      .map((item) => item.str)
      .join(" ")
      .replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

describe("married filing separately spouse identity", () => {
  test("writes spouse SSN and MFS-line full name on the 1040 and leaves joint-only name boxes blank", async () => {
    await fc.assert(
      fc.asyncProperty(spouse, fc.integer({ min: 30_000, max: 150_000 }), async (identity, dollars) => {
        await withPacket(returnInput("mfs", "MA", dollars * 100), { ...primary, ...identity }, async ({ isError, text, dir }) => {
          expect(isError, text).toBe(false);
          expect(JSON.parse(text).handFillPiiFields).not.toContain(REMINDER);
          const field = await form1040(dir);
          expect(field("f1_19[0]").replace(/\D/g, "")).toBe(identity.spouseSsn);
          expect(field("Checkbox_ReadOrder[0].f1_28[0]")).toBe(`${identity.spouseFirstName} ${identity.spouseLastName}`);
          expect(field("f1_17[0]")).toBe("");
          expect(field("f1_18[0]")).toBe("");
          expect(field("f1_14[0]")).toBe(primary.firstName);
          expect(await stateField(dir, "MA", "ma_form1.Spouse's first name")).toBe(identity.spouseFirstName);
          expect(await stateField(dir, "MA", "ma_form1.spouse's last name")).toBe(identity.spouseLastName);
          expect((await stateField(dir, "MA", "ma_form1.spouse's social security number")).replace(/\D/g, "")).toBe(identity.spouseSsn);
          expect(JSON.parse(text).handFillPiiFields.some((entry: string) => /Hand-fill spouse name and SSN on/.test(entry))).toBe(false);
        });
      }),
      { numRuns: 4 },
    );
  }, 120_000);

  test("accepts MFS without spouse identity and asks for it to be hand-filled", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 30_000, max: 150_000 }), async (dollars) => {
        await withPacket(returnInput("mfs", "MA", dollars * 100), primary, async ({ isError, text, dir }) => {
          expect(isError, text).toBe(false);
          const fields = JSON.parse(text).handFillPiiFields as string[];
          expect(fields).toContain(REMINDER);
          expect(fields.some((entry) => /Hand-fill spouse name and SSN on Form 1 \(MA\)/.test(entry))).toBe(true);
          const field = await form1040(dir);
          expect(field("f1_19[0]")).toBe("");
          expect(field("Checkbox_ReadOrder[0].f1_28[0]")).toBe("");
          const cover = await coverText(dir);
          expect(cover).toContain(REMINDER);
          expect(cover).toMatch(/Hand-fill spouse name and SSN on Form 1 \(MA\)/);
        });
      }),
      { numRuns: 3 },
    );
  }, 120_000);

  test("still rejects spouse identity on single and head of household returns", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("single", "hoh"), spouse, async (status, identity) => {
        await withPacket(returnInput(status, "none", 6_000_000), { ...primary, ...identity }, async ({ isError, text }) => {
          expect(isError).toBe(true);
          expect(JSON.parse(text).error).toContain("spouse fields cannot be provided");
        });
      }),
      { numRuns: 8 },
    );
  }, 60_000);
});

describe("married filing separately state spouse identity", () => {
  test("uses MFS-specific state spouse fields and leaves joint-only name boxes blank", async () => {
    const identity = { spouseFirstName: "Sam", spouseLastName: "Example", spouseSsn: "900-33-4444" };
    await withPacket(returnInput("mfs", "OH", 6_000_000), { ...primary, ...identity }, async ({ isError, text, dir }) => {
      expect(isError, text).toBe(false);
      expect(JSON.parse(text).handFillPiiFields.some((entry: string) => /Hand-fill spouse name and SSN on/.test(entry))).toBe(false);
      expect(await stateField(dir, "OH", "oh_it1040.SP_SSN_SEP")).toBe("900334444");
      expect(await stateField(dir, "OH", "oh_it1040.SP_FN")).toBe("");
      expect(await stateField(dir, "OH", "oh_it1040.SP_LN")).toBe("");
      expect(await stateField(dir, "OH", "oh_it1040.SP_SSN")).toBe("");
    });
    await withPacket(returnInput("mfs", "MI", 6_000_000), { ...primary, ...identity }, async ({ isError, text, dir }) => {
      expect(isError, text).toBe(false);
      expect(JSON.parse(text).handFillPiiFields.some((entry: string) => /Hand-fill spouse name and SSN on/.test(entry))).toBe(false);
      expect(await stateField(dir, "MI", "mi_1040.SpSSN1")).toBe("900");
      expect(await stateField(dir, "MI", "mi_1040.SpSSN2")).toBe("33");
      expect(await stateField(dir, "MI", "mi_1040.SpSSN3")).toBe("4444");
      expect(await stateField(dir, "MI", "mi_1040.Line 7c Spouse Name")).toBe("Sam Example");
      expect(await stateField(dir, "MI", "mi_1040.Spouse's First Name")).toBe("");
      expect(await stateField(dir, "MI", "mi_1040.Spouse's Last Name")).toBe("");
    });
  }, 120_000);

  test("fills only the dedicated MFS spouse SSN box on Maryland Forms 502 and 505", async () => {
    const identity = { spouseFirstName: "Sam", spouseLastName: "Example", spouseSsn: "900-33-4444" };
    await withPacket(
      { ...returnInput("mfs", "MD", 6_000_000), mdCounty: "Montgomery" },
      { ...primary, ...identity },
      async ({ isError, text, dir }) => {
        expect(isError, text).toBe(false);
        expect(JSON.parse(text).handFillPiiFields.some((entry: string) => /Hand-fill spouse name and SSN on/.test(entry))).toBe(false);
        expect(await stateField(dir, "MD", "md_502.Enter Spouse's First Name")).toBe("Sam");
        expect(await stateField(dir, "MD", "md_502.Enter Spouse's last name")).toBe("Example");
        expect(await stateField(dir, "MD", "md_502.Enter spouse's social security number")).toBe("");
        expect(await stateField(dir, "MD", "md_502.Enter spouse's social security number if filing married separately")).toBe("900334444");
      },
    );
    const nonresident = {
      ...returnInput("mfs", "MD", 6_000_000),
      mdCounty: "Montgomery",
      partYearStates: [{ state: "MD", residency: "nonresident", apportionmentRatio: 0.5 }],
    };
    await withPacket(nonresident, { ...primary, ...identity }, async ({ isError, text, dir }) => {
      expect(isError, text).toBe(false);
      expect(JSON.parse(text).handFillPiiFields.some((entry: string) => /Hand-fill spouse name and SSN on/.test(entry))).toBe(false);
      expect(await stateField(dir, "MD", "md_505.Enter spouse's first name 1")).toBe("Sam");
      expect(await stateField(dir, "MD", "md_505.Enter spouse's last name 1")).toBe("Example");
      expect(await stateField(dir, "MD", "md_505.Text Box 4")).toBe("");
      expect(await stateField(dir, "MD", "md_505.Enter spouse's Social Security number ")).toBe("900334444");
    });
  }, 120_000);

  test("flags and lists state hand-fill when the state has no mapped MFS spouse fields", async () => {
    const identity = { spouseFirstName: "Sam", spouseLastName: "Example", spouseSsn: "900-33-4444" };
    await withPacket(returnInput("mfs", "AL", 6_000_000), { ...primary, ...identity }, async ({ isError, text, dir }) => {
      expect(isError, text).toBe(false);
      const fields = JSON.parse(text).handFillPiiFields as string[];
      expect(fields).toContain("Hand-fill spouse name and SSN on Alabama Form 40 (AL)");
      expect(await stateField(dir, "AL", "al_40.SPOUSEFIRSTNAME")).toBe("");
      expect(await stateField(dir, "AL", "al_40.SPOUSELASTNAME")).toBe("");
      expect(await stateField(dir, "AL", "al_40.SPSSN")).toBe("");
      const cover = await coverText(dir);
      expect(cover).toContain("Hand-fill spouse name and SSN on Alabama Form 40 (AL)");
    });
  }, 120_000);

  test("leaves joint-only MN M1X spouse fields blank on MFS returns in prefixed state packets", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const form = doc.getForm();
    for (const name of [
      "mn_m1x.Your First Name and Initial",
      "mn_m1x.Last Name",
      "mn_m1x.Your Social Security Number",
      "mn_m1x.If Joint Return Spouse First Name and Initial",
      "mn_m1x.Spouse Last Name",
      "mn_m1x.Spouse Social Security Number",
    ]) {
      form.createTextField(name).addToPage(page, { x: 10, y: 10, width: 100, height: 15 });
    }
    const parsedFiler = parseFiler({
      ...primary,
      state: "MN",
      zip: "55401",
      spouseFirstName: "Sam",
      spouseLastName: "Example",
      spouseSsn: "900-33-4444",
    });
    expect(parsedFiler.ok).toBe(true);
    if (!parsedFiler.ok || !parsedFiler.filer) return;
    const input = TaxReturnInputSchema.parse(returnInput("mfs", "MN", 6_000_000));
    const filled = await applyFilerToPrefixedStatePacket(await doc.save(), ["mn_m1x"], parsedFiler.filer, input);
    const outForm = (await PDFDocument.load(filled)).getForm();
    expect(outForm.getTextField("mn_m1x.Your First Name and Initial").getText()).toBe(primary.firstName);
    expect(outForm.getTextField("mn_m1x.Last Name").getText()).toBe(primary.lastName);
    expect(outForm.getTextField("mn_m1x.If Joint Return Spouse First Name and Initial").getText() ?? "").toBe("");
    expect(outForm.getTextField("mn_m1x.Spouse Last Name").getText() ?? "").toBe("");
    expect(outForm.getTextField("mn_m1x.Spouse Social Security Number").getText() ?? "").toBe("");
  });

  test("fills MD 502X spouse SSN and name on MFS returns in prefixed state packets", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    const form = doc.getForm();
    for (const name of [
      "md_502x.Text Field 5",
      "md_502x.Text Field 6",
      "md_502x.Text Field 7",
      "md_502x.Text Field 9",
      "md_502x.Text Field 10",
      "md_502x.Text Field 12",
    ]) {
      form.createTextField(name).addToPage(page, { x: 10, y: 10, width: 100, height: 15 });
    }
    const parsedFiler = parseFiler({
      ...primary,
      state: "MD",
      zip: "20850",
      spouseFirstName: "Sam",
      spouseLastName: "Example",
      spouseSsn: "900-33-4444",
    });
    expect(parsedFiler.ok).toBe(true);
    if (!parsedFiler.ok || !parsedFiler.filer) return;
    const input = TaxReturnInputSchema.parse({ ...returnInput("mfs", "MD", 6_000_000), mdCounty: "Montgomery" });
    const filled = await applyFilerToPrefixedStatePacket(await doc.save(), ["md_502x"], parsedFiler.filer, input);
    const outForm = (await PDFDocument.load(filled)).getForm();
    expect(outForm.getTextField("md_502x.Text Field 6").getText()).toBe("900-33-4444");
    expect(outForm.getTextField("md_502x.Text Field 10").getText()).toBe("Sam");
    expect(outForm.getTextField("md_502x.Text Field 12").getText()).toBe("Example");
  });
});
