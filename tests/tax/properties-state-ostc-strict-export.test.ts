import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { AL_FORM40_FIELDS, HI_N11_FIELDS } from "../../src/export/states/al-hi-field-maps.js";
import { DC_D40_FIELDS, ID_40_FIELDS } from "../../src/export/states/id-dc-mt-field-maps.js";
import { KS_K40_FIELDS } from "../../src/export/states/ks-k40-fields.js";
import { OH_IT1040_FIELDS } from "../../src/export/states/oh-field-map.js";
import {
  fillStatePlanSpecs,
  type OfficialStateTemplates,
  planStatePdfExports,
  reconcileStateReadback,
  STATE_ACROFORM_REGISTRY,
} from "../../src/export/states/state-acroform-registry.js";
import { otherStateCreditCentsOf } from "../../src/export/states/state-field-map-kit.js";
import { AR_AR1000F_FIELDS } from "../../src/export/states/ut-ar-field-maps.js";
import { IA_1040_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { UT_TC40_FIELDS } from "../../src/export/states/ut-tc40-fields.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const STATE_FORMS_DIR = resolve(process.cwd(), "assets/forms/2025/states");
const ALL_OFFICIAL_RESIDENT_STATES = Object.keys(STATE_ACROFORM_REGISTRY) as Array<keyof typeof STATE_ACROFORM_REGISTRY>;
const NINE_FIXED_STATES: readonly FilingStateCode[] = ["ID", "IA", "UT", "AR", "KS", "OH", "DC", "HI", "AL"];

function buildOstcDraft(
  code: FilingStateCode,
  options: {
    wagesCents?: number;
    withholdingCents?: number;
    doubleTaxedCents?: number;
    otherStateTaxPaidCents?: number;
    roundingMode?: RoundingMode;
    includeOstc?: boolean;
  } = {},
): TaxReturnInputDraft {
  const wagesCents = options.wagesCents ?? 120_000_00;
  const withholdingCents = options.withholdingCents ?? 3_000_00;
  const doubleTaxedCents = options.doubleTaxedCents ?? 60_000_00;
  const otherStateTaxPaidCents = options.otherStateTaxPaidCents ?? 1_500_00;
  const roundingMode = options.roundingMode ?? "cents";
  const includeOstc = options.includeOstc ?? true;
  const otherState: FilingStateCode = code === "NY" ? "GA" : "NY";
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: code,
    roundingMode,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Home Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.round(wagesCents * 0.15),
        state: code,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: withholdingCents,
      },
    ],
    ...(includeOstc
      ? {
          partYearStates: [
            { state: code, residency: "full_year" as const },
            {
              state: otherState,
              residency: "nonresident" as const,
              stateSourceIncomeCents: doubleTaxedCents,
              doubleTaxedIncomeCents: doubleTaxedCents,
              actualOtherStateTaxPaidCents: otherStateTaxPaidCents,
            },
          ],
        }
      : {}),
  });
}

function planFor(code: FilingStateCode, draft: TaxReturnInputDraft) {
  const result = calculateReturn(draft);
  const plan = planStatePdfExports(draft, result).find((p) => p.code === code);
  if (!plan || plan.specs.length === 0) throw new Error(`Missing official plan for ${code}`);
  return { result, plan, spec: plan.specs[0]! };
}

function loadTemplatesForPlan(keys: readonly string[]): OfficialStateTemplates | undefined {
  const templates: OfficialStateTemplates = {};
  for (const key of keys) {
    const filePath = resolve(STATE_FORMS_DIR, `${key}.pdf`);
    if (!existsSync(filePath)) return undefined;
    templates[key as keyof OfficialStateTemplates] = readFileSync(filePath);
  }
  return templates;
}

interface ReadbackResult {
  readback: FormFieldValues;
  warnings: string[];
  unmapped: number;
  entries: number;
  templatesLoaded: boolean;
}

const strictReadbackCache = new Map<string, Promise<ReadbackResult>>();

