import { describe, expect, it } from "vitest";
import { describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
const ROUNDING_MODES = ["cents", "wholeDollar"] as const;

describe("TXF Schedule A coverage edge cases", () => {
  it("only flags general sales tax when sales tax is elected over state/local income tax", () => {
    runProperty({
      name: "txf-schedule-a-sales-tax-election",
      runs: 60,
      baseSeed: 20260404,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const incomeTaxCents = rng.cents(1_000, 9_000);
        const relation = rng.pick(["income-higher", "tie", "sales-higher"] as const);
        const salesTaxCents =
          relation === "tie"
            ? incomeTaxCents
            : relation === "income-higher"
              ? Math.max(100, incomeTaxCents - rng.cents(1, 2_000))
              : incomeTaxCents + rng.cents(1, 2_000);
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 12_000_000, box2FedWithheldCents: 2_000_000 }],
          scheduleA: {
            mortgageInterestCents: 2_000_000,
            stateAndLocalTaxesCents: incomeTaxCents,
            stateAndLocalGeneralSalesTaxCents: salesTaxCents,
          },
        };
        const roundLine = (c: number) => (roundingMode === "wholeDollar" ? Math.round(c / 100) * 100 : c);
        return { draft, expectSalesElected: roundLine(salesTaxCents) > roundLine(incomeTaxCents) };
      },
      check: ({ draft, expectSalesElected }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

        const coverage = describeTxfCoverage(draft, result);
        const items = coverage.uncoveredScheduleAItems ?? [];
        expect(items.some((item) => item.key === "general-sales-tax")).toBe(expectSalesElected);
        expect(coverage.coveredFormStepKeys.includes("schedule-a")).toBe(!expectSalesElected);
        expect(coverage.manualEntryNotices.some((n) => n.toLowerCase().includes("general sales tax"))).toBe(expectSalesElected);
      },
    });
  });

  it("suppresses disallowed $0-allowed Schedule A items such as pre-2026 PMI, phased-out PMI, and gambling losses without winnings", () => {
    runProperty({
      name: "txf-schedule-a-zero-allowed-suppressed",
      runs: 60,
      baseSeed: 20260405,
      generate: (rng) => {
        const pre2026 = rng.bool(0.6);
        const taxYear = pre2026 ? rng.pick([2022, 2023, 2024, 2025] as const) : 2026;
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const wagesCents = pre2026 ? 9_000_000 : 12_000_000;
        const pmiCents = rng.cents(500, 3_500);
        const gamblingLossesCents = rng.cents(500, 3_000);
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 1_800_000 }],
          gamblingWinningsCents: 0,
          scheduleA: { mortgageInterestCents: 2_000_000, mortgageInsurancePremiumsCents: pmiCents, gamblingLossesCents },
        };
        return { draft };
      },
      check: ({ draft }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        expect(result.federal.scheduleA?.mortgageInsurancePremiumsCents).toBe(0);
        expect(result.federal.scheduleA?.gamblingLossesCents).toBe(0);

        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

        const coverage = describeTxfCoverage(draft, result);
        expect(coverage.uncoveredScheduleAItems).toEqual([]);
        expect(coverage.coveredFormStepKeys).toContain("schedule-a");
        const noticesText = coverage.manualEntryNotices.join("\n").toLowerCase();
        expect(noticesText).not.toContain("pmi");
        expect(noticesText).not.toContain("mortgage insurance");
        expect(noticesText).not.toContain("gambling losses");
      },
    });
  });

  it("does not classify Form 4952 election-only entries with $0 interest expense and $0 carryforward as investment interest", () => {
    runProperty({
      name: "txf-schedule-a-form4952-election-only",
      runs: 40,
      baseSeed: 20260406,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const expensesCents = rng.bool(0.3) ? rng.cents(500, 2_000) : 0;
        const electionCents = expensesCents + rng.cents(500, 3_000);
        const investmentExpensesCents = rng.bool(0.5) ? rng.cents(100, 1_500) : 0;
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
          form1099Ints: [{ id: "int-1", owner: "primary", payer: "Bank", box1InterestCents: 600_000 }],
          form1099Divs: [
            {
              id: "div-1",
              owner: "primary",
              payer: "Broker",
              box1aOrdinaryDividendsCents: 600_000,
              box1bQualifiedDividendsCents: 600_000,
              box2aCapitalGainDistCents: 0,
              box4FedWithheldCents: 0,
            },
          ],
          scheduleA: {
            mortgageInterestCents: 2_000_000,
            investmentInterest: { expensesCents, carryforwardCents: 0, electionCents, investmentExpensesCents },
          },
        };
        return { draft, hasExpense: expensesCents > 0, electionCents };
      },
      check: ({ draft, hasExpense, electionCents }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

        const coverage = describeTxfCoverage(draft, result);
        const invItem = (coverage.uncoveredScheduleAItems ?? []).find((item) => item.key === "investment-interest");
        if (!hasExpense) {
          expect(result.federal.scheduleA?.investmentInterestCents).toBe(0);
          expect(invItem).toBeUndefined();
          expect(coverage.coveredFormStepKeys).toContain("schedule-a");
          expect(coverage.manualEntryNotices.join("\n").toLowerCase()).not.toContain("investment interest");
        } else {
          expect(invItem?.key).toBe("investment-interest");
          expect(invItem?.enteredCents).toBe(draft.scheduleA?.investmentInterest?.expensesCents);
          expect(invItem?.enteredCents).not.toBe(electionCents);
        }
      },
    });
  });

  it("emits a Schedule A PMI notice when allowed direct PMI differs from Form 1098 Box 5", () => {
    runProperty({
      name: "txf-schedule-a-direct-pmi-vs-1098-box5",
      runs: 60,
      baseSeed: 20260407,
      generate: (rng) => {
        const filingStatus = rng.pick(FILING_STATUSES);
        const mode = rng.pick(["match", "direct-override", "phased-out"] as const);
        const box5PmiCents = rng.cents(1_000, 3_000);
        const directPmiCents = mode === "direct-override" ? box5PmiCents + rng.cents(200, 1_500) : undefined;
        const wagesCents =
          mode === "phased-out" ? (filingStatus === "mfs" ? 5_250_000 : 10_500_000) : filingStatus === "mfs" ? 4_000_000 : 8_000_000;
        const draft: TaxReturnInputDraft = {
          taxYear: 2026,
          filingStatus,
          roundingMode: "cents",
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 1_200_000 }],
          form1098s: [
            {
              id: "f1098-1",
              lender: "Lender",
              box1MortgageInterestCents: 1_500_000,
              box2OutstandingPrincipalCents: 20_000_000,
              box5MortgageInsurancePremiumsCents: box5PmiCents,
              box6PointsPaidCents: 0,
              box10PropertyTaxesCents: 300_000,
            },
          ],
          ...(directPmiCents !== undefined ? { scheduleA: { mortgageInsurancePremiumsCents: directPmiCents } } : {}),
        };
        return { draft, mode, box5PmiCents, directPmiCents };
      },
      check: ({ draft, mode, box5PmiCents, directPmiCents }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

        const coverage = describeTxfCoverage(draft, result);
        const pmiItem = (coverage.uncoveredScheduleAItems ?? []).find((item) => item.key === "mortgage-insurance-premiums");
        expect(pmiItem?.key).toBe("mortgage-insurance-premiums");
        const expectSuppressed = mode === "match";
        expect(pmiItem?.coveredByForm1098Notice).toBe(expectSuppressed);
        const hasLine8dNotice = coverage.manualEntryNotices.some((n) => n.includes("line 8d"));
        expect(hasLine8dNotice).toBe(!expectSuppressed);
        if (mode === "direct-override" && directPmiCents !== undefined) {
          expect(pmiItem?.deductionCents).toBe(directPmiCents);
          expect(pmiItem?.deductionCents).not.toBe(box5PmiCents);
        }
      },
    });
  });
});
