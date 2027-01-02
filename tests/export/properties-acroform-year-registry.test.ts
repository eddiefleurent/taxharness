import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import manifest2025 from "../../config/forms-2025.manifest.json";
import { collectMapperSharedFieldEntries, detectSharedFieldCollisions } from "../../scripts/verify/audit-pdf-visuals-mappers.js";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import {
  FEDERAL_FORM_SOURCES_BY_YEAR,
  federalFormSourcesForYear,
  REGISTERED_FEDERAL_SOURCE_YEARS,
} from "../../src/export/acroform-packet-federal-sources.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { acroFormYearPipeline, REGISTERED_ACROFORM_YEARS } from "../../src/export/acroform-year-registry.js";
import { FORM_1040_FIELDS } from "../../src/export/federal/f1040-fields.js";
import { FORM_1040_2026_FIELDS } from "../../src/export/federal/f1040-fields-2026.js";
import { SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { SCHEDULE_1A_FIELDS } from "../../src/export/federal/f1040s1a-fields.js";
import { SCHEDULE_1A_2026_FIELDS } from "../../src/export/federal/f1040s1a-fields-2026.js";
import { SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { SCHEDULE_2_2026_FIELDS } from "../../src/export/federal/f1040s2-fields-2026.js";
import { SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import { SCHEDULE_3_2026_FIELDS } from "../../src/export/federal/f1040s3-fields-2026.js";
import { SCHEDULE_C_FIELDS, scheduleCFieldsForYear } from "../../src/export/federal/f1040sc-fields.js";
import { SCHEDULE_C_FIELDS_2026 } from "../../src/export/federal/f1040sc-fields-2026.js";
import { SCHEDULE_SE_FIELDS } from "../../src/export/federal/f1040sse-fields.js";
import { FORM_1116_FIELDS } from "../../src/export/federal/f1116-fields.js";
import { FORM_1116_2026_FIELDS } from "../../src/export/federal/f1116-fields-2026.js";
import { FORM_4137_FIELDS, FORM_4137_MAX_EMPLOYER_ROWS, form4137EmployerRowFields } from "../../src/export/federal/f4137-fields.js";
import { FORM_5329_FIELDS } from "../../src/export/federal/f5329-fields.js";
import { FORM_5329_2026_FIELDS } from "../../src/export/federal/f5329-fields-2026.js";
import { FORM_8959_FIELDS } from "../../src/export/federal/f8959-fields.js";
import { FORM_8959_2026_FIELDS } from "../../src/export/federal/f8959-fields-2026.js";
import { FORM_8960_FIELDS } from "../../src/export/federal/f8960-fields.js";
import { FORM_8995_FIELDS, FORM_8995_MAX_TRADE_ROWS, form8995TradeRowFields } from "../../src/export/federal/f8995-fields.js";
import { FORM_8995_2026_FIELDS, form89952026TradeRowFields } from "../../src/export/federal/f8995-fields-2026.js";
import { loadSupportingTemplates, planSupportingForms } from "../../src/export/federal/supporting-forms.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { ExportReconciliationError, reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import { roundToWholeDollarsCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, US_STATE_CODES } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  nonItemizerCharitableDeductionCents,
  scheduleOneADeductionsCents,
  scheduleThreeCreditsCents,
  scheduleTwoPartTwoTaxCents,
  secondOpinion,
} from "../../src/tax/index.js";
import { statePdfExportLabel, statePdfExportTier } from "../../src/tax/states/pdf-tier.js";

const FORMS_2026_DIR = resolve(process.cwd(), "assets/forms/2026");
const STAGED_2026_KEYS = ["f1040", "f1040s2", "f5329", "f8959"] as const;
const HAS_STAGED_2026_TEMPLATES = STAGED_2026_KEYS.every((key) => existsSync(resolve(FORMS_2026_DIR, `${key}.pdf`)));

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

async function syntheticTemplatesForYear(taxYear: 2025 | 2026): Promise<OfficialIrsTemplates> {
  const is2026 = taxYear === 2026;
  const [f1040, f1040s1, f1040s1a, f1040s2, f1040s3, f1040sc, f1040sse, f4137, f1116, f5329, f8959, f8960, f8995] = await Promise.all([
    syntheticPdfForFields(is2026 ? FORM_1040_2026_FIELDS : FORM_1040_FIELDS),
    syntheticPdfForFields(SCHEDULE_1_FIELDS),
    syntheticPdfForFields(is2026 ? SCHEDULE_1A_2026_FIELDS : SCHEDULE_1A_FIELDS),
    syntheticPdfForFields(is2026 ? SCHEDULE_2_2026_FIELDS : SCHEDULE_2_FIELDS),
    syntheticPdfForFields(is2026 ? SCHEDULE_3_2026_FIELDS : SCHEDULE_3_FIELDS),
    syntheticPdfForFields(is2026 ? SCHEDULE_C_FIELDS_2026 : SCHEDULE_C_FIELDS),
    syntheticPdfForFields(SCHEDULE_SE_FIELDS),
    syntheticPdfForFields(FORM_4137_FIELDS, [
      ...Array.from({ length: FORM_4137_MAX_EMPLOYER_ROWS }, (_, index) => Object.values(form4137EmployerRowFields(index))).flat(),
    ]),
    syntheticPdfForFields(is2026 ? FORM_1116_2026_FIELDS : FORM_1116_FIELDS),
    syntheticPdfForFields(is2026 ? FORM_5329_2026_FIELDS : FORM_5329_FIELDS),
    syntheticPdfForFields(is2026 ? FORM_8959_2026_FIELDS : FORM_8959_FIELDS),
    syntheticPdfForFields(FORM_8960_FIELDS),
    syntheticPdfForFields(is2026 ? FORM_8995_2026_FIELDS : FORM_8995_FIELDS, [
      ...Array.from({ length: FORM_8995_MAX_TRADE_ROWS }, (_, index) =>
        Object.values((is2026 ? form89952026TradeRowFields : form8995TradeRowFields)(index)),
      ).flat(),
    ]),
  ]);
  return { f1040, f1040s1, f1040s1a, f1040s2, f1040s3, f1040sc, f1040sse, f4137, f1116, f5329, f8959, f8960, f8995 };
}

async function readPdfFieldText(bytes: Uint8Array, fieldName: string): Promise<string | undefined> {
  const form = (await PDFDocument.load(bytes)).getForm();
  return form.getTextField(fieldName).getText();
}

function buildRichReturn(
  taxYear: 2025 | 2026,
  params: {
    wagesCents: number;
    fedWithheldCents: number;
    earlyDistCents: number;
    foreignTaxCents: number;
    charitableCashCents: number;
    overtimeCents: number;
  },
): TaxReturnInputDraft {
  const regularMedicare = Math.round(params.wagesCents * 0.0145);
  const excessOver200k = Math.max(0, params.wagesCents - 20_000_000);
  const addlMedicare = Math.round(excessOver200k * 0.009);
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Corp",
        box1WagesCents: params.wagesCents,
        box2FedWithheldCents: params.fedWithheldCents,
        box5MedicareWagesCents: params.wagesCents,
        box6MedicareWithheldCents: regularMedicare + addlMedicare,
      },
    ],
    form1099Rs: [
      {
        id: "r1",
        owner: "primary",
        payer: "Synthetic IRA",
        box1GrossDistributionCents: params.earlyDistCents,
        box2aTaxableAmountCents: params.earlyDistCents,
        box4FedWithheldCents: 0,
        box7DistributionCode: "1",
        iraSepSimple: true,
      },
    ],
    form1099Divs: [
      {
        id: "d1",
        owner: "primary",
        payer: "Synthetic Global Fund",
        box1aOrdinaryDividendsCents: 400_000,
        box1bQualifiedDividendsCents: 300_000,
        box4FedWithheldCents: 0,
        box7ForeignTaxPaidCents: params.foreignTaxCents,
      },
    ],
    obbbDeductions: { qualifiedOvertimeCents: params.overtimeCents, nonItemizerCharitableCashCents: params.charitableCashCents },
  };
}

