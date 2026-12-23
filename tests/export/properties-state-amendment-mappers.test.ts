import { existsSync, readFileSync } from "node:fs";
import { ParseSpeeds, PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { generateAmendmentPacket, IL_1040X_FIELDS, NJ_1040X_FIELDS, NY_IT201X_FIELDS } from "../../src/export/index.js";
import { AuditInputSchema } from "../../src/tax/index.js";
import type { FilingStateCode } from "../../src/tax/states/registry.js";

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const federalInstalled = ["f1040x", "f1040", "f1040sb", "f1040sd", "f8949"].every((key) => existsSync(asset(key)));
const loadAllTemplates = async (key: string) => (existsSync(asset(key)) ? readFileSync(asset(key)) : undefined);

function stateInput(state: FilingStateCode, interestCents: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: 8_000_000,
        box2FedWithheldCents: 1_200_000,
        state,
        box16StateWagesCents: 8_000_000,
        box17StateWithheldCents: 300_000,
      },
    ],
    form1099Ints: interestCents > 0 ? [{ id: "i1", payer: "Example Bank", box1InterestCents: interestCents }] : [],
  });
}

async function readPdfText(bytes: Uint8Array): Promise<string[]> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useWorkerFetch: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push(
        content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " "),
      );
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

const QUALIFYING_CHILD = {
  age: 5,
  qualifyingChildUnder17: true,
  tin: "work_ssn" as const,
  meetsCitizenshipRequirement: true,
  eicDetails: {
    firstName: "Ari",
    lastName: "Example",
    ssn: "000-00-0001",
    birthYear: 2020,
    relationship: "Child",
    monthsInUs: 12,
    qualifyingForEic: true,
    youngerChild: true,
  },
};

