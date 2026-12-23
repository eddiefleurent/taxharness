import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { FORM_1116_FIELDS, mapForm1116Fields } from "../../src/export/federal/irs-field-maps.js";
import { planSupportingForms } from "../../src/export/federal/supporting-forms.js";
import { ExportReconciliationError, reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import { buildFilingTransferSheet, type FilingLine } from "../../src/export/transfer-sheet.js";
import { type RoundingMode, type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runAsyncProperty, runProperty, type SeededRng } from "../helpers/property-harness.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const REQUIRED_KEYS = ["f1040", "f1040s3", "f1116"] as const;
const HAS_TEMPLATES = REQUIRED_KEYS.every((key) => existsSync(resolve(FORMS_DIR, `${key}.pdf`)));

type Shape =
  "passive-only" | "general-only" | "two-basket" | "passive-prior-general-current" | "general-prior-passive-current" | "passive-prior-only";

const BASKET_COUNT: Record<Shape, number> = {
  "passive-only": 1,
  "general-only": 1,
  "two-basket": 2,
  "passive-prior-general-current": 2,
  "general-prior-passive-current": 2,
  "passive-prior-only": 1,
};

type Basket = NonNullable<TaxCalculationResult["federal"]["form1116"]>;

interface ExportCase {
  shape: Shape;
  draft: TaxReturnInputDraft;
}

function roundForMode(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const abs = BigInt(Math.abs(cents));
  const rounded = Number(((abs + 50n) / 100n) * 100n);
  return cents < 0 ? -rounded : rounded;
}

function parseCents(text: string | undefined): bigint {
  if (!text) return 0n;
  const neg = text.startsWith("-") || text.startsWith("(");
  const [whole = "0", frac = ""] = text.replace(/[-(),]/g, "").split(".");
  const cents = BigInt(whole || "0") * 100n + BigInt(`${frac}00`.slice(0, 2));
  return neg ? -cents : cents;
}

function generated(rng: SeededRng, shape: Shape): ExportCase {
  const wagesCents = rng.int(60_000, 220_000) * 100 + rng.pick([0, 49, 50, 51, 99]);
  const passiveIncomeCents = rng.int(4_000, 40_000) * 100 + rng.pick([0, 49, 50, 51, 99]);
  const passiveTaxCents = rng.int(200, 5_000) * 100 + rng.pick([0, 49, 50, 51, 99]);
  const generalIncomeCents = rng.int(4_000, 40_000) * 100 + rng.pick([0, 49, 50, 51, 99]);
  const generalTaxCents = rng.int(200, 5_000) * 100 + rng.pick([0, 49, 50, 51, 99]);
  const withPassive = shape !== "general-only";
  const withGeneral = shape !== "passive-only";
  return {
    shape,
    draft: {
      taxYear: 2025,
      filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
      roundingMode: rng.pick(ROUNDING_MODES),
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
      ...(withPassive
        ? {
            form1099Divs: [
              {
                id: "d",
                payer: "IntlOrdFund",
                box1aOrdinaryDividendsCents: passiveIncomeCents,
                box1bQualifiedDividendsCents: 0,
                box7ForeignTaxPaidCents: passiveTaxCents,
                foreignPassiveIncomeCents: passiveIncomeCents,
              },
            ],
          }
        : {}),
      ...(withGeneral ? { foreignGeneralIncomeCents: generalIncomeCents, foreignGeneralTaxPaidCents: generalTaxCents } : {}),
    },
  };
}

function priorCarryforwardGenerated(rng: SeededRng, shape: Shape): ExportCase {
  const jitter = () => rng.pick([0, 49, 50, 51, 99]);
  const wagesCents = rng.int(70_000, 220_000) * 100 + jitter();
  const passiveIncomeCents = rng.int(80_000, 180_000) * 100 + jitter();
  const passivePriorCents = rng.int(100, 400) * 100 + jitter();
  const passiveCurrentTaxCents = rng.int(200, 5_000) * 100 + jitter();
  const generalIncomeCents = rng.int(80_000, 180_000) * 100 + jitter();
  const generalPriorCents = rng.int(100, 400) * 100 + jitter();
  const generalCurrentTaxCents = rng.int(200, 5_000) * 100 + jitter();
  const passiveCurrent = shape === "general-prior-passive-current";
  const generalCurrent = shape !== "general-prior-passive-current";
  const withGeneral = shape !== "passive-prior-only";
  return {
    shape,
    draft: {
      taxYear: 2025,
      filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
      roundingMode: rng.pick(ROUNDING_MODES),
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "d",
          payer: "IntlOrdFund",
          box1aOrdinaryDividendsCents: passiveIncomeCents,
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: passiveCurrent ? passiveCurrentTaxCents : 0,
          foreignPassiveIncomeCents: passiveIncomeCents,
        },
      ],
      priorForeignTaxCreditCarryforwardCents: passiveCurrent ? 0 : passivePriorCents,
      ...(withGeneral
        ? {
            foreignGeneralIncomeCents: generalIncomeCents,
            foreignGeneralTaxPaidCents: generalCurrent ? generalCurrentTaxCents : 0,
            priorForeignGeneralTaxCreditCarryforwardCents: generalCurrent ? 0 : generalPriorCents,
          }
        : {}),
    },
  };
}