function lineMap(lines: ReadonlyArray<{ form: string; line: string; amountCents: number }>): Map<string, number> {
  return new Map(lines.map((row) => [`${row.form}::${row.line}`, row.amountCents]));
}

describe("Unified tax-year AcroForm pipeline registry", () => {
  it("keeps Schedule C field maps isolated in the shared-field mapper catalogue and selects by tax year", async () => {
    const entries = await collectMapperSharedFieldEntries(process.cwd());
    const scheduleCEntries = entries.filter((entry) => entry.template === "f1040sc");
    expect(detectSharedFieldCollisions(scheduleCEntries).filter((defect) => defect.severity === "fatal")).toEqual([]);
    expect(scheduleCEntries.some((entry) => entry.logicalKey.startsWith("SCHEDULE_C_FIELDS_2026."))).toBe(false);
    await fc.assert(
      fc.asyncProperty(fc.constantFrom<2025 | 2026>(2025, 2026), async (taxYear) => {
        const fields = scheduleCFieldsForYear(taxYear);
        expect(fields.line1GrossReceipts).toBe(
          taxYear === 2026 ? "topmostSubform[0].Page1[0].f1_13[0]" : "topmostSubform[0].Page1[0].f1_10[0]",
        );
        expect(fields.line31NetProfit).toBe(
          taxYear === 2026 ? "topmostSubform[0].Page1[0].f1_51[0]" : "topmostSubform[0].Page1[0].f1_46[0]",
        );
      }),
      { numRuns: 4 },
    );
  });

  it("fills, strictly reconciles, and extracts 2026 and 2025 packets with independent line-value oracles", async () => {
    const [templates2025, templates2026] = await Promise.all([syntheticTemplatesForYear(2025), syntheticTemplatesForYear(2026)]);

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<2025 | 2026>(2025, 2026),
        fc.integer({ min: 22_000_000, max: 35_000_000 }),
        fc.integer({ min: 3_000_000, max: 8_000_000 }),
        fc.integer({ min: 500_000, max: 2_000_000 }),
        fc.integer({ min: 20_000, max: 80_000 }),
        fc.integer({ min: 10_000, max: 100_000 }),
        fc.integer({ min: 100_000, max: 500_000 }),
        async (taxYear, wagesCents, fedWithheldCents, earlyDistCents, foreignTaxCents, charitableCashCents, overtimeCents) => {
          const input = buildRichReturn(taxYear, {
            wagesCents,
            fedWithheldCents,
            earlyDistCents,
            foreignTaxCents,
            charitableCashCents,
            overtimeCents,
          });
          const result = calculateReturn(input);
          const templates = taxYear === 2026 ? templates2026 : templates2025;
          const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });

          expect(filled.diagnostics).toEqual([]);
          expect(filled.attachedForms).toContain("f1040s2");
          expect(filled.attachedForms).toContain("f1040s3");
          expect(filled.attachedForms).toContain("f5329");
          expect(filled.attachedForms).toContain("f8959");

          const extracted = await acroformToFiledPacket(filled.pdf, { taxYear });
          expect(extracted.ok).toBe(true);
          if (!extracted.ok) return;

          expect(extracted.packet.taxYear).toBe(taxYear);
          const got = lineMap(extracted.packet.lines);
          const round = (cents: number) => roundToWholeDollarsCents(cents);
          const f = result.federal;

          expect(got.get("Form 1040::1z")).toBe(round(f.wagesCents));
          expect(got.get("Form 1040::9")).toBe(round(f.totalIncomeCents));
          expect(got.get("Form 1040::11")).toBe(round(f.agiCents));
          expect(got.get("Form 1040::12")).toBe(round(f.deductionCents));
          expect(got.get("Form 1040::15")).toBe(round(f.taxableIncomeCents));
          expect(got.get("Form 1040::16")).toBe(round(f.incomeTaxCents));
          expect(got.get("Form 1040::20")).toBe(round(scheduleThreeCreditsCents(f)));
          expect(got.get("Form 1040::23")).toBe(round(scheduleTwoPartTwoTaxCents(f)));
          expect(got.get("Form 1040::24")).toBe(round(f.totalTaxCents));
          expect(got.get("Form 1040::25d")).toBe(round(f.totalWithheldCents));
          expect(got.get("Form 1040::33")).toBe(round(f.totalPaymentsCents));

          expect(got.get(taxYear === 2026 ? "Schedule 2::17b" : "Schedule 2::11")).toBe(round(f.additionalMedicareTaxCents));
          expect(got.get("Schedule 2::21")).toBe(round(scheduleTwoPartTwoTaxCents(f)));

          expect(got.get("Schedule 3::1")).toBe(round(f.foreignTaxCreditCents));
          expect(got.get("Schedule 3::8")).toBe(round(scheduleThreeCreditsCents(f)));
        },
      ),
      { numRuns: 8 },
    );
  }, 60_000);

  it("rejects tampered 2026 Form 1040, Schedule 2, Form 5329, and Form 8959 fields during strict reconciliation", async () => {
    const input = buildRichReturn(2026, {
      wagesCents: 26_000_000,
      fedWithheldCents: 5_000_000,
      earlyDistCents: 1_000_000,
      foreignTaxCents: 40_000,
      charitableCashCents: 80_000,
      overtimeCents: 200_000,
    });
    const result = calculateReturn(input);
    const templates = await syntheticTemplatesForYear(2026);
    const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });

    const readForm = async (bytes: Uint8Array) => {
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
    };

    const form1040Bytes = filled.forms.f1040;
    const s2Bytes = filled.forms.f1040s2;
    const f5329Bytes = filled.forms.f5329;
    const f8959Bytes = filled.forms.f8959;
    if (!form1040Bytes || !s2Bytes || !f5329Bytes || !f8959Bytes) throw new Error("Expected filled 2026 forms");

    const base1040 = await readForm(form1040Bytes);
    const baseS2 = await readForm(s2Bytes);
    const base5329 = await readForm(f5329Bytes);
    const base8959 = await readForm(f8959Bytes);

    expect(nonItemizerCharitableDeductionCents(result.federal)).toBeGreaterThan(0);
    expect(scheduleOneADeductionsCents(result.federal)).toBeGreaterThanOrEqual(0);

    expect(() =>
      reconcileOfficialPdfFields(input, result, {
        form1040: base1040,
        supportingForms: { f1040s2: [baseS2], f5329: [base5329], f8959: [base8959] },
      }),
    ).not.toThrow();

    expect(() =>
      reconcileOfficialPdfFields(input, result, {
        form1040: { ...base1040, text: { ...base1040.text, [FORM_1040_2026_FIELDS.line12fNonItemizerCharitable]: "999,999" } },
      }),
    ).toThrow(ExportReconciliationError);

    expect(() =>
      reconcileOfficialPdfFields(input, result, {
        form1040: { ...base1040, text: { ...base1040.text, [FORM_1040_2026_FIELDS.line24cTotalTaxWith1062]: "1" } },
      }),
    ).toThrow(ExportReconciliationError);

    expect(() =>
      reconcileOfficialPdfFields(input, result, {
        supportingForms: { f1040s2: [{ ...baseS2, text: { ...baseS2.text, [SCHEDULE_2_2026_FIELDS.line21TotalOtherTaxes]: "1" } }] },
      }),
    ).toThrow(ExportReconciliationError);

    expect(() =>
      reconcileOfficialPdfFields(input, result, {
        supportingForms: { f5329: [{ ...base5329, text: { ...base5329.text, [FORM_5329_2026_FIELDS.line4AdditionalTax]: "1" } }] },
      }),
    ).toThrow(ExportReconciliationError);

    expect(() =>
      reconcileOfficialPdfFields(input, result, {
        supportingForms: { f8959: [{ ...base8959, text: { ...base8959.text, [FORM_8959_2026_FIELDS.line12TotalWageAndRrtaTax]: "1" } }] },
      }),
    ).toThrow(ExportReconciliationError);
  });

  it.skipIf(!HAS_STAGED_2026_TEMPLATES)(
    "succeeds with strict: true on staged 2026 IRS PDF templates for Form 1040, Schedule 2, Form 5329, and Form 8959",
    async () => {
      const input = buildRichReturn(2026, {
        wagesCents: 26_000_000,
        fedWithheldCents: 5_000_000,
        earlyDistCents: 1_000_000,
        foreignTaxCents: 40_000,
        charitableCashCents: 80_000,
        overtimeCents: 200_000,
      });
      const result = calculateReturn(input);
      const templates: OfficialIrsTemplates = {
        f1040: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040.pdf"))),
        f1040s2: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f1040s2.pdf"))),
        f5329: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f5329.pdf"))),
        f8959: new Uint8Array(readFileSync(resolve(FORMS_2026_DIR, "f8959.pdf"))),
      };
      const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
      expect(filled.diagnostics).toEqual([]);
      expect(filled.attachedForms).toEqual(expect.arrayContaining(["f1040s2", "f5329", "f8959"]));

      const extracted = await acroformToFiledPacket(filled.pdf, { taxYear: 2026 });
      expect(extracted.ok).toBe(true);
      if (extracted.ok) {
        const got = lineMap(extracted.packet.lines);
        expect(got.get("Form 1040::24")).toBe(roundToWholeDollarsCents(result.federal.totalTaxCents));
        expect(got.get("Schedule 2::21")).toBe(roundToWholeDollarsCents(scheduleTwoPartTwoTaxCents(result.federal)));
      }
    },
    30_000,
  );

  it("loads triggered 2026 supporting templates through the supplied loader and plans them as attached", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 22_000_000, max: 35_000_000 }),
        fc.integer({ min: 500_000, max: 2_000_000 }),
        async (wagesCents, earlyDistCents) => {
          const input = buildRichReturn(2026, {
            wagesCents,
            fedWithheldCents: 5_000_000,
            earlyDistCents,
            foreignTaxCents: 40_000,
            charitableCashCents: 80_000,
            overtimeCents: 100_000,
          });
          const result = calculateReturn(input);
          const requested: string[] = [];
          const loaded = await loadSupportingTemplates(input, result, async (key) => {
            requested.push(key);
            return new Uint8Array([1]);
          });
          expect(requested).toContain("f1040s2");
          expect(loaded.failures).toEqual([]);
          expect(loaded.templates.f1040s2).toBeInstanceOf(Uint8Array);
          const plan = planSupportingForms(input, result, loaded.templates, loaded.failures);
          expect(plan.reasons).toEqual([]);
          expect(plan.attached.has("f1040s2")).toBe(true);
          expect(plan.attached.has("f1040s3")).toBe(true);
          expect(plan.attached.has("f5329")).toBe(true);
          expect(plan.attached.has("f8959")).toBe(true);
        },
      ),
      { numRuns: 6 },
    );
  });

  it("strictly fills and reconciles Form 4137 tips tax on the year-correct Schedule 2 line without retirement tax", async () => {
    const [templates2025, templates2026] = await Promise.all([syntheticTemplatesForYear(2025), syntheticTemplatesForYear(2026)]);
    const rateCents = (baseCents: number, num: bigint, den: bigint): number => Number((2n * BigInt(baseCents) * num + den) / (2n * den));
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<2025 | 2026>(2025, 2026),
        fc.integer({ min: 2_000_000, max: 8_000_000 }),
        fc.integer({ min: 10_000, max: 500_000 }),
        async (taxYear, wagesCents, tipsCents) => {
          const input: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Job",
                box1WagesCents: wagesCents,
                box2FedWithheldCents: Math.round(wagesCents * 0.1),
                box3SsWagesCents: wagesCents,
                box5MedicareWagesCents: wagesCents,
              },
            ],
            form4137: {
              employers: [{ employerName: "Cafe", owner: "primary", cashTipsReceivedCents: tipsCents, tipsReportedToEmployerCents: 0 }],
            },
          };
          const result = calculateReturn(input);
          const expectedTaxCents = rateCents(tipsCents, 62n, 1000n) + rateCents(tipsCents, 145n, 10000n);
          expect(result.federal.form4137?.schedule2Line5Cents).toBe(expectedTaxCents);
          const templates = taxYear === 2026 ? templates2026 : templates2025;
          const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
          expect(filled.diagnostics).toEqual([]);
          expect(filled.attachedForms).toContain("f4137");
          expect(filled.attachedForms).toContain("f1040s2");
          const s2 = filled.forms.f1040s2;
          if (!s2) throw new Error("Expected filled Schedule 2");
          const tipsField = taxYear === 2026 ? SCHEDULE_2_2026_FIELDS.line16aForm4137Tax : SCHEDULE_2_FIELDS.line5Form4137Tax;
          const retirementField =
            taxYear === 2026 ? SCHEDULE_2_2026_FIELDS.line5AdditionalRetirementTax : SCHEDULE_2_FIELDS.line8AdditionalRetirementTax;
          expect(await readPdfFieldText(s2, tipsField)).toBe(formatIrsDollarString(expectedTaxCents, "cents"));
          const retirementText = await readPdfFieldText(s2, retirementField);
          expect(retirementText === undefined || retirementText === "").toBe(true);
        },
      ),
      { numRuns: 8 },
    );
  }, 60_000);

  it("extracts Schedule C line 31 net profit from filled 2025 and 2026 packets using the year-correct field map", async () => {
    const [templates2025, templates2026] = await Promise.all([syntheticTemplatesForYear(2025), syntheticTemplatesForYear(2026)]);
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<2025 | 2026>(2025, 2026),
        fc.integer({ min: 6_000_000, max: 30_000_000 }),
        fc.integer({ min: 500_000, max: 2_000_000 }),
        async (taxYear, grossReceiptsCents, expensesCents) => {
          const input: TaxReturnInputDraft = {
            taxYear,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            scheduleCBusinesses: [
              {
                owner: "primary",
                principalBusiness: "Consulting",
                businessCode: "541511",
                businessName: "Acme Consulting",
                accountingMethod: "cash",
                materialParticipation: true,
                grossReceiptsCents,
                advertisingCents: expensesCents,
              },
            ],
          };
          const result = calculateReturn(input);
          const expectedNetProfitCents = grossReceiptsCents - expensesCents;
          expect(result.federal.scheduleCNetProfitCents).toBe(expectedNetProfitCents);
          const templates = taxYear === 2026 ? templates2026 : templates2025;
          const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
          expect(filled.diagnostics).toEqual([]);
          expect(filled.attachedForms).toContain("f1040sc");
          const extracted = await acroformToFiledPacket(filled.pdf, { taxYear });
          expect(extracted.ok).toBe(true);
          if (!extracted.ok) return;
          const got = lineMap(extracted.packet.lines);
          expect(got.get("Schedule C::31")).toBe(expectedNetProfitCents);
          expect(got.get("Schedule C::28")).toBeUndefined();
        },
      ),
      { numRuns: 8 },
    );
  }, 60_000);

  it("keeps browser-safe federal form sources aligned with the AcroForm year registry", () => {
    expect(REGISTERED_FEDERAL_SOURCE_YEARS).toEqual(REGISTERED_ACROFORM_YEARS);
    for (const year of REGISTERED_ACROFORM_YEARS) {
      expect(FEDERAL_FORM_SOURCES_BY_YEAR[year]).toBe(acroFormYearPipeline(year).federalFormSources);
      expect(federalFormSourcesForYear(year)).toBe(acroFormYearPipeline(year).federalFormSources);
    }
    expect(federalFormSourcesForYear(2024)).toBe(FEDERAL_FORM_SOURCES_BY_YEAR[2025]);
  });

  it("extracts TY2026 Schedule 2 lines 6, 11, 17b, and 17c and reconciles cleanly with secondOpinion", async () => {
    const templates2026 = await syntheticTemplatesForYear(2026);
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 22_000_000, max: 30_000_000 }),
        fc.integer({ min: 1_500_000, max: 5_000_000 }),
        fc.integer({ min: 1_000_000, max: 4_000_000 }),
        fc.integer({ min: 20_000, max: 150_000 }),
        async (wagesCents, seProfitCents, interestCents, uncollectedFicaCents) => {
          const input: TaxReturnInputDraft = {
            taxYear: 2026,
            filingStatus: "single",
            state: "none",
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Synthetic Corp",
                box1WagesCents: wagesCents,
                box2FedWithheldCents: 4_000_000,
                box5MedicareWagesCents: wagesCents,
                box12: [{ code: "A", amountCents: uncollectedFicaCents }],
              },
            ],
            scheduleCNetProfitCents: seProfitCents,
            form1099Ints: [{ id: "i1", payer: "Synthetic Bank", box1InterestCents: interestCents }],
          };
          const parsedInput = TaxReturnInputSchema.parse(input);
          const result = calculateReturn(parsedInput);
          const f = result.federal;
          const filled = await fillOfficialIrsForms(parsedInput, result, templates2026, { strict: true });
          expect(filled.diagnostics).toEqual([]);
          expect(filled.attachedForms).toContain("f1040s2");

          const extracted = await acroformToFiledPacket(filled.pdf, { taxYear: 2026 });
          expect(extracted.ok).toBe(true);
          if (!extracted.ok) return;
          expect(extracted.packet.schedule2Layout).toBe("ty2026");

          const got = lineMap(extracted.packet.lines);
          const round = (cents: number) => roundToWholeDollarsCents(cents);
          expect(got.get("Schedule 2::6")).toBe(round(f.niitCents));
          const seMed = got.get("Schedule 2::11") ?? -1;
          const wageMed = got.get("Schedule 2::17b") ?? -1;
          expect(seMed).toBeGreaterThan(0);
          expect(wageMed).toBeGreaterThan(0);
          expect(seMed + wageMed).toBe(round(f.additionalMedicareTaxCents));
          expect(got.get("Schedule 2::17c")).toBe(round(uncollectedFicaCents));
          expect(got.has("Schedule 2::12")).toBe(false);
          expect(got.has("Schedule 2::13")).toBe(false);

          const report = secondOpinion(parsedInput, result, extracted.packet, calculateReturn);
          expect(report).toMatchObject({ compared: extracted.packet.lines.length, differences: 0, unresolved: 0 });
          expect(report.rows.find((row) => row.form === "Form 1040" && row.line === "24c")).toMatchObject({
            status: "match",
            workspaceCents: round(f.totalTaxCents),
            filedCents: round(f.totalTaxCents),
          });
          for (const lineId of ["6", "11", "17b", "17c"]) {
            expect(report.rows.find((row) => row.form === "Schedule 2" && row.line === lineId)?.status).toBe("match");
          }
        },
      ),
      { numRuns: 6 },
    );
  }, 60_000);

  it("labels staged 2026 state forms as worksheets and preserves mapped 2025 tiers", () => {
    const states2025 = new Set(Object.keys(manifest2025.states));
    for (const code of US_STATE_CODES) {
      expect(statePdfExportTier(code, undefined, 2025)).toBe(states2025.has(code) ? "official" : "worksheet");
      expect(statePdfExportTier(code, undefined, 2026)).toBe("worksheet");
      expect(statePdfExportLabel(code, undefined, 2026)).toBe("Filing worksheet PDF");
      expect(statePdfExportTier(code, undefined, 2024)).toBe("worksheet");
    }
  });
});
