import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import {
  AZ_140NR_FIELDS,
  AZ_140PY_FIELDS,
  MD_505_FIELDS,
  mapAz140NrFields,
  mapAz140PyFields,
  mapMd505Fields,
} from "../../src/export/states/az-md-pynr-field-maps.js";
import {
  DC_D40_FIELDS,
  ID_40_FIELDS,
  MT_FORM2_FIELDS,
  mapDcD40Fields,
  mapId40Fields,
  mapMtForm2Fields,
} from "../../src/export/states/id-dc-mt-field-maps.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

type SupportedState = "ID" | "DC" | "MT" | "MD" | "AZ";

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

function stateOf(result: ReturnType<typeof calculateReturn>) {
  return result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0]! : result.state;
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

const FILER = {
  firstName: "Testa",
  lastName: "Syntheticson",
  ssn: "900-12-3456",
  streetAddress: "100 Example Way",
  apt: "4B",
  city: "Sacramento",
  state: "ca",
  zip: "958141234",
};
const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };

function fieldText(doc: PDFDocument, key: string, field: string): string {
  const found = doc.getForm().getFieldMaybe(field);
  if (!found || !(found instanceof PDFTextField)) throw new Error(`${key}.${field} not a text field`);
  return found.getText() ?? "";
}

describe.skipIf(!hasRealAssets)("official 2025 ID DC MT MD505 AZ PY/NR AcroForm PDFs", () => {
  it("exposes every mapped field name on the real 2025 PDFs", async () => {
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; fields: readonly string[] }> = [
      { key: "id_40", fields: [...Object.values(ID_40_FIELDS)] },
      { key: "dc_d40", fields: [...Object.values(DC_D40_FIELDS)] },
      { key: "mt_form2", fields: [...Object.values(MT_FORM2_FIELDS)] },
      { key: "md_505", fields: [...Object.values(MD_505_FIELDS)] },
      { key: "az_140py", fields: [...Object.values(AZ_140PY_FIELDS)] },
      { key: "az_140nr", fields: [...Object.values(AZ_140NR_FIELDS)] },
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

  it("fills ID Form 40 refund, balance-due, MFJ household, and QSS gating cases", async () => {
    const F = ID_40_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput("ID", 450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    const rs = stateOf(refundResult);
    expect(rs.code).toBe("ID");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapId40Fields(refundInput, rs, refundResult);
    expect(rm.text[F.federalAgi]).toBe("110000");
    expect(rm.text[F.standardDeduction]).toBe("15750");
    expect(rm.text[F.taxableIncome]).toBe(whole(rs.taxableIncomeCents));
    expect(rm.text[F.tax]).toBe(whole(rs.lines.find((l) => l.line === "4")?.amountCents ?? 0));
    expect(rm.text[F.foodTaxCredit]).toBe("155");
    expect(rm.text[F.totalPayments]).toBe("5155");
    expect(rm.text[F.refund]).toBe(whole(rs.refundCents));
    expect(rm.text[F.totalDue]).toBe("0");
    expect(rm.text[F.householdTotal]).toBe("1");
    const filled = await fillOfficialIrsForms(refundInput, refundResult, loadRealTemplates());
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "ID")).toMatchObject({ tier: "official", templateKeys: ["id_40"] });
    const values = await filledTextValues(filled.pdf);
    expect(values[`id_40.${F.taxableIncome}`]).toBe(whole(rs.taxableIncomeCents));
    expect(values[`id_40.${F.refund}`]).toBe(whole(rs.refundCents));

    const owedInput = TaxReturnInputSchema.parse(makeInput("ID", 100_000, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapId40Fields(owedInput, os, owedResult);
    expect(om.text[F.totalDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund]).toBe("0");

    const mfjInput = TaxReturnInputSchema.parse(makeInput("ID", 450_000, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    const mm = mapId40Fields(mfjInput, stateOf(mfjResult), mfjResult);
    expect(mm.checkboxes[F.jointCheckbox]).toBe(true);
    expect(mm.checkboxes[F.singleCheckbox]).toBe(false);
    expect(mm.text[F.standardDeduction]).toBe("31500");
    expect(mm.text[F.householdSpouse]).toBe("1");
    expect(mm.text[F.householdTotal]).toBe("2");
    expect(mm.text[F.foodTaxCredit]).toBe("310");

    const qssInput = TaxReturnInputSchema.parse(
      makeInput("ID", 450_000, 50_000, { filingStatus: "mfj", qualifyingSurvivingSpouse: true, primaryAge: 70, spouseAge: 70 }),
    );
    const qssResult = calculateReturn(qssInput);
    const qm = mapId40Fields(qssInput, stateOf(qssResult), qssResult);
    expect(qm.checkboxes[F.qssCheckbox]).toBe(true);
    expect(qm.checkboxes[F.jointCheckbox]).toBe(false);
    expect(qm.checkboxes[F.age65YouCheckbox]).toBe(true);
    expect(qm.checkboxes[F.age65SpouseCheckbox]).toBe(false);
    expect(qm.text[F.householdSpouse]).toBe("0");
  });

  it("fills DC D-40 balance-due, refund, MFJ, and EIC cases", async () => {
    const F = DC_D40_FIELDS;
    const owedInput = TaxReturnInputSchema.parse(makeInput("DC", 450_000, 50_000));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.code).toBe("DC");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapDcD40Fields(owedInput, os, owedResult);
    expect(om.text[F.federalAgi]).toBe("110000");
    expect(om.text[F.dcAgi]).toBe("110000");
    expect(om.text[F.deduction]).toBe("15000");
    expect(om.text[F.taxableIncome]).toBe(whole(os.taxableIncomeCents));
    expect(om.text[F.totalTax]).toBe(whole(os.totalTaxCents));
    expect(om.text[F.totalPayments]).toBe("5000");
    expect(om.text[F.taxDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund]).toBe("0");
    const filled = await fillStateOnly(owedInput, owedResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "DC")).toMatchObject({ tier: "official", templateKeys: ["dc_d40"] });
    const values = filled.prefixedText();
    expect(values[`dc_d40.${F.taxableIncome}`]).toBe(whole(os.taxableIncomeCents));
    expect(values[`dc_d40.${F.taxDue}`]).toBe(whole(os.amountOwedCents));

    const refundInput = TaxReturnInputSchema.parse(makeInput("DC", 900_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    const rs = stateOf(refundResult);
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapDcD40Fields(refundInput, rs, refundResult);
    expect(rm.text[F.refund]).toBe(whole(rs.refundCents));
    expect(rm.text[F.taxDue]).toBe("0");

    const mfjInput = TaxReturnInputSchema.parse(makeInput("DC", 450_000, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateOf(mfjResult);
    const mm = mapDcD40Fields(mfjInput, ms, mfjResult);
    expect(mm.text[F.deduction]).toBe("30000");
    expect(mm.text[F.totalTax]).toBe(whole(ms.totalTaxCents));

    const eitcInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "DC",
      roundingMode: "wholeDollar",
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 3_000_000,
          box2FedWithheldCents: 300_000,
          state: "DC",
          box16StateWagesCents: 3_000_000,
          box17StateWithheldCents: 100_000,
        },
      ],
      stateEstimatedPaymentsCents: { DC: 0 },
    });
    const eitcResult = calculateReturn(eitcInput);
    const es = stateOf(eitcResult);
    const eitcLine = es.lines.find((l) => l.line === "27")?.amountCents ?? 0;
    expect(eitcLine).toBeGreaterThan(0);
    const em = mapDcD40Fields(eitcInput, es, eitcResult);
    expect(Number(em.text[F.earnedIncomeAmount])).toBe(
      Number(whole(eitcResult.federal.earnedIncomeCredit?.effectiveEarnedIncomeCents ?? eitcResult.federal.wagesCents)),
    );
    expect(em.text[F.federalEic]).toBe(whole(eitcResult.federal.earnedIncomeCreditCents ?? 0));
    expect(em.text[F.eitcLine27d]).toBe(whole(eitcLine));
    expect(em.text[F.eitcLine27e]).toBe("0");
    expect(em.text[F.refundableCreditsLine29]).toBe("0");
    expect(Number(em.text[F.totalRefundableCredits])).toBe(
      Number(em.text[F.eitcLine27d]) + Number(em.text[F.eitcLine27e]) + Number(em.text[F.refundableCreditsLine29]),
    );
    expect(em.text[F.totalPayments]).toBe(
      whole(sumOf(es.withholdingCents, es.estimatedPaymentsCents, eitcLine, es.localWithholdingCents ?? 0)),
    );
    expect(em.text[F.refund]).toBe(whole(es.refundCents));
    const cdccLine = es.lines.find((l) => l.line === "22")?.amountCents ?? 0;
    expect(em.text[F.childCareExpenses]).toBe(whole(cdccLine));
    expect(Number(em.text[F.totalNonrefCredits])).toBe(Number(em.text[F.childCareExpenses]) + Number(em.text[F.nonrefChildCare]));
    const noChildResult = calculateReturn(
      TaxReturnInputSchema.parse({
        ...eitcInput,
        earnedIncomeCredit: { qualifyingChildrenCount: 0, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      }),
    );
    const noChildState = stateOf(noChildResult);
    const noChildMap = mapDcD40Fields(
      TaxReturnInputSchema.parse({
        ...eitcInput,
        earnedIncomeCredit: { qualifyingChildrenCount: 0, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      }),
      noChildState,
      noChildResult,
    );
    expect(noChildMap.text[F.eitcLine27d]).toBe("0");
    expect(noChildMap.text[F.eitcLine27e]).toBe(whole(noChildState.lines.find((l) => l.line === "27")?.amountCents ?? 0));
  });

  it("fills MT Form 2 balance-due, refund, MFJ, and senior cases through the AES-256 decryptor", async () => {
    const F = MT_FORM2_FIELDS;
    const owedInput = TaxReturnInputSchema.parse(makeInput("MT", 450_000, 50_000));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.code).toBe("MT");
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapMtForm2Fields(owedInput, os, owedResult);
    expect(om.text[F.federalAgi]).toBe("110000");
    expect(om.text[F.startingBase]).toBe(whole(os.lines.find((l) => l.line === "1")?.amountCents ?? 0));
    expect(om.text[F.taxableIncome]).toBe(whole(os.taxableIncomeCents));
    expect(om.text[F.taxBeforeCredits]).toBe(whole(os.totalTaxCents));
    expect(om.text[F.totalPayments]).toBe("5000");
    expect(om.text[F.taxDue]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.p2ResidentTax]).toBe(whole(os.totalTaxCents));
    expect(om.text[F.p2OrdinaryTax]).toBe(whole(os.totalTaxCents));
    const filled = await fillStateOnly(owedInput, owedResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "MT")).toMatchObject({ tier: "official", templateKeys: ["mt_form2"] });
    const values = filled.prefixedText();
    expect(values[`mt_form2.${F.taxableIncome}`]).toBe(whole(os.taxableIncomeCents));

    const refundInput = TaxReturnInputSchema.parse(makeInput("MT", 900_000, 0));
    const refundResult = calculateReturn(refundInput);
    const rs = stateOf(refundResult);
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapMtForm2Fields(refundInput, rs, refundResult);
    expect(rm.text[F.refund]).toBe(whole(rs.refundCents));
    expect(rm.text[F.taxDue]).toBe("0");

    const mfjInput = TaxReturnInputSchema.parse(makeInput("MT", 450_000, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    const ms = stateOf(mfjResult);
    const mm = mapMtForm2Fields(mfjInput, ms, mfjResult);
    expect(mm.text[F.taxBeforeCredits]).toBe(whole(ms.totalTaxCents));
    expect(mm.text[F.p2Threshold]).toBe("42200");

    const seniorInput = TaxReturnInputSchema.parse(makeInput("MT", 450_000, 50_000, { primaryAge: 70 }));
    const seniorResult = calculateReturn(seniorInput);
    const ss = stateOf(seniorResult);
    const sm = mapMtForm2Fields(seniorInput, ss, seniorResult);
    expect(sm.text[F.seniorExemption]).toBe("5660");
    expect(sm.text[F.taxableIncome]).toBe(whole(ss.taxableIncomeCents));

    const eitcInput = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "MT",
      roundingMode: "wholeDollar",
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          box1WagesCents: 3_000_000,
          box2FedWithheldCents: 300_000,
          state: "MT",
          box16StateWagesCents: 3_000_000,
          box17StateWithheldCents: 100_000,
        },
      ],
      stateEstimatedPaymentsCents: { MT: 0 },
    });
    const eitcResult = calculateReturn(eitcInput);
    const es = stateOf(eitcResult);
    const fullEitc = es.lines.find((l) => l.line === "15")?.amountCents ?? 0;
    expect(fullEitc).toBeGreaterThan(0);
    const grossTax = sumOf(es.totalTaxCents, fullEitc, -(es.refundableCreditsCents ?? 0));
    const em = mapMtForm2Fields(eitcInput, es, eitcResult);
    expect(em.text[F.taxBeforeCredits]).toBe(whole(grossTax));
    expect(em.text[F.taxAfterCredits]).toBe(whole(grossTax));
    expect(em.text[F.p2ResidentTax]).toBe(whole(grossTax));
    expect(em.text[F.earnedIncomeCredit]).toBe(whole(fullEitc));
    expect(Number(em.text[F.p2LtcgTax]) + Number(em.text[F.p2OrdinaryTax])).toBe(Number(em.text[F.p2ResidentTax]));
    expect(em.text[F.totalPayments]).toBe(
      whole(sumOf(es.withholdingCents, es.localWithholdingCents ?? 0, es.estimatedPaymentsCents, fullEitc)),
    );
    expect(Number(em.text[F.totalPayments]) - Number(em.text[F.taxAfterCredits])).toBe(
      Number(em.text[F.overpaid]) - Number(em.text[F.taxDue]),
    );
    expect(em.text[F.refund]).toBe(whole(es.refundCents));
    expect(em.text[F.taxDue]).toBe(whole(es.amountOwedCents));
  });

  it("fills MD Form 505 nonresident refund and balance-due cases", async () => {
    const F = MD_505_FIELDS;
    const residency = [{ state: "MD" as const, residency: "nonresident" as const, apportionmentRatio: 0.45 }];
    const refundInput = TaxReturnInputSchema.parse(makeInput("MD", 450_000, 50_000, { partYearStates: residency }));
    const refundResult = calculateReturn(refundInput);
    const rs = stateOf(refundResult);
    expect(rs.code).toBe("MD");
    expect(rs.formName).toBe("Form 505");
    expect(rs.refundCents).toBeGreaterThan(0);
    const plan = planStatePdfExports(refundInput, refundResult).find((p) => p.code === "MD");
    expect(plan?.tier).toBe("official");
    expect(plan?.specs.map((s) => s.key)).toEqual(["md_505"]);
    const rm = mapMd505Fields(refundInput, rs, refundResult);
    expect(rm.text[F.agiFederal17]).toBe("110000");
    expect(rm.text[F.agiMaryland17]).toBe(whole(rs.lines.find((l) => l.line === "505NR 8")?.amountCents ?? 0));
    expect(rm.text[F.taxableIncome31]).toBe(whole(rs.taxableIncomeCents));
    expect(rm.text[F.totalTaxContributions43]).toBe(whole(rs.totalTaxCents));
    expect(rm.text[F.totalPaymentsDollars49]).toBe(
      whole(sumOf(rs.withholdingCents, rs.estimatedPaymentsCents, rs.refundableCreditsCents ?? 0)),
    );
    expect(rm.text[F.refundDollars53]).toBe(whole(rs.refundCents));
    expect(rm.text[F.balanceDueDollars50]).toBe("0");
    expect(Number(rm.text[F.federalPlusAdditions21]) - Number(rm.text[F.subtractionsTotal24])).toBe(Number(rm.text[F.mdAgiBeforeNonMd25]));
    expect(rm.text[F.capGainTax32d]).toBe(whole(rs.lines.find((l) => l.line === "32d")?.amountCents ?? 0));
    expect(rm.text[F.surtax32b]).toBe(whole(rs.localTaxCents ?? 0));
    const filled = await fillStateOnly(refundInput, refundResult);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "MD")).toMatchObject({ tier: "official", templateKeys: ["md_505"] });
    const values = filled.prefixedText();
    expect(values[`md_505.${F.taxableIncome31}`]).toBe(whole(rs.taxableIncomeCents));
    expect(values[`md_505.${F.refundDollars53}`]).toBe(whole(rs.refundCents));

    const owedInput = TaxReturnInputSchema.parse(makeInput("MD", 50_000, 0, { partYearStates: residency }));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapMd505Fields(owedInput, os, owedResult);
    expect(om.text[F.balanceDueDollars50]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.totalDueDollars55]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refundDollars53]).toBe("0");

    const partYearInput = TaxReturnInputSchema.parse(
      makeInput("MD", 450_000, 50_000, {
        partYearStates: [
          {
            state: "MD",
            residency: "part_year",
            startDate: "2025-01-01",
            endDate: "2025-06-30",
            residentDays: 181,
            apportionmentRatio: 0.49589,
          },
        ],
      }),
    );
    const partYearResult = calculateReturn(partYearInput);
    const partYearPlan = planStatePdfExports(partYearInput, partYearResult).find((p) => p.code === "MD");
    expect(partYearPlan?.specs.map((s) => s.key)).toEqual(["md_502"]);

    const centsInput = TaxReturnInputSchema.parse(makeInput("MD", 450_050, 50_025, { partYearStates: residency, roundingMode: "cents" }));
    const centsResult = calculateReturn(centsInput);
    const centsMap = mapMd505Fields(centsInput, stateOf(centsResult), centsResult);
    expect(centsMap.text[F.withholdingDollars44]).toBe("4500");
    expect(centsMap.text[F.withholdingCents44]).toBe("50");
    expect(centsMap.text[F.estimatedDollars46]).toBe("500");
    expect(centsMap.text[F.estimatedCents46]).toBe("25");
  });

  it("fills AZ Form 140PY and 140NR refund and balance-due cases", async () => {
    const pyResidency = [
      {
        state: "AZ" as const,
        residency: "part_year" as const,
        startDate: "2025-01-01",
        endDate: "2025-06-30",
        residentDays: 181,
        apportionmentRatio: 0.49589,
      },
    ];
    const pyInput = TaxReturnInputSchema.parse(makeInput("AZ", 450_000, 50_000, { partYearStates: pyResidency }));
    const pyResult = calculateReturn(pyInput);
    const ps = stateOf(pyResult);
    expect(ps.formName).toBe("Form 140PY");
    expect(ps.refundCents).toBeGreaterThan(0);
    const pyPlan = planStatePdfExports(pyInput, pyResult).find((p) => p.code === "AZ");
    expect(pyPlan?.specs.map((s) => s.key)).toEqual(["az_140py"]);
    const pm = mapAz140PyFields(pyInput, ps, pyResult, pyPlan?.residency);
    const PF = AZ_140PY_FIELDS;
    expect(pm.text[PF.azGrossIncome26]).toBe(whole(ps.lines.find((l) => l.line === "26")?.amountCents ?? 0));
    expect(pm.text[PF.taxableIncome55]).toBe(whole(ps.taxableIncomeCents));
    expect(pm.text[PF.balanceOfTax62]).toBe(whole(ps.totalTaxCents));
    expect(pm.text[PF.totalPayments68]).toBe("5000");
    expect(pm.text[PF.refund88]).toBe(whole(ps.refundCents));
    expect(pm.text[PF.appliedToNextYear71]).toBe("0");
    expect(pm.text[PF.balanceOverpayment72]).toBe(pm.text[PF.overpayment70]);
    expect(Number(pm.text[PF.azAgi52]) - Number(pm.text[PF.deduction53])).toBe(Number(pm.text[PF.taxableIncome55]));
    const pyFilled = await fillStateOnly(pyInput, pyResult);
    expect(pyFilled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(pyFilled.stateExports?.find((e) => e.code === "AZ")).toMatchObject({ tier: "official", templateKeys: ["az_140py"] });

    const nrInput = TaxReturnInputSchema.parse(
      makeInput("AZ", 450_000, 50_000, { partYearStates: [{ state: "AZ", residency: "nonresident", apportionmentRatio: 0.42 }] }),
    );
    const nrResult = calculateReturn(nrInput);
    const ns = stateOf(nrResult);
    expect(ns.formName).toBe("Form 140NR");
    expect(ns.refundCents).toBeGreaterThan(0);
    const nrPlan = planStatePdfExports(nrInput, nrResult).find((p) => p.code === "AZ");
    expect(nrPlan?.specs.map((s) => s.key)).toEqual(["az_140nr"]);
    const nm = mapAz140NrFields(nrInput, ns, nrResult, nrPlan?.residency);
    const NF = AZ_140NR_FIELDS;
    expect(nm.text[NF.taxableIncome55]).toBe(whole(ns.taxableIncomeCents));
    expect(nm.text[NF.balanceOfTax61]).toBe(whole(ns.totalTaxCents));
    expect(nm.text[NF.totalPayments66]).toBe("5000");
    expect(nm.text[NF.refund86]).toBe(whole(ns.refundCents));

    const owedInput = TaxReturnInputSchema.parse(makeInput("AZ", 50_000, 0, { partYearStates: pyResidency }));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapAz140PyFields(owedInput, os, owedResult, planStatePdfExports(owedInput, owedResult)[0]?.residency);
    expect(om.text[PF.amountOwed89]).toBe(whole(os.amountOwedCents));
    expect(om.text[PF.refund88]).toBe("0");

    const seniorInput = TaxReturnInputSchema.parse(makeInput("AZ", 450_000, 50_000, { partYearStates: pyResidency, primaryAge: 70 }));
    const seniorResult = calculateReturn(seniorInput);
    const seniorState = stateOf(seniorResult);
    const seniorMap = mapAz140PyFields(
      seniorInput,
      seniorState,
      seniorResult,
      planStatePdfExports(seniorInput, seniorResult).find((p) => p.code === "AZ")?.residency,
    );
    expect(Number(seniorMap.text[PF.seniorExemption46])).toBeGreaterThan(0);
    expect(Number(seniorMap.text[PF.azAgi52]) - Number(seniorMap.text[PF.deduction53])).toBe(Number(seniorMap.text[PF.taxableIncome55]));
    expect(seniorMap.text[PF.taxableIncome55]).toBe(whole(seniorState.taxableIncomeCents));
    expect(Number(nm.text[NF.appliedToNextYear69] ?? "0")).toBe(0);
    expect(nm.text[NF.balanceOverpayment70]).toBe(nm.text[NF.overpayment68]);
  });

  it("plans official PY/NR forms for ID (Form 43), DC (D-40/D-40B), and MT (Form 2 Schedule II)", () => {
    for (const state of ["ID", "DC", "MT"] as const) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const input = TaxReturnInputSchema.parse(
          makeInput(state, 450_000, 50_000, {
            partYearStates: [
              { state, residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.49589 },
            ],
          }),
        );
        const result = calculateReturn(input);
        const plan = planStatePdfExports(input, result).find((entry) => entry.code === state);
        const expected = state === "DC" ? [residency === "nonresident" ? "dc_d40b" : "dc_d40"] : state === "ID" ? ["id_43"] : ["mt_form2"];
        expect(plan?.tier, `${state} ${residency}`).toBe("official");
        expect(plan?.specs.map((spec) => spec.key)).toEqual(expected);
        expect(plan?.acroformUnavailableReason).toBeUndefined();
      }
    }
  });

  it("auto-fills filer identity on every new template, spouse only when joint", async () => {
    const cases: ReadonlyArray<{
      key: OfficialStateTemplateKey;
      primaryName: string;
      primarySsn: string;
      spouseName?: string;
      spouseSsn?: string;
    }> = [
      { key: "id_40", primaryName: "FirstName1", primarySsn: "SSN", spouseName: "FirstName2", spouseSsn: "SpouseSSN" },
      {
        key: "dc_d40",
        primaryName: "fIRST_NAME",
        primarySsn: "TAX ID_NUM_1",
        spouseName: "SPOUSE_FIRST_NAME",
        spouseSsn: "TAX ID NUMBER_2",
      },
      {
        key: "mt_form2",
        primaryName: "Primary Taxpayer's First Name",
        primarySsn: "Primary Taxpayer's SSN",
        spouseName: "Spouse's First Name",
        spouseSsn: "Spouse's SSN",
      },
      {
        key: "md_505",
        primaryName: "Text Box 5",
        primarySsn: "Text Box 3",
        spouseName: "Enter spouse's first name 1",
        spouseSsn: "Text Box 4",
      },
      { key: "az_140py", primaryName: "1a", primarySsn: "1c", spouseName: "1d", spouseSsn: "1f" },
      { key: "az_140nr", primaryName: "Your First Name", primarySsn: "Your SSN", spouseName: "Spouse First Name", spouseSsn: "Spouse SSN" },
    ];
    for (const c of cases) {
      const singleParsed = parseFiler(FILER);
      if (!singleParsed.ok || !singleParsed.filer) throw new Error("filer parse failed");
      const single = await loadDecrypted(c.key);
      const singleSummary = applyFilerToStateDocument(single, c.key, singleParsed.filer, false);
      expect(singleSummary.filledFields, `${c.key} single filled`).toBeGreaterThan(0);
      expect(fieldText(single, c.key, c.primaryName)).toContain("Testa");
      expect(fieldText(single, c.key, c.primarySsn).replace(/\D/g, "")).toContain("900123456");
      if (c.spouseName) expect(fieldText(single, c.key, c.spouseName)).not.toContain("Spouse");
      if (c.spouseSsn) expect(fieldText(single, c.key, c.spouseSsn).replace(/\D/g, "")).not.toContain("900987654");

      const jointParsed = parseFiler({ ...FILER, ...SPOUSE });
      if (!jointParsed.ok || !jointParsed.filer) throw new Error("joint filer parse failed");
      const joint = await loadDecrypted(c.key);
      const jointSummary = applyFilerToStateDocument(joint, c.key, jointParsed.filer, true);
      expect(jointSummary.filledFields, `${c.key} joint filled`).toBeGreaterThan(0);
      expect(fieldText(joint, c.key, c.primaryName)).toContain("Testa");
      if (c.spouseName) expect(fieldText(joint, c.key, c.spouseName)).toContain("Spouse");
      if (c.spouseSsn) expect(fieldText(joint, c.key, c.spouseSsn).replace(/\D/g, "")).toContain("900987654");
    }
  });
});

function sumOf(...amounts: number[]): number {
  return amounts.reduce((sum, amount) => sum + amount, 0);
}
