import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDocument, PDFName, PDFTextField, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS, FORM_8949_TOTAL_FIELDS, SCHEDULE_B_FIELDS, SCHEDULE_D_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { DC_D40_FIELDS } from "../../src/export/states/id-dc-mt-field-maps.js";
import {
  GA_500_FIELDS,
  IL_1040_FIELDS,
  MI_1040_FIELDS,
  mapGa500Fields,
  mapIl1040Fields,
  mapMi1040Fields,
  mapOhIt1040Fields,
  mapPa40Fields,
  OH_IT1040_FIELDS,
  PA_40_FIELDS,
} from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import {
  MI_SCHNR_FIELDS,
  mapDcD40bFields,
  mapDcD40FieldsPyNr,
  mapMi1040FieldsPyNr,
  mapMiSchNrFields,
} from "../../src/export/states/pynr-mi-dc-field-maps.js";
import {
  GA_500_SCH3_FIELDS,
  mapGa500FieldsPyNr,
  mapOhItNrcFields,
  OH_ITNRC_FIELDS,
} from "../../src/export/states/pynr-oh-ga-mi-dc-field-maps.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateFieldValues } from "../helpers/state-only-fill.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const STATE_KEYS = ["il_1040", "pa_40", "oh_it1040", "ga_500", "mi_1040"] as const;
type StateKey = (typeof STATE_KEYS)[number];
type SupportedState = "IL" | "PA" | "OH" | "GA" | "MI";

const KEY_BY_STATE: Record<SupportedState, StateKey> = { IL: "il_1040", PA: "pa_40", OH: "oh_it1040", GA: "ga_500", MI: "mi_1040" };

const PAYMENT_FIELDS: Record<StateKey, { payments: string; tax: string; refund: string; owed: string }> = {
  il_1040: {
    payments: IL_1040_FIELDS.totalPayments,
    tax: IL_1040_FIELDS.totalTax,
    refund: IL_1040_FIELDS.refund,
    owed: IL_1040_FIELDS.amountOwed,
  },
  pa_40: { payments: PA_40_FIELDS.totalPayments, tax: PA_40_FIELDS.taxLiability, refund: PA_40_FIELDS.refund, owed: PA_40_FIELDS.taxDue },
  oh_it1040: {
    payments: OH_IT1040_FIELDS.totalPayments,
    tax: OH_IT1040_FIELDS.totalTax,
    refund: OH_IT1040_FIELDS.refund,
    owed: OH_IT1040_FIELDS.taxDue,
  },
  ga_500: {
    payments: GA_500_FIELDS.totalPrepayments,
    tax: GA_500_FIELDS.balanceAfterCredits,
    refund: GA_500_FIELDS.overpayment,
    owed: GA_500_FIELDS.balanceDue,
  },
  mi_1040: {
    payments: MI_1040_FIELDS.totalPayments,
    tax: MI_1040_FIELDS.totalTaxLiability,
    refund: MI_1040_FIELDS.refund,
    owed: MI_1040_FIELDS.amountOwed,
  },
};

function makeStateInput(
  state: SupportedState,
  overrides: Partial<TaxReturnInputDraft> = {},
  withheldCents = 900_000,
  estimatedCents = 100_000,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfj",
    state,
    roundingMode: "wholeDollar",
    primaryClaimable: false,
    spouseClaimable: false,
    primaryAge: 40,
    spouseAge: 38,
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: [{ qualifyingChildUnder17: true, age: 8 }],
    },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 11_000_000,
        box2FedWithheldCents: 1_800_000,
        state,
        box16StateWagesCents: 11_000_000,
        box17StateWithheldCents: withheldCents,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: estimatedCents },
    ...overrides,
  };
}

function wholeDollars(cents: number): number {
  return Math.round(cents / 100);
}