function lineKey(line: FilingLine): string {
  return `${line.form}::${line.line}`;
}

function sheetAmount(lines: readonly FilingLine[], form: string, line: string): number {
  const found = lines.find((entry) => entry.form === form && entry.line === line);
  if (!found) throw new Error(`missing transfer-sheet line ${form} ${line}`);
  return found.amountCents;
}

function expectedBaskets(result: TaxCalculationResult) {
  const { federal } = result;
  const active = (basket: Basket | undefined) =>
    basket && (basket.foreignTaxPaidCents > 0 || basket.priorCarryforwardCents > 0 || basket.carryforwardOutCents > 0) ? basket : undefined;
  const passive = active(federal.form1116);
  const general = active(federal.form1116General);
  const count = Number(!!passive) + Number(!!general);
  const formName = (category: "Passive" | "General") => (count > 1 ? `Form 1116 (${category})` : "Form 1116");
  return [
    ...(passive ? [{ category: "Passive" as const, form: formName("Passive"), basket: passive }] : []),
    ...(general ? [{ category: "General" as const, form: formName("General"), basket: general }] : []),
  ];
}

function checkTransferSheet(result: TaxCalculationResult, caseShape: Shape): void {
  const lines = buildFilingTransferSheet(result);
  const keys = lines.map(lineKey);
  expect(new Set(keys).size).toBe(keys.length);
  const baskets = expectedBaskets(result);
  expect(baskets.length).toBe(BASKET_COUNT[caseShape]);
  let printedLine35 = 0;
  for (const { form, basket } of baskets) {
    expect(sheetAmount(lines, form, "17")).toBe(basket.netForeignPassiveIncomeCents);
    expect(sheetAmount(lines, form, "21")).toBe(basket.limitationCents);
    expect(sheetAmount(lines, form, "35 (Sch 3 L1)")).toBe(basket.allowedCreditCents);
    printedLine35 += basket.allowedCreditCents;
    const carry = lines.find((entry) => entry.form === form && entry.line === "Carryfwd");
    if (basket.carryforwardOutCents > 0) {
      expect(carry?.amountCents).toBe(basket.carryforwardOutCents);
    } else {
      expect(carry).toBeUndefined();
    }
  }
  expect(printedLine35).toBe(result.federal.foreignTaxCreditCents);
  expect(sheetAmount(lines, "Form 1040", "Sch 3 L1")).toBe(result.federal.foreignTaxCreditCents);
}

const PART_FOUR_FIELDS = [
  FORM_1116_FIELDS.line25Section951aCredit,
  FORM_1116_FIELDS.line26ForeignBranchCredit,
  FORM_1116_FIELDS.line27PassiveCredit,
  FORM_1116_FIELDS.line28GeneralCredit,
  FORM_1116_FIELDS.line32TotalCredits,
  FORM_1116_FIELDS.line33SmallerCredit,
  FORM_1116_FIELDS.line34BoycottReduction,
  FORM_1116_FIELDS.line35ForeignTaxCredit,
] as const;

