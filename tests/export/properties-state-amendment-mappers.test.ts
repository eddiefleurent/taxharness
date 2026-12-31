import { existsSync, readFileSync } from "node:fs";
import { ParseSpeeds, PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mapNj1040XFields } from "../../src/export/amendments/state-amendment-nj-map.js";
import { buildStateAmendmentPackets } from "../../src/export/amendments/state-amendment-packet.js";
import { generateAmendmentPacket, IL_1040X_FIELDS, NJ_1040X_FIELDS, NY_IT201X_FIELDS } from "../../src/export/index.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";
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

    it("maps NJ-1040X wages, dividends, 1099-NEC business profit, Schedule E lines, and Line 31 medical deductions directly without a wage plug", async () => {
      const makeNj = (opts: {
        wages: number;
        dividends: number;
        nec: number;
        partnership: number;
        sCorp: number;
        rents: number;
        medical: number;
      }) =>
        AuditInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "NJ",
          roundingMode: "wholeDollar",
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Garden State Tech",
              box1WagesCents: opts.wages * 100,
              box2FedWithheldCents: 1_800_000,
              state: "NJ",
              box16StateWagesCents: opts.wages * 100,
              box17StateWithheldCents: 450_000,
            },
          ],
          form1099Divs: [{ id: "d1", payer: "Index Fund", box1aOrdinaryDividendsCents: opts.dividends * 100 }],
          form1099Necs: [{ id: "n1", payer: "Client LLC", box1NonemployeeCompensationCents: opts.nec * 100 }],
          k1s: [
            { id: "k1p", owner: "primary", entityName: "Alpha LP", entityType: "P", nonpassiveIncomeCents: opts.partnership * 100 },
            { id: "k1s", owner: "primary", entityName: "Beta Inc", entityType: "S", nonpassiveIncomeCents: opts.sCorp * 100 },
          ],
          scheduleEOrdinaryIncomeCents: opts.rents * 100,
          scheduleA: { medicalExpensesCents: opts.medical * 100 },
        });

      const origSpec = { wages: 85_000, dividends: 4_000, nec: 12_000, partnership: 6_000, sCorp: 5_000, rents: 3_000, medical: 8_000 };
      const amndSpec = { wages: 85_000, dividends: 7_000, nec: 15_000, partnership: 9_000, sCorp: 5_000, rents: 4_500, medical: 11_000 };
      const original = makeNj(origSpec);
      const corrected = makeNj(amndSpec);
      const before = calculateReturn(original);
      const after = calculateReturn(corrected);
      const report = calculateAmendment(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NJ: { paidCents: 0, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        calculateReturn,
      );
      const packets = await buildStateAmendmentPackets({ input: corrected, before, after, report, loadTemplate: loadAllTemplates });
      const sp = packets[0];
      expect(sp?.tier).toBe("official");
      expect(sp?.fallback).toBe(false);
      expect(sp?.warnings).toEqual([]);
      if (!sp) return;

      const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
      const form = doc.getForm();
      const val = (f: string) => form.getTextField(`nj_1040x.${f}`).getText();

      const origGross = origSpec.wages + origSpec.dividends + origSpec.nec + origSpec.partnership + origSpec.sCorp + origSpec.rents;
      const amndGross = amndSpec.wages + amndSpec.dividends + amndSpec.nec + amndSpec.partnership + amndSpec.sCorp + amndSpec.rents;
      const origMedicalDed = Math.max(0, origSpec.medical - Math.round(origGross * 0.02));
      const amndMedicalDed = Math.max(0, amndSpec.medical - Math.round(amndGross * 0.02));

      expect(val(NJ_1040X_FIELDS.wagesOrigDollars)).toBe(String(origSpec.wages));
      expect(val(NJ_1040X_FIELDS.wagesAmendedDollars)).toBe(String(amndSpec.wages));
      expect(val(NJ_1040X_FIELDS.dividendsOrigDollars)).toBe(String(origSpec.dividends));
      expect(val(NJ_1040X_FIELDS.dividendsAmendedDollars)).toBe(String(amndSpec.dividends));
      expect(val(NJ_1040X_FIELDS.businessOrigDollars)).toBe(String(origSpec.nec));
      expect(val(NJ_1040X_FIELDS.businessAmendedDollars)).toBe(String(amndSpec.nec));
      expect(val(NJ_1040X_FIELDS.partnershipOrigDollars)).toBe(String(origSpec.partnership));
      expect(val(NJ_1040X_FIELDS.partnershipAmendedDollars)).toBe(String(amndSpec.partnership));
      expect(val(NJ_1040X_FIELDS.sCorpOrigDollars)).toBe(String(origSpec.sCorp));
      expect(val(NJ_1040X_FIELDS.sCorpAmendedDollars)).toBe(String(amndSpec.sCorp));
      expect(val(NJ_1040X_FIELDS.rentsOrigDollars)).toBe(String(origSpec.rents));
      expect(val(NJ_1040X_FIELDS.rentsAmendedDollars)).toBe(String(amndSpec.rents));
      expect(val(NJ_1040X_FIELDS.totalIncomeOrigDollars)).toBe(String(origGross));
      expect(val(NJ_1040X_FIELDS.totalIncomeAmendedDollars)).toBe(String(amndGross));
      expect(val(NJ_1040X_FIELDS.grossIncomeOrigDollars)).toBe(String(origGross));
      expect(val(NJ_1040X_FIELDS.grossIncomeAmendedDollars)).toBe(String(amndGross));
      expect(val(NJ_1040X_FIELDS.exemptionsOrigDollars)).toBe("1000");
      expect(val(NJ_1040X_FIELDS.exemptionsAmendedDollars)).toBe("1000");
      expect(val(NJ_1040X_FIELDS.medicalOrigDollars)).toBe(String(origMedicalDed));
      expect(val(NJ_1040X_FIELDS.medicalAmendedDollars)).toBe(String(amndMedicalDed));
      expect(val(NJ_1040X_FIELDS.totalDeductionsOrigDollars)).toBe(String(1000 + origMedicalDed));
      expect(val(NJ_1040X_FIELDS.totalDeductionsAmendedDollars)).toBe(String(1000 + amndMedicalDed));
      expect(val(NJ_1040X_FIELDS.taxableBeforePropOrigDollars)).toBe(String(origGross - 1000 - origMedicalDed));
      expect(val(NJ_1040X_FIELDS.taxableBeforePropAmendedDollars)).toBe(String(amndGross - 1000 - amndMedicalDed));
      expect(val(NJ_1040X_FIELDS.taxableOrigDollars)).toBe(String(origGross - 1000 - origMedicalDed));
      expect(val(NJ_1040X_FIELDS.taxableAmendedDollars)).toBe(String(amndGross - 1000 - amndMedicalDed));
    }, 60_000);

    it("passes NJ-1040X floorZero line-sum checks when medical deductions exceed gross income", async () => {
      const makeZeroTaxable = (wagesDollars: number, medicalDollars: number) =>
        AuditInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "NJ",
          roundingMode: "wholeDollar",
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Local Co",
              box1WagesCents: wagesDollars * 100,
              box2FedWithheldCents: 100_000,
              state: "NJ",
              box16StateWagesCents: wagesDollars * 100,
              box17StateWithheldCents: 50_000,
            },
          ],
          scheduleA: { medicalExpensesCents: medicalDollars * 100 },
        });
      const packet = await generateAmendmentPacket(
        makeZeroTaxable(22_000, 30_000),
        {
          original: makeZeroTaxable(22_000, 10_000),
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NJ: { paidCents: 0, overpaymentCents: 0 } },
          reason: "deductions",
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
        expect(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.taxableBeforePropAmendedDollars}`).getText()).toBe("0");
        expect(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.taxableAmendedDollars}`).getText()).toBe("0");
      }
    }, 60_000);

    it("emits an advisory warning and falls back to Tier 2 worksheet when NJ PTET-ADD creates an unmapped NJ-1040X income residual", async () => {
      const makePtetNj = (ptetDollars: number) =>
        AuditInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "NJ",
          roundingMode: "wholeDollar",
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Garden State LLC",
              box1WagesCents: 8_000_000,
              box2FedWithheldCents: 1_500_000,
              state: "NJ",
              box16StateWagesCents: 8_000_000,
              box17StateWithheldCents: 350_000,
            },
          ],
          k1s: [
            {
              id: "k1",
              owner: "primary",
              entityName: "NJ PassThrough LP",
              entityType: "P",
              nonpassiveIncomeCents: 2_000_000,
              ptetElections:
                ptetDollars > 0 ? [{ state: "NJ", entityPtetPaidCents: ptetDollars * 100, ownerCreditCents: ptetDollars * 100 }] : [],
            },
          ],
        });
      const original = makePtetNj(0);
      const corrected = makePtetNj(4_000);
      const before = calculateReturn(original);
      const after = calculateReturn(corrected);
      const report = calculateAmendment(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { NJ: { paidCents: 0, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        calculateReturn,
      );
      const stateReport = report.states.find((s) => s.code === "NJ");
      if (!stateReport) throw new Error("expected NJ stateReport");
      const mapped = mapNj1040XFields(corrected, before.state, after.state, stateReport, report);
      expect(mapped.text[NJ_1040X_FIELDS.wagesOrigDollars]).toBe("80000");
      expect(mapped.text[NJ_1040X_FIELDS.wagesAmendedDollars]).toBe("80000");
      expect(mapped.text[NJ_1040X_FIELDS.partnershipAmendedDollars]).toBe("20000");
      expect(mapped.warnings.some((w) => w.startsWith("NJ_1040X_UNMAPPED_INCOME_RESIDUAL:"))).toBe(true);

      const packets = await buildStateAmendmentPackets({ input: corrected, before, after, report, loadTemplate: loadAllTemplates });
      const sp = packets[0];
      expect(sp?.tier).toBe("worksheet");
      expect(sp?.fallback).toBe(true);
      expect(sp?.fallbackReason).toMatch(/reconciliation check failed/i);
      expect(sp?.warnings.some((w) => w.startsWith("NJ_1040X_UNMAPPED_INCOME_RESIDUAL:"))).toBe(true);
      expect(sp?.warnings.some((w) => w.includes("NOT A FILEABLE TAX FORM"))).toBe(true);

      const [unavailable] = await buildStateAmendmentPackets({
        input: corrected,
        before,
        after,
        report,
        loadTemplate: async () => undefined,
      });
      expect(unavailable?.tier).toBe("worksheet");
      expect(unavailable?.fallbackReason).toMatch(/template .* is unavailable/i);
      expect(unavailable?.warnings.filter((w) => w.startsWith("NJ_1040X_UNMAPPED_INCOME_RESIDUAL:") && w.includes("Line 27"))).toHaveLength(
        1,
      );
    }, 60_000);
  },
);