async function makeSyntheticTemplate(label: string, fields: string[] = []): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText(label, { x: 40, y: 740, size: 12, font });
  const form = doc.getForm();
  fields.forEach((name, idx) => {
    form.createTextField(name).addToPage(page, { x: 40, y: 690 - idx * 24, width: 180, height: 18 });
  });
  return doc.save();
}

async function makeFederalSyntheticTemplates(): Promise<OfficialIrsTemplates> {
  return {
    f1040: await makeSyntheticTemplate("F1040", Object.values(FORM_1040_FIELDS)),
    f1040sb: await makeSyntheticTemplate("SCHB", [SCHEDULE_B_FIELDS.part1Line4TaxableInterest]),
    f1040sd: await makeSyntheticTemplate("SCHD", Object.values(SCHEDULE_D_FIELDS)),
    f8949: await makeSyntheticTemplate("F8949", [FORM_8949_TOTAL_FIELDS.part1Proceeds, FORM_8949_TOTAL_FIELDS.part2Proceeds]),
  };
}

const hasRealAssets = STATE_KEYS.every((k) => existsSync(resolve(FORMS_DIR, "states", `${k}.pdf`)));

function loadRealTemplates(): OfficialIrsTemplates {
  const stateTemplates = Object.fromEntries(
    STATE_KEYS.map((k) => [k, readFileSync(resolve(FORMS_DIR, "states", `${k}.pdf`))]),
  ) as OfficialStateTemplates;
  return {
    f1040: readFileSync(resolve(FORMS_DIR, "f1040.pdf")),
    f1040sb: readFileSync(resolve(FORMS_DIR, "f1040sb.pdf")),
    f1040sd: readFileSync(resolve(FORMS_DIR, "f1040sd.pdf")),
    f8949: readFileSync(resolve(FORMS_DIR, "f8949.pdf")),
    stateTemplates,
  };
}

async function realTemplateFieldNames(key: StateKey): Promise<{ text: Set<string>; checks: Set<string> }> {
  const raw = readFileSync(resolve(FORMS_DIR, "states", `${key}.pdf`));
  const bytes = await decryptPdfIfEncrypted(new Uint8Array(raw));
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
  const text = new Set<string>();
  const checks = new Set<string>();
  for (const field of doc.getForm().getFields()) {
    if (field instanceof PDFTextField) text.add(field.getName());
    else if (field instanceof PDFCheckBox) checks.add(field.getName());
  }
  return { text, checks };
}

