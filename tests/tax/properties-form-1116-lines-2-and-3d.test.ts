import { describe, expect, it } from "vitest";
import { FORM_1116_FIELDS, mapForm1116Fields } from "../../src/export/federal/f1116-fields.js";
import { reconcileForm1116Forms } from "../../src/export/reconcile/runtime-reconcile-f1116.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

const c = (dollars: number) => dollars * 100;
const STANDARD_DEDUCTION_2025 = 15_750;
const SINGLE_2025 = { taxYear: 2025, filingStatus: "single", roundingMode: "wholeDollar", state: "none" } as const;

const wages = (dollars: number) => [
  { id: "w1", owner: "primary" as const, employer: "Global Co", box1WagesCents: c(dollars), box2FedWithheldCents: 0 },
];

const WAGES_ABROAD: TaxReturnInputDraft = {
  ...SINGLE_2025,
  w2s: wages(200_000),
  form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: c(50_000) }],
  foreignGeneralIncomeCents: c(200_000),
  foreignGeneralTaxPaidCents: c(90_000),
  foreignEarnedIncome: [
    {
      owner: "primary",
      qualifyingTest: "bona_fide_residence",
      qualifyingDays: 365,
      foreignEarnedWagesCents: c(200_000),
      foreignTaxOnEarnedIncomeCents: c(90_000),
    },
  ],
};

const SHOP_ABROAD: TaxReturnInputDraft = {
  ...SINGLE_2025,
  w2s: wages(100_000),
  scheduleCBusinesses: [{ owner: "primary", grossReceiptsCents: c(300_000), suppliesCents: c(240_000) }],
  foreignGeneralIncomeCents: c(300_000),
  foreignGeneralExpensesCents: c(240_000),
  foreignGeneralTaxPaidCents: c(30_000),
};

const SELF_EMPLOYED_ABROAD: TaxReturnInputDraft = {
  ...SINGLE_2025,
  scheduleCBusinesses: [{ owner: "primary", grossReceiptsCents: c(300_000), suppliesCents: c(100_000) }],
  foreignGeneralIncomeCents: c(300_000),
  foreignGeneralExpensesCents: c(100_000),
  foreignGeneralTaxPaidCents: c(80_000),
  foreignEarnedIncome: [
    {
      owner: "primary",
      qualifyingTest: "bona_fide_residence",
      qualifyingDays: 365,
      foreignSelfEmploymentIncomeCents: c(300_000),
      deductionsAllocableToExcludedIncomeCents: c(43_333),
      housingExpensesCents: c(35_000),
    },
  ],
};

interface HandWorked {
  name: string;
  draft: TaxReturnInputDraft;
  line1a: number;
  line2: number;
  line3d: number;
  line3e: number;
  line3f: string;
  line3g: number;
  line7: number;
}

const HAND_WORKED: HandWorked[] = [
  {
    name: "wages partly excluded on Form 2555",
    draft: WAGES_ABROAD,
    line1a: 70_000,
    line2: 0,
    line3d: 200_000,
    line3e: 250_000,
    line3f: "0.8000",
    line3g: 12_600,
    line7: 57_400,
  },
  {
    name: "a business abroad with expenses",
    draft: SHOP_ABROAD,
    line1a: 300_000,
    line2: 240_000,
    line3d: 300_000,
    line3e: 400_000,
    line3f: "0.7500",
    line3g: 11_813,
    line7: 48_187,
  },
  {
    name: "a self-employed exclusion with allocable expenses and a housing deduction",
    draft: SELF_EMPLOYED_ABROAD,
    line1a: 170_000,
    line2: 100_000 - 43_333 + 14_200,
    line3d: 300_000,
    line3e: 300_000,
    line3f: "1.0000",
    line3g: STANDARD_DEDUCTION_2025,
    line7: 83_383,
  },
];

function run(draft: TaxReturnInputDraft) {
  const parsed = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(parsed);
  const mapped = mapForm1116Fields(parsed, result);
  const issues: ExportReconciliationIssue[] = [];
  reconcileForm1116Forms(result, { f1116: [mapped, ...(mapped.extraCopies ?? []).map((copy) => copy.values)] }, issues);
  return { parsed, result, mapped, issues, codes: result.warnings.map((warning) => warning.code) };
}

