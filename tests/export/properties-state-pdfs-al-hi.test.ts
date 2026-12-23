import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  ParseSpeeds,
  PDFCheckBox,
  PDFContext,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFObjectStreamParser,
  PDFRawStream,
  PDFRef,
  PDFTextField,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { decryptBytesR4, decryptStandardR4, resolveCryptFilters } from "../../src/export/pdf/pdf-decrypt-r4.js";
import { AL_FORM40_FIELDS, HI_N11_FIELDS, mapAlForm40Fields, mapHiN11Fields } from "../../src/export/states/al-hi-field-maps.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { statePdfExportTier } from "../../src/tax/states/client.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

type SupportedState = "AL" | "HI";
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
  state: SupportedState | "CT",
  withheldCents: number,
  estimatedCents: number,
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
        box16StateWagesCents: 11_000_000,
        box17StateWithheldCents: withheldCents,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: estimatedCents },
    ...extra,
  };
}

function smallWagesInput(state: SupportedState, wagesCents: number, withheldCents: number): TaxReturnInputDraft {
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
        box2FedWithheldCents: 0,
        state,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: withheldCents,
      },
    ],
  };
}

const whole = (cents: number): string => String(Math.round(cents / 100));

function stateRow(result: ReturnType<typeof calculateReturn>, code: string) {
  return result.stateReturns?.find((s) => s.code === code) ?? result.state;
}

async function filledTextValues(pdf: Uint8Array): Promise<Record<string, string>> {
  const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
  const values: Record<string, string> = {};
  for (const field of doc.getForm().getFields())
    if (field instanceof PDFTextField && !field.isRichFormatted()) values[field.getName()] = field.getText() ?? "";
  return values;
}

async function loadDecrypted(key: OfficialStateTemplateKey): Promise<PDFDocument> {
  const bytes = await decryptPdfIfEncrypted(new Uint8Array(readFileSync(resolve(FORMS_DIR, "states", `${key}.pdf`))));
  return PDFDocument.load(bytes, { ignoreEncryption: true });
}

function fieldText(doc: PDFDocument, key: string, field: string): string {
  const found = doc.getForm().getFieldMaybe(field);
  if (!found || !(found instanceof PDFTextField)) throw new Error(`${key}.${field} not a text field`);
  return found.getText() ?? "";
}

function expectReconciled(
  key: string,
  mappedText: Record<string, string>,
  values: Record<string, string>,
  fields: { payments: string; tax: string; refund: string; owed: string; taxable: string },
  s: ReturnType<typeof stateRow>,
): void {
  for (const [name, expected] of Object.entries(mappedText)) expect(values[`${key}.${name}`], `${key}.${name}`).toBe(expected);
  expect(mappedText[fields.payments]).toBe(
    whole(sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0])),
  );
  expect(mappedText[fields.tax]).toBe(whole(s.totalTaxCents));
  expect(mappedText[fields.refund]).toBe(whole(s.refundCents));
  expect(mappedText[fields.owed]).toBe(whole(s.amountOwedCents));
  expect(mappedText[fields.taxable]).toBe(whole(s.taxableIncomeCents));
  expect(Number(mappedText[fields.payments]) - Number(mappedText[fields.tax])).toBe(
    Number(mappedText[fields.refund]) - Number(mappedText[fields.owed]),
  );
}

const FILER = {
  firstName: "Testa",
  lastName: "Syntheticson",
  ssn: "900-12-3456",
  streetAddress: "100 Example Way",
  apt: "4B",
  city: "Honolulu",
  state: "hi",
  zip: "96813",
};
const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };

describe("Connecticut CT-1040 official 2025 PDF stays worksheet-only", () => {
  it("documents the flat portal.ct.gov ct-1040_1225.pdf (no AcroForm fields) without faking a template", () => {
    expect(OFFICIAL_STATE_FORM_TEMPLATE_KEYS).not.toContain("ct_1040");
    expect(statePdfExportTier("CT")).toBe("worksheet");
    const input = TaxReturnInputSchema.parse(makeInput("CT", 450_000, 50_000));
    const result = calculateReturn(input);
    const plan = planStatePdfExports(input, result).find((p) => p.code === "CT");
    expect(plan?.tier).toBe("worksheet");
    expect(plan?.specs).toEqual([]);
  });
});

