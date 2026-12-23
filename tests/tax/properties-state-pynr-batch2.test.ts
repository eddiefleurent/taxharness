import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { mapMnM1FieldsPyNr, mapUtTc40FieldsPyNr } from "../../src/export/states/pynr-mn-ut-field-maps.js";
import {
  MN_M1NR_FIELDS,
  mapMnM1NrFields,
  mapUtTc40BFields,
  mapWi1NprFields,
  UT_TC40B_FIELDS,
  WI_1NPR_FIELDS,
} from "../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { UT_TC40_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { MN_M1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import type { StateReturnResult } from "../../src/tax/states/client.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

type PyNrState = "WI" | "MN" | "UT";
type ResidencyKind = "part_year" | "nonresident";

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
  state: PyNrState,
  withheldCents: number,
  estimatedCents: number,
  residency: ResidencyKind,
  extra: Partial<TaxReturnInputDraft> = {},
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
        box1WagesCents: 11_000_000,
        box2FedWithheldCents: 1_800_000,
        state,
        box16StateWagesCents: 5_500_000,
        box17StateWithheldCents: withheldCents,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: estimatedCents },
    partYearStates: [{ state, residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.5 }],
    ...extra,
  };
}

const whole = (cents: number): string => String(Math.round(cents / 100));

function stateOf(result: TaxCalculationResult): StateReturnResult {
  return (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
}

function lineOf(s: StateReturnResult, line: string): number {
  return s.lines.find((row) => row.line === line)?.amountCents ?? 0;
}

const ostcOf = (s: StateReturnResult): number =>
  "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0;

function makeOstcInput(state: PyNrState): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 11_000_000,
        box2FedWithheldCents: 1_800_000,
        state,
        box16StateWagesCents: 11_000_000,
        box17StateWithheldCents: 1_200_000,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: 0 },
    partYearStates: [
      {
        state,
        residency: "part_year",
        startDate: "2025-01-01",
        endDate: "2025-06-30",
        residentDays: 181,
        apportionmentRatio: 0.6,
        doubleTaxedIncomeCents: 3_000_000,
        actualOtherStateTaxPaidCents: 150_000,
      },
      { state: "NY", residency: "nonresident", apportionmentRatio: 0.6 },
    ],
  } as TaxReturnInputDraft;
}

function makeMnTreasuryOnlyInput(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "MN",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    form1099Ints: [{ id: "i1", payer: "Synthetic Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: 11_000_000 }],
    stateEstimatedPaymentsCents: { MN: 0 },
    partYearStates: [
      { state: "MN", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.5 },
    ],
  } as TaxReturnInputDraft;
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
  const payments = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents]);
  expect(Number(mapped[paymentsField]), "payments").toBe(Number(whole(payments)));
  expect(Number(mapped[taxField]), "tax").toBe(Number(whole(s.totalTaxCents)));
  expect(Number(mapped[refundField]), "refund").toBe(Number(whole(s.refundCents)));
  expect(Number(mapped[owedField]), "owed").toBe(Number(whole(s.amountOwedCents)));
  expect(Number(mapped[paymentsField]) - Number(mapped[taxField])).toBe(Number(mapped[refundField]) - Number(mapped[owedField]));
}

const FILER = {
  firstName: "Testa",
  lastName: "Syntheticson",
  ssn: "900-12-3456",
  streetAddress: "100 Example Way",
  apt: "4B",
  city: "Madison",
  state: "wi",
  zip: "537011234",
};
const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };

const EXPECTED_SPECS: Record<PyNrState, OfficialStateTemplateKey[]> = {
  WI: ["wi_form1npr"],
  MN: ["mn_m1", "mn_m1nr"],
  UT: ["ut_tc40", "ut_tc40b"],
};

