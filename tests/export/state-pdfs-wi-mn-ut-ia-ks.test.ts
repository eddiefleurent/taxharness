import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import { type OfficialStateTemplates, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import {
  IA_1040_FIELDS,
  KS_K40_FIELDS,
  mapIa1040Fields,
  mapKsK40Fields,
  mapUtTc40Fields,
  UT_TC40_FIELDS,
} from "../../src/export/states/ut-ia-ks-field-maps.js";
import { MN_M1_FIELDS, mapMnM1Fields, mapWiForm1Fields, WI_FORM1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import type { StateReturnResult } from "../../src/tax/states/client.js";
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

type StateCode = "WI" | "MN" | "UT" | "IA" | "KS";
type Mapper = (input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult) => { text: Record<string, string> };

interface StateCase {
  code: StateCode;
  key: OfficialStateTemplateKey;
  fields: readonly string[];
  map: Mapper;
  taxableField: string;
  refundField: string;
  owedField: string;
  withholdingField: string;
  creditField: string;
  jointCheckbox?: string;
  jointTextField?: string;
  jointTextValue: string;
}

const CASES: StateCase[] = [
  {
    code: "WI",
    key: "wi_form1",
    fields: Object.values(WI_FORM1_FIELDS),
    map: mapWiForm1Fields,
    taxableField: WI_FORM1_FIELDS.taxableIncome,
    refundField: WI_FORM1_FIELDS.refund,
    owedField: WI_FORM1_FIELDS.amountOwed,
    withholdingField: WI_FORM1_FIELDS.withholding,
    creditField: WI_FORM1_FIELDS.eitc,
    jointTextField: WI_FORM1_FIELDS.exemptionCount,
    jointTextValue: "2",
  },
  {
    code: "MN",
    key: "mn_m1",
    fields: Object.values(MN_M1_FIELDS),
    map: mapMnM1Fields,
    taxableField: MN_M1_FIELDS.taxableIncome,
    refundField: MN_M1_FIELDS.refund,
    owedField: MN_M1_FIELDS.amountOwed,
    withholdingField: MN_M1_FIELDS.withholding,
    creditField: MN_M1_FIELDS.refundableCredits,
    jointCheckbox: "checkifmarriedfilingjoint",
    jointTextValue: "",
  },
  {
    code: "UT",
    key: "ut_tc40",
    fields: Object.values(UT_TC40_FIELDS),
    map: mapUtTc40Fields,
    taxableField: UT_TC40_FIELDS.taxableIncome,
    refundField: UT_TC40_FIELDS.refund,
    owedField: UT_TC40_FIELDS.totalDue,
    withholdingField: UT_TC40_FIELDS.withholding,
    creditField: UT_TC40_FIELDS.taxpayerCredit,
    jointTextField: UT_TC40_FIELDS.filingStatus,
    jointTextValue: "2",
  },
  {
    code: "IA",
    key: "ia_1040",
    fields: Object.values(IA_1040_FIELDS),
    map: mapIa1040Fields,
    taxableField: IA_1040_FIELDS.iaTaxable,
    refundField: IA_1040_FIELDS.refund,
    owedField: IA_1040_FIELDS.totalAmountDue,
    withholdingField: IA_1040_FIELDS.withholding,
    creditField: IA_1040_FIELDS.eitc,
    jointTextField: IA_1040_FIELDS.personalCount,
    jointTextValue: "2",
  },
  {
    code: "KS",
    key: "ks_k40",
    fields: Object.values(KS_K40_FIELDS),
    map: mapKsK40Fields,
    taxableField: KS_K40_FIELDS.taxableIncome,
    refundField: KS_K40_FIELDS.refund,
    owedField: KS_K40_FIELDS.amountOwed,
    withholdingField: KS_K40_FIELDS.withholding,
    creditField: KS_K40_FIELDS.eitc,
    jointCheckbox: "filing status - married filing joint",
    jointTextField: KS_K40_FIELDS.jointCount,
    jointTextValue: "2",
  },
];

function makeInput(
  state: StateCode,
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

function creditInput(state: StateCode): TaxReturnInputDraft {
  return makeInput(state, 300_000, 0, {
    filingStatus: "mfj",
    primaryAge: 40,
    spouseAge: 38,
    primaryClaimable: false,
    spouseClaimable: false,
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: [{ qualifyingChildUnder17: true, age: 8 }],
    },
    dependentCareExpensesCents: 600_000,
    earnedIncomeCredit: { qualifyingChildrenCount: 1 },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 4_500_000,
        box2FedWithheldCents: 600_000,
        state,
        box16StateWagesCents: 4_500_000,
        box17StateWithheldCents: 300_000,
      },
    ],
  });
}

