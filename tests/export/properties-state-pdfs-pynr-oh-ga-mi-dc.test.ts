import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { DC_D40_FIELDS } from "../../src/export/states/id-dc-mt-field-maps.js";
import { GA_500_FIELDS, MI_1040_FIELDS, OH_IT1040_FIELDS } from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import {
  DC_D40_PART_YEAR_FIELDS,
  DC_D40B_FIELDS,
  MI_SCHNR_FIELDS,
  mapDcD40bFields,
  mapDcD40FieldsPyNr,
  mapMi1040FieldsPyNr,
  mapMiSchNrFields,
} from "../../src/export/states/pynr-mi-dc-field-maps.js";
import {
  GA_500_SCH3_FIELDS,
  mapGa500FieldsPyNr,
  mapOhIt1040FieldsPyNr,
  mapOhItNrcFields,
  OH_ITNRC_FIELDS,
} from "../../src/export/states/pynr-oh-ga-mi-dc-field-maps.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import type { StateReturnResult } from "../../src/tax/states/client.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

type SupportedState = "OH" | "GA" | "MI" | "DC";
type ResidencyKind = "part_year" | "nonresident";
type Status = "single" | "mfj" | "mfs" | "hoh" | "mfj";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const hasRealAssets =
  (["f1040", "f1040sb", "f1040sd", "f8949"] as const).every((k) => existsSync(resolve(FORMS_DIR, `${k}.pdf`))) &&
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS.every((k) => existsSync(resolve(FORMS_DIR, "states", `${k}.pdf`)));

function loadRealTemplates(): OfficialIrsTemplates {
  const stateTemplates = Object.fromEntries(
    OFFICIAL_STATE_FORM_TEMPLATE_KEYS.map((k) => [k, readFileSync(resolve(FORMS_DIR, "states", `${k}.pdf`))]),
  ) as OfficialStateTemplates;
  return {
    f1040: readFileSync(resolve(FORMS_DIR, "f1040.pdf")),
    f1040sb: readFileSync(resolve(FORMS_DIR, "f1040sb.pdf")),
    f1040sd: readFileSync(resolve(FORMS_DIR, "f1040sd.pdf")),
    f8949: readFileSync(resolve(FORMS_DIR, "f8949.pdf")),
    stateTemplates,
  };
}

function makeInput(
  state: SupportedState,
  withheldCents: number,
  estimatedCents: number,
  residency: ResidencyKind,
  extra: Partial<TaxReturnInputDraft> = {},
  wagesCents = 11_000_000,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 1_800_000,
        state,
        box16StateWagesCents: Math.round(wagesCents * 0.5),
        box17StateWithheldCents: withheldCents,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: estimatedCents },
    partYearStates: [{ state, residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.5 }],
    ...extra,
  };
}

const whole = (cents: number): string => String(Math.round(cents / 100));
const num = (text: Record<string, string>, field: string): number => Number(text[field] ?? "0");

