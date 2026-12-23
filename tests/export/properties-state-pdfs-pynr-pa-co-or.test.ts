import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { CO_DR0104_FIELDS } from "../../src/export/states/co-az-md-in-field-maps.js";
import { PA_40_FIELDS } from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { mapOr40NFields, mapOr40PFields, OR_40N_FIELDS, OR_40P_FIELDS } from "../../src/export/states/pynr-or-field-maps.js";
import {
  CO_DR0104PN_FIELDS,
  mapCoDr0104FieldsPyNr,
  mapCoDr0104PnFields,
  mapPa40FieldsPyNr,
  mapPaNrHFields,
  PA_NRH_FIELDS,
} from "../../src/export/states/pynr-pa-co-or-field-maps.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { computeFlatTaxCents, orFederalTaxSubtractionCents, type StateReturnResult } from "../../src/tax/states/client.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

type SupportedState = "PA" | "CO" | "OR";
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
  state: SupportedState,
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
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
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
const expectedOrFedSub = (r: TaxCalculationResult): string =>
  whole(
    Math.min(Math.max(0, r.federal.totalTaxCents - r.federal.seTaxCents), orFederalTaxSubtractionCents(r.federal.agiCents, 2025, "single")),
  );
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
  if (!found || !(found instanceof PDFTextField)) throw new Error(`${field} not a text field on template`);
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
const FILER = {
  firstName: "Testa",
  lastName: "Syntheticson",
  ssn: "900-12-3456",
  streetAddress: "100 Example Way",
  apt: "4B",
  city: "Harrisburg",
  state: "pa",
  zip: "171011234",
};
const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };

const EXPECTED_SPECS: Record<SupportedState, Record<ResidencyKind, OfficialStateTemplateKey[]>> = {
  PA: { part_year: ["pa_40", "pa_nrh"], nonresident: ["pa_40", "pa_nrh"] },
  CO: { part_year: ["co_dr0104", "co_dr0104pn"], nonresident: ["co_dr0104", "co_dr0104pn"] },
  OR: { part_year: ["or_40p"], nonresident: ["or_40n"] },
};

