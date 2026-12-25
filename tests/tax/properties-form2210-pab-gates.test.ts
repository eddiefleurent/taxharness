import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { privateActivityBondInterestCentsFor } from "../../src/tax/form-6251.js";
import { scopeFences } from "../../src/tax/scope-fences.js";
import { ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

function oracleRound(cents: number, roundingMode: "cents" | "wholeDollar"): number {
  return roundingMode === "wholeDollar" ? 100 * Math.round(cents / 100) : cents;
}

describe("Form 2210 blocking gate and resolution oracle properties", () => {
  it("blocks underpaid returns without form2210 and clears readiness via safe harbor, IRS billing, or dated payments", () => {
    runProperty({
      name: "form2210-blocking-and-resolution-oracle",
      runs: 80,
      baseSeed: 0x2210_2026,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.int(120_000, 350_000) * 100,
        withheldPct: rng.pick([0, 30, 55, 80, 92]),
        datedPaymentCents: rng.int(0, 8_000) * 100,
      }),
      check: ({ taxYear, filingStatus, wagesCents, withheldPct, datedPaymentCents }) => {
        const probe: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          spouseItemizes: filingStatus === "mfs" ? false : undefined,
          ...(filingStatus === "hoh" ? { reviewedWarnings: ["HOH_NO_QUALIFYING_PERSON"] } : {}),
          roundingMode: "wholeDollar",
          state: "none",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        };
        const totalTaxCents = calculateReturn(probe).federal.totalTaxCents;
        const withheldCents = Math.floor((totalTaxCents * withheldPct) / 100);
        const base: TaxReturnInputDraft = {
          ...probe,
          w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents }],
        };
        const calc = calculateReturn(base);
        expect(calc.invariants).toEqual([]);
        const balanceDueCents = Math.max(0, -calc.federal.refundOrOwedCents);
        const totalPaidCents = calc.federal.totalWithheldCents + calc.federal.estimatedPaymentsCents;
        const expectedUnderpaymentBlock = balanceDueCents >= 100_000 && totalPaidCents * 10 < calc.federal.totalTaxCents * 9;

        const baseReadiness = filingReadiness(base, calc);
        expect(baseReadiness.reasons.some((r) => r.code === "FORM_2210_UNDERPAYMENT_REVIEW")).toBe(expectedUnderpaymentBlock);
        expect(baseReadiness.manualSteps.some((s) => s.code === "FORM_2210_UNDERPAYMENT_REVIEW")).toBe(false);
        expect(baseReadiness.status).toBe(expectedUnderpaymentBlock ? "draft" : "ready");

        if (!expectedUnderpaymentBlock) return;

        const safeHarborInput: TaxReturnInputDraft = {
          ...base,
          form2210: { priorYearTaxCents: Math.min(withheldCents, totalTaxCents), priorYearAgiCents: 50_000_00 },
        };
        const safeCalc = calculateReturn(safeHarborInput);
        expect(safeCalc.invariants).toEqual([]);
        expect(safeCalc.federal.form2210?.safeHarborMet).toBe(true);
        const safeReadiness = filingReadiness(safeHarborInput, safeCalc);
        expect(safeReadiness.status).toBe("ready");
        expect(safeReadiness.reasons).toEqual([]);

        const highPriorTaxCents = totalTaxCents * 2;
        const irsInput: TaxReturnInputDraft = {
          ...base,
          form2210: { priorYearTaxCents: highPriorTaxCents, priorYearAgiCents: 200_000_00, letIrsCalculatePenalty: true },
        };
        const irsCalc = calculateReturn(irsInput);
        expect(irsCalc.invariants).toEqual([]);
        expect(filingReadiness(irsInput, irsCalc).status).toBe("ready");

        const datedInput: TaxReturnInputDraft = {
          ...base,
          form2210: {
            priorYearTaxCents: highPriorTaxCents,
            priorYearAgiCents: 200_000_00,
            penaltyTiming: {
              estimatedPayments: datedPaymentCents > 0 ? [{ date: `${taxYear}-06-15`, amountCents: datedPaymentCents }] : [],
              asOfDate: `${taxYear + 1}-04-15`,
            },
          },
        };
        const datedCalc = calculateReturn(datedInput);
        expect(datedCalc.invariants).toEqual([]);
        expect(datedCalc.federal.estimatedPaymentsCents).toBe(datedPaymentCents);
        expect(datedCalc.federal.form2210?.totalPaidCents).toBe(
          datedCalc.federal.totalWithheldCents + datedCalc.federal.excessSocialSecurityCreditCents + datedPaymentCents,
        );
        expect(datedCalc.federal.form2210?.estimatedPenaltyCents).toBeGreaterThanOrEqual(0);
        expect(filingReadiness(datedInput, datedCalc).status).toBe("ready");
      },
    });
  });
});

