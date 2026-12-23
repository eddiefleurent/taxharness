import { describe, expect, it } from "vitest";
import {
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

const STATUTORY_STANDARD_DEDUCTION_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_295_000, mfj: 2_590_000, mfs: 1_295_000, hoh: 1_940_000 },
  2023: { single: 1_385_000, mfj: 2_770_000, mfs: 1_385_000, hoh: 2_080_000 },
  2024: { single: 1_460_000, mfj: 2_920_000, mfs: 1_460_000, hoh: 2_190_000 },
  2025: { single: 1_575_000, mfj: 3_150_000, mfs: 1_575_000, hoh: 2_362_500 },
  2026: { single: 1_610_000, mfj: 3_220_000, mfs: 1_610_000, hoh: 2_415_000 },
};

const TOP_BRACKET_START_2026_CENTS: Record<FilingStatus, number> = {
  single: 64_060_000,
  mfj: 76_870_000,
  mfs: 38_435_000,
  hoh: 64_060_000,
};

function roundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return Math.round(cents);
  return cents < 0 ? -Math.floor((-cents + 50) / 100) * 100 : Math.floor((cents + 50) / 100) * 100;
}

function applyRatio(amountCents: number, num: number, den: number, mode: RoundingMode): number {
  if (mode === "wholeDollar") {
    const rawCents = Math.round((amountCents * num) / den);
    return roundLine(rawCents, mode);
  }
  return Math.round((amountCents * num) / den);
}

function oracleStepPhaseout(
  claimedCents: number,
  maxCents: number,
  agiCents: number,
  startCents: number,
  dropPerThousandCents: number,
  ceilSteps: boolean,
): number {
  const capped = Math.min(claimedCents, maxCents);
  if (capped <= 0) return 0;
  const excess = Math.max(0, agiCents - startCents);
  const steps = excess <= 0 ? 0 : ceilSteps ? Math.ceil(excess / 100_000) : Math.floor(excess / 100_000);
  return Math.max(0, capped - steps * dropPerThousandCents);
}

interface OracleCase {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  wagesCents: number;
  interestCents: number;
  investmentInterestExpenseCents: number;
  qualifiedTipsCents: number;
  qualifiedOvertimeCents: number;
  qualifiedAutoLoanInterestCents: number;
  gamblingWinningsCents: number;
  gamblingLossesCents: number;
  qualifiedDisasterLossCents: number;
  irc1341RepaymentCents: number;
  otherItemizedCents: number;
  pre2018NolCents: number;
  post2017NolCents: number;
}

