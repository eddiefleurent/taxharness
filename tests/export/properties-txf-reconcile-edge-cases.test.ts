import { describe, expect, it } from "vitest";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj"];
const ROUNDING_MODES = ["cents", "wholeDollar"] as const;

function oracleRound(cents: number, wholeDollar: boolean): number {
  if (!wholeDollar) return cents;
  const neg = cents < 0;
  const mag = Math.abs(cents);
  const rounded = Math.floor((mag + 50) / 100) * 100;
  return neg && rounded !== 0 ? -rounded : rounded;
}

function oracleHalfUpDiv(num: bigint, den: bigint): number {
  return Number((num * 2n + den) / (2n * den));
}

function baseDraft(rng: SeededRng, overrides?: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return {
    taxYear: rng.pick(YEARS),
    filingStatus: rng.pick(STATUSES),
    roundingMode: rng.pick(ROUNDING_MODES),
    state: "CA",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 800_000,
        box3SsWagesCents: 6_000_000,
      },
    ],
    ...overrides,
  };
}

describe("TXF reconciliation edge cases", () => {
  it("reconciles whole-dollar student loan interest when 1098-E and manual interest are both present", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "CA",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 800_000,
          box3SsWagesCents: 6_000_000,
        },
      ],
      form1098Es: [{ id: "e-1", owner: "primary", lenderName: "Navient", box1StudentLoanInterestCents: 80_050 }],
      studentLoanInterest: { interestPaidCents: 10_050, form1098EReceived: false, disqualified: false },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    expect(result.federal.individualBreaks?.studentLoanInterest?.interestPaidCents).toBe(90_200);
    const txf = exportTxf(parsed, result);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();
  });

  it("property: 1098-E plus manual student loan interest reconciles under cents and wholeDollar rounding", () => {
    runProperty({
      name: "student loan interest rounding parity",
      runs: 60,
      baseSeed: 20260711,
      generate: (rng) => {
        const roundingMode = rng.pick(ROUNDING_MODES);
        const filingStatus = rng.pick(STATUSES);
        const num1098E = rng.int(1, 3);
        const form1098Es = Array.from({ length: num1098E }, (_, i) => ({
          id: `e-${i}`,
          owner: filingStatus === "mfj" && rng.bool(0.4) ? ("spouse" as const) : ("primary" as const),
          lenderName: `Lender ${i}`,
          box1StudentLoanInterestCents: rng.int(0, 1_500) * 100 + rng.pick([0, 25, 49, 50, 51, 75, 99]),
        }));
        const primaryManual = rng.int(0, 1_000) * 100 + rng.pick([0, 25, 49, 50, 51, 75, 99]);
        const spouseManual = filingStatus === "mfj" && rng.bool(0.5) ? rng.int(0, 800) * 100 + rng.pick([0, 50, 75]) : 0;
        const draft = baseDraft(rng, {
          filingStatus,
          roundingMode,
          form1098Es,
          studentLoanInterest: {
            interestPaidCents: primaryManual,
            ...(spouseManual > 0 ? { spouseInterestPaidCents: spouseManual } : {}),
            form1098EReceived: false,
            disqualified: false,
          },
        });
        return { draft, form1098Es, primaryManual, spouseManual, wholeDollar: roundingMode === "wholeDollar" };
      },
      check: ({ draft, form1098Es, primaryManual, spouseManual, wholeDollar }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const raw1098E = form1098Es.reduce((sum, f) => sum + f.box1StudentLoanInterestCents, 0);
        const expectedPaid = oracleRound(oracleRound(raw1098E, wholeDollar) + primaryManual + spouseManual, wholeDollar);
        const actualPaid = result.federal.individualBreaks?.studentLoanInterest?.interestPaidCents ?? 0;
        expect(actualPaid).toBe(expectedPaid);

        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

        const sli = result.federal.individualBreaks?.studentLoanInterest;
        if (sli) {
          const tampered = {
            ...result,
            federal: {
              ...result.federal,
              individualBreaks: {
                ...result.federal.individualBreaks,
                studentLoanInterest: { ...sli, interestPaidCents: sli.interestPaidCents + 100 },
              },
            },
          };
          expect(() => reconcileTxfExport(parsed, tampered, txf)).toThrowError(ExportReconciliationError);
          try {
            reconcileTxfExport(parsed, tampered, txf);
          } catch (err) {
            expect(err).toBeInstanceOf(ExportReconciliationError);
            expect((err as ExportReconciliationError).issues.some((i) => i.code === "student_loan_interest_total_mismatch")).toBe(true);
          }
        }
      },
    });
  });

  it("reconciles S-corp ordinary loan repayment gain without Section 1231 activity", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "CA",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 800_000,
          box3SsWagesCents: 6_000_000,
        },
      ],
      sCorpBases: [
        {
          id: "sc-1",
          entityName: "Alpha S-Corp",
          beginningStockBasisCents: 0,
          capitalContributionsCents: 0,
          stockHeldOverOneYear: true,
          increases: {},
          distributionsCents: 0,
          nondeductibleExpensesCents: 0,
          oilGasDepletionCents: 0,
          businessCreditBasisReductionCents: 0,
          nondeductibleCarryoverCents: 0,
          otherDecreasesCents: 0,
          losses: {},
          electLossesBeforeNondeductible: false,
          loans: [
            {
              id: "loan-1",
              kind: "open_account",
              beginningBalanceCents: 1_000_000,
              additionalLoansCents: 0,
              repaymentCents: 250_000,
              beginningDebtBasisCents: 0,
              heldOverOneYear: false,
            },
          ],
        },
      ],
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    expect(result.federal.form4797OrdinaryLossCents).toBe(250_000);
    const txf = exportTxf(parsed, result);
    expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();
  });

  it("property: Form 4797 reconciliation excludes S-corp ordinary loan repayment gains", () => {
    runProperty({
      name: "form 4797 excludes ordinary loan repayment gains",
      runs: 60,
      baseSeed: 20260712,
      generate: (rng) => {
        const roundingMode = rng.pick(ROUNDING_MODES);
        const includeOpen = rng.bool(0.85);
        const includeFormal = rng.bool(0.4);
        const loans: Array<{
          id: string;
          kind: "open_account" | "formal_note";
          beginningBalanceCents: number;
          additionalLoansCents: number;
          repaymentCents: number;
          beginningDebtBasisCents: number;
          heldOverOneYear: boolean;
        }> = [];
        let oracleOrdinaryGain = 0;
        if (includeOpen) {
          const balance = rng.int(10_000, 2_000_000);
          const repayment = rng.int(1, balance);
          const basis = rng.bool(0.5) ? 0 : rng.int(0, balance);
          const nontaxable = basis === 0 ? 0 : Math.min(repayment, oracleHalfUpDiv(BigInt(repayment) * BigInt(basis), BigInt(balance)));
          oracleOrdinaryGain += repayment - nontaxable;
          loans.push({
            id: "open-1",
            kind: "open_account",
            beginningBalanceCents: balance,
            additionalLoansCents: 0,
            repaymentCents: repayment,
            beginningDebtBasisCents: basis,
            heldOverOneYear: rng.bool(0.5),
          });
        }
        if (includeFormal) {
          const balance = rng.int(10_000, 3_000_000);
          const repayment = rng.int(1, balance);
          const basis = rng.int(0, balance);
          loans.push({
            id: "note-1",
            kind: "formal_note",
            beginningBalanceCents: balance,
            additionalLoansCents: 0,
            repaymentCents: repayment,
            beginningDebtBasisCents: basis,
            heldOverOneYear: rng.bool(0.5),
          });
        }
        const s1231Cents = rng.bool(0.7) ? rng.int(-500_000, 1_000_000) : 0;
        const priorRecapture = s1231Cents > 0 && rng.bool(0.5) ? rng.int(0, s1231Cents + 100_000) : 0;
        const draft = baseDraft(rng, {
          roundingMode,
          form4797Section1231GainCents: s1231Cents,
          priorNonrecapturedSection1231LossCents: priorRecapture,
          sCorpBases: [
            {
              id: "sc-1",
              entityName: "Beta S-Corp",
              beginningStockBasisCents: 0,
              capitalContributionsCents: 0,
              stockHeldOverOneYear: true,
              increases: {},
              distributionsCents: 0,
              nondeductibleExpensesCents: 0,
              oilGasDepletionCents: 0,
              businessCreditBasisReductionCents: 0,
              nondeductibleCarryoverCents: 0,
              otherDecreasesCents: 0,
              losses: {},
              electLossesBeforeNondeductible: false,
              loans,
            },
          ],
        });
        return { draft, s1231Cents, priorRecapture, oracleOrdinaryGain, wholeDollar: roundingMode === "wholeDollar" };
      },
      check: ({ draft, s1231Cents, priorRecapture, oracleOrdinaryGain, wholeDollar }) => {
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        const roundedS1231 = oracleRound(s1231Cents, wholeDollar);
        const roundedPrior = oracleRound(priorRecapture, wholeDollar);
        const recaptured = Math.min(Math.max(0, roundedS1231), Math.max(0, roundedPrior));
        const expectedOrd = Math.min(0, roundedS1231) + recaptured + oracleRound(oracleOrdinaryGain, wholeDollar);
        expect(result.federal.form4797OrdinaryLossCents).toBe(expectedOrd);

        const txf = exportTxf(parsed, result);
        expect(() => reconcileTxfExport(parsed, result, txf)).not.toThrow();

        const tampered = {
          ...result,
          federal: { ...result.federal, form4797OrdinaryLossCents: result.federal.form4797OrdinaryLossCents + 100 },
        };
        try {
          reconcileTxfExport(parsed, tampered, txf);
          throw new Error("Expected ExportReconciliationError");
        } catch (err) {
          expect(err).toBeInstanceOf(ExportReconciliationError);
          expect((err as ExportReconciliationError).issues.some((i) => i.code === "unexported_form4797_mismatch")).toBe(true);
        }
      },
    });
  });
});