describe.skipIf(!hasRealAssets)("official 2025 PA NRH CO DR 0104PN OR-40-P/N AcroForm PDFs", () => {
  it("exposes every mapped field name on the real 2025 PDFs", async () => {
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; fields: readonly string[] }> = [
      { key: "pa_nrh", fields: [...Object.values(PA_NRH_FIELDS)] },
      { key: "co_dr0104pn", fields: [...Object.values(CO_DR0104PN_FIELDS)] },
      { key: "or_40p", fields: [...Object.values(OR_40P_FIELDS)] },
      { key: "or_40n", fields: [...Object.values(OR_40N_FIELDS)] },
      { key: "pa_40", fields: [...Object.values(PA_40_FIELDS)] },
      { key: "co_dr0104", fields: [...Object.values(CO_DR0104_FIELDS)] },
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

  it("routes part-year and nonresident PA CO OR returns to the new official templates", () => {
    for (const state of ["PA", "CO", "OR"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const input = TaxReturnInputSchema.parse(makeInput(state, 450_000, 50_000, residency));
        const result = calculateReturn(input);
        const plan = planStatePdfExports(input, result).find((p) => p.code === state);
        expect(plan?.tier).toBe("official");
        expect(plan?.specs.map((spec) => spec.key)).toEqual(EXPECTED_SPECS[state][residency]);
        expect(plan?.acroformUnavailableReason).toBeUndefined();
      }
    }
  });

  it("fills PA-40 + Schedule NRH refund and balance-due cases with $0 reconciliation", async () => {
    const F = PA_40_FIELDS;
    const N = PA_NRH_FIELDS;
    for (const [withheld, residency] of [
      [800_000, "part_year"],
      [100_000, "nonresident"],
    ] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("PA", withheld, 50_000, residency));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe("PA");
      const mapped = mapPa40FieldsPyNr(input, s, result);
      const nrh = mapPaNrHFields(input, s, result, input.partYearStates?.[0]);
      expect(mapped.text[F.totalTaxable]).toBe(whole(s.taxableIncomeCents));
      expect(mapped.text[F.grossCompensation]).toBe(whole(s.taxableIncomeCents));
      expect(nrh.text[N.netCompensation]).toBe(whole(s.taxableIncomeCents));
      expect(nrh.text[N.apportionedCompensation]).toBe(nrh.text[N.netCompensation]);
      expect(Number(nrh.text[N.totalCompensation]) - Number(nrh.text[N.apportionedExpensesE])).toBe(Number(nrh.text[N.netCompensation]));
      expect(Number(nrh.text[N.daysInYear]) - Number(nrh.text[N.nonworkingDays])).toBe(Number(nrh.text[N.daysWorked]));
      expect(
        Math.abs(
          Number(nrh.text[N.grossCompensation]) * Number(nrh.text[N.workingPercentageC]) - Number(nrh.text[N.apportionedCompensation]),
        ),
      ).toBeLessThanOrEqual(1);
      expect(nrh.text[N.workingPercentageC]).toBe(nrh.text[N.workingPercentageD]);
      expect(nrh.warnings.join(" ")).toContain("rounded to whole days");
      expectPaymentsIdentity(mapped.text, F.totalPayments, F.taxLiability, F.refund, F.taxDue, s);
      const filled = await fillOfficialIrsForms(input, result, loadRealTemplates());
      expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === "PA")).toMatchObject({ tier: "official", templateKeys: ["pa_40", "pa_nrh"] });
      const values = await filledTextValues(filled.pdf, "pa_nrh");
      for (const [name, expected] of Object.entries(nrh.text)) expect(values[name], `pa_nrh.${name}`).toBe(expected);
      const paValues = await filledTextValues(filled.pdf, "pa_40");
      for (const [name, expected] of Object.entries(mapped.text)) expect(paValues[name], `pa_40.${name}`).toBe(expected);
    }
  }, 30_000);

  it("fills CO DR 0104 + DR 0104PN refund and balance-due cases with $0 reconciliation", async () => {
    const F = CO_DR0104_FIELDS;
    const N = CO_DR0104PN_FIELDS;
    for (const [withheld, residency] of [
      [800_000, "part_year"],
      [100_000, "nonresident"],
    ] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("CO", withheld, 50_000, residency));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe("CO");
      const mapped = mapCoDr0104FieldsPyNr(input, s, result, input.partYearStates?.[0]);
      const pn = mapCoDr0104PnFields(input, s, result, input.partYearStates?.[0]);
      expect(pn.text[N.modifiedFederal]).toBe(whole(lineOf(s, "PN 32")));
      expect(pn.text[N.modifiedColorado]).toBe(whole(lineOf(s, "PN 33")));
      expect(pn.text[N.taxWorldwide]).toBe(whole(lineOf(s, "PN 35")));
      expect(pn.text[N.apportionedTax]).toBe(whole(lineOf(s, "PN 36")));
      expect(pn.text[N.ratio]).toBe("50.0000");
      expect(
        Math.abs(Math.round((Number(pn.text[N.taxWorldwide]) * Number(pn.text[N.ratio])) / 100) - Number(pn.text[N.apportionedTax])),
      ).toBeLessThanOrEqual(1);
      expect(Number(pn.text[N.agiColorado]) - Number(pn.text[N.subtractionsColorado])).toBe(Number(pn.text[N.modifiedColorado]));
      expect(Number(pn.text[N.agiFederal]) - Number(pn.text[N.subtractionsFederal])).toBe(Number(pn.text[N.modifiedFederal]));
      expect(mapped.text[F.taxableIncome]).toBe(whole(lineOf(s, "PN 12")));
      const residentRun = calculateReturn(TaxReturnInputSchema.parse({ ...input, partYearStates: undefined }));
      expect(Number(mapped.text[F.taxableIncome])).toBe(Number(whole(stateOf(residentRun).taxableIncomeCents)));
      expect(pn.text[N.taxWorldwide]).toBe(whole(computeFlatTaxCents(lineOf(s, "PN 12"), 44_000, input.roundingMode ?? "wholeDollar")));
      expect(mapped.text[F.subtractions]).toBe(whole(lineOf(s, "PN 11")));
      expect(mapped.text[F.modifiedAgi]).toBe(whole(result.federal.agiCents));
      expect(Number(mapped.text[F.subtotalAdditions]) - Number(mapped.text[F.subtractions])).toBe(Number(mapped.text[F.taxableIncome]));
      expect(mapped.text[F.netTax]).toBe(pn.text[N.apportionedTax]);
      expectPaymentsIdentity(mapped.text, F.totalPayments, F.netTaxAndRepayment, F.refund, F.amountOwed, s);
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === "CO")).toMatchObject({
        tier: "official",
        templateKeys: ["co_dr0104", "co_dr0104pn"],
      });
      const values = filled.text("co_dr0104pn");
      for (const [name, expected] of Object.entries(pn.text)) expect(values[name], `co_dr0104pn.${name}`).toBe(expected);
      const coValues = filled.text("co_dr0104");
      for (const [name, expected] of Object.entries(mapped.text)) expect(coValues[name], `co_dr0104.${name}`).toBe(expected);
    }
  }, 30_000);

  it("fills OR-40-P part-year refund case with $0 reconciliation", async () => {
    const F = OR_40P_FIELDS;
    const input = TaxReturnInputSchema.parse(makeInput("OR", 800_000, 50_000, "part_year"));
    const result = calculateReturn(input);
    const s = stateOf(result);
    expect(s.code).toBe("OR");
    expect(s.refundCents).toBeGreaterThan(0);
    const mapped = mapOr40PFields(input, s, result, input.partYearStates?.[0]);
    expect(mapped.text[F.taxableIncome]).toBe(whole(lineOf(s, "43")));
    expect(mapped.text[F.taxWorldwide]).toBe(whole(lineOf(s, "44")));
    expect(mapped.text[F.taxApportioned]).toBe(whole(lineOf(s, "45")));
    expect(mapped.text[F.federalTaxSubtraction]).toBe(expectedOrFedSub(result));
    expect(Number(mapped.text[F.amountFrom34F]) - Number(mapped.text[F.deductionsTotal])).toBe(Number(mapped.text[F.taxableIncome]));
    expect(Number(mapped.text[F.taxApportioned]) - Number(mapped.text[F.totalStandardCredits])).toBe(
      Number(mapped.text[F.taxAfterCredits]),
    );
    expectPaymentsIdentity(mapped.text, F.totalPayments, F.taxAfterCredits, F.refund, F.amountOwed, s);
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "OR")).toMatchObject({ tier: "official", templateKeys: ["or_40p"] });
    const values = filled.text("or_40p");
    for (const [name, expected] of Object.entries(mapped.text)) expect(values[name], `or_40p.${name}`).toBe(expected);
  }, 30_000);

  it("fills OR-40-N nonresident balance-due case with $0 reconciliation", async () => {
    const F = OR_40N_FIELDS;
    const input = TaxReturnInputSchema.parse(makeInput("OR", 100_000, 0, "nonresident"));
    const result = calculateReturn(input);
    const s = stateOf(result);
    expect(s.code).toBe("OR");
    expect(s.amountOwedCents).toBeGreaterThan(0);
    const mapped = mapOr40NFields(input, s, result, input.partYearStates?.[0]);
    expect(mapped.text[F.incomeAfterSubtractionsFederal]).toBe(whole(lineOf(s, "34F")));
    expect(mapped.text[F.incomeAfterSubtractionsOregon]).toBe(whole(lineOf(s, "34S")));
    expect(mapped.text[F.taxableIncome]).toBe(whole(lineOf(s, "45")));
    expect(mapped.text[F.tax]).toBe(whole(lineOf(s, "46")));
    expect(mapped.text[F.federalTaxSubtraction]).toBe(expectedOrFedSub(result));
    expect(Number(mapped.text[F.amountFrom34S]) - Number(mapped.text[F.totalDeductionsModifications])).toBe(
      Number(mapped.text[F.taxableIncome]),
    );
    expect(Number(mapped.text[F.tax]) - Number(mapped.text[F.totalStandardCredits])).toBe(Number(mapped.text[F.taxAfterCredits]));
    expectPaymentsIdentity(mapped.text, F.totalPayments, F.taxAfterCredits, F.refund, F.amountOwed, s);
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((wr) => wr.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "OR")).toMatchObject({ tier: "official", templateKeys: ["or_40n"] });
    const values = filled.text("or_40n");
    for (const [name, expected] of Object.entries(mapped.text)) expect(values[name], `or_40n.${name}`).toBe(expected);
  }, 30_000);

  it("reconciles every filing status for PA CO OR mappers without negative amounts", () => {
    const statuses: FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
    for (const state of ["PA", "CO", "OR"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        for (const filingStatus of statuses) {
          const extra: Partial<TaxReturnInputDraft> =
            filingStatus === "mfj"
              ? {
                  spouseAge: 40,
                  spouseBlind: false,
                  w2s: [
                    {
                      id: "w1",
                      owner: "primary",
                      employer: "Synthetic Employer",
                      box1WagesCents: 11_000_000,
                      box2FedWithheldCents: 1_800_000,
                      state,
                      box16StateWagesCents: 5_500_000,
                      box17StateWithheldCents: 450_000,
                    },
                  ],
                }
              : {};
          const input = TaxReturnInputSchema.parse(
            makeInput(state, 450_000, 50_000, residency, { filingStatus, qualifyingSurvivingSpouse: false, ...extra }),
          );
          const result = calculateReturn(input);
          const s = stateOf(result);
          const residencyEntry = input.partYearStates?.[0];
          const mapped =
            state === "PA"
              ? mapPa40FieldsPyNr(input, s, result)
              : state === "CO"
                ? mapCoDr0104FieldsPyNr(input, s, result, residencyEntry)
                : residency === "part_year"
                  ? mapOr40PFields(input, s, result, residencyEntry)
                  : mapOr40NFields(input, s, result, residencyEntry);
          for (const value of Object.values(mapped.text)) {
            if (/^-?\d+$/.test(value)) expect(Number(value)).toBeGreaterThanOrEqual(0);
          }
          const paymentsField =
            state === "PA"
              ? PA_40_FIELDS.totalPayments
              : state === "CO"
                ? CO_DR0104_FIELDS.totalPayments
                : residency === "part_year"
                  ? OR_40P_FIELDS.totalPayments
                  : OR_40N_FIELDS.totalPayments;
          const taxField =
            state === "PA"
              ? PA_40_FIELDS.taxLiability
              : state === "CO"
                ? CO_DR0104_FIELDS.netTaxAndRepayment
                : residency === "part_year"
                  ? OR_40P_FIELDS.taxAfterCredits
                  : OR_40N_FIELDS.taxAfterCredits;
          const refundField =
            state === "PA"
              ? PA_40_FIELDS.refund
              : state === "CO"
                ? CO_DR0104_FIELDS.refund
                : residency === "part_year"
                  ? OR_40P_FIELDS.refund
                  : OR_40N_FIELDS.refund;
          const owedField =
            state === "PA"
              ? PA_40_FIELDS.taxDue
              : state === "CO"
                ? CO_DR0104_FIELDS.amountOwed
                : residency === "part_year"
                  ? OR_40P_FIELDS.amountOwed
                  : OR_40N_FIELDS.amountOwed;
          const payments = sumSafeCents([
            s.withholdingCents,
            s.localWithholdingCents ?? 0,
            s.estimatedPaymentsCents,
            s.refundableCreditsCents ?? 0,
          ]);
          expect(Number(mapped.text[paymentsField]), `${state} ${residency} ${filingStatus} payments`).toBe(Number(whole(payments)));
          expect(Number(mapped.text[paymentsField]) - Number(mapped.text[taxField])).toBe(
            Number(mapped.text[refundField]) - Number(mapped.text[owedField]),
          );
        }
        const qssInput = TaxReturnInputSchema.parse(
          makeInput(state, 450_000, 50_000, residency, {
            filingStatus: "mfj",
            qualifyingSurvivingSpouse: true,
            federalDependentCredits: {
              primaryTin: "work_ssn",
              spouseTin: "work_ssn",
              specialSituations: false,
              dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
            },
          }),
        );
        const qssResult = calculateReturn(qssInput);
        const qs = stateOf(qssResult);
        const qMapped =
          state === "PA"
            ? mapPa40FieldsPyNr(qssInput, qs, qssResult)
            : state === "CO"
              ? mapCoDr0104FieldsPyNr(qssInput, qs, qssResult, qssInput.partYearStates?.[0])
              : residency === "part_year"
                ? mapOr40PFields(qssInput, qs, qssResult, qssInput.partYearStates?.[0])
                : mapOr40NFields(qssInput, qs, qssResult, qssInput.partYearStates?.[0]);
        for (const value of Object.values(qMapped.text)) {
          if (/^-?\d+$/.test(value)) expect(Number(value)).toBeGreaterThanOrEqual(0);
        }
      }
    }
  });

  it("clamps low-income zero-tax cases to zero without negative PDF amounts", () => {
    for (const state of ["PA", "CO", "OR"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const input = TaxReturnInputSchema.parse({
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
              box1WagesCents: 400_000,
              box2FedWithheldCents: 0,
              state,
              box16StateWagesCents: 200_000,
              box17StateWithheldCents: 30_000,
            },
          ],
          stateEstimatedPaymentsCents: { [state]: 0 },
          partYearStates: [
            { state, residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.5 },
          ],
        } as TaxReturnInputDraft);
        const result = calculateReturn(input);
        const s = stateOf(result);
        const residencyEntry = input.partYearStates?.[0];
        const mapped =
          state === "PA"
            ? mapPa40FieldsPyNr(input, s, result)
            : state === "CO"
              ? mapCoDr0104FieldsPyNr(input, s, result, residencyEntry)
              : residency === "part_year"
                ? mapOr40PFields(input, s, result, residencyEntry)
                : mapOr40NFields(input, s, result, residencyEntry);
        expect(s.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(s.taxableIncomeCents).toBeGreaterThanOrEqual(0);
        for (const value of Object.values(mapped.text)) {
          if (/^-?\d+$/.test(value)) expect(Number(value)).toBeGreaterThanOrEqual(0);
        }
        if (s.taxableIncomeCents === 0) {
          const taxField =
            state === "PA"
              ? PA_40_FIELDS.taxLiability
              : state === "CO"
                ? CO_DR0104_FIELDS.netTaxAndRepayment
                : residency === "part_year"
                  ? OR_40P_FIELDS.taxAfterCredits
                  : OR_40N_FIELDS.taxAfterCredits;
          expect(Number(mapped.text[taxField])).toBe(0);
        }
      }
    }
  });

  it("pins real OR-40-N page 9 AcroForm names and OR-40-P page 9 has no off-by-one drift", () => {
    expect(OR_40N_FIELDS.penaltyInterest).toBe("or-40-n-p8-14");
    expect(OR_40N_FIELDS.underpaymentInterest).toBe("or-40-n-p9-1");
    expect(OR_40N_FIELDS.totalPenaltyInterest).toBe("or-40-n-p9-4");
    expect(OR_40N_FIELDS.amountOwed).toBe("or-40-n-p9-5");
    expect(OR_40N_FIELDS.refund).toBe("or-40-n-p9-6");
    expect(OR_40N_FIELDS.refundTotal).toBe("or-40-n-p9-10");
    expect(OR_40N_FIELDS.netRefund).toBe("or-40-n-p9-11");
    expect(OR_40P_FIELDS.penaltyInterest).toBe("or-40-n-p9-1");
    expect(OR_40P_FIELDS.underpaymentInterest).toBe("or-40-n-p9-2");
    expect(OR_40P_FIELDS.totalPenaltyInterest).toBe("or-40-n-p9-5");
    expect(OR_40P_FIELDS.amountOwed).toBe("or-40-n-p9-6");
    expect(OR_40P_FIELDS.refund).toBe("or-40-n-p9-7");
    expect(OR_40P_FIELDS.netRefund).toBe("or-40-n-p9-12");
  });

  it("OR federal tax subtraction uses engine total-minus-SE tax under AMT on both OR-40-P and OR-40-N", () => {
    const w2s = [
      {
        id: "w1",
        owner: "primary" as const,
        employer: "Synthetic Employer",
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 1_000_000,
        state: "OR" as const,
        box16StateWagesCents: 3_000_000,
        box17StateWithheldCents: 100_000,
      },
    ];
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("OR", 100_000, 0, residency, { w2s, isoBargainElementCents: 5_000_000 }));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(result.federal.amtCents).toBeGreaterThan(0);
      const engineFederalTax = Math.max(0, result.federal.totalTaxCents - result.federal.seTaxCents);
      const cap = orFederalTaxSubtractionCents(result.federal.agiCents, 2025, "single");
      expect(engineFederalTax).toBeLessThan(cap);
      expect(engineFederalTax).not.toBe(result.federal.incomeTaxCents);
      const mapped =
        residency === "part_year"
          ? mapOr40PFields(input, s, result, input.partYearStates?.[0])
          : mapOr40NFields(input, s, result, input.partYearStates?.[0]);
      const field = residency === "part_year" ? OR_40P_FIELDS.federalTaxSubtraction : OR_40N_FIELDS.federalTaxSubtraction;
      expect(mapped.text[field]).toBe(whole(Math.min(engineFederalTax, cap)));
      expect(mapped.text[field]).not.toBe(whole(Math.min(result.federal.incomeTaxCents, cap)));
    }
  });

  it("OR percentages and Oregon column use the engine rounded and derived apportionment ratios", () => {
    const derived = TaxReturnInputSchema.parse(
      makeInput("OR", 450_000, 0, "nonresident", {
        partYearStates: [{ state: "OR", residency: "nonresident", stateSourceIncomeCents: 5_500_000 }],
      }),
    );
    const derivedResult = calculateReturn(derived);
    const derivedMapped = mapOr40NFields(derived, stateOf(derivedResult), derivedResult, derived.partYearStates?.[0]);
    expect(derivedResult.stateReturns?.[0]?.apportionmentRatio).toBe(0.5);
    expect(derivedMapped.text[OR_40N_FIELDS.oregonPercentageWhole]).toBe("50");
    expect(derivedMapped.text[OR_40N_FIELDS.oregonPercentageDigit]).toBe("0");
    expect(derivedMapped.text[OR_40N_FIELDS.incomeAfterSubtractionsOregon]).toBe("55000");
    expect(derivedMapped.text[OR_40N_FIELDS.wagesOregon]).toBe("55000");
    const explicit = TaxReturnInputSchema.parse(
      makeInput("OR", 450_000, 0, "nonresident", {
        partYearStates: [{ state: "OR", residency: "nonresident", apportionmentRatio: 0.49589 }],
      }),
    );
    const explicitResult = calculateReturn(explicit);
    const explicitState = stateOf(explicitResult);
    const explicitMapped = mapOr40NFields(explicit, explicitState, explicitResult, explicit.partYearStates?.[0]);
    expect(explicitResult.stateReturns?.[0]?.apportionmentRatio).toBe(0.496);
    expect(explicitMapped.text[OR_40N_FIELDS.oregonPercentageWhole]).toBe("49");
    expect(explicitMapped.text[OR_40N_FIELDS.oregonPercentageDigit]).toBe("6");
    expect(explicitMapped.text[OR_40N_FIELDS.incomeAfterSubtractionsOregon]).toBe(whole(lineOf(explicitState, "34S")));
    expect(explicitMapped.text[OR_40N_FIELDS.incomeAfterSubtractionsOregon]).toBe("54560");
  });

  it("auto-fills filer identity on every new template, spouse only when joint", async () => {
    const cases: ReadonlyArray<{
      key: OfficialStateTemplateKey;
      primaryName: string;
      primarySsn: string;
      spouseName?: string;
      spouseSsn?: string;
    }> = [
      { key: "pa_nrh", primaryName: "Name as shown on your PA return", primarySsn: "Social Security Number" },
      { key: "co_dr0104pn", primaryName: "Name", primarySsn: "SSN or ITIN" },
      { key: "or_40p", primaryName: "or-40-p1-15", primarySsn: "or-40-p1-19", spouseName: "or-40-p1-23", spouseSsn: "or-40-p1-27" },
      { key: "or_40n", primaryName: "or-40-n-p1-13", primarySsn: "or-40-n-p1-17", spouseName: "or-40-n-p1-21", spouseSsn: "or-40-n-p1-25" },
    ];
    for (const c of cases) {
      const singleParsed = parseFiler(FILER);
      if (!singleParsed.ok || !singleParsed.filer) throw new Error("filer parse failed");
      const single = await loadDecrypted(c.key);
      const singleSummary = applyFilerToStateDocument(single, c.key, singleParsed.filer, false);
      expect(singleSummary.filledFields, `${c.key} single filled`).toBeGreaterThan(0);
      expect(fieldText(single, c.primaryName)).toContain("Testa");
      expect(fieldText(single, c.primaryName)).not.toContain("Spouse");
      expect(fieldText(single, c.primarySsn).replace(/\D/g, "")).toContain("900");
      if (c.primaryName === "Name" || c.primaryName.startsWith("Name as")) {
        expect(fieldText(single, c.primaryName)).toContain("Syntheticson");
      }
      if (c.spouseName) expect(fieldText(single, c.spouseName)).not.toContain("Spouse");
      if (c.spouseSsn) expect(fieldText(single, c.spouseSsn).replace(/\D/g, "")).not.toContain("900987654");

      const jointParsed = parseFiler({ ...FILER, ...SPOUSE });
      if (!jointParsed.ok || !jointParsed.filer) throw new Error("joint filer parse failed");
      const joint = await loadDecrypted(c.key);
      const jointSummary = applyFilerToStateDocument(joint, c.key, jointParsed.filer, true);
      expect(jointSummary.filledFields, `${c.key} joint filled`).toBeGreaterThan(0);
      if (c.spouseName) expect(fieldText(joint, c.spouseName)).toContain("Spouse");
      if (c.spouseSsn) expect(fieldText(joint, c.spouseSsn).replace(/\D/g, "")).toContain("900");
    }
  }, 20_000);
});