describe.skipIf(!hasRealAssets)("official 2025 AL Form 40 and HI Form N-11 AcroForm PDFs", () => {
  it("exposes every mapped field on the real 2025 PDFs with the expected widget type", async () => {
    const alInput = TaxReturnInputSchema.parse(makeInput("AL", 450_000, 50_000));
    const alResult = calculateReturn(alInput);
    const alMapped = mapAlForm40Fields(alInput, stateRow(alResult, "AL"), alResult);
    const hiInput = TaxReturnInputSchema.parse(makeInput("HI", 450_000, 50_000));
    const hiResult = calculateReturn(hiInput);
    const hiMapped = mapHiN11Fields(hiInput, stateRow(hiResult, "HI"), hiResult);
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; mapped: ReturnType<typeof mapAlForm40Fields>; fields: object }> = [
      { key: "al_40", mapped: alMapped, fields: AL_FORM40_FIELDS },
      { key: "hi_n11", mapped: hiMapped, fields: HI_N11_FIELDS },
    ];
    for (const { key, mapped, fields } of cases) {
      const doc = await loadDecrypted(key);
      const byName = new Map(
        doc
          .getForm()
          .getFields()
          .map((f) => [f.getName(), f]),
      );
      expect(byName.size, key).toBeGreaterThanOrEqual(300);
      for (const name of Object.keys(mapped.text)) expect(byName.get(name) instanceof PDFTextField, `${key}.${name}`).toBe(true);
      for (const name of Object.keys(mapped.checkboxes)) expect(byName.get(name) instanceof PDFCheckBox, `${key}.${name}`).toBe(true);
      for (const name of Object.values(fields)) expect(byName.has(name), `${key} missing const field ${name}`).toBe(true);
    }
  }, 120_000);
  it("fills AL Form 40 refund, balance-due, MFJ, MFS, HoH, QSS, and zero-tax cases", async () => {
    const F = AL_FORM40_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput("AL", 450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    expect(refundResult.invariants).toEqual([]);
    const rs = stateRow(refundResult, "AL");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapAlForm40Fields(refundInput, rs, refundResult);
    expect(rm.text[F.fedAgiPage2]).toBe("110000");
    expect(rm.text[F.totalIncome]).toBe("110000");
    expect(Number(rm.text[F.totalIncome]) - Number(rm.text[F.totalAdjustments])).toBe(Number(rm.text[F.alAgi]));
    expect(Number(rm.text[F.alAgi]) - Number(rm.text[F.totalDeductions])).toBe(Number(rm.text[F.taxableIncome]));
    expect(
      Number(rm.text[F.deduction]) +
        Number(rm.text[F.fedTaxDeduction]) +
        Number(rm.text[F.personalExemption]) +
        Number(rm.text[F.dependentExemption]),
    ).toBe(Number(rm.text[F.totalDeductions]));
    expect(rm.checkboxes[F.singleCheckbox]).toBe(true);
    const filled = await fillOfficialIrsForms(refundInput, refundResult, loadRealTemplates());
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "AL")).toMatchObject({ tier: "official", templateKeys: ["al_40"] });
    const alFields = { payments: F.totalPayments, tax: F.netTaxDue, refund: F.refund, owed: F.amountOwed, taxable: F.taxableIncome };
    expectReconciled("al_40", rm.text, await filledTextValues(filled.pdf), alFields, rs);
    expect(Number(rm.text[F.taxLine17]) + Number(rm.text[F.additionalTax])).toBe(Number(rm.text[F.netTaxDue]));
    expect(Number(rm.text[F.netTaxDue]) + Number(rm.text[F.checkoff])).toBe(Number(rm.text[F.totalTaxLiability]));
    const owedInput = TaxReturnInputSchema.parse(makeInput("AL", 0, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateRow(owedResult, "AL");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapAlForm40Fields(owedInput, os, owedResult);
    expect(om.text[F.amountOwed]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund]).toBe("0");
    expect(om.text[F.overpaid]).toBe("0");
    for (const [status, checkbox, personal] of [
      ["mfj", F.mfjCheckbox, "3000"],
      ["mfs", F.mfsCheckbox, "1500"],
      ["hoh", F.hohCheckbox, "3000"],
    ] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("AL", 450_000, 50_000, { filingStatus: status }));
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      const row = stateRow(result, "AL");
      const mapped = mapAlForm40Fields(input, row, result);
      expect(mapped.checkboxes[checkbox], status).toBe(true);
      expect(mapped.text[F.personalExemption], status).toBe(personal);
      expect(mapped.text[F.taxableIncome], status).toBe(whole(row.taxableIncomeCents));
      expect(Number(mapped.text[F.totalPayments]) - Number(mapped.text[F.totalTaxLiability])).toBe(
        Number(mapped.text[F.refund]) - Number(mapped.text[F.amountOwed]),
      );
    }
    const qssInput = TaxReturnInputSchema.parse(makeInput("AL", 450_000, 50_000, { filingStatus: "mfj", qualifyingSurvivingSpouse: true }));
    const qssResult = calculateReturn(qssInput);
    const qssMapped = mapAlForm40Fields(qssInput, stateRow(qssResult, "AL"), qssResult);
    expect(qssMapped.checkboxes[F.hohCheckbox]).toBe(true);
    expect(qssMapped.checkboxes[F.mfjCheckbox]).toBe(false);
    expect(qssMapped.warnings.some((w) => w.includes("AL_QSS_AS_HEAD_OF_FAMILY"))).toBe(true);
    const zeroInput = TaxReturnInputSchema.parse(smallWagesInput("AL", 200_000, 50_000));
    const zeroResult = calculateReturn(zeroInput);
    const zs = stateRow(zeroResult, "AL");
    expect(zs.totalTaxCents).toBe(0);
    const zm = mapAlForm40Fields(zeroInput, zs, zeroResult);
    expect(zm.text[F.netTaxDue]).toBe("0");
    expect(zm.text[F.refund]).toBe(whole(zs.refundCents));
  }, 180_000);
  it("fills HI Form N-11 owed, refund, MFJ, MFS, HoH, QSS, zero-tax, and food-credit cases", async () => {
    const F = HI_N11_FIELDS;
    const owedInput = TaxReturnInputSchema.parse(makeInput("HI", 450_000, 50_000));
    const owedResult = calculateReturn(owedInput);
    expect(owedResult.invariants).toEqual([]);
    const os = stateRow(owedResult, "HI");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapHiN11Fields(owedInput, os, owedResult);
    expect(om.text[F.federalAgi]).toBe("110000");
    expect(Number(om.text[F.line12]) - Number(om.text[F.totalSubtractions])).toBe(Number(om.text[F.hiAgi]));
    expect(Number(om.text[F.afterDeduction]) + Math.max(Number(om.text[F.totalItemized]), Number(om.text[F.standardDeduction]))).toBe(
      Number(om.text[F.hiAgi]),
    );
    expect(Number(om.text[F.afterDeduction]) - Number(om.text[F.exemptionAmount])).toBe(Number(om.text[F.taxableIncome]));
    expect(
      Number(om.text[F.foodExciseCredit]) +
        Number(om.text[F.rentersCredit]) +
        Number(om.text[F.cdccCredit]) +
        Number(om.text[F.restraintCredit]) +
        Number(om.text[F.scheduleCrRefundable]),
    ).toBe(Number(om.text[F.totalRefundableCredits]));
    expect(Number(om.text[F.tax]) - Number(om.text[F.totalRefundableCredits])).toBe(Number(om.text[F.balance]));
    expect(Number(om.text[F.balance]) - Number(om.text[F.nonrefundableCredits])).toBe(Number(whole(os.totalTaxCents)));
    expect(om.checkboxes[F.singleCheckbox]).toBe(true);
    expect(om.text[F.exemptionCount]).toBe("1");
    const filled = await fillStateOnly(owedInput, owedResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "HI")).toMatchObject({ tier: "official", templateKeys: ["hi_n11"] });
    const hiFields = { payments: F.totalPayments, tax: F.balance, refund: F.refund, owed: F.amountOwed, taxable: F.taxableIncome };
    expectReconciled("hi_n11", om.text, filled.prefixedText(), hiFields, os);
    const refundInput = TaxReturnInputSchema.parse(makeInput("HI", 900_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    const rs = stateRow(refundResult, "HI");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapHiN11Fields(refundInput, rs, refundResult);
    expect(rm.text[F.refund]).toBe(whole(rs.refundCents));
    expect(rm.text[F.amountOwed]).toBe("0");
    expect(Number(rm.text[F.totalPayments]) - Number(rm.text[F.balance])).toBe(Number(rm.text[F.overpaid]));
    for (const [status, checkbox, deductionField] of [
      ["mfj", F.mfjCheckbox, F.standardDeduction],
      ["mfs", F.mfsCheckbox, F.standardDeduction],
      ["hoh", F.hohCheckbox, F.standardDeduction],
    ] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("HI", 450_000, 50_000, { filingStatus: status }));
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      const row = stateRow(result, "HI");
      const mapped = mapHiN11Fields(input, row, result);
      expect(mapped.checkboxes[checkbox], status).toBe(true);
      expect(mapped.text[deductionField], status).toBe(whole(row.lines.find((l) => l.line === "SD")?.amountCents ?? 0));
      expect(mapped.text[F.taxableIncome], status).toBe(whole(row.taxableIncomeCents));
      expect(mapped.text[F.exemptionCount], status).toBe(status === "mfj" ? "2" : "1");
    }
    const qssInput = TaxReturnInputSchema.parse(makeInput("HI", 450_000, 50_000, { filingStatus: "mfj", qualifyingSurvivingSpouse: true }));
    const qssResult = calculateReturn(qssInput);
    const qssMapped = mapHiN11Fields(qssInput, stateRow(qssResult, "HI"), qssResult);
    expect(qssMapped.checkboxes[F.qssCheckbox]).toBe(true);
    expect(qssMapped.checkboxes[F.mfjCheckbox]).toBe(false);
    const zeroInput = TaxReturnInputSchema.parse(smallWagesInput("HI", 500_000, 50_000));
    const zeroResult = calculateReturn(zeroInput);
    const zs = stateRow(zeroResult, "HI");
    expect(zs.taxableIncomeCents).toBe(0);
    expect(zs.totalTaxCents).toBe(0);
    const zm = mapHiN11Fields(zeroInput, zs, zeroResult);
    expect(zm.text[F.taxableIncome]).toBe("0");
    expect(zm.text[F.balance]).toBe("-220");
    expect(zm.text[F.foodExciseCredit]).toBe("220");
    expect(zm.text[F.refund]).toBe("720");
    const creditInput = TaxReturnInputSchema.parse(smallWagesInput("HI", 1_500_000, 80_000));
    const creditResult = calculateReturn(creditInput);
    expect(creditResult.invariants).toEqual([]);
    const cs = stateRow(creditResult, "HI");
    expect(cs.totalTaxCents).toBe(0);
    expect(cs.refundableCreditsCents ?? 0).toBe(6_800);
    const creditMapped = mapHiN11Fields(creditInput, cs, creditResult);
    expect(creditMapped.text[F.foodExciseCredit]).toBe("200");
    expect(creditMapped.text[F.tax]).toBe("132");
    expect(creditMapped.text[F.totalRefundableCredits]).toBe("200");
    expect(creditMapped.text[F.adjustedTax]).toBe("-68");
    expect(creditMapped.text[F.balance]).toBe("-68");
    expect(creditMapped.text[F.totalPayments]).toBe("800");
    expect(creditMapped.text[F.overpaid]).toBe("868");
    expect(creditMapped.text[F.refund]).toBe("868");
  }, 180_000);
  it("uses exact engine state AGI for low-income AL and HI zero-tax cases", () => {
    const alInput = TaxReturnInputSchema.parse(smallWagesInput("AL", 200_000, 50_000));
    const alResult = calculateReturn(alInput);
    const alRow = stateRow(alResult, "AL");
    expect(alRow.lines.find((row) => row.line === "10")?.amountCents).toBe(200_000);
    const alMapped = mapAlForm40Fields(alInput, alRow, alResult);
    expect(alMapped.text[AL_FORM40_FIELDS.alAgi]).toBe("2000");
    expect(alMapped.text[AL_FORM40_FIELDS.totalAdjustments]).toBe("0");
    expect(alMapped.warnings.some((w) => w.includes("AL_ADJUSTMENTS_BUNDLED"))).toBe(false);
    const hiInput = TaxReturnInputSchema.parse(smallWagesInput("HI", 500_000, 50_000));
    const hiResult = calculateReturn(hiInput);
    const hiRow = stateRow(hiResult, "HI");
    expect(hiRow.lines.find((row) => row.line === "20")?.amountCents).toBe(500_000);
    const hiMapped = mapHiN11Fields(hiInput, hiRow, hiResult);
    expect(hiMapped.text[HI_N11_FIELDS.line12]).toBe("5000");
    expect(hiMapped.text[HI_N11_FIELDS.totalSubtractions]).toBe("0");
    expect(hiMapped.text[HI_N11_FIELDS.hiAgi]).toBe("5000");
    expect(Number(hiMapped.text[HI_N11_FIELDS.line12]) - Number(hiMapped.text[HI_N11_FIELDS.totalSubtractions])).toBe(
      Number(hiMapped.text[HI_N11_FIELDS.hiAgi]),
    );
    expect(hiMapped.text[HI_N11_FIELDS.afterDeduction]).toBe("600");
    expect(hiMapped.text[HI_N11_FIELDS.taxableIncome]).toBe("0");
  });
  it("counts HI 6ab from every checked yourself/spouse and 65-plus box", () => {
    const cases: ReadonlyArray<{ extra: Partial<TaxReturnInputDraft>; expected: string }> = [
      { extra: { filingStatus: "single", primaryAge: 40 }, expected: "1" },
      { extra: { filingStatus: "single", primaryAge: 70 }, expected: "2" },
      { extra: { filingStatus: "mfj", primaryAge: 40, spouseAge: 40 }, expected: "2" },
      { extra: { filingStatus: "mfj", primaryAge: 70, spouseAge: 70 }, expected: "4" },
      { extra: { filingStatus: "mfs", primaryAge: 70 }, expected: "2" },
      { extra: { filingStatus: "hoh", primaryAge: 40 }, expected: "1" },
      { extra: { filingStatus: "mfj", qualifyingSurvivingSpouse: true, primaryAge: 70, spouseAge: 70 }, expected: "2" },
    ];
    for (const { extra, expected } of cases) {
      const input = TaxReturnInputSchema.parse(makeInput("HI", 450_000, 50_000, extra));
      const result = calculateReturn(input);
      const mapped = mapHiN11Fields(input, stateRow(result, "HI"), result);
      expect(mapped.text[HI_N11_FIELDS.seniorCount], JSON.stringify(extra)).toBe(expected);
    }
  });
  it("checks HI line 27 tax-method boxes and claimed-as-dependent boxes", () => {
    const F = HI_N11_FIELDS;
    const wageInput = TaxReturnInputSchema.parse(makeInput("HI", 450_000, 50_000));
    const wageResult = calculateReturn(wageInput);
    const wageMapped = mapHiN11Fields(wageInput, stateRow(wageResult, "HI"), wageResult);
    expect(stateRow(wageResult, "HI").taxableIncomeCents).toBeGreaterThan(0);
    expect(wageMapped.checkboxes[F.taxRateCheckbox]).toBe(true);
    expect(wageMapped.checkboxes[F.taxTableCheckbox]).toBe(false);
    expect(wageMapped.checkboxes[F.capitalGainCheckbox]).toBe(false);
    const lot = {
      id: "lt",
      source: "1099-b" as const,
      broker: "Broker",
      description: "Asset",
      term: "long" as const,
      proceedsCents: 20_000_000,
      costBasisCents: 0,
    };
    const gainInput = TaxReturnInputSchema.parse(makeInput("HI", 0, 0, { capitalLots: [lot] }));
    const gainResult = calculateReturn(gainInput);
    const gainMapped = mapHiN11Fields(gainInput, stateRow(gainResult, "HI"), gainResult);
    expect(stateRow(gainResult, "HI").lines.find((row) => row.line === "CG")?.amountCents).toBeGreaterThan(0);
    expect(gainMapped.checkboxes[F.capitalGainCheckbox]).toBe(true);
    expect(gainMapped.checkboxes[F.taxRateCheckbox]).toBe(false);
    expect(gainMapped.warnings.some((w) => w.includes("HI_CAPITAL_GAIN_WORKSHEET_UNMAPPED"))).toBe(true);
    const singleClaimInput = TaxReturnInputSchema.parse(makeInput("HI", 450_000, 50_000, { primaryClaimable: true, primaryAge: 70 }));
    const singleClaimResult = calculateReturn(singleClaimInput);
    const singleClaimMapped = mapHiN11Fields(singleClaimInput, stateRow(singleClaimResult, "HI"), singleClaimResult);
    expect(singleClaimMapped.checkboxes[F.claimedAsDependentCheckbox]).toBe(true);
    expect(singleClaimMapped.checkboxes[F.yourselfCheckbox]).toBe(false);
    expect(singleClaimMapped.checkboxes[F.yourself65Checkbox]).toBe(false);
    expect(singleClaimMapped.text[F.seniorCount]).toBe("0");
    expect(singleClaimMapped.text[F.exemptionCount]).toBe("0");
    expect(singleClaimMapped.text[F.exemptionAmount]).toBe("0");
    expect(singleClaimMapped.warnings.some((w) => w.includes("HI_CLAIMED_AS_DEPENDENT"))).toBe(true);
    const lowClaimInput = TaxReturnInputSchema.parse({ ...smallWagesInput("HI", 300_000, 0), primaryClaimable: true });
    const lowClaimResult = calculateReturn(lowClaimInput);
    const lowClaimRow = stateRow(lowClaimResult, "HI");
    const lowClaimMapped = mapHiN11Fields(lowClaimInput, lowClaimRow, lowClaimResult);
    expect(lowClaimRow.lines.find((row) => row.line === "SD")?.amountCents).toBe(300_000);
    expect(lowClaimMapped.text[F.standardDeduction]).toBe("3000");
    expect(lowClaimMapped.text[F.exemptionAmount]).toBe("0");
    const jointClaimInput = TaxReturnInputSchema.parse(
      makeInput("HI", 450_000, 50_000, { filingStatus: "mfj", primaryAge: 40, spouseAge: 70, spouseClaimable: true }),
    );
    const jointClaimResult = calculateReturn(jointClaimInput);
    const jointClaimMapped = mapHiN11Fields(jointClaimInput, stateRow(jointClaimResult, "HI"), jointClaimResult);
    expect(jointClaimMapped.checkboxes[F.claimedAsDependentCheckbox]).toBe(true);
    expect(jointClaimMapped.checkboxes[F.yourselfCheckbox]).toBe(true);
    expect(jointClaimMapped.checkboxes[F.spouseCheckbox]).toBe(false);
    expect(jointClaimMapped.checkboxes[F.spouse65Checkbox]).toBe(false);
    expect(jointClaimMapped.text[F.seniorCount]).toBe("1");
    expect(jointClaimMapped.text[F.exemptionCount]).toBe("1");
    expect(jointClaimMapped.text[F.exemptionAmount]).toBe("1144");
  });
  it("splits HI dependents between 6c and 6d and warns when unspecified", () => {
    const deps = { dependents: [{ qualifyingChildUnder17: true }, { age: 10 }, { age: 30 }, {}] };
    const input = TaxReturnInputSchema.parse(makeInput("HI", 450_000, 50_000, { federalDependentCredits: deps }));
    const result = calculateReturn(input);
    const mapped = mapHiN11Fields(input, stateRow(result, "HI"), result);
    expect(mapped.text[HI_N11_FIELDS.dependentsChildrenCount]).toBe("2");
    expect(mapped.text[HI_N11_FIELDS.dependentsOtherCount]).toBe("2");
    expect(mapped.warnings.some((w) => w.includes("HI_DEPENDENT_RELATIONSHIP_UNSPECIFIED"))).toBe(true);
  });
  it("does not warn AL_INCOME_BUNDLED_IN_WAGES for a cent-valued W-2 under whole-dollar rounding", () => {
    const input = TaxReturnInputSchema.parse(smallWagesInput("AL", 123_456, 0));
    const result = calculateReturn(input);
    const mapped = mapAlForm40Fields(input, stateRow(result, "AL"), result);
    expect(mapped.warnings.some((w) => w.includes("AL_INCOME_BUNDLED_IN_WAGES"))).toBe(false);
  });
  it("puts AL refundable credits on line 25 REFUNDABLERC, not estimated payments", () => {
    const input = TaxReturnInputSchema.parse(makeInput("AL", 450_000, 50_000));
    const result = calculateReturn(input);
    const row = stateRow(result, "AL");
    const mapped = mapAlForm40Fields(input, { ...row, refundableCreditsCents: 50_000 }, result);
    const F = AL_FORM40_FIELDS;
    expect(mapped.text[F.estimatedPayments]).toBe("500");
    expect(mapped.text[F.refundableCredits]).toBe("500");
    expect(mapped.text[F.totalPayments]).toBe("5500");
    expect(mapped.warnings.some((w) => w.includes("AL_REFUNDABLE_CREDITS_BUNDLED"))).toBe(false);
  });
  it("uses official AL PY/NR templates and fails closed to worksheet for PY/NR HI", () => {
    for (const state of ["AL", "HI"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const entry = {
          state,
          residency,
          apportionmentRatio: 0.49589,
          stateSourceIncomeCents: 5_000_000,
          residentDays: 181,
          startDate: "2025-01-01",
          endDate: "2025-06-30",
        };
        const input = TaxReturnInputSchema.parse(makeInput(state, 450_000, 50_000, { partYearStates: [entry] }));
        const plan = planStatePdfExports(input, calculateReturn(input)).find((p) => p.code === state);
        const expected = state === "AL" ? [residency === "nonresident" ? "al_40nr" : "al_40"] : ["hi_n15"];
        expect(plan?.tier, `${state} ${residency}`).toBe("official");
        expect(plan?.specs.map((s) => s.key)).toEqual(expected);
      }
    }
  });
  it("auto-fills filer identity on both templates, spouse only when joint", async () => {
    type IdentityCase = { key: OfficialStateTemplateKey; primaryName: string; primarySsn: string; spouseName?: string; spouseSsn: string };
    const cases: ReadonlyArray<IdentityCase> = [
      { key: "al_40", primaryName: "FIRSTNAME", primarySsn: "SSSN", spouseName: "SPOUSEFIRSTNAME", spouseSsn: "SPSSN" },
      { key: "hi_n11", primaryName: "p1_first_name_p", primarySsn: "p1_ssn_p", spouseName: "p1_first_name_s", spouseSsn: "p1_ssn_s" },
    ];
    for (const c of cases) {
      const singleParsed = parseFiler(FILER);
      if (!singleParsed.ok || !singleParsed.filer) throw new Error("filer parse failed");
      const single = await loadDecrypted(c.key);
      const singleSummary = applyFilerToStateDocument(single, c.key, singleParsed.filer, false);
      expect(singleSummary.filledFields, `${c.key} single filled`).toBeGreaterThan(0);
      expect(fieldText(single, c.key, c.primaryName)).toContain("Testa");
      expect(fieldText(single, c.key, c.primarySsn).replace(/\D/g, "")).toContain("900");
      if (c.spouseName) expect(fieldText(single, c.key, c.spouseName)).not.toContain("Spouse");
      expect(fieldText(single, c.key, c.spouseSsn).replace(/\D/g, "")).not.toContain("900987654");
      const jointParsed = parseFiler({ ...FILER, ...SPOUSE });
      if (!jointParsed.ok || !jointParsed.filer) throw new Error("joint filer parse failed");
      const joint = await loadDecrypted(c.key);
      const jointSummary = applyFilerToStateDocument(joint, c.key, jointParsed.filer, true);
      expect(jointSummary.filledFields, `${c.key} joint filled`).toBeGreaterThan(0);
      expect(fieldText(joint, c.key, c.primaryName)).toContain("Testa");
      expect(fieldText(joint, c.key, c.primarySsn).replace(/\D/g, "")).toContain("900");
      if (c.spouseName) expect(fieldText(joint, c.key, c.spouseName)).toContain("Spouse");
      expect(fieldText(joint, c.key, c.spouseSsn).replace(/\D/g, "")).toContain("900987654");
    }
  }, 180_000);
});
describe("R4 crypt-filter decryptor fails closed", () => {
  it("rejects short and corrupted AESV2 ciphertext instead of returning raw bytes", async () => {
    const key = new Uint8Array(16).fill(9);
    await expect(decryptBytesR4(key, new Uint8Array(16).fill(7), true)).rejects.toThrow("invalid ciphertext length");
    await expect(decryptBytesR4(key, new Uint8Array(48).fill(7), true)).rejects.toThrow("AESV2 decrypt failed");
    await expect(decryptBytesR4(key, new Uint8Array(0), true)).resolves.toEqual(new Uint8Array(0));
  });
  it("defaults missing StrF/StmF to no crypt and rejects unsupported crypt filter methods", () => {
    const ctx = PDFContext.create();
    const noFilters = ctx.obj({ Length: 128 }) as unknown as PDFDict;
    const resolved = resolveCryptFilters(ctx, noFilters);
    expect(resolved.str).toEqual({ method: "/None", keyLen: 16 });
    expect(resolved.stm).toEqual({ method: "/None", keyLen: 16 });
    const cfEntry = ctx.obj({ CFM: PDFName.of("AESV2"), Length: 5 });
    const supported = ctx.obj({
      Length: 128,
      StrF: PDFName.of("StdCF"),
      StmF: PDFName.of("StdCF"),
      CF: ctx.obj({ StdCF: cfEntry }),
    }) as unknown as PDFDict;
    expect(resolveCryptFilters(ctx, supported).str).toEqual({ method: "/AESV2", keyLen: 5 });
    for (const method of ["Identity", "None"] as const) {
      const entry = ctx.obj({ CFM: PDFName.of(method), Length: 16 });
      const dict = ctx.obj({
        Length: 128,
        StrF: PDFName.of("StdCF"),
        StmF: PDFName.of("StdCF"),
        CF: ctx.obj({ StdCF: entry }),
      }) as unknown as PDFDict;
      expect(resolveCryptFilters(ctx, dict).str).toEqual({ method: `/${method}`, keyLen: 16 });
      expect(resolveCryptFilters(ctx, dict).stm).toEqual({ method: `/${method}`, keyLen: 16 });
    }
    const identityName = ctx.obj({ Length: 128, StrF: PDFName.of("Identity"), StmF: PDFName.of("Identity") }) as unknown as PDFDict;
    expect(resolveCryptFilters(ctx, identityName).str).toEqual({ method: "/None", keyLen: 16 });
    expect(resolveCryptFilters(ctx, identityName).stm).toEqual({ method: "/None", keyLen: 16 });
    const badEntry = ctx.obj({ CFM: PDFName.of("AESV3"), Length: 32 });
    const unsupported = ctx.obj({
      Length: 256,
      StrF: PDFName.of("StdCF"),
      StmF: PDFName.of("StdCF"),
      CF: ctx.obj({ StdCF: badEntry }),
    }) as unknown as PDFDict;
    expect(() => resolveCryptFilters(ctx, unsupported)).toThrow("Unsupported crypt filter method");
  });
  it("parses a no-crypt object stream without decrypting its bytes", async () => {
    const md5 = (data: Uint8Array): Uint8Array => new Uint8Array(createHash("md5").update(data).digest());
    const pad = new Uint8Array(Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex"));
    const hex = (bytes: Uint8Array): string => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
    const ctx = PDFContext.create();
    const fileId = new Uint8Array(16).fill(3);
    const owner = new Uint8Array(32).fill(1);
    let digest = md5(new Uint8Array([...pad, ...owner, 0xc0, 0xf0, 0xff, 0xff, ...fileId]));
    for (let i = 0; i < 50; i++) digest = md5(digest.subarray(0, 16));
    const fileKey = digest.subarray(0, 16);
    let user = await decryptBytesR4(fileKey, md5(new Uint8Array([...pad, ...fileId])), false);
    for (let round = 1; round <= 19; round++) user = await decryptBytesR4(new Uint8Array(fileKey.map((b) => b ^ round)), user, false);
    const body = "<< /Type /Test /Answer 42 >>";
    const header = "7 0 ";
    const contents = new TextEncoder().encode(`${header}${body}`);
    const stmDict = ctx.obj({ Type: PDFName.of("ObjStm"), N: 1, First: header.length, Length: contents.length }) as unknown as PDFDict;
    const stm = PDFRawStream.of(stmDict, contents);
    const encryptDict = ctx.obj({
      Filter: PDFName.of("Standard"),
      Length: 128,
      O: PDFHexString.of(hex(owner)),
      U: PDFHexString.of(hex(user)),
      P: PDFNumber.of(-3904),
      StrF: PDFName.of("Identity"),
      StmF: PDFName.of("Identity"),
    }) as unknown as PDFDict;
    (ctx as unknown as { trailerInfo: { ID: unknown } }).trailerInfo = { ID: ctx.obj([PDFHexString.of(hex(fileId))]) };
    const decrypted = await decryptStandardR4(
      new Uint8Array([37]),
      ctx,
      encryptDict,
      undefined,
      [{ stm, ref: PDFRef.of(9, 0) }],
      PDFObjectStreamParser.forStream,
    );
    expect(decrypted.length).toBeGreaterThan(37);
    const parsed = ctx.lookup(PDFRef.of(7, 0));
    expect(parsed instanceof PDFDict).toBe(true);
    expect((parsed as PDFDict).lookup(PDFName.of("Answer"))?.toString()).toBe("42");
  });
});