function readbackOf(code: FilingStateCode, draft: TaxReturnInputDraft, strictPdf: boolean): Promise<ReadbackResult> {
  if (!strictPdf) {
    const { result, plan, spec } = planFor(code, draft);
    const mapped = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
    return Promise.resolve({ readback: mapped, warnings: mapped.warnings, unmapped: 0, entries: 1, templatesLoaded: false });
  }
  const key = `${code}:${JSON.stringify(draft)}`;
  const cached = strictReadbackCache.get(key);
  if (cached) return cached;
  const pending = (async (): Promise<ReadbackResult> => {
    const { result, plan, spec } = planFor(code, draft);
    const templates = loadTemplatesForPlan(plan.specs.map((s) => s.key));
    if (!templates) {
      const mapped = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
      return { readback: mapped, warnings: mapped.warnings, unmapped: 0, entries: 1, templatesLoaded: false };
    }
    const filled = await fillStatePlanSpecs(plan, draft, result, templates, { includeForms: false, flatten: false, strict: true });
    return {
      readback: filled.entries[0]!.readback,
      warnings: filled.entries[0]!.warnings,
      unmapped: filled.unmappedFields.length,
      entries: filled.entries.length,
      templatesLoaded: true,
    };
  })();
  strictReadbackCache.set(key, pending);
  return pending;
}

function iaAmount(text: Record<string, string>, field: string): string {
  return `${text[field] ?? ""}.${text[`${field} (cents)`] ?? ""}`;
}

