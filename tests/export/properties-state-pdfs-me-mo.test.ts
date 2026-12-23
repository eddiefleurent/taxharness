import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDict, PDFDocument, PDFHexString, PDFName, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { decryptPdfIfEncrypted, decryptStringsInObject } from "../../src/export/pdf/pdf-decrypt.js";
import { ME_1040ME_FIELDS, mapMe1040meFields } from "../../src/export/states/me-mo-field-maps.js";
import { MO_MO1040_FIELDS, mapMoMo1040Fields } from "../../src/export/states/mo-field-map.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

type SupportedState = "ME" | "MO";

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

function moWageInput(wagesCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return makeInput("MO", 0, 0, {
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        state: "MO",
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 0,
      },
    ],
    ...extra,
  });
}

const whole = (cents: number): string => String(Math.round(cents / 100));
const num = (text: Record<string, string>, field: string): number => Number(text[field] ?? "0");

function stateRow(result: ReturnType<typeof calculateReturn>, code: SupportedState) {
  return result.stateReturns?.find((s) => s.code === code) ?? result.state;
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

function expectMappedValuesVisible(key: string, mappedText: Record<string, string>, values: Record<string, string>): void {
  for (const [name, expected] of Object.entries(mappedText)) expect(values[`${key}.${name}`], `${key}.${name}`).toBe(expected);
}

const FILER = {
  firstName: "Testa",
  lastName: "Syntheticson",
  ssn: "900-12-3456",
  streetAddress: "100 Example Way",
  apt: "4B",
  city: "Augusta",
  state: "me",
  zip: "043301234",
};
const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };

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

function creditExtra(state: SupportedState, withheldCents: number): Partial<TaxReturnInputDraft> {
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
        box1WagesCents: 1_800_000,
        box2FedWithheldCents: 100_000,
        state,
        box16StateWagesCents: 1_800_000,
        box17StateWithheldCents: withheldCents,
      },
    ],
    dependentCareExpensesCents: 1_000_000,
    dependentCareQualifyingPersons: 1,
    earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [{ age: 5, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
    },
  };
}