describe.skipIf(!hasRealAssets)("official 2025 WI 1NPR MN M1NR UT TC-40B AcroForm PDFs", () => {
  it("exposes every mapped field name on the real 2025 PDFs", async () => {
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; fields: readonly string[] }> = [
      { key: "wi_form1npr", fields: [...Object.values(WI_1NPR_FIELDS)] },
      { key: "mn_m1nr", fields: [...Object.values(MN_M1NR_FIELDS)] },
      { key: "ut_tc40b", fields: [...Object.values(UT_TC40B_FIELDS)] },
      { key: "mn_m1", fields: [...Object.values(MN_M1_FIELDS)] },
      { key: "ut_tc40", fields: [...Object.values(UT_TC40_FIELDS)] },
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

  it("routes part-year and nonresident WI MN UT returns to the new official templates", () => {
    for (const state of ["WI", "MN", "UT"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const input = TaxReturnInputSchema.parse(makeInput(state, 450_000, 50_000, residency));
        const result = calculateReturn(input);
        const plan = planStatePdfExports(input, result).find((p) => p.code === state);
        expect(plan?.tier).toBe("official");
        expect(plan?.specs.map((spec) => spec.key)).toEqual(EXPECTED_SPECS[state]);
        expect(plan?.acroformUnavailableReason).toBeUndefined();
      }
    }
  });

  it("fills WI Form 1NPR part-year and nonresident refund cases with $0 reconciliation", async () => {
    const F = WI_1NPR_FIELDS;
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("WI", 800_000, 50_000, residency));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe("WI");
      expect(s.refundCents).toBeGreaterThan(0);
      const mapped = mapWi1NprFields(input, s, result, input.partYearStates?.[0]);
      expect(mapped.text[F.largerIncome]).toBe(whole(lineOf(s, "33")));
      expect(mapped.text[F.standardDeduction]).toBe(whole(lineOf(s, "Std")));
      expect(mapped.text[F.taxableIncome]).toBe(whole(lineOf(s, "Base")));
      expect(mapped.text[F.tax]).toBe(whole(lineOf(s, "Gross")));
      expect(mapped.text[F.proratedTax]).toBe(whole(lineOf(s, "Apportioned")));
      expect(Number(mapped.text[F.proratedTax]) - Number(mapped.text[F.totalCredits])).toBe(Number(mapped.text[F.netTax]));
      expect(Number(mapped.text[F.totalCredits]) - Number(mapped.text[F.eitcLine47])).toBe(Number(mapped.text[F.itemizedCredit]));
      expectPaymentsIdentity(mapped.text, F.netPayments, F.totalTax, F.refund, F.amountOwed, s);
      const filled = await fillOfficialIrsForms(input, result, loadRealTemplates());
      expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === "WI")).toMatchObject({ tier: "official", templateKeys: ["wi_form1npr"] });
      const values = await filledTextValues(filled.pdf, "wi_form1npr");
      for (const [name, expected] of Object.entries(mapped.text)) expect(values[name], `wi_form1npr.${name}`).toBe(expected);
      expect(values[F.refund]).toBe(whole(s.refundCents));
    }
  }, 20_000);

  it("fills WI Form 1NPR balance-due cases with $0 reconciliation", async () => {
    const F = WI_1NPR_FIELDS;
    const input = TaxReturnInputSchema.parse(makeInput("WI", 100_000, 0, "part_year"));
    const result = calculateReturn(input);
    const s = stateOf(result);
    expect(s.amountOwedCents).toBeGreaterThan(0);
    const mapped = mapWi1NprFields(input, s, result, input.partYearStates?.[0]);
    expect(mapped.text[F.amountOwed]).toBe(whole(s.amountOwedCents));
    expect(mapped.text[F.refund]).toBe("0");
    expectPaymentsIdentity(mapped.text, F.netPayments, F.totalTax, F.refund, F.amountOwed, s);
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    expect(filled.keys.includes("wi_form1npr")).toBe(true);
    const values = filled.text("wi_form1npr");
    for (const [name, expected] of Object.entries(mapped.text)) expect(values[name], `wi_form1npr.${name}`).toBe(expected);
  }, 20_000);

  it("fills MN M1 + Schedule M1NR part-year and nonresident cases with $0 reconciliation", async () => {
    const F = MN_M1_FIELDS;
    const G = MN_M1NR_FIELDS;
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("MN", 800_000, 50_000, residency));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe("MN");
      expect(s.refundCents).toBeGreaterThan(0);
      const residencyEntry = input.partYearStates?.[0];
      const m1Mapped = mapMnM1FieldsPyNr(input, s, result, residencyEntry);
      const nrMapped = mapMnM1NrFields(input, s, result, residencyEntry);
      expect(nrMapped.text[G.worldwideAgi]).toBe(whole(lineOf(s, "M1NR 26")));
      expect(Number(nrMapped.text[G.totalIncomeA]) - Number(nrMapped.text[G.totalAdjustmentsA])).toBe(
        Number(nrMapped.text[G.worldwideAgi]),
      );
      expect(Number(nrMapped.text[G.totalIncomeB]) - Number(nrMapped.text[G.totalAdjustmentsB])).toBe(Number(nrMapped.text[G.mnAgi]));
      expect(nrMapped.text[G.mnAgi]).toBe(m1Mapped.text[F.apportionedSource]);
      expect(nrMapped.text[G.worldwideAgi]).toBe(m1Mapped.text[F.apportionedWorldwide]);
      expect(nrMapped.text[G.apportionedTax]).toBe(whole(lineOf(s, "M1NR 32")));
      expect(nrMapped.text[G.apportionedTax]).toBe(m1Mapped.text[F.apportionedTax]);
      expect(nrMapped.text[G.formM1Line12]).toBe(m1Mapped.text[F.afterAmt]);
      expect(Number(m1Mapped.text[F.apportionedTax]) + Number(m1Mapped.text[F.otherTaxes])).toBe(Number(m1Mapped.text[F.taxBeforeCredits]));
      expect(Number(m1Mapped.text[F.taxBeforeCredits]) - Number(m1Mapped.text[F.nonrefundableCredits])).toBe(
        Number(m1Mapped.text[F.taxAfterNonrefundable]),
      );
      expectPaymentsIdentity(m1Mapped.text, F.totalPayments, F.totalTax, F.refund, F.amountOwed, s);
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === "MN")).toMatchObject({ tier: "official", templateKeys: ["mn_m1", "mn_m1nr"] });
      const m1Values = filled.text("mn_m1");
      for (const [name, expected] of Object.entries(m1Mapped.text)) expect(m1Values[name], `mn_m1.${name}`).toBe(expected);
      const nrValues = filled.text("mn_m1nr");
      for (const [name, expected] of Object.entries(nrMapped.text)) expect(nrValues[name], `mn_m1nr.${name}`).toBe(expected);
    }
  }, 20_000);

  it("fills MN M1 + Schedule M1NR balance-due cases with $0 reconciliation", async () => {
    const F = MN_M1_FIELDS;
    const input = TaxReturnInputSchema.parse(makeInput("MN", 100_000, 0, "nonresident"));
    const result = calculateReturn(input);
    const s = stateOf(result);
    expect(s.amountOwedCents).toBeGreaterThan(0);
    const mapped = mapMnM1FieldsPyNr(input, s, result, input.partYearStates?.[0]);
    expect(mapped.text[F.amountOwed]).toBe(whole(s.amountOwedCents));
    expect(mapped.text[F.refund]).toBe("0");
    expectPaymentsIdentity(mapped.text, F.totalPayments, F.totalTax, F.refund, F.amountOwed, s);
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    expect(filled.keys.includes("mn_m1nr")).toBe(true);
  }, 20_000);

  it("fills UT TC-40 + Schedule TC-40B part-year and nonresident cases with $0 reconciliation", async () => {
    const F = UT_TC40_FIELDS;
    const G = UT_TC40B_FIELDS;
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("UT", 800_000, 50_000, residency));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe("UT");
      expect(s.refundCents).toBeGreaterThan(0);
      const residencyEntry = input.partYearStates?.[0];
      const tcMapped = mapUtTc40FieldsPyNr(input, s, result, residencyEntry);
      const bMapped = mapUtTc40BFields(input, s, result, residencyEntry);
      expect(bMapped.text[G.agiB]).toBe(whole(lineOf(s, "Base")));
      expect(bMapped.text[G.agiB]).toBe(tcMapped.text[F.taxableIncome]);
      expect(Number(bMapped.text[G.totalIncomeB]) - Number(bMapped.text[G.totalAdjustmentsB])).toBe(Number(bMapped.text[G.agiB]));
      expect(Number(bMapped.text[G.totalIncomeA]) - Number(bMapped.text[G.totalAdjustmentsA])).toBe(Number(bMapped.text[G.agiA]));
      expect(bMapped.text[G.line40]).toBe(whole(lineOf(s, "Full")));
      expect(bMapped.text[G.line41]).toBe(whole(s.totalTaxCents));
      expect(bMapped.text[G.line41]).toBe(tcMapped.text[F.afterNonrefundable]);
      expect(Number(tcMapped.text[F.carryTax]) - Number(tcMapped.text[F.apportionableNonrefundable])).toBe(Number(bMapped.text[G.line40]));
      expect(Number(tcMapped.text[F.afterNonrefundable]) - Number(tcMapped.text[F.nonresidentTax])).toBe(
        Number(tcMapped.text[F.afterApportionment]),
      );
      expectPaymentsIdentity(tcMapped.text, F.totalWithholdingRefundable, F.totalTaxUseTax, F.refund, F.totalDue, s);
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === "UT")).toMatchObject({ tier: "official", templateKeys: ["ut_tc40", "ut_tc40b"] });
      const tcValues = filled.text("ut_tc40");
      for (const [name, expected] of Object.entries(tcMapped.text)) expect(tcValues[name], `ut_tc40.${name}`).toBe(expected);
      const bValues = filled.text("ut_tc40b");
      for (const [name, expected] of Object.entries(bMapped.text)) expect(bValues[name], `ut_tc40b.${name}`).toBe(expected);
    }
  }, 20_000);

  it("fills UT TC-40 + Schedule TC-40B balance-due cases with $0 reconciliation", async () => {
    const F = UT_TC40_FIELDS;
    const input = TaxReturnInputSchema.parse(makeInput("UT", 100_000, 0, "part_year"));
    const result = calculateReturn(input);
    const s = stateOf(result);
    expect(s.amountOwedCents).toBeGreaterThan(0);
    const mapped = mapUtTc40FieldsPyNr(input, s, result, input.partYearStates?.[0]);
    expect(mapped.text[F.totalDue]).toBe(whole(s.amountOwedCents));
    expect(mapped.text[F.refund]).toBe("0");
    expectPaymentsIdentity(mapped.text, F.totalWithholdingRefundable, F.totalTaxUseTax, F.refund, F.totalDue, s);
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    expect(filled.keys.includes("ut_tc40b")).toBe(true);
  }, 20_000);

  it("multi-state part-year OSTC reconciles WI, MN, and UT PDFs exactly", async () => {
    const wiInput = TaxReturnInputSchema.parse(makeOstcInput("WI"));
    const wiResult = calculateReturn(wiInput);
    const wi = (wiResult.stateReturns ?? []).find((row) => row.code === "WI") ?? stateOf(wiResult);
    const wiOstc = ostcOf(wi);
    expect(wiOstc).toBeGreaterThan(0);
    const wiMapped = mapWi1NprFields(wiInput, wi, wiResult, wiInput.partYearStates?.[0]);
    const WF = WI_1NPR_FIELDS;
    expect(wiMapped.text[WF.otherStateCredit]).toBe(whole(wiOstc));
    expect(wiMapped.text[WF.afterCredits]).toBe(whole(sumSafeCents([wi.totalTaxCents, wiOstc])));
    expect(wiMapped.text[WF.taxLine46]).toBe(wiMapped.text[WF.afterCredits]);
    expect(Number(wiMapped.text[WF.proratedTax]) - Number(wiMapped.text[WF.totalCredits])).toBe(Number(wiMapped.text[WF.afterCredits]));
    expect(Number(wiMapped.text[WF.addLines51])).toBe(Number(wiMapped.text[WF.otherStateCredit]));
    expect(Number(wiMapped.text[WF.afterCredits]) - Number(wiMapped.text[WF.addLines51])).toBe(Number(wiMapped.text[WF.netTax]));
    expect(wiMapped.text[WF.netTax]).toBe(whole(wi.totalTaxCents));
    expect(wiMapped.text[WF.totalTax]).toBe(whole(wi.totalTaxCents));
    expectPaymentsIdentity(wiMapped.text, WF.netPayments, WF.totalTax, WF.refund, WF.amountOwed, wi);
    const wiFilled = await fillStateOnly(wiInput, wiResult);
    expect(wiFilled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    const wiValues = wiFilled.text("wi_form1npr");
    for (const [name, expected] of Object.entries(wiMapped.text)) expect(wiValues[name], `wi_form1npr.${name}`).toBe(expected);

    const mnInput = TaxReturnInputSchema.parse(makeOstcInput("MN"));
    const mnResult = calculateReturn(mnInput);
    const mn = (mnResult.stateReturns ?? []).find((row) => row.code === "MN") ?? stateOf(mnResult);
    const mnOstc = ostcOf(mn);
    expect(mnOstc).toBeGreaterThan(0);
    const mnMapped = mapMnM1FieldsPyNr(mnInput, mn, mnResult, mnInput.partYearStates?.[0]);
    const MF = MN_M1_FIELDS;
    expect(Number(mnMapped.text[MF.nonrefundableCredits])).toBeGreaterThanOrEqual(Number(whole(mnOstc)));
    expect(Number(mnMapped.text[MF.taxBeforeCredits]) - Number(mnMapped.text[MF.nonrefundableCredits])).toBe(
      Number(mnMapped.text[MF.taxAfterNonrefundable]),
    );
    expect(mnMapped.text[MF.taxAfterNonrefundable]).toBe(whole(mn.totalTaxCents));
    expect(mnMapped.text[MF.totalTax]).toBe(whole(mn.totalTaxCents));
    expect(mnMapped.text[MF.refundableCredits]).toBe("0");
    expectPaymentsIdentity(mnMapped.text, MF.totalPayments, MF.totalTax, MF.refund, MF.amountOwed, mn);
    const mnFilled = await fillStateOnly(mnInput, mnResult);
    expect(mnFilled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    const mnValues = mnFilled.text("mn_m1");
    for (const [name, expected] of Object.entries(mnMapped.text)) expect(mnValues[name], `mn_m1.${name}`).toBe(expected);

    const utInput = TaxReturnInputSchema.parse(makeOstcInput("UT"));
    const utResult = calculateReturn(utInput);
    const ut = (utResult.stateReturns ?? []).find((row) => row.code === "UT") ?? stateOf(utResult);
    const utOstc = ostcOf(ut);
    expect(utOstc).toBeGreaterThan(0);
    const utMapped = mapUtTc40FieldsPyNr(utInput, ut, utResult, utInput.partYearStates?.[0]);
    const utBMapped = mapUtTc40BFields(utInput, ut, utResult, utInput.partYearStates?.[0]);
    const UF = UT_TC40_FIELDS;
    const UG = UT_TC40B_FIELDS;
    const utBeforeOstc = whole(sumSafeCents([ut.totalTaxCents, utOstc]));
    expect(utBMapped.text[UG.line41]).toBe(utBeforeOstc);
    expect(utMapped.text[UF.afterNonrefundable]).toBe(utBeforeOstc);
    expect(utMapped.text[UF.nonresidentTax]).toBe(whole(utOstc));
    expect(Number(utMapped.text[UF.afterNonrefundable]) - Number(utMapped.text[UF.nonresidentTax])).toBe(
      Number(utMapped.text[UF.afterApportionment]),
    );
    expect(utMapped.text[UF.afterApportionment]).toBe(whole(ut.totalTaxCents));
    expect(utMapped.text[UF.totalTaxUseTax]).toBe(whole(ut.totalTaxCents));
    expect(Number(utMapped.text[UF.carryTax]) - Number(utMapped.text[UF.apportionableNonrefundable])).toBe(
      Number(utBMapped.text[UG.line40]),
    );
    expect(
      Math.abs(Number(utBMapped.text[UG.line40]) * Number(utBMapped.text[UG.ratio]) - Number(utBMapped.text[UG.line41])),
    ).toBeLessThanOrEqual(1);
    expect(utBMapped.warnings.some((wr) => wr.includes("UT_TC40B_OTHER_STATE_CREDIT"))).toBe(true);
    expect(utMapped.warnings.some((wr) => wr.includes("UT_TC40_OTHER_STATE_CREDIT_BUNDLED"))).toBe(true);
    expectPaymentsIdentity(utMapped.text, UF.totalWithholdingRefundable, UF.totalTaxUseTax, UF.refund, UF.totalDue, ut);
    const utFilled = await fillStateOnly(utInput, utResult);
    expect(utFilled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    const utValues = utFilled.text("ut_tc40");
    for (const [name, expected] of Object.entries(utMapped.text)) expect(utValues[name], `ut_tc40.${name}`).toBe(expected);
    const utBValues = utFilled.text("ut_tc40b");
    for (const [name, expected] of Object.entries(utBMapped.text)) expect(utBValues[name], `ut_tc40b.${name}`).toBe(expected);
  }, 60_000);

  it("preserves $0 MN modified AGI for 100% US Treasury interest", async () => {
    const input = TaxReturnInputSchema.parse(makeMnTreasuryOnlyInput());
    const result = calculateReturn(input);
    const s = stateOf(result);
    expect(result.federal.agiCents).toBeGreaterThan(0);
    expect(lineOf(s, "M1NR 26")).toBe(0);
    const nrMapped = mapMnM1NrFields(input, s, result, input.partYearStates?.[0]);
    const m1Mapped = mapMnM1FieldsPyNr(input, s, result, input.partYearStates?.[0]);
    expect(nrMapped.text[MN_M1NR_FIELDS.worldwideAgi]).toBe("0");
    expect(nrMapped.text[MN_M1NR_FIELDS.mnAgi]).toBe("0");
    expect(m1Mapped.text[MN_M1_FIELDS.apportionedWorldwide]).toBe("0");
    expect(m1Mapped.text[MN_M1_FIELDS.apportionedSource]).toBe("0");
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    const nrValues = filled.text("mn_m1nr");
    expect(nrValues[MN_M1NR_FIELDS.worldwideAgi]).toBe("0");
    const m1Values = filled.text("mn_m1");
    expect(m1Values[MN_M1_FIELDS.apportionedWorldwide]).toBe("0");
  }, 30_000);

  it("auto-fills filer identity on every new template, spouse only when joint", async () => {
    const cases: ReadonlyArray<{
      key: OfficialStateTemplateKey;
      primaryName: string;
      primarySsn: string;
      spouseName?: string;
      spouseSsn?: string;
      sharedName?: boolean;
    }> = [
      { key: "wi_form1npr", primaryName: "fname", primarySsn: "ss3", spouseName: "spfname", spouseSsn: "sss3" },
      {
        key: "mn_m1nr",
        primaryName: "yourfirst",
        primarySsn: "your SSN",
        spouseName: "Spouse first name",
        spouseSsn: "spousesocialsecuritynumber",
      },
      { key: "ut_tc40b", primaryName: "40B Taxpayer's name", primarySsn: "40B SSN", sharedName: true },
    ];
    for (const c of cases) {
      const singleParsed = parseFiler(FILER);
      if (!singleParsed.ok || !singleParsed.filer) throw new Error("filer parse failed");
      const single = await loadDecrypted(c.key);
      const singleSummary = applyFilerToStateDocument(single, c.key, singleParsed.filer, false);
      expect(singleSummary.filledFields, `${c.key} single filled`).toBeGreaterThan(0);
      expect(fieldText(single, c.primaryName)).toContain(c.sharedName ? "Syntheticson, Testa" : "Testa");
      expect(fieldText(single, c.primaryName)).not.toContain("SpouseLast");
      expect(fieldText(single, c.primarySsn).replace(/\D/g, "")).toContain("900");
      if (c.spouseName) expect(fieldText(single, c.spouseName)).not.toContain("Spouse");
      if (c.spouseSsn) expect(fieldText(single, c.spouseSsn).replace(/\D/g, "")).not.toContain("900987654");

      const jointParsed = parseFiler({ ...FILER, ...SPOUSE });
      if (!jointParsed.ok || !jointParsed.filer) throw new Error("joint filer parse failed");
      const joint = await loadDecrypted(c.key);
      const jointSummary = applyFilerToStateDocument(joint, c.key, jointParsed.filer, true);
      expect(jointSummary.filledFields, `${c.key} joint filled`).toBeGreaterThan(0);
      if (c.sharedName) {
        expect(fieldText(joint, c.primaryName)).toContain("SpouseLast");
      } else {
        expect(fieldText(joint, c.primaryName)).toContain("Testa");
        if (c.spouseName) expect(fieldText(joint, c.spouseName)).toContain("Spouse");
      }
      if (c.spouseSsn) expect(fieldText(joint, c.spouseSsn).replace(/\D/g, "")).toContain("900");
    }
  }, 20_000);
});
