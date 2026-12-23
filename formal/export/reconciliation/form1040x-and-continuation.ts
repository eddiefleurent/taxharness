import { type OfficialIrsTemplates, fillOfficialIrsForms } from "../../../src/export/acroform-filler.js";
import { fill1040XDocument, generateAmendmentPacket } from "../../../src/export/f1040x-fields.js";
import { FORM_1040X_FIELDS, type Form1040XDraftReport, mapForm1040XFields } from "../../../src/export/federal/f1040x-field-map.js";
import { mapScheduleBFields } from "../../../src/export/federal/irs-field-maps.js";
import { SUPPORTING_FORMS } from "../../../src/export/federal/supporting-forms.js";
import type { FormFieldValues } from "../../../src/export/field-format.js";
import { reconcileForm1040XFields } from "../../../src/export/reconcile/runtime-reconcile-1040x.js";
import { reconcileFormContinuations } from "../../../src/export/reconcile/runtime-reconcile-continuations.js";
import { ExportReconciliationError, type ExportReconciliationIssue, type ReconciliationScope } from "../../../src/export/reconcile/runtime-reconcile-shared.js";
import { type RoundingMode, type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { type TaxCalculationResult, calculateReturn } from "../../../src/tax/engine.js";
import { MODES, lookupOfficialTemplate, readPdfFieldValues } from "./shared.js";
import { PDFDocument, ParseSpeeds } from "pdf-lib";

export interface Form1040XVector {
  label: string;
  kind: "document" | "packet";
  run: (templates: OfficialIrsTemplates, f1040xTemplate: Uint8Array) => Promise<number>;
}

function verify1040XReadback(label: string, report: Form1040XDraftReport, readback: FormFieldValues): number {
  reconcileForm1040XFields(report, readback);
  const expected = mapForm1040XFields(report);
  let checked = 0;
  for (const [name, expectedVal] of Object.entries(expected.text)) {
    const actual = readback.text[name] ?? "";
    const normActual = actual.replace(/\s+/g, " ").trim();
    const normExpected = expectedVal.replace(/\s+/g, " ").trim();
    if (normActual !== normExpected) {
      throw new Error(`${label} ${name}: "${actual}" !== "${expectedVal}"`);
    }
    checked++;
  }
  for (const [name, expectedChecked] of Object.entries(expected.checkboxes)) {
    const actual = readback.checkboxes[name] === true;
    if (actual !== expectedChecked) {
      throw new Error(`${label} ${name}: ${String(actual)} !== ${String(expectedChecked)}`);
    }
    checked++;
  }
  return checked + prove1040XFailsClosed(label, report, readback);
}

const FORM_1040X_TEXT_MUTATIONS = [
  FORM_1040X_FIELDS.taxYear,
  FORM_1040X_FIELDS.line6TaxMethod,
  FORM_1040X_FIELDS.line23AppliedTaxYear,
  FORM_1040X_FIELDS.line25ChildrenCorrectedCount,
  FORM_1040X_FIELDS.part2Explanation,
] as const;

const FORM_1040X_CHECKBOX_MUTATIONS = [
  FORM_1040X_FIELDS.filingStatusQss,
  FORM_1040X_FIELDS.line15Schedule8812,
  FORM_1040X_FIELDS.line15Form8885,
] as const;

function expect1040XRejects(label: string, report: Form1040XDraftReport, tampered: FormFieldValues, field: string): void {
  try {
    reconcileForm1040XFields(report, tampered);
  } catch (error) {
    if (error instanceof ExportReconciliationError && error.issues.some((issue) => issue.field === field)) return;
    throw error;
  }
  throw new Error(`${label} ${field}: tampered readback passed reconciliation`);
}

function prove1040XFailsClosed(label: string, report: Form1040XDraftReport, readback: FormFieldValues): number {
  for (const field of FORM_1040X_TEXT_MUTATIONS) {
    const text = { ...readback.text, [field]: `${readback.text[field] ?? ""}9` };
    expect1040XRejects(label, report, { ...readback, text }, field);
  }
  for (const field of FORM_1040X_CHECKBOX_MUTATIONS) {
    const checkboxes = { ...readback.checkboxes, [field]: readback.checkboxes[field] !== true };
    expect1040XRejects(label, report, { ...readback, checkboxes }, field);
  }
  return FORM_1040X_TEXT_MUTATIONS.length + FORM_1040X_CHECKBOX_MUTATIONS.length;
}

function build1040XRows(pairs: Record<string, readonly [number, number]>): Form1040XDraftReport["rows"] {
  const lines = ["1", "2", "3", "4a", "4b", "5", "6", "7", "8", "10", "11", "12", "13", "14", "15"] as const;
  return lines.map((line) => {
    const [orig, corr] = pairs[line] ?? [0, 0];
    return { line, label: `Line ${line}`, originalCents: orig, changeCents: corr - orig, correctedCents: corr };
  });
}

export const FORM_1040X_VECTORS: readonly Form1040XVector[] = [
  {
    label: "1040-X document wholeDollar credits, dependents, carryover year, and Part II",
    kind: "document",
    run: async (_templates, f1040xTemplate) => {
      const report: Form1040XDraftReport = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        taxMethod: "Qualified Dividends and Capital Gain Tax Worksheet",
        rows: build1040XRows({
          "1": [8_500_000, 9_250_049],
          "2": [1_500_000, 1_500_000],
          "3": [7_000_000, 7_750_049],
          "5": [7_000_000, 7_750_049],
          "6": [1_020_000, 1_185_051],
          "7": [100_000, 200_000],
          "8": [920_000, 985_051],
          "11": [920_000, 985_051],
          "12": [1_000_000, 1_050_000],
          "15": [50_000, 150_000],
        }),
        refundableCredits: {
          schedule8812: true,
          form2439: false,
          form4136: true,
          form8863: true,
          form8885: false,
          form8962: true,
          other: "Form 8888",
        },
        settlement: {
          "16": 0,
          "17": 1_200_000,
          "18": 0,
          "19": 1_200_000,
          "20": 0,
          "21": 214_949,
          "22": 89_900,
          "23": 125_049,
        },
        dependents: {
          changed: true,
          children: { originalCount: 1, changeCount: 1, correctedCount: 2 },
          other: { originalCount: 0, changeCount: 1, correctedCount: 1 },
          moreThanFour: true,
          line30: [
            {
              livedWithYouMoreThanHalfYear: true,
              livedInUsMoreThanHalfYear: true,
              fullTimeStudent: true,
              permanentlyDisabled: false,
              childTaxCredit: true,
              creditForOtherDependents: false,
            },
            {
              livedWithYouMoreThanHalfYear: false,
              livedInUsMoreThanHalfYear: true,
              fullTimeStudent: false,
              permanentlyDisabled: true,
              childTaxCredit: false,
              creditForOtherDependents: true,
            },
          ],
        },
        explanation: "Added qualifying child dependent, refundable credits, and applied overpayment to 2026 estimated tax.",
      };
      const rendered = await fill1040XDocument(f1040xTemplate, report);
      const doc = await PDFDocument.load(rendered.bytes, { parseSpeed: ParseSpeeds.Fastest });
      const pdfReadback = readPdfFieldValues(doc.getForm());
      return verify1040XReadback("1040-X document wholeDollar", report, pdfReadback);
    },
  },
  {
    label: "1040-X document cents QSS negative changes, balance due, and dependent decrease",
    kind: "document",
    run: async (_templates, f1040xTemplate) => {
      const report: Form1040XDraftReport = {
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        roundingMode: "cents",
        taxMethod: "Tax Table",
        rows: build1040XRows({
          "1": [12_000_050, 11_450_025],
          "2": [3_000_000, 3_000_000],
          "3": [9_000_050, 8_450_025],
          "5": [9_000_050, 8_450_025],
          "6": [1_100_010, 1_034_005],
          "7": [400_000, 200_000],
          "8": [700_010, 834_005],
          "11": [700_010, 834_005],
          "12": [750_000, 750_000],
          "15": [0, 0],
        }),
        settlement: {
          "16": 0,
          "17": 750_000,
          "18": 49_990,
          "19": 700_010,
          "20": 133_995,
          "21": 0,
          "22": 0,
          "23": 0,
        },
        dependents: {
          changed: true,
          children: { originalCount: 2, changeCount: -1, correctedCount: 1 },
          other: { originalCount: 1, changeCount: -1, correctedCount: 0 },
          moreThanFour: false,
          line30: [
            {
              livedWithYouMoreThanHalfYear: true,
              livedInUsMoreThanHalfYear: true,
              fullTimeStudent: false,
              permanentlyDisabled: false,
              childTaxCredit: true,
              creditForOtherDependents: false,
            },
          ],
        },
        explanation: "Corrected dependent count and adjusted income in exact cents mode.",
      };
      const rendered = await fill1040XDocument(f1040xTemplate, report);
      const doc = await PDFDocument.load(rendered.bytes, { parseSpeed: ParseSpeeds.Fastest });
      const pdfReadback = readPdfFieldValues(doc.getForm());
      return verify1040XReadback("1040-X document cents", report, pdfReadback);
    },
  },
  {
    label: "1040-X amendment packet wholeDollar with dependent change and Schedule 8812",
    kind: "packet",
    run: async (templates, f1040xTemplate) => {
      const baseDraft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 800_000 }],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      };
      const correctedDraft: TaxReturnInputDraft = {
        ...baseDraft,
        form1099Ints: [{ id: "int1", payer: "Savings Bank", box1InterestCents: 180_000 }],
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [
            {
              age: 6,
              qualifyingChildUnder17: true,
              tin: "work_ssn",
              meetsCitizenshipRequirement: true,
              eicDetails: { monthsInUs: 12 },
            },
          ],
        },
      };
      const load = async (key: string) => lookupOfficialTemplate(templates, f1040xTemplate, key);
      const packet = await generateAmendmentPacket(
        TaxReturnInputSchema.parse(correctedDraft),
        {
          original: TaxReturnInputSchema.parse(baseDraft),
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          reason: "credits",
          confirmed: true,
        },
        load,
      );
      if (!packet.forms.includes("f1040x") || !packet.forms.includes("f1040") || !packet.forms.includes("f1040s8")) {
        throw new Error(`1040-X packet wholeDollar missing expected forms: ${packet.forms.join(",")}`);
      }
      const doc = await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest });
      const pdfReadback = readPdfFieldValues(doc.getForm(), "f1040x.");
      return verify1040XReadback("1040-X packet wholeDollar", packet.report, pdfReadback);
    },
  },
  {
    label: "1040-X amendment packet with qualified dividends and capital gain tax method",
    kind: "packet",
    run: async (templates, f1040xTemplate) => {
      const baseDraft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 8_000_000, box2FedWithheldCents: 1_500_000 }],
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      };
      const correctedDraft: TaxReturnInputDraft = {
        ...baseDraft,
        form1099Divs: [{ id: "div1", payer: "Vanguard", box1aOrdinaryDividendsCents: 450_025, box1bQualifiedDividendsCents: 400_025 }],
        capitalLots: [
          {
            id: "lot1",
            broker: "Broker",
            description: "VTI",
            source: "1099-b",
            term: "long",
            covered: true,
            dateAcquired: "2020-01-15",
            dateSold: "2025-07-01",
            proceedsCents: 1_500_075,
            costBasisCents: 1_000_025,
          },
        ],
      };
      const load = async (key: string) => lookupOfficialTemplate(templates, f1040xTemplate, key);
      const packet = await generateAmendmentPacket(
        TaxReturnInputSchema.parse(correctedDraft),
        {
          original: TaxReturnInputSchema.parse(baseDraft),
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          reason: "income",
          confirmed: true,
        },
        load,
      );
      if (!packet.forms.includes("f1040x") || !packet.forms.includes("f1040") || !packet.forms.includes("f1040sd")) {
        throw new Error(`1040-X packet capital gains missing expected forms: ${packet.forms.join(",")}`);
      }
      const doc = await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest });
      const pdfReadback = readPdfFieldValues(doc.getForm(), "f1040x.");
      return verify1040XReadback("1040-X packet capital gains", packet.report, pdfReadback);
    },
  },
];