describe("Form 6251 private activity bond blocking gate and exclusion conservation oracle properties", () => {
  it("blocks until confirmed, clamps exclusions to reported bond interest, and conserves AMTI in exact cents", () => {
    runProperty({
      name: "form6251-pab-gate-and-exclusion-oracle",
      runs: 100,
      baseSeed: 0x6251_2026,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.int(80_000, 260_000) * 100,
        directPabCents: rng.pick([0, rng.int(1, 5_000_000)]),
        intBox9Cents: rng.pick([0, rng.int(1, 8_000_000)]),
        divBox13Cents: rng.int(1, 8_000_000),
        excludedCents: rng.pick([0, rng.int(1, 5_000_000), rng.int(5_000_001, 25_000_000)]),
      }),
      check: ({ taxYear, filingStatus, roundingMode, wagesCents, directPabCents, intBox9Cents, divBox13Cents, excludedCents }) => {
        const grossPabCents = directPabCents + intBox9Cents + divBox13Cents;
        const expectedClampedExcluded = Math.min(grossPabCents, Math.max(0, excludedCents));
        const expectedNetPabCents = grossPabCents - expectedClampedExcluded;

        const unconfirmed: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          spouseItemizes: filingStatus === "mfs" ? false : undefined,
          ...(filingStatus === "hoh" ? { reviewedWarnings: ["HOH_NO_QUALIFYING_PERSON"] } : {}),
          roundingMode,
          state: "none",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: wagesCents, box2FedWithheldCents: wagesCents }],
          privateActivityBondInterestCents: directPabCents,
          privateActivityBondExcludedCents: excludedCents,
          form1099Ints: [
            {
              id: "int-1",
              payer: "Muni Bank",
              box1InterestCents: 0,
              box8TaxExemptInterestCents: intBox9Cents,
              box9PrivateActivityBondInterestCents: intBox9Cents,
            },
          ],
          form1099Divs: [
            {
              id: "div-1",
              payer: "Muni Fund",
              box1aOrdinaryDividendsCents: 0,
              exemptInterestDividendsCents: divBox13Cents,
              box13SpecifiedPrivateActivityBondInterestCents: divBox13Cents,
            },
          ],
        };

        const netDirectHelper = privateActivityBondInterestCentsFor(TaxReturnInputSchema.parse(unconfirmed));
        expect(netDirectHelper).toBe(expectedNetPabCents);
        expect(netDirectHelper + expectedClampedExcluded).toBe(grossPabCents);
        expect(netDirectHelper).toBeGreaterThanOrEqual(0);

        const unconfirmedCalc = calculateReturn(unconfirmed);
        expect(unconfirmedCalc.invariants).toEqual([]);
        const unconfirmedFences = scopeFences(unconfirmed, unconfirmedCalc);
        expect(unconfirmedFences.reasons.some((r) => r.code === "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW")).toBe(true);
        expect(unconfirmedFences.manualSteps.some((s) => s.code === "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW")).toBe(false);
        expect(filingReadiness(unconfirmed, unconfirmedCalc).status).toBe("draft");

        const confirmed: TaxReturnInputDraft = { ...unconfirmed, privateActivityBondAmtConfirmed: true };
        const confirmedCalc = calculateReturn(confirmed);
        expect(confirmedCalc.invariants).toEqual([]);
        expect(scopeFences(confirmed, confirmedCalc).reasons.some((r) => r.code === "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW")).toBe(false);
        if (roundingMode === "wholeDollar") {
          expect(filingReadiness(confirmed, confirmedCalc).status).toBe("ready");
        }

        const expectedLine2g = oracleRound(expectedNetPabCents, roundingMode);
        if (expectedLine2g > 0) {
          expect(confirmedCalc.federal.form6251?.privateActivityBondInterestCents).toBe(expectedLine2g);
        } else if (confirmedCalc.federal.form6251) {
          expect(confirmedCalc.federal.form6251.privateActivityBondInterestCents).toBe(0);
        }

        const withoutExclusion = calculateReturn({ ...confirmed, privateActivityBondExcludedCents: 0 });
        const fWithout = withoutExclusion.federal.form6251;
        const fWith = confirmedCalc.federal.form6251;
        if (fWithout && fWith) {
          const expectedGrossLine2g = oracleRound(grossPabCents, roundingMode);
          expect(fWithout.privateActivityBondInterestCents).toBe(expectedGrossLine2g);
          expect(fWith.privateActivityBondInterestCents).toBe(expectedLine2g);
          const mfsAdjDelta = fWithout.mfsHighIncomeAdjustmentCents - fWith.mfsHighIncomeAdjustmentCents;
          expect(fWithout.amtiCents - fWith.amtiCents).toBe(expectedGrossLine2g - expectedLine2g + mfsAdjDelta);
        }
      },
    });
  });

  it("raises the Form 6251 bond gate only for unconfirmed box 9 interest and never a Form 2210 gate when the IRS computes the penalty", () => {
    runProperty({
      name: "form2210-pab-engine-gates",
      runs: 120,
      baseSeed: 0x6251_2210,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.int(20_000, 400_000) * 100,
        withheldPercent: rng.int(0, 40),
        estimatedCents: rng.pick([0, rng.int(1, 6_000_000)]),
        box9Cents: rng.pick([0, rng.int(1, 3_000_000)]),
        confirmed: rng.pick([undefined, true]),
        form2210: rng.pick([undefined, "bare", "irs"] as const),
      }),
      check: ({ taxYear, filingStatus, roundingMode, wagesCents, withheldPercent, estimatedCents, box9Cents, confirmed, form2210 }) => {
        const input: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          spouseItemizes: filingStatus === "mfs" ? false : undefined,
          ...(filingStatus === "hoh" ? { reviewedWarnings: ["HOH_NO_QUALIFYING_PERSON"] } : {}),
          roundingMode,
          state: "none",
          federalDependentCredits: { dependents: [] },
          fedEstimatedPaymentsCents: estimatedCents,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: Math.round((wagesCents * withheldPercent) / 100),
            },
          ],
          form1099Ints: [
            {
              id: "i1",
              payer: "Muni",
              box1InterestCents: 0,
              box8TaxExemptInterestCents: box9Cents,
              box9PrivateActivityBondInterestCents: box9Cents,
            },
          ],
          privateActivityBondAmtConfirmed: confirmed,
          form2210:
            form2210 === undefined
              ? undefined
              : { priorYearTaxCents: 50_000_000, letIrsCalculatePenalty: form2210 === "irs" ? true : undefined },
        };
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const codes = scopeFences(input, result).reasons.map((r) => r.code);
        const engine2210 = codes.includes("FORM_2210_UNDERPAYMENT_REVIEW") || codes.includes("FORM_2210_PENALTY_UNRESOLVED");
        expect(codes.includes("FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW")).toBe(box9Cents > 0 && confirmed !== true);
        if (form2210 === "irs") expect(engine2210).toBe(false);
      },
    });
  });
});