const whole = (cents: number): string => String(Math.round(cents / 100));
const num = (text: Record<string, string>, field: string): number => Number(text[field] ?? "0");

function stateOf(result: TaxCalculationResult): StateReturnResult {
  return (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
}

async function filledTextValues(pdf: Uint8Array, key: OfficialStateTemplateKey): Promise<Record<string, string>> {
  const doc = await PDFDocument.load(pdf, { parseSpeed: ParseSpeeds.Fastest });
  const values: Record<string, string> = {};
  for (const field of doc.getForm().getFields()) {
    if (field instanceof PDFTextField) values[field.getName()] = field.getText() ?? "";
  }
  return Object.fromEntries(
    Object.entries(values)
      .filter(([name]) => name.startsWith(`${key}.`))
      .map(([name, v]) => [name.slice(key.length + 1), v]),
  );
}

describe.skipIf(!hasRealAssets)("official 2025 WI MN UT IA KS AcroForm PDFs", () => {
  it("exposes every mapped field name on the real 2025 PDFs", async () => {
    for (const c of CASES) {
      const doc = await PDFDocument.load(readFileSync(resolve(FORMS_DIR, "states", `${c.key}.pdf`)), { ignoreEncryption: true });
      const names = new Set(
        doc
          .getForm()
          .getFields()
          .map((f) => f.getName()),
      );
      expect(names.size).toBeGreaterThan(0);
      for (const field of c.fields) expect(names.has(field), `${c.key} missing ${field}`).toBe(true);
    }
  });

  it("assembles the official WI packet with the same state values as the direct state fill", async () => {
    const c = CASES[0];
    if (!c) throw new Error("no case");
    const input = TaxReturnInputSchema.parse(makeInput(c.code, 800_000, 50_000));
    const result = calculateReturn(input);
    const packet = await fillOfficialIrsForms(input, result, loadRealTemplates());
    expect(packet.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
    expect(packet.stateExports?.find((e) => e.code === c.code)).toMatchObject({ tier: "official", templateKeys: [c.key] });
    expect(packet.stateForms?.[c.key] instanceof Uint8Array).toBe(true);
    const direct = (await fillStateOnly(input, result)).text(c.key);
    expect(await filledTextValues(packet.pdf, c.key)).toEqual(direct);
  }, 20_000);

  it("fills WI MN UT IA KS refund cases from the engine result", async () => {
    for (const c of CASES) {
      const input = TaxReturnInputSchema.parse(makeInput(c.code, 800_000, 50_000));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe(c.code);
      expect(s.refundCents, `${c.code} refund case`).toBeGreaterThan(0);
      const mapped = c.map(input, s, result);
      expect(mapped.text[c.taxableField]).toBe(whole(s.taxableIncomeCents));
      expect(mapped.text[c.withholdingField]).toBe("8000");
      expect(mapped.text[c.refundField]).toBe(whole(s.refundCents));
      expect(mapped.text[c.owedField]).toBe("0");
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === c.code)).toMatchObject({ tier: "official", templateKeys: [c.key] });
      expect(filled.keys.includes(c.key)).toBe(true);
      const values = filled.text(c.key);
      expect(values[c.taxableField]).toBe(whole(s.taxableIncomeCents));
      expect(values[c.refundField]).toBe(whole(s.refundCents));
    }
  }, 20_000);

  it("fills WI MN UT IA KS balance-due cases from the engine result", async () => {
    for (const c of CASES) {
      const input = TaxReturnInputSchema.parse(makeInput(c.code, 100_000, 0));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.amountOwedCents, `${c.code} owed case`).toBeGreaterThan(0);
      const mapped = c.map(input, s, result);
      expect(mapped.text[c.owedField]).toBe(whole(s.amountOwedCents));
      expect(mapped.text[c.refundField]).toBe("0");
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === c.code)?.fallback).toBeUndefined();
      expect(filled.keys.includes(c.key)).toBe(true);
    }
  }, 20_000);

  it("fills WI MN UT IA KS married-filing-jointly cases and gates joint markers", async () => {
    for (const c of CASES) {
      const input = TaxReturnInputSchema.parse(makeInput(c.code, 450_000, 50_000, { filingStatus: "mfj", primaryAge: 40, spouseAge: 38 }));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe(c.code);
      const mapped = c.map(input, s, result);
      expect(mapped.text[c.taxableField]).toBe(whole(s.taxableIncomeCents));
      expect(mapped.text[c.refundField]).toBe(whole(s.refundCents));
      expect(mapped.text[c.owedField]).toBe(whole(s.amountOwedCents));
      if (c.jointTextField) expect(mapped.text[c.jointTextField]).toBe(c.jointTextValue);
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === c.code)).toMatchObject({ tier: "official", templateKeys: [c.key] });
      if (c.jointCheckbox) {
        expect(filled.checked(c.key, c.jointCheckbox)).toBe(true);
      }
    }
  }, 20_000);

  it("fills WI MN UT IA KS credit cases with consistent printed arithmetic", async () => {
    for (const c of CASES) {
      const input = TaxReturnInputSchema.parse(creditInput(c.code));
      const result = calculateReturn(input);
      const s = stateOf(result);
      expect(s.code).toBe(c.code);
      expect(result.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
      const mapped = c.map(input, s, result);
      expect(num(mapped.text, c.creditField), `${c.code} credit field ${c.creditField}`).toBeGreaterThan(0);
      expect(mapped.text[c.taxableField]).toBe(whole(s.taxableIncomeCents));
      expect(mapped.text[c.refundField]).toBe(whole(s.refundCents));
      expect(mapped.text[c.owedField]).toBe(whole(s.amountOwedCents));
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
      expect(filled.stateExports?.find((e) => e.code === c.code)?.fallback).toBeUndefined();
      if (c.code === "WI") {
        const gross = num(mapped.text, WI_FORM1_FIELDS.tax);
        const credits = num(mapped.text, WI_FORM1_FIELDS.totalCredits);
        const net = num(mapped.text, WI_FORM1_FIELDS.netTax);
        expect(gross - credits).toBe(net);
        expect(
          num(mapped.text, WI_FORM1_FIELDS.itemizedCredit) +
            num(mapped.text, WI_FORM1_FIELDS.cdccCredit) +
            num(mapped.text, WI_FORM1_FIELDS.schoolRentCredit) +
            num(mapped.text, WI_FORM1_FIELDS.schoolPropCredit) +
            num(mapped.text, WI_FORM1_FIELDS.marriedCoupleCredit) +
            num(mapped.text, WI_FORM1_FIELDS.scheduleCrNonrefundable),
        ).toBe(credits);
        expect(num(mapped.text, WI_FORM1_FIELDS.totalPayments) - net).toBe(num(mapped.text, WI_FORM1_FIELDS.overpaid));
      }
      if (c.code === "MN") {
        expect(num(mapped.text, MN_M1_FIELDS.taxBeforeCredits) - num(mapped.text, MN_M1_FIELDS.nonrefundableCredits)).toBe(
          num(mapped.text, MN_M1_FIELDS.taxAfterNonrefundable),
        );
        expect(num(mapped.text, MN_M1_FIELDS.totalPayments) - num(mapped.text, MN_M1_FIELDS.totalTax)).toBe(
          num(mapped.text, MN_M1_FIELDS.refund),
        );
      }
      if (c.code === "UT") {
        expect(num(mapped.text, UT_TC40_FIELDS.afterExemptions) - num(mapped.text, UT_TC40_FIELDS.stateTaxInItemized)).toBe(
          num(mapped.text, UT_TC40_FIELDS.creditBase),
        );
        expect(
          Math.max(0, num(mapped.text, UT_TC40_FIELDS.taxAfterCredit) - num(mapped.text, UT_TC40_FIELDS.apportionableNonrefundable)),
        ).toBe(num(mapped.text, UT_TC40_FIELDS.afterApportionment));
      }
      if (c.code === "IA") {
        expect(num(mapped.text, IA_1040_FIELDS.iaTax) - num(mapped.text, IA_1040_FIELDS.exemptionCredit)).toBe(
          num(mapped.text, IA_1040_FIELDS.balanceAfterCredits),
        );
        expect(num(mapped.text, IA_1040_FIELDS.totalPayments) - num(mapped.text, IA_1040_FIELDS.totalWithContributions)).toBe(
          num(mapped.text, IA_1040_FIELDS.overpayment),
        );
      }
      if (c.code === "KS") {
        expect(Math.max(0, num(mapped.text, KS_K40_FIELDS.subtotal) - num(mapped.text, KS_K40_FIELDS.eitc))).toBe(
          num(mapped.text, KS_K40_FIELDS.totalTaxBalance),
        );
        expect(num(mapped.text, KS_K40_FIELDS.totalRefundable) - num(mapped.text, KS_K40_FIELDS.totalTaxBalance)).toBe(
          num(mapped.text, KS_K40_FIELDS.overpayment),
        );
      }
    }
  }, 20_000);

  it("does not check joint boxes for qualifying surviving spouses", async () => {
    for (const c of CASES) {
      const input = TaxReturnInputSchema.parse(
        makeInput(c.code, 450_000, 50_000, { filingStatus: "mfj", qualifyingSurvivingSpouse: true, primaryAge: 40, spouseAge: 38 }),
      );
      const result = calculateReturn(input);
      const s = stateOf(result);
      const mapped = c.map(input, s, result);
      if (c.code === "MN") expect(mapped.text[MN_M1_FIELDS.refund]).toBe(whole(s.refundCents));
      const filled = await fillStateOnly(input, result);
      expect(filled.warnings.filter((w) => w.includes("missing AcroForm"))).toEqual([]);
      if (c.jointCheckbox) {
        expect(filled.checked(c.key, c.jointCheckbox), `${c.code} QSS joint gate`).toBe(false);
      }
    }
  }, 20_000);

  it("uses official PY/NR templates for WI MN UT IA KS", () => {
    const promoted: Partial<Record<StateCode, OfficialStateTemplateKey[]>> = {
      WI: ["wi_form1npr"],
      MN: ["mn_m1", "mn_m1nr"],
      UT: ["ut_tc40", "ut_tc40b"],
      IA: ["ia_1040", "ia_126"],
      KS: ["ks_k40", "ks_s_partb"],
    };
    for (const c of CASES) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const input = TaxReturnInputSchema.parse(
          makeInput(c.code, 450_000, 50_000, {
            partYearStates: [
              { state: c.code, residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.49589 },
            ],
          }),
        );
        const result = calculateReturn(input);
        const plan = planStatePdfExports(input, result).find((p) => p.code === c.code);
        const expected = promoted[c.code];
        if (expected) {
          expect(plan?.tier).toBe("official");
          expect(plan?.specs.map((spec) => spec.key)).toEqual(expected);
          expect(plan?.acroformUnavailableReason).toBeUndefined();
        } else {
          expect(plan?.tier).toBe("worksheet");
          expect(plan?.specs).toEqual([]);
          expect(plan?.acroformUnavailableCode).toBe("STATE_ACROFORM_RESIDENCY_UNSUPPORTED");
        }
      }
    }
  });
});