describe.skipIf(!federalInstalled && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
  "state amendment official PDF mappers",
  () => {
    it("slices NJ-1040X to 4 form pages plus worksheet, populates Lines 15-72b and radios, and leaves Line 69 uncapped when prior overpayment exceeds payments", async () => {
      const njW2 = {
        id: "w1",
        owner: "primary" as const,
        employer: "Garden State LLC",
        box1WagesCents: 9_000_000,
        box2FedWithheldCents: 2_000_000,
        state: "NJ" as const,
        box16StateWagesCents: 9_000_000,
        box17StateWithheldCents: 450_000,
      };
      const origRefund = AuditInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "NJ",
        roundingMode: "wholeDollar",
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        w2s: [njW2],
        form1099Ints: [{ id: "i1", payer: "NJ Bank", box1InterestCents: 2_000_000 }],
      });
      const corrRefund = AuditInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "NJ",
        roundingMode: "wholeDollar",
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        w2s: [njW2],
        form1099Ints: [],
      });
      const refundPacket = await generateAmendmentPacket(
        corrRefund,
        {
          original: origRefund,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NJ: { paidCents: 0, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        loadAllTemplates,
      );
      const sp = refundPacket.statePackets[0];
      expect(sp?.tier).toBe("official");
      expect(sp?.fallback).toBe(false);
      expect(sp?.pageCount).toBe(5);
      if (sp) {
        const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
        expect(doc.getPageCount()).toBe(5);
        const form = doc.getForm();
        expect(form.getRadioGroup(`nj_1040x.${NJ_1040X_FIELDS.filingStatusOrig}`).getSelected()).toBe("Choice1");
        expect(form.getRadioGroup(`nj_1040x.${NJ_1040X_FIELDS.filingStatusAmended}`).getSelected()).toBe("1a");
        expect(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.wagesOrigDollars}`).getText()).toBe("90000");
        expect(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.wagesAmendedDollars}`).getText()).toBe("90000");
        expect(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.interestOrigDollars}`).getText()).toBe("20000");
        expect(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.interestAmendedDollars}`).getText()).toBe("0");
        expect(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.priorPaidOrigDollars}`).getText()).toBe("0");
        const overpayment = Number(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.overpaymentDollars}`).getText());
        const refund = Number(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.refundDollars}`).getText());
        expect(overpayment).toBeGreaterThan(0);
        expect(refund).toBe(overpayment);
        const pages = await readPdfText(sp.pdf);
        expect(pages).toHaveLength(5);
        expect(pages[0]).not.toMatch(/General Information|Who Must File/i);
        expect(pages[4]).toMatch(/THREE-COLUMN LINE COMPARISON/);
      }

      const origOwed = stateInput("NJ", 0);
      const corrOwed = stateInput("NJ", 300_000);
      const owedPacket = await generateAmendmentPacket(
        corrOwed,
        {
          original: origOwed,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NJ: { paidCents: 0, overpaymentCents: 400_000 } },
          reason: "income",
          confirmed: true,
        },
        loadAllTemplates,
      );
      const owedSp = owedPacket.statePackets[0];
      expect(owedSp?.tier).toBe("official");
      if (owedSp) {
        const doc = await PDFDocument.load(owedSp.pdf, { parseSpeed: ParseSpeeds.Fastest });
        const form = doc.getForm();
        const line54 = Number(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.totalTaxAmendedDollars}`).getText());
        const line69 = Number(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.netPaymentsDollars}`).getText());
        const line70 = Number(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.amountOwedDollars}`).getText());
        expect(line69).toBeLessThan(0);
        expect(line54 - line69).toBe(line70);
      }
    }, 60_000);

    it("falls back to Tier 2 worksheet with explicit fallbackReason when NJ-1040X or NY IT-201-X template SHA-256 hash mismatches", async () => {
      for (const [code, templateKey] of [
        ["NJ", "states/nj_1040x"],
        ["NY", "states/ny_it201x"],
      ] as const) {
        const original = stateInput(code, 100_000);
        const corrected = stateInput(code, 250_000);
        const tamperedLoader = async (key: string) => {
          const bytes = await loadAllTemplates(key);
          if (!bytes || key !== templateKey) return bytes;
          return Buffer.concat([bytes, Buffer.from("\n% tampered-template\n", "utf8")]);
        };
        const packet = await generateAmendmentPacket(
          corrected,
          {
            original,
            previouslyAdjusted: false,
            paidCents: 0,
            overpaymentCents: 0,
            statePayments: { [code]: { paidCents: 10_000, overpaymentCents: 0 } },
            reason: "income",
            confirmed: true,
          },
          tamperedLoader,
        );
        const sp = packet.statePackets[0];
        expect(sp?.tier).toBe("worksheet");
        expect(sp?.fallback).toBe(true);
        expect(sp?.fallbackReason).toMatch(/SHA-256|hash/i);
      }
    }, 60_000);

    it("separates NYS and NYC taxes on NY IT-201-X, maps refundable credits and checkboxes, and routes long explanations to worksheet", async () => {
      const base = {
        taxYear: 2025 as const,
        filingStatus: "single" as const,
        state: "NY" as const,
        nyLocalResidency: { nycFullYearResident: true },
        roundingMode: "wholeDollar" as const,
        federalDependentCredits: { primaryTin: "work_ssn" as const, specialSituations: false, dependents: [QUALIFYING_CHILD] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
        w2s: [
          {
            id: "w1",
            owner: "primary" as const,
            employer: "NYC Corp",
            box1WagesCents: 3_500_000,
            box2FedWithheldCents: 300_000,
            state: "NY" as const,
            box16StateWagesCents: 3_500_000,
            box17StateWithheldCents: 180_000,
          },
        ],
      };
      const original = AuditInputSchema.parse(base);
      const corrected = AuditInputSchema.parse({ ...base, form1099Ints: [{ id: "i1", payer: "Metro Bank", box1InterestCents: 120_000 }] });
      const packet = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NY: { paidCents: 20_000, overpaymentCents: 5_000 } },
          reason: "income",
          confirmed: true,
        },
        loadAllTemplates,
      );
      const sp = packet.statePackets[0];
      expect(sp?.tier).toBe("official");
      expect(sp?.fallback).toBe(false);
      if (sp) {
        const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
        const form = doc.getForm();
        const nysTax = Number(form.getTextField(`ny_it201x.${NY_IT201X_FIELDS.totalNyTax}`).getText());
        const nycTax = Number(form.getTextField(`ny_it201x.${NY_IT201X_FIELDS.totalLocalTaxes}`).getText());
        const combinedTax = Number(form.getTextField(`ny_it201x.${NY_IT201X_FIELDS.totalTaxesLine62}`).getText());
        expect(nysTax).toBeGreaterThan(0);
        expect(nycTax).toBeGreaterThan(0);
        expect(nysTax + nycTax).toBe(combinedTax);

        const line77 = Number(form.getTextField(`ny_it201x.${NY_IT201X_FIELDS.totalPayments}`).getText());
        const escc = Number(form.getTextField(`ny_it201x.${NY_IT201X_FIELDS.esccCredit}`).getText() || "0");
        const nyEic = Number(form.getTextField(`ny_it201x.${NY_IT201X_FIELDS.nyEic}`).getText() || "0");
        const nycEic = Number(form.getTextField(`ny_it201x.${NY_IT201X_FIELDS.nycEic}`).getText() || "0");
        expect(escc + nyEic + nycEic).toBeGreaterThan(0);
        expect(line77).toBeGreaterThan(1800 + 200);

        const exportVal = (fieldName: string) =>
          form.getCheckBox(`ny_it201x.${fieldName}`).acroField.dict.get(PDFName.of("V"))?.toString().slice(1);
        expect(exportVal(NY_IT201X_FIELDS.filingStatus)).toBe("1#20Single");
        expect(exportVal(NY_IT201X_FIELDS.federalItemized)).toBe("no");
        expect(exportVal(NY_IT201X_FIELDS.dependent)).toBe("no");
        expect(exportVal(NY_IT201X_FIELDS.amendedFederal)).toBe("yes");
        expect(exportVal(NY_IT201X_FIELDS.deductionType)).toBe("standard");
        expect(exportVal(NY_IT201X_FIELDS.reasonOther)).toBe("yes");

        expect(form.getTextField(`ny_it201x.${NY_IT201X_FIELDS.explanation}`).getText()).toBe("See attached statement");
        const pages = await readPdfText(sp.pdf);
        expect(pages.join(" ")).toContain("Correction category: income");
      }
    }, 60_000);

    it("maps IL-1040-X gross 4.95% tax to Lines 12, 14, 19, 23, 24, EITC to Line 29, CTC to Line 30, and populates Step 1/4/11 checkboxes and radio", async () => {
      const base = {
        taxYear: 2025 as const,
        filingStatus: "single" as const,
        state: "IL" as const,
        roundingMode: "wholeDollar" as const,
        federalDependentCredits: { primaryTin: "work_ssn" as const, specialSituations: false, dependents: [QUALIFYING_CHILD] },
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
        w2s: [
          {
            id: "w1",
            owner: "primary" as const,
            employer: "Prairie Co",
            box1WagesCents: 3_000_000,
            box2FedWithheldCents: 250_000,
            state: "IL" as const,
            box16StateWagesCents: 3_000_000,
            box17StateWithheldCents: 150_000,
          },
        ],
      };
      const original = AuditInputSchema.parse(base);
      const corrected = AuditInputSchema.parse({
        ...base,
        form1099Ints: [{ id: "i1", payer: "Midwest Bank", box1InterestCents: 100_000 }],
      });
      const packet = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { IL: { paidCents: 15_000, overpaymentCents: 5_000 } },
          reason: "income",
          confirmed: true,
        },
        loadAllTemplates,
      );
      const sp = packet.statePackets[0];
      expect(sp?.tier).toBe("official");
      expect(sp?.fallback).toBe(false);
      if (sp) {
        const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
        const form = doc.getForm();
        const line12 = Number(form.getTextField(`il_1040x.${IL_1040X_FIELDS.residentsTaxCalc}`).getText());
        const line14 = Number(form.getTextField(`il_1040x.${IL_1040X_FIELDS.incomeTax}`).getText());
        const line23 = Number(form.getTextField(`il_1040x.${IL_1040X_FIELDS.totalTax}`).getText());
        const line24 = Number(form.getTextField(`il_1040x.${IL_1040X_FIELDS.totalTaxLine24}`).getText());
        const eitc = Number(form.getTextField(`il_1040x.${IL_1040X_FIELDS.eitc}`).getText());
        const ctc = Number(form.getTextField(`il_1040x.${IL_1040X_FIELDS.childTaxCredit}`).getText());
        expect(line12).toBeGreaterThan(0);
        expect(line14).toBe(line12);
        expect(line23).toBe(line12);
        expect(line24).toBe(line23);
        expect(eitc).toBeGreaterThan(0);
        expect(ctc).toBeGreaterThan(0);
        const exportVal = (fieldName: string) =>
          form.getCheckBox(`il_1040x.${fieldName}`).acroField.dict.get(PDFName.of("V"))?.toString().slice(1);
        expect(exportVal(IL_1040X_FIELDS.filingStatus)).toBe("single");
        expect(exportVal(IL_1040X_FIELDS.residency)).toBe("Off");
        expect(form.getCheckBox(`il_1040x.${IL_1040X_FIELDS.reasonFederal}`).isChecked()).toBe(true);
        expect(form.getRadioGroup(`il_1040x.${IL_1040X_FIELDS.filedFederal1040X}`).getSelected()).toBe("Yes");
      }
    }, 60_000);
  },
);
