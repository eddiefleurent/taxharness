import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { mapOk511Fields, OK_511_FIELDS } from "../../src/export/states/ok-sc-wv-field-maps.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { statePdfExportTier, statePdfFormLabel } from "../../src/tax/states/client.js";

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

function makeInput(withheldCents: number, estimatedCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "OK",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 11_000_000,
        box2FedWithheldCents: 1_800_000,
        state: "OK",
        box16StateWagesCents: 11_000_000,
        box17StateWithheldCents: withheldCents,
      },
    ],
    stateEstimatedPaymentsCents: { OK: estimatedCents },
    ...extra,
  };
}

const okW2 = (wagesCents: number, withheldCents: number) => ({
  id: "w1",
  owner: "primary" as const,
  employer: "Synthetic Employer",
  box1WagesCents: wagesCents,
  box2FedWithheldCents: 0,
  state: "OK",
  box16StateWagesCents: wagesCents,
  box17StateWithheldCents: withheldCents,
});
const whole = (cents: number): string => String(Math.round(cents / 100));
const lineOf = (s: ReturnType<typeof stateOf>, n: string): number => s.lines.find((l) => l.line === n)?.amountCents ?? 0;

function stateOf(result: ReturnType<typeof calculateReturn>) {
  return result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0]! : result.state;
}

function stateRow(result: ReturnType<typeof calculateReturn>, code: "OK") {
  return result.stateReturns?.find((s) => s.code === code) ?? stateOf(result);
}

function ostcOf(s: ReturnType<typeof stateOf>): number {
  return "otherStateTaxCreditCents" in s && typeof s.otherStateTaxCreditCents === "number" ? s.otherStateTaxCreditCents : 0;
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

function expectSettlement(mappedText: Record<string, string>, s: ReturnType<typeof stateOf>): void {
  const F = OK_511_FIELDS;
  expect(Number(mappedText[F.totalPayments33]) - Number(mappedText[F.balance20])).toBe(
    Number(mappedText[F.refund38]) - Number(mappedText[F.totalDue42]),
  );
  expect(mappedText[F.refund38]).toBe(whole(s.refundCents));
  expect(mappedText[F.totalDue42]).toBe(whole(s.amountOwedCents));
  expect(mappedText[F.taxableIncome]).toBe(whole(s.taxableIncomeCents));
  expect(Number(mappedText[F.incomeTax14]) - Number(mappedText[F.childCredit15]) - Number(mappedText[F.otherStateCredit16])).toBe(
    Number(mappedText[F.incomeTax18]),
  );
  expect(Number(mappedText[F.deduction]) + Number(mappedText[F.exemptionAmount])).toBe(Number(mappedText[F.totalDeductionsExemptions]));
  expect(mappedText[F.deduction]).toBe(whole(lineOf(s, "3")));
  expect(mappedText[F.exemptionAmount]).toBe(whole(lineOf(s, "4")));
}

const FILER = {
  firstName: "Testa",
  lastName: "Syntheticson",
  ssn: "900-12-3456",
  streetAddress: "100 Example Way",
  apt: "4B",
  city: "Oklahoma City",
  state: "ok",
  zip: "731021234",
};
const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };

describe.skipIf(!hasRealAssets)("official 2025 OK Form 511 AcroForm PDF", () => {
  it("exposes every mapped field on the real 2025 OK packet with the expected widget type", async () => {
    const input = TaxReturnInputSchema.parse(makeInput(450_000, 50_000));
    const result = calculateReturn(input);
    const mapped = mapOk511Fields(input, stateRow(result, "OK"), result);
    const doc = await loadDecrypted("ok_511");
    const fields = doc.getForm().getFields();
    expect(fields.length).toBeGreaterThanOrEqual(250);
    const byName = new Map(fields.map((f) => [f.getName(), f]));
    for (const name of Object.keys(mapped.text)) {
      expect(byName.get(name) instanceof PDFTextField, `ok_511.${name}`).toBe(true);
    }
    for (const name of Object.keys(mapped.checkboxes)) {
      expect(byName.get(name) instanceof PDFCheckBox, `ok_511.${name}`).toBe(true);
    }
    const names = new Set(byName.keys());
    for (const field of Object.values(OK_511_FIELDS)) expect(names.has(field), `ok_511 missing ${field}`).toBe(true);
  });

  it("fills OK Form 511 refund, balance-due, MFJ, MFS, HoH, QSS, and zero-tax cases", async () => {
    const F = OK_511_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput(450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    expect(refundResult.invariants).toEqual([]);
    const rs = stateRow(refundResult, "OK");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapOk511Fields(refundInput, rs, refundResult);
    expect(rm.text[F.federalAgi]).toBe("110000");
    expect(rm.text[F.deduction]).toBe("6350");
    expect(rm.text[F.exemptionAmount]).toBe("1000");
    expect(rm.text[F.exemptionCount]).toBe("1");
    expect(rm.text[F.totalExemptionsCount]).toBe("1");
    expect(rm.text[F.dependentsExemptionsCount]).toBe("0");
    expect(Number(rm.text[F.federalAgi]) - Number(rm.text[F.subtractions])).toBe(Number(rm.text[F.oklahomaAgi]));
    expect(Number(rm.text[F.incomeAfterAdjustments]) - Number(rm.text[F.totalDeductionsExemptions])).toBe(Number(rm.text[F.taxableIncome]));
    expect(rm.checkboxes[F.useTaxCertifyCheckbox]).toBe(false);
    expect(rm.checkboxes["Filing Status"]).toBe("Single");
    expect(rm.warnings.some((w) => w.includes("OK_FILING_STATUS_NOT_SET"))).toBe(false);
    const filled = await fillOfficialIrsForms(refundInput, refundResult, loadRealTemplates());
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "OK")).toMatchObject({ tier: "official", templateKeys: ["ok_511"] });
    const values = await filledTextValues(filled.pdf);
    for (const [name, expected] of Object.entries(rm.text)) expect(values[`ok_511.${name}`], `ok_511.${name}`).toBe(expected);
    expect(rm.text[F.totalPayments33]).toBe(
      whole(sumSafeCents([rs.withholdingCents, rs.localWithholdingCents ?? 0, rs.estimatedPaymentsCents, rs.refundableCreditsCents ?? 0])),
    );
    expect(rm.text[F.balance20]).toBe(whole(rs.totalTaxCents));
    expectSettlement(rm.text, rs);

    const owedInput = TaxReturnInputSchema.parse(makeInput(0, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateRow(owedResult, "OK");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapOk511Fields(owedInput, os, owedResult);
    expect(om.text[F.totalDue42]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund38]).toBe("0");
    expectSettlement(om.text, os);

    const mfjInput = TaxReturnInputSchema.parse(makeInput(450_000, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateRow(mfjResult, "OK");
    const mm = mapOk511Fields(mfjInput, ms, mfjResult);
    expect(mm.text[F.deduction]).toBe("12700");
    expect(mm.text[F.exemptionCount]).toBe("2");
    expect(mm.text[F.exemptionAmount]).toBe(whole(lineOf(ms, "4")));
    expectSettlement(mm.text, ms);

    const mfsInput = TaxReturnInputSchema.parse(makeInput(450_000, 50_000, { filingStatus: "mfs" }));
    const mfsResult = calculateReturn(mfsInput);
    const mfss = stateRow(mfsResult, "OK");
    const mfsm = mapOk511Fields(mfsInput, mfss, mfsResult);
    expect(mfsm.text[F.deduction]).toBe("6350");
    expect(mfsm.text[F.exemptionCount]).toBe("1");
    expectSettlement(mfsm.text, mfss);

    const hohInput = TaxReturnInputSchema.parse(makeInput(450_000, 50_000, { filingStatus: "hoh" }));
    const hohResult = calculateReturn(hohInput);
    const hs = stateRow(hohResult, "OK");
    const hm = mapOk511Fields(hohInput, hs, hohResult);
    expect(hm.text[F.deduction]).toBe("9350");
    expectSettlement(hm.text, hs);

    const qssInput = TaxReturnInputSchema.parse(makeInput(450_000, 50_000, { filingStatus: "mfj", qualifyingSurvivingSpouse: true }));
    const qssResult = calculateReturn(qssInput);
    const qs = stateRow(qssResult, "OK");
    const qm = mapOk511Fields(qssInput, qs, qssResult);
    expect(qm.text[F.deduction]).toBe("12700");
    expectSettlement(qm.text, qs);

    const zeroInput = TaxReturnInputSchema.parse(
      makeInput(50_000, 0, {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 500_000,
            box2FedWithheldCents: 0,
            state: "OK",
            box16StateWagesCents: 500_000,
            box17StateWithheldCents: 50_000,
          },
        ],
      }),
    );
    const zeroResult = calculateReturn(zeroInput);
    const zs = stateRow(zeroResult, "OK");
    expect(zs.taxableIncomeCents).toBe(0);
    expect(zs.totalTaxCents).toBe(0);
    const zm = mapOk511Fields(zeroInput, zs, zeroResult);
    expect(zm.text[F.taxableIncome]).toBe("0");
    expect(zm.text[F.salesTaxRelief25]).toBe(whole(lineOf(zs, "13b")));
    expect(zm.text[F.refund38]).toBe(whole(zs.refundCents));
    expectSettlement(zm.text, zs);
  });

  it("fills OK child/EITC refundable credits and other-state credit with footing preserved", async () => {
    const F = OK_511_FIELDS;
    const creditInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "OK",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 1_800_000,
          box2FedWithheldCents: 100_000,
          state: "OK",
          box16StateWagesCents: 1_800_000,
          box17StateWithheldCents: 120_000,
        },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ age: 5, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    const creditResult = calculateReturn(creditInput);
    expect(creditResult.invariants).toEqual([]);
    const cs = stateRow(creditResult, "OK");
    expect(lineOf(cs, "13")).toBeGreaterThan(0);
    expect(lineOf(cs, "7")).toBeGreaterThan(0);
    const cm = mapOk511Fields(creditInput, cs, creditResult);
    expect(cm.text[F.earnedIncomeCredit28]).toBe(whole(lineOf(cs, "13")));
    expect(cm.text[F.childCredit15]).toBe(whole(lineOf(cs, "7")));
    expect(cm.text[F.salesTaxRelief25]).toBe(whole(lineOf(cs, "13b")));
    expect(cm.text[F.exemptionCount]).toBe("2");
    expect(cm.warnings.some((w) => w.includes("OK_REFUNDABLE_CREDITS_LINES_25_28"))).toBe(true);
    expectSettlement(cm.text, cs);

    const ostcInput = TaxReturnInputSchema.parse(
      makeInput(450_000, 50_000, {
        partYearStates: [
          {
            state: "OK",
            residency: "full_year",
            otherStateCredits: [{ otherState: "CO", doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 200_000 }],
          },
          { state: "CO", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      }),
    );
    const ostcResult = calculateReturn(ostcInput);
    expect(ostcResult.invariants).toEqual([]);
    const orow = stateRow(ostcResult, "OK");
    const ostcCents = ostcOf(orow);
    expect(ostcCents).toBeGreaterThan(0);
    const oMap = mapOk511Fields(ostcInput, orow, ostcResult);
    expect(oMap.text[F.otherStateCredit16]).toBe(whole(ostcCents));
    expect(oMap.warnings.some((w) => w.includes("OK_OTHER_STATE_CREDIT_BUNDLED"))).toBe(true);
    expectSettlement(oMap.text, orow);
    expect(Number(oMap.text[F.incomeTax14]) - Number(oMap.text[F.otherStateCredit16])).toBe(Number(oMap.text[F.incomeTax18]));
    expect(
      planStatePdfExports(ostcInput, ostcResult)
        .find((p) => p.code === "OK")
        ?.specs.map((s) => s.key),
    ).toEqual(["ok_511"]);
  });

  it("uses official Form 511-NR for part-year and nonresident OK filers", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(
        makeInput(450_000, 50_000, {
          partYearStates: [{ state: "OK", residency, apportionmentRatio: 0.49589, stateSourceIncomeCents: 5_000_000 }],
        }),
      );
      const result = calculateReturn(input);
      const plan = planStatePdfExports(input, result).find((p) => p.code === "OK");
      expect(plan?.tier).toBe("official");
      expect(plan?.specs.map((s) => s.key)).toEqual(["ok_511nr"]);
      expect(plan?.acroformUnavailableCode).toBeUndefined();
    }
  });

  it("keeps CT, NM, SC, and WV on worksheet tier because their official 2025 PDFs are not fillable AcroForms", () => {
    for (const key of ["ct_1040", "nm_pit1", "sc_1040", "wv_it140"]) {
      expect<readonly string[]>(OFFICIAL_STATE_FORM_TEMPLATE_KEYS).not.toContain(key);
    }
    for (const state of ["CT", "NM", "SC", "WV"] as const) {
      expect(statePdfExportTier(state)).toBe("worksheet");
      expect(statePdfFormLabel(state)).toBeNull();
      const input = TaxReturnInputSchema.parse({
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
            box17StateWithheldCents: 450_000,
          },
        ],
      });
      const result = calculateReturn(input);
      const plan = planStatePdfExports(input, result).find((p) => p.code === state);
      expect(plan?.tier).toBe("worksheet");
      expect(plan?.specs).toEqual([]);
    }
  });

  it("auto-fills filer identity on the OK template, spouse only when joint", async () => {
    const singleParsed = parseFiler(FILER);
    if (!singleParsed.ok || !singleParsed.filer) throw new Error("filer parse failed");
    const single = await loadDecrypted("ok_511");
    const singleSummary = applyFilerToStateDocument(single, "ok_511", singleParsed.filer, false);
    expect(singleSummary.filledFields).toBeGreaterThan(0);
    expect(fieldText(single, "ok_511", "511 Your First Name")).toContain("Testa");
    expect(fieldText(single, "ok_511", "511 Your Last Name")).toContain("Syntheticson");
    expect(fieldText(single, "ok_511", "511 SSN1").replace(/\D/g, "")).toContain("900");
    expect(fieldText(single, "ok_511", "511a SSN1").replace(/\D/g, "")).toContain("900123456");
    expect(fieldText(single, "ok_511", "511 Address")).toContain("100 Example Way");
    expect(fieldText(single, "ok_511", "511 City")).toContain("Oklahoma City");
    expect(fieldText(single, "ok_511", "511 State")).toBe("OK");
    expect(fieldText(single, "ok_511", "511 ZIP").replace(/\D/g, "")).toContain("731021234");
    expect(fieldText(single, "ok_511", "511 sFirst Name")).not.toContain("Spouse");
    expect(fieldText(single, "ok_511", "511 sSSN1").replace(/\D/g, "")).not.toContain("900987654");

    const jointParsed = parseFiler({ ...FILER, ...SPOUSE });
    if (!jointParsed.ok || !jointParsed.filer) throw new Error("joint filer parse failed");
    const joint = await loadDecrypted("ok_511");
    const jointSummary = applyFilerToStateDocument(joint, "ok_511", jointParsed.filer, true);
    expect(jointSummary.filledFields).toBeGreaterThan(0);
    expect(fieldText(joint, "ok_511", "511 Your First Name")).toContain("Testa");
    expect(fieldText(joint, "ok_511", "511a SSN1").replace(/\D/g, "")).toContain("900123456");
    expect(fieldText(joint, "ok_511", "511 Address")).toContain("100 Example Way");
    expect(fieldText(joint, "ok_511", "511 City")).toContain("Oklahoma City");
    expect(fieldText(joint, "ok_511", "511 State")).toBe("OK");
    expect(fieldText(joint, "ok_511", "511 ZIP").replace(/\D/g, "")).toContain("731021234");
    expect(fieldText(joint, "ok_511", "511 sFirst Name")).toContain("Spouse");
    expect(fieldText(joint, "ok_511", "511 sSSN1").replace(/\D/g, "")).toContain("900987654");
  });

  it("clamps Line 14a/14 to bracket tax when the OK child credit exceeds it", () => {
    const F = OK_511_FIELDS;
    const input = TaxReturnInputSchema.parse(
      makeInput(50_000, 0, {
        w2s: [okW2(1_000_000, 50_000)],
        earnedIncomeCredit: { qualifyingChildrenCount: 2, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [
            { age: 5, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
            { age: 7, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          ],
        },
      }),
    );
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const s = stateRow(result, "OK");
    expect(lineOf(s, "7")).toBeGreaterThan(lineOf(s, "14g"));
    const m = mapOk511Fields(input, s, result);
    expect(m.text[F.taxTable]).toBe("2");
    expect(m.text[F.incomeTax14]).toBe("2");
    expect(m.text[F.childCredit15]).toBe(m.text[F.incomeTax14]);
    expect(m.text[F.incomeTax18]).toBe("0");
    expect(m.warnings.some((w) => w.includes("OK_SCHEDULE_511F_DETAIL_UNMAPPED"))).toBe(true);
    expect(m.warnings.some((w) => w.includes("OK_SCHEDULE_511G_DETAIL_UNMAPPED"))).toBe(true);
    expect(m.warnings.some((w) => w.includes("OK_DEPENDENT_ROWS_UNMAPPED"))).toBe(true);
    expectSettlement(m.text, s);
  });

  it("clamps negative Oklahoma AGI lines to zero when subtractions exceed federal AGI", () => {
    const F = OK_511_FIELDS;
    const input = TaxReturnInputSchema.parse(
      makeInput(0, 0, {
        w2s: [],
        form1099Rs: [
          {
            id: "r1",
            payer: "Synthetic Pension",
            box1GrossDistributionCents: 1_000_000,
            box2aTaxableAmountCents: 1_000_000,
            box7DistributionCode: "7",
            iraSepSimple: false,
            owner: "primary",
          },
        ],
        capitalLots: [
          {
            id: "c1",
            description: "Synthetic Loss",
            proceedsCents: 0,
            costBasisCents: 500_000,
            source: "1099-b",
            broker: "Synthetic",
            term: "short",
            covered: true,
          },
        ],
      }),
    );
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const s = stateRow(result, "OK");
    expect(result.federal.agiCents).toBe(700_000);
    expect(lineOf(s, "2c")).toBe(1_000_000);
    const m = mapOk511Fields(input, s, result);
    expect(m.text[F.subtractions]).toBe("10000");
    expect(m.text[F.afterSubtractions]).toBe("0");
    expect(m.text[F.afterOutOfState]).toBe("0");
    expect(m.text[F.oklahomaAgi]).toBe("0");
    expect(m.text[F.incomeAfterAdjustments]).toBe("0");
    expect(m.text[F.taxableIncome]).toBe("0");
    expect(Math.max(0, Number(m.text[F.incomeAfterAdjustments]) - Number(m.text[F.totalDeductionsExemptions]))).toBe(
      Number(m.text[F.taxableIncome]),
    );
    expectSettlement(m.text, s);
  });

  it("maps the Oklahoma itemized deduction instead of the standard deduction when federal itemized is used", () => {
    const F = OK_511_FIELDS;
    const standardInput = TaxReturnInputSchema.parse(makeInput(450_000, 50_000));
    const standardResult = calculateReturn(standardInput);
    const ss = stateRow(standardResult, "OK");
    expect(mapOk511Fields(standardInput, ss, standardResult).text[F.deduction]).toBe("6350");

    const itemizedInput = TaxReturnInputSchema.parse(
      makeInput(450_000, 50_000, { scheduleA: { charitableCashCents: 2_000_000, mortgageInterestCents: 1_000_000 } }),
    );
    const itemizedResult = calculateReturn(itemizedInput);
    expect(itemizedResult.invariants).toEqual([]);
    expect(itemizedResult.federal.deductionUsed).toBe("itemized");
    expect(itemizedResult.federal.deductionCents).toBe(3_000_000);
    const is = stateRow(itemizedResult, "OK");
    const im = mapOk511Fields(itemizedInput, is, itemizedResult);
    expect(im.text[F.deduction]).toBe("30000");
    expectSettlement(im.text, is);
  });

  it("maps age-65/blind exemption breakdown Exemptions 1-8 and the 65 checkboxes", () => {
    const F = OK_511_FIELDS;
    const singleInput = TaxReturnInputSchema.parse(makeInput(0, 0, { primaryAge: 67, primaryBlind: true, w2s: [okW2(1_400_000, 0)] }));
    const singleResult = calculateReturn(singleInput);
    const ss = stateRow(singleResult, "OK");
    const sm = mapOk511Fields(singleInput, ss, singleResult);
    expect([
      sm.text[F.selfRegularExemption],
      sm.text[F.selfSpecialExemption],
      sm.text[F.selfBlindExemption],
      sm.text[F.selfTotalExemptions],
      sm.text[F.spouseRegularExemption],
      sm.text[F.spouseSpecialExemption],
      sm.text[F.spouseBlindExemption],
      sm.text[F.spouseTotalExemptions],
    ]).toEqual(["1", "1", "1", "3", "0", "0", "0", "0"]);
    expect(sm.text[F.totalExemptionsCount]).toBe("3");
    expect(sm.checkboxes[F.age65PrimaryCheckbox]).toBe(true);
    expect(sm.checkboxes[F.age65SpouseCheckbox]).toBe(false);
    expect(sm.checkboxes["Filing Status"]).toBe("Single");
    expect(sm.warnings.some((w) => w.includes("OK_FILING_STATUS_NOT_SET"))).toBe(false);
    expectSettlement(sm.text, ss);

    const mfjInput = TaxReturnInputSchema.parse(
      makeInput(0, 0, { filingStatus: "mfj", primaryAge: 40, spouseAge: 66, spouseBlind: true, w2s: [okW2(2_000_000, 0)] }),
    );
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateRow(mfjResult, "OK");
    const mm = mapOk511Fields(mfjInput, ms, mfjResult);
    expect([
      mm.text[F.selfRegularExemption],
      mm.text[F.selfSpecialExemption],
      mm.text[F.selfBlindExemption],
      mm.text[F.selfTotalExemptions],
      mm.text[F.spouseRegularExemption],
      mm.text[F.spouseSpecialExemption],
      mm.text[F.spouseBlindExemption],
      mm.text[F.spouseTotalExemptions],
    ]).toEqual(["1", "0", "0", "1", "1", "1", "1", "3"]);
    expect(mm.text[F.totalExemptionsCount]).toBe("4");
    expect(mm.checkboxes[F.age65PrimaryCheckbox]).toBe(false);
    expect(mm.checkboxes[F.age65SpouseCheckbox]).toBe(true);
    expectSettlement(mm.text, ms);
  });

  it("reconciles refundable credits split into applied vs excess across Lines 20 and 33", () => {
    const F = OK_511_FIELDS;
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "OK",
      roundingMode: "wholeDollar",
      w2s: [okW2(1_800_000, 120_000)],
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ age: 5, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const s = stateRow(result, "OK");
    const m = mapOk511Fields(input, s, result);
    const refundableWhole = Number(m.text[F.salesTaxRelief25]) + Number(m.text[F.earnedIncomeCredit28]);
    const excessWhole = Number(whole(s.refundableCreditsCents ?? 0));
    const appliedWhole = Math.max(0, refundableWhole - excessWhole);
    expect(excessWhole).toBeGreaterThan(0);
    expect(appliedWhole).toBeGreaterThan(0);
    expect(Number(m.text[F.balance20])).toBe(Number(whole(s.totalTaxCents)) + appliedWhole);
    expect(Number(m.text[F.totalPayments33])).toBe(Number(whole(s.withholdingCents)) + refundableWhole);
    expect(Number(m.text[F.totalPayments33]) - Number(m.text[F.balance20])).toBe(Number(m.text[F.refund38]) - Number(m.text[F.totalDue42]));
    expect(m.text[F.refund38]).toBe(whole(s.refundCents));
    expect(m.text[F.totalDue42]).toBe(whole(s.amountOwedCents));
    expect(m.warnings.some((w) => w.includes("OK_SCHEDULE_511F_DETAIL_UNMAPPED"))).toBe(true);
    expect(m.warnings.some((w) => w.includes("OK_SCHEDULE_511G_DETAIL_UNMAPPED"))).toBe(true);
    expectSettlement(m.text, s);
  });

  it("warns when more than four dependents are claimed on page 1", () => {
    const F = OK_511_FIELDS;
    const input = TaxReturnInputSchema.parse(
      makeInput(450_000, 50_000, {
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: Array.from({ length: 5 }, () => ({
            age: 5,
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn",
          })),
        },
      }),
    );
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const s = stateRow(result, "OK");
    const m = mapOk511Fields(input, s, result);
    expect(m.text[F.dependentsExemptionsCount]).toBe("5");
    expect(m.text[F.totalExemptionsCount]).toBe("6");
    expect(m.text[F.exemptionAmount]).toBe(whole(lineOf(s, "4")));
    expect(m.warnings.find((w) => w.includes("OK_DEPENDENT_ROWS_UNMAPPED"))).toContain("more than four");
    expectSettlement(m.text, s);
  });
});