describe("IL PA OH GA MI mapper identities over real engine results", () => {
  it("reconciles payments minus tax to refund minus owed for every state", () => {
    const mappers = { IL: mapIl1040Fields, PA: mapPa40Fields, OH: mapOhIt1040Fields, GA: mapGa500Fields, MI: mapMi1040Fields } as const;
    for (const state of Object.keys(mappers) as SupportedState[]) {
      const input = TaxReturnInputSchema.parse(makeStateInput(state));
      const result = calculateReturn(input);
      const s = result.stateReturns?.[0] ?? result.state;
      const text = mappers[state](input, s, result).text;
      const f = PAYMENT_FIELDS[KEY_BY_STATE[state]];
      const payments = Number(text[f.payments]);
      const tax = Number(text[f.tax]);
      expect(payments - tax, state).toBe(wholeDollars(s.refundCents) - wholeDollars(s.amountOwedCents));
      expect(Number(text[f.refund]), state).toBe(wholeDollars(s.refundCents));
      expect(Number(text[f.owed]), state).toBe(wholeDollars(s.amountOwedCents));
    }
  });

  it("MI and IL low-income EITC cases still reconcile on the PDF's own payment and tax lines", () => {
    for (const state of ["MI", "IL"] as const) {
      const input = TaxReturnInputSchema.parse(
        makeStateInput(
          state,
          {
            filingStatus: "hoh",
            earnedIncomeCredit: { qualifyingChildrenCount: 1 },
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Synthetic Employer",
                box1WagesCents: 1_800_000,
                box2FedWithheldCents: 100_000,
                state,
                box16StateWagesCents: 1_800_000,
                box17StateWithheldCents: 20_000,
              },
            ],
            stateEstimatedPaymentsCents: { [state]: 0 },
          },
          20_000,
          0,
        ),
      );
      const result = calculateReturn(input);
      expect(result.federal.earnedIncomeCreditCents, state).toBeGreaterThan(0);
      const s = result.stateReturns?.[0] ?? result.state;
      const mapper = state === "MI" ? mapMi1040Fields : mapIl1040Fields;
      const mapped = mapper(input, s, result);
      const text = mapped.text;
      const f = PAYMENT_FIELDS[KEY_BY_STATE[state]];
      expect(Number(text[f.payments]) - Number(text[f.tax]), state).toBe(wholeDollars(s.refundCents) - wholeDollars(s.amountOwedCents));
      if (state === "IL") expect(mapped.checkboxes.dependent_you).toBe(false);
      if (state === "MI") expect(mapped.checkboxes[MI_1040_FIELDS.dependentCheckbox]).toBe(false);
    }
  });

  it("splits Ohio Line 8 business tax and ties IT NRC Line 16 to IT 1040 Line 3 when the business deduction applies", () => {
    const num = (t: Record<string, string>, f: string): number => Number(t[f] ?? "0");
    const bizProfitCents = 30_000_000;
    const residentInput = TaxReturnInputSchema.parse(
      makeStateInput("OH", { scheduleCNetProfitCents: bizProfitCents, scheduleCOwner: "primary" }),
    );
    const residentResult = calculateReturn(residentInput);
    const residentState = residentResult.stateReturns?.[0] ?? residentResult.state;
    const resident = mapOhIt1040Fields(residentInput, residentState, residentResult);
    const excessCents = bizProfitCents - 25_000_000;
    const taxableBusinessCents = Math.min(residentState.taxableIncomeCents, excessCents);
    expect(num(resident.text, OH_IT1040_FIELDS.businessTax)).toBe(wholeDollars(Math.round(taxableBusinessCents * 0.03)));
    expect(num(resident.text, OH_IT1040_FIELDS.nonbusinessTax) + num(resident.text, OH_IT1040_FIELDS.businessTax)).toBe(
      num(resident.text, OH_IT1040_FIELDS.taxBeforeCredits),
    );
    expect(num(resident.text, OH_IT1040_FIELDS.taxableIncome) - num(resident.text, OH_IT1040_FIELDS.businessIncome)).toBe(
      num(resident.text, OH_IT1040_FIELDS.nonbusinessIncome),
    );
    const necInput = TaxReturnInputSchema.parse(
      makeStateInput("OH", {
        form1099Necs: [{ id: "n1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: bizProfitCents }],
      }),
    );
    const necResult = calculateReturn(necInput);
    const necMapped = mapOhIt1040Fields(necInput, necResult.stateReturns?.[0] ?? necResult.state, necResult);
    expect(necMapped.warnings.some((warning) => warning.includes("OH_SCHEDULE_IT_BUS_REQUIRED"))).toBe(true);
    expect(necMapped.warnings.some((warning) => warning.includes("OH_BUSINESS_INCOME_NOT_SEPARATED"))).toBe(false);
    expect(num(necMapped.text, OH_IT1040_FIELDS.businessTax)).toBeGreaterThan(0);
    const pyInput = TaxReturnInputSchema.parse(
      makeStateInput("OH", {
        scheduleCNetProfitCents: bizProfitCents,
        scheduleCOwner: "primary",
        partYearStates: [{ state: "OH", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 }],
      }),
    );
    const pyResult = calculateReturn(pyInput);
    const pyState = pyResult.stateReturns?.[0] ?? pyResult.state;
    const main = mapOhIt1040Fields(pyInput, pyState, pyResult);
    const nrc = mapOhItNrcFields(pyInput, pyState, pyResult, pyInput.partYearStates?.[0]);
    expect(num(main.text, OH_IT1040_FIELDS.nonbusinessTax) + num(main.text, OH_IT1040_FIELDS.businessTax)).toBe(
      num(main.text, OH_IT1040_FIELDS.taxBeforeCredits),
    );
    expect(num(nrc.text, OH_ITNRC_FIELDS.totalOhioAgi)).toBe(num(main.text, OH_IT1040_FIELDS.ohioAgi));
    expect(num(nrc.text, OH_ITNRC_FIELDS.ohioSourceAgi) + num(nrc.text, OH_ITNRC_FIELDS.nonOhioPortion)).toBe(
      num(nrc.text, OH_ITNRC_FIELDS.totalOhioAgi),
    );
    expect(nrc.warnings.some((warning) => warning.includes("OH_ITNRC_BUSINESS_DETAIL"))).toBe(true);
  });

  it("foots MI and DC source-over-total cases, keeps MI allowance uncapped on low income, and wires GA deduction type", () => {
    const num = (t: Record<string, string>, f: string): number => Number(t[f] ?? "0");
    const miInput = TaxReturnInputSchema.parse(
      makeStateInput("MI", { partYearStates: [{ state: "MI", residency: "part_year", stateSourceIncomeCents: 20_000_000 }] }),
    );
    const miResult = calculateReturn(miInput);
    const miState = miResult.stateReturns?.[0] ?? miResult.state;
    const miMain = mapMi1040FieldsPyNr(miInput, miState, miResult, miInput.partYearStates?.[0]);
    const miNr = mapMiSchNrFields(miInput, miState, miResult, miInput.partYearStates?.[0]);
    expect(num(miMain.text, MI_1040_FIELDS.federalAgi) + num(miMain.text, MI_1040_FIELDS.additions)).toBe(
      num(miMain.text, MI_1040_FIELDS.totalIncome),
    );
    expect(num(miMain.text, MI_1040_FIELDS.totalIncome) - num(miMain.text, MI_1040_FIELDS.subtractions)).toBe(
      num(miMain.text, MI_1040_FIELDS.incomeSubjectToTax),
    );
    expect(num(miNr.text, MI_SCHNR_FIELDS.incomeA)).toBe(num(miNr.text, MI_SCHNR_FIELDS.incomeB) + num(miNr.text, MI_SCHNR_FIELDS.incomeC));
    expect(num(miNr.text, MI_SCHNR_FIELDS.totalC) - num(miNr.text, MI_SCHNR_FIELDS.adjustmentsC)).toBe(
      num(miNr.text, MI_SCHNR_FIELDS.incomeC),
    );
    expect(miMain.warnings.some((warning) => warning.includes("MI_1040_SOURCE_EXCEEDS_TOTAL"))).toBe(true);
    const lowInput = TaxReturnInputSchema.parse(
      makeStateInput(
        "MI",
        {
          partYearStates: [{ state: "MI", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 }],
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Employer",
              box1WagesCents: 500_000,
              box2FedWithheldCents: 20_000,
              state: "MI",
              box16StateWagesCents: 500_000,
              box17StateWithheldCents: 10_000,
            },
          ],
        },
        10_000,
        0,
      ),
    );
    const lowResult = calculateReturn(lowInput);
    const lowState = lowResult.stateReturns?.[0] ?? lowResult.state;
    const nr16 = lowState.lines.find((row) => row.line === "NR 16")?.amountCents ?? 0;
    expect(nr16).toBeGreaterThan(lowState.lines.find((row) => row.line === "NR 14A")?.amountCents ?? 0);
    const lowMain = mapMi1040FieldsPyNr(lowInput, lowState, lowResult, lowInput.partYearStates?.[0]);
    const lowNr = mapMiSchNrFields(lowInput, lowState, lowResult, lowInput.partYearStates?.[0]);
    expect(lowMain.text[MI_1040_FIELDS.exemptionAllowance]).toBe(wholeDollars(nr16).toString());
    expect(lowMain.text[MI_1040_FIELDS.exemptionAllowance]).toBe(lowNr.text[MI_SCHNR_FIELDS.allowanceProrated]);
    expect(lowMain.text[MI_1040_FIELDS.taxableIncome]).toBe("0");
    const dcInput = TaxReturnInputSchema.parse({
      ...makeStateInput("MI", {
        state: "DC",
        stateEstimatedPaymentsCents: { DC: 0 },
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 11_000_000,
            box2FedWithheldCents: 1_800_000,
            state: "DC",
            box16StateWagesCents: 11_000_000,
            box17StateWithheldCents: 800_000,
          },
        ],
        partYearStates: [{ state: "DC", residency: "part_year", stateSourceIncomeCents: 20_000_000 }],
      }),
    });
    const dcResult = calculateReturn(dcInput);
    const dcState = dcResult.stateReturns?.[0] ?? dcResult.state;
    const dcMapped = mapDcD40FieldsPyNr(dcInput, dcState, dcResult, dcInput.partYearStates?.[0]);
    expect(dcMapped.warnings.some((warning) => warning.includes("DC_PY_SOURCE_EXCEEDS_FEDERAL_AGI"))).toBe(true);
    expect(num(dcMapped.text, DC_D40_FIELDS.federalAgi) + num(dcMapped.text, DC_D40_FIELDS.additionsOther)).toBe(
      num(dcMapped.text, DC_D40_FIELDS.additionsTotal),
    );
    expect(num(dcMapped.text, DC_D40_FIELDS.additionsTotal) - num(dcMapped.text, DC_D40_FIELDS.subtractionsTotal)).toBe(
      num(dcMapped.text, DC_D40_FIELDS.dcAgi),
    );
    const dcBInput = TaxReturnInputSchema.parse({
      ...dcInput,
      filingStatus: "mfj",
      partYearStates: [{ state: "DC", residency: "nonresident" }],
    });
    const dcBResult = calculateReturn(dcBInput);
    expect(
      mapDcD40bFields(dcBInput, dcBResult.stateReturns?.[0] ?? dcBResult.state, dcBResult).warnings.some((w) =>
        w.includes("DC_D40B_NO_JOINT_REFUND"),
      ),
    ).toBe(true);
    const gaStdInput = TaxReturnInputSchema.parse(
      makeStateInput("GA", { partYearStates: [{ state: "GA", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 }] }),
    );
    const gaStdResult = calculateReturn(gaStdInput);
    const gaStd = mapGa500FieldsPyNr(
      gaStdInput,
      gaStdResult.stateReturns?.[0] ?? gaStdResult.state,
      gaStdResult,
      gaStdInput.partYearStates?.[0],
    );
    expect(gaStd.checkboxes[GA_500_SCH3_FIELDS.deductionType]).toBe("S");
    const pension = {
      id: "r1",
      payer: "Pension",
      box1GrossDistributionCents: 3_000_000,
      box2aTaxableAmountCents: 3_000_000,
      box7DistributionCode: "7",
      iraSepSimple: false,
      owner: "primary" as const,
    };
    const gaItInput = TaxReturnInputSchema.parse(
      makeStateInput("GA", {
        primaryAge: 67,
        form1099Rs: [pension],
        scheduleA: { mortgageInterestCents: 6_000_000, stateAndLocalTaxesCents: 1_000_000 },
        partYearStates: [{ state: "GA", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 }],
      }),
    );
    const gaItResult = calculateReturn(gaItInput);
    expect(gaItResult.federal.deductionUsed).toBe("itemized");
    const gaIt = mapGa500FieldsPyNr(gaItInput, gaItResult.stateReturns?.[0] ?? gaItResult.state, gaItResult, gaItInput.partYearStates?.[0]);
    expect(gaIt.checkboxes[GA_500_SCH3_FIELDS.deductionType]).toBe("I");
    expect(gaIt.warnings.some((warning) => warning.includes("GA_SCH3_L10_RETIREMENT_TIPS_FOLDED"))).toBe(false);
    expect(gaIt.text[GA_500_SCH3_FIELDS.deduction]).toBe("70000");
    expect(gaIt.text[GA_500_SCH3_FIELDS.agiA]).toBe("105000");
  });

  it("routes part-year and nonresident IL PA OH GA MI filers to official PY/NR templates", () => {
    const expectedSpecs: Record<SupportedState, string[]> = {
      IL: ["il_1040", "il_schedule_nr"],
      PA: ["pa_40", "pa_nrh"],
      OH: ["oh_it1040", "oh_itnrc"],
      GA: ["ga_500"],
      MI: ["mi_1040", "mi_schnr"],
    };
    for (const state of Object.keys(expectedSpecs) as SupportedState[]) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const input = TaxReturnInputSchema.parse(
          makeStateInput(state, { partYearStates: [{ state, residency, apportionmentRatio: 0.5, residentDays: 182 }] }),
        );
        const plan = planStatePdfExports(input, calculateReturn(input)).find((p) => p.code === state);
        expect(plan?.tier, `${state} ${residency}`).toBe("official");
        expect(plan?.specs.map((spec) => spec.key)).toEqual(expectedSpecs[state]);
        expect(plan?.acroformUnavailableReason).toBeUndefined();
      }
      const residentInput = TaxReturnInputSchema.parse(makeStateInput(state));
      const residentPlan = planStatePdfExports(residentInput, calculateReturn(residentInput)).find((p) => p.code === state);
      expect(residentPlan?.tier, state).toBe("official");
      expect(residentPlan?.specs.map((spec) => spec.key)).toEqual([KEY_BY_STATE[state]]);
    }
  });
});