function oracleNolWorksheet(c: OracleCase) {
  const wages = roundLine(c.wagesCents, c.roundingMode);
  const interest = roundLine(c.interestCents, c.roundingMode);
  const gamblingWinnings = roundLine(c.gamblingWinningsCents, c.roundingMode);
  const preNolAgi = wages + interest + gamblingWinnings;

  const invInterestExp = roundLine(c.investmentInterestExpenseCents, c.roundingMode);
  const deductibleInvInterest = Math.min(invInterestExp, interest);

  const rawGamblingLoss = roundLine(c.gamblingLossesCents, c.roundingMode);
  const effectiveGamblingLoss = c.taxYear >= 2026 ? applyRatio(rawGamblingLoss, 9, 10, c.roundingMode) : rawGamblingLoss;
  const deductibleGamblingLoss = Math.min(effectiveGamblingLoss, gamblingWinnings);

  const disasterLoss = roundLine(c.qualifiedDisasterLossCents, c.roundingMode);
  const irc1341Deduction =
    roundLine(c.irc1341RepaymentCents, c.roundingMode) > 300_000 ? roundLine(c.irc1341RepaymentCents, c.roundingMode) : 0;
  const otherItemized = roundLine(c.otherItemizedCents, c.roundingMode);

  let obbbTips = 0;
  let obbbOvertime = 0;
  let obbbAuto = 0;
  if (c.taxYear >= 2025) {
    const startTipsOt = c.filingStatus === "mfj" ? 30_000_000 : 15_000_000;
    const startAuto = c.filingStatus === "mfj" ? 20_000_000 : 10_000_000;
    if (c.filingStatus !== "mfs") {
      obbbTips = oracleStepPhaseout(roundLine(c.qualifiedTipsCents, c.roundingMode), 2_500_000, preNolAgi, startTipsOt, 10_000, false);
      const otCap = c.filingStatus === "mfj" ? 2_500_000 : 1_250_000;
      obbbOvertime = oracleStepPhaseout(roundLine(c.qualifiedOvertimeCents, c.roundingMode), otCap, preNolAgi, startTipsOt, 10_000, false);
    }
    obbbAuto = oracleStepPhaseout(
      roundLine(c.qualifiedAutoLoanInterestCents, c.roundingMode),
      1_000_000,
      preNolAgi,
      startAuto,
      20_000,
      true,
    );
  }
  const obbbTotal = obbbTips + obbbOvertime + obbbAuto;
  const incomeBeforeItemizing = preNolAgi - obbbTotal;

  const itemizedBeforeSection68 = deductibleInvInterest + deductibleGamblingLoss + disasterLoss + irc1341Deduction + otherItemized;
  const section68Reduction =
    c.taxYear >= 2026
      ? applyRatio(
          Math.min(itemizedBeforeSection68, Math.max(0, incomeBeforeItemizing - TOP_BRACKET_START_2026_CENTS[c.filingStatus])),
          2,
          37,
          c.roundingMode,
        )
      : 0;
  const itemizedAfterSection68 = itemizedBeforeSection68 - section68Reduction;

  const standardDeduction = STATUTORY_STANDARD_DEDUCTION_CENTS[c.taxYear][c.filingStatus] + disasterLoss;
  const allowableDeduction = Math.max(standardDeduction, itemizedAfterSection68);

  const taxableBeforeNolCents = Math.max(0, preNolAgi - allowableDeduction - obbbTotal);
  const pre2018In = roundLine(c.pre2018NolCents, c.roundingMode);
  const post2017In = roundLine(c.post2017NolCents, c.roundingMode);
  const pre2018AllowedCents = Math.min(pre2018In, taxableBeforeNolCents);
  const remainingTaxable = Math.max(0, taxableBeforeNolCents - pre2018AllowedCents);
  const post2017LimitCents = applyRatio(remainingTaxable, 80, 100, c.roundingMode);
  const post2017AllowedCents = Math.min(post2017In, post2017LimitCents);
  const allowedDeductionCents = pre2018AllowedCents + post2017AllowedCents;
  const post2017CarryforwardOutCents = post2017In - post2017AllowedCents;

  return {
    taxableBeforeNolCents,
    pre2018AllowedCents,
    post2017LimitCents,
    post2017AllowedCents,
    allowedDeductionCents,
    post2017CarryforwardOutCents,
  };
}

function buildReturnDraft(c: OracleCase): TaxReturnInputDraft {
  return {
    taxYear: c.taxYear,
    filingStatus: c.filingStatus,
    roundingMode: c.roundingMode,
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
    ...(c.interestCents > 0 && { form1099Ints: [{ id: "int1", owner: "primary", payer: "Bank", box1InterestCents: c.interestCents }] }),
    ...(c.gamblingWinningsCents > 0 && { gamblingWinningsCents: c.gamblingWinningsCents }),
    ...(c.investmentInterestExpenseCents > 0 && { investmentInterestExpenseCents: c.investmentInterestExpenseCents }),
    ...(c.qualifiedDisasterLossCents > 0 && { qualifiedDisasterLossCents: c.qualifiedDisasterLossCents }),
    ...((c.gamblingLossesCents > 0 || c.otherItemizedCents > 0) && {
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 0,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        gamblingLossesCents: c.gamblingLossesCents,
        otherItemizedCents: c.otherItemizedCents,
      },
    }),
    ...(c.irc1341RepaymentCents > 0 && { irc1341Repayment: { repaidAmountCents: c.irc1341RepaymentCents, priorYearTaxReductionCents: 0 } }),
    ...((c.qualifiedTipsCents > 0 || c.qualifiedOvertimeCents > 0 || c.qualifiedAutoLoanInterestCents > 0) && {
      obbbDeductions: {
        qualifiedTipsCents: c.qualifiedTipsCents,
        qualifiedOvertimeCents: c.qualifiedOvertimeCents,
        qualifiedAutoLoanInterestCents: c.qualifiedAutoLoanInterestCents,
      },
    }),
    nolCarryforward: { pre2018CarryforwardCents: c.pre2018NolCents, post2017CarryforwardCents: c.post2017NolCents },
  };
}

