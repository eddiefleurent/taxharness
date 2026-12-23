import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { IL_1040_FIELDS } from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import type { OfficialStateTemplates } from "../../src/export/states/state-acroform-registry.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import {
  IL_SCHEDULE_NR_FIELDS,
  MA_FORM1_NRPY_FIELDS,
  mapNj1040NrFields,
  NJ_1040NR_FIELDS,
  VA_760PY_FIELDS,
  VA_763_FIELDS,
} from "../../src/export/states/state-pynr-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const NEW_KEYS = ["nj_1040nr", "va_760py", "va_763", "ma_form1_nrpy", "il_schedule_nr"] as const;
const hasRealAssets = NEW_KEYS.every((k) => existsSync(resolve(FORMS_DIR, "states", `${k}.pdf`)));

function makeInput(
  state: "NJ" | "VA" | "MA" | "IL" | "CO",
  residency: "part_year" | "nonresident",
  filingStatus: "single" | "mfj",
  stateWithheldCents: number,
): TaxReturnInputDraft {
  const entry =
    residency === "part_year"
      ? { state, residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.5 }
      : { state, residency, apportionmentRatio: 0.5 };
  return {
    taxYear: 2025,
    filingStatus,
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
        box17StateWithheldCents: stateWithheldCents,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: 0 },
    partYearStates: [entry],
  } as TaxReturnInputDraft;
}

function loadTemplates(): OfficialIrsTemplates {
  const stateTemplates = {
    nj_1040: readFileSync(resolve(FORMS_DIR, "states/nj_1040.pdf")),
    nj_1040nr: readFileSync(resolve(FORMS_DIR, "states/nj_1040nr.pdf")),
    va_760: readFileSync(resolve(FORMS_DIR, "states/va_760.pdf")),
    va_760py: readFileSync(resolve(FORMS_DIR, "states/va_760py.pdf")),
    va_763: readFileSync(resolve(FORMS_DIR, "states/va_763.pdf")),
    ma_form1: readFileSync(resolve(FORMS_DIR, "states/ma_form1.pdf")),
    ma_form1_nrpy: readFileSync(resolve(FORMS_DIR, "states/ma_form1_nrpy.pdf")),
    il_1040: readFileSync(resolve(FORMS_DIR, "states/il_1040.pdf")),
    il_schedule_nr: readFileSync(resolve(FORMS_DIR, "states/il_schedule_nr.pdf")),
  } as OfficialStateTemplates;
  return {
    f1040: readFileSync(resolve(FORMS_DIR, "f1040.pdf")),
    f1040sb: readFileSync(resolve(FORMS_DIR, "f1040sb.pdf")),
    f1040sd: readFileSync(resolve(FORMS_DIR, "f1040sd.pdf")),
    f8949: readFileSync(resolve(FORMS_DIR, "f8949.pdf")),
    stateTemplates,
  };
}

const cases = [
  { state: "NJ", residency: "nonresident", keys: ["nj_1040nr"] },
  { state: "VA", residency: "part_year", keys: ["va_760py"] },
  { state: "VA", residency: "nonresident", keys: ["va_763"] },
  { state: "MA", residency: "part_year", keys: ["ma_form1_nrpy"] },
  { state: "MA", residency: "nonresident", keys: ["ma_form1_nrpy"] },
  { state: "IL", residency: "part_year", keys: ["il_1040", "il_schedule_nr"] },
  { state: "IL", residency: "nonresident", keys: ["il_1040", "il_schedule_nr"] },
] as const;

