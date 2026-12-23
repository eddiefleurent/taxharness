import { existsSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, fill1040XDraft, generateAmendmentPacket } from "../../src/export/index.js";
import { AuditInputSchema, markUnresolvedW2Owners } from "../../src/tax/index.js";

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const installed = ["f1040x", "f1040", "f1040sb", "f1040sd", "f8949"].every((key) => existsSync(asset(key)));
const load = async (key: string) => (existsSync(asset(key)) ? readFileSync(asset(key)) : undefined);
const baseForms = ["f1040x", "f1040"];
const withInterest = [...baseForms, "f1040sb"];
const firstRow = "f1040x.topmostSubform[0].Page1[0].Table_IncomeDeductions[0].Line1[0].";
const firstPage = "f1040.topmostSubform[0].Page1[0].";
const schedule = "f1040sb.topmostSubform[0].Page1[0].";

function single(interest: number, payer = "Bank", wages = 0, ownerUncertain = false) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    form1099Ints: interest ? [{ id: "i", payer, box1InterestCents: interest }] : [],
    w2s: wages ? [{ id: "w", owner: "primary", ownerUncertain, employer: "Employer", box1WagesCents: wages, box2FedWithheldCents: 0 }] : [],
    ...(wages ? { form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true } } : {}),
  });
}

const details = {
  original: single(210000),
  previouslyAdjusted: false,
  paidCents: 0,
  overpaymentCents: 0,
  reason: "income",
  confirmed: true,
};

async function readPages(bytes: Uint8Array, pages: ("last" | number)[]) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useWorkerFetch: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    return await Promise.all(
      pages.map(async (index) => {
        const page = await pdf.getPage(index === "last" ? pdf.numPages : index);
        const content = await page.getTextContent();
        return content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " ");
      }),
    );
  } finally {
    await task.destroy();
  }
}

describe("amended-return packet gates", () => {
  it("rejects incomplete amendment history and non-ready returns before accessing any templates", async () => {
    const requests: string[] = [];
    const loader = async (key: string) => {
      requests.push(key);
      return undefined;
    };
    const ready = single(225000);
    const uncertain = single(225000, "Bank", 5000000, true);
    await expect(generateAmendmentPacket(ready, { ...details, previouslyAdjusted: true }, loader)).rejects.toThrow(/adjusted/i);
    await expect(generateAmendmentPacket(uncertain, details, loader)).rejects.toThrow(/blocked/i);
    await expect(generateAmendmentPacket(ready, { ...details, original: uncertain }, loader)).rejects.toThrow(/blocked/i);
    await expect(generateAmendmentPacket(ready, { ...details, previouslyAdjusted: true, adjusted: uncertain }, loader)).rejects.toThrow(
      /blocked/i,
    );
    expect(requests).toEqual([]);
  });

  it.each(["corrected", "original", "adjusted"])(
    "blocks unresolved W-2 ownership on the %s return before loading templates",
    async (side) => {
      const requests: string[] = [];
      const loader = async (key: string) => {
        requests.push(key);
        return undefined;
      };
      const corrected = single(225000, "Bank", 5000000);
      const original = single(210000, "Bank", 5000000);
      const adjusted = single(215000, "Bank", 5000000);
      if (side === "corrected") markUnresolvedW2Owners(corrected);
      if (side === "original") markUnresolvedW2Owners(original);
      if (side === "adjusted") markUnresolvedW2Owners(adjusted);
      const baseline = side === "adjusted" ? { original, previouslyAdjusted: true, adjusted } : { original };
      await expect(generateAmendmentPacket(corrected, { ...details, ...baseline }, loader)).rejects.toThrow(/blocked/i);
      expect(requests).toEqual([]);
    },
  );
});