export interface ContinuationVector {
  label: string;
  scope: ReconciliationScope;
  expectedStatements: number;
  buildDraft: (mode: RoundingMode) => TaxReturnInputDraft;
  mapValues: (input: TaxReturnInput, result: TaxCalculationResult) => FormFieldValues;
}

export const CONTINUATION_VECTORS: readonly ContinuationVector[] = [
  {
    label: "Schedule B overflow interest and dividend continuations",
    scope: "f1040sb",
    expectedStatements: 2,
    buildDraft: (mode) => ({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: mode,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 900_000 }],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      form1099Ints: Array.from({ length: 16 }, (_, i) => ({
        id: `int-${i + 1}`,
        payer: `Interest Bank ${i + 1}`,
        box1InterestCents: 15_000 + i * 137,
      })),
      form1099Divs: Array.from({ length: 17 }, (_, i) => ({
        id: `div-${i + 1}`,
        payer: `Dividend Fund ${i + 1}`,
        box1aOrdinaryDividendsCents: 20_000 + i * 149,
        box1bQualifiedDividendsCents: 10_000,
      })),
    }),
    mapValues: (input, result) => mapScheduleBFields(input, result),
  },
  {
    label: "Schedule C Part V overflow other expenses continuation",
    scope: "supporting",
    expectedStatements: 1,
    buildDraft: (mode) => ({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: mode,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 800_000 }],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      scheduleCBusinesses: [
        {
          owner: "primary",
          businessName: "Overflow Studio LLC",
          principalBusiness: "Software Consulting",
          grossReceiptsCents: 4_500_000,
          otherExpenses: Array.from({ length: 12 }, (_, i) => ({
            description: `Custom Expense ${i + 1}`,
            amountCents: 12_500 + i * 163,
          })),
        },
      ],
    }),
    mapValues: (input, result) => SUPPORTING_FORMS.f1040sc.map(input, result),
  },
  {
    label: "Form 4562 Part VI overflow IRC 195 startup amortization continuation",
    scope: "supporting",
    expectedStatements: 1,
    buildDraft: (mode) => ({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: mode,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      scheduleCBusinesses: [
        {
          owner: "primary",
          businessName: "Alpha Launch LLC",
          principalBusiness: "Software",
          grossReceiptsCents: 800_000,
          startupCosts: { description: "Alpha Launch", totalCostCents: 1_400_050, placedInServiceDate: "2025-02-01", priorAmortizationCents: 0 },
        },
        {
          owner: "primary",
          businessName: "Beta Launch LLC",
          principalBusiness: "Design",
          grossReceiptsCents: 600_000,
          startupCosts: { description: "Beta Launch", totalCostCents: 1_700_049, placedInServiceDate: "2025-04-01", priorAmortizationCents: 0 },
        },
        {
          owner: "primary",
          businessName: "Gamma Launch LLC",
          principalBusiness: "Advisory",
          grossReceiptsCents: 500_000,
          startupCosts: { description: "Gamma Launch", totalCostCents: 2_100_051, placedInServiceDate: "2025-06-01", priorAmortizationCents: 0 },
        },
      ],
    }),
    mapValues: (input, result) => SUPPORTING_FORMS.f4562.map(input, result),
  },
  {
    label: "Form 6781 Part I overflow section 1256 contracts continuation",
    scope: "supporting",
    expectedStatements: 1,
    buildDraft: (mode) => ({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: mode,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 8_000_000, box2FedWithheldCents: 1_400_000 }],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      form6781: {
        contracts: [
          { description: "ES Futures Q1", lossCents: 100_025, gainCents: 0 },
          { description: "NQ Futures Q2", lossCents: 0, gainCents: 300_075 },
          { description: "CL Futures Q3", lossCents: 50_049, gainCents: 0 },
          { description: "GC Futures Q4", lossCents: 0, gainCents: 200_051 },
          { description: "ZN Futures Q4", lossCents: 25_033, gainCents: 120_044 },
        ],
      },
    }),
    mapValues: (input, result) => SUPPORTING_FORMS.f6781.map(input, result),
  },
];