function stateOf(result: TaxCalculationResult): StateReturnResult {
  return (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
}

function lineOf(s: StateReturnResult, line: string): number {
  return s.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

async function filledTextValues(pdf: Uint8Array, key: OfficialStateTemplateKey): Promise<Record<string, string>> {
  const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
  const values: Record<string, string> = {};
  for (const field of doc.getForm().getFields()) {
    if (field instanceof PDFTextField) values[field.getName()] = field.getText() ?? "";
  }
  return Object.fromEntries(
    Object.entries(values)
      .filter(([name]) => name.startsWith(`${key}.`))
      .map(([name, v]) => [name.slice(key.length + 1), v]),
  );
}

async function loadDecrypted(key: OfficialStateTemplateKey): Promise<PDFDocument> {
  const bytes = await decryptPdfIfEncrypted(new Uint8Array(readFileSync(resolve(FORMS_DIR, "states", `${key}.pdf`))));
  return PDFDocument.load(bytes, { ignoreEncryption: true });
}

function fieldText(doc: PDFDocument, field: string): string {
  const found = doc.getForm().getFieldMaybe(field);
  if (!found || !(found instanceof PDFTextField)) throw new Error(`${field} not a text field`);
  return found.getText() ?? "";
}

function expectPaymentsIdentity(
  mapped: Record<string, string>,
  paymentsField: string,
  taxField: string,
  refundField: string,
  owedField: string,
  s: StateReturnResult,
): void {
  const payments = sumSafeCents([
    s.withholdingCents,
    s.localWithholdingCents ?? 0,
    s.estimatedPaymentsCents,
    s.refundableCreditsCents ?? 0,
  ]);
  expect(Number(mapped[paymentsField]), "payments").toBe(Number(whole(payments)));
  expect(Number(mapped[taxField]), "tax").toBe(Number(whole(s.totalTaxCents)));
  expect(Number(mapped[refundField]), "refund").toBe(Number(whole(s.refundCents)));
  expect(Number(mapped[owedField]), "owed").toBe(Number(whole(s.amountOwedCents)));
  expect(Number(mapped[paymentsField]) - Number(mapped[taxField])).toBe(Number(mapped[refundField]) - Number(mapped[owedField]));
}

const EXPECTED_SPECS: Record<SupportedState, Record<ResidencyKind, OfficialStateTemplateKey[]>> = {
  OH: { part_year: ["oh_it1040", "oh_itnrc"], nonresident: ["oh_it1040", "oh_itnrc"] },
  GA: { part_year: ["ga_500"], nonresident: ["ga_500"] },
  MI: { part_year: ["mi_1040", "mi_schnr"], nonresident: ["mi_1040", "mi_schnr"] },
  DC: { part_year: ["dc_d40"], nonresident: ["dc_d40b"] },
};

describe.skipIf(!hasRealAssets)("official 2025 OH GA MI DC PY/NR AcroForm PDFs", () => {
  it("exposes every mapped field name on the real 2025 PDFs", async () => {
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; fields: readonly string[] }> = [
      { key: "oh_itnrc", fields: [...Object.values(OH_ITNRC_FIELDS)] },
      { key: "oh_it1040", fields: [...Object.values(OH_IT1040_FIELDS)] },
      { key: "ga_500", fields: [...Object.values(GA_500_FIELDS), ...Object.values(GA_500_SCH3_FIELDS)] },
      { key: "mi_schnr", fields: [...Object.values(MI_SCHNR_FIELDS)] },
      { key: "mi_1040", fields: [...Object.values(MI_1040_FIELDS)] },
      { key: "dc_d40b", fields: [...Object.values(DC_D40B_FIELDS)] },
      { key: "dc_d40", fields: [...Object.values(DC_D40_FIELDS), ...Object.values(DC_D40_PART_YEAR_FIELDS)] },
    ];
    for (const { key, fields } of cases) {
      const doc = await loadDecrypted(key);
      const names = new Set(
        doc
          .getForm()
          .getFields()
          .map((f) => f.getName()),
      );
      expect(names.size).toBeGreaterThan(0);
      for (const field of fields) expect(names.has(field), `${key} missing ${field}`).toBe(true);
    }
  });
  it("routes part-year and nonresident OH GA MI DC returns to the official templates", () => {
    for (const state of ["OH", "GA", "MI", "DC"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const input = TaxReturnInputSchema.parse(makeInput(state, 450_000, 50_000, residency));
        const result = calculateReturn(input);
        const plan = planStatePdfExports(input, result).find((p) => p.code === state);
        expect(plan?.tier, `${state} ${residency}`).toBe("official");
        expect(plan?.specs.map((spec) => spec.key)).toEqual(EXPECTED_SPECS[state][residency]);
        expect(plan?.acroformUnavailableReason).toBeUndefined();
      }
    }
  });
  it("fills OH IT 1040 + IT NRC part-year and nonresident refund cases with $0 reconciliation", async () => {
    const F = OH_IT1040_FIELDS;
    const G = OH_ITNRC_FIELDS;
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("OH", 800_000, 50_000, residency));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe("OH");
      expect(s.refundCents).toBeGreaterThan(0);
      const main = mapOhIt1040FieldsPyNr(input, s, result);
      const nrc = mapOhItNrcFields(input, s, result, input.partYearStates?.[0]);
      expect(main.text[F.taxBeforeCredits]).toBe(whole(lineOf(s, "IT 1040 8c")));
      expect(main.text[F.taxableIncome]).toBe(whole(lineOf(s, "IT 1040 5")));
      expect(Number(main.text[F.ohioAgi]) - Number(main.text[F.exemption])).toBe(Number(main.text[F.taxableIncome]));
      expect(Number(main.text[F.taxableIncome]) - Number(main.text[F.businessIncome])).toBe(Number(main.text[F.nonbusinessIncome]));
      expect(main.text[F.creditsLine9]).toBe(whole(lineOf(s, "NRC 20")));
      expect(Number(main.text[F.taxBeforeCredits]) - Number(main.text[F.creditsLine9])).toBe(Number(main.text[F.taxAfterCredits]));
      expect(main.text[F.taxAfterCredits]).toBe(whole(s.totalTaxCents));
      expect(nrc.text[G.totalOhioAgi]).toBe(whole(lineOf(s, "NRC 15")));
      expect(nrc.text[G.ohioSourceAgi]).toBe(whole(lineOf(s, "NRC 14")));
      expect(Number(nrc.text[G.totalOhioAgi]) - Number(nrc.text[G.ohioSourceAgi])).toBe(Number(nrc.text[G.nonOhioPortion]));
      expect(nrc.text[G.nonresidentCredit]).toBe(whole(lineOf(s, "NRC 20")));
      expect(Number(nrc.text[G.line9B])).toBe(Number(nrc.text[G.ohioSourceAgi]));
      expectPaymentsIdentity(main.text, F.totalPayments, F.totalTax, F.refund, F.taxDue, s);
      const filled = await fillOfficialIrsForms(input, result, loadRealTemplates());
      expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === "OH")).toMatchObject({
        tier: "official",
        templateKeys: ["oh_it1040", "oh_itnrc"],
      });
      const mainValues = await filledTextValues(filled.pdf, "oh_it1040");
      for (const [name, expected] of Object.entries(main.text)) expect(mainValues[name], `oh_it1040.${name}`).toBe(expected);
      const nrcValues = await filledTextValues(filled.pdf, "oh_itnrc");
      for (const [name, expected] of Object.entries(nrc.text)) expect(nrcValues[name], `oh_itnrc.${name}`).toBe(expected);
    }
  }, 30_000);
  it("fills OH IT 1040 + IT NRC balance-due cases with $0 reconciliation", async () => {
    const input = TaxReturnInputSchema.parse(makeInput("OH", 100_000, 0, "part_year"));
    const result = calculateReturn(input);
    const s = stateOf(result);
    expect(s.amountOwedCents).toBeGreaterThan(0);
    const main = mapOhIt1040FieldsPyNr(input, s, result);
    expect(main.text[OH_IT1040_FIELDS.amountDue]).toBe(whole(s.amountOwedCents));
    expect(main.text[OH_IT1040_FIELDS.refund]).toBe("0");
    expectPaymentsIdentity(
      main.text,
      OH_IT1040_FIELDS.totalPayments,
      OH_IT1040_FIELDS.totalTax,
      OH_IT1040_FIELDS.refund,
      OH_IT1040_FIELDS.taxDue,
      s,
    );
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    expect(filled.keys.includes("oh_itnrc")).toBe(true);
  }, 30_000);
  it("fills GA Form 500 + Schedule 3 part-year and nonresident cases with $0 reconciliation", async () => {
    const F = GA_500_FIELDS;
    const G = GA_500_SCH3_FIELDS;
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("GA", 800_000, 50_000, residency));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe("GA");
      expect(s.refundCents).toBeGreaterThan(0);
      const mapped = mapGa500FieldsPyNr(input, s, result, input.partYearStates?.[0]);
      expect(mapped.text[F.residencyStatus]).toBe(residency === "part_year" ? "2" : "3");
      expect(mapped.text[G.agiA]).toBe(whole(lineOf(s, "Sch 3 8A")));
      expect(mapped.text[G.agiC]).toBe(whole(lineOf(s, "Sch 3 8C")));
      expect(Number(mapped.text[G.agiA]) - Number(mapped.text[G.agiB])).toBe(Number(mapped.text[G.agiC]));
      expect(Number(mapped.text[G.totalA]) + Number(mapped.text[G.adjSch1A])).toBe(Number(mapped.text[G.agiA]));
      expect(Number(mapped.text[G.proratedTotal])).toBe(Number(mapped.text[G.deduction]) + Number(mapped.text[G.dependentExemption]));
      expect(mapped.text[G.taxableIncome]).toBe(whole(lineOf(s, "Sch 3 12")));
      expect(Number(mapped.text[G.incomeBeforeNol])).toBe(Number(mapped.text[G.agiC]) - Number(mapped.text[G.taxableIncome]));
      expect(Number(mapped.text[G.incomeBeforeNol])).toBe(Number(whole(s.taxableIncomeCents)));
      expect(mapped.text[F.taxableIncome]).toBe(mapped.text[G.incomeBeforeNol]);
      for (const blank of [
        F.adjustments,
        F.gaAgi,
        F.standardDeduction,
        F.itemizedDeduction,
        F.incomeAfterDeduction,
        F.dependentCount14,
        F.dependentExemption,
      ]) {
        expect(mapped.text[blank]).toBe("");
      }
      expect(
        Math.abs(Number(mapped.text[G.ratio]) - (100 * Number(mapped.text[G.agiC])) / Math.max(1, Number(mapped.text[G.agiA]))),
      ).toBeLessThanOrEqual(0.01);
      expectPaymentsIdentity(mapped.text, F.totalPrepayments, F.balanceAfterCredits, F.overpayment, F.balanceDue, s);
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === "GA")).toMatchObject({ tier: "official", templateKeys: ["ga_500"] });
      const values = filled.text("ga_500");
      for (const [name, expected] of Object.entries(mapped.text)) expect(values[name], `ga_500.${name}`).toBe(expected);
    }
  }, 30_000);
  it("fills MI-1040 + Schedule NR part-year and nonresident cases with $0 reconciliation", async () => {
    const F = MI_1040_FIELDS;
    const G = MI_SCHNR_FIELDS;
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("MI", 800_000, 50_000, residency));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe("MI");
      expect(s.refundCents).toBeGreaterThan(0);
      const main = mapMi1040FieldsPyNr(input, s, result, input.partYearStates?.[0]);
      const nr = mapMiSchNrFields(input, s, result, input.partYearStates?.[0]);
      expect(nr.text[G.incomeB]).toBe(whole(lineOf(s, "NR 14A")));
      expect(nr.text[G.totalIncome]).toBe(whole(lineOf(s, "NR 14B")));
      expect(Number(nr.text[G.totalA]) - Number(nr.text[G.adjustmentsA])).toBe(Number(nr.text[G.incomeA]));
      expect(Number(nr.text[G.totalB]) - Number(nr.text[G.adjustmentsB])).toBe(Number(nr.text[G.incomeB]));
      expect(Number(nr.text[G.totalC]) - Number(nr.text[G.adjustmentsC])).toBe(Number(nr.text[G.incomeC]));
      expect(Number(nr.text[G.incomeB]) + Number(nr.text[G.incomeC])).toBe(Number(nr.text[G.incomeA]));
      expect(nr.text[G.allowanceFull]).toBe(whole(lineOf(s, "NR 15")));
      expect(nr.text[G.allowanceProrated]).toBe(whole(lineOf(s, "NR 16")));
      expect(nr.text[G.allowanceProrated]).toBe(main.text[F.exemptionAllowance]);
      expect(main.text[F.incomeSubjectToTax]).toBe(nr.text[G.incomeB]);
      expect(Number(main.text[F.totalIncome]) - Number(main.text[F.subtractions])).toBe(Number(main.text[F.incomeSubjectToTax]));
      expect(Number(main.text[F.incomeSubjectToTax]) - Number(main.text[F.exemptionAllowance])).toBe(Number(main.text[F.taxableIncome]));
      expectPaymentsIdentity(main.text, F.totalPayments, F.totalTaxLiability, F.refund, F.amountOwed, s);
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === "MI")).toMatchObject({ tier: "official", templateKeys: ["mi_1040", "mi_schnr"] });
      const nrValues = filled.text("mi_schnr");
      for (const [name, expected] of Object.entries(nr.text)) expect(nrValues[name], `mi_schnr.${name}`).toBe(expected);
      const boxes = filled.checks("mi_schnr");
      expect(boxes[G.nonresidentCheckbox]).toBe(residency === "nonresident");
      expect(boxes[G.partYearCheckbox]).toBe(residency === "part_year");
      const mainBoxes = filled.checks("mi_1040");
      expect(mainBoxes[F.residentCheckbox]).toBe(false);
      expect(mainBoxes[F.nonresidentCheckbox]).toBe(residency === "nonresident");
      expect(mainBoxes[F.partYearCheckbox]).toBe(residency === "part_year");
    }
  }, 30_000);
  it("fills DC D-40 part-year cases and D-40B nonresident refunds with $0 reconciliation", async () => {
    const pyInput = TaxReturnInputSchema.parse(makeInput("DC", 800_000, 50_000, "part_year"));
    const pyResult = calculateReturn(pyInput);
    const py = stateOf(pyResult);
    expect(py.code).toBe("DC");
    expect(py.refundCents).toBeGreaterThan(0);
    const pyMapped = mapDcD40FieldsPyNr(pyInput, py, pyResult, pyInput.partYearStates?.[0]);
    const PF = DC_D40_FIELDS;
    expect(pyMapped.text[PF.dcAgi]).toBe(whole(lineOf(py, "Line 8")));
    expect(pyMapped.text[PF.deduction]).toBe(whole(lineOf(py, "Deductions")));
    expect(pyMapped.text[PF.taxableIncome]).toBe(whole(py.taxableIncomeCents));
    expect(pyMapped.text[PF.tax]).toBe(whole(lineOf(py, "Tax")));
    expect(Number(pyMapped.text[PF.tax]) - Number(pyMapped.text[PF.totalNonrefCredits])).toBe(Number(pyMapped.text[PF.totalTax]));
    expect(pyMapped.text[DC_D40_PART_YEAR_FIELDS.partYearFrom]).toBe("01012025");
    expect(pyMapped.text[DC_D40_PART_YEAR_FIELDS.partYearTo]).toBe("06302025");
    expect(pyMapped.checkboxes[DC_D40_PART_YEAR_FIELDS.partYearCheckbox]).toBe(true);
    const pyPayments = sumSafeCents([py.withholdingCents, py.estimatedPaymentsCents, py.refundableCreditsCents ?? 0]);
    expect(Number(pyMapped.text[PF.totalPayments])).toBe(Number(whole(pyPayments)));
    expect(Number(pyMapped.text[PF.totalPayments]) - Number(pyMapped.text[PF.totalTax])).toBe(
      Number(pyMapped.text[PF.refund]) - Number(pyMapped.text[PF.totalAmountDue]),
    );
    const pyFilled = await fillStateOnly(pyInput, pyResult);
    expect(pyFilled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    expect(pyFilled.stateExports?.find((e) => e.code === "DC")).toMatchObject({ tier: "official", templateKeys: ["dc_d40"] });
    const pyValues = pyFilled.text("dc_d40");
    for (const [name, expected] of Object.entries(pyMapped.text)) expect(pyValues[name], `dc_d40.${name}`).toBe(expected);
    const pyBoxes = pyFilled.checks("dc_d40");
    expect(pyBoxes[DC_D40_PART_YEAR_FIELDS.partYearCheckbox]).toBe(true);
    const nrInput = TaxReturnInputSchema.parse(makeInput("DC", 800_000, 50_000, "nonresident"));
    const nrResult = calculateReturn(nrInput);
    const nr = stateOf(nrResult);
    expect(nr.totalTaxCents).toBe(0);
    expect(nr.taxableIncomeCents).toBe(0);
    const bMapped = mapDcD40bFields(nrInput, nr, nrResult);
    expect(bMapped.text[DC_D40B_FIELDS.withholding]).toBe(whole(nr.withholdingCents));
    expect(bMapped.text[DC_D40B_FIELDS.estimatedPayments]).toBe(whole(nr.estimatedPaymentsCents));
    expect(Number(bMapped.text[DC_D40B_FIELDS.withholding]) + Number(bMapped.text[DC_D40B_FIELDS.estimatedPayments])).toBe(
      Number(bMapped.text[DC_D40B_FIELDS.refundRequest]),
    );
    expect(bMapped.text[DC_D40B_FIELDS.refundRequest]).toBe(whole(nr.refundCents));
    const nrFilled = await fillStateOnly(nrInput, nrResult);
    expect(nrFilled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    expect(nrFilled.stateExports?.find((e) => e.code === "DC")).toMatchObject({ tier: "official", templateKeys: ["dc_d40b"] });
    const bValues = nrFilled.text("dc_d40b");
    for (const [name, expected] of Object.entries(bMapped.text)) expect(bValues[name], `dc_d40b.${name}`).toBe(expected);
  }, 40_000);
  it("keeps mapped PY/NR amounts non-negative and footing across filing statuses", () => {
    const statuses: Status[] = ["single", "mfj", "mfs", "hoh", "mfj"];
    const extras: Partial<TaxReturnInputDraft>[] = [
      {},
      { filingStatus: "mfj" },
      { filingStatus: "mfs" },
      { filingStatus: "hoh" },
      { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
    ];
    for (let i = 0; i < statuses.length; i++) {
      for (const state of ["OH", "GA", "MI", "DC"] as const) {
        const input = TaxReturnInputSchema.parse(makeInput(state, 500_000, 25_000, "part_year", extras[i]!));
        const result = calculateReturn(input);
        const s = stateOf(result);
        const residency = input.partYearStates?.[0];
        const mappedList =
          state === "OH"
            ? [mapOhIt1040FieldsPyNr(input, s, result), mapOhItNrcFields(input, s, result, residency)]
            : state === "GA"
              ? [mapGa500FieldsPyNr(input, s, result, residency)]
              : state === "MI"
                ? [mapMi1040FieldsPyNr(input, s, result, residency), mapMiSchNrFields(input, s, result, residency)]
                : [mapDcD40FieldsPyNr(input, s, result, residency)];
        for (const mapped of mappedList) {
          for (const value of Object.values(mapped.text)) {
            if (value === "") continue;
            const parsed = Number(value);
            if (Number.isNaN(parsed)) continue;
            expect(parsed, `${state} ${statuses[i]} money field`).toBeGreaterThanOrEqual(0);
          }
        }
        const plan = planStatePdfExports(input, result).find((p) => p.code === state);
        expect(plan?.tier, `${state} ${statuses[i]}`).toBe("official");
      }
    }
  });
  it("clamps low-income PY/NR cases to zero tax with refundable withholding", async () => {
    for (const state of ["OH", "GA", "MI", "DC"] as const) {
      const input = TaxReturnInputSchema.parse(makeInput(state, 100_000, 0, "part_year", {}, 500_000));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.totalTaxCents, state).toBeGreaterThanOrEqual(0);
      expect(s.refundCents, state).toBeGreaterThanOrEqual(0);
      const residency = input.partYearStates?.[0];
      if (state === "OH") {
        const main = mapOhIt1040FieldsPyNr(input, s, result);
        expectPaymentsIdentity(
          main.text,
          OH_IT1040_FIELDS.totalPayments,
          OH_IT1040_FIELDS.totalTax,
          OH_IT1040_FIELDS.refund,
          OH_IT1040_FIELDS.taxDue,
          s,
        );
      } else if (state === "GA") {
        const mapped = mapGa500FieldsPyNr(input, s, result, residency);
        expectPaymentsIdentity(
          mapped.text,
          GA_500_FIELDS.totalPrepayments,
          GA_500_FIELDS.balanceAfterCredits,
          GA_500_FIELDS.overpayment,
          GA_500_FIELDS.balanceDue,
          s,
        );
        expect(num(mapped.text, GA_500_SCH3_FIELDS.taxableIncome)).toBeGreaterThanOrEqual(0);
      } else if (state === "MI") {
        const main = mapMi1040FieldsPyNr(input, s, result, residency);
        expectPaymentsIdentity(
          main.text,
          MI_1040_FIELDS.totalPayments,
          MI_1040_FIELDS.totalTaxLiability,
          MI_1040_FIELDS.refund,
          MI_1040_FIELDS.amountOwed,
          s,
        );
      } else {
        const mapped = mapDcD40FieldsPyNr(input, s, result, residency);
        expect(num(mapped.text, DC_D40_FIELDS.tax)).toBeGreaterThanOrEqual(0);
        expect(num(mapped.text, DC_D40_FIELDS.totalTax)).toBeGreaterThanOrEqual(0);
      }
    }
    const filled = await fillOfficialIrsForms(
      TaxReturnInputSchema.parse(makeInput("GA", 100_000, 0, "nonresident", {}, 500_000)),
      calculateReturn(TaxReturnInputSchema.parse(makeInput("GA", 100_000, 0, "nonresident", {}, 500_000))),
      loadRealTemplates(),
    );
    expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
  }, 30_000);
  it("auto-fills filer identity on OH IT NRC, MI Schedule NR, and DC D-40B, spouse only when joint", async () => {
    const filer = {
      firstName: "Testa",
      lastName: "Syntheticson",
      ssn: "900-12-3456",
      streetAddress: "100 Example Way",
      apt: "4B",
      city: "Madison",
      state: "wi",
      zip: "537011234",
    };
    const spouse = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };
    const ohSingleParsed = parseFiler(filer);
    if (!ohSingleParsed.ok || !ohSingleParsed.filer) throw new Error("filer parse failed");
    const ohSingle = await loadDecrypted("oh_itnrc");
    const ohSingleSummary = applyFilerToStateDocument(ohSingle, "oh_itnrc", ohSingleParsed.filer, false);
    expect(ohSingleSummary.filledFields).toBeGreaterThan(0);
    expect(fieldText(ohSingle, "ssn").replace(/\D/g, "")).toContain("900");
    const ohJointParsed = parseFiler({ ...filer, ...spouse });
    if (!ohJointParsed.ok || !ohJointParsed.filer) throw new Error("joint filer parse failed");
    const ohJoint = await loadDecrypted("oh_itnrc");
    applyFilerToStateDocument(ohJoint, "oh_itnrc", ohJointParsed.filer, true);
    expect(fieldText(ohJoint, "ssn").replace(/\D/g, "")).toContain("900");
    const miSingle = await loadDecrypted("mi_schnr");
    const miSingleSummary = applyFilerToStateDocument(miSingle, "mi_schnr", ohSingleParsed.filer, false);
    expect(miSingleSummary.filledFields).toBeGreaterThan(0);
    expect(fieldText(miSingle, "Filers name")).toContain("Testa");
    expect(fieldText(miSingle, "Filers SSN1")).toContain("900");
    expect(fieldText(miSingle, "Sp name")).not.toContain("Spouse");
    const miJoint = await loadDecrypted("mi_schnr");
    applyFilerToStateDocument(miJoint, "mi_schnr", ohJointParsed.filer, true);
    expect(fieldText(miJoint, "Sp name")).toContain("Spouse");
    expect(fieldText(miJoint, "Sp SSN1")).toContain("900");
    for (const joint of [false, true]) {
      const parsed = parseFiler(joint ? { ...filer, ...spouse } : filer);
      if (!parsed.ok || !parsed.filer) throw new Error("filer parse failed");
      const doc = await loadDecrypted("dc_d40b");
      const summary = applyFilerToStateDocument(doc, "dc_d40b", parsed.filer, joint);
      expect(summary.filledFields).toBeGreaterThan(0);
      expect(fieldText(doc, "FIRST_NAME")).toContain("Testa");
      expect(fieldText(doc, "LAST_NAME")).toContain("Syntheticson");
      expect(fieldText(doc, "SSN").replace(/\D/g, "")).toContain("900");
      expect(fieldText(doc, "SSN").replace(/\D/g, "")).not.toContain("900987654");
      expect(fieldText(doc, "ADDRESS_1")).toContain("100");
      expect(fieldText(doc, "CITY")).toContain("Madison");
    }
  }, 30_000);
  it("foots OH business income, MI NR 17 pension, DC part-year EITC, and source-over-total cases", () => {
    const P = {
      id: "r1",
      payer: "Pension",
      box1GrossDistributionCents: 3_000_000,
      box2aTaxableAmountCents: 3_000_000,
      box7DistributionCode: "7",
      iraSepSimple: false,
      owner: "primary" as const,
    };
    const run = (d: TaxReturnInputDraft) => {
      const i = TaxReturnInputSchema.parse(d);
      const r = calculateReturn(i);
      return { i, r, s: stateOf(r) };
    };
    const srcOver = (state: SupportedState) => [{ state, residency: "part_year" as const, stateSourceIncomeCents: 20_000_000 }];
    const has = (ws: string[], c: string): boolean => ws.some((w) => w.includes(c));
    const foot = (t: Record<string, string>, a: string, b: string, c: string): void => {
      expect(num(t, a) - num(t, b)).toBe(num(t, c));
    };
    const OF = OH_IT1040_FIELDS;
    const MF = MI_1040_FIELDS;
    const PF = DC_D40_FIELDS;
    const G = MI_SCHNR_FIELDS;
    const N = OH_ITNRC_FIELDS;
    const b = run(makeInput("OH", 800_000, 0, "part_year", { scheduleCNetProfitCents: 30_000_000, scheduleCOwner: "primary" }));
    const bm = mapOhIt1040FieldsPyNr(b.i, b.s, b.r);
    foot(bm.text, OF.ohioAgi, OF.exemption, OF.taxableIncome);
    foot(bm.text, OF.taxableIncome, OF.businessIncome, OF.nonbusinessIncome);
    const j = run(makeInput("OH", 800_000, 0, "part_year", { filingStatus: "mfj" }));
    const jn = mapOhItNrcFields(j.i, j.s, j.r, j.i.partYearStates?.[0]);
    expect([jn.text[OH_ITNRC_FIELDS.spouseStart], jn.text[OH_ITNRC_FIELDS.spouseEnd]]).toEqual(["01012025", "06302025"]);
    const os = run(makeInput("OH", 0, 0, "part_year", { partYearStates: srcOver("OH") }));
    const on = mapOhItNrcFields(os.i, os.s, os.r, os.i.partYearStates?.[0]);
    expect(on.text[N.ohioSourceAgi]).toBe(on.text[N.totalOhioAgi]);
    expect(num(on.text, N.ohioSourceAgi) + num(on.text, N.nonOhioPortion)).toBe(num(on.text, N.totalOhioAgi));
    expect(has(on.warnings, "OH_ITNRC_SOURCE_EXCEEDS_TOTAL")).toBe(true);
    const mi = run(makeInput("MI", 800_000, 0, "part_year", { primaryAge: 67, form1099Rs: [P] }));
    const mm = mapMi1040FieldsPyNr(mi.i, mi.s, mi.r, mi.i.partYearStates?.[0]);
    foot(mm.text, MF.totalIncome, MF.subtractions, MF.incomeSubjectToTax);
    expect(has(mm.warnings, "MI_1040_NR17_PENSION_IN_SUBTRACTIONS")).toBe(true);
    const ms = run(makeInput("MI", 0, 0, "part_year", { partYearStates: srcOver("MI") }));
    const mn = mapMiSchNrFields(ms.i, ms.s, ms.r, ms.i.partYearStates?.[0]);
    const mmain = mapMi1040FieldsPyNr(ms.i, ms.s, ms.r, ms.i.partYearStates?.[0]);
    expect(mn.text[G.incomeB]).toBe(whole(lineOf(ms.s, "NR 14A")));
    expect(num(mn.text, G.incomeA)).toBe(num(mn.text, G.incomeB) + num(mn.text, G.incomeC));
    foot(mn.text, G.totalC, G.adjustmentsC, G.incomeC);
    expect(num(mmain.text, MF.federalAgi) + num(mmain.text, MF.additions)).toBe(num(mmain.text, MF.totalIncome));
    foot(mmain.text, MF.totalIncome, MF.subtractions, MF.incomeSubjectToTax);
    expect(has(mn.warnings, "MI_SCHNR_SOURCE_EXCEEDS_TOTAL")).toBe(true);
    const dep = {
      primaryTin: "work_ssn" as const,
      specialSituations: false,
      dependents: [{ age: 6, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
    };
    const dcX = {
      filingStatus: "hoh" as const,
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      federalDependentCredits: dep,
    };
    const dc = run(makeInput("DC", 50_000, 0, "part_year", dcX, 1_200_000));
    const dm = mapDcD40FieldsPyNr(dc.i, dc.s, dc.r, dc.i.partYearStates?.[0]);
    const ta = Math.max(0, sumSafeCents([lineOf(dc.s, "Tax"), -lineOf(dc.s, "Credits")]));
    const R = sumSafeCents([dc.s.refundableCreditsCents ?? 0, Math.max(0, sumSafeCents([ta, -dc.s.totalTaxCents]))]);
    const eR = num(dm.text, PF.eitcLine27d) + num(dm.text, PF.eitcLine27e);
    expect([dc.s.refundableCreditsCents ?? 0, R, eR, num(dm.text, PF.totalRefundableCredits)]).toEqual([202_800, 202_800, 2_028, 2_028]);
    expect([dm.text[PF.qualifyingChildCount], dm.text[PF.earnedIncomeAmount], dm.text[PF.federalEic]]).toEqual(["1", "12000", "4089"]);
    expect(num(dm.text, PF.totalPayments) - num(dm.text, PF.totalTax)).toBe(num(dm.text, PF.refund) - num(dm.text, PF.totalAmountDue));
    const bg = run(makeInput("DC", 800_000, 0, "part_year"));
    const bta = Math.max(0, sumSafeCents([lineOf(bg.s, "Tax"), -lineOf(bg.s, "Credits")]));
    const pay = sumSafeCents([bg.s.withholdingCents, bg.s.localWithholdingCents ?? 0, bg.s.estimatedPaymentsCents, 100_000]);
    const bal = pay - bta;
    const mut: StateReturnResult = { ...bg.s };
    Object.assign(mut, {
      totalTaxCents: bta - 100_000,
      refundableCreditsCents: 0,
      refundCents: Math.max(0, bal),
      amountOwedCents: Math.max(0, -bal),
    });
    const dmut = mapDcD40FieldsPyNr(bg.i, mut, bg.r, bg.i.partYearStates?.[0]);
    expect(num(dmut.text, PF.eitcLine27d) + num(dmut.text, PF.eitcLine27e)).toBe(1000);
    expect(num(dmut.text, PF.totalPayments) - num(dmut.text, PF.totalTax)).toBe(
      num(dmut.text, PF.refund) - num(dmut.text, PF.totalAmountDue),
    );
  });
});