describe("9-state OSTC mapper and strict readback audit scenario", () => {
  it("Idaho id_40 prints CreditsL21=1500 and TxDueRefundL54=625 instead of 2125", async () => {
    const draft = buildOstcDraft("ID");
    const { readback, unmapped } = await readbackOf("ID", draft, true);
    expect(unmapped).toBe(0);
    expect(readback.text[ID_40_FIELDS.otherStateCredit]).toBe("1500");
    expect(readback.text[ID_40_FIELDS.totalCredits]).toBe("1500");
    expect(readback.text[ID_40_FIELDS.totalDue]).toBe("625");
    expect(readback.text[ID_40_FIELDS.taxDue]).toBe("625");
    expect(readback.text[ID_40_FIELDS.refund]).toBe("0");
  }, 30_000);

  it("Iowa ia_1040 prints Line 15=1500.00, Line 32=578.50, and Line 34=0.00", async () => {
    const draft = buildOstcDraft("IA");
    const { readback, unmapped } = await readbackOf("IA", draft, true);
    expect(unmapped).toBe(0);
    expect(iaAmount(readback.text, IA_1040_FIELDS.otherStateCredit)).toBe("1500.00");
    expect(iaAmount(readback.text, IA_1040_FIELDS.refund)).toBe("578.50");
    expect(iaAmount(readback.text, IA_1040_FIELDS.overpayment)).toBe("578.50");
    expect(iaAmount(readback.text, IA_1040_FIELDS.amountDueBeforePenalty)).toBe("0.00");
    expect(iaAmount(readback.text, IA_1040_FIELDS.totalAmountDue)).toBe("0.00");
  }, 30_000);

  it("Utah ut_tc40 prints Line 26=1500, Line 32=3900, Line 39=900 matching Line 41=900 and warns TC-40S", async () => {
    const draft = buildOstcDraft("UT");
    const { readback, warnings, unmapped } = await readbackOf("UT", draft, true);
    expect(unmapped).toBe(0);
    expect(readback.text[UT_TC40_FIELDS.nonresidentTax]).toBe("1500");
    expect(readback.text[UT_TC40_FIELDS.afterApportionment]).toBe("3900");
    expect(readback.text[UT_TC40_FIELDS.totalTaxUseTax]).toBe("3900");
    expect(readback.text[UT_TC40_FIELDS.taxDue]).toBe("900");
    expect(readback.text[UT_TC40_FIELDS.totalDue]).toBe("900");
    expect(warnings.some((w) => w.startsWith("UT_TC40S_REQUIRED:"))).toBe(true);
  }, 30_000);

  it("Arkansas ar_ar1000f prints Line 35=1500 and Line 37=1529 so 4493 - 1529 = 2964 matches Line 38", async () => {
    const draft = buildOstcDraft("AR");
    const { readback, unmapped } = await readbackOf("AR", draft, true);
    expect(unmapped).toBe(0);
    expect(readback.text[AR_AR1000F_FIELDS.totalTax33]).toBe("4493");
    expect(readback.text[AR_AR1000F_FIELDS.otherStateCredit35]).toBe("1500");
    expect(readback.text[AR_AR1000F_FIELDS.totalCredits37]).toBe("1529");
    expect(readback.text[AR_AR1000F_FIELDS.netTax38]).toBe("2964");
  }, 30_000);

  it("Kansas ks_k40 prints gross tax on Lines 8 and 12 and OSTC on Line 13", async () => {
    const draft = buildOstcDraft("KS");
    const { readback, unmapped } = await readbackOf("KS", draft, true);
    expect(unmapped).toBe(0);
    expect(readback.text[KS_K40_FIELDS.tax]).toBe("5896");
    expect(readback.text[KS_K40_FIELDS.totalIncomeTax]).toBe("5896");
    expect(readback.text[KS_K40_FIELDS.otherStateCredit]).toBe("1500");
    expect(readback.text[KS_K40_FIELDS.totalTaxBalance]).toBe("4396");
  }, 30_000);

  it("Ohio oh_it1040 prints gross tax on L8A/L8C, OSTC on L9 and SchedC_L39/L40, net tax on L10/L13, and warns", async () => {
    const draft = buildOstcDraft("OH");
    const { readback, warnings, unmapped } = await readbackOf("OH", draft, true);
    expect(unmapped).toBe(0);
    expect(readback.text[OH_IT1040_FIELDS.nonbusinessTax]).toBe("2960");
    expect(readback.text[OH_IT1040_FIELDS.taxBeforeCredits]).toBe("2960");
    expect(readback.text[OH_IT1040_FIELDS.creditsLine9]).toBe("1480");
    expect(readback.text[OH_IT1040_FIELDS.taxAfterCredits]).toBe("1480");
    expect(readback.text[OH_IT1040_FIELDS.totalTax]).toBe("1480");
    expect(readback.text[OH_IT1040_FIELDS.schedCResidentCredit]).toBe("1480");
    expect(readback.text[OH_IT1040_FIELDS.schedCTotalNonrefCredits]).toBe("1480");
    expect(warnings.some((w) => w.startsWith("OH_SCHEDULE_OF_CREDITS_VERIFY:"))).toBe(true);
  }, 30_000);

  it("DC dc_d40 prints gross tax on Line 20, OSTC on NONREFCR/TOTAL_NR_CREDIT, net tax on Line 24/26, and warns Schedule U", async () => {
    const draft = buildOstcDraft("DC");
    const { readback, warnings, unmapped } = await readbackOf("DC", draft, true);
    expect(unmapped).toBe(0);
    expect(readback.text[DC_D40_FIELDS.tax]).toBe("7325");
    expect(readback.text[DC_D40_FIELDS.nonrefChildCare]).toBe("1500");
    expect(readback.text[DC_D40_FIELDS.totalNonrefCredits]).toBe("1500");
    expect(readback.text[DC_D40_FIELDS.taxAfterCredits]).toBe("5825");
    expect(readback.text[DC_D40_FIELDS.totalTax]).toBe("5825");
    expect(warnings.some((w) => w.startsWith("DC_SCHEDULE_U_REQUIRED:"))).toBe(true);
  }, 30_000);

  it("Hawaii hi_n11 prints gross tax on Line 27, OSTC on Line 35, net tax on Line 36, and warns Schedule CR", async () => {
    const draft = buildOstcDraft("HI");
    const { readback, warnings, unmapped } = await readbackOf("HI", draft, true);
    expect(unmapped).toBe(0);
    expect(readback.text[HI_N11_FIELDS.tax]).toBe("7590");
    expect(readback.text[HI_N11_FIELDS.nonrefundableCredits]).toBe("1500");
    expect(readback.text[HI_N11_FIELDS.balance]).toBe("6090");
    expect(warnings.some((w) => w.startsWith("HI_SCHEDULE_CR_REQUIRED:"))).toBe(true);
  }, 30_000);

  it("Alabama al_40 prints pre-credit tax on TAXDUE, net tax on NETTAXDUE/TOTTAXLIB, checks CHKOC, and warns Schedule CR/OC", async () => {
    const draft = buildOstcDraft("AL");
    const { readback, warnings, unmapped } = await readbackOf("AL", draft, true);
    expect(unmapped).toBe(0);
    expect(readback.text[AL_FORM40_FIELDS.taxLine17]).toBe("4533");
    expect(readback.text[AL_FORM40_FIELDS.netTaxDue]).toBe("3033");
    expect(readback.text[AL_FORM40_FIELDS.totalTaxLiability]).toBe("3033");
    expect(readback.checkboxes[AL_FORM40_FIELDS.scheduleOcCheckbox]).toBe(true);
    expect(warnings.some((w) => w.startsWith("AL_SCHEDULE_CR_OC_REQUIRED:"))).toBe(true);
  }, 30_000);
});

