import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import {
  KY_740_FIELDS,
  LA_IT540_FIELDS,
  mapKy740Fields,
  mapLaIt540Fields,
  mapOr40Fields,
  OR_40_FIELDS,
} from "../../src/export/states/la-ky-or-field-maps.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { AR_AR1000F_FIELDS, mapArAr1000fFields } from "../../src/export/states/ut-ar-field-maps.js";
import { mapUtTc40Fields, UT_TC40_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

type SupportedState = "LA" | "KY" | "OR" | "UT" | "AR";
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

function w2(state: SupportedState, wages: number, fedWh: number, stWh: number, owner: "primary" | "spouse" = "primary", id = "w1") {
  return {
    id,
    owner,
    employer: owner === "spouse" ? "Spouse Employer" : "Synthetic Employer",
    box1WagesCents: wages,
    box2FedWithheldCents: fedWh,
    state,
    box16StateWagesCents: wages,
    box17StateWithheldCents: stWh,
  };
}

function makeInput(
  state: SupportedState,
  withheldCents: number,
  estimatedCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [w2(state, 11_000_000, 1_800_000, withheldCents)],
    stateEstimatedPaymentsCents: { [state]: estimatedCents },
    ...extra,
  };
}

function makeMfjInput(state: SupportedState): TaxReturnInputDraft {
  return makeInput(state, 450_000, 50_000, {
    filingStatus: "mfj",
    w2s: [w2(state, 11_000_000, 1_800_000, 450_000), w2(state, 4_000_000, 600_000, 150_000, "spouse", "w2")],
  });
}

function makeCreditInput(state: SupportedState): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "hoh",
    state,
    roundingMode: "wholeDollar",
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: [{ qualifyingChildUnder17: true, age: 5 }],
    },
    w2s: [w2(state, 2_500_000, 200_000, 150_000)],
    stateEstimatedPaymentsCents: { [state]: 0 },
  };
}

const whole = (cents: number): string => String(Math.round(cents / 100));

function stateOf(result: ReturnType<typeof calculateReturn>) {
  return result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0]! : result.state;
}

async function filledTextValues(pdf: Uint8Array): Promise<Record<string, string>> {
  const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
  const values: Record<string, string> = {};
  for (const field of doc.getForm().getFields()) if (field instanceof PDFTextField) values[field.getName()] = field.getText() ?? "";
  return values;
}