describe("WI MN UT IA mapper arithmetic", () => {
  it("prints positive federal adjustments on IA line 1b that subtract from line 1a to reach line 1c", () => {
    const input = TaxReturnInputSchema.parse(makeInput("IA", 100_000, 0, { adjustmentsToIncomeCents: 250_000 }));
    const result = calculateReturn(input);
    const s = stateOf(result);
    expect(result.federal.adjustmentsCents).toBeGreaterThan(0);
    const mapped = mapIa1040Fields(input, s, result);
    expect(num(mapped.text, IA_1040_FIELDS.fedAdjustments)).toBe(Number(whole(result.federal.adjustmentsCents)));
    expect(num(mapped.text, IA_1040_FIELDS.fedTotalIncome) - num(mapped.text, IA_1040_FIELDS.fedAdjustments)).toBe(
      num(mapped.text, IA_1040_FIELDS.fedAgi),
    );
  });

  it("splits IA fractional cents exactly for positive and negative amounts", () => {
    const positiveInput = TaxReturnInputSchema.parse(
      makeInput("IA", 0, 0, {
        roundingMode: "cents",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 12_345,
            box2FedWithheldCents: 0,
            state: "IA",
            box16StateWagesCents: 12_345,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    const positiveResult = calculateReturn(positiveInput);
    const positiveMapped = mapIa1040Fields(positiveInput, stateOf(positiveResult), positiveResult);
    expect(positiveMapped.text[IA_1040_FIELDS.fedTotalIncome]).toBe("123");
    expect(positiveMapped.text[`${IA_1040_FIELDS.fedTotalIncome} (cents)`]).toBe("45");

    const negativeInput = TaxReturnInputSchema.parse(
      makeInput("IA", 0, 0, {
        roundingMode: "cents",
        form1099Ints: [{ id: "i1", payer: "Treasury", box1InterestCents: 10_050, box3UsTreasuryInterestCents: 10_050 }],
      }),
    );
    const negativeResult = calculateReturn(negativeInput);
    const negativeMapped = mapIa1040Fields(negativeInput, stateOf(negativeResult), negativeResult);
    expect(negativeMapped.text[IA_1040_FIELDS.iaModifications]).toBe("-100");
    expect(negativeMapped.text[`${IA_1040_FIELDS.iaModifications} (cents)`]).toBe("50");
  });

  it("gives a qualifying surviving spouse one $40 IA personal exemption credit amount and $20 for blind", () => {
    const input = TaxReturnInputSchema.parse(
      makeInput("IA", 100_000, 0, {
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        primaryAge: 40,
        spouseAge: 38,
        primaryBlind: true,
        spouseBlind: true,
      }),
    );
    const result = calculateReturn(input);
    const mapped = mapIa1040Fields(input, stateOf(result), result);
    expect(mapped.text[IA_1040_FIELDS.personalCount]).toBe("1");
    expect(mapped.text[IA_1040_FIELDS.personalAmount]).toBe("40");
    expect(mapped.text[IA_1040_FIELDS.seniorBlindCount]).toBe("1");
    expect(mapped.text[IA_1040_FIELDS.seniorBlindAmount]).toBe("20");
    expect(num(mapped.text, IA_1040_FIELDS.exemptionCredit)).toBeGreaterThanOrEqual(60);
  });

  it("puts the MN dependent exemption on line 5 so line 3 minus line 8 is taxable income", () => {
    const input = TaxReturnInputSchema.parse(creditInput("MN"));
    const result = calculateReturn(input);
    const s = stateOf(result);
    const mapped = mapMnM1Fields(input, s, result);
    expect(num(mapped.text, MN_M1_FIELDS.exemptions)).toBeGreaterThan(0);
    expect(num(mapped.text, MN_M1_FIELDS.fedAgi) - num(mapped.text, MN_M1_FIELDS.totalSubtractions)).toBe(
      num(mapped.text, MN_M1_FIELDS.taxableIncome),
    );
    expect(num(mapped.text, MN_M1_FIELDS.taxBeforeCredits) - num(mapped.text, MN_M1_FIELDS.nonrefundableCredits)).toBe(
      num(mapped.text, MN_M1_FIELDS.taxAfterNonrefundable),
    );
    expect(Math.max(0, num(mapped.text, MN_M1_FIELDS.taxAfterNonrefundable) - num(mapped.text, MN_M1_FIELDS.refundableCredits))).toBe(
      Number(whole(s.totalTaxCents)),
    );
    expect(num(mapped.text, MN_M1_FIELDS.refundableCredits)).toBeGreaterThanOrEqual(0);
    expect(num(mapped.text, MN_M1_FIELDS.totalPayments) - num(mapped.text, MN_M1_FIELDS.totalTax)).toBe(
      num(mapped.text, MN_M1_FIELDS.refund),
    );
  });

  it("maps MN M1M-1 additions and M1MT AMT into Form M1 lines 2, 3, 11, 12, 13, 15, and 19", () => {
    const input = TaxReturnInputSchema.parse(
      makeInput("MN", 1_000_000, 0, {
        isoBargainElementCents: 30_000_000,
        form1099Ints: [{ id: "m1", payer: "NY Muni", box1InterestCents: 0, box8TaxExemptInterestCents: 1_500_000, bondIssuerState: "NY" }],
      }),
    );
    const result = calculateReturn(input);
    const s = stateOf(result);
    const m1m1 = stateLineFor(s, "M1M-1");
    const m1mt = stateLineFor(s, "M1MT");
    expect(m1m1).toBeGreaterThan(0);
    expect(m1mt).toBeGreaterThan(0);
    const mapped = mapMnM1Fields(input, s, result);
    expect(mapped.text[MN_M1_FIELDS.additions]).toBe(whole(m1m1));
    expect(num(mapped.text, MN_M1_FIELDS.fedAgi) + num(mapped.text, MN_M1_FIELDS.additions)).toBe(
      num(mapped.text, MN_M1_FIELDS.afterAdditions),
    );
    expect(num(mapped.text, MN_M1_FIELDS.afterAdditions) - num(mapped.text, MN_M1_FIELDS.totalSubtractions)).toBe(
      num(mapped.text, MN_M1_FIELDS.taxableIncome),
    );
    expect(mapped.text[MN_M1_FIELDS.amt]).toBe(whole(m1mt));
    expect(num(mapped.text, MN_M1_FIELDS.tax) + num(mapped.text, MN_M1_FIELDS.amt)).toBe(num(mapped.text, MN_M1_FIELDS.afterAmt));
    expect(mapped.text[MN_M1_FIELDS.apportionedTax]).toBe(mapped.text[MN_M1_FIELDS.afterAmt]);
    expect(mapped.text[MN_M1_FIELDS.totalTax]).toBe(whole(s.totalTaxCents));
    expect(num(mapped.text, MN_M1_FIELDS.totalTax) - num(mapped.text, MN_M1_FIELDS.totalPayments)).toBe(
      num(mapped.text, MN_M1_FIELDS.amountOwed),
    );
  });

  it("keeps the UT initial credit at 6% of the credit base when the phaseout exceeds it", () => {
    const input = TaxReturnInputSchema.parse(
      makeInput("UT", 0, 0, {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 20_000_000,
            box2FedWithheldCents: 3_000_000,
            state: "UT",
            box16StateWagesCents: 20_000_000,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    const result = calculateReturn(input);
    const s = stateOf(result);
    const mapped = mapUtTc40Fields(input, s, result);
    expect(num(mapped.text, UT_TC40_FIELDS.phaseoutAmount)).toBeGreaterThan(num(mapped.text, UT_TC40_FIELDS.initialCredit));
    expect(num(mapped.text, UT_TC40_FIELDS.initialCredit)).toBeGreaterThan(0);
    expect(
      Math.abs(num(mapped.text, UT_TC40_FIELDS.initialCredit) - num(mapped.text, UT_TC40_FIELDS.creditBase) * 0.06),
    ).toBeLessThanOrEqual(1);
    expect(num(mapped.text, UT_TC40_FIELDS.taxpayerCredit)).toBe(Number(whole(stateLineFor(s, "4"))));
    expect(num(mapped.text, UT_TC40_FIELDS.taxpayerCredit)).toBe(0);
    expect(num(mapped.text, UT_TC40_FIELDS.afterExemptions) - num(mapped.text, UT_TC40_FIELDS.stateTaxInItemized)).toBe(
      num(mapped.text, UT_TC40_FIELDS.creditBase),
    );
  });

  it("puts WI child care and married-couple credits on lines 14 and 18", () => {
    const base = creditInput("WI");
    const input = TaxReturnInputSchema.parse({
      ...base,
      w2s: [
        ...(base.w2s ?? []),
        {
          id: "w2",
          owner: "spouse" as const,
          employer: "Synthetic Employer",
          box1WagesCents: 2_000_000,
          box2FedWithheldCents: 200_000,
          state: "WI" as const,
          box16StateWagesCents: 2_000_000,
          box17StateWithheldCents: 100_000,
        },
      ],
    });
    const result = calculateReturn(input);
    const s = stateOf(result);
    const mapped = mapWiForm1Fields(input, s, result);
    expect(num(mapped.text, WI_FORM1_FIELDS.cdccCredit)).toBeGreaterThan(0);
    expect(num(mapped.text, WI_FORM1_FIELDS.marriedCoupleCredit)).toBeGreaterThan(0);
    expect(
      num(mapped.text, WI_FORM1_FIELDS.itemizedCredit) +
        num(mapped.text, WI_FORM1_FIELDS.cdccCredit) +
        num(mapped.text, WI_FORM1_FIELDS.schoolPropCredit) +
        num(mapped.text, WI_FORM1_FIELDS.marriedCoupleCredit) +
        num(mapped.text, WI_FORM1_FIELDS.scheduleCrNonrefundable),
    ).toBe(num(mapped.text, WI_FORM1_FIELDS.totalCredits));
    expect(num(mapped.text, WI_FORM1_FIELDS.tax) - num(mapped.text, WI_FORM1_FIELDS.totalCredits)).toBe(
      num(mapped.text, WI_FORM1_FIELDS.netTax),
    );
  });
});

function stateLineFor(s: StateReturnResult, line: string): number {
  return s.lines.find((row) => row.line === line)?.amountCents ?? 0;
}
