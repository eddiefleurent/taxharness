import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { collectMapperSharedFieldEntries, detectSharedFieldCollisions } from "../../scripts/verify/audit-pdf-visuals-mappers.js";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { acroFormYearPipeline } from "../../src/export/acroform-year-registry.js";
import { FORM_1040_FIELDS } from "../../src/export/federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS } from "../../src/export/federal/f1040-fields-2026.js";
import { SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { SCHEDULE_1_2026_FIELDS } from "../../src/export/federal/f1040s1-fields-2026.js";
import { SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { SCHEDULE_2_2026_FIELDS } from "../../src/export/federal/f1040s2-fields-2026.js";
import { SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import { SCHEDULE_3_2026_FIELDS } from "../../src/export/federal/f1040s3-fields-2026.js";
import { SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import {
  SCHEDULE_B_FIELDS,
  SCHEDULE_B_PART1_MAX_ROWS,
  SCHEDULE_B_PART2_MAX_ROWS,
  scheduleBDividendRowFields,
  scheduleBInterestRowFields,
} from "../../src/export/federal/f1040sb-fields.js";
import { scheduleCFieldsForYear, scheduleCPartVRowsForYear } from "../../src/export/federal/f1040sc-fields.js";
import { SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import {
  scheduleEFieldsForYear,
  scheduleEPartIIRowsForYear,
  scheduleEPropertyColumnsForYear,
} from "../../src/export/federal/f1040se-field-defs.js";
import { scheduleFFieldsForYear } from "../../src/export/federal/f1040sf-fields.js";
import { scheduleSeFieldsForYear } from "../../src/export/federal/f1040sse-fields.js";
import { form4952FieldsForYear } from "../../src/export/federal/f4952-fields.js";
import { FORM_5695_FIELDS, form5695Fields2026 } from "../../src/export/federal/f5695-fields.js";
import {
  FORM_8582_MAX_TABLE_ROWS,
  form8582FieldsForYear,
  form8582PartFiveRow,
  form8582PartFourRow,
} from "../../src/export/federal/f8582-fields.js";
import { form8606FieldsForYear } from "../../src/export/federal/f8606-fields.js";
import { form8815FieldsForYear } from "../../src/export/federal/f8815-fields.js";
import { form8824FieldsForYear } from "../../src/export/federal/f8824-fields.js";
import { form8962FieldsForYear } from "../../src/export/federal/f8962-fields.js";
import { FORM_8995_FIELDS, FORM_8995_MAX_TRADE_ROWS, form8995TradeRowFields } from "../../src/export/federal/f8995-fields.js";
import { ExportReconciliationError, reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import { roundToWholeDollarsCents } from "../../src/tax/core/money.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORMS_2026_DIR = resolve(process.cwd(), "assets/forms/2026");
const TEN_FORM_KEYS = ["f1040sse", "f1040se", "f1040sf", "f4952", "f5695", "f8582", "f8606", "f8815", "f8824", "f8962"] as const;
const STAGED_KEYS = ["f1040", "f1040s1", "f1040s2", "f1040s3", "f1040sb", "f1040sc", "f1040sd", ...TEN_FORM_KEYS] as const;
const HAS_STAGED_2026 = STAGED_KEYS.every((key) => existsSync(resolve(FORMS_2026_DIR, `${key}.pdf`)));

function isCheckboxFieldName(name: string): boolean {
  return /(?:^|\.)c\d+_\d+\[\d+\]$/.test(name);
}

function collectFieldNames(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") {
    out.push(value);
  } else if (value && typeof value === "object") {
    for (const child of Object.values(value)) collectFieldNames(child, out);
  }
  return out;
}

async function syntheticPdfForFields(fieldMap: unknown, extraFields: readonly string[] = []): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  const seen = new Set<string>();
  for (const name of [...collectFieldNames(fieldMap), ...extraFields]) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (isCheckboxFieldName(name)) {
      form.createCheckBox(name).addToPage(page, { x: 10, y: 10, width: 10, height: 10 });
    } else {
      form.createTextField(name).addToPage(page, { x: 10, y: 30, width: 80, height: 12 });
    }
  }
  return doc.save();
}

function form8962ExtraFields(taxYear: 2025 | 2026): string[] {
  const is2026 = taxYear === 2026;
  const p = (path: string) => `topmostSubform[0].Page1[0].${path}`;
  const regionPrefix = is2026 ? "Line4_ReadOrder[0].c1_2" : "c1_2";
  const table1 = is2026 ? "Part2_Table1" : "Part2Table1";
  const table2 = is2026 ? "Part2_Table2" : "Part2Table2";
  const base1 = is2026 ? 12 : 13;
  const base2 = is2026 ? 18 : 19;
  const fields = [
    p("c1_1[0]"),
    p(`${regionPrefix}[0]`),
    p(`${regionPrefix}[1]`),
    p(`${regionPrefix}[2]`),
    p("c1_4[0]"),
    p("c1_4[1]"),
    p("c1_5[0]"),
    p("c1_5[1]"),
  ];
  for (let col = 0; col < 6; col++) {
    fields.push(p(`${table1}[0].BodyRow1[0].f1_${base1 + col}[0]`));
  }
  for (let row = 0; row < 12; row++) {
    for (let col = 0; col < 6; col++) {
      fields.push(p(`${table2}[0].BodyRow${row + 1}[0].f1_${base2 + row * 6 + col}[0]`));
    }
  }
  return fields;
}

async function syntheticTemplatesForYear(taxYear: 2025 | 2026): Promise<OfficialIrsTemplates> {
  const is2026 = taxYear === 2026;
  const [
    f1040,
    f1040s1,
    f1040s2,
    f1040s3,
    f1040sa,
    f1040sb,
    f1040sc,
    f1040sd,
    f1040se,
    f1040sf,
    f1040sse,
    f4952,
    f5695,
    f8582,
    f8606,
    f8815,
    f8824,
    f8962,
    f8995,
  ] = await Promise.all([
    syntheticPdfForFields(is2026 ? FORM_1040_2026_FIELDS : FORM_1040_FIELDS),
    syntheticPdfForFields(is2026 ? SCHEDULE_1_2026_FIELDS : SCHEDULE_1_FIELDS),
    syntheticPdfForFields(is2026 ? SCHEDULE_2_2026_FIELDS : SCHEDULE_2_FIELDS),
    syntheticPdfForFields(is2026 ? SCHEDULE_3_2026_FIELDS : SCHEDULE_3_FIELDS),
    syntheticPdfForFields(SCHEDULE_A_FIELDS),
    syntheticPdfForFields(SCHEDULE_B_FIELDS, [
      ...Array.from({ length: SCHEDULE_B_PART1_MAX_ROWS }, (_, index) => Object.values(scheduleBInterestRowFields(index))).flat(),
      ...Array.from({ length: SCHEDULE_B_PART2_MAX_ROWS }, (_, index) => Object.values(scheduleBDividendRowFields(index))).flat(),
    ]),
    syntheticPdfForFields(scheduleCFieldsForYear(taxYear), collectFieldNames(scheduleCPartVRowsForYear(taxYear))),
    syntheticPdfForFields(SCHEDULE_D_FIELDS),
    syntheticPdfForFields(scheduleEFieldsForYear(taxYear), [
      ...collectFieldNames(scheduleEPropertyColumnsForYear(taxYear)),
      ...collectFieldNames(scheduleEPartIIRowsForYear(taxYear)),
    ]),
    syntheticPdfForFields(scheduleFFieldsForYear(taxYear)),
    syntheticPdfForFields(scheduleSeFieldsForYear(taxYear)),
    syntheticPdfForFields(form4952FieldsForYear(taxYear)),
    syntheticPdfForFields(is2026 ? form5695Fields2026() : FORM_5695_FIELDS),
    syntheticPdfForFields(form8582FieldsForYear(taxYear), [
      ...Array.from({ length: FORM_8582_MAX_TABLE_ROWS }, (_, index) => Object.values(form8582PartFourRow(index, taxYear))).flat(),
      ...Array.from({ length: FORM_8582_MAX_TABLE_ROWS }, (_, index) => Object.values(form8582PartFiveRow(index, taxYear))).flat(),
    ]),
    syntheticPdfForFields(form8606FieldsForYear(taxYear)),
    syntheticPdfForFields(form8815FieldsForYear(taxYear)),
    syntheticPdfForFields(form8824FieldsForYear(taxYear)),
    syntheticPdfForFields(form8962FieldsForYear(taxYear), form8962ExtraFields(taxYear)),
    syntheticPdfForFields(FORM_8995_FIELDS, [
      ...Array.from({ length: FORM_8995_MAX_TRADE_ROWS }, (_, index) => Object.values(form8995TradeRowFields(index))).flat(),
    ]),
  ]);
  return {
    f1040,
    f1040s1,
    f1040s2,
    f1040s3,
    f1040sa,
    f1040sb,
    f1040sc,
    f1040sd,
    f1040se,
    f1040sf,
    f1040sse,
    f4952,
    f5695,
    f8582,
    f8606,
    f8815,
    f8824,
    f8962,
    f8995,
  };
}

async function readPdfFormValues(bytes: Uint8Array) {
  const form = (await PDFDocument.load(bytes)).getForm();
  const text: Record<string, string> = {};
  const checkboxes: Record<string, boolean> = {};
  for (const field of form.getFields()) {
    const name = field.getName();
    if (isCheckboxFieldName(name)) {
      checkboxes[name] = form.getCheckBox(name).isChecked();
    } else {
      const val = form.getTextField(name).getText();
      if (val !== undefined) text[name] = val;
    }
  }
  return { text, checkboxes, warnings: [] };
}

const baseDraft = (taxYear: 2025 | 2026): TaxReturnInputDraft => ({
  taxYear,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
});

const w2 = (box1WagesCents: number, box2FedWithheldCents: number, extra: Record<string, unknown> = {}) => ({
  id: "w2-1",
  employer: "Synthetic Corp",
  owner: "primary" as const,
  box1WagesCents,
  box2FedWithheldCents,
  ...extra,
});

function buildSupportingCases(taxYear: 2025 | 2026): ReadonlyArray<readonly [(typeof TEN_FORM_KEYS)[number], TaxReturnInputDraft]> {
  return [
    [
      "f1040sse",
      {
        ...baseDraft(taxYear),
        w2s: [w2(50_000_00, 6_000_00, { box3SsWagesCents: 50_000_00 })],
        form1099Necs: [{ id: "nec-1", payer: "Client LLC", owner: "primary", box1NonemployeeCompensationCents: 40_000_00 }],
      },
    ],
    [
      "f1040se",
      {
        ...baseDraft(taxYear),
        w2s: [w2(80_000_00, 10_000_00)],
        scheduleEProperties: [
          {
            address: "42 Oak Ave",
            propertyType: "1",
            fairRentalDays: 365,
            personalUseDays: 0,
            rentsReceivedCents: 24_000_00,
            mortgageInterestCents: 6_000_00,
            repairsCents: 1_500_00,
            taxesCents: 2_000_00,
            activeRentalParticipation: true,
          },
        ],
        k1s: [{ entityName: "Oak Partners LP", entityType: "P", ein: "98-7654321", nonpassiveIncomeCents: 5_000_00 }],
      },
    ],
    [
      "f1040sf",
      {
        ...baseDraft(taxYear),
        scheduleF: {
          principalCropOrActivity: "Corn",
          activityCode: "111150",
          accountingMethod: "cash",
          raisedProductsSalesCents: 80_000_00,
          conservationExpensesCents: 2_000_00,
          otherFarmExpensesCents: 18_000_00,
        },
      },
    ],
    [
      "f4952",
      {
        ...baseDraft(taxYear),
        w2s: [w2(120_000_00, 20_000_00)],
        form1099Ints: [{ id: "int-1", payer: "Bank", owner: "primary", box1InterestCents: 4_000_00 }],
        investmentInterestExpenseCents: 6_000_00,
        priorYearInvestmentInterestCarryforwardCents: 1_000_00,
        scheduleA: { mortgageInterestCents: 18_000_00, stateAndLocalTaxesCents: 10_000_00 },
      },
    ],
    ["f5695", { ...baseDraft(taxYear), w2s: [w2(40_000_00, 3_000_00)], form5695: { priorYearCarryforwardCents: 5_000_00 } }],
    [
      "f8582",
      {
        ...baseDraft(taxYear),
        w2s: [w2(130_000_00, 24_000_00)],
        passiveActivities: [
          { name: "Maple Rental", activityKind: "rental", currentIncomeOrLossCents: -20_000_00, activeRentalParticipation: true },
          {
            name: "LP Passive",
            activityKind: "k1_partnership",
            currentIncomeOrLossCents: -5_000_00,
            priorSuspendedLossCents: 3_000_00,
            activeRentalParticipation: false,
          },
        ],
      },
    ],
    [
      "f8606",
      {
        ...baseDraft(taxYear),
        w2s: [w2(180_000_00, 35_000_00)],
        form8606: {
          nondeductibleBasisCents: 7_000_00,
          priorBasisCents: 3_000_00,
          yearEndTraditionalIraValueCents: 10_000_00,
          traditionalIraDistributionsCents: 0,
          rothConversionCents: 10_000_00,
        },
      },
    ],
    [
      "f8815",
      {
        ...baseDraft(taxYear),
        w2s: [w2(60_000_00, 8_000_00)],
        form1099Ints: [{ id: "int-1", payer: "TreasuryDirect", owner: "primary", box1InterestCents: 2_000_00 }],
        form8815: { qualifiedHigherEducationExpensesCents: 8_000_00, totalProceedsCents: 10_000_00, interestRedeemedCents: 2_000_00 },
      },
    ],
    [
      "f8824",
      {
        ...baseDraft(taxYear),
        w2s: [w2(80_000_00, 12_000_00)],
        form8824: {
          isRealProperty: true,
          relinquishedBasisCents: 200_000_00,
          likeKindFmvReceivedCents: 350_000_00,
          cashBootReceivedCents: 25_000_00,
        },
      },
    ],
    [
      "f8962",
      {
        ...baseDraft(taxYear),
        w2s: [w2(45_000_00, 5_000_00)],
        form8962: {
          familySize: 1,
          region: "contiguous",
          months: Array.from({ length: 12 }, () => ({ enrollmentPremiumsCents: 500_00, slcspCents: 480_00, aptcCents: 350_00 })),
        },
      },
    ],
  ];
}

describe("2026 supporting form year-registry reconciliation and readback", () => {
  it("keeps all ten supporting form 2026 maps isolated from shared-field audit collisions", async () => {
    const entries = await collectMapperSharedFieldEntries(process.cwd());
    const fatal = detectSharedFieldCollisions(entries).filter((defect) => defect.severity === "fatal");
    expect(fatal).toEqual([]);
  });

  it("strictly fills and reconciles all ten supporting forms for both 2025 and 2026", async () => {
    const [templates2025, templates2026] = await Promise.all([syntheticTemplatesForYear(2025), syntheticTemplatesForYear(2026)]);
    for (const taxYear of [2025, 2026] as const) {
      const templates = taxYear === 2026 ? templates2026 : templates2025;
      for (const [key, draft] of buildSupportingCases(taxYear)) {
        const result = calculateReturn(draft);
        const filled = await fillOfficialIrsForms(draft, result, templates, { strict: true });
        expect(filled.diagnostics, `${taxYear} ${key}`).toEqual([]);
        expect(filled.attachedForms, `${taxYear} ${key}`).toContain(key);
      }
    }
  }, 60_000);

  it("strictly reconciles 2026 Form 8962 for both excess APTC and net PTC scenarios", async () => {
    const templates2026 = await syntheticTemplatesForYear(2026);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<"excess" | "net">("excess", "net"),
        fc.integer({ min: 100, max: 350 }),
        async (mode, deltaDollars) => {
          const aptcCents = mode === "excess" ? (300 + deltaDollars) * 100 : (100 + Math.floor(deltaDollars / 4)) * 100;
          const draft: TaxReturnInputDraft = {
            ...baseDraft(2026),
            w2s: [w2(42_000_00, 5_000_00)],
            form8962: {
              familySize: 1,
              region: "contiguous",
              months: Array.from({ length: 12 }, () => ({ enrollmentPremiumsCents: 600_00, slcspCents: 550_00, aptcCents })),
            },
          };
          const result = calculateReturn(draft);
          const filled = await fillOfficialIrsForms(draft, result, templates2026, { strict: true });
          expect(filled.diagnostics).toEqual([]);
          expect(filled.attachedForms).toContain("f8962");
        },
      ),
      { numRuns: 6 },
    );
  }, 30_000);

  it("rejects tampered 2026 Form 8582 line 2c (f1_9), line 9, and Part IV/V totals during strict reconciliation", async () => {
    const templates2026 = await syntheticTemplatesForYear(2026);
    const f8582Case = buildSupportingCases(2026).find(([key]) => key === "f8582");
    if (!f8582Case) throw new Error("Missing f8582 case");
    const [, draft] = f8582Case;
    const result = calculateReturn(draft);
    const filled = await fillOfficialIrsForms(draft, result, templates2026, { strict: true });
    const f8582Bytes = filled.forms.f8582;
    if (!f8582Bytes) throw new Error("Expected filled 2026 Form 8582");

    const base8582 = await readPdfFormValues(f8582Bytes);
    const f8582Fields = acroFormYearPipeline(2026).supportingReconcile.f8582.fields;

    expect(() => reconcileOfficialPdfFields(draft, result, { supportingForms: { f8582: [base8582] } })).not.toThrow();

    const tamperedFields = [
      f8582Fields.line2cOtherPriorLoss,
      f8582Fields.line9SpecialAllowance,
      f8582Fields.partFourTotalLoss,
      f8582Fields.partFiveTotalLoss,
    ] as const;
    for (const field of tamperedFields) {
      expect(() =>
        reconcileOfficialPdfFields(draft, result, {
          supportingForms: { f8582: [{ ...base8582, text: { ...base8582.text, [field]: "999,999.00" } }] },
        }),
      ).toThrow(ExportReconciliationError);
    }
  });

  it("extracts Schedule E Line 41 via Second Opinion from merged and standalone 2025 and 2026 PDFs", async () => {
    const [templates2025, templates2026] = await Promise.all([syntheticTemplatesForYear(2025), syntheticTemplatesForYear(2026)]);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<2025 | 2026>(2025, 2026),
        fc.integer({ min: 15_000, max: 40_000 }),
        fc.integer({ min: 1_000, max: 8_000 }),
        fc.integer({ min: 500, max: 3_000 }),
        fc.integer({ min: 1_000, max: 12_000 }),
        async (taxYear, rentsDollars, mortgageDollars, repairsDollars, k1Dollars) => {
          const rentsCents = rentsDollars * 100;
          const mortgageCents = mortgageDollars * 100;
          const repairsCents = repairsDollars * 100;
          const k1Cents = k1Dollars * 100;
          const expectedLine41Cents = roundToWholeDollarsCents(rentsCents - mortgageCents - repairsCents + k1Cents);
          const draft: TaxReturnInputDraft = {
            ...baseDraft(taxYear),
            w2s: [w2(85_000_00, 12_000_00)],
            scheduleEProperties: [
              {
                address: "100 Pine St",
                propertyType: "1",
                fairRentalDays: 365,
                personalUseDays: 0,
                rentsReceivedCents: rentsCents,
                mortgageInterestCents: mortgageCents,
                repairsCents,
                activeRentalParticipation: true,
              },
            ],
            k1s: [{ entityName: "Pine Partners LP", entityType: "P", nonpassiveIncomeCents: k1Cents }],
          };
          const result = calculateReturn(draft);
          const templates = taxYear === 2026 ? templates2026 : templates2025;
          const filled = await fillOfficialIrsForms(draft, result, templates, { strict: true });
          expect(filled.diagnostics).toEqual([]);

          const merged = await acroformToFiledPacket(filled.pdf, { taxYear });
          expect(merged.ok).toBe(true);
          if (merged.ok) {
            const line41 = merged.packet.lines.find((row) => row.form === "Schedule E" && row.line === "41");
            expect(line41?.amountCents).toBe(expectedLine41Cents);
          }

          const standaloneBytes = filled.forms.f1040se;
          if (!standaloneBytes) throw new Error("Expected standalone Schedule E PDF");
          const standalone = await acroformToFiledPacket(standaloneBytes, { taxYear });
          expect(standalone.ok).toBe(true);
          if (standalone.ok) {
            const line41 = standalone.packet.lines.find((row) => row.form === "Schedule E" && row.line === "41");
            expect(line41?.amountCents).toBe(expectedLine41Cents);
          }
        },
      ),
      { numRuns: 8 },
    );
  }, 60_000);

  it.skipIf(!HAS_STAGED_2026)(
    "strictly fills, reconciles, and reads back all ten staged 2026 IRS PDF templates",
    async () => {
      const templates: OfficialIrsTemplates = {
        f1040: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040.pdf"))),
        f1040s1: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040s1.pdf"))),
        f1040s2: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040s2.pdf"))),
        f1040s3: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040s3.pdf"))),
        f1040sb: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040sb.pdf"))),
        f1040sc: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040sc.pdf"))),
        f1040sd: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040sd.pdf"))),
        f1040se: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040se.pdf"))),
        f1040sf: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040sf.pdf"))),
        f1040sse: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040sse.pdf"))),
        f4952: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f4952.pdf"))),
        f5695: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f5695.pdf"))),
        f8582: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f8582.pdf"))),
        f8606: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f8606.pdf"))),
        f8815: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f8815.pdf"))),
        f8824: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f8824.pdf"))),
        f8962: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f8962.pdf"))),
      };
      for (const [key, draft] of buildSupportingCases(2026)) {
        const result = calculateReturn(draft);
        const filled = await fillOfficialIrsForms(draft, result, templates, { strict: true });
        expect(filled.diagnostics, `staged 2026 ${key}`).toEqual([]);
        expect(filled.attachedForms, `staged 2026 ${key}`).toContain(key);
        if (key === "f1040se") {
          const merged = await acroformToFiledPacket(filled.pdf, { taxYear: 2026 });
          expect(merged.ok).toBe(true);
          if (merged.ok) {
            const line41 = merged.packet.lines.find((row) => row.form === "Schedule E" && row.line === "41");
            expect(line41?.amountCents).toBe(roundToWholeDollarsCents(result.federal.scheduleEOrdinaryIncomeCents));
          }
          const standaloneBytes = filled.forms.f1040se;
          if (!standaloneBytes) throw new Error("Expected standalone staged 2026 Schedule E");
          const standalone = await acroformToFiledPacket(standaloneBytes, { taxYear: 2026 });
          expect(standalone.ok).toBe(true);
          if (standalone.ok) {
            const line41 = standalone.packet.lines.find((row) => row.form === "Schedule E" && row.line === "41");
            expect(line41?.amountCents).toBe(roundToWholeDollarsCents(result.federal.scheduleEOrdinaryIncomeCents));
          }
        }
      }
    },
    60_000,
  );
});
