import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import {
  IN_IT40PNR_FIELDS,
  KY_740NP_FIELDS,
  mapInIt40PnrFields,
  mapKy740NpFields,
  mapNe1040nFields,
  NE_1040N_FIELDS,
} from "../../src/export/states/ne-ky-in-field-maps.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

type SupportedState = "NE" | "KY" | "IN";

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
  partYearRatio?: number,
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
        box16StateWagesCents: partYearRatio !== undefined ? Math.round(11_000_000 * partYearRatio) : 11_000_000,
        box17StateWithheldCents: withheldCents,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: estimatedCents },
    ...extra,
  };
}

const whole = (cents: number): string => String(Math.round(cents / 100));
const sumOf = (...amounts: number[]): number => sumSafeCents(amounts);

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
    whole(sumOf(s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0)),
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
  city: "Lincoln",
  state: "ne",
  zip: "685011234",
};
const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };

describe.skipIf(!hasRealAssets)("official 2025 NE 1040N KY 740-NP IN IT-40PNR AcroForm PDFs", () => {
  it("exposes every mapped field name on the real 2025 PDFs", async () => {
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; fields: readonly string[] }> = [
      { key: "ne_1040n", fields: [...Object.values(NE_1040N_FIELDS)] },
      { key: "ky_740np", fields: [...Object.values(KY_740NP_FIELDS)] },
      { key: "in_it40pnr", fields: [...Object.values(IN_IT40PNR_FIELDS).filter((f) => f !== IN_IT40PNR_FIELDS.marriedFilingSeparately)] },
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

  it("fills NE Form 1040N refund, balance-due, MFJ, and itemized cases", async () => {
    const F = NE_1040N_FIELDS;
    const refundInput = TaxReturnInputSchema.parse(makeInput("NE", 450_000, 50_000));
    const refundResult = calculateReturn(refundInput);
    const rs = stateOf(refundResult);
    expect(rs.code).toBe("NE");
    expect(rs.refundCents).toBeGreaterThan(0);
    const rm = mapNe1040nFields(refundInput, rs, refundResult);
    expect(rm.text[F.federalAgi]).toBe("110000");
    expect(rm.text[F.standardDeduction]).toBe("8600");
    expect(rm.text[F.deduction]).toBe("8600");
    expect(rm.text[F.personalExemptionsTotal]).toBe("1");
    expect(rm.text[F.personalExemptionCredit]).toBe("171");
    expectReconciled(
      "ne_1040n",
      rm.text,
      await (async () => {
        const filled = await fillOfficialIrsForms(refundInput, refundResult, loadRealTemplates());
        expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
        expect(filled.stateExports?.find((e) => e.code === "NE")).toMatchObject({ tier: "official", templateKeys: ["ne_1040n"] });
        return filledTextValues(filled.pdf);
      })(),
      { payments: F.totalPayments, tax: F.totalTaxPenalty, refund: F.refund, owed: F.amountOwed, taxable: F.taxableIncome },
      rs,
    );
    expect(Number(rm.text[F.deduction]) + Number(rm.text[F.taxableIncome])).toBe(
      Number(rm.text[F.federalAgi]) - Number(rm.text[F.adjustmentsDecreasing]),
    );

    const owedInput = TaxReturnInputSchema.parse(makeInput("NE", 100_000, 0));
    const owedResult = calculateReturn(owedInput);
    const os = stateOf(owedResult);
    expect(os.amountOwedCents).toBeGreaterThan(0);
    const om = mapNe1040nFields(owedInput, os, owedResult);
    expect(om.text[F.amountOwed]).toBe(whole(os.amountOwedCents));
    expect(om.text[F.refund]).toBe("0");
    expect(om.text[F.totalPayments]).toBe("1000");

    const mfjInput = TaxReturnInputSchema.parse(makeInput("NE", 450_000, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(mfjInput);
    const mm = mapNe1040nFields(mfjInput, stateOf(mfjResult), mfjResult);
    expect(mm.text[F.standardDeduction]).toBe("17200");
    expect(mm.text[F.personalExemptionsSpouse]).toBe("1");
    expect(mm.text[F.personalExemptionsTotal]).toBe("2");
    expect(mm.text[F.personalExemptionCredit]).toBe("342");

    const itemizedInput = TaxReturnInputSchema.parse(
      makeInput("NE", 450_000, 50_000, {
        scheduleA: {
          medicalExpensesCents: 3_000_000,
          realEstateTaxesCents: 0,
          stateAndLocalTaxesCents: 1_000_000,
          mortgageInterestCents: 2_000_000,
          charitableCashCents: 1_000_000,
          charitableNonCashCents: 0,
        },
      }),
    );
    const itemizedResult = calculateReturn(itemizedInput);
    const is_ = stateOf(itemizedResult);
    const im = mapNe1040nFields(itemizedInput, is_, itemizedResult);
    expect(Number(im.text[F.neItemized])).toBeGreaterThan(Number(im.text[F.standardDeduction]));
    expect(im.text[F.deduction]).toBe(im.text[F.neItemized]);
    expect(Number(im.text[F.federalAgi]) - Number(im.text[F.deduction]) - Number(im.text[F.adjustmentsDecreasing])).toBe(
      Number(im.text[F.taxableIncome]),
    );
    expect(im.warnings.some((warning) => warning.includes("NE_ITEMIZED_SALT_BUNDLED"))).toBe(true);
  });

  it("plans official Form 1040N + Schedule III for part-year and nonresident NE", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(
        makeInput(
          "NE",
          450_000,
          50_000,
          {
            partYearStates: [
              { state: "NE", residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.49589 },
            ],
          },
          0.49589,
        ),
      );
      const result = calculateReturn(input);
      const plan = planStatePdfExports(input, result).find((p) => p.code === "NE");
      expect(plan?.tier).toBe("official");
      expect(plan?.specs.map((spec) => spec.key)).toEqual(["ne_1040n", "ne_1040n_sch3"]);
      expect(plan?.acroformUnavailableReason).toBeUndefined();
    }
  });

  it("fills KY Form 740-NP part-year and nonresident refund and balance-due cases", async () => {
    const F = KY_740NP_FIELDS;
    const pyInput = TaxReturnInputSchema.parse(
      makeInput(
        "KY",
        200_000,
        25_000,
        {
          partYearStates: [
            {
              state: "KY",
              residency: "part_year",
              startDate: "2025-01-01",
              endDate: "2025-06-30",
              residentDays: 181,
              apportionmentRatio: 0.49589,
            },
          ],
        },
        0.49589,
      ),
    );
    const pyResult = calculateReturn(pyInput);
    const ps = stateOf(pyResult);
    expect(ps.formName).toBe("Form 740-NP");
    expect(ps.refundCents).toBeGreaterThan(0);
    expect(
      planStatePdfExports(pyInput, pyResult)
        .find((p) => p.code === "KY")
        ?.specs.map((s) => s.key),
    ).toEqual(["ky_740np"]);
    const pm = mapKy740NpFields(pyInput, ps, pyResult);
    expect(pm.text[F.federalAgi8]).toBe("110000");
    expect(pm.text[F.kyAgi9]).toBe(whole(ps.lines.find((l) => l.line === "9")?.amountCents ?? 0));
    expect(pm.text[F.standardDeduction10]).toBe("3270");
    expect(pm.text[F.percentage7]).toBe("49.59");
    expect(pm.text[F.grossTax14]).toBe(whole(ps.lines.find((l) => l.line === "12")?.amountCents ?? 0));
    expect(Number(pm.text[F.kyAgi9]) - Number(pm.text[F.standardDeduction10])).toBe(Number(pm.text[F.taxableIncome13]));
    const pyFilled = await fillStateOnly(pyInput, pyResult);
    expect(pyFilled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(pyFilled.stateExports?.find((e) => e.code === "KY")).toMatchObject({ tier: "official", templateKeys: ["ky_740np"] });
    expectReconciled(
      "ky_740np",
      pm.text,
      pyFilled.prefixedText(),
      { payments: F.totalPayments32, tax: F.totalTaxLiability28, refund: F.refund41, owed: F.amountOwed36, taxable: F.taxableIncome13 },
      ps,
    );

    const nrInput = TaxReturnInputSchema.parse(
      makeInput("KY", 50_000, 0, { partYearStates: [{ state: "KY", residency: "nonresident", apportionmentRatio: 0.42 }] }, 0.42),
    );
    const nrResult = calculateReturn(nrInput);
    const ns = stateOf(nrResult);
    expect(ns.amountOwedCents).toBeGreaterThan(0);
    const nm = mapKy740NpFields(nrInput, ns, nrResult);
    expect(nm.text[F.amountOwed36]).toBe(whole(ns.amountOwedCents));
    expect(nm.text[F.refund41]).toBe("0");
    expect(nm.text[F.percentage7]).toBe("42.00");

    const fullInput = TaxReturnInputSchema.parse(makeInput("KY", 450_000, 50_000));
    const fullResult = calculateReturn(fullInput);
    expect(
      planStatePdfExports(fullInput, fullResult)
        .find((p) => p.code === "KY")
        ?.specs.map((s) => s.key),
    ).toEqual(["ky_740"]);
  });

  it("fills IN Form IT-40PNR part-year, nonresident with county, and balance-due cases", async () => {
    const F = IN_IT40PNR_FIELDS;
    const pyInput = TaxReturnInputSchema.parse(
      makeInput(
        "IN",
        200_000,
        25_000,
        {
          partYearStates: [
            {
              state: "IN",
              residency: "part_year",
              startDate: "2025-01-01",
              endDate: "2025-06-30",
              residentDays: 181,
              apportionmentRatio: 0.49589,
            },
          ],
          inCounty: "Marion",
        },
        0.49589,
      ),
    );
    const pyResult = calculateReturn(pyInput);
    const ps = stateOf(pyResult);
    expect(ps.formName).toContain("IT-40PNR");
    expect(
      planStatePdfExports(pyInput, pyResult)
        .find((p) => p.code === "IN")
        ?.specs.map((s) => s.key),
    ).toEqual(["in_it40pnr"]);
    const pm = mapInIt40PnrFields(pyInput, ps, pyResult);
    expect(pm.text[F.indianaIncome]).toBe(whole(ps.lines.find((l) => l.line === "Sch A 37B")?.amountCents ?? 0));
    expect(pm.text[F.exemptions]).toBe(whole(ps.lines.find((l) => l.line === "Sch D 4")?.amountCents ?? 0));
    expect(pm.text[F.countyTax]).toBe(whole(ps.lines.find((l) => l.line === "9")?.amountCents ?? 0));
    expect(Number(pm.text[F.indianaIncome]) - Number(pm.text[F.exemptions])).toBe(Number(pm.text[F.adjustedGrossIncome]));
    expect(Number(pm.text[F.stateTax]) + Number(pm.text[F.countyTax])).toBe(Number(pm.text[F.totalTaxes]));
    const pyFilled = await fillStateOnly(pyInput, pyResult);
    expect(pyFilled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(pyFilled.stateExports?.find((e) => e.code === "IN")).toMatchObject({ tier: "official", templateKeys: ["in_it40pnr"] });
    expectReconciled(
      "in_it40pnr",
      pm.text,
      pyFilled.prefixedText(),
      { payments: F.totalCredits, tax: F.totalTaxes, refund: F.refund, owed: F.amountOwed, taxable: F.adjustedGrossIncome },
      ps,
    );

    const nrInput = TaxReturnInputSchema.parse(
      makeInput("IN", 100_000, 0, { partYearStates: [{ state: "IN", residency: "nonresident", apportionmentRatio: 0.42 }] }, 0.42),
    );
    const nrResult = calculateReturn(nrInput);
    const ns = stateOf(nrResult);
    expect(ns.amountOwedCents).toBeGreaterThan(0);
    const nm = mapInIt40PnrFields(nrInput, ns, nrResult);
    expect(nm.text[F.amountOwed]).toBe(whole(ns.amountOwedCents));
    expect(nm.text[F.refund]).toBe("0");
    expect(nm.text[F.countyTax]).toBe("0");

    const fullInput = TaxReturnInputSchema.parse(makeInput("IN", 450_000, 50_000, { inCounty: "Marion" }));
    const fullResult = calculateReturn(fullInput);
    expect(
      planStatePdfExports(fullInput, fullResult)
        .find((p) => p.code === "IN")
        ?.specs.map((s) => s.key),
    ).toEqual(["in_it40"]);
  });

  it("auto-fills filer identity on every new template, spouse only when joint", async () => {
    const cases: ReadonlyArray<{
      key: OfficialStateTemplateKey;
      primaryName: string;
      primarySsn: string;
      primarySsn2?: string;
      spouseName?: string;
      spouseSsn?: string;
    }> = [
      {
        key: "ne_1040n",
        primaryName: "Your First Name and Middle Initial",
        primarySsn: "Your Social Security Number",
        primarySsn2: "Your Social Security Number2",
        spouseName: "If a Joint Return Spouses First Name and Middle Initial",
        spouseSsn: "Spouses Social Security Number",
      },
      { key: "ky_740np", primaryName: "740NPTaxpayerName", primarySsn: "740NPTaxpayerSSN", spouseName: "740NPSpouseSSN" },
      {
        key: "in_it40pnr",
        primaryName: "Your First Name",
        primarySsn: "SSN 1",
        spouseName: "Spouse First Name",
        spouseSsn: "Spouse SSN 1",
      },
    ];
    for (const c of cases) {
      const singleParsed = parseFiler(FILER);
      if (!singleParsed.ok || !singleParsed.filer) throw new Error("filer parse failed");
      const single = await loadDecrypted(c.key);
      const singleSummary = applyFilerToStateDocument(single, c.key, singleParsed.filer, false);
      expect(singleSummary.filledFields, `${c.key} single filled`).toBeGreaterThan(0);
      const singlePrimary = fieldText(single, c.key, c.primaryName);
      expect(singlePrimary).toContain(c.key === "in_it40pnr" || c.key === "ne_1040n" ? "Testa" : "Syntheticson");
      expect(fieldText(single, c.key, c.primarySsn).replace(/\D/g, "")).toContain(c.key === "ky_740np" ? "900123456" : "900");
      if (c.primarySsn2) expect(fieldText(single, c.key, c.primarySsn2)).toContain("3456");
      if (c.spouseName && c.key !== "ky_740np") expect(fieldText(single, c.key, c.spouseName)).not.toContain("Spouse");
      if (c.spouseSsn) expect(fieldText(single, c.key, c.spouseSsn).replace(/\D/g, "")).not.toContain("900987654");

      const jointParsed = parseFiler({ ...FILER, ...SPOUSE });
      if (!jointParsed.ok || !jointParsed.filer) throw new Error("joint filer parse failed");
      const joint = await loadDecrypted(c.key);
      const jointSummary = applyFilerToStateDocument(joint, c.key, jointParsed.filer, true);
      expect(jointSummary.filledFields, `${c.key} joint filled`).toBeGreaterThan(0);
      expect(fieldText(joint, c.key, c.primaryName)).toContain(c.key === "ky_740np" ? "Syntheticson" : "Testa");
      if (c.key === "ky_740np") expect(fieldText(joint, c.key, c.spouseName!)).toContain("900987654");
      if (c.spouseSsn && c.key !== "ky_740np") expect(fieldText(joint, c.key, c.spouseSsn).replace(/\D/g, "")).toContain("900");
    }
  });

  it("checks the IN IT-40PNR married-filing-separately box only for MFS filers", () => {
    const F = IN_IT40PNR_FIELDS;
    const base: Partial<TaxReturnInputDraft> = {
      partYearStates: [
        {
          state: "IN",
          residency: "part_year",
          startDate: "2025-01-01",
          endDate: "2025-06-30",
          residentDays: 181,
          apportionmentRatio: 0.49589,
        },
      ],
      inCounty: "Marion",
    };
    const mfsInput = TaxReturnInputSchema.parse(makeInput("IN", 200_000, 25_000, { ...base, filingStatus: "mfs" }, 0.49589));
    const mfsResult = calculateReturn(mfsInput);
    expect(mfsResult.invariants).toEqual([]);
    expect(
      planStatePdfExports(mfsInput, mfsResult)
        .find((p) => p.code === "IN")
        ?.specs.map((s) => s.key),
    ).toEqual(["in_it40pnr"]);
    expect(mapInIt40PnrFields(mfsInput, stateOf(mfsResult), mfsResult).checkboxes[F.marriedFilingSeparately]).toBe(true);

    const singleInput = TaxReturnInputSchema.parse(makeInput("IN", 200_000, 25_000, { ...base }, 0.49589));
    const singleResult = calculateReturn(singleInput);
    expect(mapInIt40PnrFields(singleInput, stateOf(singleResult), singleResult).checkboxes[F.marriedFilingSeparately]).toBe(false);
  });

  it("puts the NE other-state credit on Line 19 (not Line 23) and splits excess refundable CDCC/EITC on Lines 42/44", () => {
    const F = NE_1040N_FIELDS;
    const ostcInput = TaxReturnInputSchema.parse(
      makeInput("NE", 450_000, 50_000, {
        partYearStates: [
          {
            state: "NE",
            residency: "full_year",
            otherStateCredits: [{ otherState: "CO", doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 200_000 }],
          },
          { state: "CO", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      }),
    );
    const ostcResult = calculateReturn(ostcInput);
    expect(ostcResult.invariants).toEqual([]);
    const neRow = ostcResult.stateReturns!.find((s) => s.code === "NE")!;
    const ostcCents = neRow.otherStateTaxCreditCents ?? 0;
    expect(ostcCents).toBeGreaterThan(0);
    const om = mapNe1040nFields(ostcInput, neRow, ostcResult);
    expect(om.text[F.otherStateCredit]).toBe(whole(ostcCents));
    expect(Number(om.text[F.totalNonrefundableCredits])).toBe(
      Number(om.text[F.personalExemptionCredit]) + Number(om.text[F.otherStateCredit]) + Number(om.text[F.cdccNonrefundable]),
    );
    expect(Number(om.text[F.taxBeforePersonalCredit]) - Number(om.text[F.totalNonrefundableCredits])).toBe(
      Number(om.text[F.taxAfterCredits]),
    );
    expect(Number(om.text[F.cdccNonrefundable])).toBe(0);

    const refundInput = TaxReturnInputSchema.parse(
      makeInput(
        "NE",
        50_000,
        0,
        {
          filingStatus: "hoh",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Employer",
              box1WagesCents: 2_000_000,
              box2FedWithheldCents: 100_000,
              state: "NE",
              box16StateWagesCents: 2_000_000,
              box17StateWithheldCents: 50_000,
            },
          ],
          dependentCareExpensesCents: 400_000,
          dependentCareQualifyingPersons: 1,
          earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        },
        undefined,
      ),
    );
    const refundResult = calculateReturn(refundInput);
    expect(refundResult.invariants).toEqual([]);
    const rs = stateOf(refundResult);
    const excessCents = rs.refundableCreditsCents ?? 0;
    expect(excessCents).toBeGreaterThan(0);
    const rm = mapNe1040nFields(refundInput, rs, refundResult);
    const expectedEitcCents = Number((BigInt(refundResult.federal.earnedIncomeCreditCents ?? 0) * 10n + 50n) / 100n);
    expect(rm.text[F.eitcRefundable]).toBe(whole(Math.min(expectedEitcCents, excessCents)));
    expect(Number(rm.text[F.cdccRefundable])).toBeGreaterThan(0);
    expect(Number(rm.text[F.cdccRefundable]) + Number(rm.text[F.eitcRefundable])).toBe(Number(whole(excessCents)));
    expect(rm.warnings.some((warning) => warning.includes("NE_CREDITS_BUNDLED"))).toBe(true);
    const halfDollarResult = { ...refundResult, federal: { ...refundResult.federal, earnedIncomeCreditCents: 50_500 } };
    const halfDollarState = { ...rs, refundableCreditsCents: 10_000 };
    const hm = mapNe1040nFields(refundInput, halfDollarState, halfDollarResult);
    expect(hm.text[F.eitcRefundable]).toBe("51");
    expect(hm.text[F.cdccRefundable]).toBe("49");
    expect(Number(hm.text[F.cdccRefundable]) + Number(hm.text[F.eitcRefundable])).toBe(100);
  });

  it("grosses up KY itemized deductions with exact integer math and reconciles Section B Line 34 to printed 33B/33A", async () => {
    const F = KY_740NP_FIELDS;
    const input = TaxReturnInputSchema.parse(
      makeInput(
        "KY",
        200_000,
        25_000,
        {
          ssa1099s: [{ box5NetBenefitsCents: 1_900_000 }],
          scheduleA: {
            medicalExpensesCents: 0,
            mortgageInterestCents: 2_000_000,
            stateAndLocalTaxesCents: 500_000,
            charitableCashCents: 1_000_000,
            charitableNonCashCents: 0,
          },
          partYearStates: [
            {
              state: "KY",
              residency: "part_year",
              startDate: "2025-01-01",
              endDate: "2025-06-30",
              residentDays: 181,
              apportionmentRatio: 0.49589,
            },
          ],
        },
        0.49589,
      ),
    );
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const s = stateOf(result);
    expect(s.lines.find((l) => l.line === "10")?.label).toContain("itemized");
    expect(result.federal.socialSecurityTaxableCents ?? 0).toBeGreaterThan(0);
    const m = mapKy740NpFields(input, s, result, input.partYearStates?.[0]);
    expect(Math.abs(Number(m.text[F.itemizedDeductions11]) - 30_000)).toBeLessThanOrEqual(1);
    expect(m.text[F.itemizedProrated12]).toBe(whole(s.lines.find((l) => l.line === "10")?.amountCents ?? 0));
    expect(Number(m.text[F.kyAgi9]) - Number(m.text[F.itemizedProrated12])).toBe(Number(m.text[F.taxableIncome13]));
    const printed33a = Number(m.text[F.sectionB33A]);
    const printed33b = Number(m.text[F.sectionB33B]);
    const expectedBps = Number((BigInt(printed33b) * 20_000n + BigInt(printed33a)) / (2n * BigInt(printed33a)));
    const expected34 = expectedBps >= 10_000 ? "100" : `${Math.floor(expectedBps / 100)}.${String(expectedBps % 100).padStart(2, "0")}`;
    expect(m.text[F.sectionB34]).toBe(expected34);
    expect(m.text[F.sectionB34]).not.toBe("100.00");
    expect((m.text[F.sectionB34] ?? "").length).toBeLessThanOrEqual(5);
    expect(m.text[F.sectionB34]).not.toBe(m.text[F.percentage7]);
    expect(m.warnings.some((warning) => warning.includes("KYNP_SECTION_B_PERCENTAGE_RECONCILED"))).toBe(true);
    const filled = await fillStateOnly(input, result);
    expectReconciled(
      "ky_740np",
      m.text,
      filled.prefixedText(),
      { payments: F.totalPayments32, tax: F.totalTaxLiability28, refund: F.refund41, owed: F.amountOwed36, taxable: F.taxableIncome13 },
      s,
    );
  });
});