describe("IRC 172(a)(2)(B)(ii) pre-NOL taxable income and 80% NOL cap property tests", () => {
  it("matches exact 80% NOL cap with $110k Form 4952 investment interest across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      for (const roundingMode of ROUNDING_MODES) {
        const c: OracleCase = {
          taxYear,
          filingStatus: "single",
          roundingMode,
          wagesCents: 10_000_000,
          interestCents: 11_000_000,
          investmentInterestExpenseCents: 11_000_000,
          qualifiedTipsCents: 0,
          qualifiedOvertimeCents: 0,
          qualifiedAutoLoanInterestCents: 0,
          gamblingWinningsCents: 0,
          gamblingLossesCents: 0,
          qualifiedDisasterLossCents: 0,
          irc1341RepaymentCents: 0,
          otherItemizedCents: 0,
          pre2018NolCents: 0,
          post2017NolCents: 20_000_000,
        };
        const expected = oracleNolWorksheet(c);
        const result = calculateReturn(buildReturnDraft(c));
        expect(result.invariants).toEqual([]);
        expect(result.federal.nolCarryforward?.taxableIncomeBeforeNolCents).toBe(10_000_000);
        expect(result.federal.nolCarryforward?.post2017LimitCents).toBe(8_000_000);
        expect(result.federal.nolCarryforward?.allowedDeductionCents).toBe(expected.allowedDeductionCents);
        expect(result.federal.nolCarryforward?.post2017CarryforwardOutCents).toBe(expected.post2017CarryforwardOutCents);
        expect(result.federal.form4952?.deductibleCents).toBe(11_000_000);
      }
    }
  });

  it("matches exact 80% NOL cap with $25k OBBBA qualified tips in 2025 and 2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      for (const roundingMode of ROUNDING_MODES) {
        const c: OracleCase = {
          taxYear,
          filingStatus: "single",
          roundingMode,
          wagesCents: 10_000_000,
          interestCents: 0,
          investmentInterestExpenseCents: 0,
          qualifiedTipsCents: 2_500_000,
          qualifiedOvertimeCents: 0,
          qualifiedAutoLoanInterestCents: 0,
          gamblingWinningsCents: 0,
          gamblingLossesCents: 0,
          qualifiedDisasterLossCents: 0,
          irc1341RepaymentCents: 0,
          otherItemizedCents: 0,
          pre2018NolCents: 0,
          post2017NolCents: 10_000_000,
        };
        const expected = oracleNolWorksheet(c);
        const result = calculateReturn(buildReturnDraft(c));
        expect(result.invariants).toEqual([]);
        expect(result.federal.nolCarryforward?.taxableIncomeBeforeNolCents).toBe(expected.taxableBeforeNolCents);
        expect(result.federal.nolCarryforward?.post2017LimitCents).toBe(expected.post2017LimitCents);
        expect(result.federal.nolCarryforward?.allowedDeductionCents).toBe(expected.allowedDeductionCents);
        expect(result.federal.nolCarryforward?.post2017CarryforwardOutCents).toBe(expected.post2017CarryforwardOutCents);
      }
    }
  });

  it("matches IRC 172(a)(2)(B)(ii) with Form 4684 casualty losses, gambling losses, IRC 1341, and 2026 section 68 in both rounding modes", () => {
    for (const roundingMode of ROUNDING_MODES) {
      const form4684Result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
        form4684: {
          sectionAEvents: [
            {
              description: "Storm",
              federallyDeclaredDisaster: true,
              isQualifiedDisasterLoss: true,
              properties: [
                {
                  costOrAdjustedBasisCents: 5_000_000,
                  insuranceOrReimbursementCents: 0,
                  fmvBeforeCents: 5_000_000,
                  fmvAfterCents: 2_000_000,
                },
              ],
            },
          ],
        },
        nolCarryforward: { pre2018CarryforwardCents: 0, post2017CarryforwardCents: 15_000_000 },
      });
      const disasterNet = 3_000_000 - 50_000;
      const expectedTaxable4684 = 12_000_000 - (STATUTORY_STANDARD_DEDUCTION_CENTS[2025].single + disasterNet);
      const expectedLimit4684 = applyRatio(expectedTaxable4684, 80, 100, roundingMode);
      expect(form4684Result.invariants).toEqual([]);
      expect(form4684Result.federal.nolCarryforward?.taxableIncomeBeforeNolCents).toBe(expectedTaxable4684);
      expect(form4684Result.federal.nolCarryforward?.post2017LimitCents).toBe(expectedLimit4684);

      const form4684CasualtyResult = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
        form4684: {
          sectionAEvents: [
            {
              description: "Flood",
              federallyDeclaredDisaster: true,
              isQualifiedDisasterLoss: false,
              properties: [
                {
                  costOrAdjustedBasisCents: 5_000_000,
                  insuranceOrReimbursementCents: 0,
                  fmvBeforeCents: 5_000_000,
                  fmvAfterCents: 1_000_000,
                },
              ],
            },
          ],
        },
        nolCarryforward: { pre2018CarryforwardCents: 0, post2017CarryforwardCents: 15_000_000 },
      });
      const casualtyNet = 4_000_000 - 10_000 - applyRatio(12_000_000, 10, 100, roundingMode);
      const expectedTaxableCasualty = 12_000_000 - casualtyNet;
      const expectedLimitCasualty = applyRatio(expectedTaxableCasualty, 80, 100, roundingMode);
      expect(form4684CasualtyResult.invariants).toEqual([]);
      expect(form4684CasualtyResult.federal.nolCarryforward?.taxableIncomeBeforeNolCents).toBe(expectedTaxableCasualty);
      expect(form4684CasualtyResult.federal.nolCarryforward?.post2017LimitCents).toBe(expectedLimitCasualty);

      const gamblingCase: OracleCase = {
        taxYear: 2026,
        filingStatus: "single",
        roundingMode,
        wagesCents: 10_000_000,
        interestCents: 0,
        investmentInterestExpenseCents: 0,
        qualifiedTipsCents: 0,
        qualifiedOvertimeCents: 0,
        qualifiedAutoLoanInterestCents: 0,
        gamblingWinningsCents: 5_000_000,
        gamblingLossesCents: 4_000_000,
        qualifiedDisasterLossCents: 0,
        irc1341RepaymentCents: 0,
        otherItemizedCents: 0,
        pre2018NolCents: 0,
        post2017NolCents: 15_000_000,
      };
      const expectedGambling = oracleNolWorksheet(gamblingCase);
      const gamblingResult = calculateReturn(buildReturnDraft(gamblingCase));
      expect(gamblingResult.invariants).toEqual([]);
      expect(gamblingResult.federal.nolCarryforward?.taxableIncomeBeforeNolCents).toBe(expectedGambling.taxableBeforeNolCents);
      expect(gamblingResult.federal.nolCarryforward?.allowedDeductionCents).toBe(expectedGambling.allowedDeductionCents);

      const irc1341Case: OracleCase = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        wagesCents: 15_000_000,
        interestCents: 0,
        investmentInterestExpenseCents: 0,
        qualifiedTipsCents: 0,
        qualifiedOvertimeCents: 0,
        qualifiedAutoLoanInterestCents: 0,
        gamblingWinningsCents: 0,
        gamblingLossesCents: 0,
        qualifiedDisasterLossCents: 0,
        irc1341RepaymentCents: 4_000_000,
        otherItemizedCents: 0,
        pre2018NolCents: 0,
        post2017NolCents: 15_000_000,
      };
      const expected1341 = oracleNolWorksheet(irc1341Case);
      const irc1341Result = calculateReturn(buildReturnDraft(irc1341Case));
      expect(irc1341Result.invariants).toEqual([]);
      expect(irc1341Result.federal.nolCarryforward?.taxableIncomeBeforeNolCents).toBe(expected1341.taxableBeforeNolCents);
      expect(irc1341Result.federal.nolCarryforward?.allowedDeductionCents).toBe(expected1341.allowedDeductionCents);

      const section68Case: OracleCase = {
        taxYear: 2026,
        filingStatus: "single",
        roundingMode,
        wagesCents: 80_000_000,
        interestCents: 0,
        investmentInterestExpenseCents: 0,
        qualifiedTipsCents: 0,
        qualifiedOvertimeCents: 0,
        qualifiedAutoLoanInterestCents: 0,
        gamblingWinningsCents: 0,
        gamblingLossesCents: 0,
        qualifiedDisasterLossCents: 0,
        irc1341RepaymentCents: 0,
        otherItemizedCents: 10_000_000,
        pre2018NolCents: 0,
        post2017NolCents: 90_000_000,
      };
      const expectedSec68 = oracleNolWorksheet(section68Case);
      const section68Result = calculateReturn(buildReturnDraft(section68Case));
      expect(section68Result.invariants).toEqual([]);
      expect(section68Result.federal.nolCarryforward?.taxableIncomeBeforeNolCents).toBe(expectedSec68.taxableBeforeNolCents);
      expect(section68Result.federal.nolCarryforward?.allowedDeductionCents).toBe(expectedSec68.allowedDeductionCents);
    }
  });

  it("never subtracts section 199A QBI deduction when computing taxableIncomeBeforeNolCents", () => {
    for (const taxYear of TAX_YEARS) {
      const result = calculateReturn({
        taxYear,
        filingStatus: "single",
        roundingMode: "cents",
        state: "none",
        scheduleCBusinesses: [{ businessName: "Consult", grossReceiptsCents: 10_000_000 }],
        nolCarryforward: { pre2018CarryforwardCents: 0, post2017CarryforwardCents: 15_000_000 },
      });
      expect(result.invariants).toEqual([]);
      const preNolAgi = result.federal.agiCents - (result.federal.nolCarryforward?.schedule1Line8aCents ?? 0);
      const expectedTaxableBeforeNol = Math.max(0, preNolAgi - STATUTORY_STANDARD_DEDUCTION_CENTS[taxYear].single);
      expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
      expect(result.federal.nolCarryforward?.taxableIncomeBeforeNolCents).toBe(expectedTaxableBeforeNol);
      expect(result.federal.nolCarryforward?.post2017LimitCents).toBe(Math.round((expectedTaxableBeforeNol * 80) / 100));
    }
  });

  it("preserves pre-2018 100% NOL priority ahead of the post-2017 80% cap with complex deductions", () => {
    const c: OracleCase = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      wagesCents: 10_000_000,
      interestCents: 5_000_000,
      investmentInterestExpenseCents: 5_000_000,
      qualifiedTipsCents: 2_000_000,
      qualifiedOvertimeCents: 0,
      qualifiedAutoLoanInterestCents: 0,
      gamblingWinningsCents: 0,
      gamblingLossesCents: 0,
      qualifiedDisasterLossCents: 0,
      irc1341RepaymentCents: 0,
      otherItemizedCents: 0,
      pre2018NolCents: 3_000_000,
      post2017NolCents: 10_000_000,
    };
    const expected = oracleNolWorksheet(c);
    const result = calculateReturn(buildReturnDraft(c));
    expect(result.invariants).toEqual([]);
    expect(result.federal.nolCarryforward?.taxableIncomeBeforeNolCents).toBe(expected.taxableBeforeNolCents);
    expect(result.federal.nolCarryforward?.pre2018AllowedCents).toBe(expected.pre2018AllowedCents);
    expect(result.federal.nolCarryforward?.post2017LimitCents).toBe(expected.post2017LimitCents);
    expect(result.federal.nolCarryforward?.post2017AllowedCents).toBe(expected.post2017AllowedCents);
    expect(result.federal.nolCarryforward?.allowedDeductionCents).toBe(expected.allowedDeductionCents);
  });

  it("matches the independent IRS Pub 536 / IRC 172(a)(2)(B)(ii) oracle across randomized 2022-2026 returns", () => {
    runProperty({
      name: "nol-80pct-limit-independent-irs-worksheet-oracle",
      runs: 160,
      baseSeed: 0x172a_2026,
      generate: (rng: SeededRng): OracleCase => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const roundingMode = rng.pick(ROUNDING_MODES);
        const highIncome2026 = taxYear === 2026 && rng.bool(0.3);
        const wagesCents = highIncome2026 ? rng.int(400_000, 950_000) * 100 : rng.int(30_000, 220_000) * 100;
        const interestCents = rng.bool(0.55) ? rng.int(5_000, 120_000) * 100 : 0;
        const investmentInterestExpenseCents = interestCents > 0 && rng.bool(0.7) ? rng.int(1_000, 130_000) * 100 : 0;
        const hasObbb = taxYear >= 2025 && rng.bool(0.6);
        const qualifiedTipsCents = hasObbb && rng.bool(0.7) ? rng.int(2_000, 30_000) * 100 : 0;
        const qualifiedOvertimeCents = hasObbb && rng.bool(0.5) ? rng.int(1_000, 20_000) * 100 : 0;
        const qualifiedAutoLoanInterestCents = hasObbb && rng.bool(0.5) ? rng.int(500, 12_000) * 100 : 0;
        const gamblingWinningsCents = rng.bool(0.35) ? rng.int(2_000, 40_000) * 100 : 0;
        const gamblingLossesCents = gamblingWinningsCents > 0 && rng.bool(0.8) ? rng.int(1_000, 45_000) * 100 : 0;
        const qualifiedDisasterLossCents = rng.bool(0.25) ? rng.int(2_000, 25_000) * 100 : 0;
        const irc1341RepaymentCents = rng.bool(0.25) ? rng.int(4_000, 35_000) * 100 : 0;
        const otherItemizedCents = highIncome2026 ? rng.int(25_000, 120_000) * 100 : rng.bool(0.3) ? rng.int(1_000, 20_000) * 100 : 0;
        const pre2018NolCents = rng.bool(0.25) ? rng.int(5_000, 60_000) * 100 : 0;
        const post2017NolCents = rng.int(20_000, 300_000) * 100;
        return {
          taxYear,
          filingStatus,
          roundingMode,
          wagesCents,
          interestCents,
          investmentInterestExpenseCents,
          qualifiedTipsCents,
          qualifiedOvertimeCents,
          qualifiedAutoLoanInterestCents,
          gamblingWinningsCents,
          gamblingLossesCents,
          qualifiedDisasterLossCents,
          irc1341RepaymentCents,
          otherItemizedCents,
          pre2018NolCents,
          post2017NolCents,
        };
      },
      check: (c) => {
        const expected = oracleNolWorksheet(c);
        const result = calculateReturn(buildReturnDraft(c));
        expect(result.invariants).toEqual([]);
        expect(result.federal.nolCarryforward?.taxableIncomeBeforeNolCents).toBe(expected.taxableBeforeNolCents);
        expect(result.federal.nolCarryforward?.pre2018AllowedCents).toBe(expected.pre2018AllowedCents);
        expect(result.federal.nolCarryforward?.post2017LimitCents).toBe(expected.post2017LimitCents);
        expect(result.federal.nolCarryforward?.post2017AllowedCents).toBe(expected.post2017AllowedCents);
        expect(result.federal.nolCarryforward?.allowedDeductionCents).toBe(expected.allowedDeductionCents);
        expect(result.federal.nolCarryforward?.post2017CarryforwardOutCents).toBe(expected.post2017CarryforwardOutCents);
      },
    });
  });
});
