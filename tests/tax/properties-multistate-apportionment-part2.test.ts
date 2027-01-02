import { describe, expect, it } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { FILING_STATUSES, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { ApportionedStateReturn } from "../../src/tax/core/state-types.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  CALCULATED_STATES,
  NC_PARAMS,
  NO_INCOME_TAX_STATES,
  roundRatioToFourDecimals,
  summarizeMultiStateReturns,
} from "../../src/tax/states/index.js";
import { hasWageReciprocity, isReverseCreditPair } from "../../src/tax/states/other-state-credit-warnings.js";
import { apportioned, fence, fenceCodes, roundingModes, wage } from "../helpers/properties-multistate-apportionment-helpers.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

function eligibleTax(row: ApportionedStateReturn): number {
  if (row.ostcEligibleTaxCents === undefined) throw new Error(`Missing OSTC base for ${row.code}`);
  return row.ostcEligibleTaxCents;
}

const STATES_WITH_OWN_CREDIT_FORM: ReadonlySet<string> = new Set(["AR", "GA", "IN", "KY", "MD", "MO", "PA", "SC", "VA"]);

describe("multi-state and part-year apportionment", () => {
  it("reconciles NC Schedule PN part-year deductions, ratios, payments, and transfer lines across years and statuses", () => {
    runProperty({
      name: "NC part-year Schedule PN invariants and transfer-sheet closure",
      runs: 120,
      baseSeed: 0x51_1004,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(roundingModes),
        residency: rng.pick(["part_year", "nonresident"] as const),
        basisPoints: rng.int(0, 10_000),
        ncWagesCents: rng.cents(0, 250_000),
        awayWagesCents: rng.cents(0, 250_000),
        treasuryInterestCents: rng.cents(0, 15_000),
        ncQualifyingChildCount: rng.int(0, 3),
        ncWithheldCents: rng.cents(0, 15_000),
        ncEstimatedPaymentsCents: rng.cents(0, 10_000),
      }),
      check: ({
        taxYear,
        filingStatus,
        roundingMode,
        residency,
        basisPoints,
        ncWagesCents,
        awayWagesCents,
        treasuryInterestCents,
        ncQualifyingChildCount,
        ncWithheldCents,
        ncEstimatedPaymentsCents,
      }) => {
        const ratio = basisPoints / 10_000;
        const baseInput: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          state: "NC",
          ncQualifyingChildCount,
          ncEstimatedPaymentsCents,
          w2s: [wage("nc", "NC", ncWagesCents, ncWithheldCents), wage("va", "VA", awayWagesCents, 10_000)],
          form1099Ints: [{ id: "int", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryInterestCents }],
        };
        const resident = calculateReturn(baseInput);
        const partYearResult = calculateReturn({
          ...baseInput,
          partYearStates: [
            { state: "NC", residency, apportionmentRatio: ratio },
            { state: "VA", residency: "part_year", apportionmentRatio: (10_000 - basisPoints) / 10_000 },
          ],
        });

        const quantum = roundingMode === "wholeDollar" ? 100 : 1;
        const expectedTaxable = apportioned(resident.state.taxableIncomeCents, basisPoints, 10_000, quantum);
        const expectedTax = apportioned(expectedTaxable, Math.round(NC_PARAMS[taxYear].flatRate * 1_000_000), 1_000_000, quantum);
        const residentPayments = resident.state.withholdingCents + resident.state.estimatedPaymentsCents;
        const expectedBalance = residentPayments - expectedTax;

        expect(partYearResult.state.taxableIncomeCents).toBe(expectedTaxable);
        expect(partYearResult.state.totalTaxCents).toBe(expectedTax);
        expect(partYearResult.state.refundCents - partYearResult.state.amountOwedCents).toBe(expectedBalance);

        const expectedForm = `NC D-400 (${residency === "part_year" ? "Part-Year" : "Nonresident"} / Schedule PN)`;
        expect(partYearResult.state.formName).toBe(expectedForm);

        const sheet = buildFilingTransferSheet(partYearResult);
        const ncSheet = sheet.filter((row) => row.form === expectedForm);
        expect(ncSheet.map((row) => row.line)).toEqual([
          "6",
          "9",
          "10b",
          "11",
          "12a",
          "12b",
          "14",
          "15",
          "20",
          expectedBalance >= 0 ? "28" : "27",
        ]);
        expect(ncSheet.find((row) => row.line === "12b")?.amountCents).toBe(resident.state.taxableIncomeCents);
        expect(ncSheet.find((row) => row.line === "14")?.amountCents).toBe(expectedTaxable);
        expect(ncSheet.find((row) => row.line === "15")?.amountCents).toBe(expectedTax);
        expect(ncSheet.find((row) => row.line === "20")?.amountCents).toBe(residentPayments);
        expect(ncSheet.find((row) => row.line === (expectedBalance >= 0 ? "28" : "27"))?.amountCents).toBe(Math.abs(expectedBalance));
        if (roundingMode === "wholeDollar") {
          for (const row of sheet) {
            expect(row.amountCents % 100).toBe(0);
          }
        }
      },
    });
  });

  it("matches unapportioned full-year tax to the cent across all 51 jurisdictions", () => {
    for (const state of [...CALCULATED_STATES, ...NO_INCOME_TAX_STATES]) {
      const input: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state, w2s: [wage("a", state, 12_500_000, 450_000)] };
      const legacy = calculateReturn(input);
      const explicit = calculateReturn({ ...input, partYearStates: [{ state, residency: "full_year" }] });
      const row = explicit.stateReturns![0]!;
      expect(row.taxableIncomeCents).toBe(legacy.state.taxableIncomeCents);
      expect(row.totalTaxCents).toBe(legacy.state.totalTaxCents);
      expect(row.apportionedTaxBeforeCreditsCents).toBe(legacy.state.totalTaxCents);
      expect(row.otherStateTaxCreditCents).toBe(0);
      expect(row.lines).toEqual(legacy.state.lines);
      if (row.status === "calculated") {
        expect(row.refundCents).toBe(legacy.state.refundCents);
        expect(row.amountOwedCents).toBe(legacy.state.amountOwedCents);
      } else {
        expect(row.refundCents).toBe(450_000);
        expect(row.warnings.map(({ code }) => code)).toContain("STATE_WITHHOLDING_NO_INCOME_TAX");
      }
      expect(explicit.invariants).toEqual([]);
    }
  });

  it("enforces other-state tax credit bounds, conservation, permutation invariance, and transfer-sheet closure", () => {
    runProperty({
      name: "resident and nonresident anti-double-taxation credit invariants",
      runs: 120,
      baseSeed: 0x51_1005,
      generate: (rng) => {
        const states = rng.shuffle(CALCULATED_STATES);
        const residentState = states.find((state) => !STATES_WITH_OWN_CREDIT_FORM.has(state))!;
        return {
          residentState,
          workState: states.find((state) => state !== residentState)!,
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(roundingModes),
          workBasisPoints: rng.int(1, 10_000),
          wagesCents: rng.cents(30_000, 400_000),
          resWithheldCents: rng.cents(0, 20_000),
          workWithheldCents: rng.cents(0, 20_000),
        };
      },
      check: ({
        residentState,
        workState,
        taxYear,
        filingStatus,
        roundingMode,
        workBasisPoints,
        wagesCents,
        resWithheldCents,
        workWithheldCents,
      }) => {
        const workRatio = workBasisPoints / 10_000;
        const baseInput: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode,
          state: residentState,
          w2s: [
            wage("res", residentState, Math.floor(wagesCents / 2), resWithheldCents),
            wage("work", workState, wagesCents - Math.floor(wagesCents / 2), workWithheldCents),
          ],
        };
        const forwardInput: TaxReturnInputDraft = {
          ...baseInput,
          partYearStates: [
            { state: residentState, residency: "full_year" },
            { state: workState, residency: "nonresident", apportionmentRatio: workRatio },
          ],
        };
        const forward = calculateReturn(forwardInput);
        const reversed = calculateReturn({
          ...baseInput,
          partYearStates: [
            { state: workState, residency: "nonresident", apportionmentRatio: workRatio },
            { state: residentState, residency: "full_year" },
          ],
        });

        const resRow = forward.stateReturns!.find((r) => r.code === residentState)!;
        const workRow = forward.stateReturns!.find((r) => r.code === workState)!;
        const quantum = roundingMode === "wholeDollar" ? 100 : 1;
        const nrScale = ["AZ", "IL", "IN", "OR", "VA"].includes(workState) ? 1_000 : 10_000;
        const scaledWorkBp = nrScale === 1_000 ? Math.floor((workBasisPoints * 2 + 10) / 20) : workBasisPoints;
        const expectedResTaxOnOverlap =
          scaledWorkBp === nrScale
            ? eligibleTax(resRow)
            : Math.min(eligibleTax(resRow), apportioned(eligibleTax(resRow), scaledWorkBp, nrScale, quantum));
        const isReverse = isReverseCreditPair(residentState, workState);
        const expectedCredit =
          !isReverse && hasWageReciprocity(residentState, workState) ? 0 : Math.min(expectedResTaxOnOverlap, eligibleTax(workRow));
        expect(resRow.otherStateTaxCreditCents).toBe(isReverse ? 0 : expectedCredit);
        expect(workRow.otherStateTaxCreditCents).toBe(isReverse ? expectedCredit : 0);
        for (const row of [resRow, workRow]) {
          expect(row.totalTaxCents).toBe(Math.max(0, row.apportionedTaxBeforeCreditsCents - row.otherStateTaxCreditCents));
          expect(row.totalTaxCents).toBeGreaterThanOrEqual(0);
          expect(row.otherStateTaxCreditCents).toBeLessThanOrEqual(eligibleTax(row));
        }

        const summary = summarizeMultiStateReturns(forward.stateReturns!);
        const resGross = resRow.apportionedTaxBeforeCreditsCents;
        const workGross = workRow.apportionedTaxBeforeCreditsCents;
        expect(summary.totalTaxBeforeCreditsCents).toBe(resGross + workGross);
        expect(summary.totalOtherStateTaxCreditCents).toBe(expectedCredit);
        const appliedToTax = Math.min(expectedCredit, isReverse ? workGross : resGross);
        expect(summary.totalTaxCents).toBe(resGross + workGross - appliedToTax);
        expect((isReverse ? workRow : resRow).refundableCreditsCents ?? 0).toBeGreaterThanOrEqual(expectedCredit - appliedToTax);
        expect(summary.totalTaxCents).toBeGreaterThanOrEqual(isReverse ? resGross : workGross);
        expect(summary.totalTaxCents).toBeLessThanOrEqual(resGross + workGross);
        expect(summary.netBalanceCents).toBe(summary.totalPaymentsCents - summary.totalTaxCents);
        expect(summary.netBalanceCents).toBe(summary.totalRefundCents - summary.totalAmountOwedCents);
        expect(forward.invariants).toEqual([]);
        expect(fenceCodes(forwardInput)).not.toContain(fence);

        const revRes = reversed.stateReturns!.find((r) => r.code === residentState)!;
        const revWork = reversed.stateReturns!.find((r) => r.code === workState)!;
        expect(revRes.totalTaxCents).toBe(resRow.totalTaxCents);
        expect(revRes.otherStateTaxCreditCents).toBe(resRow.otherStateTaxCreditCents);
        expect(revWork.totalTaxCents).toBe(workRow.totalTaxCents);
        expect(summarizeMultiStateReturns(reversed.stateReturns!)).toEqual(summary);

        const sheet = buildFilingTransferSheet(forward);
        const summarySheet = sheet.filter((row) => row.form === "Multi-State Summary");
        expect(summarySheet.find((row) => row.line === "Gross Tax")?.amountCents).toBe(summary.totalTaxBeforeCreditsCents);
        expect(summarySheet.find((row) => row.line === "Total Tax")?.amountCents).toBe(summary.totalTaxCents);
        expect(summarySheet.find((row) => row.line === "Payments")?.amountCents).toBe(summary.totalPaymentsCents);
        if (expectedCredit > 0) {
          expect(summarySheet.find((row) => row.line === "Credits")?.amountCents).toBe(expectedCredit);
        }
        if (roundingMode === "wholeDollar") {
          for (const row of sheet) {
            expect(row.amountCents % 100).toBe(0);
          }
        }
      },
    });
  });

  it("handles overlapping part-year/nonresident and multi-nonresident credits without over-crediting", () => {
    runProperty({
      name: "multi-nonresident and part-year overlap conservation",
      runs: 80,
      baseSeed: 0x51_1006,
      generate: (rng) => {
        const [res, nr1, nr2] = rng.shuffle(CALCULATED_STATES);
        return {
          res: res!,
          nr1: nr1!,
          nr2: nr2!,
          r1: rng.int(1, 9_000),
          r2: rng.int(1, 9_000),
          partYearBp: rng.int(6_000, 9_500),
          nrOverlapBp: rng.int(5_000, 8_000),
          wagesCents: rng.cents(50_000, 350_000),
          roundingMode: rng.pick(roundingModes),
        };
      },
      check: ({ res, nr1, nr2, r1, r2, partYearBp, nrOverlapBp, wagesCents, roundingMode }) => {
        const multiNr = calculateReturn({
          taxYear: 2025,
          filingStatus: "mfj",
          roundingMode,
          state: res,
          w2s: [wage("a", res, wagesCents)],
          partYearStates: [
            { state: res, residency: "full_year" },
            { state: nr1, residency: "nonresident", apportionmentRatio: r1 / 10_000 },
            { state: nr2, residency: "nonresident", apportionmentRatio: r2 / 10_000 },
          ],
        });
        const resRow = multiNr.stateReturns!.find((row) => row.code === res)!;
        const nr1Row = multiNr.stateReturns!.find((row) => row.code === nr1)!;
        const nr2Row = multiNr.stateReturns!.find((row) => row.code === nr2)!;
        expect(resRow.otherStateTaxCreditCents).toBeLessThanOrEqual(eligibleTax(resRow));
        expect(resRow.otherStateTaxCreditCents).toBeLessThanOrEqual(eligibleTax(nr1Row) + eligibleTax(nr2Row));
        for (const item of resRow.otherStateTaxCredits) {
          expect(item.creditCents).toBeLessThanOrEqual(item.residentTaxOnOverlapCents);
          expect(item.creditCents).toBeLessThanOrEqual(item.nonresidentTaxPaidOnOverlapCents);
        }
        expect(resRow.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(multiNr.invariants).toEqual([]);

        const partYearOverlap = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          state: res,
          w2s: [wage("a", res, wagesCents)],
          partYearStates: [
            { state: res, residency: "part_year", apportionmentRatio: partYearBp / 10_000 },
            { state: nr1, residency: "nonresident", apportionmentRatio: nrOverlapBp / 10_000 },
          ],
        });
        const pyRes = partYearOverlap.stateReturns!.find((row) => row.code === res)!;
        const pyNr = partYearOverlap.stateReturns!.find((row) => row.code === nr1)!;
        const hasOverlap = partYearBp + nrOverlapBp > 10_000;
        if (!hasOverlap) {
          expect(pyRes.otherStateTaxCreditCents).toBe(0);
        } else {
          expect(pyRes.otherStateTaxCreditCents).toBeLessThanOrEqual(eligibleTax(pyRes));
          expect(pyRes.otherStateTaxCreditCents).toBeLessThanOrEqual(eligibleTax(pyNr));
        }
      },
    });
  });

  it("rounds derived NC Schedule PN source ratios to 4 decimal places matching explicit 0.6513 parity", () => {
    expect(roundRatioToFourDecimals({ num: 6_513_123n, den: 10_000_000n })).toEqual({ num: 6_513n, den: 10_000n });
    expect(roundRatioToFourDecimals({ num: 6_513_500n, den: 10_000_000n })).toEqual({ num: 6_514n, den: 10_000n });
    runProperty({
      name: "NC Schedule PN 4-decimal derived ratio parity",
      runs: 100,
      baseSeed: 0x51_1007,
      generate: (rng) => {
        const agiCents = rng.cents(30_000, 400_000);
        const sourceCents = rng.int(0, agiCents);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(roundingModes),
          agiCents,
          sourceCents,
        };
      },
      check: ({ taxYear, filingStatus, roundingMode, agiCents, sourceCents }) => {
        const expectedRatio = roundRatioToFourDecimals({ num: BigInt(sourceCents), den: BigInt(agiCents) });
        const expectedDecimal = Number(expectedRatio.num) / Number(expectedRatio.den);
        const base: TaxReturnInputDraft = { taxYear, filingStatus, roundingMode, state: "NC", w2s: [wage("nc", "NC", agiCents)] };
        const derived = calculateReturn({
          ...base,
          partYearStates: [{ state: "NC", residency: "part_year", stateSourceIncomeCents: sourceCents }],
        });
        const explicit = calculateReturn({
          ...base,
          partYearStates: [{ state: "NC", residency: "part_year", apportionmentRatio: expectedDecimal }],
        });
        expect(derived.stateReturns?.[0]?.apportionmentRatio).toBe(expectedDecimal);
        expect(derived.state.taxableIncomeCents).toBe(explicit.state.taxableIncomeCents);
        expect(derived.state.totalTaxCents).toBe(explicit.state.totalTaxCents);
        expect(derived.invariants).toEqual([]);
      },
    });
  });
});