describe.skipIf(!hasRealAssets)("official 2025 PY/NR state AcroForm PDFs (NJ/VA/MA/IL)", () => {
  it("every exported PY/NR field constant exists on the real 2025 PDF", async () => {
    const groups: ReadonlyArray<readonly [string, Record<string, string>]> = [
      ["nj_1040nr", NJ_1040NR_FIELDS],
      ["va_760py", VA_760PY_FIELDS],
      ["va_763", VA_763_FIELDS],
      ["ma_form1_nrpy", MA_FORM1_NRPY_FIELDS],
      ["il_schedule_nr", IL_SCHEDULE_NR_FIELDS],
    ];
    for (const [key, fields] of groups) {
      const doc = await PDFDocument.load(readFileSync(resolve(FORMS_DIR, "states", `${key}.pdf`)), { parseSpeed: ParseSpeeds.Fastest });
      const names = new Set(
        doc
          .getForm()
          .getFields()
          .map((f) => f.getName()),
      );
      for (const name of Object.values(fields)) expect(names.has(name), `${key}: ${name}`).toBe(true);
    }
  });

  it.each(cases)("fills $state $residency Single refund end-to-end with zero unmapped fields", async ({ state, residency, keys }) => {
    const input = TaxReturnInputSchema.parse(makeInput(state, residency as "part_year" | "nonresident", "single", 1_200_000));
    const result = calculateReturn(input);
    const sr = result.stateReturns?.[0] ?? result.state;
    expect(sr.refundCents).toBeGreaterThan(0);
    expect(sr.amountOwedCents).toBe(0);
    const endToEnd = state === "NJ";
    const filled = endToEnd ? await fillOfficialIrsForms(input, result, loadTemplates()) : await fillStateOnly(input, result, state);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm") || w.includes("falling back"))).toEqual([]);
    const exportRow = (filled.stateExports ?? []).find((item) => item.code === state);
    expect(exportRow).toMatchObject({ code: state, tier: "official", templateKeys: [...keys] });
    expect(exportRow?.fallback).toBeUndefined();
    const textValues: Record<string, string> = {};
    if ("pdf" in filled) {
      for (const key of keys) expect(filled.stateForms?.[key] instanceof Uint8Array).toBe(true);
      const doc = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
      for (const field of doc.getForm().getFields()) {
        if (field instanceof PDFTextField) textValues[field.getName()] = field.getText() ?? "";
      }
    } else {
      for (const key of keys) for (const [name, value] of Object.entries(filled.text(key))) textValues[`${key}.${name}`] = value;
    }
    const plan = planStatePdfExports(input, result).find((p) => p.code === state);
    expect(plan?.specs.map((s) => s.key)).toEqual([...keys]);
    if (!plan) throw new Error(`Missing plan for ${state} ${residency}`);
    for (const spec of plan.specs) {
      const mapped = spec.mapFields(input, plan.stateReturn, result, plan.residency);
      for (const [name, expected] of Object.entries(mapped.text)) {
        expect(textValues[`${spec.key}.${name}`], `${spec.key}.${name}`).toBe(expected);
      }
    }
  });

  it.each(cases)("fills $state $residency MFJ balance-due end-to-end", async ({ state, residency, keys }) => {
    const input = TaxReturnInputSchema.parse(makeInput(state, residency as "part_year" | "nonresident", "mfj", 10_000));
    const result = calculateReturn(input);
    const sr = result.stateReturns?.[0] ?? result.state;
    expect(sr.amountOwedCents).toBeGreaterThan(0);
    expect(sr.refundCents).toBe(0);
    const filled = await fillStateOnly(input, result, state);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm") || w.includes("falling back"))).toEqual([]);
    const exportRow = (filled.stateExports ?? []).find((item) => item.code === state);
    expect(exportRow).toMatchObject({ code: state, tier: "official", templateKeys: [...keys] });
    expect(filled.keys).toEqual([...keys]);
    expect(
      planStatePdfExports(input, result)
        .find((p) => p.code === state)
        ?.specs.map((s) => s.key),
    ).toEqual([...keys]);
  });
});

describe("CO PY/NR official planning", () => {
  it("CO part-year/nonresident uses official DR 0104 and DR 0104PN", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("CO", residency, "single", 450_000));
      const result = calculateReturn(input);
      const plan = planStatePdfExports(input, result).find((p) => p.code === "CO");
      expect(plan?.tier).toBe("official");
      expect(plan?.specs.map((spec) => spec.key)).toEqual(["co_dr0104", "co_dr0104pn"]);
      expect(plan?.acroformUnavailableReason).toBeUndefined();
    }
  });
});

const dollars = (cents: number): string => String(Math.round(cents / 100));
const engineLine = (lines: ReadonlyArray<{ line: string; amountCents: number }>, name: string): number =>
  lines.find((row) => row.line === name)?.amountCents ?? 0;

function makeCustomInput(
  state: "NJ" | "VA" | "MA" | "IL" | "CA",
  entries: unknown[],
  extra: Record<string, unknown> = {},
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
        box16StateWagesCents: 11_000_000,
        box17StateWithheldCents: 1_200_000,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: 0 },
    partYearStates: entries,
    ...extra,
  } as TaxReturnInputDraft;
}

