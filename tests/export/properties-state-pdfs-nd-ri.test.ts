import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { mapNdNd1Fields, mapRiRi1040Fields, ND_ND1_FIELDS, RI_RI1040_FIELDS } from "../../src/export/states/nd-ri-field-maps.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

type SupportedState = "ND" | "RI";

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
  fields: { payments: string; tax: string; refund: string; owed: string; taxable: string },
  s: ReturnType<typeof stateOf>,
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
  city: "Fargo",
  state: "nd",
  zip: "581021234",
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

describe.skipIf(!hasRealAssets)("official 2025 ND ND-1 and RI RI-1040 AcroForm PDFs", () => {
  it("exposes every mapped field on the real 2025 PDFs with the expected widget type", async () => {
    const ndInput = TaxReturnInputSchema.parse(makeInput("ND", 450_000, 50_000));
    const ndResult = calculateReturn(ndInput);
    const ndMapped = mapNdNd1Fields(ndInput, stateRow(ndResult, "ND"), ndResult);
    const riInput = TaxReturnInputSchema.parse(makeInput("RI", 450_000, 50_000));
    const riResult = calculateReturn(riInput);
    const riMapped = mapRiRi1040Fields(riInput, stateRow(riResult, "RI"), riResult);
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; mapped: ReturnType<typeof mapNdNd1Fields> }> = [
      { key: "nd_nd1", mapped: ndMapped },
      { key: "ri_ri1040", mapped: riMapped },
    ];
    for (const { key, mapped } of cases) {
      const doc = await loadDecrypted(key);
      const byName = new Map(
        doc
          .getForm()
          .getFields()
          .map((f) => [f.getName(), f]),
      );
      expect(byName.size).toBeGreaterThanOrEqual(50);
      for (const name of Object.keys(mapped.text)) {
        expect(byName.get(name) instanceof PDFTextField, `${key}.${name}`).toBe(true);
      }
      for (const name of Object.keys(mapped.checkboxes)) {
        expect(byName.get(name) instanceof PDFCheckBox, `${key}.${name}`).toBe(true);
      }
    }
    const ndDoc = await loadDecrypted("nd_nd1");
    const ndNames = new Set(
      ndDoc
        .getForm()
        .getFields()
        .map((f) => f.getName()),
    );
    for (const field of Object.values(ND_ND1_FIELDS)) expect(ndNames.has(field), `nd_nd1 missing ${field}`).toBe(true);
    const riDoc = await loadDecrypted("ri_ri1040");
    const riNames = new Set(
      riDoc
        .getForm()
        .getFields()
        .map((f) => f.getName()),
    );
    for (const field of Object.values(RI_RI1040_FIELDS)) expect(riNames.has(field), `ri_ri1040 missing ${field}`).toBe(true);
  });

  it("fills ND Form ND-1 refund, balance-due, MFJ, HoH, zero-tax, marriage-penalty, and other-state credit cases", async () => {
    const F = ND_ND1_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput("ND", 450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    expect(refundResult.invariants).toEqual([]);
    const rs = stateRow(refundResult, "ND");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapNdNd1Fields(refundInput, rs, refundResult);
    expect(rm.text[F.federalAgi]).toBe("110000");
    expect(rm.text[F.federalTaxable]).toBe(whole(lineOf(rs, "1")));
    expect(rm.text[F.preSubtractionTotal]).toBe(whole(lineOf(rs, "1")));
    expect(Number(rm.text[F.preSubtractionTotal]) - Number(rm.text[F.totalSubtractions])).toBe(Number(rm.text[F.ndTaxableIncome]));
    expect(rm.checkboxes[F.singleCheckbox]).toBe(true);
    const filled = await fillOfficialIrsForms(refundInput, refundResult, loadRealTemplates());
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "ND")).toMatchObject({ tier: "official", templateKeys: ["nd_nd1"] });
    expectReconciled(
      "nd_nd1",
      rm.text,
      await filledTextValues(filled.pdf),
      { payments: F.totalPayments, tax: F.netTax, refund: F.refund, owed: F.balanceDue, taxable: F.ndTaxableIncome },
      rs,
    );
    expect(Number(rm.text[F.taxLine20]) - Number(rm.text[F.totalCredits])).toBe(Number(rm.text[F.netTax]));

    const owedInput = TaxReturnInputSchema.parse(makeInput("ND", 0, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateRow(owedResult, "ND");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapNdNd1Fields(owedInput, os, owedResult);
    expect(om.text[F.balanceDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund]).toBe("0");
    expect(om.text[F.taxDue]).toBe(whole(os.amountOwedCents));

    const mfjInput = TaxReturnInputSchema.parse(makeInput("ND", 450_000, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateRow(mfjResult, "ND");
    expect(ms.totalTaxCents).toBe(0);
    const mm = mapNdNd1Fields(mfjInput, ms, mfjResult);
    expect(mm.checkboxes[F.jointCheckbox]).toBe(true);
    expect(mm.text[F.netTax]).toBe("0");
    expect(mm.text[F.refund]).toBe(whole(ms.refundCents));

    const hohInput = TaxReturnInputSchema.parse(makeInput("ND", 450_000, 50_000, { filingStatus: "hoh" }));
    const hohResult = calculateReturn(hohInput);
    const hm = mapNdNd1Fields(hohInput, stateRow(hohResult, "ND"), hohResult);
    expect(hm.checkboxes[F.headCheckbox]).toBe(true);
    expect(hm.text[F.ndTaxableIncome]).toBe(whole(stateRow(hohResult, "ND").taxableIncomeCents));

    const zeroInput = TaxReturnInputSchema.parse(
      makeInput("ND", 50_000, 0, {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 500_000,
            box2FedWithheldCents: 0,
            state: "ND",
            box16StateWagesCents: 500_000,
            box17StateWithheldCents: 50_000,
          },
        ],
      }),
    );
    const zeroResult = calculateReturn(zeroInput);
    const zs = stateRow(zeroResult, "ND");
    expect(zs.taxableIncomeCents).toBe(0);
    expect(zs.totalTaxCents).toBe(0);
    const zm = mapNdNd1Fields(zeroInput, zs, zeroResult);
    expect(zm.text[F.ndTaxableIncome]).toBe("0");
    expect(zm.text[F.netTax]).toBe("0");
    expect(zm.text[F.refund]).toBe("500");

    const penaltyInput = TaxReturnInputSchema.parse(
      makeInput("ND", 900_000, 0, {
        filingStatus: "mfj",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 9_000_000,
            box2FedWithheldCents: 1_000_000,
            state: "ND",
            box16StateWagesCents: 9_000_000,
            box17StateWithheldCents: 450_000,
          },
          {
            id: "w2",
            owner: "spouse",
            employer: "Synthetic Employer",
            box1WagesCents: 9_000_000,
            box2FedWithheldCents: 1_000_000,
            state: "ND",
            box16StateWagesCents: 9_000_000,
            box17StateWithheldCents: 450_000,
          },
        ],
      }),
    );
    const penaltyResult = calculateReturn(penaltyInput);
    expect(penaltyResult.invariants).toEqual([]);
    const ps = stateRow(penaltyResult, "ND");
    expect(lineOf(ps, "22")).toBeGreaterThan(0);
    const pm = mapNdNd1Fields(penaltyInput, ps, penaltyResult);
    expect(pm.text[F.marriagePenaltyCredit]).toBe(whole(lineOf(ps, "22")));
    expect(Number(pm.text[F.taxLine20]) - Number(pm.text[F.totalCredits])).toBe(Number(pm.text[F.netTax]));

    const ostcInput = TaxReturnInputSchema.parse(makeInput("ND", 450_000, 50_000, ostcExtra("ND")));
    const ostcResult = calculateReturn(ostcInput);
    expect(ostcResult.invariants).toEqual([]);
    const orow = stateRow(ostcResult, "ND");
    const ostcCents = ostcOf(orow);
    expect(ostcCents).toBeGreaterThan(0);
    const oMap = mapNdNd1Fields(ostcInput, orow, ostcResult);
    expect(oMap.text[F.otherStateCredit]).toBe(whole(ostcCents));
    expect(Number(oMap.text[F.taxLine20]) - Number(oMap.text[F.totalCredits])).toBe(Number(oMap.text[F.netTax]));
    expect(
      planStatePdfExports(ostcInput, ostcResult)
        .find((p) => p.code === "ND")
        ?.specs.map((s) => s.key),
    ).toEqual(["nd_nd1"]);
  });

  it("fills RI Form RI-1040 refund, balance-due, MFJ, HoH, zero-tax, credits, and other-state credit cases", async () => {
    const F = RI_RI1040_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput("RI", 450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    expect(refundResult.invariants).toEqual([]);
    const rs = stateRow(refundResult, "RI");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapRiRi1040Fields(refundInput, rs, refundResult);
    expect(rm.text[F.federalAgi]).toBe("110000");
    expect(rm.text[F.modifiedAgi]).toBe(whole(lineOf(rs, "1")));
    expect(rm.text[F.standardDeduction]).toBe("10900");
    expect(rm.text[F.exemptionAmount]).toBe("5100");
    expect(rm.text[F.exemptionCount]).toBe("1");
    expect(Number(rm.text[F.afterDeduction]) - Number(rm.text[F.exemptionAmount])).toBe(Number(rm.text[F.taxableIncome]));
    expect(Number(rm.text[F.incomeTax]) - Number(rm.text[F.totalCredits9d])).toBe(Number(rm.text[F.taxAfterCredits]));
    expect(Number(rm.text[F.federalCredit9a]) + Number(rm.text[F.otherStateCredit9b]) + Number(rm.text[F.otherCredits9c])).toBe(
      Number(rm.text[F.totalCredits9d]),
    );
    expect(rm.checkboxes[F.singleCheckbox]).toBe(true);
    const filled = await fillStateOnly(refundInput, refundResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "RI")).toMatchObject({ tier: "official", templateKeys: ["ri_ri1040"] });
    expectReconciled(
      "ri_ri1040",
      rm.text,
      filled.prefixedText(),
      { payments: F.totalPayments, tax: F.totalTax13a, refund: F.refund, owed: F.totalAmountDue, taxable: F.taxableIncome },
      rs,
    );

    const owedInput = TaxReturnInputSchema.parse(makeInput("RI", 100_000, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateRow(owedResult, "RI");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapRiRi1040Fields(owedInput, os, owedResult);
    expect(om.text[F.totalAmountDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund]).toBe("0");
    expect(om.text[F.totalTax13b]).toBe(whole(os.totalTaxCents));

    const mfjInput = TaxReturnInputSchema.parse(makeInput("RI", 450_000, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateRow(mfjResult, "RI");
    const mm = mapRiRi1040Fields(mfjInput, ms, mfjResult);
    expect(mm.text[F.standardDeduction]).toBe("21800");
    expect(mm.text[F.exemptionCount]).toBe("2");
    expect(mm.text[F.exemptionAmount]).toBe(whole(lineOf(ms, "6")));
    expect(mm.checkboxes[F.jointCheckbox]).toBe(true);

    const hohInput = TaxReturnInputSchema.parse(makeInput("RI", 450_000, 50_000, { filingStatus: "hoh" }));
    const hohResult = calculateReturn(hohInput);
    const hm = mapRiRi1040Fields(hohInput, stateRow(hohResult, "RI"), hohResult);
    expect(hm.checkboxes[F.headCheckbox]).toBe(true);
    expect(hm.text[F.standardDeduction]).toBe("16350");

    const zeroInput = TaxReturnInputSchema.parse(
      makeInput("RI", 50_000, 0, {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 500_000,
            box2FedWithheldCents: 0,
            state: "RI",
            box16StateWagesCents: 500_000,
            box17StateWithheldCents: 50_000,
          },
        ],
      }),
    );
    const zeroResult = calculateReturn(zeroInput);
    const zs = stateRow(zeroResult, "RI");
    expect(zs.taxableIncomeCents).toBe(0);
    expect(zs.totalTaxCents).toBe(0);
    const zm = mapRiRi1040Fields(zeroInput, zs, zeroResult);
    expect(zm.text[F.taxableIncome]).toBe("0");
    expect(zm.text[F.totalTax13a]).toBe("0");
    expect(zm.text[F.refund]).toBe("500");

    const creditInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "RI",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 1_800_000,
          box2FedWithheldCents: 100_000,
          state: "RI",
          box16StateWagesCents: 1_800_000,
          box17StateWithheldCents: 120_000,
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
    });
    const creditResult = calculateReturn(creditInput);
    expect(creditResult.invariants).toEqual([]);
    const cs = stateRow(creditResult, "RI");
    expect(creditResult.federal.earnedIncomeCreditCents ?? 0).toBeGreaterThan(0);
    expect(lineOf(cs, "14b")).toBeGreaterThan(0);
    const cm = mapRiRi1040Fields(creditInput, cs, creditResult);
    const eitcApplied = Math.max(0, sumSafeCents([lineOf(cs, "14b"), -(cs.refundableCreditsCents ?? 0)]));
    expect(cm.text[F.schEicRi41]).toBe(whole(lineOf(cs, "14b")));
    expect(cm.text[F.otherCredits9c]).toBe(whole(eitcApplied));
    expect(cm.text[F.eitcPayment14d]).toBe(whole(cs.refundableCreditsCents ?? 0));
    expect(Number(cm.text[F.incomeTax]) - Number(cm.text[F.totalCredits9d])).toBe(Number(cm.text[F.taxAfterCredits]));
    expect(cm.text[F.taxAfterCredits]).toBe(whole(cs.totalTaxCents));
    if (eitcApplied > 0) expect(cm.warnings.some((w) => w.includes("RI_EITC_BUNDLED"))).toBe(true);

    const ostcInput = TaxReturnInputSchema.parse(makeInput("RI", 450_000, 50_000, ostcExtra("RI")));
    const ostcResult = calculateReturn(ostcInput);
    expect(ostcResult.invariants).toEqual([]);
    const orow = stateRow(ostcResult, "RI");
    const ostcCents = ostcOf(orow);
    expect(ostcCents).toBeGreaterThan(0);
    const oMap = mapRiRi1040Fields(ostcInput, orow, ostcResult);
    expect(oMap.text[F.otherStateCredit9b]).toBe(whole(ostcCents));
    expect(oMap.text[F.sch2MaxCredit29]).toBe(whole(ostcCents));
    expect(Number(oMap.text[F.incomeTax]) - Number(oMap.text[F.totalCredits9d])).toBe(Number(oMap.text[F.taxAfterCredits]));
    const expTentative = String(Math.round((3667 * 40000) / 110000));
    expect(oMap.text[F.sch2TaxLess23]).toBe(whole(sumSafeCents([orow.totalTaxCents, ostcCents])));
    expect(oMap.text[F.sch2OtherStateIncome24]).toBe(whole(4_000_000));
    expect(oMap.text[F.sch2ModifiedAgi25]).toBe(whole(lineOf(orow, "1")));
    expect(oMap.text[F.sch2Ratio26]).toBe("0.3636");
    expect(oMap.text[F.sch2TentativeCredit27]).toBe(expTentative);
    expect(oMap.text[F.sch2TaxPaid28]).toBe(whole(200_000));
    expect(oMap.text[F.sch2StateAbbrev28]).toBe("CO");
    expect(oMap.text[F.sch2MaxCredit29]).toBe(String(Math.min(Number(oMap.text[F.sch2TaxLess23]), Number(expTentative), 2000)));
    const cappedInput = TaxReturnInputSchema.parse(
      makeInput("RI", 450_000, 50_000, {
        partYearStates: [
          {
            state: "RI",
            residency: "full_year",
            otherStateCredits: [{ otherState: "CO", doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 50_000 }],
          },
          { state: "CO", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      }),
    );
    const cappedResult = calculateReturn(cappedInput);
    const cappedRow = stateRow(cappedResult, "RI");
    expect(ostcOf(cappedRow)).toBe(50_000);
    const cappedMap = mapRiRi1040Fields(cappedInput, cappedRow, cappedResult);
    const cappedCases = [
      [F.sch2TaxLess23, "3667"],
      [F.sch2OtherStateIncome24, "40000"],
      [F.sch2ModifiedAgi25, "110000"],
      [F.sch2Ratio26, "0.3636"],
      [F.sch2TentativeCredit27, expTentative],
      [F.sch2TaxPaid28, "500"],
      [F.sch2StateAbbrev28, "CO"],
      [F.sch2MaxCredit29, "500"],
      [F.otherStateCredit9b, "500"],
    ] as const;
    for (const [field, exp] of cappedCases) expect(cappedMap.text[field], field).toBe(exp);
    expect(Number(cappedMap.text[F.sch2TentativeCredit27])).toBeGreaterThan(Number(cappedMap.text[F.sch2TaxPaid28]));
    const autoInput = TaxReturnInputSchema.parse(
      makeInput("RI", 450_000, 50_000, {
        partYearStates: [
          { state: "RI", residency: "full_year" },
          { state: "CO", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      }),
    );
    const autoResult = calculateReturn(autoInput);
    const autoRow = stateRow(autoResult, "RI");
    const autoOstc = ostcOf(autoRow);
    expect(autoOstc).toBeGreaterThan(0);
    const autoMap = mapRiRi1040Fields(autoInput, autoRow, autoResult);
    const autoItems =
      (autoRow as { otherStateTaxCredits?: ReadonlyArray<{ nonresidentTaxPaidOnOverlapCents: number }> }).otherStateTaxCredits ?? [];
    for (const f of [F.sch2OtherStateIncome24, F.sch2Ratio26, F.sch2TentativeCredit27]) expect(autoMap.text[f], f).toBeUndefined();
    expect(autoMap.text[F.sch2TaxPaid28]).toBe(whole(autoItems.reduce((sum, item) => sum + item.nonresidentTaxPaidOnOverlapCents, 0)));
    expect(autoMap.text[F.sch2StateAbbrev28]).toBe("CO");
    expect(autoMap.text[F.sch2MaxCredit29]).toBe(whole(autoOstc));
    expect(autoMap.warnings.some((w) => w.includes("RI_SCHEDULE_II_SUMMARY_ONLY"))).toBe(true);
    const moneyPair = (m: ReturnType<typeof mapRiRi1040Fields>, field: string): number =>
      Number(m.text[field]) * 100 + Number(m.text[field.replace(/\[0\]$/, "-00[0]")]);
    for (const mode of ["wholeDollar", "cents"] as const) {
      const cdccInput = TaxReturnInputSchema.parse(
        makeInput("RI", 600_000, 0, {
          roundingMode: mode,
          dependentCareExpensesCents: 510_500,
          dependentCareQualifyingPersons: 2,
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
      const cdccResult = calculateReturn(cdccInput);
      expect(cdccResult.invariants).toEqual([]);
      expect(cdccResult.federal.childAndDependentCareCreditCents).toBe(102_100);
      const cdccRow = stateRow(cdccResult, "RI");
      const cdccMap = mapRiRi1040Fields(cdccInput, cdccRow, cdccResult);
      const expTentativeCents = mode === "wholeDollar" ? 25_500 : 25_525;
      expect(moneyPair(cdccMap, F.sch1Tentative21)).toBe(expTentativeCents);
      expect(moneyPair(cdccMap, F.sch1MaxCredit22)).toBe(moneyPair(cdccMap, F.federalCredit9a));
      expect(moneyPair(cdccMap, F.sch1MaxCredit22)).toBe(expTentativeCents);
      expect(moneyPair(cdccMap, F.sch2TaxLess23)).toBe(moneyPair(cdccMap, F.incomeTax) - moneyPair(cdccMap, F.sch1MaxCredit22));
      for (const code of ["RI_SCHEDULE_W_DETAIL_UNMAPPED", "RI_SCHEDULE_E_DETAIL_UNMAPPED"])
        expect(
          cdccMap.warnings.some((w) => w.includes(code)),
          code,
        ).toBe(true);
    }
    expect(
      planStatePdfExports(ostcInput, ostcResult)
        .find((p) => p.code === "RI")
        ?.specs.map((s) => s.key),
    ).toEqual(["ri_ri1040"]);
  });

  it("uses official PY/NR templates for part-year and nonresident ND and RI", () => {
    const expected: Record<SupportedState, readonly string[]> = { ND: ["nd_nd1", "nd_1nr"], RI: ["ri_1040nr"] };
    for (const state of ["ND", "RI"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const input = TaxReturnInputSchema.parse(
          makeInput(state, 450_000, 50_000, {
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

  it("auto-fills filer identity on both templates, spouse only when joint", async () => {
    const cases: ReadonlyArray<{
      key: OfficialStateTemplateKey;
      primaryName: string;
      primarySsn: string;
      spouseName?: string;
      spouseSsn: string;
    }> = [
      { key: "nd_nd1", primaryName: "First Name MI", primarySsn: "SSN", spouseName: "Spouse Name, MI", spouseSsn: "Spouse SSN" },
      {
        key: "ri_ri1040",
        primaryName: "topmostSubform[0].Page1[0].PrimFirstName[0]",
        primarySsn: "topmostSubform[0].Page1[0].PrimTaxpayerSSN[0]",
        spouseName: "topmostSubform[0].Page1[0].SecFirstName[0]",
        spouseSsn: "topmostSubform[0].Page1[0].SecTaxpayerSSN[0]",
      },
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
