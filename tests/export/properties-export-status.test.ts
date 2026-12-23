import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { decodePDFRawStream, ParseSpeeds, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { dedupeExtractedRecords } from "../../src/pipeline/dedupe.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { Form1099MiscSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateSocialSecurityBenefits } from "../../src/tax/core/social-security.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const templatePath = resolve("assets/forms/2025/f1040.pdf");
const pageOne = "topmostSubform[0].Page1[0]";
const filingStatuses = [
  { status: "single", label: "Single", field: `${pageOne}.Checkbox_ReadOrder[0].c1_8[0]` },
  { status: "mfj", label: "Married filing jointly", field: `${pageOne}.Checkbox_ReadOrder[0].c1_8[1]` },
  { status: "mfs", label: "Married filing separately", field: `${pageOne}.Checkbox_ReadOrder[0].c1_8[2]` },
  { status: "hoh", label: "Head of household", field: `${pageOne}.c1_8[0]` },
] as const;
const states = ["none", "NC", "CA", "NY", "NJ", "VA", "MD", "FL", "GA"] as const;

describe.each(filingStatuses)("Export for $status", ({ status, label, field }) => {
  it.skipIf(!existsSync(templatePath))("checks exactly one filing status on the official 2025 Form 1040", async () => {
    const input = { taxYear: 2025 as const, filingStatus: status, state: "none" as const };
    const templates = { f1040: readFileSync(templatePath) };
    const result = calculateReturn(input);
    const filled = await fillOfficialIrsForms(input, result, templates);

    expect(filled.warnings).toEqual([
      "Schedule B template not provided; skipped.",
      "Schedule D template not provided; skipped.",
      "Form 8949 template not provided; skipped.",
    ]);
    const form = (await PDFDocument.load(filled.forms.f1040!, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    const statusFields = [...filingStatuses.map((entry) => entry.field), `${pageOne}.c1_8[1]`];
    expect(statusFields.filter((name) => form.getCheckBox(name).isChecked())).toEqual([field]);
  });

  it.each(states)("labels the transfer sheet and PDF for state %s", async (state) => {
    const result = calculateReturn({ taxYear: 2025, filingStatus: status, state });
    const lines = buildFilingTransferSheet(result);
    expect(lines.find((line) => line.form === "Form 1040" && line.line === "12e")?.label).toBe(`Standard deduction (${label})`);
    const ncLines = lines.filter((line) => line.form === "NC D-400");
    if (result.state.code === "NC") {
      expect(ncLines).toHaveLength(9);
      expect(ncLines.find((line) => line.line === "11")).toEqual({
        form: "NC D-400",
        line: "11",
        label: `NC standard deduction (${label})`,
        amountCents: result.state.lines.find((line) => line.line === "11")?.amountCents,
      });
    } else {
      expect(ncLines).toEqual([]);
    }

    const pdf = await PDFDocument.load((await generateValidatedFilingPacket(result)).pdf, { parseSpeed: ParseSpeeds.Fastest });
    expect(pdf.getPageCount()).toBeGreaterThan(1);
    const contents = pdf.getPage(1).node.lookup(PDFName.of("Contents"), PDFArray);
    const text = contents.asArray().flatMap((ref) => {
      const stream = pdf.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) throw new Error("Expected a PDF content stream");
      const operators = Buffer.from(decodePDFRawStream(stream).decode()).toString("ascii");
      return [...operators.matchAll(/<([\dA-F]+)> Tj/g)].map((match) => Buffer.from(match[1]!, "hex").toString("latin1"));
    });
    expect(text[0]).toContain(`Tax Transfer Sheet (${label})`);
    expect(text.includes("NC D-400")).toBe(state === "NC");
    expect(text[1]?.includes("Federal-only")).toBe(result.state.status !== "calculated");
    expect(text[1]?.includes("NCDOR D-400")).toBe(state === "NC");
    if (result.state.status === "calculated" && state !== "NC") {
      expect(text[1]).toContain(`IRS Free File Fillable Forms & ${result.state.formName}`);
    }
  });
});

describe("property: Form 1040 PDF export excludes spouse 1099-R on non-joint returns", () => {
  it("excludes spouse 1099-R withholding from Line 25b on Single returns", () => {
    const input = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "cents" as const,
      state: "none" as const,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 20_000 }],
      form1099Rs: [
        {
          id: "r1",
          owner: "spouse" as const,
          payer: "Custodian",
          box1GrossDistributionCents: 500_000,
          box2aTaxableAmountCents: 500_000,
          box4FedWithheldCents: 50_000,
          box7DistributionCode: "7",
          iraSepSimple: false,
        },
      ],
    };
    const result = calculateReturn(input);
    const fields = mapForm1040Fields(input, result);
    expect(fields.text[FORM_1040_FIELDS.line25aW2Withholding]).toBe("200.00");
    expect(fields.text[FORM_1040_FIELDS.line25bForm1099Withholding]).toBe("0.00");
  });

  it("excludes spouse non-IRA pension 1099-R from Lines 4b and 5b on QSS returns", () => {
    const input = {
      taxYear: 2025 as const,
      filingStatus: "mfj" as const,
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents" as const,
      state: "none" as const,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
      form1099Rs: [
        {
          id: "r1",
          owner: "spouse" as const,
          payer: "Pension Plan",
          box1GrossDistributionCents: 1_000_000,
          box2aTaxableAmountCents: 1_000_000,
          box4FedWithheldCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: false,
        },
      ],
    };
    const result = calculateReturn(input);
    const fields = mapForm1040Fields(input, result);
    expect(fields.text[FORM_1040_FIELDS.line4bIraTaxable]).toBe("0.00");
    expect(fields.text[FORM_1040_FIELDS.line5bPensionsTaxable]).toBe("0.00");
  });

  it("keeps identical primary and spouse 1099-MISCs through dedupe but excludes spouse amounts on QSS", () => {
    const primary = Form1099MiscSchema.parse({
      id: "m-primary",
      payer: "Studio Inc",
      owner: "primary",
      box3OtherIncomeCents: 500_000,
      box4FedWithheldCents: 50_000,
    });
    const spouse = Form1099MiscSchema.parse({ ...primary, id: "m-spouse", owner: "spouse" });
    const deduped = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], form1099Miscs: [primary, spouse] });
    expect(deduped.form1099Miscs).toHaveLength(2);
    expect(deduped.duplicatesDropped).toBe(0);
    const input = {
      taxYear: 2025 as const,
      filingStatus: "mfj" as const,
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents" as const,
      state: "none" as const,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
      form1099Miscs: deduped.form1099Miscs,
    };
    const result = calculateReturn(input);
    expect(result.federal.agiCents).toBe(5_500_000);
    const fields = mapForm1040Fields(input, result);
    expect(fields.text[FORM_1040_FIELDS.line25bForm1099Withholding]).toBe("500.00");
  });

  it("keeps identical primary and spouse SE-taxable 1099-MISCs through dedupe with no SE tax below the per-owner threshold", () => {
    const primary = Form1099MiscSchema.parse({
      id: "m-primary",
      payer: "Studio Inc",
      owner: "primary",
      box3OtherIncomeCents: 30_000,
      subjectToSeTax: true,
    });
    const spouse = Form1099MiscSchema.parse({ ...primary, id: "m-spouse", owner: "spouse" });
    const deduped = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], form1099Miscs: [primary, spouse] });
    expect(deduped.form1099Miscs).toHaveLength(2);
    expect(deduped.duplicatesDropped).toBe(0);
    const result = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        state: "none",
        form1099Miscs: deduped.form1099Miscs,
      }),
    );
    expect(result.invariants).toEqual([]);
    expect(result.federal.seTaxCents).toBe(0);
    expect(result.federal.agiCents).toBe(60_000);

    const unspecified = Form1099MiscSchema.parse({
      id: "m-unspec",
      payer: "Studio Inc",
      box3OtherIncomeCents: 30_000,
      subjectToSeTax: true,
    });
    for (const pair of [
      [primary, unspecified],
      [unspecified, primary],
    ]) {
      const both = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], form1099Miscs: pair, scheduleCOwner: "spouse" });
      expect(both.form1099Miscs).toHaveLength(2);
      const calc = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "mfj",
          roundingMode: "cents",
          state: "none",
          scheduleCOwner: "spouse",
          form1099Miscs: both.form1099Miscs,
        }),
      );
      expect(calc.federal.agiCents).toBe(60_000);
      expect(calc.federal.seTaxCents).toBe(0);
    }

    const md = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Miscs: [{ id: "m-sp", owner: "spouse", payer: "P", box3OtherIncomeCents: 500_000, subjectToSeTax: false }],
      }),
    );
    expect(md.state.lines.find((l) => l.line === "14")?.amountCents).toBe(120_000);
    expect(md.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_380_000);

    const mdRoyalties = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Miscs: [{ id: "m-roy", owner: "spouse", payer: "P", box2RoyaltiesCents: 500_000, subjectToSeTax: false }],
      }),
    );
    expect(mdRoyalties.state.lines.find((l) => l.line === "14")?.amountCents).toBe(120_000);
    expect(mdRoyalties.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_380_000);

    const mdHomeOffice = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        scheduleCOwner: "spouse",
        scheduleCNetProfitCents: 150_000,
        homeOffice: { squareFeet: 300 },
      }),
    );
    expect(mdHomeOffice.state.lines.find((l) => l.line === "14")?.amountCents).toBe(0);
    expect(mdHomeOffice.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_000_000);

    const mdLossOffset = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        scheduleCOwner: "spouse",
        scheduleCNetProfitCents: -500_000,
        form1099Miscs: [{ id: "m-roy", owner: "spouse", payer: "P", box2RoyaltiesCents: 500_000, subjectToSeTax: false }],
      }),
    );
    expect(mdLossOffset.state.lines.find((l) => l.line === "14")?.amountCents).toBe(0);
    expect(mdLossOffset.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_000_000);

    const gaBase = {
      taxYear: 2025 as const,
      filingStatus: "mfj" as const,
      roundingMode: "cents" as const,
      state: "GA" as const,
      primaryAge: 65,
      spouseAge: 40,
      scheduleCOwner: "spouse" as const,
      w2s: [
        {
          id: "w1",
          owner: "spouse" as const,
          employer: "E",
          state: "GA",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
    };
    const gaOwnerless = calculateReturn(
      TaxReturnInputSchema.parse({
        ...gaBase,
        form1099Miscs: [{ id: "m-se", payer: "P", box3OtherIncomeCents: 1_000_000, subjectToSeTax: true }],
      }),
    );
    const gaExplicit = calculateReturn(
      TaxReturnInputSchema.parse({
        ...gaBase,
        form1099Miscs: [{ id: "m-se", owner: "spouse", payer: "P", box3OtherIncomeCents: 1_000_000, subjectToSeTax: true }],
      }),
    );
    expect(gaOwnerless.state.taxableIncomeCents).toBe(4_529_352);
    expect(gaOwnerless.state.taxableIncomeCents).toBe(gaExplicit.state.taxableIncomeCents);

    const gaLossOffset = calculateReturn(
      TaxReturnInputSchema.parse({
        ...gaBase,
        scheduleCOwner: "primary",
        scheduleCNetProfitCents: -1_000_000,
        form1099Miscs: [{ id: "m-p", owner: "primary", payer: "P", box3OtherIncomeCents: 1_000_000, subjectToSeTax: true }],
      }),
    );
    expect(gaLossOffset.state.taxableIncomeCents).toBe(3_600_000);

    const mdSolo = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        state: "MD",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Miscs: [{ id: "m-sp", owner: "spouse", payer: "P", box3OtherIncomeCents: 1_000_000, subjectToSeTax: true }],
        seRetirement: { planType: "solo_401k", owner: "spouse", employeeDeferralCents: 900_000, employerContributionCents: 0 },
      }),
    );
    expect(mdSolo.state.lines.find((l) => l.line === "14")?.amountCents).toBe(29_352);
    expect(mdSolo.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_000_000);

    const qssSs = calculateSocialSecurityBenefits(
      {
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 1_000_000, box6FederalTaxWithheldCents: 0 }],
      },
      2_500_000,
      0,
      makeLineMath("cents"),
    );
    expect(qssSs.taxableCents).toBe(250_000);

    const mdIra = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E1",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
          {
            id: "w2",
            owner: "spouse",
            employer: "E2",
            state: "MD",
            box1WagesCents: 500_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        iraDeduction: { spouse: { traditionalContributionCents: 500_000 } },
      }),
    );
    expect(mdIra.state.lines.find((l) => l.line === "14")?.amountCents).toBe(0);
    expect(mdIra.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_000_000);

    const gaHomeOffice = calculateReturn(
      TaxReturnInputSchema.parse({
        ...gaBase,
        scheduleCOwner: "primary",
        homeOffice: { squareFeet: 300 },
        form1099Miscs: [{ id: "m-ho", owner: "primary", payer: "P", box3OtherIncomeCents: 150_000, subjectToSeTax: true }],
      }),
    );
    expect(gaHomeOffice.state.taxableIncomeCents).toBe(3_600_000);
  });

  it("excludes an ownerless SE-taxable 1099-MISC attributed to the spouse on MFS returns", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfs",
      roundingMode: "cents",
      state: "none",
      scheduleCOwner: "spouse",
      form1099Miscs: [{ id: "m1", payer: "Studio Inc", subjectToSeTax: true, box3OtherIncomeCents: 500_000, box4FedWithheldCents: 50_000 }],
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.agiCents).toBe(0);
    expect(result.federal.totalWithheldCents).toBe(0);
    const fields = mapForm1040Fields(input, result);
    expect(fields.text[FORM_1040_FIELDS.line25bForm1099Withholding]).toBe("0.00");
  });

  it("includes spouse SE-taxable 1099-MISC in the MD two-income subtraction", () => {
    const md = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Miscs: [{ id: "m-sp", owner: "spouse", payer: "P", box3OtherIncomeCents: 500_000, subjectToSeTax: true }],
      }),
    );
    expect(md.invariants).toEqual([]);
    expect(md.state.lines.find((l) => l.line === "14")?.amountCents).toBe(120_000);
  });

  it("preserves original SSA-1099 indices in line 25b provenance on Single returns", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      ssa1099s: [
        { recipient: "spouse", box5NetBenefitsCents: 0, box6FederalTaxWithheldCents: 90_000 },
        { recipient: "primary", box5NetBenefitsCents: 0, box6FederalTaxWithheldCents: 10_000 },
      ],
    });
    const result = calculateReturn(input);
    const prov = buildReturnProvenance(input, result);
    const line25b = prov.federal.find((l) => l.line === "25b");
    if (!line25b) throw new Error("missing line 25b");
    expect(line25b.given).toContainEqual(expect.objectContaining({ source: "input.ssa1099s[1]", amountCents: 10_000 }));
    expect(line25b.given.map((g) => g.source)).not.toContain("input.ssa1099s[0]");

    const njInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NJ",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "E",
          state: "NJ",
          box1WagesCents: 5_000_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
      form1099Miscs: [{ id: "m1", owner: "primary", payer: "P", box3OtherIncomeCents: 500_000, state: " nj ", stateWithheldCents: 50_000 }],
    });
    const njResult = calculateReturn(njInput);
    const njProv = buildReturnProvenance(njInput, njResult).states.NJ ?? [];
    const njWithholding = njProv.find((l) => l.line === "withholding");
    if (!njWithholding) throw new Error("missing NJ withholding provenance");
    expect(njWithholding.given).toContainEqual(expect.objectContaining({ source: "input.form1099Miscs[0]", amountCents: 50_000 }));
  });

  it("produces identical Form 1040 lines with or without spouse 1099-Rs on non-joint statuses", () => {
    runProperty({
      name: "f1040-export-excludes-spouse-1099r-non-joint",
      runs: 40,
      baseSeed: 0x1040_0005,
      generate: (rng) => ({
        mode: rng.pick(["single", "hoh", "mfs", "qss"] as const),
        w2WithheldCents: rng.int(100, 5_000) * 100,
        spouseGrossCents: rng.int(1_000, 20_000) * 100,
        spouseWithheldCents: rng.int(100, 3_000) * 100,
        iraSepSimple: rng.bool(),
      }),
      check: (c) => {
        const base = {
          taxYear: 2025 as const,
          filingStatus: (c.mode === "qss" ? "mfj" : c.mode) as "single" | "hoh" | "mfs" | "mfj",
          ...(c.mode === "qss" ? { qualifyingSurvivingSpouse: true } : {}),
          roundingMode: "cents" as const,
          state: "none" as const,
          w2s: [
            { id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: c.w2WithheldCents },
          ],
        };
        const withSpouse = {
          ...base,
          form1099Rs: [
            {
              id: "r1",
              owner: "spouse" as const,
              payer: "Fund",
              box1GrossDistributionCents: c.spouseGrossCents,
              box2aTaxableAmountCents: c.spouseGrossCents,
              box4FedWithheldCents: c.spouseWithheldCents,
              box7DistributionCode: "7",
              iraSepSimple: c.iraSepSimple,
            },
          ],
        };
        const cleanFields = mapForm1040Fields(base, calculateReturn(base));
        const spouseFields = mapForm1040Fields(withSpouse, calculateReturn(withSpouse));
        expect(spouseFields.text[FORM_1040_FIELDS.line4bIraTaxable]).toBe(cleanFields.text[FORM_1040_FIELDS.line4bIraTaxable]);
        expect(spouseFields.text[FORM_1040_FIELDS.line5bPensionsTaxable]).toBe(cleanFields.text[FORM_1040_FIELDS.line5bPensionsTaxable]);
        expect(spouseFields.text[FORM_1040_FIELDS.line25aW2Withholding]).toBe(cleanFields.text[FORM_1040_FIELDS.line25aW2Withholding]);
        expect(spouseFields.text[FORM_1040_FIELDS.line25bForm1099Withholding]).toBe(
          cleanFields.text[FORM_1040_FIELDS.line25bForm1099Withholding],
        );
      },
    });
  });

  it("excludes spouse-owned 1099-INT and 1099-DIV income and withholding on MFS returns", () => {
    const input = {
      taxYear: 2025 as const,
      filingStatus: "mfs" as const,
      roundingMode: "cents" as const,
      state: "MD" as const,
      w2s: [{ id: "w1", owner: "primary" as const, employer: "E", state: "MD", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i1", payer: "Bank", owner: "spouse" as const, box1InterestCents: 1_000_000, box4FedWithheldCents: 240_000 }],
      form1099Divs: [
        { id: "d1", payer: "Fund", owner: "spouse" as const, box1aOrdinaryDividendsCents: 500_000, box4FedWithheldCents: 120_000 },
      ],
    };
    const result = calculateReturn(input);
    expect([result.federal.taxableInterestCents, result.federal.ordinaryDividendsCents, result.federal.totalWithheldCents]).toEqual([
      0, 0, 0,
    ]);
    expect(result.federal.agiCents).toBe(6_000_000);
    expect(mapForm1040Fields(input, result).text[FORM_1040_FIELDS.line25bForm1099Withholding]).toBe("0.00");
  });
});