describe.skipIf(!installed && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")("official 2025 amendment packet", () => {
  it("preserves the legacy draft stamp and moves the packet filing warning onto its checklist", async () => {
    const packet = await generateAmendmentPacket(single(230000), details, load);
    const draft = await fill1040XDraft(readFileSync(asset("f1040x")), packet.report);
    const stamp = "DRAFT - INCOMPLETE - NOT FOR FILING";
    for (const page of await readPages(draft, [1, 2])) expect(page).toContain(stamp);
    const [first, second, checklist] = await readPages(packet.pdf, [1, 2, "last"]);
    for (const page of [first, second]) {
      expect(page).toMatch(/1040-X/i);
      expect(page).not.toContain(stamp);
    }
    expect(checklist).toMatch(/DRAFT ONLY/i);
    expect(checklist).toMatch(/checklist pages before filing/i);
    expect(checklist).toMatch(/sign/i);
  }, 30000);

  it("reconciles randomized corrected interest with the last adjusted return on all three official forms", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 3000, max: 9000 }), async (dollars) => {
        const corrected = single(dollars * 100);
        const packet = await generateAmendmentPacket(corrected, { ...details, previouslyAdjusted: true, adjusted: single(225000) }, load);
        expect(packet.forms).toEqual(withInterest);
        expect(packet.removedForms).toEqual([]);
        expect(packet.report.rows[0]).toEqual({
          line: "1",
          originalCents: 225000,
          changeCents: (dollars - 2250) * 100,
          correctedCents: dollars * 100,
        });
        const pdf = await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest });
        expect([packet.pageCount, pdf.getPageCount()]).toEqual([6, 6]);
        const form = pdf.getForm();
        const text = (key: string) => form.getTextField(key).getText();
        expect(text(`${firstRow}f1_18[0]`)).toBe("2,250");
        expect(text(`${firstRow}f1_19[0]`)).toBe((dollars - 2250).toLocaleString("en-US"));
        expect(text(`${firstRow}f1_20[0]`)).toBe(dollars.toLocaleString("en-US"));
        const amount = dollars.toLocaleString("en-US");
        expect(text(`${firstPage}f1_59[0]`)).toBe(amount);
        expect(text(`${firstPage}f1_75[0]`)).toBe(amount);
        expect(text("f1040.topmostSubform[0].Page2[0].f2_01[0]")).toBe(amount);
        expect(text(`${schedule}f1_33[0]`)).toBe(amount);
      }),
      { numRuns: 4, seed: 104025 },
    );
  }, 60000);

  it("uses the adjusted schedule for selection, excluding unchanged detail despite a wage change", async () => {
    const packet = await generateAmendmentPacket(
      single(245000, "Bank", 4000000),
      { ...details, previouslyAdjusted: true, adjusted: single(245000, "Bank", 3900000) },
      load,
    );
    expect(packet.forms).toEqual(baseForms);
    expect(packet.removedForms).toEqual([]);
    const pdf = await PDFDocument.load(packet.pdf);
    expect([packet.pageCount, pdf.getPageCount()]).toEqual([5, 5]);
    const form = pdf.getForm();
    expect(form.getFields().some((f) => f.getName().startsWith("f1040sb."))).toBe(false);
    expect(form.getTextField(`${firstPage}f1_47[0]`).getText()).toBe("40,000");
    expect(form.getTextField(`${firstPage}f1_75[0]`).getText()).toBe("42,450");
    const [checklist] = await readPages(packet.pdf, ["last"]);
    for (const reminder of [/checklist/i, /sign/i, /pay/i, /voucher/i, /external documents/i, /W-2c/i, /1099-R/i])
      expect(checklist).toMatch(reminder);
    expect(packet.manualSteps.join(" ")).toMatch(/sign/i);
    expect(packet.warnings.join(" ")).toMatch(/draft/i);
  }, 30000);

  it("retains a changed payer even when all summary amounts stay fixed", async () => {
    const packet = await generateAmendmentPacket(single(210000, "Corrected Bank"), details, load);
    expect(packet.forms).toEqual(withInterest);
    expect(packet.report.rows.every((row) => row.changeCents === 0)).toBe(true);
    const pdf = await PDFDocument.load(packet.pdf);
    expect(pdf.getForm().getTextField(`${schedule}Line1_ReadOrder[0].f1_03[0]`).getText()).toBe("Corrected Bank");
  }, 30000);

  function overflowScheduleB(interestName: string, dividendDelta: number, idPrefix = "original") {
    return AuditInputSchema.parse({
      ...single(0),
      form1099Ints: Array.from({ length: 15 }, (_, index) => ({
        id: `${idPrefix}-interest-${index}`,
        payer: index === 14 ? interestName : `Bank ${index + 1}`,
        box1InterestCents: 20_000,
      })),
      form1099Divs: Array.from({ length: 16 }, (_, index) => ({
        id: `${idPrefix}-dividend-${index}`,
        payer: `Fund ${index + 1}`,
        box1aOrdinaryDividendsCents: 25_000 + (index === 14 ? dividendDelta : index === 15 ? -dividendDelta : 0),
      })),
    });
  }

  it.each([
    ["renamed interest payer", "Corrected Bank", 0],
    ["offsetting dividend amounts", "Original Bank", 500],
  ])(
    "retains Schedule B for an overflow correction: %s",
    async (_label, interestName, dividendDelta) => {
      const original = overflowScheduleB("Original Bank", 0);
      const packet = await generateAmendmentPacket(overflowScheduleB(interestName, dividendDelta), { ...details, original }, load);
      expect(packet.forms).toEqual(withInterest);
      expect(packet.removedForms).toEqual([]);
      expect(packet.report.rows.every((row) => row.changeCents === 0)).toBe(true);
      expect(packet.manualSteps.join(" ")).toMatch(/itemized continuation/i);
    },
    30000,
  );

  it("excludes an overflowing Schedule B when only source record IDs change", async () => {
    const original = overflowScheduleB("Original Bank", 0);
    const packet = await generateAmendmentPacket(overflowScheduleB("Original Bank", 0, "replacement"), { ...details, original }, load);
    expect(packet.forms).toEqual(baseForms);
    expect(packet.removedForms).toEqual([]);
    expect(packet.manualSteps.join(" ")).not.toMatch(/itemized continuation/i);
  }, 30000);

  it("carries a correction on the second 8949 sheet through Schedule D and the corrected 1040", async () => {
    function lots(lastProceeds: number) {
      return AuditInputSchema.parse({
        ...single(0),
        capitalLots: Array.from({ length: 12 }, (_, index) => ({
          id: `lot-${index}`,
          description: `Stock ${index + 1}`,
          source: "1099-b",
          broker: "Broker",
          term: "short",
          covered: false,
          dateAcquired: "01/15/2025",
          dateSold: "11/20/2025",
          proceedsCents: index === 11 ? lastProceeds : 120000,
          costBasisCents: 100000,
        })),
      });
    }
    const packet = await generateAmendmentPacket(lots(120100), { ...details, original: lots(120000) }, load);
    expect(packet.forms).toEqual([...baseForms, "f1040sd", "f8949"]);
    const pdf = await PDFDocument.load(packet.pdf);
    expect([packet.pageCount, pdf.getPageCount()]).toEqual([9, 9]);
    const form = pdf.getForm();
    expect(form.getTextField(`${firstPage}f1_70[0]`).getText()).toBe("2,401");
    expect(form.getTextField("f1040sd.topmostSubform[0].Page2[0].f2_1[0]").getText()).toBe("2,401");
    const sheetTotals = form.getFields().filter((f) => f.getName().startsWith("f8949") && f.getName().endsWith(".Page1[0].f1_95[0]"));
    expect(new Set(sheetTotals.map((f) => f.getName())).size).toBe(2);
    expect(form.getFields().some((f) => f.getName().startsWith("f8949.f8949"))).toBe(false);
    expect(sheetTotals.map((field) => (field instanceof PDFTextField ? field.getText() : undefined)).sort()).toEqual(["2,200", "201"]);
  }, 30000);

  it("emits continuation reminders and avoids double-prefixed fields for multi-copy Schedule C, Form 4562, and Form 6781 overflows", async () => {
    const requiredKeys = ["f1040s1", "f1040s2", "f1040sc", "f1040sse", "f4562", "f6781", "f8995"];
    if (!requiredKeys.every((key) => existsSync(asset(key)))) return;

    const makeExpenses = (prefix: string, count: number, baseCents: number) =>
      Array.from({ length: count }, (_, idx) => ({ description: `${prefix} expense ${idx + 1}`, amountCents: baseCents + idx * 100 }));

    const baseBusinessReturn = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 90_000_00, box2FedWithheldCents: 12_000_00 }],
      scheduleCBusinesses: [
        {
          owner: "primary",
          businessName: "Alpha Labs LLC",
          principalBusiness: "Software",
          grossReceiptsCents: 5_000_00,
          otherExpenses: makeExpenses("Alpha", 12, 10_000),
          startupCosts: {
            description: "Alpha Launch",
            totalCostCents: 14_000_00,
            placedInServiceDate: "2025-02-01",
            priorAmortizationCents: 0,
          },
        },
        {
          owner: "primary",
          businessName: "Beta Studio LLC",
          principalBusiness: "Design",
          grossReceiptsCents: 3_000_00,
          otherExpenses: makeExpenses("Beta", 3, 5_000),
          startupCosts: {
            description: "Beta Launch",
            totalCostCents: 17_000_00,
            placedInServiceDate: "2025-04-01",
            priorAmortizationCents: 0,
          },
        },
        {
          owner: "primary",
          businessName: "Gamma Ventures LLC",
          principalBusiness: "Consulting",
          grossReceiptsCents: 2_000_00,
          otherExpenses: [],
          startupCosts: {
            description: "Gamma Launch",
            totalCostCents: 21_000_00,
            placedInServiceDate: "2025-06-01",
            priorAmortizationCents: 0,
          },
        },
      ],
      form6781: {
        contracts: [
          { description: "ES Futures Q1", lossCents: 100_000, gainCents: 0 },
          { description: "NQ Futures Q2", lossCents: 0, gainCents: 300_000 },
          { description: "CL Futures Q3", lossCents: 50_000, gainCents: 0 },
          { description: "GC Futures Q4", lossCents: 0, gainCents: 200_000 },
        ],
      },
    });

    const correctedBusinessReturn = AuditInputSchema.parse({
      ...baseBusinessReturn,
      scheduleCBusinesses: (baseBusinessReturn.scheduleCBusinesses ?? []).map((biz, idx) =>
        idx === 0
          ? {
              ...biz,
              grossReceiptsCents: 5_500_00,
              startupCosts: biz.startupCosts ? { ...biz.startupCosts, totalCostCents: 16_000_00 } : undefined,
            }
          : biz,
      ),
      form6781: {
        contracts: [
          ...(baseBusinessReturn.form6781?.contracts ?? []),
          { description: "ZN Futures Q4", lossCents: 25_000, gainCents: 120_000 },
        ],
      },
    });

    const packet = await generateAmendmentPacket(correctedBusinessReturn, { ...details, original: baseBusinessReturn }, load);
    expect(packet.forms).toContain("f1040sc");
    expect(packet.forms).toContain("f4562");
    expect(packet.forms).toContain("f6781");
    expect(packet.manualSteps.some((step) => /continuation statement for Schedule C/i.test(step))).toBe(true);
    expect(packet.manualSteps.some((step) => /continuation statement for Form 4562/i.test(step))).toBe(true);
    expect(packet.manualSteps.some((step) => /continuation statement for Form 6781/i.test(step))).toBe(true);

    const pdf = await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest });
    const fieldNames = pdf
      .getForm()
      .getFields()
      .map((field) => field.getName());
    expect(fieldNames.some((name) => name.startsWith("f1040sc.f1040sc"))).toBe(false);
    expect(fieldNames.some((name) => name.startsWith("f1040sc.topmostSubform[0]."))).toBe(true);
    expect(fieldNames.some((name) => name.startsWith("f1040sc_primary_biz2.topmostSubform[0]."))).toBe(true);
    expect(fieldNames.some((name) => name.startsWith("f4562.topmostSubform[0]."))).toBe(true);
    expect(fieldNames.some((name) => name.startsWith("f6781.topmostSubform[0]."))).toBe(true);
  }, 60000);

  it("flags a removed schedule without inserting a blank copy", async () => {
    const packet = await generateAmendmentPacket(single(0), details, load);
    expect(packet.forms).toEqual(baseForms);
    expect(packet.removedForms).toEqual(["f1040sb"]);
    const pdf = await PDFDocument.load(packet.pdf);
    expect([packet.pageCount, pdf.getPageCount()]).toEqual([5, 5]);
    expect(
      pdf
        .getForm()
        .getFields()
        .some((f) => f.getName().startsWith("f1040sb.")),
    ).toBe(false);
    expect(pdf.getForm().getTextField(`${firstRow}f1_19[0]`).getText()).toBe("(2,100)");
  }, 30000);

  it("matches QSS checkbox and whole-dollar formatting between Form 1040-X and attached Form 1040", async () => {
    const qssOriginal = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      state: "none",
      roundingMode: "wholeDollar",
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: 8000000, box2FedWithheldCents: 600000 }],
    });
    const qssCorrected = AuditInputSchema.parse({
      ...qssOriginal,
      w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: 8750000, box2FedWithheldCents: 600000 }],
    });
    const packet = await generateAmendmentPacket(qssCorrected, { ...details, original: qssOriginal }, load);
    const pdf = await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest });
    const form = pdf.getForm();
    expect(form.getCheckBox("f1040x.topmostSubform[0].Page1[0].c1_3[4]").isChecked()).toBe(true);
    expect(form.getCheckBox("f1040x.topmostSubform[0].Page1[0].c1_3[1]").isChecked()).toBe(false);
    expect(form.getCheckBox(`f1040.${FORM_1040_FIELDS.filingStatusQss}`).isChecked()).toBe(true);
    expect(form.getCheckBox(`f1040.${FORM_1040_FIELDS.filingStatusMfj}`).isChecked()).toBe(false);
    expect(form.getTextField(`${firstRow}f1_20[0]`).getText()).toBe("87,500");
    expect(form.getTextField(`${firstPage}f1_75[0]`).getText()).toBe("87,500");
  }, 30000);

  it("never substitutes a partial packet when a changed schedule is unavailable", async () => {
    await expect(
      generateAmendmentPacket(single(230000), details, async (key) => (key === "f1040sb" ? undefined : load(key))),
    ).rejects.toThrow(/f1040sb/i);
  }, 30000);

  it("emits a standalone Form 1040-X draft plus checklist for non-2025 years without loading 2025 supporting or state templates", async () => {
    for (const taxYear of [2022, 2024, 2026] as const) {
      const requested: string[] = [];
      const trackingLoader = async (key: string) => {
        requested.push(key);
        return load(key);
      };
      const original = AuditInputSchema.parse({
        taxYear,
        filingStatus: "single",
        state: "CA",
        roundingMode: "wholeDollar",
        federalDependentCredits: { dependents: [] },
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 210000 }],
      });
      const corrected = AuditInputSchema.parse({ ...original, form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 250000 }] });
      const packet = await generateAmendmentPacket(corrected, { ...details, original }, trackingLoader);
      expect(requested).toEqual(["f1040x"]);
      expect(packet.forms).toEqual(["f1040x"]);
      expect(packet.removedForms).toEqual([]);
      expect(packet.report.taxYear).toBe(taxYear);
      expect(packet.warnings.some((w) => w.includes("only available for tax years 2025"))).toBe(true);
      const [first, second, checklistPage] = await readPages(packet.pdf, [1, 2, "last"]);
      for (const page of [first, second]) expect(page).toContain("DRAFT - INCOMPLETE - NOT FOR FILING");
      expect(checklistPage).toContain(`${taxYear} Form 1040-X | Pre-filing review and attachment checklist`);
      expect(checklistPage).toContain("Included forms: f1040x.");
      const form = (await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      expect(form.getTextField("f1040x.topmostSubform[0].Page1[0].f1_01[0]").getText()).toBe(String(taxYear));
      expect(packet.statePackets.every((sp) => sp.tier === "worksheet" && sp.templateKeys.length === 0)).toBe(true);
    }
  }, 30000);
});
