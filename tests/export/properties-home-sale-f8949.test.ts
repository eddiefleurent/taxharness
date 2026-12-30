import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import {
  capitalFormsNeeded,
  printedScheduleD,
  scheduleDForm8949Lots,
  scheduleDForm8949Pages,
  shouldAttachForm8949,
  shouldAttachScheduleD,
} from "../../src/export/federal/capital-form-amounts.js";
import { mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import {
  FORM_8949_PART2_BOX_FIELDS,
  FORM_8949_ROWS_PER_PAGE,
  FORM_8949_TOTAL_FIELDS,
  form8949RowFields,
  mapForm8949Sheets,
  mapScheduleDFields,
  SCHEDULE_D_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { buildPaperPacketAttachments } from "../../src/export/filing-plan/filing-plan-attachments.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { comparablePacketLines } from "../../src/tax/index.js";

const HOME_SALE_DESCRIPTION = "Sale of main home (Sec. 121)";

function parseCents(text: string | undefined): number {
  if (!text) return 0;
  const negative = text.startsWith("-") || text.startsWith("(");
  const [whole = "0", fraction = ""] = text.replace(/[(),]/g, "").replace("-", "").split(".");
  const magnitude = Number(whole) * 100 + Number(`${fraction}00`.slice(0, 2));
  return negative ? -magnitude : magnitude;
}

function baseDraft(roundingMode: RoundingMode, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode,
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_000_000 }],
    ...overrides,
  };
}

interface OtherLot {
  term: "short" | "long";
  covered: boolean;
  reportedOn1099B: boolean;
  proceedsDollars: number;
  basisDollars: number;
}

interface TaxableHomeSaleCase {
  mode: "long_full" | "short_partial" | "short_none";
  roundingMode: RoundingMode;
  basisDollars: number;
  sellingExpensesDollars: number;
  gainDollars: number;
  section1250Dollars: number;
  otherLots: OtherLot[];
}

const taxableHomeSaleCase = fc.record<TaxableHomeSaleCase>({
  mode: fc.constantFrom("long_full", "short_partial", "short_none"),
  roundingMode: fc.constantFrom("cents", "wholeDollar"),
  basisDollars: fc.integer({ min: 100_000, max: 500_000 }),
  sellingExpensesDollars: fc.integer({ min: 0, max: 20_000 }),
  gainDollars: fc.integer({ min: 300_000, max: 800_000 }),
  section1250Dollars: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 20_000 })),
  otherLots: fc.array(
    fc.record<OtherLot>({
      term: fc.constantFrom("short", "long"),
      covered: fc.boolean(),
      reportedOn1099B: fc.boolean(),
      proceedsDollars: fc.integer({ min: 1_000, max: 100_000 }),
      basisDollars: fc.integer({ min: 0, max: 100_000 }),
    }),
    { minLength: 0, maxLength: 3 },
  ),
});