function checkMappedFields(input: TaxReturnInput, result: TaxCalculationResult, shape: Shape): void {
  const mode = result.federal.roundingMode;
  const values = mapForm1116Fields(input, result);
  expect(values.divergence).toBeUndefined();
  const baskets = expectedBaskets(result);
  const copies = [values, ...(values.extraCopies ?? []).map((copy) => copy.values)];
  expect(copies.length).toBe(BASKET_COUNT[shape]);
  for (const [index, basket] of baskets.entries()) {
    const copy = copies[index]!;
    const category = basket.category === "Passive" ? FORM_1116_FIELDS.categoryPassive : FORM_1116_FIELDS.categoryGeneral;
    expect(copy.checkboxes[category]).toBe(true);
    expect(parseCents(copy.text[FORM_1116_FIELDS.line1aTotal])).toBe(BigInt(roundForMode(basket.basket.foreignPassiveIncomeCents, mode)));
    expect(parseCents(copy.text[FORM_1116_FIELDS.line21Limitation])).toBe(BigInt(roundForMode(basket.basket.limitationCents, mode)));
    expect(parseCents(copy.text[FORM_1116_FIELDS.line24PassiveCredit])).toBe(BigInt(roundForMode(basket.basket.allowedCreditCents, mode)));
    if (index > 0) {
      for (const field of PART_FOUR_FIELDS) {
        expect(copy.text[field]).toBeUndefined();
      }
    }
  }
  const primary = copies[0]!;
  const passiveBasket = baskets.find((b) => b.category === "Passive");
  const generalBasket = baskets.find((b) => b.category === "General");
  expect(primary.text[FORM_1116_FIELDS.line25Section951aCredit]).toBeUndefined();
  expect(primary.text[FORM_1116_FIELDS.line26ForeignBranchCredit]).toBeUndefined();
  if (passiveBasket) {
    expect(parseCents(primary.text[FORM_1116_FIELDS.line27PassiveCredit])).toBe(
      BigInt(roundForMode(passiveBasket.basket.allowedCreditCents, mode)),
    );
  } else {
    expect(primary.text[FORM_1116_FIELDS.line27PassiveCredit]).toBeUndefined();
  }
  if (generalBasket) {
    expect(parseCents(primary.text[FORM_1116_FIELDS.line28GeneralCredit])).toBe(
      BigInt(roundForMode(generalBasket.basket.allowedCreditCents, mode)),
    );
  } else {
    expect(primary.text[FORM_1116_FIELDS.line28GeneralCredit]).toBeUndefined();
  }
  expect(parseCents(primary.text[FORM_1116_FIELDS.line32TotalCredits])).toBe(
    BigInt(roundForMode(result.federal.foreignTaxCreditCents, mode)),
  );
  expect(parseCents(primary.text[FORM_1116_FIELDS.line35ForeignTaxCredit])).toBe(
    BigInt(roundForMode(result.federal.foreignTaxCreditCents, mode)),
  );
  expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1116: copies } })).not.toThrow();
  if (BASKET_COUNT[shape] === 2) {
    expect(values.extraCopies?.[0]?.suffix).toBe("general");
  } else {
    expect(values.extraCopies).toBeUndefined();
  }
}

interface Calculated {
  input: TaxReturnInput;
  result: TaxCalculationResult;
}

function calculate(draft: TaxReturnInputDraft): Calculated {
  const input = TaxReturnInputSchema.parse(draft);
  return { input, result: calculateReturn(input) };
}

const ALL_SHAPES = [
  "passive-only",
  "general-only",
  "two-basket",
  "passive-prior-general-current",
  "general-prior-passive-current",
  "passive-prior-only",
] as const satisfies readonly Shape[];

const CASE_SEEDS: Record<Shape, number> = {
  "passive-only": 0x1116_9101,
  "general-only": 0x1116_9102,
  "two-basket": 0x1116_9103,
  "passive-prior-general-current": 0x1116_9104,
  "general-prior-passive-current": 0x1116_9105,
  "passive-prior-only": 0x1116_9106,
};

const PRIOR_SHAPES: readonly Shape[] = ["passive-prior-general-current", "general-prior-passive-current", "passive-prior-only"];

function caseFor(rng: SeededRng, shape: Shape): ExportCase {
  return PRIOR_SHAPES.includes(shape) ? priorCarryforwardGenerated(rng, shape) : generated(rng, shape);
}

