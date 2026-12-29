import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { MD_505_FIELDS, mapMd505Fields } from "../../src/export/states/az-md-pynr-field-maps.js";
import {
  AZ_140_FIELDS,
  CO_DR0104_FIELDS,
  IN_IT40_FIELDS,
  mapAz140Fields,
  mapCoDr0104Fields,
  mapInIt40Fields,
} from "../../src/export/states/co-az-md-in-field-maps.js";
import { MD_502_FIELDS, mapMd502Fields } from "../../src/export/states/md-502-field-map.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { fillStateOnly } from "../helpers/state-only-fill.js";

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
  state: "CO" | "AZ" | "MD" | "IN",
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

describe.skipIf(!hasRealAssets)("official 2025 CO AZ MD IN AcroForm PDFs", () => {
  it("exposes every mapped field name on the real 2025 PDFs", async () => {
    const cases: ReadonlyArray<{ key: OfficialStateTemplateKey; fields: readonly string[] }> = [
      { key: "co_dr0104", fields: Object.values(CO_DR0104_FIELDS) },
      { key: "az_140", fields: Object.values(AZ_140_FIELDS) },
      { key: "md_502", fields: Object.values(MD_502_FIELDS) },
      { key: "in_it40", fields: Object.values(IN_IT40_FIELDS) },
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

  it("fills CO DR 0104 refund case from the engine result", async () => {
    const input = TaxReturnInputSchema.parse(makeInput("CO", 450_000, 50_000));
    const result = calculateReturn(input);
    const s = (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
    expect(s.code).toBe("CO");
    expect(s.refundCents).toBeGreaterThan(0);
    const mapped = mapCoDr0104Fields(input, s, result);
    expect(mapped.text[CO_DR0104_FIELDS.taxableIncome]).toBe(whole(s.taxableIncomeCents));
    expect(mapped.text[CO_DR0104_FIELDS.withholding]).toBe("4500");
    expect(mapped.text[CO_DR0104_FIELDS.estimatedPayments]).toBe("500");
    expect(mapped.text[CO_DR0104_FIELDS.refund]).toBe(whole(s.refundCents));
    expect(mapped.text[CO_DR0104_FIELDS.amountOwed]).toBe(whole(s.amountOwedCents));
    const filled = await fillOfficialIrsForms(input, result, loadRealTemplates());
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "CO")).toMatchObject({ tier: "official", templateKeys: ["co_dr0104"] });
    const doc = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
    const values: Record<string, string> = {};
    for (const field of doc.getForm().getFields()) if (field instanceof PDFTextField) values[field.getName()] = field.getText() ?? "";
    expect(values[`co_dr0104.${CO_DR0104_FIELDS.taxableIncome}`]).toBe(whole(s.taxableIncomeCents));
    expect(values[`co_dr0104.${CO_DR0104_FIELDS.refund}`]).toBe(whole(s.refundCents));
  });

  it("fills CO DR 0104 balance-due case from the engine result", async () => {
    const input = TaxReturnInputSchema.parse(makeInput("CO", 100_000, 0));
    const result = calculateReturn(input);
    const s = (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
    expect(s.amountOwedCents).toBeGreaterThan(0);
    const mapped = mapCoDr0104Fields(input, s, result);
    expect(mapped.text[CO_DR0104_FIELDS.amountOwed]).toBe(whole(s.amountOwedCents));
    expect(mapped.text[CO_DR0104_FIELDS.refund]).toBe("0");
    const filled = await fillStateOnly(input, result);
    expect(filled.stateExports?.find((e) => e.code === "CO")?.fallback).toBeUndefined();
    expect(filled.keys.includes("co_dr0104")).toBe(true);
  });

  it("fills AZ Form 140 refund case from the engine result", async () => {
    const input = TaxReturnInputSchema.parse(makeInput("AZ", 450_000, 50_000));
    const result = calculateReturn(input);
    const s = (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
    expect(s.code).toBe("AZ");
    expect(s.refundCents).toBeGreaterThan(0);
    const mapped = mapAz140Fields(input, s, result);
    expect(mapped.text[AZ_140_FIELDS.federalAgi]).toBe(whole(result.federal.agiCents));
    expect(mapped.text[AZ_140_FIELDS.taxableIncome]).toBe(whole(s.taxableIncomeCents));
    expect(mapped.text[AZ_140_FIELDS.withholding]).toBe("4500");
    expect(mapped.text[AZ_140_FIELDS.estimatedPayments]).toBe("500");
    expect(mapped.text[AZ_140_FIELDS.refund]).toBe(whole(s.refundCents));
    expect(mapped.text[AZ_140_FIELDS.amountOwed]).toBe("0");
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "AZ")).toMatchObject({ tier: "official", templateKeys: ["az_140"] });
  });

  it("fills AZ Form 140 balance-due case from the engine result", async () => {
    const input = TaxReturnInputSchema.parse(makeInput("AZ", 100_000, 0));
    const result = calculateReturn(input);
    const s = (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
    expect(s.amountOwedCents).toBeGreaterThan(0);
    const mapped = mapAz140Fields(input, s, result);
    expect(mapped.text[AZ_140_FIELDS.amountOwed]).toBe(whole(s.amountOwedCents));
    expect(mapped.text[AZ_140_FIELDS.taxDue]).toBe(whole(s.amountOwedCents));
    const filled = await fillStateOnly(input, result);
    expect(filled.stateExports?.find((e) => e.code === "AZ")?.fallback).toBeUndefined();
    expect(filled.keys.includes("az_140")).toBe(true);
  });

  it("fills MD Form 502 county local tax on line 28 and balance due", async () => {
    const input = TaxReturnInputSchema.parse(makeInput("MD", 450_000, 50_000, { mdCounty: "Montgomery" }));
    const result = calculateReturn(input);
    const s = (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
    expect(s.code).toBe("MD");
    expect(s.localTaxCents).toBeGreaterThan(0);
    expect(s.amountOwedCents).toBeGreaterThan(0);
    const mapped = mapMd502Fields(input, s, result);
    expect(mapped.text[MD_502_FIELDS.localTax]).toBe(whole(s.localTaxCents ?? 0));
    expect(mapped.text[MD_502_FIELDS.localTax]).toBe("3362");
    expect(mapped.text[MD_502_FIELDS.stateTaxAfterCredits]).toBe("4950");
    expect(mapped.text[MD_502_FIELDS.totalTax]).toBe(whole(s.totalTaxCents));
    expect(mapped.text[MD_502_FIELDS.balanceDue]).toBe(whole(s.amountOwedCents));
    expect(mapped.text[MD_502_FIELDS.totalAmountDue]).toBe(whole(s.amountOwedCents));
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "MD")).toMatchObject({ tier: "official", templateKeys: ["md_502"] });
    const values = filled.prefixedText();
    expect(values[`md_502.${MD_502_FIELDS.localTax}`]).toBe(whole(s.localTaxCents ?? 0));
  });

  it("fills MD Form 502 refund case", async () => {
    const input = TaxReturnInputSchema.parse(makeInput("MD", 800_000, 50_000, { mdCounty: "Montgomery" }));
    const result = calculateReturn(input);
    const s = (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
    expect(s.refundCents).toBeGreaterThan(0);
    const mapped = mapMd502Fields(input, s, result);
    expect(mapped.text[MD_502_FIELDS.refund]).toBe(whole(s.refundCents));
    expect(mapped.text[MD_502_FIELDS.balanceDue]).toBe("0");
    const filled = await fillStateOnly(input, result);
    expect(filled.stateExports?.find((e) => e.code === "MD")?.fallback).toBeUndefined();
  });

  it("fills IN IT-40 county tax on line 9 and balance due", async () => {
    const input = TaxReturnInputSchema.parse(makeInput("IN", 450_000, 50_000, { inCounty: "Marion" }));
    const result = calculateReturn(input);
    const s = (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
    expect(s.code).toBe("IN");
    expect(s.localTaxCents).toBeGreaterThan(0);
    expect(s.amountOwedCents).toBeGreaterThan(0);
    const mapped = mapInIt40Fields(input, s, result);
    expect(mapped.text[IN_IT40_FIELDS.countyTax]).toBe(whole(s.localTaxCents ?? 0));
    expect(mapped.text[IN_IT40_FIELDS.countyTax]).toBe("2202");
    expect(mapped.text[IN_IT40_FIELDS.stateTax]).toBe("3270");
    expect(mapped.text[IN_IT40_FIELDS.totalTaxes]).toBe(whole(s.totalTaxCents));
    expect(mapped.text[IN_IT40_FIELDS.amountOwed]).toBe(whole(s.amountOwedCents));
    const filled = await fillStateOnly(input, result);
    expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(filled.stateExports?.find((e) => e.code === "IN")).toMatchObject({ tier: "official", templateKeys: ["in_it40"] });
    const values = filled.prefixedText();
    expect(values[`in_it40.${IN_IT40_FIELDS.countyTax}`]).toBe(whole(s.localTaxCents ?? 0));
  });

  it("fills IN IT-40 refund case", async () => {
    const input = TaxReturnInputSchema.parse(makeInput("IN", 600_000, 50_000, { inCounty: "Marion" }));
    const result = calculateReturn(input);
    const s = (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
    expect(s.refundCents).toBeGreaterThan(0);
    const mapped = mapInIt40Fields(input, s, result);
    expect(mapped.text[IN_IT40_FIELDS.refund]).toBe(whole(s.refundCents));
    expect(mapped.text[IN_IT40_FIELDS.amountOwed]).toBe("0");
    const filled = await fillStateOnly(input, result);
    expect(filled.stateExports?.find((e) => e.code === "IN")?.fallback).toBeUndefined();
  });

  it("uses official DR 0104 and DR 0104PN for part-year and nonresident CO", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(
        makeInput("CO", 450_000, 50_000, {
          partYearStates: [
            { state: "CO", residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.49589 },
          ],
        }),
      );
      const result = calculateReturn(input);
      const plan = planStatePdfExports(input, result).find((p) => p.code === "CO");
      expect(plan?.tier).toBe("official");
      expect(plan?.specs.map((spec) => spec.key)).toEqual(["co_dr0104", "co_dr0104pn"]);
      expect(plan?.acroformUnavailableReason).toBeUndefined();
    }
  });

  it("uses the official IN IT-40PNR for part-year and nonresident IN", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      const input = TaxReturnInputSchema.parse(
        makeInput("IN", 450_000, 50_000, {
          partYearStates: [
            { state: "IN", residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.49589 },
          ],
        }),
      );
      const result = calculateReturn(input);
      const plan = planStatePdfExports(input, result).find((p) => p.code === "IN");
      expect(plan?.tier).toBe("official");
      expect(plan?.specs.map((spec) => spec.key)).toEqual(["in_it40pnr"]);
    }
  });
});

describe("Maryland Form 502 and Form 505 additions mapping", () => {
  it("maps resident MD Form 502 muni interest, PTET add-back, and Treasury subtraction", () => {
    const input = TaxReturnInputSchema.parse(
      makeInput("MD", 600_000, 0, {
        mdCounty: "Montgomery",
        form1099Ints: [
          { id: "muni", payer: "Muni Fund", box1InterestCents: 0, box8TaxExemptInterestCents: 500_000, state: "NY" },
          { id: "ust", payer: "TreasuryDirect", box1InterestCents: 0, box3UsTreasuryInterestCents: 300_000 },
        ],
        k1s: [
          {
            id: "k1",
            entityName: "MD Pass-Through LLC",
            entityType: "P",
            nonpassiveIncomeCents: 0,
            ptetElections: [{ state: "MD", entityPtetPaidCents: 400_000, ownerCreditCents: 400_000 }],
          },
        ],
      }),
    );
    const result = calculateReturn(input);
    const s = result.stateReturns?.[0] ?? result.state;
    expect(s.lines.find((l) => l.line === "3")?.amountCents).toBe(500_000);
    expect(s.lines.find((l) => l.line === "PTET-ADD")?.amountCents).toBe(400_000);
    const mapped = mapMd502Fields(input, s, result);
    expect(mapped.text[MD_502_FIELDS.federalAgi]).toBe("113000");
    expect(mapped.text[MD_502_FIELDS.muniInterestAddition]).toBe("5000");
    expect(mapped.text[MD_502_FIELDS.otherAdditions]).toBe("4000");
    expect(mapped.text[MD_502_FIELDS.additionsTotal]).toBe("9000");
    expect(mapped.text[MD_502_FIELDS.additionsAndAgi]).toBe("122000");
    expect(mapped.text[MD_502_FIELDS.subtractionsTotal]).toBe("3000");
    expect(mapped.text[MD_502_FIELDS.mdAgi]).toBe("119000");
    expect(Number(mapped.text[MD_502_FIELDS.additionsAndAgi]) - Number(mapped.text[MD_502_FIELDS.subtractionsTotal])).toBe(
      Number(mapped.text[MD_502_FIELDS.mdAgi]),
    );
  });

  it("maps part-year MD Form 502 additions and keeps Enter 7 - Enter 15 = Enter 16", () => {
    const input = TaxReturnInputSchema.parse(
      makeInput("MD", 400_000, 0, {
        mdCounty: "Montgomery",
        form1099Ints: [{ id: "muni", payer: "Muni Fund", box1InterestCents: 0, box8TaxExemptInterestCents: 500_000, state: "NY" }],
        k1s: [
          {
            id: "k1",
            entityName: "MD Pass-Through LLC",
            entityType: "P",
            nonpassiveIncomeCents: 0,
            ptetElections: [{ state: "MD", entityPtetPaidCents: 200_000, ownerCreditCents: 200_000 }],
          },
        ],
        partYearStates: [
          {
            state: "MD",
            residency: "part_year",
            startDate: "2025-01-01",
            endDate: "2025-06-30",
            residentDays: 181,
            apportionmentRatio: 0.5,
          },
        ],
      }),
    );
    const result = calculateReturn(input);
    const s = result.stateReturns?.[0] ?? result.state;
    expect(s.lines.find((l) => l.line === "3")?.amountCents).toBe(500_000);
    expect(s.lines.find((l) => l.line === "PTET-ADD")?.amountCents).toBe(200_000);
    const mapped = mapMd502Fields(input, s, result, input.partYearStates?.[0]);
    expect(mapped.text[MD_502_FIELDS.muniInterestAddition]).toBe("5000");
    expect(mapped.text[MD_502_FIELDS.otherAdditions]).toBe("2000");
    expect(mapped.text[MD_502_FIELDS.additionsTotal]).toBe("7000");
    expect(mapped.text[MD_502_FIELDS.additionsAndAgi]).toBe("117000");
    expect(Number(mapped.text[MD_502_FIELDS.additionsAndAgi]) - Number(mapped.text[MD_502_FIELDS.subtractionsTotal])).toBe(
      Number(mapped.text[MD_502_FIELDS.mdAgi]),
    );
  });

  it("maps nonresident MD Form 505 additions on Lines 19, 20, 21, and 24", () => {
    const input = TaxReturnInputSchema.parse(
      makeInput("MD", 300_000, 0, {
        form1099Ints: [{ id: "muni", payer: "Muni Fund", box1InterestCents: 0, box8TaxExemptInterestCents: 500_000, state: "VA" }],
        k1s: [
          {
            id: "k1",
            entityName: "MD Pass-Through LLC",
            entityType: "P",
            nonpassiveIncomeCents: 0,
            ptetElections: [{ state: "MD", entityPtetPaidCents: 300_000, ownerCreditCents: 300_000 }],
          },
        ],
        partYearStates: [{ state: "MD", residency: "nonresident", apportionmentRatio: 0.5 }],
      }),
    );
    const result = calculateReturn(input);
    const s = result.stateReturns?.[0] ?? result.state;
    expect(s.formName).toBe("Form 505");
    expect(s.lines.find((l) => l.line === "3")?.amountCents).toBe(500_000);
    expect(s.lines.find((l) => l.line === "PTET-ADD")?.amountCents).toBe(300_000);
    const mapped = mapMd505Fields(input, s, result);
    expect(mapped.text[MD_505_FIELDS.agiFederal17]).toBe("110000");
    expect(mapped.text[MD_505_FIELDS.otherAdditions19]).toBe("8000");
    expect(mapped.text[MD_505_FIELDS.additionsTotal20]).toBe("8000");
    expect(mapped.text[MD_505_FIELDS.federalPlusAdditions21]).toBe("118000");
    expect(Number(mapped.text[MD_505_FIELDS.federalPlusAdditions21]) - Number(mapped.text[MD_505_FIELDS.subtractionsTotal24])).toBe(
      Number(mapped.text[MD_505_FIELDS.mdAgiBeforeNonMd25]),
    );
  });

  it("omits optional MD 502 and MD 505 addition fields when additions are zero", () => {
    const resInput = TaxReturnInputSchema.parse(makeInput("MD", 500_000, 0, { mdCounty: "Montgomery" }));
    const resResult = calculateReturn(resInput);
    const resMapped = mapMd502Fields(resInput, resResult.stateReturns?.[0] ?? resResult.state, resResult);
    expect(resMapped.text[MD_502_FIELDS.muniInterestAddition]).toBeUndefined();
    expect(resMapped.text[MD_502_FIELDS.otherAdditions]).toBeUndefined();
    expect(resMapped.text[MD_502_FIELDS.additionsTotal]).toBe("0");
    expect(resMapped.text[MD_502_FIELDS.additionsAndAgi]).toBe("110000");

    const nrInput = TaxReturnInputSchema.parse(
      makeInput("MD", 300_000, 0, { partYearStates: [{ state: "MD", residency: "nonresident", apportionmentRatio: 0.5 }] }),
    );
    const nrResult = calculateReturn(nrInput);
    const nrMapped = mapMd505Fields(nrInput, nrResult.stateReturns?.[0] ?? nrResult.state, nrResult);
    expect(nrMapped.text[MD_505_FIELDS.otherAdditions19]).toBeUndefined();
    expect(nrMapped.text[MD_505_FIELDS.additionsTotal20]).toBeUndefined();
    expect(nrMapped.text[MD_505_FIELDS.federalPlusAdditions21]).toBe("110000");
  });
});