describe("property: Form 8949 Code H reporting for taxable IRC section 121 home sales", () => {
  it("attaches Form 8949 with a Box F or Box C Code H row that ties out to Schedule D without double-counting", async () => {
    await fc.assert(
      fc.property(taxableHomeSaleCase, (c) => {
        const basisCents = c.basisDollars * 100;
        const sellingExpensesCents = c.sellingExpensesDollars * 100;
        const gainCents = c.gainDollars * 100;
        const section1250Cents = c.section1250Dollars * 100;
        const isLong = c.mode === "long_full";
        const ownershipMonths = isLong ? 36 : c.mode === "short_partial" ? 12 : 6;
        const partialReason = c.mode === "short_partial" ? ("job_change" as const) : ("none" as const);
        const otherLots = c.otherLots.map((lot, index) => ({
          id: `other-${index}`,
          source: "1099-b" as const,
          broker: "Broker",
          description: `Other lot ${index + 1}`,
          term: lot.term,
          covered: lot.covered,
          reportedOn1099B: lot.reportedOn1099B,
          dateAcquired: lot.term === "long" ? "2020-01-02" : "2025-01-02",
          dateSold: "2025-06-15",
          proceedsCents: lot.proceedsDollars * 100,
          costBasisCents: lot.basisDollars * 100,
          washSaleDisallowedCents: 0,
        }));
        const draft = baseDraft(c.roundingMode, {
          homeSale: {
            salePriceCents: basisCents + sellingExpensesCents + gainCents,
            sellingExpensesCents,
            adjustedBasisCents: basisCents,
            unrecapturedSection1250GainCents: section1250Cents,
            ownershipMonths,
            useMonths: ownershipMonths,
            partialExclusionReason: partialReason,
          },
          capitalLots: otherLots,
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);

        const capCents = c.mode === "long_full" ? 25_000_000 : c.mode === "short_partial" ? 12_500_000 : 0;
        const amountRealizedCents = basisCents + gainCents;
        const realizedGainCents = gainCents;
        const taxableSection1250Cents = Math.min(realizedGainCents, section1250Cents);
        const excludableCents = realizedGainCents - taxableSection1250Cents;
        const excludedCents = Math.min(excludableCents, capCents);
        const taxableCents = realizedGainCents - excludedCents;
        const homeSale = result.federal.individualBreaks?.homeSale;
        expect(homeSale?.excludedGainCents).toBe(excludedCents);
        expect(homeSale?.isShortTerm).toBe(!isLong);
        expect(result.federal.scheduleD.homeSaleShortTermGainCents ?? 0).toBe(isLong ? 0 : taxableCents);
        expect(result.federal.scheduleD.homeSaleTaxableGainCents ?? 0).toBe(isLong ? taxableCents : 0);

        expect(capitalFormsNeeded(draft, result)).toEqual({ scheduleD: true, form8949: true });
        expect(shouldAttachForm8949(input, result)).toBe(true);
        expect(shouldAttachScheduleD(input, result)).toBe(true);
        const attachments = buildPaperPacketAttachments(input, result);
        expect(attachments.some((line) => line.startsWith("Form 8949"))).toBe(true);
        expect(attachments.some((line) => line.startsWith("Schedule D"))).toBe(true);

        const homeSaleBox = isLong ? ("F" as const) : ("C" as const);
        const homeSalePart = isLong ? (2 as const) : (1 as const);
        const sameBoxOtherLots = otherLots.filter((lot) => !lot.reportedOn1099B && lot.term === (isLong ? "long" : "short"));
        const expectedBoxProceeds = amountRealizedCents + sameBoxOtherLots.reduce((sum, lot) => sum + lot.proceedsCents, 0);
        const expectedBoxBasis = basisCents + sameBoxOtherLots.reduce((sum, lot) => sum + lot.costBasisCents, 0);
        const expectedBoxAdjustment = 0 - excludedCents;
        const expectedBoxGain = taxableCents + sameBoxOtherLots.reduce((sum, lot) => sum + lot.proceedsCents - lot.costBasisCents, 0);

        const printed = printedScheduleD(input, result.federal);
        const tieLine = isLong ? printed.line10 : printed.line3;
        expect(tieLine.count).toBe(1 + sameBoxOtherLots.length);
        expect(tieLine.totals).toEqual({
          proceedsCents: expectedBoxProceeds,
          basisCents: expectedBoxBasis,
          adjustmentCents: expectedBoxAdjustment,
          gainLossCents: expectedBoxGain,
        });

        const expectedLongGain =
          otherLots.filter((lot) => lot.term === "long").reduce((sum, lot) => sum + lot.proceedsCents - lot.costBasisCents, 0) +
          (isLong ? taxableCents : 0);
        const expectedShortGain =
          otherLots.filter((lot) => lot.term === "short").reduce((sum, lot) => sum + lot.proceedsCents - lot.costBasisCents, 0) +
          (isLong ? 0 : taxableCents);
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(expectedLongGain);
        expect(result.federal.scheduleD.netShortTermGainLossCents).toBe(expectedShortGain);
        expect(printed.line15Cents).toBe(result.federal.scheduleD.netLongTermGainLossCents);
        expect(printed.line7Cents).toBe(result.federal.scheduleD.netShortTermGainLossCents);
        if (isLong) {
          expect(printed.line15Cents).toBe(
            printed.line8b.totals.gainLossCents + printed.line9.totals.gainLossCents + printed.line10.totals.gainLossCents,
          );
        } else {
          expect(printed.line7Cents).toBe(
            printed.line1b.totals.gainLossCents + printed.line2.totals.gainLossCents + printed.line3.totals.gainLossCents,
          );
        }

        const { sheets, warnings } = mapForm8949Sheets(input, result);
        expect(warnings).toEqual([]);
        const totalFields =
          homeSalePart === 1
            ? {
                proceeds: FORM_8949_TOTAL_FIELDS.part1Proceeds,
                basis: FORM_8949_TOTAL_FIELDS.part1Basis,
                adjustments: FORM_8949_TOTAL_FIELDS.part1Adjustments,
                gainLoss: FORM_8949_TOTAL_FIELDS.part1GainLoss,
              }
            : {
                proceeds: FORM_8949_TOTAL_FIELDS.part2Proceeds,
                basis: FORM_8949_TOTAL_FIELDS.part2Basis,
                adjustments: FORM_8949_TOTAL_FIELDS.part2Adjustments,
                gainLoss: FORM_8949_TOTAL_FIELDS.part2GainLoss,
              };
        let boxProceeds = 0;
        let boxBasis = 0;
        let boxAdjustment = 0;
        let boxGain = 0;
        let homeSaleRowFieldCount = 0;
        let observedCode: string | undefined;
        let observedAdjustment: string | undefined;
        for (const sheet of sheets) {
          const section = homeSalePart === 1 ? sheet.part1 : sheet.part2;
          if (!section || section.box !== homeSaleBox) continue;
          boxProceeds += parseCents(section.fields.text[totalFields.proceeds]);
          boxBasis += parseCents(section.fields.text[totalFields.basis]);
          boxAdjustment += parseCents(section.fields.text[totalFields.adjustments]);
          boxGain += parseCents(section.fields.text[totalFields.gainLoss]);
          for (let rowIndex = 0; rowIndex < FORM_8949_ROWS_PER_PAGE; rowIndex++) {
            const row = form8949RowFields(homeSalePart, rowIndex);
            if (section.fields.text[row.description] !== HOME_SALE_DESCRIPTION) continue;
            homeSaleRowFieldCount += 1;
            const proceeds = parseCents(section.fields.text[row.proceeds]);
            const basis = parseCents(section.fields.text[row.basis]);
            observedCode = section.fields.text[row.code];
            observedAdjustment = section.fields.text[row.adjustment];
            const adjustment = parseCents(observedAdjustment);
            const gainLoss = parseCents(section.fields.text[row.gainLoss]);
            expect(section.fields.text[row.dateAcquired]).toBe("");
            expect(section.fields.text[row.dateSold]).toBe("");
            expect(section.fields.text[row.dateSold]).not.toBe("12/31/2025");
            expect(proceeds).toBe(amountRealizedCents);
            expect(basis).toBe(basisCents);
            expect(proceeds - basis + adjustment).toBe(taxableCents);
            expect(gainLoss).toBe(taxableCents);
            expect(observedCode).toBe(excludedCents > 0 ? "H" : undefined);
            expect(adjustment).toBe(0 - excludedCents);
          }
        }
        expect(homeSaleRowFieldCount).toBe(1);
        expect(observedCode).toBe(excludedCents > 0 ? "H" : undefined);
        expect(observedAdjustment === undefined).toBe(excludedCents === 0);
        expect(boxProceeds).toBe(expectedBoxProceeds);
        expect(boxBasis).toBe(expectedBoxBasis);
        expect(boxAdjustment).toBe(expectedBoxAdjustment);
        expect(boxGain).toBe(expectedBoxGain);
        expect({ proceedsCents: boxProceeds, basisCents: boxBasis, adjustmentCents: boxAdjustment, gainLossCents: boxGain }).toEqual(
          tieLine.totals,
        );
      }),
      { numRuns: 60 },
    );
  });

  it("never attaches Form 8949 or Schedule D for a fully excluded section 121 home sale", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom("cents", "wholeDollar"),
        fc.integer({ min: 50_000, max: 400_000 }),
        fc.integer({ min: 0, max: 20_000 }),
        fc.integer({ min: 1, max: 250_000 }),
        (roundingMode, basisDollars, sellingExpensesDollars, gainDollars) => {
          const basisCents = basisDollars * 100;
          const sellingExpensesCents = sellingExpensesDollars * 100;
          const gainCents = gainDollars * 100;
          const draft = baseDraft(roundingMode, {
            homeSale: {
              salePriceCents: basisCents + sellingExpensesCents + gainCents,
              sellingExpensesCents,
              adjustedBasisCents: basisCents,
              ownershipMonths: 36,
              useMonths: 36,
            },
          });
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          expect(result.invariants).toEqual([]);
          expect(result.federal.individualBreaks?.homeSale?.excludedGainCents).toBe(gainCents);
          expect(result.federal.individualBreaks?.homeSale?.taxableCapitalGainCents).toBe(0);
          expect(result.federal.scheduleD.homeSaleShortTermGainCents ?? 0).toBe(0);
          expect(result.federal.scheduleD.homeSaleTaxableGainCents ?? 0).toBe(0);

          expect(shouldAttachForm8949(input, result)).toBe(false);
          expect(shouldAttachScheduleD(input, result)).toBe(false);
          expect(capitalFormsNeeded(draft, result)).toEqual({ scheduleD: false, form8949: false });
          expect(scheduleDForm8949Lots(input, result.federal)).toEqual([]);
          expect(scheduleDForm8949Pages(input, result.federal).short).toEqual([]);
          expect(scheduleDForm8949Pages(input, result.federal).long).toEqual([]);
          expect(mapForm8949Sheets(input, result).sheets).toEqual([]);
          const attachments = buildPaperPacketAttachments(input, result);
          expect(attachments.some((line) => line.startsWith("Form 8949"))).toBe(false);
          expect(attachments.some((line) => line.startsWith("Schedule D"))).toBe(false);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("projects home-sale-only Form 8949 box totals for the second opinion", () => {
    fc.assert(
      fc.property(
        fc.record({
          mode: fc.constantFrom("long" as const, "short" as const),
          roundingMode: fc.constantFrom("cents" as const, "wholeDollar" as const),
          basisDollars: fc.integer({ min: 100_000, max: 500_000 }),
          gainDollars: fc.integer({ min: 250_001, max: 800_000 }),
        }),
        ({ mode, roundingMode, basisDollars, gainDollars }) => {
          const isLong = mode === "long";
          const draft = baseDraft(roundingMode, {
            homeSale: {
              salePriceCents: (basisDollars + gainDollars) * 100,
              adjustedBasisCents: basisDollars * 100,
              ownershipMonths: isLong ? 36 : 6,
              useMonths: isLong ? 36 : 6,
              ...(isLong ? {} : { isShortTerm: true }),
            },
          });
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          expect(result.invariants).toEqual([]);
          const box = isLong ? "F" : "C";
          const excludedCents = isLong ? 25_000_000 : 0;
          const gainCents = gainDollars * 100;
          expect(comparablePacketLines(input, result).filter((row) => row.form === "Form 8949")).toEqual([
            { form: "Form 8949", line: `${box}.d`, amountCents: (basisDollars + gainDollars) * 100 },
            { form: "Form 8949", line: `${box}.e`, amountCents: basisDollars * 100 },
            { form: "Form 8949", line: `${box}.g`, amountCents: isLong ? -25_000_000 : 0 },
            { form: "Form 8949", line: `${box}.h`, amountCents: gainCents - excludedCents },
          ]);
        },
      ),
      { numRuns: 40 },
    );
  });
});

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const REQUIRED_TEMPLATE_KEYS = ["f1040", "f1040sb", "f1040sd", "f8949"] as const;
const HAS_TEMPLATES = REQUIRED_TEMPLATE_KEYS.every((key) => existsSync(resolve(FORMS_DIR, `${key}.pdf`)));

function loadTemplates(): OfficialIrsTemplates {
  return Object.fromEntries(
    REQUIRED_TEMPLATE_KEYS.map((key) => [key, new Uint8Array(readFileSync(resolve(FORMS_DIR, `${key}.pdf`)))]),
  ) as OfficialIrsTemplates;
}

describe.skipIf(!HAS_TEMPLATES)("official 2025 Form 8949 Code H home sale packet", () => {
  it("fills Box F Code H with the exclusion adjustment and reconciles Schedule D line 10", async () => {
    const draft = baseDraft("wholeDollar", {
      homeSale: { salePriceCents: 68_000_000, adjustedBasisCents: 36_000_000, ownershipMonths: 36, useMonths: 36 },
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleD.homeSaleTaxableGainCents).toBe(7_000_000);

    const packet = await generateValidatedFilingPacket(result, { input: draft, officialTemplates: loadTemplates(), strict: true });
    expect(packet.fieldCounts.f8949).toBeGreaterThan(0);
    expect(packet.form8949PageIndices?.length ?? 0).toBeGreaterThan(0);
    expect(packet.warnings.filter((warning) => warning.includes("truncated text in field"))).toEqual([]);

    const merged = (await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    const row = form8949RowFields(2, 0);
    expect(merged.getTextField(`f8949.${row.description}`).getText()).toBe(HOME_SALE_DESCRIPTION);
    expect(merged.getTextField(`f8949.${row.dateAcquired}`).getText() ?? "").toBe("");
    expect(merged.getTextField(`f8949.${row.dateSold}`).getText() ?? "").toBe("");
    expect(merged.getTextField(`f8949.${row.dateSold}`).getText() ?? "").not.toBe("12/31/2025");
    expect(parseCents(merged.getTextField(`f8949.${row.proceeds}`).getText())).toBe(68_000_000);
    expect(parseCents(merged.getTextField(`f8949.${row.basis}`).getText())).toBe(36_000_000);
    expect(merged.getTextField(`f8949.${row.code}`).getText()).toBe("H");
    expect(parseCents(merged.getTextField(`f8949.${row.adjustment}`).getText())).toBe(-25_000_000);
    expect(parseCents(merged.getTextField(`f8949.${row.gainLoss}`).getText())).toBe(7_000_000);
    expect(merged.getCheckBox(`f8949.${FORM_8949_PART2_BOX_FIELDS.F}`).isChecked()).toBe(true);
    expect(parseCents(merged.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part2Proceeds}`).getText())).toBe(68_000_000);
    expect(parseCents(merged.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part2Basis}`).getText())).toBe(36_000_000);
    expect(parseCents(merged.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part2Adjustments}`).getText())).toBe(-25_000_000);
    expect(parseCents(merged.getTextField(`f8949.${FORM_8949_TOTAL_FIELDS.part2GainLoss}`).getText())).toBe(7_000_000);

    expect(parseCents(merged.getTextField(`f1040sd.${SCHEDULE_D_FIELDS.line10Proceeds}`).getText())).toBe(68_000_000);
    expect(parseCents(merged.getTextField(`f1040sd.${SCHEDULE_D_FIELDS.line10Basis}`).getText())).toBe(36_000_000);
    expect(parseCents(merged.getTextField(`f1040sd.${SCHEDULE_D_FIELDS.line10Adjustments}`).getText())).toBe(-25_000_000);
    expect(parseCents(merged.getTextField(`f1040sd.${SCHEDULE_D_FIELDS.line10GainLoss}`).getText())).toBe(7_000_000);
    expect(parseCents(merged.getTextField(`f1040sd.${SCHEDULE_D_FIELDS.line15NetLongTerm}`).getText())).toBe(7_000_000);

    expect(() =>
      reconcileOfficialPdfFields(draft, result, {
        form1040: mapForm1040Fields(input, result),
        scheduleD: mapScheduleDFields(input, result),
        form8949Sheets: mapForm8949Sheets(input, result).sheets,
      }),
    ).not.toThrow();
  }, 30000);
});