function priorCategory(shape: Shape): "Passive" | "General" | undefined {
  if (shape === "passive-prior-general-current" || shape === "passive-prior-only") return "Passive";
  if (shape === "general-prior-passive-current") return "General";
  return undefined;
}

function checkPriorCarryforwardBaskets(input: TaxReturnInput, result: TaxCalculationResult, shape: Shape): void {
  const { federal } = result;
  const expected = priorCategory(shape);
  if (!expected) return;
  const passive = federal.form1116;
  const general = federal.form1116General;
  const basket = expected === "Passive" ? passive : general;
  if (!basket) throw new Error(`${shape}: expected an active ${expected} basket`);
  expect(basket.foreignTaxPaidCents).toBe(0);
  expect(basket.priorCarryforwardCents).toBeGreaterThan(0);
  expect(basket.carryforwardOutCents).toBe(0);
  expect(basket.allowedCreditCents).toBe(basket.priorCarryforwardCents);
  const current = expected === "Passive" ? general : passive;
  if (current) expect(current.foreignTaxPaidCents).toBeGreaterThan(0);
  const expectedCredit = (passive?.allowedCreditCents ?? 0) + (general?.allowedCreditCents ?? 0);
  expect(federal.foreignTaxCreditCents).toBe(expectedCredit);
  expect(buildFilingTransferSheet(result).find((line) => line.form === "Form 1040" && line.line === "Sch 3 L1")?.amountCents).toBe(
    expectedCredit,
  );
  const plan = planSupportingForms(input, result, { f1040s3: new Uint8Array(), f1116: new Uint8Array() });
  expect(plan.manualSteps.some((step) => step.code === "FORM_1116_RECONCILIATION_MISMATCH")).toBe(false);
  expect(plan.attach.some((form) => form.key === "f1116")).toBe(true);
}

