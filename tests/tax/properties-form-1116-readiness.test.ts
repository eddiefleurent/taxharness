import { describe, expect, it } from "vitest";
import { EXPORT_BLOCKED_ERROR, type ExportBlockedBody, evaluateExportGate } from "../../src/export/export-gate.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const dollars = (n: number): number => n * 100;

function baseFtcReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return cleanReturn({
    state: "none",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state: "",
        box1WagesCents: dollars(180_000),
        box2FedWithheldCents: dollars(120_000),
        box3SsWagesCents: dollars(176_100),
      },
    ],
    ...overrides,
  });
}

describe("Form 1116 unmodeled credit-reduction readiness gates", () => {
  it("property: FTC_FORM_1116_CATEGORY_LOSS blocks export and cannot be bypassed via reviewedWarnings", () => {
    runProperty({
      name: "form1116 category loss hard block",
      runs: 25,
      baseSeed: 0x1116_0904,
      generate: (rng) => ({
        passiveIncome: rng.int(15_000, 40_000),
        passiveExpensesExcess: rng.int(5_000, 25_000),
        generalIncome: rng.int(50_000, 120_000),
        generalTaxPaid: rng.int(3_000, 12_000),
      }),
      check: ({ passiveIncome, passiveExpensesExcess, generalIncome, generalTaxPaid }) => {
        const draft = baseFtcReturn({
          form1099Divs: [
            {
              id: "div-passive",
              payer: "Global Fund",
              box1aOrdinaryDividendsCents: dollars(passiveIncome),
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: dollars(2_000),
            },
          ],
          foreignPassiveIncomeCents: dollars(passiveIncome),
          foreignPassiveExpensesCents: dollars(passiveIncome + passiveExpensesExcess),
          foreignGeneralIncomeCents: dollars(generalIncome),
          foreignGeneralTaxPaidCents: dollars(generalTaxPaid),
          foreignGeneralExpensesCents: 0,
        });
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((w) => w.code === "FTC_FORM_1116_CATEGORY_LOSS")).toBe(true);

        const readiness = filingReadiness(draft, result);
        expect(readiness.status).toBe("draft");
        const reason = readiness.reasons.find((r) => r.code === "FTC_FORM_1116_CATEGORY_LOSS");
        expect(reason).toEqual({
          code: "FTC_FORM_1116_CATEGORY_LOSS",
          message:
            "Deductions exceed income on Form 1116 for: passive. That category gets no credit this year. Its loss can also reduce the other categories on line 16 and be recaptured in later years. Those steps are not modeled, so a credit in another category may be too high. Check line 16 before filing.",
        });
        expect(reason?.confirmable).toBeUndefined();
        const step = readiness.manualSteps.find((s) => s.code === "FTC_FORM_1116_CATEGORY_LOSS");
        expect(step?.message).toMatch(/904\(f\)\(5\)/);
        expect(step?.message).toMatch(/line 16/i);

        const gate = evaluateExportGate(draft, result);
        expect(gate.ok).toBe(false);

        const bypassDraft: TaxReturnInputDraft = { ...draft, reviewedWarnings: ["FTC_FORM_1116_CATEGORY_LOSS"] };
        expect(TaxReturnInputSchema.safeParse(bypassDraft).success).toBe(true);
        const bypassReadiness = filingReadiness(bypassDraft, result);
        expect(bypassReadiness.status).toBe("draft");
        expect(bypassReadiness.reasons.some((r) => r.code === "FTC_FORM_1116_CATEGORY_LOSS")).toBe(true);
        expect(evaluateExportGate(bypassDraft, result).ok).toBe(false);
      },
    });
  });

  it("property: a category loss with no other positive foreign category does not raise FTC_FORM_1116_CATEGORY_LOSS", () => {
    runProperty({
      name: "form1116 sole category loss does not block export",
      runs: 25,
      baseSeed: 0x1116_0110,
      generate: (rng) => ({
        passiveIncome: rng.int(10_000, 35_000),
        loss: rng.int(5_000, 20_000),
        foreignTax: rng.int(1_000, 4_000),
        generalIncome: rng.int(60_000, 140_000),
      }),
      check: ({ passiveIncome, loss, foreignTax, generalIncome }) => {
        const soleLoss = baseFtcReturn({
          form1099Divs: [
            {
              id: "div-loss",
              payer: "Global Fund",
              box1aOrdinaryDividendsCents: dollars(passiveIncome),
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: dollars(foreignTax),
            },
          ],
          foreignPassiveIncomeCents: dollars(passiveIncome),
          foreignPassiveExpensesCents: dollars(passiveIncome + loss),
        });
        const soleResult = calculateReturn(soleLoss);
        expect(soleResult.invariants).toEqual([]);
        expect(soleResult.federal.foreignTaxCreditCents).toBe(0);
        expect(soleResult.warnings.some((w) => w.code === "FTC_FORM_1116_CATEGORY_LOSS")).toBe(false);
        expect(filingReadiness(soleLoss, soleResult).status).toBe("ready");
        expect(evaluateExportGate(soleLoss, soleResult).ok).toBe(true);

        const withPositive = baseFtcReturn({
          form1099Divs: [
            {
              id: "div-loss",
              payer: "Global Fund",
              box1aOrdinaryDividendsCents: dollars(passiveIncome),
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: dollars(foreignTax),
            },
          ],
          foreignPassiveIncomeCents: dollars(passiveIncome),
          foreignPassiveExpensesCents: dollars(passiveIncome + loss),
          foreignGeneralIncomeCents: dollars(generalIncome),
          foreignGeneralTaxPaidCents: dollars(foreignTax),
          foreignGeneralExpensesCents: 0,
        });
        const positiveResult = calculateReturn(withPositive);
        expect(positiveResult.invariants).toEqual([]);
        expect(positiveResult.warnings.some((w) => w.code === "FTC_FORM_1116_CATEGORY_LOSS")).toBe(true);
        expect(filingReadiness(withPositive, positiveResult).status).toBe("draft");
        expect(evaluateExportGate(withPositive, positiveResult).ok).toBe(false);
      },
    });
  });

  it("property: FTC_FORM_1116_LINE_2_REVIEW blocks export until line 2 expenses (including 0) or reviewedWarnings are provided", () => {
    runProperty({
      name: "form1116 line 2 review confirmable gate",
      runs: 25,
      baseSeed: 0x1116_0002,
      generate: (rng) => ({
        useBranch: rng.int(0, 1) === 1,
        grossReceipts: rng.int(60_000, 150_000),
        supplies: rng.int(5_000, 35_000),
        foreignIncome: rng.int(30_000, 100_000),
        foreignTax: rng.int(2_000, 10_000),
      }),
      check: ({ useBranch, grossReceipts, supplies, foreignIncome, foreignTax }) => {
        const foreignFields = useBranch
          ? { foreignBranchIncomeCents: dollars(foreignIncome), foreignBranchTaxPaidCents: dollars(foreignTax) }
          : { foreignGeneralIncomeCents: dollars(foreignIncome), foreignGeneralTaxPaidCents: dollars(foreignTax) };
        const expenseField = useBranch ? { foreignBranchExpensesCents: 0 } : { foreignGeneralExpensesCents: 0 };
        const draft = baseFtcReturn({
          scheduleCBusinesses: [
            {
              id: "biz-1",
              businessName: "Consulting",
              owner: "primary",
              grossReceiptsCents: dollars(grossReceipts),
              suppliesCents: dollars(supplies),
            },
          ],
          ...foreignFields,
        });
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_2_REVIEW")).toBe(true);

        const readiness = filingReadiness(draft, result);
        expect(readiness.status).toBe("draft");
        const reason = readiness.reasons.find((r) => r.code === "FTC_FORM_1116_LINE_2_REVIEW");
        expect(reason?.confirmable).toBe(true);
        expect(readiness.manualSteps.some((s) => s.code === "FTC_FORM_1116_LINE_2_REVIEW" && s.confirmable === true)).toBe(true);
        expect(evaluateExportGate(draft, result).ok).toBe(false);

        const withZeroExpenses: TaxReturnInputDraft = { ...draft, ...expenseField };
        const zeroResult = calculateReturn(withZeroExpenses);
        expect(zeroResult.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_2_REVIEW")).toBe(false);
        expect(filingReadiness(withZeroExpenses, zeroResult).status).toBe("ready");
        expect(evaluateExportGate(withZeroExpenses, zeroResult).ok).toBe(true);

        const confirmedDraft: TaxReturnInputDraft = { ...draft, reviewedWarnings: ["FTC_FORM_1116_LINE_2_REVIEW"] };
        expect(TaxReturnInputSchema.safeParse(confirmedDraft).success).toBe(true);
        expect(filingReadiness(confirmedDraft, result).status).toBe("ready");
        expect(evaluateExportGate(confirmedDraft, result).ok).toBe(true);
      },
    });
  });

  it("property: FTC_FORM_1116_LINE_4_INTEREST_REVIEW blocks export by default and clears via reviewedWarnings", () => {
    runProperty({
      name: "form1116 line 4 interest review confirmable gate",
      runs: 25,
      baseSeed: 0x1116_0004,
      generate: (rng) => ({
        useInvestmentInterest: rng.int(0, 1) === 1,
        interestAmount: rng.int(10_000, 35_000),
        charityAmount: rng.int(15_000, 30_000),
        foreignIncome: rng.int(25_000, 90_000),
        foreignTax: rng.int(2_000, 9_000),
      }),
      check: ({ useInvestmentInterest, interestAmount, charityAmount, foreignIncome, foreignTax }) => {
        const draft = baseFtcReturn({
          foreignGeneralIncomeCents: dollars(foreignIncome),
          foreignGeneralTaxPaidCents: dollars(foreignTax),
          foreignGeneralExpensesCents: 0,
          ...(useInvestmentInterest
            ? {
                form1099Ints: [{ id: "int-1", payer: "Brokerage", box1InterestCents: dollars(interestAmount + 5_000) }],
                scheduleA: { charitableCashCents: dollars(charityAmount), investmentInterest: { expensesCents: dollars(interestAmount) } },
              }
            : { scheduleA: { mortgageInterestCents: dollars(interestAmount), charitableCashCents: dollars(charityAmount) } }),
        });
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW")).toBe(true);

        const readiness = filingReadiness(draft, result);
        expect(readiness.status).toBe("draft");
        const reason = readiness.reasons.find((r) => r.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW");
        expect(reason?.confirmable).toBe(true);
        const step = readiness.manualSteps.find((s) => s.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW");
        expect(step?.confirmable).toBe(true);
        expect(step?.message).toMatch(/1\.861-9T/);
        expect(step?.message).toMatch(/4a.*4b/i);
        expect(evaluateExportGate(draft, result).ok).toBe(false);

        const confirmedDraft: TaxReturnInputDraft = { ...draft, reviewedWarnings: ["FTC_FORM_1116_LINE_4_INTEREST_REVIEW"] };
        expect(TaxReturnInputSchema.safeParse(confirmedDraft).success).toBe(true);
        expect(filingReadiness(confirmedDraft, result).status).toBe("ready");
        expect(evaluateExportGate(confirmedDraft, result).ok).toBe(true);
      },
    });
  });

  it("enforces HTTP 422 ExportBlockedBody across combined Form 1116 warnings and keeps category loss blocking", async () => {
    const combinedConfirmable = baseFtcReturn({
      scheduleCBusinesses: [
        { id: "biz-1", businessName: "Studio", owner: "primary", grossReceiptsCents: dollars(80_000), suppliesCents: dollars(20_000) },
      ],
      scheduleA: { mortgageInterestCents: dollars(25_000), charitableCashCents: dollars(20_000) },
      foreignGeneralIncomeCents: dollars(60_000),
      foreignGeneralTaxPaidCents: dollars(6_000),
    });
    const combinedResult = calculateReturn(combinedConfirmable);
    expect(combinedResult.invariants).toEqual([]);

    const defaultGate = evaluateExportGate(combinedConfirmable, combinedResult);
    expect(defaultGate.ok).toBe(false);
    if (!defaultGate.ok) {
      expect(defaultGate.response.status).toBe(422);
      const body: ExportBlockedBody = await defaultGate.response.json();
      expect(body.error).toBe(EXPORT_BLOCKED_ERROR);
      expect(body.status).toBe("draft");
      expect(body.reasons.map((r) => r.code)).toContain("FTC_FORM_1116_LINE_2_REVIEW");
      expect(body.reasons.map((r) => r.code)).toContain("FTC_FORM_1116_LINE_4_INTEREST_REVIEW");
    }

    const partialGate = evaluateExportGate({ ...combinedConfirmable, reviewedWarnings: ["FTC_FORM_1116_LINE_2_REVIEW"] }, combinedResult);
    expect(partialGate.ok).toBe(false);
    expect(partialGate.readiness.reasons.map((r) => r.code)).toEqual(["FTC_FORM_1116_LINE_4_INTEREST_REVIEW"]);

    const fullyConfirmedGate = evaluateExportGate(
      { ...combinedConfirmable, reviewedWarnings: ["FTC_FORM_1116_LINE_2_REVIEW", "FTC_FORM_1116_LINE_4_INTEREST_REVIEW"] },
      combinedResult,
    );
    expect(fullyConfirmedGate.ok).toBe(true);
    expect(fullyConfirmedGate.readiness.status).toBe("ready");

    const withCategoryLoss: TaxReturnInputDraft = {
      ...combinedConfirmable,
      form1099Divs: [
        {
          id: "div-loss",
          payer: "Foreign Fund",
          box1aOrdinaryDividendsCents: dollars(20_000),
          box1bQualifiedDividendsCents: 0,
          box7ForeignTaxPaidCents: dollars(2_000),
        },
      ],
      foreignPassiveIncomeCents: dollars(20_000),
      foreignPassiveExpensesCents: dollars(30_000),
      reviewedWarnings: ["FTC_FORM_1116_LINE_2_REVIEW", "FTC_FORM_1116_LINE_4_INTEREST_REVIEW", "FTC_FORM_1116_CATEGORY_LOSS"],
    };
    const lossResult = calculateReturn(withCategoryLoss);
    const lossGate = evaluateExportGate(withCategoryLoss, lossResult);
    expect(lossGate.ok).toBe(false);
    expect(lossGate.readiness.status).toBe("draft");
    expect(lossGate.readiness.reasons.map((r) => r.code)).toEqual(["FTC_FORM_1116_CATEGORY_LOSS"]);
  });
});
