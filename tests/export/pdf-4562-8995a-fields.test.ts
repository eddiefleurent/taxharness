import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  FORM_4562_FIELDS,
  FORM_8995A_FIELDS,
  fillOfficialIrsForms,
  form4562GdsPersonalRowFields,
  form4562GdsRealRowFields,
  form4562Section179RowFields,
  form8995aPartOneRowFields,
  form8995aPartThreeColFields,
  form8995aPartTwoColFields,
  formatIrsDollarString,
  mapForm4562Fields,
  mapForm8995AFields,
  mapForm8995Fields,
  mapScheduleCFields,
  type OfficialIrsTemplates,
} from "../../src/export/index.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORM_DIR = resolve("assets/forms/2025");
const HAS_F4562 = existsSync(resolve(FORM_DIR, "f4562.pdf"));
const HAS_F8995A = existsSync(resolve(FORM_DIR, "f8995a.pdf"));
const HAS_CORE = existsSync(resolve(FORM_DIR, "f1040.pdf"));

function loadTemplate(key: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)));
}

function parseAndCalc(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    ...draft,
  });
  return { input, result: calculateReturn(input) };
}

describe("2025 Form 4562 and Form 8995-A PDF field mappers", () => {
  it.skipIf(!HAS_F4562)("every exported Form 4562 field name exists and is editable in the official 2025 PDF", async () => {
    const doc = await PDFDocument.load(loadTemplate("f4562"), { parseSpeed: ParseSpeeds.Fastest });
    const fields = new Map(
      doc
        .getForm()
        .getFields()
        .map((field) => [field.getName(), field]),
    );
    const names = [
      ...Object.values(FORM_4562_FIELDS),
      ...([0, 1] as const).flatMap((idx) => Object.values(form4562Section179RowFields(idx))),
      ...([3, 5, 7, 10, 15, 20] as const).flatMap((period) => Object.values(form4562GdsPersonalRowFields(period))),
      ...([0, 1] as const).flatMap((idx) => Object.values(form4562GdsRealRowFields(27.5, idx))),
      ...([0, 1] as const).flatMap((idx) => Object.values(form4562GdsRealRowFields(39, idx))),
    ];
    for (const name of names) {
      const field = fields.get(name);
      expect(field, name).toBeInstanceOf(PDFTextField);
      expect(field?.isReadOnly(), name).toBe(false);
    }
  });

  it.skipIf(!HAS_F8995A)("every exported Form 8995-A field name exists and is editable in the official 2025 PDF", async () => {
    const doc = await PDFDocument.load(loadTemplate("f8995a"), { parseSpeed: ParseSpeeds.Fastest });
    const fields = new Map(
      doc
        .getForm()
        .getFields()
        .map((field) => [field.getName(), field]),
    );
    const textNames = [
      ...Object.values(FORM_8995A_FIELDS),
      ...([0, 1, 2] as const).flatMap((idx) => {
        const p1 = form8995aPartOneRowFields(idx);
        return [p1.name, p1.tin, ...Object.values(form8995aPartTwoColFields(idx)), ...Object.values(form8995aPartThreeColFields(idx))];
      }),
    ];
    const checkboxNames = ([0, 1, 2] as const).flatMap((idx) => {
      const p1 = form8995aPartOneRowFields(idx);
      return [p1.sstb, p1.aggregation, p1.patron];
    });
    for (const name of textNames) {
      const field = fields.get(name);
      expect(field, name).toBeInstanceOf(PDFTextField);
      expect(field?.isReadOnly(), name).toBe(false);
    }
    for (const name of checkboxNames) {
      const field = fields.get(name);
      expect(field, name).toBeInstanceOf(PDFCheckBox);
      expect(field?.isReadOnly(), name).toBe(false);
    }
  });

  it("maps Form 4562 section 179, bonus, current-year MACRS, real property, and prior-year continuing MACRS", () => {
    const { input, result } = parseAndCalc({
      scheduleCNetProfitCents: 150_000_00,
      form4562: {
        priorYearSection179CarryforwardCents: 3_000_00,
        assets: [
          {
            description: "CNC Router",
            activity: "scheduleC",
            costBasisCents: 40_000_00,
            recoveryPeriodYears: 5,
            placedInServiceYear: 2025,
            section179ElectedCents: 15_000_00,
            bonusEligible: true,
          },
          {
            description: "Workshop Bench",
            activity: "scheduleC",
            costBasisCents: 14_000_00,
            recoveryPeriodYears: 7,
            placedInServiceYear: 2025,
          },
          {
            description: "2023 Server",
            activity: "scheduleC",
            costBasisCents: 10_000_00,
            recoveryPeriodYears: 5,
            placedInServiceYear: 2023,
            priorDepreciationCents: 5_200_00,
          },
          {
            description: "Rental Duplex",
            activity: "scheduleE",
            costBasisCents: 275_000_00,
            recoveryPeriodYears: 27.5,
            placedInServiceDate: "2025-03-10",
          },
        ],
      },
    });
    const form = result.federal.form4562!;
    const mapped = mapForm4562Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_4562_FIELDS.businessOrActivity]).toBe("Schedule C and Schedule E");
    expect(mapped.text[form4562Section179RowFields(0).description]).toBe("CNC Router");
    expect(mapped.text[FORM_4562_FIELDS.line10CarryoverIn]).toBe("3,000");
    expect(mapped.text[FORM_4562_FIELDS.line12Section179Deduction]).toBe(formatIrsDollarString(form.section179AllowedCents, "wholeDollar"));
    expect(mapped.text[FORM_4562_FIELDS.line14BonusDepreciation]).toBe(formatIrsDollarString(form.bonusDepreciationCents, "wholeDollar"));
    expect(mapped.text[FORM_4562_FIELDS.line17PriorYearMacrs]).toBe(
      formatIrsDollarString(form.assets[2]!.macrsDepreciationCents, "wholeDollar"),
    );
    expect(mapped.text[form4562GdsPersonalRowFields(7).deduction]).toBe(
      formatIrsDollarString(form.assets[1]!.macrsDepreciationCents, "wholeDollar"),
    );
    expect(mapped.text[form4562GdsRealRowFields(27.5, 0).monthYear]).toBe("03/2025");
    expect(mapped.text[form4562GdsRealRowFields(27.5, 0).deduction]).toBe(
      formatIrsDollarString(form.assets[3]!.macrsDepreciationCents, "wholeDollar"),
    );
    expect(mapped.text[FORM_4562_FIELDS.line22TotalDepreciation]).toBe(formatIrsDollarString(form.totalDepreciationCents, "wholeDollar"));
  });

  it("attaches continuation statements when Form 4562 exceeds section 179 or real property row capacity", () => {
    const tooMany179 = parseAndCalc({
      scheduleCNetProfitCents: 200_000_00,
      form4562: {
        assets: [1, 2, 3].map((n) => ({
          description: `Asset ${n}`,
          activity: "scheduleC",
          costBasisCents: 10_000_00,
          recoveryPeriodYears: 5,
          placedInServiceYear: 2025,
          section179ElectedCents: 5_000_00,
        })),
      },
    });
    const mapped179 = mapForm4562Fields(tooMany179.input, tooMany179.result);
    expect(mapped179.divergence).toBeUndefined();
    expect(mapped179.continuations?.length).toBe(1);
    expect(mapped179.continuations?.[0]?.rows.length).toBe(2);

    const tooManyReal = parseAndCalc({
      form4562: {
        assets: ["2025-01-10", "2025-04-10", "2025-08-10"].map((date, idx) => ({
          description: `Rental ${idx + 1}`,
          activity: "scheduleE",
          costBasisCents: 100_000_00,
          recoveryPeriodYears: 27.5,
          placedInServiceDate: date,
        })),
      },
    });
    const mappedReal = mapForm4562Fields(tooManyReal.input, tooManyReal.result);
    expect(mappedReal.divergence).toBeUndefined();
    expect(mappedReal.continuations?.length).toBe(1);
    expect(mappedReal.continuations?.[0]?.rows.length).toBe(2);
  });

  it("populates Form 4562 Line 6 for K-1-only and mixed overflow returns without fabricating K-1 property cost", () => {
    const k1Only = parseAndCalc({
      scheduleK1s: [
        {
          id: "k1-179",
          entityName: "Ridge LP",
          form: "1065",
          materialParticipation: true,
          ordinaryBusinessCents: 60_000_00,
          section179Cents: 15_000_00,
        },
      ],
    });
    const k1Mapped = mapForm4562Fields(k1Only.input, k1Only.result);
    expect(k1Mapped.divergence).toBeUndefined();
    expect(k1Mapped.continuations).toBeUndefined();
    expect(k1Mapped.text[form4562Section179RowFields(0).description]).toBe("Passthrough Section 179 (Schedule K-1)");
    expect(k1Mapped.text[form4562Section179RowFields(0).cost]).toBeUndefined();
    expect(k1Mapped.text[form4562Section179RowFields(0).elected]).toBe("15,000");
    expect(k1Mapped.text[FORM_4562_FIELDS.line8TotalElected]).toBe("15,000");

    const mixedOverflow = parseAndCalc({
      roundingMode: "wholeDollar",
      scheduleCNetProfitCents: 100_000_00,
      form4562: {
        assets: [
          {
            description: "CNC Mill",
            activity: "scheduleC",
            costBasisCents: 10_000_40,
            recoveryPeriodYears: 5,
            placedInServiceYear: 2025,
            section179ElectedCents: 1_000_40,
          },
          {
            description: "Lathe",
            activity: "scheduleC",
            costBasisCents: 12_000_40,
            recoveryPeriodYears: 5,
            placedInServiceYear: 2025,
            section179ElectedCents: 2_000_40,
          },
        ],
      },
      scheduleK1s: [
        {
          id: "k1-mix",
          entityName: "Valley LP",
          form: "1065",
          materialParticipation: true,
          ordinaryBusinessCents: 80_000_00,
          section179Cents: 3_000_40,
        },
      ],
    });
    const mixedMapped = mapForm4562Fields(mixedOverflow.input, mixedOverflow.result);
    expect(mixedMapped.divergence).toBeUndefined();
    expect(mixedMapped.text[form4562Section179RowFields(0).description]).toBe("CNC Mill");
    expect(mixedMapped.text[form4562Section179RowFields(0).cost]).toBe("10,000");
    expect(mixedMapped.text[form4562Section179RowFields(1).cost]).toBe("12,000");
    expect(mixedMapped.text[FORM_4562_FIELDS.line8TotalElected]).toBe("6,000");
    expect(
      Number((mixedMapped.text[form4562Section179RowFields(0).elected] ?? "0").replace(/,/g, "")) +
        Number((mixedMapped.text[form4562Section179RowFields(1).elected] ?? "0").replace(/,/g, "")),
    ).toBe(6_000);
    expect(mixedMapped.continuations).toHaveLength(1);
    const stmt = mixedMapped.continuations?.[0];
    expect(stmt?.rows).toEqual([
      ["Lathe", "12,000", "2,000"],
      ["Passthrough Section 179 (Schedule K-1)", "", "3,000"],
    ]);
    expect(stmt?.totalsRow).toEqual(["Total (Form 4562, Part I, Line 6, row 2)", "12,000", "5,000"]);
    const issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(
      mixedOverflow.result,
      { f4562: mixedMapped, f1040sc: mapScheduleCFields(mixedOverflow.input, mixedOverflow.result) },
      issues,
      mixedOverflow.input,
    );
    expect(issues).toEqual([]);
  });

  it("maps Form 8995-A Part I-IV including phase-in reduction, emits extraCopies for >3 trades, and blocks when Schedules A/B/C are required", () => {
    const phaseIn = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 230_000_00, box2FedWithheldCents: 48_000_00 }],
      form1099Divs: [{ id: "d1", payer: "REIT", box1aOrdinaryDividendsCents: 5_000_00, section199aDividendsCents: 5_000_00 }],
      qbiTrades: [
        { id: "t1", name: "Retail East", qbiCents: 25_000_00, w2WagesCents: 5_000_00, ubiaCents: 10_000_00, isSstb: false },
        { id: "t2", name: "Retail West", qbiCents: 15_000_00, w2WagesCents: 3_000_00, ubiaCents: 10_000_00, isSstb: false },
      ],
    });
    expect(phaseIn.result.federal.qbiAboveThreshold).toBe(true);
    expect(mapForm8995Fields(phaseIn.input, phaseIn.result).divergence).toBeUndefined();
    expect(mapForm8995Fields(phaseIn.input, phaseIn.result).text).toEqual({});

    const mapped = mapForm8995AFields(phaseIn.input, phaseIn.result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[form8995aPartOneRowFields(0).name]).toBe("Retail East");
    expect(mapped.text[form8995aPartOneRowFields(1).name]).toBe("Retail West");
    expect(mapped.text[FORM_8995A_FIELDS.line24PhaseInPercentage]).toMatch(/^\d+\.\d{2}$/);
    expect(mapped.text[FORM_8995A_FIELDS.line28ReitDividends]).toBe("5,000");
    expect(mapped.text[FORM_8995A_FIELDS.line39TotalQbiDeduction]).toBe(
      formatIrsDollarString(phaseIn.result.federal.qbiDeductionCents, "wholeDollar"),
    );

    const scheduleACase = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 230_000_00, box2FedWithheldCents: 48_000_00 }],
      qbiTrades: [{ id: "t1", name: "Advisory", qbiCents: 12_000_00, w2WagesCents: 8_000_00, ubiaCents: 0, isSstb: true }],
    });
    expect(mapForm8995AFields(scheduleACase.input, scheduleACase.result).divergence?.code).toBe("FORM_8995A_SCHEDULES_REQUIRED");
    expect(mapForm8995AFields(scheduleACase.input, scheduleACase.result).text).toEqual({});

    const scheduleBCase = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 230_000_00, box2FedWithheldCents: 48_000_00 }],
      qbiTrades: [
        { id: "t1", name: "Shop A", qbiCents: 25_000_00, w2WagesCents: 5_000_00, ubiaCents: 10_000_00, isSstb: false },
        { id: "t2", name: "Shop B", qbiCents: 15_000_00, w2WagesCents: 3_000_00, ubiaCents: 10_000_00, isSstb: false },
      ],
      qbiAggregations: [{ id: "agg", name: "Retail Combined", tradeIds: ["t1", "t2"] }],
    });
    expect(mapForm8995AFields(scheduleBCase.input, scheduleBCase.result).divergence?.code).toBe("FORM_8995A_SCHEDULES_REQUIRED");

    const scheduleCCase = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 230_000_00, box2FedWithheldCents: 48_000_00 }],
      priorQbiLossCarryforwardCents: 20_000_00,
      qbiTrades: [{ id: "t1", name: "Shop A", qbiCents: 10_000_00, w2WagesCents: 10_000_00, ubiaCents: 0, isSstb: false }],
    });
    expect(mapForm8995AFields(scheduleCCase.input, scheduleCCase.result).divergence?.code).toBe("FORM_8995A_SCHEDULES_REQUIRED");

    const sharedSeLossCase = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 230_000_00, box2FedWithheldCents: 48_000_00 }],
      scheduleCNetProfitCents: 50_000_00,
      qbiTrades: [
        { id: "t1", name: "Consulting", qbiCents: 1_000_00, w2WagesCents: 0, ubiaCents: 0, isSstb: false, sharesSeDeductions: true },
        { id: "t2", name: "Retail", qbiCents: 49_000_00, w2WagesCents: 20_000_00, ubiaCents: 10_000_00, isSstb: false },
      ],
    });
    const sharedSeLossTrades = sharedSeLossCase.result.federal.qbiTrades!;
    expect(sharedSeLossCase.input.qbiTrades!.every((trade) => trade.qbiCents > 0)).toBe(true);
    expect(sharedSeLossTrades[0]!.scaledQbiCents).toBeLessThan(0);
    expect(sharedSeLossTrades[1]!.allocatedLossCents).toBe(-sharedSeLossTrades[0]!.scaledQbiCents);
    expect(sharedSeLossCase.result.federal.qbiLossCarryforwardOutCents).toBe(0);
    expect(sharedSeLossCase.input.priorQbiLossCarryforwardCents).toBe(0);
    const sharedSeLossMapped = mapForm8995AFields(sharedSeLossCase.input, sharedSeLossCase.result);
    expect(sharedSeLossMapped.divergence?.code).toBe("FORM_8995A_SCHEDULES_REQUIRED");
    expect(sharedSeLossMapped.text).toEqual({});

    const tooManyTrades = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 230_000_00, box2FedWithheldCents: 50_000_00 }],
      qbiTrades: [1, 2, 3, 4].map((n) => ({
        id: `t${n}`,
        name: `Trade ${n}`,
        qbiCents: 20_000_00,
        w2WagesCents: 15_000_00,
        ubiaCents: 0,
        isSstb: false,
      })),
    });
    const mappedTooMany = mapForm8995AFields(tooManyTrades.input, tooManyTrades.result);
    expect(mappedTooMany.divergence).toBeUndefined();
    expect(mappedTooMany.extraCopies?.length).toBe(1);
    expect(mappedTooMany.extraCopies?.[0]?.values.text[form8995aPartOneRowFields(0).name]).toBe("Trade 4");
  });

  it.skipIf(!HAS_CORE || !HAS_F4562 || !HAS_F8995A)(
    "fills and round-trips real 2025 Form 4562 and Form 8995-A PDFs in strict mode",
    async () => {
      const { input, result } = parseAndCalc({
        w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: 220_000_00, box2FedWithheldCents: 45_000_00 }],
        scheduleCNetProfitCents: 80_000_00,
        qbiW2WagesCents: 40_000_00,
        form4562: {
          assets: [
            {
              description: "Laser Cutter",
              activity: "scheduleC",
              costBasisCents: 20_000_00,
              recoveryPeriodYears: 5,
              placedInServiceYear: 2025,
              section179ElectedCents: 10_000_00,
              bonusEligible: true,
            },
          ],
        },
      });
      const templates: OfficialIrsTemplates = {
        f1040: loadTemplate("f1040"),
        f1040sb: loadTemplate("f1040sb"),
        f1040sd: loadTemplate("f1040sd"),
        f8949: loadTemplate("f8949"),
        f1040s1: loadTemplate("f1040s1"),
        f1040s2: loadTemplate("f1040s2"),
        f1040sc: loadTemplate("f1040sc"),
        f1040sse: loadTemplate("f1040sse"),
        f4562: loadTemplate("f4562"),
        f8959: loadTemplate("f8959"),
        f8995: loadTemplate("f8995"),
        f8995a: loadTemplate("f8995a"),
      };
      const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
      expect(filled.diagnostics).toEqual([]);
      expect(filled.attachedForms).toContain("f4562");
      expect(filled.attachedForms).toContain("f8995a");
      expect(filled.attachedForms).not.toContain("f8995");
      expect(filled.forms.f8995).toBeUndefined();

      const f4562Doc = await PDFDocument.load(filled.forms.f4562!, { parseSpeed: ParseSpeeds.Fastest });
      expect(f4562Doc.getForm().getTextField(FORM_4562_FIELDS.line22TotalDepreciation).getText()).toBe(
        formatIrsDollarString(result.federal.form4562!.totalDepreciationCents, "wholeDollar"),
      );
      expect(f4562Doc.getForm().getTextField(FORM_4562_FIELDS.line12Section179Deduction).getText()).toBe("10,000");

      const f8995aDoc = await PDFDocument.load(filled.forms.f8995a!, { parseSpeed: ParseSpeeds.Fastest });
      expect(f8995aDoc.getForm().getTextField(FORM_8995A_FIELDS.line39TotalQbiDeduction).getText()).toBe(
        formatIrsDollarString(result.federal.qbiDeductionCents, "wholeDollar"),
      );
    },
  );
});