describe("Form 1116 export baskets", () => {
  it.each(ALL_SHAPES)("reports %s credits on the transfer sheet and in the mapped AcroForm fields", (shape) => {
    runProperty({
      name: `${shape} transfer sheet and field mapping`,
      runs: 60,
      baseSeed: CASE_SEEDS[shape],
      generate: (rng) => caseFor(rng, shape),
      check: ({ draft }) => {
        const { input, result } = calculate(draft);
        expect(result.invariants).toEqual([]);
        checkPriorCarryforwardBaskets(input, result, shape);
        checkTransferSheet(result, shape);
        checkMappedFields(input, result, shape);
      },
    });
  });

  it("keeps a passive-only return byte-for-byte on the passive category", () => {
    const { input, result } = calculate({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 8_500_000, box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "d",
          payer: "IntlFund",
          box1aOrdinaryDividendsCents: 1_200_000,
          box7ForeignTaxPaidCents: 120_000,
          foreignPassiveIncomeCents: 1_200_000,
        },
      ],
    });
    const values = mapForm1116Fields(input, result);
    expect(values.checkboxes[FORM_1116_FIELDS.categoryPassive]).toBe(true);
    expect(values.checkboxes[FORM_1116_FIELDS.categoryGeneral]).toBeUndefined();
    expect(values.divergence).toBeUndefined();
    expect(result.federal.form1116General).toBeUndefined();
  });

  it("never raises a reconciliation mismatch for a two-basket return", () => {
    const { input, result } = calculate({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 8_500_000, box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "d",
          payer: "IntlFund",
          box1aOrdinaryDividendsCents: 1_200_000,
          box7ForeignTaxPaidCents: 120_000,
          foreignPassiveIncomeCents: 1_200_000,
        },
      ],
      foreignGeneralIncomeCents: 900_000,
      foreignGeneralTaxPaidCents: 150_000,
    });
    const values = mapForm1116Fields(input, result);
    expect(values.divergence).toBeUndefined();
    const plan = planSupportingForms(input, result, { f1040s3: new Uint8Array(), f1116: new Uint8Array() });
    expect(plan.manualSteps.some((step) => step.code === "FORM_1116_RECONCILIATION_MISMATCH")).toBe(false);
    expect(plan.attach.find((form) => form.key === "f1116")?.values.extraCopies).toHaveLength(1);
  });

  it("routes general-only credit to Line 28 and leaves Line 27 blank", () => {
    const { input, result } = calculate({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
      foreignGeneralIncomeCents: 3_000_000,
      foreignGeneralTaxPaidCents: 200_000,
    });
    const values = mapForm1116Fields(input, result);
    expect(values.divergence).toBeUndefined();
    expect(values.checkboxes[FORM_1116_FIELDS.categoryGeneral]).toBe(true);
    expect(values.text[FORM_1116_FIELDS.line27PassiveCredit]).toBeUndefined();
    expect(values.text[FORM_1116_FIELDS.line28GeneralCredit]).toBe("2,000.00");
    expect(values.text[FORM_1116_FIELDS.line32TotalCredits]).toBe("2,000.00");
    expect(values.text[FORM_1116_FIELDS.line35ForeignTaxCredit]).toBe("2,000.00");
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1116: [values] } })).not.toThrow();
  });

  it("summarizes passive ($1,000) and general ($2,000) in Part IV on copy 1 only and leaves copy 2 Part IV blank", () => {
    const { input, result } = calculate({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "d",
          payer: "IntlFund",
          box1aOrdinaryDividendsCents: 2_000_000,
          box7ForeignTaxPaidCents: 100_000,
          foreignPassiveIncomeCents: 2_000_000,
        },
      ],
      foreignGeneralIncomeCents: 3_000_000,
      foreignGeneralTaxPaidCents: 200_000,
    });
    const values = mapForm1116Fields(input, result);
    expect(values.divergence).toBeUndefined();
    const copy2 = values.extraCopies?.[0]?.values;
    expect(copy2).not.toBeUndefined();
    expect(values.text[FORM_1116_FIELDS.line27PassiveCredit]).toBe("1,000.00");
    expect(values.text[FORM_1116_FIELDS.line28GeneralCredit]).toBe("2,000.00");
    expect(values.text[FORM_1116_FIELDS.line32TotalCredits]).toBe("3,000.00");
    expect(values.text[FORM_1116_FIELDS.line35ForeignTaxCredit]).toBe("3,000.00");
    for (const field of PART_FOUR_FIELDS) {
      expect(copy2?.text[field]).toBeUndefined();
    }
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1116: [values, copy2!] } })).not.toThrow();
    const tamperedSecondary = { ...copy2!, text: { ...copy2!.text, [FORM_1116_FIELDS.line35ForeignTaxCredit]: "2,000.00" } };
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1116: [values, tamperedSecondary] } })).toThrow(
      ExportReconciliationError,
    );
    const tamperedPrimary = { ...values, text: { ...values.text, [FORM_1116_FIELDS.line35ForeignTaxCredit]: "1,000.00" } };
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1116: [tamperedPrimary, copy2!] } })).toThrow(
      ExportReconciliationError,
    );
  });

  it("leaves Line 10 blank on Section 951A and routes all four baskets to Part IV Lines 25-28 on copy 1", () => {
    const { input, result } = calculate({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 25_000_000, box2FedWithheldCents: 0 }],
      form1099Divs: [
        {
          id: "d",
          payer: "IntlFund",
          box1aOrdinaryDividendsCents: 2_000_000,
          box7ForeignTaxPaidCents: 100_000,
          foreignPassiveIncomeCents: 2_000_000,
        },
      ],
      foreignGeneralIncomeCents: 3_000_000,
      foreignGeneralTaxPaidCents: 200_000,
      foreignBranchIncomeCents: 2_500_000,
      foreignBranchTaxPaidCents: 150_000,
      foreignSection951aIncomeCents: 2_000_000,
      foreignSection951aTaxPaidCents: 80_000,
    });
    const values = mapForm1116Fields(input, result);
    expect(values.divergence).toBeUndefined();
    const copies = [values, ...(values.extraCopies ?? []).map((copy) => copy.values)];
    expect(copies).toHaveLength(4);
    expect(values.extraCopies?.map((c) => c.suffix)).toEqual(["general", "foreign_branch", "section_951a"]);
    expect(values.text[FORM_1116_FIELDS.line25Section951aCredit]).toBe("800.00");
    expect(values.text[FORM_1116_FIELDS.line26ForeignBranchCredit]).toBe("1,500.00");
    expect(values.text[FORM_1116_FIELDS.line27PassiveCredit]).toBe("1,000.00");
    expect(values.text[FORM_1116_FIELDS.line28GeneralCredit]).toBe("2,000.00");
    expect(values.text[FORM_1116_FIELDS.line32TotalCredits]).toBe("5,300.00");
    expect(values.text[FORM_1116_FIELDS.line35ForeignTaxCredit]).toBe("5,300.00");
    const section951aCopy = copies[3]!;
    expect(section951aCopy.checkboxes[FORM_1116_FIELDS.categorySection951a]).toBe(true);
    expect(section951aCopy.text[FORM_1116_FIELDS.line10Carryover]).toBeUndefined();
    for (const secondary of copies.slice(1)) {
      for (const field of PART_FOUR_FIELDS) {
        expect(secondary.text[field]).toBeUndefined();
      }
    }
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1116: copies } })).not.toThrow();

    const s951aOnly = calculate({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
      foreignSection951aIncomeCents: 2_000_000,
      foreignSection951aTaxPaidCents: 80_000,
    });
    const s951aValues = mapForm1116Fields(s951aOnly.input, s951aOnly.result);
    expect(s951aValues.divergence).toBeUndefined();
    expect(s951aValues.text[FORM_1116_FIELDS.line10Carryover]).toBeUndefined();
    expect(s951aValues.text[FORM_1116_FIELDS.line25Section951aCredit]).toBe("800.00");
    expect(s951aValues.text[FORM_1116_FIELDS.line27PassiveCredit]).toBeUndefined();
    expect(s951aValues.text[FORM_1116_FIELDS.line35ForeignTaxCredit]).toBe("800.00");
    expect(() =>
      reconcileOfficialPdfFields(s951aOnly.input, s951aOnly.result, { supportingForms: { f1116: [s951aValues] } }),
    ).not.toThrow();
  });

  it.skipIf(!HAS_TEMPLATES)(
    "fills one or two official Form 1116 category copies",
    async () => {
      const templates: OfficialIrsTemplates = Object.fromEntries(
        REQUIRED_KEYS.map((key) => [key, new Uint8Array(readFileSync(resolve(FORMS_DIR, `${key}.pdf`)))]),
      ) as OfficialIrsTemplates;

      for (const shape of ALL_SHAPES) {
        await runAsyncProperty({
          name: `${shape} official Form 1116 fill`,
          runs: 3,
          baseSeed: CASE_SEEDS[shape] + 0x1000,
          generate: (rng) => caseFor(rng, shape),
          check: async ({ draft }) => {
            const { result } = calculate(draft);
            const filled = await fillOfficialIrsForms(draft, result, templates);
            expect(filled.warnings.filter((warning) => /missing AcroForm/.test(warning))).toEqual([]);
            expect(filled.attachedForms).toContain("f1116");
            const form = (await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
            const baskets = expectedBaskets(result);
            const prefixes = BASKET_COUNT[shape] === 2 ? ["f1116", "f1116_general"] : ["f1116"];
            expect(baskets).toHaveLength(prefixes.length);
            for (const [index, prefix] of prefixes.entries()) {
              const basket = baskets[index]!.basket;
              const category = baskets[index]!.category === "Passive" ? FORM_1116_FIELDS.categoryPassive : FORM_1116_FIELDS.categoryGeneral;
              expect(form.getCheckBox(`${prefix}.${category}`).isChecked()).toBe(true);
              expect(parseCents(form.getTextField(`${prefix}.${FORM_1116_FIELDS.line1aTotal}`).getText())).toBe(
                BigInt(roundForMode(basket.foreignPassiveIncomeCents, result.federal.roundingMode)),
              );
              expect(parseCents(form.getTextField(`${prefix}.${FORM_1116_FIELDS.line24PassiveCredit}`).getText())).toBe(
                BigInt(roundForMode(basket.allowedCreditCents, result.federal.roundingMode)),
              );
              if (index === 0) {
                expect(parseCents(form.getTextField(`${prefix}.${FORM_1116_FIELDS.line35ForeignTaxCredit}`).getText())).toBe(
                  BigInt(roundForMode(result.federal.foreignTaxCreditCents, result.federal.roundingMode)),
                );
              } else {
                for (const field of PART_FOUR_FIELDS) {
                  expect(form.getTextField(`${prefix}.${field}`).getText() ?? "").toBe("");
                }
              }
            }
          },
        });
      }
    },
    180_000,
  );
});