function mappedSpec(input: TaxReturnInputDraft, code: string, key: string) {
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((p) => p.code === code);
  if (!plan) throw new Error(`Missing plan for ${code}`);
  const spec = plan.specs.find((s) => s.key === key);
  if (!spec) throw new Error(`Missing spec ${key} for ${code}`);
  return { result, plan, mapped: spec.mapFields(input, plan.stateReturn, result, plan.residency) };
}

const SSA = [{ id: "s1", owner: "primary", box5NetBenefitsCents: 2_000_000, box6TaxableAmountCents: 1_700_000 }];

describe("PY/NR field maps reconcile to engine amounts", () => {
  it("IL nonresident reconstructs base lines from Social Security subtraction", () => {
    const input = TaxReturnInputSchema.parse(
      makeCustomInput("IL", [{ state: "IL", residency: "nonresident", apportionmentRatio: 0.5 }], { ssa1099s: SSA }),
    );
    const { result, plan, mapped } = mappedSpec(input, "IL", "il_1040");
    const s = plan.stateReturn;
    const ssCents = result.federal.socialSecurityTaxableCents ?? 0;
    expect(ssCents).toBeGreaterThan(0);
    expect(mapped.text[IL_1040_FIELDS.federalAgi]).toBe(dollars(result.federal.agiCents));
    expect(mapped.text[IL_1040_FIELDS.totalIncome]).toBe(dollars(result.federal.agiCents));
    expect(mapped.text[IL_1040_FIELDS.retirementSubtraction]).toBe(dollars(ssCents));
    expect(mapped.text[IL_1040_FIELDS.totalSubtractions]).toBe(dollars(ssCents));
    expect(mapped.text[IL_1040_FIELDS.baseIncome]).toBe(dollars(engineLine(s.lines, "NR 47")));
    expect(mapped.text[IL_1040_FIELDS.incomeTax]).toBe(dollars(engineLine(s.lines, "IL 13")));
    expect(mapped.text[IL_1040_FIELDS.totalTax]).toBe(dollars(s.totalTaxCents));
    expect(Number(mapped.text[IL_1040_FIELDS.totalPayments]) - Number(mapped.text[IL_1040_FIELDS.totalTax])).toBe(
      Number(dollars(s.refundCents)),
    );
    const nrMapped = mappedSpec(input, "IL", "il_schedule_nr").mapped;
    expect(nrMapped.text[IL_SCHEDULE_NR_FIELDS.ilBaseIncome]).toBe(dollars(engineLine(s.lines, "NR 46")));
    expect(nrMapped.text[IL_SCHEDULE_NR_FIELDS.totalBaseIncome]).toBe(dollars(engineLine(s.lines, "NR 47")));
    expect(nrMapped.text[IL_SCHEDULE_NR_FIELDS.ilNetIncome]).toBe(dollars(engineLine(s.lines, "NR 51")));
  });

  it("IL resident includes other-state credit in total credits so tax reconciles to net tax", () => {
    const input = TaxReturnInputSchema.parse(
      makeCustomInput("IL", [
        { state: "IL", residency: "full_year" },
        {
          state: "NY",
          residency: "nonresident",
          apportionmentRatio: 0.6,
          doubleTaxedIncomeCents: 3_000_000,
          actualOtherStateTaxPaidCents: 150_000,
        },
      ]),
    );
    const { plan, mapped } = mappedSpec(input, "IL", "il_1040");
    const s = plan.stateReturn;
    const ostcCents = "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0;
    expect(ostcCents).toBeGreaterThan(0);
    expect(mapped.text[IL_1040_FIELDS.totalCredits]).toBe(dollars(engineLine(s.lines, "18") + ostcCents));
    expect(mapped.text[IL_1040_FIELDS.totalTax]).toBe(dollars(s.totalTaxCents));
    expect(Number(mapped.text[IL_1040_FIELDS.totalPayments]) - Number(mapped.text[IL_1040_FIELDS.totalTax])).toBe(
      Number(dollars(s.refundCents)),
    );
  });

  it("VA part-year reconciles gross tax, other-state credit, and payments", () => {
    const input = TaxReturnInputSchema.parse(
      makeCustomInput(
        "VA",
        [
          {
            state: "VA",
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
        { vaScheduleAdj: { additionsCents: 500_000, subtractionsCents: 200_000, deductionsCents: 0 } },
      ),
    );
    const { result, plan, mapped } = mappedSpec(input, "VA", "va_760py");
    const s = plan.stateReturn;
    const ostcCents = "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0;
    expect(ostcCents).toBeGreaterThan(0);
    expect(mapped.text[VA_760PY_FIELDS.subtotal]).toBe(dollars(result.federal.agiCents + 500_000));
    expect(mapped.text[VA_760PY_FIELDS.vagi]).toBe(dollars(engineLine(s.lines, "10")));
    expect(mapped.text[VA_760PY_FIELDS.tax]).toBe(dollars(engineLine(s.lines, "18")));
    expect(mapped.text[VA_760PY_FIELDS.totalTax]).toBe(dollars(engineLine(s.lines, "18")));
    expect(mapped.text[VA_760PY_FIELDS.otherStateCredit]).toBe(dollars(ostcCents));
    expect(mapped.text[VA_760PY_FIELDS.totalPayments]).toBe(dollars(s.withholdingCents + ostcCents));
    expect(Number(mapped.text[VA_760PY_FIELDS.totalPayments]) - Number(mapped.text[VA_760PY_FIELDS.tax])).toBe(
      Number(mapped.text[VA_760PY_FIELDS.overpayment]),
    );
    expect(mapped.text[VA_760PY_FIELDS.overpayment]).toBe(dollars(s.refundCents));
    expect(mapped.text[VA_760PY_FIELDS.standardDeduction]).toBe(dollars(engineLine(s.lines, "12")));
    expect(mapped.text[VA_760PY_FIELDS.itemizedDeduction]).toBeUndefined();
  });

  it("VA part-year puts prorated deductions on the itemized line when itemized was used", () => {
    const input = TaxReturnInputSchema.parse(
      makeCustomInput(
        "VA",
        [
          {
            state: "VA",
            residency: "part_year",
            startDate: "2025-01-01",
            endDate: "2025-06-30",
            residentDays: 181,
            apportionmentRatio: 0.5,
          },
        ],
        {
          scheduleA: {
            medicalExpensesCents: 0,
            stateAndLocalTaxesCents: 1_000_000,
            mortgageInterestCents: 2_000_000,
            charitableCashCents: 500_000,
            charitableNonCashCents: 0,
          },
        },
      ),
    );
    const { result, plan, mapped } = mappedSpec(input, "VA", "va_760py");
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(mapped.text[VA_760PY_FIELDS.itemizedDeduction]).toBe(dollars(engineLine(plan.stateReturn.lines, "12")));
    expect(mapped.text[VA_760PY_FIELDS.standardDeduction]).toBeUndefined();
  });

  it("VA nonresident fills additions and VAGI net of Schedule ADJ and Social Security subtractions", () => {
    const input = TaxReturnInputSchema.parse(
      makeCustomInput("VA", [{ state: "VA", residency: "nonresident", apportionmentRatio: 0.5 }], {
        vaScheduleAdj: { additionsCents: 500_000, subtractionsCents: 200_000, deductionsCents: 0 },
        ssa1099s: SSA,
      }),
    );
    const { result, plan, mapped } = mappedSpec(input, "VA", "va_763");
    const ssCents = result.federal.socialSecurityTaxableCents ?? 0;
    expect(mapped.text[VA_763_FIELDS.additions]).toBe(dollars(500_000));
    expect(mapped.text[VA_763_FIELDS.subtotal]).toBe(dollars(result.federal.agiCents + 500_000));
    expect(mapped.text[VA_763_FIELDS.vagi]).toBe(dollars(result.federal.agiCents + 500_000 - 200_000 - ssCents));
    expect(mapped.text[VA_763_FIELDS.residentTaxable]).toBe(dollars(engineLine(plan.stateReturn.lines, "15")));
  });

  it("VA nonresident reverse credit reconciles gross tax through Line 26 to the refund", () => {
    const input = TaxReturnInputSchema.parse(
      makeCustomInput("VA", [
        { state: "CA", residency: "full_year" },
        {
          state: "VA",
          residency: "nonresident",
          apportionmentRatio: 0.6,
          doubleTaxedIncomeCents: 3_000_000,
          actualOtherStateTaxPaidCents: 150_000,
        },
      ]),
    );
    const { plan, mapped } = mappedSpec(input, "VA", "va_763");
    const s = plan.stateReturn;
    const ostcCents = "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0;
    expect(ostcCents).toBeGreaterThan(0);
    expect(mapped.text[VA_763_FIELDS.tax]).toBe(dollars(engineLine(s.lines, "18")));
    expect(mapped.text[VA_763_FIELDS.otherStateCredit]).toBe(dollars(ostcCents));
    expect(Number(mapped.text[VA_763_FIELDS.totalPayments]) - Number(mapped.text[VA_763_FIELDS.tax])).toBe(Number(dollars(s.refundCents)));
  });

  it("MA part-year derives resident days and percentage from move dates when residentDays is omitted", () => {
    const input = TaxReturnInputSchema.parse(
      makeCustomInput("MA", [
        { state: "MA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-03-31", apportionmentRatio: 0.5 },
      ]),
    );
    const { mapped } = mappedSpec(input, "MA", "ma_form1_nrpy");
    expect(mapped.text[MA_FORM1_NRPY_FIELDS.residentDays]).toBe("90");
    expect(mapped.text[MA_FORM1_NRPY_FIELDS.residentPercentage]).toBe(((90 / 365) * 100).toFixed(1));
  });

  it("MA part-year other-state credit reconciles Line 32 through Line 36/41 to payments", () => {
    const input = TaxReturnInputSchema.parse(
      makeCustomInput("MA", [
        {
          state: "MA",
          residency: "part_year",
          startDate: "2025-01-01",
          endDate: "2025-06-30",
          residentDays: 181,
          apportionmentRatio: 0.6,
          doubleTaxedIncomeCents: 3_000_000,
          actualOtherStateTaxPaidCents: 150_000,
        },
        { state: "NY", residency: "nonresident", apportionmentRatio: 0.6 },
      ]),
    );
    const { plan, mapped } = mappedSpec(input, "MA", "ma_form1_nrpy");
    const s = plan.stateReturn;
    const ostcCents = "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0;
    expect(ostcCents).toBeGreaterThan(0);
    expect(mapped.text[MA_FORM1_NRPY_FIELDS.otherStateCredit]).toBe(dollars(ostcCents));
    expect(mapped.text[MA_FORM1_NRPY_FIELDS.totalTax]).toBe(dollars(s.totalTaxCents + ostcCents));
    expect(mapped.text[MA_FORM1_NRPY_FIELDS.taxAfterCredits]).toBe(dollars(s.totalTaxCents));
    expect(mapped.text[MA_FORM1_NRPY_FIELDS.totalTaxLine41]).toBe(dollars(s.totalTaxCents));
    expect(Number(mapped.text[MA_FORM1_NRPY_FIELDS.totalPayments]) - Number(mapped.text[MA_FORM1_NRPY_FIELDS.totalTaxLine41])).toBe(
      Number(dollars(s.refundCents)),
    );
  });

  it("NJ nonresident shows gross NJ tax before other-state credit and net tax after it", () => {
    const input = TaxReturnInputSchema.parse(makeInput("NJ", "nonresident", "single", 1_200_000));
    const result = calculateReturn(input);
    const plan = planStatePdfExports(input, result).find((p) => p.code === "NJ");
    if (!plan) throw new Error("Missing NJ plan");
    const grossCents =
      "apportionedTaxBeforeCreditsCents" in plan.stateReturn && typeof plan.stateReturn.apportionedTaxBeforeCreditsCents === "number"
        ? plan.stateReturn.apportionedTaxBeforeCreditsCents
        : engineLine(plan.stateReturn.lines, "42");
    const netCents = grossCents - 150_000;
    const synthetic = { ...plan.stateReturn, totalTaxCents: netCents, otherStateTaxCreditCents: 150_000 };
    const mapped = mapNj1040NrFields(input, synthetic, result, plan.residency);
    expect(mapped.text[NJ_1040NR_FIELDS.njTaxDollars]).toBe(dollars(grossCents));
    expect(mapped.text[NJ_1040NR_FIELDS.balanceAfterCreditsDollars]).toBe(dollars(netCents));
    expect(mapped.text[NJ_1040NR_FIELDS.totalTaxDueDollars]).toBe(dollars(netCents));
    expect(mapped.text[NJ_1040NR_FIELDS.grossNjDollars]).toBe(dollars(engineLine(plan.stateReturn.lines, "29 B")));
  });
});