const generalOf = (draft: TaxReturnInputDraft) => run(draft).result.federal.form1116General;

describe("Form 1116 lines 2 and 3d", () => {
  it.each(HAND_WORKED)("matches the hand-worked lines for $name", ({ draft, line1a, line2, line3d, line3e, line3f, line3g, line7 }) => {
    const { parsed, result, mapped, issues } = run(draft);
    const { form1116General: form, taxableIncomeCents, incomeTaxCents, foreignTaxCreditCents } = result.federal;
    expect(result.invariants).toEqual([]);
    expect(form?.foreignPassiveIncomeCents).toBe(c(line1a));
    expect(form?.relatedExpensesCents).toBe(c(line2));
    expect(form?.grossForeignIncomeCents).toBe(c(line3d));
    expect(form?.worldwideGrossIncomeCents).toBe(c(line3e));
    expect(form?.allocatedDeductionCents).toBe(c(line3g));
    expect(form?.netForeignPassiveIncomeCents).toBe(c(line7));
    const limitDollars = Math.min(incomeTaxCents / 100, Math.round(((incomeTaxCents / 100) * line7) / (taxableIncomeCents / 100)));
    expect(form?.limitationCents).toBe(c(limitDollars));
    expect(foreignTaxCreditCents).toBe(Math.min(c(limitDollars), form?.foreignTaxPaidCents ?? 0));

    const text = (field: keyof typeof FORM_1116_FIELDS) => mapped.text[FORM_1116_FIELDS[field]];
    const us = (dollars: number) => dollars.toLocaleString("en-US");
    expect(mapped.divergence).toBeUndefined();
    expect(issues).toEqual([]);
    expect(text("line1aColA")).toBe(us(line1a));
    expect(text("line2ColA")).toBe(us(line2));
    expect(text("line3dColA")).toBe(us(line3d));
    expect(text("line3eColA")).toBe(us(line3e));
    expect(text("line3fColA")).toBe(line3f);
    expect(text("line3gColA")).toBe(us(line3g));
    expect(text("line6ColA")).toBe(us(line2 + line3g));
    expect(text("line6Total")).toBe(us(line2 + line3g));
    expect(text("line7NetForeignIncome")).toBe(us(line7));
    expect(mapped.manualSteps.some((step) => step.code === "FORM_1116_LINE_2_STATEMENT")).toBe(line2 > 0);
    expect(filingReadiness(parsed, result).reasons.filter((reason) => JSON.stringify(reason).includes("1116"))).toEqual([]);
  });

  it("allows a $15,404 credit on partly excluded wages and an $8,890 credit on the business abroad", () => {
    expect(generalOf(WAGES_ABROAD)?.allowedCreditCents).toBe(c(15_404));
    expect(generalOf(SHOP_ABROAD)?.allowedCreditCents).toBe(c(8_890));
  });

  it("keeps the net result when allocable expenses were already netted from the entered income", () => {
    const { foreignGeneralExpensesCents: _expenses, ...withoutExpenses } = SELF_EMPLOYED_ABROAD;
    const form = generalOf({ ...withoutExpenses, foreignGeneralIncomeCents: c(200_000) });
    expect(form?.foreignPassiveIncomeCents).toBe(c(200_000 - 130_000 + 43_333));
    expect(form?.relatedExpensesCents).toBe(c(14_200));
    expect(form?.grossForeignIncomeCents).toBe(c(200_000));
    expect(form?.netForeignPassiveIncomeCents).toBe(c(200_000 - 130_000 + 43_333 - 14_200 - 10_500));
  });

  it("adds a manually entered Form 2555 exclusion back on line 3d without changing line 1a", () => {
    const form = generalOf({
      ...SINGLE_2025,
      w2s: wages(120_000),
      foreignGeneralIncomeCents: c(70_000),
      foreignGeneralTaxPaidCents: c(20_000),
      form2555: { foreignEarnedIncomeExclusionCents: c(130_000) },
    });
    expect(form?.foreignPassiveIncomeCents).toBe(c(70_000));
    expect(form?.grossForeignIncomeCents).toBe(c(200_000));
    expect(form?.worldwideGrossIncomeCents).toBe(c(250_000));
    expect(form?.allocatedDeductionCents).toBe(c(12_600));
  });

  it("subtracts line 2 in every category it is entered for, for the regular and the minimum tax", () => {
    for (const roundingMode of ROUNDING_MODES) {
      const { result, mapped, issues } = run({
        ...SINGLE_2025,
        roundingMode,
        w2s: wages(400_000),
        isoBargainElementCents: c(400_000),
        form1099Divs: [
          {
            id: "d1",
            payer: "Fund",
            box1aOrdinaryDividendsCents: c(20_000),
            box1bQualifiedDividendsCents: 0,
            box7ForeignTaxPaidCents: c(9_000),
          },
        ],
        foreignPassiveIncomeCents: c(20_000),
        foreignPassiveExpensesCents: c(4_000),
        foreignGeneralIncomeCents: c(60_000),
        foreignGeneralExpensesCents: c(25_000),
        foreignGeneralTaxPaidCents: c(40_000),
        foreignBranchIncomeCents: c(50_000),
        foreignBranchExpensesCents: c(12_000),
        foreignBranchTaxPaidCents: c(40_000),
        foreignSection951aIncomeCents: c(10_000),
        foreignSection951aTaxPaidCents: c(9_000),
      });
      const { form1116, form1116General, form1116ForeignBranch, form1116Section951a, form6251, incomeTaxCents, taxableIncomeCents } =
        result.federal;
      const categories = [
        { form: form1116, amt: form6251?.amtForm1116Baskets?.passiveAllowedCreditCents, gross: 20_000, line2: 4_000 },
        { form: form1116General, amt: form6251?.amtForm1116Baskets?.generalAllowedCreditCents, gross: 60_000, line2: 25_000 },
        { form: form1116ForeignBranch, amt: form6251?.amtForm1116Baskets?.foreignBranchAllowedCreditCents, gross: 50_000, line2: 12_000 },
        { form: form1116Section951a, amt: form6251?.amtForm1116Baskets?.section951aAllowedCreditCents, gross: 10_000, line2: 0 },
      ];
      expect(result.invariants).toEqual([]);
      expect(mapped.divergence).toBeUndefined();
      expect(issues).toEqual([]);
      expect(form6251?.deductionAddBackCents).toBe(c(STANDARD_DEDUCTION_2025));
      const toleranceCents = roundingMode === "cents" ? 1 : 100;
      for (const { form, amt, gross, line2 } of categories) {
        const share = (STANDARD_DEDUCTION_2025 * gross) / 420_000;
        const regular = (incomeTaxCents * c(gross - line2 - share)) / taxableIncomeCents;
        expect(Math.abs((form?.limitationCents ?? 0) - regular)).toBeLessThanOrEqual(toleranceCents);
        const minimum = ((form6251?.tentativeMinimumTaxBeforeFtcCents ?? 0) * c(gross - line2)) / (form6251?.amtiCents ?? 1);
        expect(Math.abs((amt ?? 0) - Math.min(minimum, form?.foreignTaxPaidCents ?? 0))).toBeLessThanOrEqual(toleranceCents);
      }
    }
  });

  it("carries the excluded wages into line 3d for the minimum tax", () => {
    const { result } = run({
      ...WAGES_ABROAD,
      isoBargainElementCents: c(300_000),
      itemizedDeductionsCents: c(60_000),
      electItemized: true,
    });
    const { form6251 } = result.federal;
    const amtShare = (60_000 * 200_000) / 550_000;
    const expected = ((form6251?.tentativeMinimumTaxBeforeFtcCents ?? 0) * c(70_000 - amtShare)) / (form6251?.amtiCents ?? 1);
    expect(form6251?.deductionAddBackCents).toBe(0);
    expect(Math.abs((form6251?.amtForm1116Baskets?.generalAllowedCreditCents ?? 0) - expected)).toBeLessThanOrEqual(100);
  });

  it("matches exact fractions of the IRS lines and never rewards netting expenses out of the income", () => {
    runProperty({
      name: "form-1116-line-2-and-3d-exact-fractions",
      runs: 150,
      baseSeed: 0x1116_02_3d,
      generate: (rng: SeededRng) => {
        const receipts = rng.int(50_000, 400_000);
        return {
          roundingMode: rng.pick(ROUNDING_MODES),
          wages: rng.int(20_000, 300_000),
          receipts,
          expenses: rng.int(0, Math.floor(receipts * 0.9)),
          taxPaid: rng.int(100, 90_000),
          category: rng.pick(["general", "branch"] as const),
        };
      },
      check: (v) => {
        const amounts = (income: number, expenses: number): Partial<TaxReturnInputDraft> =>
          v.category === "general"
            ? { foreignGeneralIncomeCents: c(income), foreignGeneralExpensesCents: c(expenses), foreignGeneralTaxPaidCents: c(v.taxPaid) }
            : { foreignBranchIncomeCents: c(income), foreignBranchExpensesCents: c(expenses), foreignBranchTaxPaidCents: c(v.taxPaid) };
        const compute = (income: number, expenses: number) => {
          const { result, issues } = run({
            ...SINGLE_2025,
            roundingMode: v.roundingMode,
            w2s: wages(v.wages),
            scheduleCBusinesses: [{ owner: "primary", grossReceiptsCents: c(v.receipts), suppliesCents: c(v.expenses) }],
            ...amounts(income, expenses),
          });
          expect(result.invariants).toEqual([]);
          expect(issues).toEqual([]);
          const { federal } = result;
          return { federal, form: v.category === "general" ? federal.form1116General : federal.form1116ForeignBranch };
        };
        const { federal, form } = compute(v.receipts, v.expenses);
        const share = (STANDARD_DEDUCTION_2025 * v.receipts) / (v.wages + v.receipts);
        const line17 = Math.max(0, v.receipts - v.expenses - share);
        const limit = Math.min(federal.incomeTaxCents, (federal.incomeTaxCents * c(line17)) / federal.taxableIncomeCents);
        const toleranceCents = v.roundingMode === "cents" ? 1 : 100;
        expect(Math.abs((form?.limitationCents ?? 0) - limit)).toBeLessThanOrEqual(toleranceCents);
        expect(form?.allowedCreditCents).toBe(Math.min(form?.limitationCents ?? 0, c(v.taxPaid)));
        const netted = compute(v.receipts - v.expenses, 0).form;
        expect(form?.limitationCents ?? 0).toBeLessThanOrEqual(netted?.limitationCents ?? 0);
      },
    });
  });

  it("gives no credit in a category with a loss and says the other categories need a line 16 adjustment", () => {
    const shared = {
      ...SHOP_ABROAD,
      form1099Divs: [
        {
          id: "d1",
          payer: "Fund",
          box1aOrdinaryDividendsCents: c(20_000),
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: c(9_000),
        },
      ],
      foreignPassiveIncomeCents: c(20_000),
    };
    const loss = run({ ...shared, foreignGeneralIncomeCents: c(230_000) });
    expect(loss.result.invariants).toEqual([]);
    expect(loss.mapped.divergence).toBeUndefined();
    expect(loss.issues).toEqual([]);
    expect(loss.result.federal.form1116General?.allowedCreditCents).toBe(0);
    expect(loss.result.federal.form1116General?.carryforwardOutCents).toBe(c(30_000));
    expect(loss.mapped.extraCopies?.[0]?.values.text[FORM_1116_FIELDS.line7NetForeignIncome]).toContain("18,625");
    expect(loss.codes).toContain("FTC_FORM_1116_CATEGORY_LOSS");
    expect(run(shared).codes).not.toContain("FTC_FORM_1116_CATEGORY_LOSS");
    const fullyExcluded = run({
      ...WAGES_ABROAD,
      form1099Divs: shared.form1099Divs,
      foreignPassiveIncomeCents: c(20_000),
      w2s: wages(100_000),
      foreignGeneralIncomeCents: c(100_000),
      foreignEarnedIncome: [
        { owner: "primary", qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: c(100_000) },
      ],
    });
    expect(fullyExcluded.result.federal.form1116General?.grossForeignIncomeCents).toBe(c(100_000));
    expect(fullyExcluded.result.federal.form1116General?.allowedCreditCents).toBe(0);
    expect(fullyExcluded.codes).not.toContain("FTC_FORM_1116_CATEGORY_LOSS");
  });

  it("rejects negative expenses", () => {
    for (const field of ["foreignPassiveExpensesCents", "foreignGeneralExpensesCents", "foreignBranchExpensesCents"])
      expect(TaxReturnInputSchema.safeParse({ ...SINGLE_2025, [field]: -1 }).success).toBe(false);
  });
});