describe.skipIf(!hasRealAssets)("official 2025 IL PA OH GA MI AcroForm PDFs", () => {
  it("ships true fillable AcroForm templates with mapped-field parity", async () => {
    for (const state of Object.keys(KEY_BY_STATE) as SupportedState[]) {
      const key = KEY_BY_STATE[state];
      const { text, checks } = await realTemplateFieldNames(key);
      expect(text.size + checks.size, key).toBeGreaterThan(0);
      const input = TaxReturnInputSchema.parse(makeStateInput(state));
      const result = calculateReturn(input);
      const s = result.stateReturns?.[0] ?? result.state;
      const mappers = { IL: mapIl1040Fields, PA: mapPa40Fields, OH: mapOhIt1040Fields, GA: mapGa500Fields, MI: mapMi1040Fields } as const;
      const mapped = mappers[state](input, s, result);
      for (const name of Object.keys(mapped.text)) expect(text.has(name), `${key}.${name}`).toBe(true);
      for (const name of Object.keys(mapped.checkboxes)) expect(checks.has(name), `${key}.${name}`).toBe(true);
    }
  });

  const cases: ReadonlyArray<{ label: string; state: SupportedState; withheld: number; estimated: number }> = [
    { label: "IL refund", state: "IL", withheld: 900_000, estimated: 100_000 },
    { label: "IL balance due", state: "IL", withheld: 10_000, estimated: 0 },
    { label: "PA refund", state: "PA", withheld: 900_000, estimated: 100_000 },
    { label: "PA balance due", state: "PA", withheld: 10_000, estimated: 0 },
    { label: "OH refund", state: "OH", withheld: 900_000, estimated: 100_000 },
    { label: "OH balance due", state: "OH", withheld: 10_000, estimated: 0 },
    { label: "GA refund", state: "GA", withheld: 900_000, estimated: 100_000 },
    { label: "GA balance due", state: "GA", withheld: 10_000, estimated: 0 },
    { label: "MI refund", state: "MI", withheld: 900_000, estimated: 100_000 },
    { label: "MI balance due", state: "MI", withheld: 10_000, estimated: 0 },
  ];

  it.each(cases)("fills and reads back $label with zero unmapped fields", async ({ state, withheld, estimated }) => {
    const key = KEY_BY_STATE[state];
    const input = TaxReturnInputSchema.parse(makeStateInput(state, {}, withheld, estimated));
    const result = calculateReturn(input);
    const s = result.stateReturns?.[0] ?? result.state;
    if (withheld > 100_000) expect(s.refundCents).toBeGreaterThan(0);
    else expect(s.amountOwedCents).toBeGreaterThan(0);

    const filled = await stateFieldValues(input, result, state, state === "IL" && withheld > 100_000);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm") || w.includes("falling back"))).toEqual([]);
    const stateExport = (filled.stateExports ?? []).find((item) => item.code === state);
    expect(stateExport).toMatchObject({ code: state, tier: "official", templateKeys: [key] });
    expect(stateExport?.fallback).toBeUndefined();
    expect(filled.keys).toContain(key);
    const { textValues, checkValues } = filled;

    const plan = planStatePdfExports(input, result).find((p) => p.code === state);
    if (!plan) throw new Error(`Missing state plan for ${state}`);
    for (const spec of plan.specs) {
      const mapped = spec.mapFields(input, plan.stateReturn, result, plan.residency);
      for (const [name, expected] of Object.entries(mapped.text)) {
        expect(textValues[`${spec.key}.${name}`], `${spec.key}.${name}`).toBe(expected);
      }
      for (const [name, expected] of Object.entries(mapped.checkboxes)) {
        expect(checkValues[`${spec.key}.${name}`], `${spec.key}.${name}`).toBe(expected);
      }
    }

    const f = PAYMENT_FIELDS[key];
    const read = (name: string) => Number(textValues[`${key}.${name}`] ?? "0");
    expect(read(f.payments) - read(f.tax)).toBe(wholeDollars(s.refundCents) - wholeDollars(s.amountOwedCents));
    expect(read(f.refund)).toBe(wholeDollars(s.refundCents));
    expect(read(f.owed)).toBe(wholeDollars(s.amountOwedCents));
  });

  it("fills the GA Schedule 3 deduction-type export value on the real PDF", async () => {
    const pension = {
      id: "r1",
      payer: "Pension",
      box1GrossDistributionCents: 3_000_000,
      box2aTaxableAmountCents: 3_000_000,
      box7DistributionCode: "7",
      iraSepSimple: false,
      owner: "primary" as const,
    };
    const input = TaxReturnInputSchema.parse(
      makeStateInput("GA", {
        primaryAge: 67,
        form1099Rs: [pension],
        scheduleA: { mortgageInterestCents: 6_000_000, stateAndLocalTaxesCents: 1_000_000 },
        partYearStates: [{ state: "GA", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 }],
      }),
    );
    const result = calculateReturn(input);
    expect(result.federal.deductionUsed).toBe("itemized");
    const filled = await fillOfficialIrsForms(input, result, loadRealTemplates());
    expect(filled.warnings.filter((w) => w.includes("CB_DEDUCTION_TYPE"))).toEqual([]);
    const doc = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
    const field = doc.getForm().getCheckBox(`ga_500.${GA_500_SCH3_FIELDS.deductionType}`);
    expect(field.acroField.dict.get(PDFName.of("V"))?.toString()).toBe("/I");
    expect(field.isChecked()).toBe(true);
  }, 30_000);

  it("falls back to a worksheet draft when a state template is missing", async () => {
    const federalTemplates = await makeFederalSyntheticTemplates();
    const input = TaxReturnInputSchema.parse(makeStateInput("MI"));
    const result = calculateReturn(input);
    const filled = await fillOfficialIrsForms(input, result, federalTemplates);
    expect(filled.stateForms?.mi_1040).toBeUndefined();
    expect(filled.stateExports).toEqual([expect.objectContaining({ code: "MI", tier: "worksheet", templateKeys: [], fallback: true })]);
  });
});