export function continuationTasks(): Array<{ vector: ContinuationVector; mode: RoundingMode }> {
  return CONTINUATION_VECTORS.flatMap((vector) => MODES.map((mode) => ({ vector, mode })));
}

export async function proveContinuationVector(
  vector: ContinuationVector,
  mode: RoundingMode,
  templates: OfficialIrsTemplates,
): Promise<number> {
  const input = TaxReturnInputSchema.parse(vector.buildDraft(mode));
  const result = calculateReturn(input);
  const values = vector.mapValues(input, result);
  const statements = values.continuations ?? [];
  if (statements.length !== vector.expectedStatements) {
    throw new Error(`${vector.label} (${mode}): expected ${vector.expectedStatements} continuation statements, got ${statements.length}`);
  }
  const issues: ExportReconciliationIssue[] = [];
  reconcileFormContinuations(vector.scope, values, issues);
  if (issues.length > 0) {
    throw new Error(`${vector.label} (${mode}): continuation reconciliation issues: ${JSON.stringify(issues)}`);
  }
  const filled = await fillOfficialIrsForms(input, result, templates);
  const badWarnings = filled.warnings.filter((w) => w.includes("missing AcroForm") || w.includes("falling back"));
  if (badWarnings.length > 0) {
    throw new Error(`${vector.label} (${mode}): ${badWarnings.join("; ")}`);
  }
  const merged = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
  if (merged.getPageCount() <= 0) {
    throw new Error(`${vector.label} (${mode}): rendered PDF has no pages`);
  }
  let checks = 0;
  for (const [index, statement] of statements.entries()) {
    for (const check of statement.totalChecks) {
      const target = statement.rows.findIndex((row) => /[0-9]/.test(row[check.columnIndex] ?? ""));
      if (target < 0) throw new Error(`${vector.label} (${mode}): ${check.parentField} has no amount rows`);
      const rows = statement.rows.map((row, rowIndex) =>
        rowIndex === target ? row.map((cell, column) => (column === check.columnIndex ? bumpAmount(cell) : cell)) : row,
      );
      const tampered = statements.map((entry, i) => (i === index ? { ...statement, rows } : entry));
      checks += expectContinuationRejects(vector, mode, { ...values, continuations: tampered }, "continuation_total_mismatch");
      if (statement.totalsRow) {
        const totalsRow = statement.totalsRow.map((cell, column) => (column === check.columnIndex ? bumpAmount(cell) : cell));
        const badTotals = statements.map((entry, i) => (i === index ? { ...statement, totalsRow } : entry));
        checks += expectContinuationRejects(vector, mode, { ...values, continuations: badTotals }, "continuation_totals_row_mismatch");
      }
    }
  }
  return checks;
}

function bumpAmount(cell: string): string {
  if (!/[0-9]/.test(cell)) throw new Error(`continuation amount cell has no digits: ${cell}`);
  return cell.replace(/[0-9](?=[^0-9]*$)/, (digit) => String((Number(digit) + 1) % 10));
}

function expectContinuationRejects(vector: ContinuationVector, mode: RoundingMode, values: FormFieldValues, code: string): number {
  const issues: ExportReconciliationIssue[] = [];
  reconcileFormContinuations(vector.scope, values, issues);
  if (!issues.some((issue) => issue.code === code)) {
    throw new Error(`${vector.label} (${mode}): tampered continuation did not raise ${code}: ${JSON.stringify(issues)}`);
  }
  return 1;
}

