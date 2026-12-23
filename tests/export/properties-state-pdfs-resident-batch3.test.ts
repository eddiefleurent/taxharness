import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { DE_PIT_RES_FIELDS, mapDePitResFields, mapVtIn111Fields, VT_IN111_FIELDS } from "../../src/export/states/de-vt-field-maps.js";
import { MS_80105_FIELDS, mapMs80105Fields } from "../../src/export/states/ms-field-map.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

type SupportedState = "DE" | "VT" | "MS";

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

const whole = (cents: number): string => String(Math.round(cents / 100));
const lineOf = (s: ReturnType<typeof stateOf>, n: string): number => s.lines.find((l) => l.line === n)?.amountCents ?? 0;

function stateOf(result: ReturnType<typeof calculateReturn>) {
  return result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0]! : result.state;
}

function ostcOf(s: ReturnType<typeof stateOf>): number {
  return "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0;
}

function stateRow(result: ReturnType<typeof calculateReturn>, code: SupportedState) {
  return result.stateReturns?.find((s) => s.code === code) ?? stateOf(result);
}

async function filledTextValues(pdf: Uint8Array): Promise<Record<string, string>> {
  const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
  const values: Record<string, string> = {};
  for (const field of doc.getForm().getFields()) if (field instanceof PDFTextField) values[field.getName()] = field.getText() ?? "";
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
  fields: { payments: string; tax: string; taxExpectedCents: number; refund: string; owed: string; taxable: string },
  s: ReturnType<typeof stateOf>,
): void {
  for (const [name, expected] of Object.entries(mappedText)) expect(values[`${key}.${name}`], `${key}.${name}`).toBe(expected);
  expect(mappedText[fields.payments]).toBe(
    whole(sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0])),
  );
  expect(mappedText[fields.tax]).toBe(whole(fields.taxExpectedCents));
  expect(mappedText[fields.refund]).toBe(whole(s.refundCents));
  expect(mappedText[fields.owed]).toBe(whole(s.amountOwedCents));
  expect(mappedText[fields.taxable]).toBe(whole(s.taxableIncomeCents));
  expect(Number(mappedText[fields.payments]) - Number(mappedText[fields.tax])).toBe(
    Number(mappedText[fields.refund]) -
      Number(mappedText[fields.owed]) +
      Number(whole(fields.taxExpectedCents)) -
      Number(mappedText[fields.tax]),
  );
}

const FILER = {
  firstName: "Testa",
  lastName: "Syntheticson",
  ssn: "900-12-3456",
  streetAddress: "100 Example Way",
  apt: "4B",
  city: "Wilmington",
  state: "de",
  zip: "198011234",
};
const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };

const REFUND_WITHHELD: Record<SupportedState, number> = { DE: 650_000, VT: 450_000, MS: 450_000 };
const OWED_WITHHELD: Record<SupportedState, number> = { DE: 100_000, VT: 100_000, MS: 100_000 };

