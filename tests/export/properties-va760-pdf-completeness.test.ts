import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { boundarySampleForWidget } from "../../scripts/verify/audit-pdf-visuals-boundary.js";
import { fillStatePlanSpecs, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type Year = 2025 | 2026;
type Status = "single" | "mfj" | "mfs" | "hoh";

const templatePath = (year: Year): string => resolve(process.cwd(), `assets/forms/${year}/states/va_760.pdf`);
const HAS_TEMPLATES = existsSync(templatePath(2025)) && existsSync(templatePath(2026));

interface Household {
  year: Year;
  status: Status;
  primaryWages: number;
  spouseWages: number;
  primaryWithholding: number;
  spouseWithholding: number;
  primaryAge: number;
  spouseAge: number;
  primaryBlind: boolean;
  spouseBlind: boolean;
  dependents: number;
  itemizedMortgage?: number;
}

const BASE: Household = {
  year: 2025,
  status: "mfj",
  primaryWages: 90_000,
  spouseWages: 60_000,
  primaryWithholding: 4_000,
  spouseWithholding: 2_500,
  primaryAge: 40,
  spouseAge: 40,
  primaryBlind: false,
  spouseBlind: false,
  dependents: 0,
};

function draftOf(h: Household): TaxReturnInputDraft {
  const w2 = (owner: "primary" | "spouse", wages: number, withheld: number) => ({
    id: owner,
    employer: "Co",
    owner,
    box1WagesCents: wages * 100,
    box2FedWithheldCents: 0,
    state: "VA",
    box17StateWithheldCents: withheld * 100,
  });
  return {
    taxYear: h.year,
    filingStatus: h.status,
    state: "VA",
    primaryAge: h.primaryAge,
    spouseAge: h.spouseAge,
    primaryBlind: h.primaryBlind,
    spouseBlind: h.spouseBlind,
    federalDependentCredits: { dependents: Array.from({ length: h.dependents }, () => ({ age: 8, qualifyingChildUnder17: true })) },
    ...(h.itemizedMortgage ? { scheduleA: { mortgageInterestCents: h.itemizedMortgage * 100 } } : {}),
    w2s: [
      w2("primary", h.primaryWages, h.primaryWithholding),
      ...(h.status === "mfj" ? [w2("spouse", h.spouseWages, h.spouseWithholding)] : []),
    ],
  };
}

async function exportVa760(h: Household) {
  const draft = draftOf(h);
  const result = calculateReturn(draft);
  const [plan] = planStatePdfExports(draft, result);
  if (!plan) throw new Error("missing VA plan");
  const filled = await fillStatePlanSpecs(
    plan,
    draft,
    result,
    { va_760: new Uint8Array(readFileSync(templatePath(h.year))) },
    { includeForms: true, flatten: false, strict: true },
  );
  expect(filled.unmappedFields).toEqual([]);
  const bytes = filled.entries[0]?.savedBytes;
  if (!bytes) throw new Error("missing VA PDF bytes");
  const form = (await PDFDocument.load(bytes)).getForm();
  const text = (name: string): string => {
    const field = form.getField(name);
    if (!(field instanceof PDFTextField)) throw new Error(`${name} is not a text field`);
    return field.getText() ?? "";
  };
  const hoh = form.getField("Federal Head of household");
  return {
    text,
    amount: (name: string): number => Number(text(name) || "0"),
    headOfHousehold: hoh instanceof PDFCheckBox && hoh.isChecked(),
    lines: plan.stateReturn.lines,
  };
}

function rateScheduleTax(taxable: number): number {
  if (taxable <= 3_000) return taxable * 0.02;
  if (taxable <= 5_000) return 60 + (taxable - 3_000) * 0.03;
  if (taxable <= 17_000) return 120 + (taxable - 5_000) * 0.05;
  return 720 + (taxable - 17_000) * 0.0575;
}

const households: fc.Arbitrary<Household> = fc.record({
  year: fc.constantFrom<Year>(2025, 2026),
  status: fc.constantFrom<Status>("single", "mfj", "mfs", "hoh"),
  primaryWages: fc.oneof(fc.integer({ min: 9_000, max: 30_000 }), fc.integer({ min: 40_000, max: 200_000 })),
  spouseWages: fc.integer({ min: 1_000, max: 120_000 }),
  primaryWithholding: fc.integer({ min: 0, max: 8_000 }),
  spouseWithholding: fc.integer({ min: 0, max: 6_000 }),
  primaryAge: fc.constantFrom(35, 64, 65, 72),
  spouseAge: fc.constantFrom(35, 65, 80),
  primaryBlind: fc.boolean(),
  spouseBlind: fc.boolean(),
  dependents: fc.integer({ min: 0, max: 3 }),
});

describe.skipIf(!HAS_TEMPLATES)("VA Form 760 PDF completeness", () => {
  it("prints filing status, exemptions, the deduction chain and the withholding split on the official PDF", async () => {
    await fc.assert(
      fc.asyncProperty(households, async (h) => {
        const pdf = await exportVa760(h);
        const joint = h.status === "mfj";
        const count = 1 + Number(joint) + h.dependents;

        expect(pdf.text("Filing Status")).toBe(joint ? "2" : h.status === "mfs" ? "3" : "1");
        expect(pdf.headOfHousehold).toBe(h.status === "hoh");
        expect(pdf.text("Spouse if Filing Status 2")).toBe(joint ? "1" : "");
        expect(pdf.amount("Dependents")).toBe(h.dependents);
        expect(pdf.amount("Total Exemptions Section A")).toBe(count);
        expect(pdf.amount("Total Exemptions Dollar Amount Section A")).toBe(930 * count);

        const aged = Number(h.primaryAge >= 65) + Number(joint && h.spouseAge >= 65);
        const blind = Number(h.primaryBlind) + Number(joint && h.spouseBlind);
        const tookCredit = pdf.amount("23. Tax Credit for Low Income or Earned Income") > 0;
        const boxesB = tookCredit ? 0 : aged + blind;
        expect(pdf.amount("Total Exemptions Section B")).toBe(boxesB);
        expect(pdf.amount("Total Exemption Dollar Amount Section B")).toBe(800 * boxesB);
        expect(pdf.amount("You over 65")).toBe(Number(boxesB > 0 && h.primaryAge >= 65));
        expect(pdf.amount("Spouse over 65")).toBe(Number(boxesB > 0 && joint && h.spouseAge >= 65));
        expect(pdf.amount("You Blind")).toBe(Number(boxesB > 0 && h.primaryBlind));
        expect(pdf.amount("Spouse Blind")).toBe(Number(boxesB > 0 && joint && h.spouseBlind));

        const income = h.primaryWages + (joint ? h.spouseWages : 0);
        expect(pdf.amount("3. Add Lines 1 and 2")).toBe(income);
        const age = pdf.amount("4. Total Age Deduction");
        expect(pdf.amount("You Age Deduction") + pdf.amount("Spouse Age Deduction")).toBe(age);
        expect(pdf.amount("8. Add lines 4,5,6 and 7")).toBe(age);
        expect(pdf.amount("9. Virginia Adjusted Gross Income")).toBe(income - age);

        expect(pdf.text("10. Itemized Deductions")).toBe("");
        const standard = pdf.amount("11. Standard Deduction");
        expect(standard).toBe(joint ? 17_500 : 8_750);
        const exemptions = 930 * count + 800 * boxesB;
        expect(pdf.amount("12. Total Exemptions Section A plus Section B above")).toBe(exemptions);
        expect(pdf.amount("14. Add Lines 10,11, 12 and 13")).toBe(standard + exemptions + pdf.amount("13 Total Deductions"));

        const taxable = pdf.amount("15. Virginia Taxable income");
        const tax = pdf.amount("16. Amount of tax");
        const sta = pdf.amount("17a Spouse Tax Adjustment Dollar Amount");
        const belowThreshold = income - age < (joint ? 23_900 : 11_950);
        const expectedTax = belowThreshold ? 0 : rateScheduleTax(Math.max(0, taxable));
        expect(Math.abs(tax - expectedTax)).toBeLessThanOrEqual(2);
        expect(pdf.amount("18. Net Amount of Tax")).toBe(Math.max(0, tax - sta));

        expect(pdf.amount("19a Your Virginia Witholding")).toBe(h.primaryWithholding);
        expect(pdf.amount("19b Spouse's Virginia Witholding")).toBe(joint ? h.spouseWithholding : 0);
      }),
      {
        numRuns: 60,
        seed: 0x760,
        examples: [
          [{ ...BASE, primaryWages: 14_000, spouseWages: 10_000, primaryAge: 70, spouseBlind: true, dependents: 3 }],
          [{ ...BASE, status: "single", primaryWages: 13_000, primaryAge: 66 }],
          [{ ...BASE, year: 2026, spouseAge: 66, primaryBlind: true }],
        ],
      },
    );
  }, 180_000);

  it("enters the spouse's own VAGI on line 17 and the capped adjustment on line 17a", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Year>(2025, 2026),
        fc.integer({ min: 30_000, max: 150_000 }),
        fc.integer({ min: 20_000, max: 150_000 }),
        async (year, primaryWages, spouseWages) => {
          const pdf = await exportVa760({ ...BASE, year, primaryWages, spouseWages });
          expect(pdf.amount("17. Spouse Tax Adjustment")).toBe(spouseWages);
          const sta = pdf.amount("17a Spouse Tax Adjustment Dollar Amount");
          expect(sta).toBeGreaterThan(0);
          expect(sta).toBeLessThanOrEqual(259);
          expect(pdf.amount("18. Net Amount of Tax")).toBe(pdf.amount("16. Amount of tax") - sta);
          expect(pdf.lines.find((row) => row.line === "17a")?.amountCents).toBe(spouseWages * 100);
        },
      ),
      { numRuns: 15, seed: 0x17a },
    );
  }, 120_000);

  it("leaves line 17 and 17a blank when no spouse tax adjustment applies", async () => {
    const pdf = await exportVa760({ ...BASE, status: "single" });
    expect(pdf.text("17. Spouse Tax Adjustment")).toBe("");
    expect(pdf.text("17a Spouse Tax Adjustment Dollar Amount")).toBe("");
  });

  it("splits the line 4 age deduction between the You and Spouse boxes as the Form 760 worksheet does", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 20_000, max: 60_000 }),
        fc.constantFrom(40, 68, 90),
        fc.constantFrom(40, 68, 90),
        async (half, primaryAge, spouseAge) => {
          const pdf = await exportVa760({ ...BASE, primaryWages: half, spouseWages: half, primaryAge, spouseAge });
          const incomeBased = [primaryAge, spouseAge].filter((years) => years === 68).length;
          const pool = Math.max(0, 12_000 * incomeBased - Math.max(0, 2 * half - 75_000));
          const share = (years: number): number => (years >= 87 ? 12_000 : years === 68 ? Math.round(pool / incomeBased) : 0);
          expect(pdf.amount("You Age Deduction")).toBe(share(primaryAge));
          expect(pdf.amount("Spouse Age Deduction")).toBe(share(spouseAge));
        },
      ),
      { numRuns: 25, seed: 0x65 },
    );
  }, 120_000);

  it("puts itemized deductions on line 10 and leaves line 11 blank", async () => {
    const pdf = await exportVa760({ ...BASE, status: "single", primaryWages: 200_000, itemizedMortgage: 30_000 });
    expect(pdf.amount("10. Itemized Deductions")).toBe(30_000);
    expect(pdf.text("11. Standard Deduction")).toBe("");
  });

  it("reconciles joint withholding lines 19a and 19b identically in cents mode", async () => {
    const draft: TaxReturnInputDraft = {
      ...draftOf({ ...BASE, primaryWithholding: 0, spouseWithholding: 0 }),
      roundingMode: "cents",
      w2s: [
        {
          id: "primary",
          employer: "Co",
          owner: "primary",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 0,
          state: "VA",
          box17StateWithheldCents: 400_010,
        },
        {
          id: "spouse",
          employer: "Co",
          owner: "spouse",
          box1WagesCents: 4_000_000,
          box2FedWithheldCents: 0,
          state: "VA",
          box17StateWithheldCents: 250_040,
        },
      ],
    };
    const result = calculateReturn(draft);
    const [plan] = planStatePdfExports(draft, result);
    if (!plan) throw new Error("missing VA plan");
    const filled = await fillStatePlanSpecs(
      plan,
      draft,
      result,
      { va_760: new Uint8Array(readFileSync(templatePath(2025))) },
      { includeForms: true, flatten: false, strict: true },
    );
    expect(filled.unmappedFields).toEqual([]);
    const bytes = filled.entries[0]?.savedBytes;
    if (!bytes) throw new Error("missing VA PDF bytes");
    const form = (await PDFDocument.load(bytes)).getForm();
    const amount = (name: string): number => {
      const field = form.getField(name);
      if (!(field instanceof PDFTextField)) throw new Error(`${name} is not a text field`);
      return Number((field.getText() ?? "").replaceAll(",", "")) || 0;
    };
    const primary = amount("19a Your Virginia Witholding");
    const spouse = amount("19b Spouse's Virginia Witholding");
    expect(primary).toBe(4_001);
    expect(spouse).toBe(2_500);
    expect(primary + spouse).toBe(amount("26. Add Lines 19a Through 25"));
  });
});

describe("PDF visual audit boundary sample", () => {
  it("never probes a widget with more characters than its maxLength admits", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 20 }), async (maxLength) => {
        const sample = boundarySampleForWidget({ maxLength }, (text, size) => text.length * size, 10);
        expect(sample.length).toBeLessThanOrEqual(maxLength);
        expect(sample.replaceAll(",", "").length).toBe(Math.min(maxLength === 1 ? 1 : 7, maxLength));
      }),
    );
  });
});