describe("reconcileStateReadback rejects dropped or hidden OSTC on all 9 states", () => {
  const tamperCases: ReadonlyArray<{ code: FilingStateCode; tamper: (mapped: FormFieldValues) => FormFieldValues }> = [
    { code: "ID", tamper: (m) => ({ ...m, text: { ...m.text, [ID_40_FIELDS.otherStateCredit]: "0", [ID_40_FIELDS.totalDue]: "2125" } }) },
    {
      code: "IA",
      tamper: (m) => ({
        ...m,
        text: {
          ...m.text,
          [IA_1040_FIELDS.otherStateCredit]: "0",
          [`${IA_1040_FIELDS.otherStateCredit} (cents)`]: "00",
          [IA_1040_FIELDS.amountDueBeforePenalty]: "921",
          [`${IA_1040_FIELDS.amountDueBeforePenalty} (cents)`]: "50",
        },
      }),
    },
    {
      code: "UT",
      tamper: (m) => ({
        ...m,
        text: { ...m.text, [UT_TC40_FIELDS.nonresidentTax]: "0", [UT_TC40_FIELDS.totalTaxUseTax]: "5400", [UT_TC40_FIELDS.taxDue]: "2400" },
      }),
    },
    {
      code: "AR",
      tamper: (m) => ({ ...m, text: { ...m.text, [AR_AR1000F_FIELDS.otherStateCredit35]: "0", [AR_AR1000F_FIELDS.totalCredits37]: "29" } }),
    },
    {
      code: "KS",
      tamper: (m) => ({
        ...m,
        text: { ...m.text, [KS_K40_FIELDS.tax]: "4396", [KS_K40_FIELDS.totalIncomeTax]: "4396", [KS_K40_FIELDS.otherStateCredit]: "0" },
      }),
    },
    {
      code: "OH",
      tamper: (m) => ({
        ...m,
        text: {
          ...m.text,
          [OH_IT1040_FIELDS.taxBeforeCredits]: "1480",
          [OH_IT1040_FIELDS.creditsLine9]: "0",
          [OH_IT1040_FIELDS.schedCResidentCredit]: "0",
          [OH_IT1040_FIELDS.schedCTotalNonrefCredits]: "0",
        },
      }),
    },
    {
      code: "DC",
      tamper: (m) => ({
        ...m,
        text: { ...m.text, [DC_D40_FIELDS.tax]: "5825", [DC_D40_FIELDS.nonrefChildCare]: "0", [DC_D40_FIELDS.totalNonrefCredits]: "0" },
      }),
    },
    { code: "HI", tamper: (m) => ({ ...m, text: { ...m.text, [HI_N11_FIELDS.tax]: "6090", [HI_N11_FIELDS.nonrefundableCredits]: "0" } }) },
    {
      code: "AL",
      tamper: (m) => ({
        ...m,
        text: { ...m.text, [AL_FORM40_FIELDS.taxLine17]: "3033" },
        checkboxes: { ...m.checkboxes, [AL_FORM40_FIELDS.scheduleOcCheckbox]: false },
      }),
    },
  ];

  for (const { code, tamper } of tamperCases) {
    it(`${code}: throws ExportReconciliationError when OSTC is omitted from readback`, () => {
      const draft = buildOstcDraft(code);
      const { result, plan, spec } = planFor(code, draft);
      expect(otherStateCreditCentsOf(plan.stateReturn)).toBeGreaterThan(0);
      const mapped = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
      expect(() => reconcileStateReadback(spec, mapped, draft, plan.stateReturn, result, plan.residency)).not.toThrow();
      const corrupted = tamper(mapped);
      expect(() => reconcileStateReadback(spec, corrupted, draft, plan.stateReturn, result, plan.residency)).toThrow(
        ExportReconciliationError,
      );
    });
  }

  it("preserves non-OSTC full-year behavior across all 9 states without spurious OSTC warnings", () => {
    for (const code of NINE_FIXED_STATES) {
      const draft = buildOstcDraft(code, { includeOstc: false });
      const { result, plan, spec } = planFor(code, draft);
      expect(otherStateCreditCentsOf(plan.stateReturn)).toBe(0);
      const mapped = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
      expect(() => reconcileStateReadback(spec, mapped, draft, plan.stateReturn, result, plan.residency)).not.toThrow();
      expect(
        mapped.warnings.some((w) =>
          /^(UT_TC40S_REQUIRED|OH_SCHEDULE_OF_CREDITS_VERIFY|DC_SCHEDULE_U_REQUIRED|HI_SCHEDULE_CR_REQUIRED|AL_SCHEDULE_CR_OC_REQUIRED):/.test(
            w,
          ),
        ),
      ).toBe(false);
      if (code === "AL") expect(mapped.checkboxes[AL_FORM40_FIELDS.scheduleOcCheckbox]).toBe(false);
    }
  });
});