function ostcExtra(state: SupportedState): Partial<TaxReturnInputDraft> {
  return {
    partYearStates: [
      {
        state,
        residency: "full_year",
        otherStateCredits: [{ otherState: "CO", doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 200_000 }],
      },
      { state: "CO", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
    ],
  };
}

describe.skipIf(!hasRealAssets)("official 2025 DE PIT-RES VT IN-111 MS 80-105 AcroForm PDFs", () => {
  it("exposes every mapped field name on the real 2025 PDFs", async () => {
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; fields: readonly string[] }> = [
      { key: "de_pit_res", fields: Object.values(DE_PIT_RES_FIELDS) },
      { key: "vt_in111", fields: Object.values(VT_IN111_FIELDS) },
      { key: "ms_80105", fields: Object.values(MS_80105_FIELDS) },
    ];
    for (const { key, fields } of cases) {
      const doc = await loadDecrypted(key);
      const names = new Set(
        doc
          .getForm()
          .getFields()
          .map((f) => f.getName()),
      );
      expect(names.size).toBeGreaterThanOrEqual(50);
      for (const field of fields) expect(names.has(field), `${key} missing ${field}`).toBe(true);
    }
  });

  it("fills DE Form PIT-RES refund, balance-due, MFJ, and other-state credit cases", async () => {
    const F = DE_PIT_RES_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput("DE", REFUND_WITHHELD.DE, 50_000));
    const refundResult = calculateReturn(refundInput);
    expect(refundResult.invariants).toEqual([]);
    const rs = stateRow(refundResult, "DE");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapDePitResFields(refundInput, rs, refundResult);
    expect(rm.text[F.federalAgi]).toBe("110000");
    expect(rm.text[F.delawareAgi]).toBe(whole(lineOf(rs, "1")));
    expect(rm.text[F.standardOrItemized]).toBe("3250");
    expect(rm.text[F.totalDeductions]).toBe(whole(lineOf(rs, "20")));
    expect(Number(rm.text[F.delawareAgi]) - Number(rm.text[F.totalDeductions])).toBe(Number(rm.text[F.taxableIncome]));
    expect(Number(rm.text[F.personalCreditsExemptions]) + Number(rm.text[F.personalCreditsAge60])).toBe(Number(whole(lineOf(rs, "27"))));
    const eitcApplied = Math.max(0, sumSafeCents([lineOf(rs, "30"), -(rs.refundableCreditsCents ?? 0)]));
    const filled = await fillOfficialIrsForms(refundInput, refundResult, loadRealTemplates());
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "DE")).toMatchObject({ tier: "official", templateKeys: ["de_pit_res"] });
    expectReconciled(
      "de_pit_res",
      rm.text,
      await filledTextValues(filled.pdf),
      {
        payments: F.totalRefundableCredits,
        tax: F.balanceAfterCredits,
        taxExpectedCents: sumSafeCents([rs.totalTaxCents, eitcApplied]),
        refund: F.netRefund,
        owed: F.netBalanceDue,
        taxable: F.taxableIncome,
      },
      rs,
    );
    expect(Number(rm.text[F.totalTax]) - Number(rm.text[F.totalNonrefundableCredits])).toBe(Number(rm.text[F.balanceAfterCredits]));

    const owedInput = TaxReturnInputSchema.parse(makeInput("DE", OWED_WITHHELD.DE, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateRow(owedResult, "DE");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapDePitResFields(owedInput, os, owedResult);
    expect(om.text[F.netBalanceDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.netRefund]).toBe("0");
    expect(om.text[F.totalRefundableCredits]).toBe(whole(sumSafeCents([os.withholdingCents, os.estimatedPaymentsCents])));

    const mfjInput = TaxReturnInputSchema.parse(makeInput("DE", REFUND_WITHHELD.DE, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateRow(mfjResult, "DE");
    const mm = mapDePitResFields(mfjInput, ms, mfjResult);
    expect(mm.text[F.standardOrItemized]).toBe("6500");
    expect(mm.text[F.exemptionCount]).toBe("2");
    expect(mm.text[F.personalCreditsExemptions]).toBe(whole(Math.min(lineOf(ms, "27"), 22_000)));

    const ostcInput = TaxReturnInputSchema.parse(makeInput("DE", REFUND_WITHHELD.DE, 50_000, ostcExtra("DE")));
    const ostcResult = calculateReturn(ostcInput);
    expect(ostcResult.invariants).toEqual([]);
    const orow = stateRow(ostcResult, "DE");
    const ostcCents = ostcOf(orow);
    expect(ostcCents).toBeGreaterThan(0);
    const oMap = mapDePitResFields(ostcInput, orow, ostcResult);
    expect(oMap.text[F.otherStateCredit]).toBe(whole(ostcCents));
    expect(Number(oMap.text[F.totalTax]) - Number(oMap.text[F.totalNonrefundableCredits])).toBe(Number(oMap.text[F.balanceAfterCredits]));
    expect(
      planStatePdfExports(ostcInput, ostcResult)
        .find((p) => p.code === "DE")
        ?.specs.map((s) => s.key),
    ).toEqual(["de_pit_res"]);
  });

  it("fills VT Form IN-111 refund, balance-due, MFJ, and other-state credit cases", async () => {
    const F = VT_IN111_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput("VT", REFUND_WITHHELD.VT, 50_000));
    const refundResult = calculateReturn(refundInput);
    expect(refundResult.invariants).toEqual([]);
    const rs = stateRow(refundResult, "VT");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapVtIn111Fields(refundInput, rs, refundResult);
    expect(rm.text[F.federalAgi]).toBe("110000");
    expect(rm.text[F.vtAgiWithModifications]).toBe(whole(lineOf(rs, "1")));
    expect(rm.text[F.standardDeduction]).toBe("7650");
    expect(rm.text[F.personalExemptionAmount]).toBe("5300");
    expect(rm.text[F.exemptionsTotal]).toBe("1");
    expect(Number(rm.text[F.vtAgiWithModifications]) - Number(rm.text[F.totalExemptionsDeduction])).toBe(Number(rm.text[F.taxableIncome]));
    const filled = await fillStateOnly(refundInput, refundResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "VT")).toMatchObject({ tier: "official", templateKeys: ["vt_in111"] });
    expectReconciled(
      "vt_in111",
      rm.text,
      filled.prefixedText(),
      {
        payments: F.totalPayments,
        tax: F.totalTaxes,
        taxExpectedCents: rs.totalTaxCents,
        refund: F.refund,
        owed: F.amountDue,
        taxable: F.taxableIncome,
      },
      rs,
    );
    expect(Number(rm.text[F.otherStateCredit]) + Number(rm.text[F.vermontCredits])).toBe(Number(rm.text[F.totalCredits]));
    expect(Number(rm.text[F.adjustedTax]) - Number(rm.text[F.totalCredits])).toBe(Number(rm.text[F.taxAfterCredits]));

    const owedInput = TaxReturnInputSchema.parse(makeInput("VT", OWED_WITHHELD.VT, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateRow(owedResult, "VT");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapVtIn111Fields(owedInput, os, owedResult);
    expect(om.text[F.amountDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund]).toBe("0");

    const mfjInput = TaxReturnInputSchema.parse(makeInput("VT", REFUND_WITHHELD.VT, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    const mm = mapVtIn111Fields(mfjInput, stateRow(mfjResult, "VT"), mfjResult);
    expect(mm.text[F.standardDeduction]).toBe("15300");
    expect(mm.text[F.exemptionsSpouse]).toBe("1");
    expect(mm.text[F.exemptionsTotal]).toBe("2");
    expect(mm.text[F.personalExemptionAmount]).toBe("10600");

    const ostcInput = TaxReturnInputSchema.parse(makeInput("VT", REFUND_WITHHELD.VT, 50_000, ostcExtra("VT")));
    const ostcResult = calculateReturn(ostcInput);
    expect(ostcResult.invariants).toEqual([]);
    const orow = stateRow(ostcResult, "VT");
    const ostcCents = ostcOf(orow);
    expect(ostcCents).toBeGreaterThan(0);
    const oMap = mapVtIn111Fields(ostcInput, orow, ostcResult);
    expect(oMap.text[F.otherStateCredit]).toBe(whole(ostcCents));
    expect(Number(oMap.text[F.taxBeforeAdjustment])).toBe(Number(whole(sumSafeCents([orow.totalTaxCents, ostcCents]))));
    expect(Number(oMap.text[F.adjustedTax]) - Number(oMap.text[F.totalCredits])).toBe(Number(oMap.text[F.taxAfterCredits]));
  });

  it("fills MS Form 80-105 refund, balance-due, MFJ, and other-state credit cases", async () => {
    const F = MS_80105_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput("MS", REFUND_WITHHELD.MS, 50_000));
    const refundResult = calculateReturn(refundInput);
    expect(refundResult.invariants).toEqual([]);
    const rs = stateRow(refundResult, "MS");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapMs80105Fields(refundInput, rs, refundResult);
    expect(rm.text[F.msAgiTaxpayer]).toBe(whole(sumSafeCents([rs.taxableIncomeCents, lineOf(rs, "3"), lineOf(rs, "4")])));
    expect(rm.text[F.deductionTaxpayer]).toBe("2300");
    expect(rm.text[F.exemptionsTaxpayer]).toBe("6000");
    expect(Number(rm.text[F.msAgiTaxpayer]) - Number(rm.text[F.deductionTaxpayer]) - Number(rm.text[F.exemptionsTaxpayer])).toBe(
      Number(rm.text[F.taxableTaxpayer]),
    );
    expect(Number(rm.text[F.msAgiPage2Taxpayer]) - Number(rm.text[F.totalAdjustmentsTaxpayer])).toBe(
      Number(rm.text[F.totalIncomeTaxpayer]),
    );
    expect(rm.warnings.some((warning) => warning.includes("MS_PAGE2_BUNDLED"))).toBe(Number(rm.text[F.totalAdjustmentsTaxpayer]) !== 0);
    const filled = await fillStateOnly(refundInput, refundResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "MS")).toMatchObject({ tier: "official", templateKeys: ["ms_80105"] });
    expectReconciled(
      "ms_80105",
      rm.text,
      filled.prefixedText(),
      {
        payments: F.totalPayments,
        tax: F.totalTax,
        taxExpectedCents: rs.totalTaxCents,
        refund: F.refund,
        owed: F.totalDue,
        taxable: F.taxableTaxpayer,
      },
      rs,
    );
    expect(Number(rm.text[F.taxBeforeCredits]) - Number(rm.text[F.otherStateCredit])).toBe(Number(rm.text[F.netIncomeTax]));

    const owedInput = TaxReturnInputSchema.parse(makeInput("MS", OWED_WITHHELD.MS, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateRow(owedResult, "MS");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapMs80105Fields(owedInput, os, owedResult);
    expect(om.text[F.totalDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund]).toBe("0");

    const mfjInput = TaxReturnInputSchema.parse(makeInput("MS", REFUND_WITHHELD.MS, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateRow(mfjResult, "MS");
    const mm = mapMs80105Fields(mfjInput, ms, mfjResult);
    expect(mm.text[F.deductionTaxpayer]).toBe("4600");
    expect(mm.text[F.exemptionsTaxpayer]).toBe(whole(lineOf(ms, "4")));
    expect(mm.text[F.filingStatusExemptionLine11]).toBe(whole(lineOf(ms, "4")));

    const ostcInput = TaxReturnInputSchema.parse(makeInput("MS", REFUND_WITHHELD.MS, 50_000, ostcExtra("MS")));
    const ostcResult = calculateReturn(ostcInput);
    expect(ostcResult.invariants).toEqual([]);
    const orow = stateRow(ostcResult, "MS");
    const ostcCents = ostcOf(orow);
    expect(ostcCents).toBeGreaterThan(0);
    const oMap = mapMs80105Fields(ostcInput, orow, ostcResult);
    expect(oMap.text[F.otherStateCredit]).toBe(whole(ostcCents));
    expect(Number(oMap.text[F.taxBeforeCredits]) - Number(oMap.text[F.otherStateCredit])).toBe(Number(oMap.text[F.netIncomeTax]));
  });

  it("uses official PY/NR templates for DE, VT, and MS", () => {
    const expected: Record<"DE" | "VT" | "MS", readonly string[]> = { DE: ["de_200_02"], VT: ["vt_in111", "vt_in113"], MS: ["ms_80205"] };
    for (const state of ["DE", "VT", "MS"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const input = TaxReturnInputSchema.parse(
          makeInput(state, REFUND_WITHHELD[state], 50_000, {
            partYearStates: [{ state, residency, apportionmentRatio: 0.49589, stateSourceIncomeCents: 5_000_000 }],
          }),
        );
        const result = calculateReturn(input);
        const plan = planStatePdfExports(input, result).find((p) => p.code === state);
        expect(plan?.tier).toBe("official");
        expect(plan?.specs.map((s) => s.key)).toEqual(expected[state]);
        expect(plan?.acroformUnavailableCode).toBeUndefined();
      }
    }
  });

  it("auto-fills filer identity on every new template, spouse only when joint", async () => {
    const cases: ReadonlyArray<{
      key: OfficialStateTemplateKey;
      primaryName: string;
      primarySsn: string;
      spouseName?: string;
      spouseSsn: string;
    }> = [
      {
        key: "de_pit_res",
        primaryName: "firstName",
        primarySsn: "taxPayerID",
        spouseName: "spouseFirstName",
        spouseSsn: "spouseTaxpayerID",
      },
      { key: "vt_in111", primaryName: "TPFirstName", primarySsn: "TPSSN", spouseName: "SpFirstName", spouseSsn: "SpSSN" },
      { key: "ms_80105", primaryName: "Taxpayer First Name", primarySsn: "SSN", spouseName: "Spouse First Name", spouseSsn: "Spouse SSN" },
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
  });
});

describe("batch3 P1/P2 regressions", () => {
  it("VT IN-111 reconciles the self-employed child care contribution (Line 20 + Line 21 = Line 23)", () => {
    const F = VT_IN111_FIELDS;
    const input = TaxReturnInputSchema.parse(
      makeInput("VT", REFUND_WITHHELD.VT, 50_000, { scheduleCNetProfitCents: 5_000_000, scheduleCOwner: "primary" }),
    );
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const rs = stateRow(result, "VT");
    expect(lineOf(rs, "21")).toBeGreaterThan(0);
    const m = mapVtIn111Fields(input, rs, result);
    expect(Number(m.text[F.childCareContributions])).toBe(Number(whole(lineOf(rs, "21"))));
    expect(Number(m.text[F.adjustedTax]) - Number(m.text[F.totalCredits])).toBe(Number(m.text[F.taxAfterCredits]));
    expect(Number(m.text[F.taxAfterCredits]) + Number(m.text[F.childCareContributions])).toBe(Number(m.text[F.totalTaxes]));
    expect(m.text[F.totalTaxes]).toBe(whole(rs.totalTaxCents));
    expect(Number(m.text[F.taxBeforeAdjustment])).toBe(Number(m.text[F.adjustedTax]));
  });

  it("VT IN-111 bundles the Vermont child tax credit with a VT_CREDITS_BUNDLED warning", () => {
    const baseInput = TaxReturnInputSchema.parse(makeInput("VT", REFUND_WITHHELD.VT, 50_000));
    const baseResult = calculateReturn(baseInput);
    expect(mapVtIn111Fields(baseInput, stateRow(baseResult, "VT"), baseResult).warnings.some((w) => w.includes("VT_CREDITS_BUNDLED"))).toBe(
      false,
    );
    const input = TaxReturnInputSchema.parse(
      makeInput("VT", REFUND_WITHHELD.VT, 50_000, {
        federalDependentCredits: {
          dependents: [{ age: 5, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          primaryTin: "work_ssn",
        },
      }),
    );
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.earnedIncomeCreditCents ?? 0).toBe(0);
    expect(result.federal.childAndDependentCareCreditCents ?? 0).toBe(0);
    const m = mapVtIn111Fields(input, stateRow(result, "VT"), result);
    expect(m.warnings.some((w) => w.includes("VT_CREDITS_BUNDLED"))).toBe(true);
  });

  it("MS 80-105 gives each blind taxpayer/spouse the $1,500 exemption and Line 10 = Line 9 x $1,500", () => {
    const F = MS_80105_FIELDS;
    const cases: Array<[Partial<TaxReturnInputDraft>, string, string, string]> = [
      [{ filingStatus: "mfj", primaryBlind: true, spouseBlind: true }, "2", "3000", "15000"],
      [{ primaryBlind: true }, "1", "1500", "7500"],
    ];
    for (const [extra, line9, line10, line12] of cases) {
      const input = TaxReturnInputSchema.parse(makeInput("MS", REFUND_WITHHELD.MS, 50_000, extra));
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      const rs = stateRow(result, "MS");
      const m = mapMs80105Fields(input, rs, result);
      expect(m.checkboxes[F.taxpayerBlindCheckbox]).toBe(true);
      expect(m.text[F.dependentsPlusBoxesLine9]).toBe(line9);
      expect(m.text[F.dependentBonusLine10]).toBe(line10);
      expect(Number(m.text[F.dependentBonusLine10])).toBe(1500 * Number(m.text[F.dependentsPlusBoxesLine9]));
      expect(m.text[F.totalExemptionsLine12]).toBe(line12);
      expect(m.text[F.totalExemptionsLine12]).toBe(whole(lineOf(rs, "4")));
      expect(Number(m.text[F.filingStatusExemptionLine11]) + Number(m.text[F.dependentBonusLine10])).toBe(
        Number(m.text[F.totalExemptionsLine12]),
      );
    }
  });

  it("MS 80-105 does not inflate AGI to deduction plus exemption when taxable income is zero", () => {
    const F = MS_80105_FIELDS;
    const input = TaxReturnInputSchema.parse(
      makeInput("MS", 0, 50_000, {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 500_000,
            box2FedWithheldCents: 0,
            state: "MS",
            box16StateWagesCents: 500_000,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    const result = calculateReturn(input);
    const rs = stateRow(result, "MS");
    expect(rs.taxableIncomeCents).toBe(0);
    const m = mapMs80105Fields(input, rs, result);
    expect(m.text[F.msAgiTaxpayer]).toBe("5000");
    expect(m.text[F.msAgiTaxpayer]).not.toBe("8300");
    expect(m.text[F.msAgiPage2Taxpayer]).toBe(m.text[F.msAgiTaxpayer]);
    expect(Number(m.text[F.totalIncomeTaxpayer]) - Number(m.text[F.totalAdjustmentsTaxpayer])).toBe(Number(m.text[F.msAgiPage2Taxpayer]));
  });

  it("DE PIT-RES models the blind additional standard deduction with no stale not-modelled warning", () => {
    const input = TaxReturnInputSchema.parse(makeInput("DE", REFUND_WITHHELD.DE, 50_000, { primaryBlind: true }));
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const m = mapDePitResFields(input, stateRow(result, "DE"), result);
    expect(m.warnings.some((w) => w.includes("DE_BLIND_STANDARD_DEDUCTION_NOT_MODELLED"))).toBe(false);
    const plain = TaxReturnInputSchema.parse(makeInput("DE", REFUND_WITHHELD.DE, 50_000));
    const plainResult = calculateReturn(plain);
    expect(mapDePitResFields(plain, stateRow(plainResult, "DE"), plainResult).warnings.some((w) => w.includes("DE_BLIND"))).toBe(false);
    const blindState = stateRow(result, "DE");
    const plainState = stateRow(plainResult, "DE");
    expect(blindState.taxableIncomeCents).toBe(plainState.taxableIncomeCents - 250_000);
  });
});