describe.skipIf(!hasRealAssets)("official 2025 LA KY OR UT AR AcroForm PDFs", () => {
  it("exposes every mapped field name on the real 2025 PDFs", async () => {
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; fields: readonly string[] }> = [
      { key: "la_it540", fields: [...Object.values(LA_IT540_FIELDS)] },
      { key: "ky_740", fields: [...Object.values(KY_740_FIELDS)] },
      { key: "or_40", fields: [...Object.values(OR_40_FIELDS)] },
      { key: "ut_tc40", fields: [...Object.values(UT_TC40_FIELDS)] },
      { key: "ar_ar1000f", fields: [...Object.values(AR_AR1000F_FIELDS)] },
    ];
    for (const { key, fields } of cases) {
      const doc = await PDFDocument.load(readFileSync(resolve(FORMS_DIR, "states", `${key}.pdf`)), { ignoreEncryption: true });
      const names = new Set(
        doc
          .getForm()
          .getFields()
          .map((f) => f.getName()),
      );
      expect([...names].length).toBeGreaterThan(0);
      for (const field of fields) expect(names.has(field), `${key} missing ${field}`).toBe(true);
    }
  });
  it("fills LA IT-540 refund and balance-due cases", async () => {
    const refundInput = TaxReturnInputSchema.parse(makeInput("LA", 450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    const rs = stateOf(refundResult);
    expect(rs.code).toBe("LA");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapLaIt540Fields(refundInput, rs, refundResult);
    expect(rm.text[LA_IT540_FIELDS.federalAgi]).toBe("110000");
    expect(rm.text[LA_IT540_FIELDS.standardDeduction]).toBe("12500");
    expect(rm.text[LA_IT540_FIELDS.taxableIncome]).toBe(whole(rs.taxableIncomeCents));
    expect(rm.text[LA_IT540_FIELDS.tax]).toBe(whole(rs.totalTaxCents));
    expect(rm.text[LA_IT540_FIELDS.withholding]).toBe("4500");
    expect(rm.text[LA_IT540_FIELDS.estimatedPayments]).toBe("500");
    expect(rm.text[LA_IT540_FIELDS.refund]).toBe(whole(rs.refundCents));
    expect(rm.text[LA_IT540_FIELDS.balanceDue]).toBe("0");
    expect(rm.text[LA_IT540_FIELDS.filingStatusCode]).toBe("1");
    const filled = await fillOfficialIrsForms(refundInput, refundResult, loadRealTemplates());
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "LA")).toMatchObject({ tier: "official", templateKeys: ["la_it540"] });
    const values = await filledTextValues(filled.pdf);
    expect(values[`la_it540.${LA_IT540_FIELDS.taxableIncome}`]).toBe(whole(rs.taxableIncomeCents));
    expect(values[`la_it540.${LA_IT540_FIELDS.refund}`]).toBe(whole(rs.refundCents));

    const owedInput = TaxReturnInputSchema.parse(makeInput("LA", 100_000, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapLaIt540Fields(owedInput, os, owedResult);
    expect(om.text[LA_IT540_FIELDS.balanceDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[LA_IT540_FIELDS.amountOwed39]).toBe(whole(os.amountOwedCents));
    expect(om.text[LA_IT540_FIELDS.refund]).toBe("0");
  });
  it("fills LA MFJ standard deduction and QSS filing code gating", () => {
    const mfjInput = TaxReturnInputSchema.parse(makeMfjInput("LA"));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateOf(mfjResult);
    const mm = mapLaIt540Fields(mfjInput, ms, mfjResult);
    expect(mm.text[LA_IT540_FIELDS.standardDeduction]).toBe("25000");
    expect(mm.text[LA_IT540_FIELDS.filingStatusCode]).toBe("2");
    expect(mm.text[LA_IT540_FIELDS.taxableIncome]).toBe(whole(ms.taxableIncomeCents));
    expect(mm.text[LA_IT540_FIELDS.refund]).toBe(whole(ms.refundCents));

    const qssInput = TaxReturnInputSchema.parse(
      makeInput("LA", 450_000, 50_000, { filingStatus: "mfj", qualifyingSurvivingSpouse: true, primaryAge: 70, spouseAge: 70 }),
    );
    const qssResult = calculateReturn(qssInput);
    const qs = stateOf(qssResult);
    const qm = mapLaIt540Fields(qssInput, qs, qssResult);
    expect(qm.text[LA_IT540_FIELDS.filingStatusCode]).toBe("5");
    expect(qm.checkboxes[LA_IT540_FIELDS.age65PrimaryCheckbox]).toBe(true);
    expect(qm.checkboxes[LA_IT540_FIELDS.age65SpouseCheckbox]).toBe(false);
  });

  it("fills LA EIC credit case", () => {
    const input = TaxReturnInputSchema.parse({
      ...makeCreditInput("LA"),
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      w2s: [w2("LA", 3_000_000, 300_000, 100_000)],
    });
    const result = calculateReturn(input);
    const s = stateOf(result);
    expect(result.federal.earnedIncomeCreditCents ?? 0).toBeGreaterThan(0);
    const mapped = mapLaIt540Fields(input, s, result);
    expect(mapped.text[LA_IT540_FIELDS.eitc]).toBe(whole(Math.round((result.federal.earnedIncomeCreditCents ?? 0) * 0.05)));
    expect(Number(mapped.text[LA_IT540_FIELDS.eitc])).toBeGreaterThan(0);
    expect(mapped.text[LA_IT540_FIELDS.adjustedTax]).toBe(whole(s.totalTaxCents));
    expect(mapped.text[LA_IT540_FIELDS.refund]).toBe(whole(s.refundCents));
  });

  it("fills KY 740 refund, balance-due, MFJ, and family-size credit cases", async () => {
    const refundInput = TaxReturnInputSchema.parse(makeInput("KY", 450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    const rs = stateOf(refundResult);
    expect(rs.code).toBe("KY");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapKy740Fields(refundInput, rs, refundResult);
    expect(rm.text[KY_740_FIELDS.line5]).toBe(whole(refundResult.federal.agiCents));
    expect(rm.text[KY_740_FIELDS.line10]).toBe("3270");
    expect(rm.text[KY_740_FIELDS.line11]).toBe(whole(rs.taxableIncomeCents));
    expect(rm.text[KY_740_FIELDS.line26]).toBe(whole(rs.totalTaxCents));
    expect(rm.text[KY_740_FIELDS.line31a]).toBe("4500");
    expect(rm.text[KY_740_FIELDS.line41]).toBe(whole(rs.refundCents));
    const filled = await fillStateOnly(refundInput, refundResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "KY")).toMatchObject({ tier: "official", templateKeys: ["ky_740"] });
    const values = filled.prefixedText();
    expect(values[`ky_740.${KY_740_FIELDS.line11}`]).toBe(whole(rs.taxableIncomeCents));

    const owedInput = TaxReturnInputSchema.parse(makeInput("KY", 100_000, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapKy740Fields(owedInput, os, owedResult);
    expect(om.text[KY_740_FIELDS.line36]).toBe(whole(os.amountOwedCents));
    expect(om.text[KY_740_FIELDS.line41]).toBe("0");

    const mfjInput = TaxReturnInputSchema.parse(makeMfjInput("KY"));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateOf(mfjResult);
    const mm = mapKy740Fields(mfjInput, ms, mfjResult);
    expect(mm.text[KY_740_FIELDS.line11]).toBe(whole(ms.taxableIncomeCents));
    expect(mm.text[KY_740_FIELDS.line26]).toBe(whole(ms.totalTaxCents));
    expect(mm.text[KY_740_FIELDS.line41]).toBe(whole(ms.refundCents));

    const creditInput = TaxReturnInputSchema.parse(makeCreditInput("KY"));
    const creditResult = calculateReturn(creditInput);
    const cs = stateOf(creditResult);
    const cm = mapKy740Fields(creditInput, cs, creditResult);
    expect(Number(cm.text[KY_740_FIELDS.line12])).toBeGreaterThan(Number(cm.text[KY_740_FIELDS.line26]));
    expect(Number(cm.text[KY_740_FIELDS.line21])).toBeGreaterThan(0);
    expect(cm.text[KY_740_FIELDS.line41]).toBe(whole(cs.refundCents));
  });

  it("fills OR-40 balance-due, refund, MFJ, kids credit, and QSS gating cases", async () => {
    const owedInput = TaxReturnInputSchema.parse(makeInput("OR", 450_000, 50_000));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.code).toBe("OR");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapOr40Fields(owedInput, os, owedResult);
    expect(om.text[OR_40_FIELDS.federalAgi]).toBe(whole(owedResult.federal.agiCents));
    expect(om.text[OR_40_FIELDS.standardDeduction]).toBe(whole(os.lines.find((l) => l.line === "17")?.amountCents ?? 0));
    expect(om.text[OR_40_FIELDS.taxableIncome]).toBe(whole(os.taxableIncomeCents));
    expect(om.text[OR_40_FIELDS.taxAfterCredits31]).toBe(whole(os.totalTaxCents));
    expect(om.text[OR_40_FIELDS.amountOwed46]).toBe(whole(os.amountOwedCents));
    expect(om.checkboxes[OR_40_FIELDS.regularSelfCheckbox]).toBe(true);
    expect(om.checkboxes[OR_40_FIELDS.regularSpouseCheckbox]).toBe(false);
    const filled = await fillStateOnly(owedInput, owedResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "OR")).toMatchObject({ tier: "official", templateKeys: ["or_40"] });
    const values = filled.prefixedText();
    expect(values[`or_40.${OR_40_FIELDS.taxableIncome}`]).toBe(whole(os.taxableIncomeCents));

    const refundInput = TaxReturnInputSchema.parse(makeInput("OR", 900_000, 0));
    const refundResult = calculateReturn(refundInput);
    const rs = stateOf(refundResult);
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapOr40Fields(refundInput, rs, refundResult);
    expect(rm.text[OR_40_FIELDS.netRefund53]).toBe(whole(rs.refundCents));
    expect(rm.text[OR_40_FIELDS.amountOwed46]).toBe("0");

    const mfjInput = TaxReturnInputSchema.parse(makeMfjInput("OR"));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateOf(mfjResult);
    const mm = mapOr40Fields(mfjInput, ms, mfjResult);
    expect(mm.text[OR_40_FIELDS.exemptionSpouseCount]).toBe("1");
    expect(mm.text[OR_40_FIELDS.exemptionTotalCount]).toBe("2");
    expect(mm.checkboxes[OR_40_FIELDS.regularSpouseCheckbox]).toBe(true);
    expect(mm.text[OR_40_FIELDS.taxAfterCredits31]).toBe(whole(ms.totalTaxCents));

    const creditInput = TaxReturnInputSchema.parse(makeCreditInput("OR"));
    const creditResult = calculateReturn(creditInput);
    const cs = stateOf(creditResult);
    const cm = mapOr40Fields(creditInput, cs, creditResult);
    expect(Number(cm.text[OR_40_FIELDS.kidsCredit38])).toBeGreaterThan(0);
    expect(cm.text[OR_40_FIELDS.exemptionCredit25]).toBe(whole(cs.lines.find((l) => l.line === "25")?.amountCents ?? 0));
    expect(cm.text[OR_40_FIELDS.netRefund53]).toBe(whole(cs.refundCents));

    const qssInput = TaxReturnInputSchema.parse(
      makeInput("OR", 900_000, 0, { filingStatus: "mfj", qualifyingSurvivingSpouse: true, primaryAge: 70, spouseAge: 70 }),
    );
    const qssResult = calculateReturn(qssInput);
    const qs = stateOf(qssResult);
    const qm = mapOr40Fields(qssInput, qs, qssResult);
    expect(qm.text[OR_40_FIELDS.exemptionSpouseCount]).toBe("0");
    expect(qm.checkboxes[OR_40_FIELDS.age65PrimaryCheckbox]).toBe(true);
    expect(qm.checkboxes[OR_40_FIELDS.age65SpouseCheckbox]).toBe(false);
    expect(qm.checkboxes[OR_40_FIELDS.regularSpouseCheckbox]).toBe(false);
  });

  it("fills UT TC-40 refund, balance-due, MFJ threshold, and taxpayer credit cases", async () => {
    const refundInput = TaxReturnInputSchema.parse(makeInput("UT", 450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    const rs = stateOf(refundResult);
    expect(rs.code).toBe("UT");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapUtTc40Fields(refundInput, rs, refundResult);
    expect(rm.text[UT_TC40_FIELDS.fedAgi]).toBe(whole(refundResult.federal.agiCents));
    expect(rm.text[UT_TC40_FIELDS.taxableIncome]).toBe(whole(rs.taxableIncomeCents));
    expect(rm.text[UT_TC40_FIELDS.federalDeduction]).toBe(whole(refundResult.federal.deductionCents));
    expect(rm.text[UT_TC40_FIELDS.totalTaxUseTax]).toBe(whole(rs.totalTaxCents));
    expect(rm.text[UT_TC40_FIELDS.withholding]).toBe("4500");
    expect(rm.text[UT_TC40_FIELDS.refund]).toBe(whole(rs.refundCents));
    const filled = await fillStateOnly(refundInput, refundResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "UT")).toMatchObject({ tier: "official", templateKeys: ["ut_tc40"] });
    const values = filled.prefixedText();
    expect(values[`ut_tc40.${UT_TC40_FIELDS.taxableIncome}`]).toBe(whole(rs.taxableIncomeCents));

    const owedInput = TaxReturnInputSchema.parse(makeInput("UT", 100_000, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapUtTc40Fields(owedInput, os, owedResult);
    expect(om.text[UT_TC40_FIELDS.totalDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[UT_TC40_FIELDS.refund]).toBe("0");

    const mfjInput = TaxReturnInputSchema.parse(makeMfjInput("UT"));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateOf(mfjResult);
    const mm = mapUtTc40Fields(mfjInput, ms, mfjResult);
    expect(mm.text[UT_TC40_FIELDS.phaseoutThreshold]).toBe("36426");
    expect(mm.text[UT_TC40_FIELDS.totalTaxUseTax]).toBe(whole(ms.totalTaxCents));
    expect(mm.text[UT_TC40_FIELDS.refund]).toBe(whole(ms.refundCents));

    const creditInput = TaxReturnInputSchema.parse(makeCreditInput("UT"));
    const creditResult = calculateReturn(creditInput);
    const cs = stateOf(creditResult);
    const cm = mapUtTc40Fields(creditInput, cs, creditResult);
    expect(Number(cm.text[UT_TC40_FIELDS.taxpayerCredit])).toBeGreaterThan(0);
    expect(cm.text[UT_TC40_FIELDS.taxpayerCredit]).toBe(whole(cs.lines.find((l) => l.line === "4")?.amountCents ?? 0));
    expect(cm.text[UT_TC40_FIELDS.personalExemption]).toBe("2111");
    expect(cm.text[UT_TC40_FIELDS.refund]).toBe(whole(cs.refundCents));
  });

  it("fills AR AR1000F refund, balance-due, MFJ personal credit, and credit cases", async () => {
    const refundInput = TaxReturnInputSchema.parse(makeInput("AR", 450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    const rs = stateOf(refundResult);
    expect(rs.code).toBe("AR");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapArAr1000fFields(refundInput, rs, refundResult);
    expect(rm.text[AR_AR1000F_FIELDS.arkansasAgi25]).toBe(whole(refundResult.federal.agiCents));
    expect(rm.text[AR_AR1000F_FIELDS.taxableIncome28]).toBe(whole(rs.taxableIncomeCents));
    expect(rm.text[AR_AR1000F_FIELDS.totalTax33]).toBe(whole(rs.lines.find((l) => l.line === "6")?.amountCents ?? 0));
    expect(rm.text[AR_AR1000F_FIELDS.netTax38]).toBe(whole(rs.totalTaxCents));
    expect(rm.text[AR_AR1000F_FIELDS.withholding39a]).toBe("4500");
    expect(rm.text[AR_AR1000F_FIELDS.refund50]).toBe(whole(rs.refundCents));
    const filled = await fillStateOnly(refundInput, refundResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "AR")).toMatchObject({ tier: "official", templateKeys: ["ar_ar1000f"] });
    const values = filled.prefixedText();
    expect(values[`ar_ar1000f.${AR_AR1000F_FIELDS.taxableIncome28}`]).toBe(whole(rs.taxableIncomeCents));

    const owedInput = TaxReturnInputSchema.parse(makeInput("AR", 100_000, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapArAr1000fFields(owedInput, os, owedResult);
    expect(om.text[AR_AR1000F_FIELDS.totalDue52c]).toBe(whole(os.amountOwedCents));
    expect(om.text[AR_AR1000F_FIELDS.refund50]).toBe("0");

    const mfjInput = TaxReturnInputSchema.parse(makeMfjInput("AR"));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateOf(mfjResult);
    const mm = mapArAr1000fFields(mfjInput, ms, mfjResult);
    const mfjCredits = ms.lines.find((l) => l.line === "7")?.amountCents ?? 0;
    expect(mm.text[AR_AR1000F_FIELDS.personalCredits34]).toBe(whole(Math.min(mfjCredits, 5_800)));
    expect(mm.text[AR_AR1000F_FIELDS.netTax38]).toBe(whole(ms.totalTaxCents));

    const creditInput = TaxReturnInputSchema.parse(makeCreditInput("AR"));
    const creditResult = calculateReturn(creditInput);
    const cs = stateOf(creditResult);
    const cm = mapArAr1000fFields(creditInput, cs, creditResult);
    expect(Number(cm.text[AR_AR1000F_FIELDS.totalCredits37])).toBeGreaterThan(0);
    expect(cm.text[AR_AR1000F_FIELDS.totalCredits37]).toBe(whole(cs.lines.find((l) => l.line === "7")?.amountCents ?? 0));
    expect(cm.text[AR_AR1000F_FIELDS.refund50]).toBe(whole(cs.refundCents));
  });

  it("reconciles LA Lines 17-19 when refundable credits exceed tax and gates QSS", () => {
    const F = LA_IT540_FIELDS;
    const input = TaxReturnInputSchema.parse({
      ...makeCreditInput("LA"),
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      w2s: [
        {
          ...makeInput("LA", 50_000, 0).w2s![0]!,
          box1WagesCents: 2_600_000,
          box2FedWithheldCents: 100_000,
          box16StateWagesCents: 2_600_000,
        },
      ],
    });
    const result = calculateReturn(input);
    const s = stateOf(result);
    expect(s.refundableCreditsCents ?? 0).toBeGreaterThan(0);
    const m = mapLaIt540Fields(input, s, result);
    const n = (f: string): number => Number(m.text[f] ?? 0);
    expect(n(F.nonrefP1) + n(F.liabilityAfterP1)).toBe(n(F.tax));
    expect(n(F.totalRefundableP2)).toBe(n(F.refundableChildCare) + n(F.refundableSchool) + n(F.eitc) + n(F.otherRefundableP2));
    expect(m.text[F.otherRefundableP2]).toBe("0");
    expect(n(F.liabilityAfterRefundableP2)).toBe(Math.max(0, n(F.liabilityAfterP1) - n(F.totalRefundableP2)));
    expect(n(F.overpaymentAfterRefundable)).toBe(Math.max(0, n(F.totalRefundableP2) - n(F.liabilityAfterP1)));
    expect(n(F.liabilityAfterRefundableP2)).toBe(Number(whole(s.totalTaxCents)));
    expect(n(F.adjustedTax)).toBe(n(F.liabilityAfterRefundableP2));
    const qssInput = TaxReturnInputSchema.parse(
      makeInput("LA", 450_000, 50_000, { filingStatus: "single", qualifyingSurvivingSpouse: true }),
    );
    const qssResult = calculateReturn(qssInput);
    const qm = mapLaIt540Fields(qssInput, stateOf(qssResult), qssResult);
    expect(qm.text[F.standardDeduction]).toBe("12500");
    expect(qm.text[F.filingStatusCode]).toBe("1");
  });
  it("reconciles OR Lines 29/31/39/40 with refundable credits and clamps Line 15 at low income", () => {
    const F = OR_40_FIELDS;
    const input = TaxReturnInputSchema.parse({
      ...makeCreditInput("OR"),
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      dependentCareExpensesCents: 1_200_000,
    });
    const result = calculateReturn(input);
    const s = stateOf(result);
    const m = mapOr40Fields(input, s, result);
    const n = (f: string): number => Number(m.text[f] ?? 0);
    expect(n(F.taxMinusStandard29)).toBe(Math.max(0, n(F.taxBeforeCredits24) - n(F.totalStandardCredits28)));
    expect(n(F.taxAfterCredits31)).toBe(n(F.taxMinusStandard29));
    expect(n(F.kidsCredit38)).toBeGreaterThan(0);
    expect(s.lines.find((l) => l.line === "36")?.amountCents ?? 0).toBeGreaterThan(0);
    expect(n(F.otherRefundable39)).toBe(Number(whole(s.lines.find((l) => l.line === "36")?.amountCents ?? 0)));
    expect(n(F.totalPayments40)).toBe(n(F.withholding33) + n(F.estimated35) + n(F.eitc37) + n(F.kidsCredit38) + n(F.otherRefundable39));
    expect(n(F.totalPayments40) - n(F.taxAfterCredits31)).toBe(Math.max(Number(whole(s.refundCents)), -Number(whole(s.amountOwedCents))));
    const lowInput = TaxReturnInputSchema.parse(
      makeInput("OR", 0, 0, {
        w2s: [
          {
            ...makeInput("OR", 0, 0).w2s![0]!,
            box1WagesCents: 200_000,
            box2FedWithheldCents: 0,
            box16StateWagesCents: 200_000,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    const lowResult = calculateReturn(lowInput);
    const ls = stateOf(lowResult);
    expect(ls.taxableIncomeCents).toBe(0);
    const lm = mapOr40Fields(lowInput, ls, lowResult);
    expect(Number(lm.text[F.incomeAfterSubtractions])).toBe(2000);
    expect(Number(lm.text[F.incomeAfterSubtractions])).toBeLessThan(Number(lm.text[F.largerDeduction]));
    expect(Number(lm.text[F.taxableIncome])).toBe(0);
  });
  it("excludes KY rollover 1099-R from Schedule M and warns on filing status", () => {
    const F = KY_740_FIELDS;
    const rollInput = TaxReturnInputSchema.parse(
      makeInput("KY", 200_000, 0, {
        form1099Rs: [{ id: "r1", payer: "Pension", box1GrossDistributionCents: 2_000_000, box7DistributionCode: "G" }],
      }),
    );
    const rollResult = calculateReturn(rollInput);
    const rm = mapKy740Fields(rollInput, stateOf(rollResult), rollResult);
    const rn = (f: string): number => Number(rm.text[f] ?? 0);
    expect(rn(F.line8)).toBe(0);
    expect(rn(F.line9) - rn(F.line10)).toBe(rn(F.line11));
    expect(rm.checkboxes["740FilingStatus"]).toBe("Single");
    expect(rm.warnings.some((w) => w.includes("KY_FILING_STATUS_RADIO_NOT_SET"))).toBe(false);
    const taxInput = TaxReturnInputSchema.parse(
      makeInput("KY", 200_000, 0, {
        form1099Rs: [{ id: "r1", payer: "Pension", box1GrossDistributionCents: 2_000_000, box7DistributionCode: "7" }],
      }),
    );
    const taxResult = calculateReturn(taxInput);
    const tm = mapKy740Fields(taxInput, stateOf(taxResult), taxResult);
    const tn = (f: string): number => Number(tm.text[f] ?? 0);
    expect(tn(F.line8)).toBe(20000);
    expect(tn(F.line9) - tn(F.line10)).toBe(tn(F.line11));
  });
  it("clamps AR net AGI at low income and populates personal credits 7A-7C", () => {
    const F = AR_AR1000F_FIELDS;
    const lowInput = TaxReturnInputSchema.parse(
      makeInput("AR", 0, 0, {
        w2s: [
          {
            ...makeInput("AR", 0, 0).w2s![0]!,
            box1WagesCents: 200_000,
            box2FedWithheldCents: 0,
            box16StateWagesCents: 200_000,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    const lowResult = calculateReturn(lowInput);
    const ls = stateOf(lowResult);
    expect(ls.taxableIncomeCents).toBe(0);
    const lm = mapArAr1000fFields(lowInput, ls, lowResult);
    expect(lm.text[F.arkansasAgi25]).toBe("2000");
    expect(lm.text[F.taxableIncome28]).toBe("0");
    expect(Number(lm.text[F.totalIncome23]) - Number(lm.text[F.adjustments24])).toBe(Number(lm.text[F.arkansasAgi25]));
    const agedInput = TaxReturnInputSchema.parse(makeInput("AR", 200_000, 0, { primaryAge: 70 }));
    const agedResult = calculateReturn(agedInput);
    const am = mapArAr1000fFields(agedInput, stateOf(agedResult), agedResult);
    expect(am.text[F.personalCredit7aCount]).toBe("3");
    expect(am.text[F.personalCredit7a]).toBe("87");
    expect(am.text[F.personalCredit7bCount]).toBe("0");
    expect(am.text[F.personalCredit7c]).toBe("87");
    expect(am.text[F.personalCredits34]).toBe("87");
  });
  it("derives UT itemized credit base without division and reconciles Lines 13-15", () => {
    const input = TaxReturnInputSchema.parse(
      makeInput("UT", 300_000, 0, {
        scheduleA: {
          medicalExpensesCents: 0,
          mortgageInterestCents: 2_000_000,
          stateAndLocalTaxesCents: 1_500_000,
          charitableCashCents: 1_000_000,
          charitableNonCashCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    const result = calculateReturn(input);
    expect(result.federal.deductionUsed).toBe("itemized");
    const m = mapUtTc40Fields(input, stateOf(result), result);
    const F = UT_TC40_FIELDS;
    const n = (f: string): number => Number(m.text[f] ?? 0);
    expect(n(F.stateTaxInItemized)).toBeGreaterThan(0);
    expect(n(F.creditBase)).toBe(n(F.personalExemption) + n(F.federalDeduction) - n(F.stateTaxInItemized));
    expect(Number(m.text[F.afterExemptions])).toBe(n(F.creditBase) + n(F.stateTaxInItemized));
    expect(m.warnings).toEqual([]);
  });
  it("uses official LA/KY/UT/OR/AR PY/NR templates", () => {
    for (const state of ["LA", "KY", "OR", "UT", "AR"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const py = { state, residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.49589 };
        const input = TaxReturnInputSchema.parse(makeInput(state, 450_000, 50_000, { partYearStates: [py] }));
        const plan = planStatePdfExports(input, calculateReturn(input)).find((p) => p.code === state);
        const orKey = residency === "part_year" ? "or_40p" : "or_40n";
        const expected = { LA: ["la_it540b"], KY: ["ky_740np"], UT: ["ut_tc40", "ut_tc40b"], OR: [orKey], AR: ["ar_ar1000nr"] }[state];
        expect(plan?.tier).toBe("official");
        expect(plan?.specs.map((spec) => spec.key)).toEqual(expected);
        expect(plan?.acroformUnavailableCode).toBeUndefined();
      }
    }
  });
});

describe("LA IT-540 Line 10B excess itemized field mapping", () => {
  it("maps EXCESS, taxable income, and tax for 2022-2024 itemizers and zeroes EXCESS in 2025", () => {
    const F = LA_IT540_FIELDS;
    const input2024 = TaxReturnInputSchema.parse(
      makeInput("LA", 450_000, 0, {
        taxYear: 2024,
        w2s: [w2("LA", 12_000_000, 2_000_000, 450_000)],
        scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: 4_500_000 },
      }),
    );
    const res2024 = calculateReturn(input2024);
    const s2024 = stateOf(res2024);
    const m2024 = mapLaIt540Fields(input2024, s2024, res2024);
    expect(m2024.text[F.standardDeduction]).toBe("4500");
    expect(m2024.text[F.excessItemized]).toBe("30400");
    expect(m2024.text[F.taxableIncome]).toBe("85100");
    expect(m2024.text[F.tax]).toBe(whole(s2024.totalTaxCents));
    expect(m2024.checkboxes[F.scheduleECheckbox]).toBe(false);

    const input2025 = TaxReturnInputSchema.parse(
      makeInput("LA", 450_000, 0, {
        taxYear: 2025,
        w2s: [w2("LA", 12_000_000, 2_000_000, 450_000)],
        scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: 4_500_000 },
      }),
    );
    const res2025 = calculateReturn(input2025);
    const m2025 = mapLaIt540Fields(input2025, stateOf(res2025), res2025);
    expect(m2025.text[F.excessItemized]).toBe("0");
  });
});