describe("cross-state OSTC strict export property suite (all 38 official resident states)", () => {
  it("covers all 38 official resident states with positive OSTC and passing reconciliation", () => {
    expect(ALL_OFFICIAL_RESIDENT_STATES.length).toBe(38);
    for (const code of ALL_OFFICIAL_RESIDENT_STATES) {
      const draft = buildOstcDraft(code);
      const { result, plan, spec } = planFor(code, draft);
      expect(otherStateCreditCentsOf(plan.stateReturn), `${code} ostc`).toBeGreaterThan(0);
      const mapped = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
      expect(() => reconcileStateReadback(spec, mapped, draft, plan.stateReturn, result, plan.residency)).not.toThrow();
      expect(plan.stateReturn.refundCents > 0 && plan.stateReturn.amountOwedCents > 0, `${code} mutually exclusive balance`).toBe(false);
    }
  });

  for (const code of ALL_OFFICIAL_RESIDENT_STATES) {
    const key = STATE_ACROFORM_REGISTRY[code]()[0]!.key;
    const hasPdf = existsSync(resolve(STATE_FORMS_DIR, `${key}.pdf`));
    it.skipIf(!hasPdf)(
      `${code} (${key}): strict real-PDF OSTC export passes with zero unmapped fields`,
      async () => {
        const draft = buildOstcDraft(code);
        const { plan } = planFor(code, draft);
        const readback = await readbackOf(code, draft, true);
        if (!readback.templatesLoaded) throw new Error(`Missing template for ${code}`);
        expect(readback.unmapped).toBe(0);
        expect(readback.entries).toBe(plan.specs.length);
      },
      30_000,
    );
  }
});

describe("Ohio part-year OSTC keeps the Schedule of Credits consistent with IT 1040 Line 9", () => {
  const draft = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "OH",
    roundingMode: "cents",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Home Employer",
        box1WagesCents: 120_000_00,
        box2FedWithheldCents: 18_000_00,
        state: "OH",
        box16StateWagesCents: 120_000_00,
        box17StateWithheldCents: 3_000_00,
      },
    ],
    partYearStates: [
      { state: "OH", residency: "part_year", startDate: "2025-01-01", endDate: "2025-08-31", stateSourceIncomeCents: 90_000_00 },
      {
        state: "NY",
        residency: "nonresident",
        stateSourceIncomeCents: 40_000_00,
        doubleTaxedIncomeCents: 40_000_00,
        actualOtherStateTaxPaidCents: 2_000_00,
      },
    ],
  });

  test("prints Schedule of Credits Line 38 + Line 39 = Line 40 = IT 1040 Line 9 on the strict real PDF", async () => {
    const { result, plan } = planFor("OH", draft);
    expect(plan.residency?.residency).toBe("part_year");
    expect(otherStateCreditCentsOf(plan.stateReturn)).toBeGreaterThan(0);
    const templates = loadTemplatesForPlan(plan.specs.map((s) => s.key));
    if (!templates) throw new Error("Missing Ohio templates");
    const filled = await fillStatePlanSpecs(plan, draft, result, templates, { includeForms: false, flatten: false, strict: true });
    expect(filled.unmappedFields).toEqual([]);
    const text = filled.entries[0]!.readback.text;
    const dollars = (field: string): number => Number(text[field] ?? "0");
    expect(dollars("SchedC_L39")).toBe(Math.round(otherStateCreditCentsOf(plan.stateReturn) / 100));
    expect(dollars("SchedC_L38") + dollars("SchedC_L39")).toBe(dollars("SchedC_L40"));
    expect(dollars("SchedC_L40")).toBe(dollars(OH_IT1040_FIELDS.creditsLine9));
    expect(dollars(OH_IT1040_FIELDS.taxBeforeCredits) - dollars(OH_IT1040_FIELDS.creditsLine9)).toBe(
      dollars(OH_IT1040_FIELDS.taxAfterCredits),
    );
  }, 30_000);
});