describe.skipIf(!hasRealAssets)("official 2025 ME 1040ME and MO MO-1040 AcroForm PDFs", () => {
  it("exposes every mapped field on the real 2025 PDFs with the expected widget type", async () => {
    const meInput = TaxReturnInputSchema.parse(makeInput("ME", 450_000, 50_000));
    const meResult = calculateReturn(meInput);
    const meMapped = mapMe1040meFields(meInput, stateRow(meResult, "ME"), meResult);
    const moInput = TaxReturnInputSchema.parse(makeInput("MO", 450_000, 50_000));
    const moResult = calculateReturn(moInput);
    const moMapped = mapMoMo1040Fields(moInput, stateRow(moResult, "MO"), moResult);
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; mapped: ReturnType<typeof mapMe1040meFields>; fields: object }> = [
      { key: "me_1040me", mapped: meMapped, fields: ME_1040ME_FIELDS },
      { key: "mo_1040", mapped: moMapped, fields: MO_MO1040_FIELDS },
    ];
    for (const { key, mapped, fields } of cases) {
      const doc = await loadDecrypted(key);
      const byName = new Map(
        doc
          .getForm()
          .getFields()
          .map((f) => [f.getName(), f]),
      );
      expect(byName.size).toBeGreaterThanOrEqual(50);
      for (const name of Object.keys(mapped.text)) expect(byName.get(name) instanceof PDFTextField, `${key}.${name}`).toBe(true);
      for (const name of Object.keys(mapped.checkboxes)) expect(byName.get(name) instanceof PDFCheckBox, `${key}.${name}`).toBe(true);
      for (const name of Object.values(fields)) expect(byName.has(name), `${key} missing ${name}`).toBe(true);
    }
  });

  it("fills ME Form 1040ME refund, balance-due, MFJ, MFS, HoH, QSS, zero-tax, credits, and other-state credit cases", async () => {
    const F = ME_1040ME_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput("ME", 450_000, 50_000, { filingStatus: "mfj" }));
    const refundResult = calculateReturn(refundInput);
    expect(refundResult.invariants).toEqual([]);
    const rs = stateRow(refundResult, "ME");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapMe1040meFields(refundInput, rs, refundResult);
    expect(rm.text[F.federalAgi]).toBe("110000");
    expect(Number(rm.text[F.federalAgi]) + Number(rm.text[F.additions]) - Number(rm.text[F.subtractions])).toBe(
      Number(rm.text[F.maineAgi]),
    );
    expect(Number(rm.text[F.maineAgi]) - Number(rm.text[F.deduction]) - Number(rm.text[F.exemption])).toBe(
      Number(rm.text[F.taxableIncome]),
    );
    expect(Number(rm.text[F.incomeTax]) + Number(rm.text[F.recapture]) - Number(rm.text[F.nonresidentCredit])).toBe(
      Number(rm.text[F.totalTax]),
    );
    expect(Number(rm.text[F.totalTax]) - Number(rm.text[F.taxCredits])).toBe(Number(rm.text[F.netTax]));
    expect(
      num(rm.text, F.withholding) +
        num(rm.text, F.estimatedPayments) +
        num(rm.text, F.refundableCredits) +
        num(rm.text, F.propertyTaxFairnessCredit) +
        num(rm.text, F.salesTaxFairnessCredit),
    ).toBe(num(rm.text, F.totalPayments));
    expect(num(rm.text, F.totalPayments) - num(rm.text, F.netTax)).toBe(num(rm.text, F.refund) - num(rm.text, F.amountDue));
    expect(num(rm.text, F.line27) - num(rm.text, F.netTax)).toBe(num(rm.text, F.overpaid) - num(rm.text, F.underpaid));
    expect(rm.text[F.refund]).toBe(whole(rs.refundCents));
    expect(rm.text[F.amountDue]).toBe(whole(rs.amountOwedCents));
    expect(rm.text[F.taxableIncome]).toBe(whole(rs.taxableIncomeCents));
    expect(rm.radios).toEqual({ radStatus: "Married filing jointly", "Residency status": "Resident", "Type of filing": "Standard" });
    expect(rm.warnings.some((w) => w.includes("ME_FILING_STATUS_RADIO_NOT_SET"))).toBe(false);
    const filled = await fillOfficialIrsForms(refundInput, refundResult, loadRealTemplates());
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "ME")).toMatchObject({ tier: "official", templateKeys: ["me_1040me"] });
    expectMappedValuesVisible("me_1040me", rm.text, await filledTextValues(filled.pdf));

    const owedInput = TaxReturnInputSchema.parse(makeInput("ME", 0, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateRow(owedResult, "ME");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapMe1040meFields(owedInput, os, owedResult);
    expect(om.text[F.amountDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund]).toBe("0");
    expect(num(om.text, F.totalPayments)).toBe(0);

    for (const status of ["single", "mfs", "hoh"] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("ME", 450_000, 50_000, { filingStatus: status }));
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      const row = stateRow(result, "ME");
      const mapped = mapMe1040meFields(input, row, result);
      expect(num(mapped.text, F.totalPayments) - num(mapped.text, F.netTax)).toBe(
        num(mapped.text, F.refund) - num(mapped.text, F.amountDue),
      );
      expect(mapped.text[F.taxableIncome]).toBe(whole(row.taxableIncomeCents));
    }

    const qssInput = TaxReturnInputSchema.parse(makeInput("ME", 450_000, 50_000, { filingStatus: "mfj", qualifyingSurvivingSpouse: true }));
    const qssResult = calculateReturn(qssInput);
    const qs = stateRow(qssResult, "ME");
    const qm = mapMe1040meFields(qssInput, qs, qssResult);
    expect(qm.text[F.exemptionCount]).toBe("1");
    expect(qm.text[F.refund]).toBe(whole(qs.refundCents));

    const singleDepInput = TaxReturnInputSchema.parse(
      makeInput("ME", 450_000, 50_000, {
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ age: 9, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        },
      }),
    );
    const singleDepResult = calculateReturn(singleDepInput);
    expect(singleDepResult.invariants).toEqual([]);
    const sdm = mapMe1040meFields(singleDepInput, stateRow(singleDepResult, "ME"), singleDepResult);
    expect(sdm.text[F.exemptionCount]).toBe("1");
    expect(sdm.text[F.dependentsCount]).toBe("1");

    const zeroInput = TaxReturnInputSchema.parse(creditExtra("ME", 50_000));
    const zeroResult = calculateReturn(zeroInput);
    expect(zeroResult.invariants).toEqual([]);
    const zs = stateRow(zeroResult, "ME");
    expect(zs.taxableIncomeCents).toBe(0);
    const zm = mapMe1040meFields(zeroInput, zs, zeroResult);
    expect(zm.text[F.taxableIncome]).toBe("0");
    expect(num(zm.text, F.totalPayments) - num(zm.text, F.netTax)).toBe(num(zm.text, F.refund) - num(zm.text, F.amountDue));
    expect(zm.warnings.some((w) => w.includes("ME_CREDITS_BUNDLED"))).toBe(true);

    const ostcInput = TaxReturnInputSchema.parse(makeInput("ME", 450_000, 50_000, ostcExtra("ME")));
    const ostcResult = calculateReturn(ostcInput);
    expect(ostcResult.invariants).toEqual([]);
    const orow = stateRow(ostcResult, "ME");
    const oMap = mapMe1040meFields(ostcInput, orow, ostcResult);
    expect(num(oMap.text, F.totalTax) - num(oMap.text, F.taxCredits)).toBe(num(oMap.text, F.netTax));
    expect(num(oMap.text, F.totalPayments) - num(oMap.text, F.netTax)).toBe(num(oMap.text, F.refund) - num(oMap.text, F.amountDue));
    expect(
      planStatePdfExports(ostcInput, ostcResult)
        .find((p) => p.code === "ME")
        ?.specs.map((s) => s.key),
    ).toEqual(["me_1040me"]);
  });

  it("fills MO Form MO-1040 refund, balance-due, MFJ, MFS, HoH, QSS, zero-tax, credits, and other-state credit cases", async () => {
    const F = MO_MO1040_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput("MO", 450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    expect(refundResult.invariants).toEqual([]);
    const rs = stateRow(refundResult, "MO");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapMoMo1040Fields(refundInput, rs, refundResult);
    expect(rm.text[F.federalAgiY]).toBe("110000");
    expect(num(rm.text, F.federalAgiY) + num(rm.text, F.additionsY) - num(rm.text, F.subtractionsY)).toBe(num(rm.text, F.moAgiY));
    expect(num(rm.text, F.moAgiY) + num(rm.text, F.moAgiS)).toBe(num(rm.text, F.moAgiTotal));
    expect(
      num(rm.text, F.pensionSsExemption) +
        num(rm.text, F.fedTaxDeduction) +
        num(rm.text, F.standardOrItemized) +
        num(rm.text, F.hohQssExemption),
    ).toBe(num(rm.text, F.totalDeductions));
    expect(num(rm.text, F.moAgiTotal) - num(rm.text, F.totalDeductions)).toBe(num(rm.text, F.subtotal));
    expect(
      num(rm.text, F.allocatedY) + num(rm.text, F.allocatedS) - num(rm.text, F.zoneModificationY) - num(rm.text, F.zoneModificationS),
    ).toBe(num(rm.text, F.taxableY) + num(rm.text, F.taxableS));
    expect(num(rm.text, F.taxY) + num(rm.text, F.taxS) - num(rm.text, F.residentCreditY) - num(rm.text, F.residentCreditS)).toBe(
      num(rm.text, F.balanceY) + num(rm.text, F.balanceS),
    );
    expect(num(rm.text, F.totalPayments) - num(rm.text, F.totalTax)).toBe(num(rm.text, F.refund) - num(rm.text, F.amountDue));
    expect(num(rm.text, F.totalTax) - num(rm.text, F.workingFamilyCredit)).toBe(Number(whole(rs.totalTaxCents)));
    expect(rm.text[F.refund]).toBe(whole(rs.refundCents));
    expect(rm.text[F.moPctY]).toBe("100");
    expect(rm.text[F.moPctS]).toBe("100");
    expect(rm.checkboxes[F.singleCheckbox]).toBe(true);
    const filled = await fillStateOnly(refundInput, refundResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "MO")).toMatchObject({ tier: "official", templateKeys: ["mo_1040"] });
    expectMappedValuesVisible("mo_1040", rm.text, filled.prefixedText());

    const owedInput = TaxReturnInputSchema.parse(makeInput("MO", 0, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateRow(owedResult, "MO");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapMoMo1040Fields(owedInput, os, owedResult);
    expect(om.text[F.amountDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund]).toBe("0");

    for (const [status, extra] of [
      ["mfj", {}],
      ["mfs", {}],
      ["hoh", {}],
      ["mfj", { qualifyingSurvivingSpouse: true }],
    ] as const) {
      const input = TaxReturnInputSchema.parse(makeInput("MO", 450_000, 50_000, { filingStatus: status, ...extra }));
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      const row = stateRow(result, "MO");
      const mapped = mapMoMo1040Fields(input, row, result);
      expect(mapped.text[F.taxableY]).toBe(whole(row.taxableIncomeCents));
      expect(num(mapped.text, F.subtotal) - num(mapped.text, F.zoneModificationY)).toBe(num(mapped.text, F.taxableY));
      expect(num(mapped.text, F.totalPayments) - num(mapped.text, F.totalTax)).toBe(
        num(mapped.text, F.refund) - num(mapped.text, F.amountDue),
      );
    }
    const mfjInput = TaxReturnInputSchema.parse(makeInput("MO", 450_000, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    expect(mapMoMo1040Fields(mfjInput, stateRow(mfjResult, "MO"), mfjResult).checkboxes[F.marriedCombinedCheckbox]).toBe(true);
    const hohInput = TaxReturnInputSchema.parse(makeInput("MO", 450_000, 50_000, { filingStatus: "hoh" }));
    const hohResult = calculateReturn(hohInput);
    const hm = mapMoMo1040Fields(hohInput, stateRow(hohResult, "MO"), hohResult);
    expect(hm.checkboxes[F.headCheckbox]).toBe(true);
    expect(hm.text[F.hohQssExemption]).toBe("1400");

    const creditInput = TaxReturnInputSchema.parse(creditExtra("MO", 120_000));
    const creditResult = calculateReturn(creditInput);
    expect(creditResult.invariants).toEqual([]);
    const cs = stateRow(creditResult, "MO");
    const cm = mapMoMo1040Fields(creditInput, cs, creditResult);
    expect(num(cm.text, F.totalTax) - num(cm.text, F.workingFamilyCredit)).toBe(Number(whole(cs.totalTaxCents)));
    expect(num(cm.text, F.totalPayments) - num(cm.text, F.totalTax)).toBe(num(cm.text, F.refund) - num(cm.text, F.amountDue));
    if (num(cm.text, F.workingFamilyCredit) > 0) expect(cm.warnings.some((w) => w.includes("MO_WFTC_IN_PAYMENTS"))).toBe(true);

    const ostcInput = TaxReturnInputSchema.parse(makeInput("MO", 450_000, 50_000, ostcExtra("MO")));
    const ostcResult = calculateReturn(ostcInput);
    expect(ostcResult.invariants).toEqual([]);
    const orow = stateRow(ostcResult, "MO");
    const oMap = mapMoMo1040Fields(ostcInput, orow, ostcResult);
    expect(num(oMap.text, F.taxY) - num(oMap.text, F.residentCreditY)).toBe(num(oMap.text, F.balanceY));
    expect(num(oMap.text, F.totalTax) - num(oMap.text, F.workingFamilyCredit)).toBe(Number(whole(orow.totalTaxCents)));
    expect(
      planStatePdfExports(ostcInput, ostcResult)
        .find((p) => p.code === "MO")
        ?.specs.map((s) => s.key),
    ).toEqual(["mo_1040"]);
  }, 20_000);

  it("uses official 1040ME + Schedule NR for PY/NR ME and MO-1040 + MO-NRI for PY/NR MO", () => {
    for (const state of ["ME", "MO"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const input = TaxReturnInputSchema.parse(
          makeInput(state, 450_000, 50_000, {
            partYearStates: [{ state, residency, apportionmentRatio: 0.49589, stateSourceIncomeCents: 5_000_000 }],
          }),
        );
        const result = calculateReturn(input);
        const plan = planStatePdfExports(input, result).find((p) => p.code === state);
        expect(plan?.tier).toBe("official");
        expect(plan?.specs.map((s) => s.key)).toEqual(state === "MO" ? ["mo_1040", "mo_nri"] : ["me_1040me", "me_1040me_nr"]);
        expect(plan?.acroformUnavailableCode).toBeUndefined();
      }
    }
  });

  it("auto-fills filer identity on both templates, spouse only when joint", async () => {
    const cases: ReadonlyArray<{
      key: OfficialStateTemplateKey;
      primaryName: string;
      primarySsn: string;
      spouseName?: string;
      spouseSsn: string;
    }> = [
      {
        key: "me_1040me",
        primaryName: "Form 1040ME Your First Name",
        primarySsn: "Form 1040ME Your social security number",
        spouseName: "Form 1040ME Spouse's first name",
        spouseSsn: "Form 1040ME Spouse's social security number",
      },
      { key: "mo_1040", primaryName: "firstname-1", primarySsn: "SSN-1", spouseName: "firstname-2", spouseSsn: "SSN-2" },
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
  }, 20_000);

  it("clamps MO subtotal, allocation, and taxable income to zero for low-income filers", () => {
    const F = MO_MO1040_FIELDS;
    for (const extra of [{}, { filingStatus: "hoh" as const }]) {
      const input = TaxReturnInputSchema.parse(moWageInput(1_000_000, extra));
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      const row = stateRow(result, "MO");
      expect(row.taxableIncomeCents).toBe(0);
      const mapped = mapMoMo1040Fields(input, row, result);
      expect(mapped.text[F.subtotal]).toBe("0");
      expect(mapped.text[F.allocatedY]).toBe("0");
      expect(mapped.text[F.taxableY]).toBe("0");
    }
  });

  it("reconciles MO Lines 9-13 from the eligible federal income tax base when SE tax is present", () => {
    const F = MO_MO1040_FIELDS;
    const input = TaxReturnInputSchema.parse(moWageInput(0, { w2s: [], scheduleCNetProfitCents: 8_000_000, scheduleCOwner: "primary" }));
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.seTaxCents).toBeGreaterThan(0);
    const mapped = mapMoMo1040Fields(input, stateRow(result, "MO"), result);
    const line11 = num(mapped.text, F.fedTotalTax);
    const pct = num(mapped.text, F.fedTaxPct);
    expect(num(mapped.text, F.fedTaxFromReturn) + num(mapped.text, F.fedOtherTax)).toBe(line11);
    expect(num(mapped.text, F.fedTaxDeduction)).toBe(Math.min(5_000, Math.round((line11 * pct) / 100)));
    expect(line11).toBeLessThan(result.federal.totalTaxCents / 100);
  });

  it("sets MO Line 12 percentage from Line 6 AGI, crossing every boundary with pension or Social Security exemptions", () => {
    const F = MO_MO1040_FIELDS;
    const expectedPct = (line6: number): number =>
      line6 < 25_001 ? 35 : line6 <= 50_000 ? 25 : line6 <= 100_000 ? 15 : line6 <= 125_000 ? 5 : 0;
    const cases: ReadonlyArray<Partial<TaxReturnInputDraft>> = [
      {
        primaryAge: 65,
        form1099Rs: [
          {
            id: "p1",
            owner: "primary",
            payer: "Synthetic Pension",
            box1GrossDistributionCents: 1_000_000,
            box2aTaxableAmountCents: 1_000_000,
          },
        ],
      },
      { primaryAge: 65, ssa1099s: [{ box5NetBenefitsCents: 2_400_000, box6FederalTaxWithheldCents: 0, recipient: "primary" }] },
      { primaryAge: 65, ssa1099s: [{ box5NetBenefitsCents: 3_600_000, box6FederalTaxWithheldCents: 0, recipient: "primary" }] },
      { primaryAge: 65, ssa1099s: [{ box5NetBenefitsCents: 3_600_000, box6FederalTaxWithheldCents: 0, recipient: "primary" }] },
    ];
    const wageCases = [1_800_000, 3_500_000, 8_000_000, 10_000_000];
    cases.forEach((extra, idx) => {
      const input = TaxReturnInputSchema.parse(moWageInput(wageCases[idx]!, extra));
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      const mapped = mapMoMo1040Fields(input, stateRow(result, "MO"), result);
      const line6 = num(mapped.text, F.moAgiTotal);
      const pct = expectedPct(line6);
      expect(num(mapped.text, F.pensionSsExemption), `case ${idx} line 8`).toBeGreaterThan(0);
      expect(mapped.text[F.fedTaxPct], `case ${idx} pct at line6=${line6}`).toBe(String(pct));
      expect(num(mapped.text, F.fedTaxDeduction)).toBe(Math.min(5_000, Math.round((num(mapped.text, F.fedTotalTax) * pct) / 100)));
    });
  });

  it("preserves spec-unencrypted Perms contents in mo_1040.pdf but fails loudly on corrupted encrypted strings", async () => {
    const doc = await loadDecrypted("mo_1040");
    const perms = doc.catalog.lookup(PDFName.of("Perms"));
    const ur3 = perms instanceof PDFDict ? perms.lookup(PDFName.of("UR3")) : undefined;
    const contents = ur3 instanceof PDFDict ? ur3.lookup(PDFName.of("Contents")) : undefined;
    expect(String(contents).startsWith("<3082268e")).toBe(true);
    expect(String(contents).length).toBeGreaterThan(10_000);

    const corruptDoc = await PDFDocument.create();
    const bad = PDFDict.withContext(corruptDoc.context);
    bad.set(PDFName.of("Bad"), PDFHexString.of("00".repeat(32)));
    await expect(decryptStringsInObject(bad, new Uint8Array(32))).rejects.toThrow();

    const holder = PDFDict.withContext(corruptDoc.context);
    const ur3Dict = PDFDict.withContext(corruptDoc.context);
    ur3Dict.set(PDFName.of("Contents"), PDFHexString.of("00".repeat(32)));
    holder.set(PDFName.of("Perms"), ur3Dict);
    await decryptStringsInObject(holder, new Uint8Array(32));
    expect(String(ur3Dict.lookup(PDFName.of("Contents")))).toBe(`<${"00".repeat(32)}>`);
  }, 20_000);

  it("filled MO-1040 PDF has no calculation order, no AA/C actions on mapped fields, and writable mapped fields", async () => {
    const input = TaxReturnInputSchema.parse(makeInput("MO", 450_000, 50_000));
    const result = calculateReturn(input);
    const filled = await fillOfficialIrsForms(input, result, loadRealTemplates());
    const doc = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
    const acro = doc.catalog.lookup(PDFName.of("AcroForm"));
    expect(acro instanceof PDFDict && acro.has(PDFName.of("CO"))).toBe(false);
    const mapped = mapMoMo1040Fields(input, stateRow(result, "MO"), result);
    for (const name of [...Object.keys(mapped.text), ...Object.keys(mapped.checkboxes)]) {
      const field = doc.getForm().getFieldMaybe(`mo_1040.${name}`);
      if (!field) throw new Error(`mo_1040.${name} missing from filled PDF`);
      expect(field.isReadOnly(), name).toBe(false);
      const aa = field.acroField.dict.lookup(PDFName.of("AA"));
      expect(aa instanceof PDFDict && aa.has(PDFName.of("C")), name).toBe(false);
    }
  }, 20_000);
});
