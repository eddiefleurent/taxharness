import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { calculateQdcgTax, taxTableMidpointCents } from "../../src/tax/brackets.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { FILING_STATUSES, TAX_YEARS, TaxReturnInputSchema, US_STATE_CODES, type FilingStatus, type RoundingMode, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import {
  calculateStateReturn, CALCULATED_STATES, NC_PARAMS, NO_INCOME_TAX_STATES, STATE_MODULES,
  summarizeMultiStateReturns, type StateFederalContext,
} from "../../src/tax/states/index.js";
import { roundRatioToFourDecimals } from "../../src/tax/states/apportionment.js";
import { hasWageReciprocity, isReverseCreditPair } from "../../src/tax/states/other-state-credit-warnings.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS, NH_INTEREST_DIVIDENDS_TAX_YEARS } from "../../src/tax/states/jurisdictions/nh-interest-dividends.js";
import { WA_CAPITAL_GAINS_DEDUCTION_CENTS, WA_CAPITAL_GAINS_MFS_DEFAULT_DEDUCTION_CENTS } from "../../src/tax/states/jurisdictions/wa-capgains.js";
import { NORTHEAST_PLAINS_MOUNTAIN_STATES, verifyNortheastPlainsMountainApportionmentOracleState, type NortheastPlainsMountainState } from "./state-apportionment-northeast-plains-mountain-oracle.js";
import { STATUTORY_BASELINE_STATES, verifyStatutoryApportionmentOracleState, type StatutoryBaselineState } from "./state-apportionment-oracle.js";
import {
  PLAINS_MOUNTAIN_STATES, verifyPlainsMountainApportionmentOracleState, verifyPlainsMountainStateSpecificRules, type PlainsMountainState,
} from "./state-apportionment-plains-mountain-oracle.js";
import {
  COASTAL_INTERIOR_STATES,
  verifyCoastalInteriorApportionmentOracleState,
  verifyCoastalInteriorStateSpecificInputs,
  type CoastalInteriorState,
} from "./state-apportionment-coastal-interior-oracle.js";
import {
  GREAT_LAKES_SOUTHWEST_STATES, verifyGreatLakesSouthwestApportionmentOracleState, verifyGreatLakesSouthwestBoundariesAndWarnings, type GreatLakesSouthwestState,
} from "./state-apportionment-great-lakes-southwest-oracle.js";
import { verifyLocalTaxOracles } from "./state-local-tax-oracle.js";
import { verifyMunicipalBondConformityOracle } from "./state-muni-bond-oracle.js";
import { ORACLE_FILING_STATUSES, bigRational, bigRoundRatio, type FormalCellExecutionRecord } from "./state-oracle-math.js";
import { createStateVariantRunner } from "./state-oracle-rows.js";
import { creditFormTaxOnOtherIncome } from "./state-credit-form-oracle.js";
import { verifyRetirementAndSocialSecurityOracles } from "./state-retirement-ss-oracle.js";
import { verifyRatioAndOstcOracles } from "./state-ratio-and-ostc-oracle.js";
import { verifySpecializedCalculatorsOracles } from "./state-specialized-calculators-oracle.js";
import { verifyStateCreditsAndSpecializedOracles } from "./state-credits-specialized-oracle.js";
import { verifyPtetAndCommunityPropertyOracles } from "./state-ptet-and-community-property-oracle.js";
import {
  buildStateScheduleProbeBundle, loadStateScheduleProbe, verifySchedule, type Schedule, type StateScheduleProbe,
} from "./state-schedule-oracle.js";
import { wiPublishedDeductionCents, wiPublishedTaxCents } from "./wi-printed-tables-oracle.js";
import { arkansas2026AdjustmentBandTaxes, candidateAmounts, cliffAt, dcTableCeilingDropCents, scPublishedTaxCents, statutoryCliffs, type StateCase } from "./state-thresholds.js";
import { resolveFormalWorkerCount, runWorkerPool } from "./worker-pool.js";

const maxWages = 2_510_000_000;
const modes = ["cents", "wholeDollar"] as const;
const payment = 123_456;
const withholding = 78_951;
const offsets = [-1, 0, 1, 100, 10_000];
const wageGrid = [0, 1, 49, 50, 12_345, 2_500_000_000, maxWages,
  ...Array.from({ length: 20 }, (_, index) => (index + 1) * 1_000_000),
  ...Array.from({ length: 12 }, (_, index) => (index + 1) * 200_000_000)];
const federalTaxTableEdges = [500, 1_500, 2_500, 10_000_000,
  ...Array.from({ length: 118 }, (_, index) => 5_000 + index * 2_500),
  ...Array.from({ length: 1_940 }, (_, index) => 300_000 + index * 5_000)];
const federalTaxDeductionAuthority =
  "whole-dollar decreases at federal table edges (IRS Pub. 1040, Alabama Form 40 line 12, Oregon Form OR-40 line 10)";
const multipleTaxComponents = new Set(["CA", "MA", "MD", "ME", "MN", "NY", "UT"]);

interface IncomeMix {
  interest: number;
  treasury: number;
  gain: number;
}

const wagesOnly: IncomeMix = { interest: 0, treasury: 0, gain: 0 };
const mathByMode = { cents: makeLineMath("cents"), wholeDollar: makeLineMath("wholeDollar") };

function inputFor(row: StateCase, agi: number, roundingMode: RoundingMode, mix = wagesOnly): TaxReturnInputDraft {
  const { interest, treasury, gain } = mix;
  return {
    ...row,
    roundingMode,
    ncEstimatedPaymentsCents: payment,
    w2s: [{
      id: "w", owner: "primary", employer: "Audit", box1WagesCents: agi - interest - gain,
      box2FedWithheldCents: 0, state: row.state, box17StateWithheldCents: withholding,
    }, {
      id: "other", owner: "primary", employer: "Audit", box1WagesCents: 0,
      box2FedWithheldCents: 0, state: row.state === "NC" ? "VA" : "NC", box17StateWithheldCents: 456_789,
    }],
    form1099Ints: [{ id: "i", payer: "Audit", box1InterestCents: interest - treasury, box3UsTreasuryInterestCents: treasury }],
    k1LongTermCapitalGainCents: gain,
  };
}

function stateCalculator(row: StateCase) {
  const base = TaxReturnInputSchema.parse(inputFor(row, 0, "cents"));
  const params = taxParamsFor(row.taxYear, row.filingStatus);
  const deductionCents = params.federal.standardDeductionCents;
  return (income: number, mode: RoundingMode, mix: IncomeMix) => {
    const math = mathByMode[mode];
    const wages = income - mix.interest - mix.gain;
    const wagesCents = math.line(wages);
    const taxableInterestCents = math.line(mix.interest);
    const gains = math.line(mix.gain);
    const agiCents = wagesCents + taxableInterestCents + gains;
    const w2Primary = base.w2s[0];
    const w2Secondary = base.w2s[1];
    const intPrimary = base.form1099Ints[0];
    if (w2Primary === undefined || w2Secondary === undefined || intPrimary === undefined) {
      throw new Error("Missing base W-2 or 1099-INT");
    }
    const input = {
      ...base, roundingMode: mode,
      w2s: [{ ...w2Primary, box1WagesCents: wages }, w2Secondary],
      form1099Ints: [{ ...intPrimary, box1InterestCents: mix.interest - mix.treasury, box3UsTreasuryInterestCents: mix.treasury }],
      k1LongTermCapitalGainCents: mix.gain,
    };
    const federal: StateFederalContext = {
      agiCents, wagesCents, eicEarnedIncomeCents: wagesCents, taxableInterestCents, deductionCents, taxableIncomeCents: Math.max(0, agiCents - deductionCents),
      netLongTermGainLossCents: gains, combinedCapitalGainLossCents: gains, usTreasuryInterestCents: mix.treasury,
      totalFederalTaxCents: 0, federalIncomeTaxCents: 0, federalIncomeTaxAfterCreditsCents: 0,
      federalNetInvestmentIncomeTaxCents: 0, qbiDeductionCents: 0, ordinaryDividendsCents: 0,
      usTreasuryDividendCents: 0, netShortTermGainLossCents: 0,
    };
    if (row.state === "AL" || row.state === "OR" || row.state === "MO" || row.state === "NE" || (row.state === "IA" && row.taxYear === 2022)) {
      const { incomeTaxCents } = calculateQdcgTax(federal.taxableIncomeCents, gains, params, mode);
      const niit = math.applyRate(Math.min(taxableInterestCents, Math.max(0, agiCents - params.federal.niitThresholdCents)), params.federal.niitRate);
      const medicare = math.applyRate(Math.max(0, wagesCents - params.federal.additionalMedicareThresholdCents), params.federal.additionalMedicareRate);
      federal.totalFederalTaxCents = incomeTaxCents + niit + medicare;
      federal.federalIncomeTaxCents = federal.totalFederalTaxCents;
      federal.federalIncomeTaxBeforeCreditsCents = incomeTaxCents;
      federal.federalIncomeTaxAfterCreditsCents = incomeTaxCents;
      federal.federalNetInvestmentIncomeTaxCents = niit;
      federal.additionalMedicareTaxCents = medicare;
    }
    return { ...calculateStateReturn(input, federal, math), agiCents, federalIncomeTaxBeforeCreditsCents: federal.federalIncomeTaxBeforeCreditsCents ?? 0 };
  };
}

function validateAccounting(
  { state, nc }: Pick<ReturnType<typeof calculateStateReturn>, "state"> & Partial<ReturnType<typeof calculateStateReturn>>, row: StateCase, mode: RoundingMode, income: number, calculated: boolean,
): void {
  const trace = `${row.state}/${row.taxYear}/${row.filingStatus}/${mode}/${income}`;
  const taxAmounts = [state.taxableIncomeCents, state.totalTaxCents, state.withholdingCents,
    state.estimatedPaymentsCents, state.refundableCreditsCents ?? 0, state.refundCents, state.amountOwedCents];
  const amounts = [...taxAmounts, ...state.lines.map((line) => line.amountCents)];
  assert.ok(amounts.every(Number.isSafeInteger), `integer-cent closure ${trace}`);
  if (mode === "wholeDollar") assert.ok(amounts.every((amount) => amount % 100 === 0), `whole-dollar line closure ${trace}`);
  assert.ok(taxAmounts.every((amount) => amount >= 0), `nonnegative result ${trace}`);
  assert.equal(BigInt(state.refundCents) - BigInt(state.amountOwedCents),
    BigInt(state.withholdingCents) + BigInt(state.estimatedPaymentsCents) + BigInt(state.refundableCreditsCents ?? 0) - BigInt(state.totalTaxCents), `balance ${trace}`);
  assert.ok(!(state.refundCents && state.amountOwedCents), `refund and balance due both present ${trace}`);
  assert.equal(state.code, row.state, trace);


  const isExciseState = row.state === "WA" || row.state === "NH";
  const expectedCalculated = isExciseState ? state.totalTaxCents > 0 : calculated;
  assert.equal(state.status, expectedCalculated ? "calculated" : "no_income_tax", trace);
  assert.equal(state.estimatedPaymentsCents, row.state === "NC" ? (mode === "cents" ? payment : 123_500) : 0, trace);
  assert.equal(state.withholdingCents, expectedCalculated && !isExciseState ? (mode === "cents" ? withholding : 79_000) : 0, trace);
  if (nc === undefined) {
    assert.ok(state.lines.length > 0 || !expectedCalculated, `state lines ${trace}`);
  } else if (row.state === "NC") {
    assert.equal(nc.ncTaxCents, state.totalTaxCents, trace);
    assert.equal(nc.ncTaxableIncomeCents, state.taxableIncomeCents, trace);
    assert.equal(nc.ncTotalPaymentsCents, state.withholdingCents + state.estimatedPaymentsCents, trace);
    assert.equal(nc.refundOrOwedCents, state.refundCents - state.amountOwedCents, trace);
  } else {
    assert.ok(Object.values(nc).every((value) => value === 0), `NC isolation ${trace}`);
  }
  if (row.state === "NH" && NH_INTEREST_DIVIDENDS_TAX_YEARS.includes(row.taxYear)) {
    assert.equal(state.formName, "Form DP-10", trace);
    assert.equal(state.withholdingCents, 0, trace);
    assert.equal(state.refundableCreditsCents ?? 0, 0, trace);
    assert.ok(state.lines.length > 0, trace);
  } else if (row.state === "WA" && state.formName !== null) {
    assert.equal(state.withholdingCents, 0, trace);
    assert.equal(state.refundableCreditsCents ?? 0, 0, trace);
    assert.ok(state.lines.length > 0, trace);
    assert.equal(state.status, state.totalTaxCents > 0 ? "calculated" : "no_income_tax", trace);
  } else if (!expectedCalculated) {
    assert.ok(taxAmounts.every((value) => value === 0), trace);
    assert.equal(state.lines.length, 0, trace);
    assert.equal(state.formName, null, trace);
  }
}

function firstCrossing(at: (income: number) => number, target: number): number | undefined {
  const highestTaxable = at(maxWages);
  if (highestTaxable < target) return undefined;
  const translated = maxWages - highestTaxable + target;
  if (at(translated - 1) < target && at(translated) >= target) return translated;
  let low = -1;
  let high = maxWages;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (at(middle) < target) low = middle;
    else high = middle;
  }
  return high;
}

function wholeDollarSweep(
  row: StateCase, mix: IncomeMix, centers: readonly (number | undefined)[], centTaxAt: (income: number) => number,
  calculate: ReturnType<typeof stateCalculator>, issues: string[],
) {
  const minimum = mix.gain + mix.interest;
  const federalDeduction = taxParamsFor(row.taxYear, row.filingStatus).federal.standardDeductionCents;
  const usesFederalTax = row.state === "AL" || row.state === "OR" || row.state === "MO" || (row.state === "IA" && row.taxYear === 2022);
  const deductionLabel = row.state === "AL" ? "Federal income tax paid deduction"
    : row.state === "MO" ? "Federal income tax deduction"
    : row.state === "IA" ? "Iowa subtractions" : "Federal tax liability subtraction";
  const incomeProbes = new Set(centers.flatMap((center) => {
    if (center === undefined) return [];
    const units = Math.round(center / 100);
    return [(units - 1) * 100, units * 100, (units + 1) * 100];
  }));
  if (usesFederalTax || row.state === "NE") for (const edge of federalTaxTableEdges) incomeProbes.add(federalDeduction + edge);
  const results = new Map<number, ReturnType<typeof calculateStateReturn>["state"]>();
  const stateAt = (income: number) => {
    let result = results.get(income);
    if (!result) {
      result = calculate(income, "wholeDollar", mix).state;
      results.set(income, result);
    }
    return result;
  };
  const roundingAllowance = multipleTaxComponents.has(row.state) ? 200 : 100;
  const fedTableStep = (t: number) => t > 0 && t <= 10_000_000 && (t === 10_000_000 || taxTableMidpointCents(t - 100) !== taxTableMidpointCents(t));
  let decreases = 0;
  for (const income of incomeProbes) {
    if (income - 100 < minimum || income > maxWages) continue;
    const current = stateAt(income);
    const previous = stateAt(income - 100);
    const change = current.totalTaxCents - previous.totalTaxCents;
    const trace = `${row.state}/${row.taxYear}/${row.filingStatus}/${income}`;
    if (change < -dcTableCeilingDropCents(row.state, current.taxableIncomeCents)) {
      const deducted = (state: typeof current) => state.lines.find(({ label }) => label === deductionLabel)?.amountCents ?? 0;
      const increase = deducted(current) - deducted(previous);
      if (usesFederalTax && mix === wagesOnly && fedTableStep(income - federalDeduction) && increase > 100 &&
        current.taxableIncomeCents < previous.taxableIncomeCents &&
        (change >= -100 || (row.state === "OR" && change >= -1_000))) decreases++;
      else issues.push(`whole-dollar non-monotonic tax ${trace} (${change} cents)`);
    } else if (change > 100) {
      const centChange = centTaxAt(income) - centTaxAt(income - 100);
      const neCap = (s: typeof current) => (s.lines.find(({ line }) => line === "8f")?.amountCents ?? 0) > 0;
      const neCapStep = row.state === "NE" && mix === wagesOnly && fedTableStep(income - federalDeduction) && (neCap(current) || neCap(previous))
        ? calculate(income, "wholeDollar", mix).federalIncomeTaxBeforeCreditsCents - calculate(income - 100, "wholeDollar", mix).federalIncomeTaxBeforeCreditsCents : 0;
      const mo22 = row.state === "MO" && row.taxYear === 2022 && current.taxableIncomeCents >= 11_200 && previous.taxableIncomeCents < 11_200;
      const allowance = mo22 || row.state === "NM" ? 200 : row.state === "OR" ? 1_000 : roundingAllowance;
      if (change > Math.max(centChange + allowance, neCapStep)) issues.push(`whole-dollar cliff ${trace} (${change} cents vs ${centChange} in cents mode)`);
    }
  }
  return decreases;
}

function sweep(row: StateCase, schedules: readonly Schedule[], mix: IncomeMix, issues: string[]) {
  const cache = new Map<number, ReturnType<typeof calculateReturn>["state"]>();
  const minimum = mix.gain + mix.interest;
  const cliffs = statutoryCliffs(row, mix.gain);
  const calculate = stateCalculator(row);
  function stateAt(income: number) {
    const cached = cache.get(income);
    if (cached) return cached;
    const result = calculate(income, "cents", mix);
    cache.set(income, result.state);
    return result.state;
  }

  const bracketEdges = schedules.flatMap((schedule) => schedule.kind === "rate" ? [] : schedule.brackets
    .map(({ upToCents }) => upToCents).filter(Number.isFinite));
  const possibleThresholds = candidateAmounts(row);
  const taxableTargets = [1, ...bracketEdges, ...cliffs.filter(({ basis }) => basis === "taxable").map(({ threshold }) => threshold)];
  if (row.state === "SC") taxableTargets.push(5_000, 695_000, 700_000, 710_000, 3_680_000, 9_990_000);
  if (row.state === "CA") taxableTargets.push(5_100, 15_100, 9_995_100, 10_000_000);
  if (row.state === "NY") taxableTargets.push(1_300, 2_500, 5_000, 6_495_000, 6_500_000);
  if (row.state === "NJ" || row.state === "MD" || row.state === "RI") {
    taxableTargets.push(5_000, 7_500, 10_000, 9_995_000, 10_000_000);
  }
  if (row.state === "AR" || row.state === "SC" || row.state === "CA" || row.state === "ME" || row.state === "MA") {
    taxableTargets.push(...possibleThresholds.filter((amount) => amount >= 7_000_000));
  }
  const taxableAt = (income: number) => income < minimum ? -1 : stateAt(income).taxableIncomeCents;
  const effectiveEdges = [...new Set(taxableTargets)].flatMap((target) =>
    [firstCrossing(taxableAt, target), firstCrossing(taxableAt, target + 1)]);
  const centers = [minimum, ...wageGrid, ...possibleThresholds, ...effectiveEdges,
    ...cliffs.filter(({ basis }) => basis === "agi").map(({ threshold }) => threshold - 1)];
  const wages = [...new Set(centers.flatMap((center) =>
    center === undefined ? [] : offsets.map((offset) => center + offset)))].filter((wage) => wage >= minimum && wage <= maxWages)
    .sort((left, right) => left - right);
  const seenCliffs = new Set<string>();
  const smoothComponentCount = multipleTaxComponents.has(row.state) ? 2 : 1;
  let previousTax = 0;
  const trace = `${row.state}/${row.taxYear}/${row.filingStatus}/${mix.interest}/${mix.treasury}/${mix.gain}`;
  if (row.state === "AR" && row.taxYear === 2026) {
    const filers = row.filingStatus === "mfj" ? 2 : 1;
    const creditFilers = row.filingStatus === "mfj" || row.filingStatus === "hoh" ? 2 : 1;
    for (const { taxableCents, publishedTaxCents } of arkansas2026AdjustmentBandTaxes) {
      const income = taxableCents + 254_000 * filers;
      const expected = publishedTaxCents - 2_900 * creditFilers;
      const actual = stateAt(income).totalTaxCents;
      if (Math.abs(actual - expected) > 100) {
        issues.push(`AR1000F 2026 band midpoint ${trace} at ${taxableCents} taxable cents (expected ${expected}, got ${actual})`);
      }
    }
  }
  for (const income of wages) {
    const current = stateAt(income);
    const next = stateAt(income + 1);
    const diff = next.totalTaxCents - current.totalTaxCents;
    if (current.totalTaxCents + dcTableCeilingDropCents(row.state, current.taxableIncomeCents) < previousTax || diff < -dcTableCeilingDropCents(row.state, next.taxableIncomeCents)) issues.push(`non-monotonic tax ${trace} at ${income} (${diff} cents, prior sample ${previousTax}, current ${current.totalTaxCents})`);
    if (row.state === "SC") {
      assert.equal(current.totalTaxCents, scPublishedTaxCents(row.taxYear, current.taxableIncomeCents), `SC resident tax ${trace}/${income}`);
    }
    if (row.state === "WI") {
      const amount = (line: string) => current.lines.find((entry) => entry.line === line)?.amountCents ?? 0;
      const wisconsinIncome = Math.max(0, amount("1") - amount("4") - amount("4b"));
      assert.equal(amount("8"), wiPublishedDeductionCents(row.taxYear, row.filingStatus, wisconsinIncome), `WI deduction table ${trace}/${income}`);
      assert.equal(amount("12"), wiPublishedTaxCents(row.taxYear, row.filingStatus, current.taxableIncomeCents), `WI tax table ${trace}/${income}`);
    }
    const cliff = cliffAt(cliffs, income + 1, current, next, row.taxYear, row.filingStatus);
    if (cliff) {
      const expected = typeof cliff.expectedIncrease === "number" ? cliff.expectedIncrease : cliff.expectedIncrease(current);
      if (Math.abs(diff - expected) > cliff.tolerance) {
        issues.push(`statutory step ${trace} at ${income} (expected +${expected} cents, got ${diff})`);
      } else seenCliffs.add(cliff.authority);
    } else if (diff > smoothComponentCount) {
      issues.push(`undocumented cliff ${trace} at ${income} (+${diff} cents, taxable ${current.taxableIncomeCents} -> ${next.taxableIncomeCents})`);
    }
    previousTax = current.totalTaxCents;
  }

  for (const income of new Set([...centers.filter((center) => center !== undefined && center % 100 === 0),
    ...wageGrid.map((value) => value + 49)])) {
    if (income === undefined || income < minimum || income > maxWages) continue;
    const whole = calculate(income, "wholeDollar", mix);
    validateAccounting(whole, row, "wholeDollar", income, true);
    validateAccounting(calculate(income, "cents", mix), row, "cents", income, true);
    if (income % 100 === 0) {
      const difference = Math.abs(whole.state.totalTaxCents - stateAt(income).totalTaxCents);
      if (difference > (row.state === "OR" ? 1_000 : 150)) issues.push(`whole-dollar tax disagreement ${trace} at ${income} (${difference} cents)`);
    }
  }
  for (const mode of modes) {
    for (const income of [minimum, minimum + 6_234_950, minimum + 15_000_001, maxWages]) {
      const full = calculateReturn(inputFor(row, income, mode, mix));
      const actual = calculate(income, mode, mix);
      assert.deepEqual(actual.state, full.state, `state handoff ${trace}/${income}/${mode}`);
      assert.equal(actual.agiCents, full.federal.agiCents);
    }
  }

  if (mix === wagesOnly) {
    const treasuryProbes = new Set([
      ...wageGrid, ...possibleThresholds,
      ...effectiveEdges.filter((edge) => edge !== undefined),
      ...cliffs.filter(({ basis }) => basis === "agi").map(({ threshold }) => threshold),
    ]);
    for (const center of treasuryProbes) for (const income of [center - 1, center, center + 1]) {
      if (income < 100_000) continue;
      for (const interest of [1, 100_000]) {
        const ordinary = calculate(income, "cents", { interest, treasury: 0, gain: 0 });
        const exempt = calculate(income, "cents", { interest, treasury: interest, gain: 0 });
        assert.equal(exempt.agiCents, ordinary.agiCents, trace);
        if (exempt.state.totalTaxCents > ordinary.state.totalTaxCents + dcTableCeilingDropCents(row.state, ordinary.state.taxableIncomeCents)) {
          issues.push(`Treasury reclassification increased tax ${trace} at ${income}, interest ${interest}`);
        }
      }
    }
    for (const income of wageGrid) {
      if (income < 100_000) continue;
      const ordinary = calculate(income + 49, "wholeDollar", { interest: 100_051, treasury: 0, gain: 0 });
      const exempt = calculate(income + 49, "wholeDollar", { interest: 100_051, treasury: 49_951, gain: 0 });
      assert.equal(exempt.agiCents, ordinary.agiCents, trace);
      if (exempt.state.totalTaxCents > ordinary.state.totalTaxCents) {
        issues.push(`whole-dollar Treasury reclassification increased tax ${trace} at ${income + 49}`);
      }
    }
  }
  const decreases = wholeDollarSweep(row, mix, centers, (income) => stateAt(income).totalTaxCents, calculate, issues);
  return { probes: cache.size, seenCliffs, decreases };
}

function verifyMinnesotaInvestmentThreshold(row: StateCase): void {
  if (row.state !== "MN" || row.taxYear < 2024) return;
  const tax = (interest: number, treasury: number) => {
    const income = 110_000_000 + interest;
    const result = calculateReturn(inputFor(row, income, "cents", { interest, treasury, gain: 0 }));
    return result.state.lines.find(({ label }) => label.includes("net investment income tax"))?.amountCents ?? 0;
  };
  for (const offset of [-1, 0, 1, 100, 10_000]) {
    assert.equal(tax(100_000_000 + offset, 0), Math.max(0, Math.round(offset / 100)));
    assert.equal(tax(100_000_000 + offset, 10_000), 0);
  }
}

export const STATUTORY_APPORTIONMENT_STATES = new Set<FilingStateCode>([
  "AL", "AR", "AZ", "CA", "CO", "CT", "DC", "DE", "GA", "HI", "IA", "ID", "IL", "IN",
  "KS", "KY", "LA", "MA", "MD", "ME", "MI", "MN", "MO", "MS", "MT", "NC", "ND", "NE",
  "NJ", "NM", "NY", "OH", "OK", "OR", "PA", "RI", "SC", "UT", "VA", "VT", "WI", "WV",
]);
const FLAT_RATE_PARTITION_STATES = new Set<FilingStateCode>(["CO", "IL", "IN", "MI", "NC", "PA", "UT"]);

class StateRng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  pick<T>(items: readonly T[]): T {
    const item = items[this.int(0, items.length - 1)];
    if (item === undefined) throw new Error("Cannot pick from empty array");
    return item;
  }
}

function assertMultiStateOstcLaws(
  rows: NonNullable<ReturnType<typeof calculateReturn>["stateReturns"]>,
  mode: RoundingMode,
  trace: string,
): void {
  const byState = new Map(rows.map((row) => [row.code, row]));
  let freedRefundableCents = 0;
  const claimedFromNr = new Map<FilingStateCode, number>();
  for (const row of rows) {
    assert.ok(row.apportionmentRatio >= 0, `negative ratio ${trace}/${row.code}`);
    if (row.code !== "NY") assert.ok(row.apportionmentRatio <= 1, `ratio > 1 ${trace}/${row.code}`);
    assert.ok(row.otherStateTaxCreditCents >= 0, `negative OSTC ${trace}/${row.code}`);
    assert.ok(row.otherStateTaxCreditCents <= (row.ostcEligibleTaxCents ?? row.apportionedTaxBeforeCreditsCents), `OSTC exceeds tax ${trace}/${row.code}`);
    const net = row.apportionedTaxBeforeCreditsCents - row.otherStateTaxCreditCents;
    freedRefundableCents += Math.max(0, -net);
    assert.ok((row.refundableCreditsCents ?? 0) >= -net, `missing refundable credit ${trace}/${row.code}`);
    assert.equal(row.totalTaxCents, Math.max(0, net), `net tax ${trace}/${row.code}`);
    assert.ok(row.totalTaxCents >= 0, `negative net tax ${trace}/${row.code}`);
    if (row.status === "no_income_tax") {
      assert.equal(row.apportionedTaxBeforeCreditsCents, 0, `no-tax state gross ${trace}/${row.code}`);
      assert.equal(row.otherStateTaxCreditCents, 0, `no-tax state OSTC ${trace}/${row.code}`);
      assert.equal(row.totalTaxCents, 0, `no-tax state net ${trace}/${row.code}`);
    }
    let itemSum = 0;
    for (const item of row.otherStateTaxCredits) {
      assert.ok(item.creditCents >= 0, `negative OSTC item ${trace}/${row.code}->${item.otherState}`);
      assert.ok(
        item.creditCents <= Math.min(item.residentTaxOnOverlapCents, item.nonresidentTaxPaidOnOverlapCents),
        `OSTC item exceeds overlap cap ${trace}/${row.code}->${item.otherState}`,
      );
      const nrRow = byState.get(item.otherState);
      assert.ok(nrRow, `missing NR state ${item.otherState}`);
      assert.ok(item.creditCents <= (nrRow.ostcEligibleTaxCents ?? nrRow.apportionedTaxBeforeCreditsCents), `OSTC exceeds NR tax ${trace}/${row.code}->${item.otherState}`);
      claimedFromNr.set(item.otherState, (claimedFromNr.get(item.otherState) ?? 0) + item.creditCents);
      itemSum += item.creditCents;
    }
    assert.equal(itemSum, row.otherStateTaxCreditCents, `OSTC item sum ${trace}/${row.code}`);
    if (mode === "wholeDollar") {
      assert.equal(row.apportionedTaxBeforeCreditsCents % 100, 0, `whole-dollar gross ${trace}/${row.code}`);
      assert.equal(row.otherStateTaxCreditCents % 100, 0, `whole-dollar OSTC ${trace}/${row.code}`);
      assert.equal(row.totalTaxCents % 100, 0, `whole-dollar net ${trace}/${row.code}`);
      assert.equal(row.refundCents % 100, 0, `whole-dollar refund ${trace}/${row.code}`);
      assert.equal(row.amountOwedCents % 100, 0, `whole-dollar owed ${trace}/${row.code}`);
    }
  }
  for (const [nrCode, totalClaimed] of claimedFromNr) {
    const nrRow = byState.get(nrCode);
    if (nrRow === undefined) throw new Error(`Missing NR state ${nrCode}`);
    const nrTax = nrRow.ostcEligibleTaxCents ?? nrRow.apportionedTaxBeforeCreditsCents;
    assert.ok(totalClaimed <= nrTax, `OSTC double-counting across states for NR ${nrCode} (${totalClaimed} > ${nrTax}) in ${trace}`);
  }
  const summary = summarizeMultiStateReturns(rows);
  assert.equal(summary.totalTaxCents, summary.totalTaxBeforeCreditsCents - summary.totalOtherStateTaxCreditCents + freedRefundableCents, `summary tax ${trace}`);
  assert.equal(summary.netBalanceCents, summary.totalPaymentsCents - summary.totalTaxCents, `summary balance ${trace}`);
  const fullYearResident = rows.find((r) => r.residency === "full_year" && r.status === "calculated" && r.apportionedTaxBeforeCreditsCents > 0);
  if (fullYearResident) {
    const hasEligibleNr = rows.some(
      (nr) =>
        nr.residency === "nonresident" &&
        nr.status === "calculated" &&
        nr.apportionedTaxBeforeCreditsCents > 0 &&
        nr.apportionmentRatio > 0 &&
        !isReverseCreditPair(fullYearResident.code, nr.code) &&
        !hasWageReciprocity(fullYearResident.code, nr.code) &&
        !(fullYearResident.code === "VA" && nr.code === "DC"),
    );
    if (hasEligibleNr) {
      assert.ok(
        fullYearResident.otherStateTaxCreditCents > 0,
        `expected strictly positive OSTC for full-year resident ${fullYearResident.code} in ${trace}`,
      );
    }
  }
}

export interface ApportionmentOstcVector {
  tupleIndex: number;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  state: FilingStateCode;
  mode: RoundingMode;
  wagesCents: number;
  ratioBp: number;
  p1?: number;
  p2?: number;
  r1: number;
  r2: number;
}

function prepareApportionmentAndOstc(): {
  boundaryRationals: [bigint, bigint][];
  vectors: ApportionmentOstcVector[];
} {
  const rng = new StateRng(0x6c42_2026);
  const boundaryRationals: [bigint, bigint][] = [
    [-1n, 3n], [0n, 1n], [1n, 100_000n], [65_124n, 100_000n], [65_125n, 100_000n],
    [65_128n, 100_000n], [65_134n, 100_000n], [65_135n, 100_000n], [1n, 1n], [3n, 2n],
  ];
  for (let i = 0; i < 50; i++) {
    const den = BigInt(rng.int(1, 2_000_000));
    const num = BigInt(rng.int(-10_000, Number(den) + 50_000));
    boundaryRationals.push([num, den]);
  }
  const vectors: ApportionmentOstcVector[] = [];
  let tupleIndex = 0;
  for (const taxYear of TAX_YEARS) {
    for (const filingStatus of FILING_STATUSES) {
      for (const state of CALCULATED_STATES) {
        const mode: RoundingMode = modes[tupleIndex % modes.length] ?? "cents";
        const wagesCents = rng.int(40_000, 350_000) * 100 + rng.pick([0, 25, 49, 50, 75, 99]);
        const ratioBp = rng.int(100, 9_900);
        let p1: number | undefined;
        let p2: number | undefined;
        if (FLAT_RATE_PARTITION_STATES.has(state)) {
          const step = state === "IL" || state === "IN" ? 10 : 1;
          p1 = Math.floor(rng.int(1_000, 4_500) / step) * step;
          p2 = Math.floor(rng.int(1_000, 4_500) / step) * step;
        }
        const r1 = rng.int(20, 75) / 100;
        const r2 = rng.int(20, 65) / 100;
        vectors.push({ tupleIndex, taxYear, filingStatus, state, mode, wagesCents, ratioBp, p1, p2, r1, r2 });
        tupleIndex++;
      }
    }
  }
  return { boundaryRationals, vectors };
}

function verifyBoundaryRationals(boundaryRationals: readonly [bigint, bigint][]): number {
  let checks = 0;
  for (const [num, den] of boundaryRationals) {
    const rounded = roundRatioToFourDecimals({ num, den });
    const expectedNum = bigRoundRatio(num, den, 10_000n);
    assert.equal(rounded.den, 10_000n);
    assert.equal(rounded.num, expectedNum);
    assert.ok(rounded.num >= 0n && rounded.num <= 10_000n);
    const clampedNum = num <= 0n ? 0n : num >= den ? den : num;
    assert.ok(2n * rounded.num * den >= 2n * clampedNum * 10_000n - den);
    assert.ok(2n * rounded.num * den <= 2n * clampedNum * 10_000n + den);
    checks++;
  }
  return checks;
}

function verifyApportionmentAndOstcVectors(vectors: readonly ApportionmentOstcVector[]): number {
  let checks = 0;
  for (const vector of vectors) {
    const { tupleIndex, taxYear, filingStatus, state, mode, wagesCents, ratioBp, p1, p2, r1, r2 } = vector;
    const trace = `${state}/${taxYear}/${filingStatus}/${mode}/${wagesCents}`;
    const baseDraft: TaxReturnInputDraft = {
      taxYear,
      filingStatus,
      state,
      roundingMode: mode,
      w2s: [{
        id: "w1",
        owner: "primary",
        employer: "Synthetic Co",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        state,
        box17StateWithheldCents: 300_000,
      }],
    };
    const runner = createStateVariantRunner(baseDraft);
    const resident = runner.resident;

    const fyRow = runner.first([{ state, residency: "full_year" }]);
    assert.equal(fyRow.apportionmentRatio, 1, `full_year ratio ${trace}`);
    assert.equal(fyRow.taxableIncomeCents, resident.state.taxableIncomeCents, `full_year taxable ${trace}`);
    assert.equal(fyRow.apportionedTaxBeforeCreditsCents, resident.state.totalTaxCents, `full_year gross tax ${trace}`);
    assert.equal(fyRow.otherStateTaxCreditCents, 0, `full_year OSTC ${trace}`);
    assert.equal(fyRow.totalTaxCents, resident.state.totalTaxCents, `full_year net tax ${trace}`);
    checks++;

    const zeroRow = runner.first([{ state, residency: "part_year", stateSourceIncomeCents: 0 }]);
    assert.equal(zeroRow.apportionmentRatio, 0, `zero-source ratio ${trace}`);
    if (state !== "NY") {
      assert.equal(zeroRow.taxableIncomeCents, 0, `zero-source taxable ${trace}`);
    } else {
      assert.equal(zeroRow.taxableIncomeCents, resident.state.taxableIncomeCents, `zero-source NY worldwide taxable ${trace}`);
    }
    assert.equal(zeroRow.apportionedTaxBeforeCreditsCents, 0, `zero-source gross tax ${trace}`);
    assert.equal(zeroRow.totalTaxCents, 0, `zero-source net tax ${trace}`);
    checks++;

    const ratioNum = BigInt(ratioBp);
    const ratioDen = 10_000n;
    const explicitRatio = ratioBp / 10_000;
    const residency = tupleIndex % 2 === 0 ? ("part_year" as const) : ("nonresident" as const);
    const vaDays = state === "VA" && residency === "part_year" ? Math.max(1, Math.round(365 * explicitRatio)) : undefined;
    const residentMonths = (state === "NJ" || state === "ID") && residency === "part_year" ? Math.max(1, Math.min(state === "ID" ? 12 : 11, Math.round(12 * explicitRatio))) : undefined;
    const appRow = runner.first([{
      state,
      residency,
      apportionmentRatio: explicitRatio,
      ...(vaDays !== undefined ? { residentDays: vaDays } : {}),
      ...(residentMonths !== undefined ? { residentMonths } : {}),
    }]);
    assert.ok(appRow.totalTaxCents >= 0, `negative apportioned tax ${trace}`);
    if (
      (PLAINS_MOUNTAIN_STATES.some((code) => code === state) && state !== "DE" && state !== "LA") ||
      state === "CT" ||
      state === "ME"
    ) {
      const expectedTaxable = bigRational(resident.state.taxableIncomeCents, ratioNum, ratioDen, mode);
      assert.equal(appRow.taxableIncomeCents, expectedTaxable, `independent taxable oracle ${trace}`);
      const fullBaseTax =
        state === "ME" && residency === "nonresident"
          ? (appRow.lines.find((l) => l.line === "Full")?.amountCents ?? resident.state.totalTaxCents)
          : state === "ND" && taxYear === 2022
            ? resident.state.totalTaxCents + (resident.state.lines.find((l) => l.line === "20")?.amountCents ?? 0)
            : resident.state.totalTaxCents;
      const expectedTax = state === "NC"
        ? bigRational(expectedTaxable, BigInt(Math.round(NC_PARAMS[taxYear].flatRate * 1_000_000)), 1_000_000n, mode)
        : bigRational(fullBaseTax, ratioNum, ratioDen, mode);
      assert.equal(appRow.apportionedTaxBeforeCreditsCents, expectedTax, `independent tax oracle ${trace}`);
      assert.equal(appRow.totalTaxCents, expectedTax, `independent net tax oracle ${trace}`);
    }
    {
      const residentBoundCents =
        state === "CO"
          ? (appRow.lines.find((l) => l.line === "PN 35")?.amountCents ?? resident.state.totalTaxCents)
          : state === "MD" && residency === "nonresident"
            ? resident.state.totalTaxCents + bigRational(resident.state.taxableIncomeCents, 22_500n, 1_000_000n, mode)
            : state === "ME" && residency === "nonresident"
              ? (appRow.lines.find((l) => l.line === "Full")?.amountCents ?? resident.state.totalTaxCents)
              : state === "ND" && taxYear === 2022
                ? resident.state.totalTaxCents + (resident.state.lines.find((l) => l.line === "20")?.amountCents ?? 0)
                : state === "ID"
                  ? resident.state.totalTaxCents + Math.max(0, (resident.state.lines.find((l) => l.line === "4b")?.amountCents ?? 0) - (appRow.lines.find((l) => l.line === "4b")?.amountCents ?? 0))
                  : resident.state.totalTaxCents;
      assert.ok(appRow.totalTaxCents <= residentBoundCents + (mode === "wholeDollar" ? 200 : 2), `statutory apportioned exceeds resident ${trace}`);
    }
    checks++;

    if (FLAT_RATE_PARTITION_STATES.has(state)) {
      if (p1 === undefined || p2 === undefined) {
        throw new Error(`Missing partition ratios for ${state} in ${trace}`);
      }
      const p3 = 10_000 - p1 - p2;
      const partTaxes = [p1, p2, p3].map((bp) =>
        runner.first([{ state, residency: "part_year", apportionmentRatio: bp / 10_000 }]).apportionedTaxBeforeCreditsCents,
      );
      const sumParts = partTaxes.reduce((sum, part) => sum + part, 0);
      const tolerance = mode === "wholeDollar" ? 300 : 3;
      const expectedResidentCents =
        state === "CO"
          ? (runner.first([{ state, residency: "part_year", apportionmentRatio: 1 }]).lines.find((l) => l.line === "PN 35")?.amountCents ?? resident.state.totalTaxCents)
          : resident.state.totalTaxCents;
      assert.ok(
        Math.abs(sumParts - expectedResidentCents) <= tolerance,
        `flat-rate partition conservation ${trace}: ${partTaxes.join("+")}=${sumParts} vs resident ${expectedResidentCents}`,
      );
      checks++;
    }

    const otherCalc = CALCULATED_STATES.filter((c) => c !== state);
    const nr1 = otherCalc[tupleIndex % otherCalc.length];
    const nr2 = otherCalc[(tupleIndex * 7 + 13) % otherCalc.length];
    const nr2Fallback = otherCalc[(tupleIndex * 7 + 14) % otherCalc.length];
    const noTaxPartner = NO_INCOME_TAX_STATES[tupleIndex % NO_INCOME_TAX_STATES.length];
    if (nr1 === undefined || nr2 === undefined || nr2Fallback === undefined || noTaxPartner === undefined) {
      throw new Error(`Missing partner state for ${state} in ${trace}`);
    }
    const nr2Distinct = nr2 === nr1 ? nr2Fallback : nr2;
    const multiResidencies: NonNullable<TaxReturnInputDraft["partYearStates"]> =
      tupleIndex % 3 === 0
        ? [
            { state, residency: "full_year" },
            { state: nr1, residency: "nonresident", apportionmentRatio: r1 },
            { state: nr2Distinct, residency: "nonresident", apportionmentRatio: r2 },
          ]
        : tupleIndex % 3 === 1
          ? [
              { state, residency: "part_year", apportionmentRatio: 0.6 },
              { state: nr1, residency: "part_year", apportionmentRatio: 0.4 },
              { state: nr2Distinct, residency: "nonresident", apportionmentRatio: r1 },
            ]
          : [
              { state, residency: "full_year" },
              { state: nr1, residency: "nonresident", apportionmentRatio: r1 },
              { state: noTaxPartner, residency: "nonresident", apportionmentRatio: 0.5 },
              { state: nr2Distinct, residency: "nonresident", apportionmentRatio: r2 },
            ];
    const multiRows = runner.apportion(multiResidencies);
    assert.equal(multiRows.length, multiResidencies.length, `multi-state row count ${trace}`);
    assertMultiStateOstcLaws(multiRows, mode, trace);
    checks++;
  }
  return checks;
}

export function verifyApportionmentAndOstc(): number {
  const { boundaryRationals, vectors } = prepareApportionmentAndOstc();
  return verifyBoundaryRationals(boundaryRationals) + verifyApportionmentAndOstcVectors(vectors);
}

interface EdgeReciprocityShardCounts {
  checks: number;
  reversePairsChecked: number;
  reciprocalPairsChecked: number;
  positiveOstcChecked: number;
  positiveReverseOstcChecked: number;
}

function verifyApportionmentEdgeCasesAndOstcReciprocityForStates(states: readonly FilingStateCode[]): EdgeReciprocityShardCounts {
  let checks = 0;
  const zeroRunner = createStateVariantRunner({ taxYear: 2025, filingStatus: "single", state: "CA", w2s: [] });
  const tenMRunner = createStateVariantRunner({
    taxYear: 2025,
    filingStatus: "single",
    state: "CA",
    w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, state: "CA", box17StateWithheldCents: 0 }],
  });
  const tenMW2 = tenMRunner.parsedBase.w2s[0];
  if (tenMW2 === undefined) throw new Error("Missing base W-2 for edge/reciprocity runner");

  for (const state of states) {
    const stateW2s = [{ ...tenMW2, state }];
    for (const residency of ["part_year", "nonresident"] as const) {
      for (const [worldwide, source] of [[0, 1_000_000], [10_000_000, 15_000_000], [10_000_000, 0]] as const) {
        const rows = worldwide > 0
          ? tenMRunner.apportion([{ state, residency, stateSourceIncomeCents: source }], { state, w2s: stateW2s })
          : zeroRunner.apportion([{ state, residency, stateSourceIncomeCents: source }], { state });
        const row = rows.find((r) => r.code === state);
        assert.ok(row, `Missing edge row for ${state}/${residency} (worldwide=${worldwide}, source=${source})`);
        const allowsAboveOne = state === "NY" || state === "NC" || state === "NJ" || state === "CO";
        const expectedRatio = worldwide === 0
          ? (source > 0 && state !== "NY" ? 1 : 0)
          : allowsAboveOne
            ? source / worldwide
            : Math.min(1, source / worldwide);
        assert.ok(
          Math.abs(row.apportionmentRatio - expectedRatio) <= 1e-6,
          `Unexpected edge ratio for ${state}/${residency} (worldwide=${worldwide}, source=${source}): got ${row.apportionmentRatio}, expected ${expectedRatio}`,
        );
        if (!allowsAboveOne) {
          assert.ok(row.apportionmentRatio <= 1, `Ratio > 1 for ${state}/${residency}: ${row.apportionmentRatio}`);
        }
        assert.ok(row.totalTaxCents >= 0, `Negative apportioned tax for ${state}/${residency}`);
        if (residency === "nonresident" && source === 0) {
          assert.equal(row.totalTaxCents, 0, `Nonresident with $0 source paid tax for ${state}: ${row.totalTaxCents}`);
        }
        checks++;
      }
    }
  }

  const nrPairs: readonly FilingStateCode[] = ["CA", "NY", "NJ", "MA", "OR"];
  let reversePairsChecked = 0;
  let reciprocalPairsChecked = 0;
  let positiveOstcChecked = 0;
  let positiveReverseOstcChecked = 0;
  for (const residentState of states) {
    const resW2s = [{ ...tenMW2, id: "w1", employer: "R", state: residentState }];
    for (const nrState of nrPairs) {
      if (residentState === nrState) continue;
      for (const nrSource of [2_000_000, 8_000_000, 12_000_000]) {
        const stateReturns = tenMRunner.apportion(
          [
            { state: residentState, residency: "full_year" },
            { state: nrState, residency: "nonresident", stateSourceIncomeCents: nrSource },
          ],
          { state: residentState, w2s: resW2s },
        );
        assert.ok(stateReturns.length === 2, `Missing stateReturns for ${residentState}/${nrState}`);
        const residentRow = stateReturns.find((r) => r.code === residentState);
        const nrRow = stateReturns.find((r) => r.code === nrState);
        assert.ok(residentRow && nrRow, `Missing resident or nonresident row for ${residentState}/${nrState}`);
        const resTax = residentRow.ostcEligibleTaxCents ?? residentRow.apportionedTaxBeforeCreditsCents;
        const nrTax = nrRow.ostcEligibleTaxCents ?? nrRow.apportionedTaxBeforeCreditsCents;
        const nrRatioBp = BigInt(Math.round(nrRow.apportionmentRatio * 10_000));
        if (isReverseCreditPair(residentState, nrState)) {
          reversePairsChecked++;
          assert.equal(
            residentRow.otherStateTaxCreditCents,
            0,
            `Reverse-credit resident state ${residentState} should not claim OSTC against ${nrState}`,
          );
          const overlapBp = nrRatioBp > 10_000n ? 10_000n : nrRatioBp;
          const expectedResOnOverlap = bigRational(resTax, overlapBp, 10_000n, "cents");
          const expectedNrOnOverlap = nrRatioBp > 10_000n
            ? bigRational(nrTax, 10_000n, nrRatioBp, "cents")
            : nrTax;
          const expectedReverseOstc = Math.min(expectedResOnOverlap, expectedNrOnOverlap);
          assert.ok(
            Math.abs(nrRow.otherStateTaxCreditCents - expectedReverseOstc) <= 2,
            `Reverse-credit constructive OSTC mismatch for ${residentState}/${nrState} (nrSource=${nrSource}): got ${nrRow.otherStateTaxCreditCents}, expected ${expectedReverseOstc}`,
          );
          if (resTax > 0 && nrTax > 0) {
            assert.ok(
              nrRow.otherStateTaxCreditCents > 0,
              `Reverse-credit OSTC must be strictly > 0 for ${residentState}/${nrState} (nrSource=${nrSource})`,
            );
            positiveReverseOstcChecked++;
          }
        } else if (hasWageReciprocity(residentState, nrState)) {
          reciprocalPairsChecked++;
          assert.equal(residentRow.otherStateTaxCreditCents, 0, `Wage-only reciprocal OSTC should be 0 for ${residentState}/${nrState}`);
          assert.equal(nrRow.otherStateTaxCreditCents, 0, `Wage-only reciprocal NR OSTC should be 0 for ${residentState}/${nrState}`);
          assert.equal(nrRow.totalTaxCents, 0, `Wage-only reciprocal NR tax should be 0 for ${residentState}/${nrState}`);
        } else {
          const overlapBp = nrRatioBp > 10_000n ? 10_000n : nrRatioBp;
          const expectedResOnOverlap = creditFormTaxOnOtherIncome(residentRow, nrRow, 10_000_000, nrSource, bigRational(resTax, overlapBp, 10_000n, "cents"));
          const expectedNrOnOverlap = nrRatioBp > 10_000n
            ? bigRational(nrTax, 10_000n, nrRatioBp, "cents")
            : nrTax;
          const expectedOstc = Math.min(expectedResOnOverlap, expectedNrOnOverlap);
          assert.ok(
            Math.abs(residentRow.otherStateTaxCreditCents - expectedOstc) <= 2,
            `Constructive OSTC mismatch for ${residentState}/${nrState} (nrSource=${nrSource}): got ${residentRow.otherStateTaxCreditCents}, expected ${expectedOstc}`,
          );
          if (resTax > 0 && nrTax > 0) {
            assert.ok(
              residentRow.otherStateTaxCreditCents > 0,
              `OSTC must be strictly > 0 for ${residentState}/${nrState} (nrSource=${nrSource})`,
            );
            positiveOstcChecked++;
          }
        }
        checks++;
      }
    }
  }
  return { checks, reversePairsChecked, reciprocalPairsChecked, positiveOstcChecked, positiveReverseOstcChecked };
}

function assertEdgeReciprocityCounters(counts: EdgeReciprocityShardCounts): void {
  assert.ok(counts.reversePairsChecked > 0, "Expected at least one reverse-credit pair");
  assert.ok(counts.positiveReverseOstcChecked > 0, "Expected at least one strictly positive reverse-credit OSTC");
  assert.ok(counts.reciprocalPairsChecked > 0, "Expected at least one wage-reciprocity pair");
  assert.ok(counts.positiveOstcChecked >= 400, `Expected >= 400 strictly positive OSTC cases, got ${counts.positiveOstcChecked}`);
}

function verifyDividendCapitalLotsAndQbiScenariosForStates(states: readonly FilingStateCode[]): number {
  let checks = 0;
  for (const state of states) {
    for (const taxYear of [2025, 2026] as const) {
      for (const filingStatus of ["single", "mfj"] as const) {
        const row: StateCase = { state, taxYear, filingStatus };
        for (const mode of modes) {
          const baseW2 = [{
            id: "w", owner: "primary" as const, employer: "Audit", box1WagesCents: 12_000_050,
            box2FedWithheldCents: 0, state, box17StateWithheldCents: withholding,
          }];

          const ordDiv = createStateVariantRunner({
            taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
            w2s: baseW2,
            form1099Divs: [{
              id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 2_500_050,
              box1bQualifiedDividendsCents: 1_000_000, usTreasuryDividendCents: 0,
            }],
          }).resident;
          const tsyDiv = createStateVariantRunner({
            taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
            w2s: baseW2,
            form1099Divs: [{
              id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 2_500_050,
              box1bQualifiedDividendsCents: 1_000_000, usTreasuryDividendCents: 1_500_050,
            }],
          }).resident;
          validateAccounting(ordDiv, row, mode, ordDiv.federal.agiCents, true);
          validateAccounting(tsyDiv, row, mode, tsyDiv.federal.agiCents, true);
          assert.equal(tsyDiv.federal.agiCents, ordDiv.federal.agiCents);
          assert.ok(
            tsyDiv.state.totalTaxCents <= ordDiv.state.totalTaxCents,
            `Treasury dividend increased tax ${state}/${taxYear}/${filingStatus}/${mode}: ${tsyDiv.state.totalTaxCents} > ${ordDiv.state.totalTaxCents}`,
          );


          const capLots = createStateVariantRunner({
            taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
            w2s: baseW2,
            capitalLots: [
              { id: "st", source: "1099-b", broker: "B", description: "ST", term: "short", covered: true, proceedsCents: 1_500_049, costBasisCents: 1_000_000 },
              { id: "lt", source: "1099-b", broker: "B", description: "LT", term: "long", covered: true, proceedsCents: 4_000_051, costBasisCents: 2_000_000, washSaleDisallowedCents: 100_000 },
            ],
          }).resident;
          validateAccounting(capLots, row, mode, capLots.federal.agiCents, true);


          const qbiRes = createStateVariantRunner({
            taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
            w2s: baseW2,
            form1099Necs: [{ id: "nec", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 4_000_050 }],
            qbiMaterialParticipation: true,
          }).resident;
          assert.ok(qbiRes.federal.qbiDeductionCents > 0, `expected QBI deduction for ${state}/${taxYear}/${filingStatus}/${mode}`);
          validateAccounting(qbiRes, row, mode, qbiRes.federal.agiCents, true);
          checks += 3;
        }
      }
    }
  }
  return checks;
}


function hasWarning(result: ReturnType<typeof calculateReturn>, code: string): boolean {
  return result.state.warnings.some((warning) => warning.code === code);
}

function verifyNoIncomeTaxWarningBoundaries(row: StateCase): number {
  const { state, taxYear, filingStatus } = row;
  let checks = 0;
  if (state === "WA") {
    const threshold = filingStatus === "mfs" ? WA_CAPITAL_GAINS_MFS_DEFAULT_DEDUCTION_CENTS[taxYear] : WA_CAPITAL_GAINS_DEDUCTION_CENTS[taxYear];
    for (const mode of modes) {
      const baseDraft: TaxReturnInputDraft = {
        taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
        w2s: [{ id: "w", owner: "primary", employer: "Audit", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, state, box17StateWithheldCents: withholding }],
      };
      const k1At = calculateReturn({ ...baseDraft, k1LongTermCapitalGainCents: threshold });
      const k1Over = calculateReturn({ ...baseDraft, k1LongTermCapitalGainCents: threshold + 1 });
      validateAccounting(k1At, row, mode, k1At.federal.agiCents, false);
      validateAccounting(k1Over, row, mode, k1Over.federal.agiCents, false);
      assert.equal(hasWarning(k1At, "WA_CAPITAL_GAINS_EXCISE_TAX"), false, `WA K-1 at threshold ${taxYear}/${filingStatus}/${mode}`);
      assert.equal(hasWarning(k1Over, "WA_CAPITAL_GAINS_EXCISE_TAX"), true, `WA K-1 over threshold ${taxYear}/${filingStatus}/${mode}`);

      const ltAt = calculateReturn({
        ...baseDraft,
        capitalLots: [{ id: "lt", source: "1099-b", broker: "B", description: "LT", term: "long", covered: true, proceedsCents: threshold, costBasisCents: 0 }],
      });
      const ltOver = calculateReturn({
        ...baseDraft,
        capitalLots: [{ id: "lt", source: "1099-b", broker: "B", description: "LT", term: "long", covered: true, proceedsCents: threshold + 1, costBasisCents: 0 }],
      });
      const stOver = calculateReturn({
        ...baseDraft,
        capitalLots: [{ id: "st", source: "1099-b", broker: "B", description: "ST", term: "short", covered: true, proceedsCents: threshold + 100_000, costBasisCents: 0 }],
      });
      validateAccounting(ltAt, row, mode, ltAt.federal.agiCents, false);
      validateAccounting(ltOver, row, mode, ltOver.federal.agiCents, false);
      validateAccounting(stOver, row, mode, stOver.federal.agiCents, false);
      assert.equal(hasWarning(ltAt, "WA_CAPITAL_GAINS_EXCISE_TAX"), false, `WA LT lot at threshold ${taxYear}/${filingStatus}/${mode}`);
      assert.equal(hasWarning(ltOver, "WA_CAPITAL_GAINS_EXCISE_TAX"), true, `WA LT lot over threshold ${taxYear}/${filingStatus}/${mode}`);
      assert.equal(hasWarning(stOver, "WA_CAPITAL_GAINS_EXCISE_TAX"), false, `WA ST lot over threshold ${taxYear}/${filingStatus}/${mode}`);
      checks += 5;
    }
  } else if (state === "NH") {
    const exemption = filingStatus === "mfj" ? NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS.joint : NH_INTEREST_DIVIDENDS_EXEMPTION_CENTS.single;
    const active = NH_INTEREST_DIVIDENDS_TAX_YEARS.includes(taxYear);
    for (const mode of modes) {
      const baseDraft: TaxReturnInputDraft = {
        taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
        w2s: [{ id: "w", owner: "primary", employer: "Audit", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, state, box17StateWithheldCents: withholding }],
      };
      const box1At = calculateReturn({ ...baseDraft, form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: exemption }] });
      const box1Over = calculateReturn({ ...baseDraft, form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: exemption + 1 }] });
      const box8At = calculateReturn({ ...baseDraft, form1099Ints: [{ id: "i", payer: "Muni", box1InterestCents: 0, box8TaxExemptInterestCents: exemption }] });
      const box8Over = calculateReturn({ ...baseDraft, form1099Ints: [{ id: "i", payer: "Muni", box1InterestCents: 0, box8TaxExemptInterestCents: exemption + 1 }] });
      const divAt = calculateReturn({ ...baseDraft, form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: exemption }] });
      const divOver = calculateReturn({ ...baseDraft, form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: exemption + 1 }] });
      const treasuryOver = calculateReturn({
        ...baseDraft,
        form1099Ints: [{ id: "t", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: exemption + 100_000 }],
      });
      const box1Big = calculateReturn({ ...baseDraft, form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: exemption + 10_000_000 }] });
      for (const res of [box1At, box1Over, box8At, box8Over, divAt, divOver, treasuryOver, box1Big]) {
        validateAccounting(res, row, mode, res.federal.agiCents, false);
      }
      assert.equal(hasWarning(box1At, "NH_INTEREST_DIVIDENDS_TAX"), false, `NH box1 at exemption ${taxYear}/${filingStatus}/${mode}`);
      assert.equal(hasWarning(box1Over, "NH_INTEREST_DIVIDENDS_TAX"), false, `NH box1 over exemption computed ${taxYear}/${filingStatus}/${mode}`);
      assert.equal(hasWarning(box8At, "NH_INTEREST_DIVIDENDS_TAX"), false, `NH box8 at exemption ${taxYear}/${filingStatus}/${mode}`);
      assert.equal(hasWarning(box8Over, "NH_INTEREST_DIVIDENDS_TAX"), active, `NH box8 over exemption unreviewed ${taxYear}/${filingStatus}/${mode}`);
      assert.equal(hasWarning(divAt, "NH_INTEREST_DIVIDENDS_TAX"), false, `NH div at exemption ${taxYear}/${filingStatus}/${mode}`);
      assert.equal(hasWarning(divOver, "NH_INTEREST_DIVIDENDS_TAX"), false, `NH div over exemption computed ${taxYear}/${filingStatus}/${mode}`);
      assert.equal(hasWarning(treasuryOver, "NH_INTEREST_DIVIDENDS_TAX"), false, `NH treasury over exemption ${taxYear}/${filingStatus}/${mode}`);
      const ratePercent = taxYear === 2022 ? 5 : taxYear === 2023 ? 4 : taxYear === 2024 ? 3 : 0;
      assert.equal(box1Big.state.totalTaxCents, active ? Math.floor((10_000_000 * ratePercent + 50) / 100) : 0, `NH DP-10 big tax ${taxYear}/${filingStatus}/${mode}`);
      checks += 8;
    }
  }
  return checks;
}

function verifyTargetedStateProfiles(): number {
  let checks = 0;
  for (const state of CALCULATED_STATES) {
    for (const taxYear of [2025, 2026] as const) {
      for (const filingStatus of ["single", "mfj"] as const) {
        const row: StateCase = { state, taxYear, filingStatus };
        const joint = filingStatus === "mfj";
        for (const mode of modes) {
          const w2For = (wagesCents: number): TaxReturnInputDraft["w2s"] => [{
            id: "w", owner: "primary", employer: "Audit", box1WagesCents: wagesCents,
            box2FedWithheldCents: 0, state, box17StateWithheldCents: withholding,
          }];


          const itemized = createStateVariantRunner({
            taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
            w2s: w2For(15_000_050),
            scheduleA: {
              mortgageInterestCents: 2_200_050,
              realEstateTaxesCents: 900_050,
              stateAndLocalTaxesCents: 1_200_050,
              charitableCashCents: 800_050,
              charitableNonCashCents: 200_000,
              medicalExpensesCents: 1_500_050,
              otherItemizedCents: 100_000,
            },
          }).resident;
          assert.equal(itemized.federal.deductionUsed, "itemized", `expected federal itemization for ${state}/${taxYear}/${filingStatus}/${mode}`);
          validateAccounting(itemized, row, mode, itemized.federal.agiCents, true);
          const seniorAges = { primaryAge: 65, ...(joint ? { spouseAge: 65 } : {}) };
          const seniorLow = createStateVariantRunner({
            taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
            ...seniorAges,
            w2s: w2For(3_500_050),
          }).resident;
          const seniorHigh = createStateVariantRunner({
            taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
            ...seniorAges,
            w2s: w2For(16_000_050),
          }).resident;
          validateAccounting(seniorLow, row, mode, seniorLow.federal.agiCents, true);
          validateAccounting(seniorHigh, row, mode, seniorHigh.federal.agiCents, true);
          if (state === "IN" || state === "MD" || state === "VA") {
            const nonSeniorLow = createStateVariantRunner({
              taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
              w2s: w2For(3_500_050),
            }).resident;
            assert.ok(
              seniorLow.state.totalTaxCents < nonSeniorLow.state.totalTaxCents,
              `expected senior tax benefit below threshold for ${state}/${taxYear}/${filingStatus}/${mode}: ${seniorLow.state.totalTaxCents} >= ${nonSeniorLow.state.totalTaxCents}`,
            );
          }
          const familyW2s = (totalWagesCents: number): TaxReturnInputDraft["w2s"] =>
            joint
              ? [
                  { id: "w", owner: "primary", employer: "Audit", box1WagesCents: totalWagesCents - 600_000, box2FedWithheldCents: 0, state, box17StateWithheldCents: withholding },
                  { id: "ws", owner: "spouse", employer: "Audit", box1WagesCents: 600_000, box2FedWithheldCents: 0, state, box17StateWithheldCents: 0 },
                ]
              : w2For(totalWagesCents);
          const familyExtra: Partial<TaxReturnInputDraft> = {
            ncQualifyingChildCount: 2,
            dependentCareExpensesCents: 600_000,
            dependentCareQualifyingPersons: 2,
            earnedIncomeCredit: { qualifyingChildrenCount: 2 },
            federalDependentCredits: {
              primaryTin: "work_ssn",
              spouseTin: "work_ssn",
              dependents: [
                { age: 3, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
                { eicDetails: { birthYear: taxYear - 5 }, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
              ],
            },
          };
          const familyLow = createStateVariantRunner({
            taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
            w2s: familyW2s(2_400_050),
            ...familyExtra,
          }).resident;
          const familyMid = createStateVariantRunner({
            taxYear, filingStatus, state, roundingMode: mode, ncEstimatedPaymentsCents: payment,
            w2s: familyW2s(8_500_050),
            ...familyExtra,
          }).resident;
          validateAccounting(familyLow, row, mode, familyLow.federal.agiCents, true);
          validateAccounting(familyMid, row, mode, familyMid.federal.agiCents, true);
          if (state === "NC") {
            const childDeduction = (result: ReturnType<typeof calculateReturn>) =>
              result.state.lines.find((line) => line.line === "10b")?.amountCents ?? 0;
            assert.ok(childDeduction(familyLow) > childDeduction(familyMid), `expected NC child deduction tier drop ${taxYear}/${filingStatus}/${mode}`);
          }
          checks += 5;
        }
      }
    }
  }


  for (const taxYear of TAX_YEARS) {
    for (const filingStatus of FILING_STATUSES) {
      const row: StateCase = { state: "OR", taxYear, filingStatus };
      for (const mode of modes) {
        const res = calculateReturn({
          taxYear, filingStatus, state: "OR", roundingMode: mode, ncEstimatedPaymentsCents: payment,
          w2s: [{ id: "w", owner: "primary", employer: "Audit", box1WagesCents: 2_400_050, box2FedWithheldCents: 0, state: "OR", box17StateWithheldCents: withholding }],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            dependents: [
              { age: 2, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
              { eicDetails: { birthYear: taxYear - 4 }, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
            ],
          },
        });
        validateAccounting(res, row, mode, res.federal.agiCents, true);
        const kidsLine = res.state.lines.find((line) => line.line === "35" && line.label === "Oregon Kids Credit");
        const eligible = taxYear >= 2023 && filingStatus !== "mfs";
        if (eligible) {
          assert.ok(kidsLine && kidsLine.amountCents > 0, `expected positive Oregon Kids Credit for OR/${taxYear}/${filingStatus}/${mode}`);
          assert.equal(
            kidsLine.amountCents,
            (taxYear >= 2025 ? 105_000 : 100_000) * 2,
            `expected exact Oregon Kids Credit for OR/${taxYear}/${filingStatus}/${mode}`,
          );
        } else {
          assert.equal(kidsLine, undefined, `expected no Oregon Kids Credit for OR/${taxYear}/${filingStatus}/${mode}`);
        }
        checks++;
      }
    }
  }

  const maSurtaxThresholds: Partial<Record<TaxYear, number>> = {
    2023: 100_000_000,
    2024: 105_375_000,
    2025: 108_315_000,
    2026: 110_775_000,
  };
  for (const taxYear of TAX_YEARS) {
    for (const mode of modes) {
      for (const filingStatus of FILING_STATUSES) {
        const ohCap = filingStatus === "mfs" ? 12_500_000 : 25_000_000;
        const ohAtCap = calculateReturn({
          taxYear, filingStatus, state: "OH", roundingMode: mode, ncEstimatedPaymentsCents: payment,
          w2s: [{ id: "w", owner: "primary", employer: "Audit", box1WagesCents: 0, box2FedWithheldCents: 0, state: "OH", box17StateWithheldCents: withholding }],
          scheduleEOrdinaryIncomeCents: ohCap,
          ohioScheduleEBusinessCents: ohCap,
        });
        validateAccounting(ohAtCap, { state: "OH", taxYear, filingStatus }, mode, ohAtCap.federal.agiCents, true);
        assert.equal(ohAtCap.state.taxableIncomeCents, 0, `OH BID full deduction at cap ${taxYear}/${filingStatus}/${mode}`);
        assert.equal(ohAtCap.state.totalTaxCents, 0, `OH BID zero tax at cap ${taxYear}/${filingStatus}/${mode}`);

        const ohOverCap = calculateReturn({
          taxYear, filingStatus, state: "OH", roundingMode: mode, ncEstimatedPaymentsCents: payment,
          w2s: [{ id: "w", owner: "primary", employer: "Audit", box1WagesCents: 0, box2FedWithheldCents: 0, state: "OH", box17StateWithheldCents: withholding }],
          scheduleEOrdinaryIncomeCents: ohCap + 10_000_000,
          ohioScheduleEBusinessCents: ohCap + 10_000_000,
        });
        validateAccounting(ohOverCap, { state: "OH", taxYear, filingStatus }, mode, ohOverCap.federal.agiCents, true);
        const expectedOhExcessTax = bigRational(ohOverCap.state.taxableIncomeCents, 30_000n, 1_000_000n, mode);
        assert.equal(ohOverCap.state.totalTaxCents, expectedOhExcessTax, `OH 3% excess Schedule E tax ${taxYear}/${filingStatus}/${mode}`);
        checks += 2;
      }

      const paBox12Fallback = calculateReturn({
        taxYear, filingStatus: "single", state: "PA", roundingMode: mode, ncEstimatedPaymentsCents: payment,
        w2s: [{
          id: "w", owner: "primary", employer: "Audit", box1WagesCents: 6_000_000, box2FedWithheldCents: 0,
          state: "PA", box16StateWagesCents: 0, box17StateWithheldCents: withholding,
          box12: [
            { code: "D", amountCents: 500_000 },
            { code: "E", amountCents: 300_000 },
            { code: "G", amountCents: 200_000 },
            { code: "W", amountCents: 100_000 },
            { code: "DD", amountCents: 400_000 },
          ],
        }],
        form1099Ints: [
          { id: "i-ny", payer: "NY Muni", box1InterestCents: 100_000, box8TaxExemptInterestCents: 250_000, bondIssuerState: "NY" },
          { id: "i-pa", payer: "PA Muni", box1InterestCents: 0, box8TaxExemptInterestCents: 600_000, bondIssuerState: "PA" },
        ],
      });
      validateAccounting(paBox12Fallback, { state: "PA", taxYear, filingStatus: "single" }, mode, paBox12Fallback.federal.agiCents, true);
      assert.equal(paBox12Fallback.state.lines.find((l) => l.line === "1")?.amountCents, 7_000_000, `PA Line 1 Box 12 fallback ${taxYear}/${mode}`);
      assert.equal(paBox12Fallback.state.lines.find((l) => l.line === "2")?.amountCents, 350_000, `PA Line 2 muni interest ${taxYear}/${mode}`);
      assert.equal(hasWarning(paBox12Fallback, "PA_MUNI_BOND_STATE_REVIEW"), false, `PA labeled muni no warning ${taxYear}/${mode}`);

      const paBox16NoDouble = calculateReturn({
        taxYear, filingStatus: "single", state: "PA", roundingMode: mode, ncEstimatedPaymentsCents: payment,
        w2s: [{
          id: "w", owner: "primary", employer: "Audit", box1WagesCents: 6_000_000, box2FedWithheldCents: 0,
          state: "PA", box16StateWagesCents: 7_100_000, box17StateWithheldCents: withholding,
          box12: [{ code: "D", amountCents: 1_100_000 }],
        }],
        form1099Ints: [{ id: "i-u", payer: "Unlabeled Muni", box1InterestCents: 0, box8TaxExemptInterestCents: 200_000 }],
      });
      validateAccounting(paBox16NoDouble, { state: "PA", taxYear, filingStatus: "single" }, mode, paBox16NoDouble.federal.agiCents, true);
      assert.equal(paBox16NoDouble.state.lines.find((l) => l.line === "1")?.amountCents, 7_100_000, `PA Box 16 no double count ${taxYear}/${mode}`);
      assert.equal(paBox16NoDouble.state.lines.find((l) => l.line === "2")?.amountCents, 200_000, `PA unlabeled muni included ${taxYear}/${mode}`);
      assert.equal(hasWarning(paBox16NoDouble, "PA_MUNI_BOND_STATE_REVIEW"), true, `PA unlabeled muni warning ${taxYear}/${mode}`);
      checks += 2;

      const surtaxThresh = maSurtaxThresholds[taxYear];
      const maBaseDraft: TaxReturnInputDraft = {
        taxYear, filingStatus: "single", state: "MA", roundingMode: mode, ncEstimatedPaymentsCents: payment,
        w2s: [{ id: "w", owner: "primary", employer: "Audit", box1WagesCents: 130_000_000, box2FedWithheldCents: 0, state: "MA", box17StateWithheldCents: withholding }],
        scheduleA: { charitableCashCents: 5_000_000 },
      };
      const maRes = calculateReturn(maBaseDraft);
      validateAccounting(maRes, { state: "MA", taxYear, filingStatus: "single" }, mode, maRes.federal.agiCents, true);
      const maCharityCents = 5_000_000;
      const maExpectedSurtax =
        surtaxThresh === undefined
          ? 0
          : bigRational(Math.max(0, maRes.state.taxableIncomeCents - maCharityCents - surtaxThresh), 40_000n, 1_000_000n, mode);
      assert.equal(maRes.state.lines.find((l) => l.line === "4")?.amountCents, maExpectedSurtax, `MA Form 1 surtax after charity ${taxYear}/${mode}`);

      const maNrRes = calculateReturn({
        ...maBaseDraft,
        w2s: [{ id: "w", owner: "primary", employer: "Audit", box1WagesCents: 260_000_000, box2FedWithheldCents: 0, state: "MA", box17StateWithheldCents: withholding }],
        partYearStates: [{ state: "MA", residency: "nonresident", apportionmentRatio: 0.5 }],
      });
      const maNrRow = maNrRes.stateReturns?.[0];
      assert.ok(maNrRow, `missing MA NR row ${taxYear}/${mode}`);
      const maNrCharityCents = 2_500_000;
      const maNrExpectedSurtax =
        surtaxThresh === undefined
          ? 0
          : bigRational(Math.max(0, maNrRow.taxableIncomeCents - maNrCharityCents - surtaxThresh), 40_000n, 1_000_000n, mode);
      assert.equal(maNrRow.lines.find((l) => l.line === "32b")?.amountCents, maNrExpectedSurtax, `MA Form 1-NR/PY surtax after charity ${taxYear}/${mode}`);
      checks += 2;
    }
  }
  return checks;
}

export type StateTaxShardTask =
  | { kind: "schedule"; taxYear: TaxYear; filingStatus: FilingStatus; probeBundlePath: string; states?: readonly FilingStateCode[]; includeNoIncomeTax?: boolean }
  | { kind: "apportionment-ostc"; vectors: readonly ApportionmentOstcVector[] }
  | { kind: "apportionment-edge-reciprocity"; states: readonly FilingStateCode[] }
  | { kind: "statutory-apportionment"; state: StatutoryBaselineState; startIdx: number }
  | { kind: "great-lakes-southwest-apportionment"; state: GreatLakesSouthwestState; startIdx: number }
  | { kind: "great-lakes-southwest-boundaries" }
  | { kind: "coastal-interior-apportionment"; state: CoastalInteriorState; startIdx: number }
  | { kind: "coastal-interior-specific" }
  | { kind: "plains-mountain-apportionment"; state: PlainsMountainState; startIdx: number }
  | { kind: "plains-mountain-specific" }
  | { kind: "northeast-plains-mountain-apportionment"; state: NortheastPlainsMountainState; startIdx: number }
  | { kind: "ratio-ostc" }
  | { kind: "dividend-caplots-qbi"; states: readonly FilingStateCode[] }
  | { kind: "targeted-state-profiles" }
  | { kind: "local-tax-oracles" }
  | { kind: "specialized-calculators" }
  | { kind: "ptet-community-property" }
  | { kind: "muni-bond-conformity" }
  | { kind: "retirement-ss-oracles" }
  | { kind: "credits-specialized-oracles" };

export type StateTaxShardResult =
  | {
    kind: "schedule";
    schedulesChecked: number;
    stateProbes: number;
    noIncomeTaxCases: number;
    federalTaxTableDecreases: number;
    authorities: string[];
    schedulesToVerify: Schedule[];
    issues: string[];
  }
  | { kind: "apportionment-checks"; checks: number; cells?: FormalCellExecutionRecord[] }
  | ({ kind: "apportionment-edge-reciprocity" } & EdgeReciprocityShardCounts);

function chunkArray<T>(items: readonly T[], chunkSize: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export function runStateTaxShard(
  task: StateTaxShardTask,
  probe?: StateScheduleProbe,
): StateTaxShardResult {
  if (task.kind === "apportionment-ostc") {
    return { kind: "apportionment-checks", checks: verifyApportionmentAndOstcVectors(task.vectors) };
  }
  if (task.kind === "apportionment-edge-reciprocity") {
    return {
      kind: "apportionment-edge-reciprocity",
      ...verifyApportionmentEdgeCasesAndOstcReciprocityForStates(task.states),
    };
  }
  if (task.kind === "statutory-apportionment") {
    const cells = new Map<string, FormalCellExecutionRecord>();
    const checks = verifyStatutoryApportionmentOracleState(task.state, task.startIdx, cells);
    return { kind: "apportionment-checks", checks, cells: [...cells.values()] };
  }
  if (task.kind === "great-lakes-southwest-apportionment") {
    const cells = new Map<string, FormalCellExecutionRecord>();
    const checks = verifyGreatLakesSouthwestApportionmentOracleState(task.state, task.startIdx, cells);
    return { kind: "apportionment-checks", checks, cells: [...cells.values()] };
  }
  if (task.kind === "great-lakes-southwest-boundaries") {
    return { kind: "apportionment-checks", checks: verifyGreatLakesSouthwestBoundariesAndWarnings() };
  }
  if (task.kind === "coastal-interior-apportionment") {
    const cells = new Map<string, FormalCellExecutionRecord>();
    const checks = verifyCoastalInteriorApportionmentOracleState(task.state, task.startIdx, cells);
    return { kind: "apportionment-checks", checks, cells: [...cells.values()] };
  }
  if (task.kind === "coastal-interior-specific") {
    return { kind: "apportionment-checks", checks: verifyCoastalInteriorStateSpecificInputs() };
  }
  if (task.kind === "plains-mountain-apportionment") {
    const cells = new Map<string, FormalCellExecutionRecord>();
    const checks = verifyPlainsMountainApportionmentOracleState(task.state, task.startIdx, cells);
    return { kind: "apportionment-checks", checks, cells: [...cells.values()] };
  }
  if (task.kind === "plains-mountain-specific") {
    return { kind: "apportionment-checks", checks: verifyPlainsMountainStateSpecificRules() };
  }
  if (task.kind === "northeast-plains-mountain-apportionment") {
    const cells = new Map<string, FormalCellExecutionRecord>();
    const checks = verifyNortheastPlainsMountainApportionmentOracleState(task.state, task.startIdx, cells);
    return { kind: "apportionment-checks", checks, cells: [...cells.values()] };
  }
  if (task.kind === "ratio-ostc") {
    const cells = new Map<string, FormalCellExecutionRecord>();
    const checks = verifyRatioAndOstcOracles(cells);
    return { kind: "apportionment-checks", checks, cells: [...cells.values()] };
  }
  if (task.kind === "dividend-caplots-qbi") {
    return { kind: "apportionment-checks", checks: verifyDividendCapitalLotsAndQbiScenariosForStates(task.states) };
  }
  if (task.kind === "targeted-state-profiles") {
    return { kind: "apportionment-checks", checks: verifyTargetedStateProfiles() };
  }
  if (task.kind === "local-tax-oracles") {
    return { kind: "apportionment-checks", checks: verifyLocalTaxOracles() };
  }
  if (task.kind === "specialized-calculators") {
    return { kind: "apportionment-checks", checks: verifySpecializedCalculatorsOracles() };
  }
  if (task.kind === "ptet-community-property") return { kind: "apportionment-checks", checks: verifyPtetAndCommunityPropertyOracles() };
  if (task.kind === "muni-bond-conformity") return { kind: "apportionment-checks", checks: verifyMunicipalBondConformityOracle() };
  if (task.kind === "retirement-ss-oracles") return { kind: "apportionment-checks", checks: verifyRetirementAndSocialSecurityOracles() };
  if (task.kind === "credits-specialized-oracles") return { kind: "apportionment-checks", checks: verifyStateCreditsAndSpecializedOracles() };

  assert.ok(probe, "schedule shard requires loaded state schedule probe");
  const { taxYear, filingStatus } = task;
  let schedulesChecked = 0;
  let stateProbes = 0;
  let noIncomeTaxCases = 0;
  let federalTaxTableDecreases = 0;
  const issues: string[] = [];
  const authorities = new Set<string>();
  const localShapes = new Set<string>();
  const schedulesToVerify: Schedule[] = [];
  const recordSchedule = (schedule: Schedule) => {
    const key = JSON.stringify(schedule);
    if (!localShapes.has(key)) {
      localShapes.add(key);
      schedulesToVerify.push(schedule);
    }
  };

  if (task.includeNoIncomeTax !== false) {
    for (const state of NO_INCOME_TAX_STATES) {
      const row = { state, taxYear, filingStatus };
      for (const mode of modes) for (const amount of [0, 2_500, 500_000, 100_000_000, 2_500_000_000]) {
        const mix = { interest: amount, gain: amount, treasury: 0 };
        const result = calculateReturn(inputFor(row, 3 * amount, mode, mix));
        validateAccounting(result, row, mode, 3 * amount, false);
        noIncomeTaxCases++;
      }
      noIncomeTaxCases += verifyNoIncomeTaxWarningBoundaries(row);
    }
  }
  for (const state of task.states ?? CALCULATED_STATES) {
    const row = { state, taxYear, filingStatus };
    const schedules = probe.collect((calculate) => {
      for (const income of [1, 2_500_000, 50_000_000, maxWages]) {
        const input = inputFor(row, income, "cents");
        assert.deepEqual(calculate(input).state, calculateReturn(input).state, `instrumentation drift ${state}/${taxYear}/${filingStatus}`);
      }
    });
    if (state === "NC") schedules.push({ kind: "rate", rate: Math.round(NC_PARAMS[taxYear].flatRate * 1_000_000) });
    assert.ok(schedules.length, `no active schedule observed ${state}/${taxYear}/${filingStatus}`);
    for (const schedule of schedules) {
      recordSchedule(schedule);
      if (schedule.kind !== "rate") for (const bracket of schedule.brackets) {
        recordSchedule({ kind: "rate", rate: bracket.rateMillionths });
      }
    }
    const scenarios = [wagesOnly];
    if (state === "HI" || state === "ND") scenarios.push({ interest: 0, treasury: 0, gain: 2_000_000 });
    if (state === "MD") scenarios.push({ interest: 0, treasury: 0, gain: 200_000 });
    if (state === "VT") scenarios.push({ interest: 13_000_000, treasury: 13_000_000, gain: 0 });
    for (const mix of scenarios) {
      const observed = sweep(row, schedules, mix, issues);
      stateProbes += observed.probes;
      federalTaxTableDecreases += observed.decreases;
      for (const authority of observed.seenCliffs) authorities.add(authority);
    }
    verifyMinnesotaInvestmentThreshold(row);
    schedulesChecked++;
  }
  return {
    kind: "schedule",
    schedulesChecked,
    stateProbes,
    noIncomeTaxCases,
    federalTaxTableDecreases,
    authorities: [...authorities],
    schedulesToVerify,
    issues,
  };
}

export function assertApportionmentOracleCoverage(
  coveredLists: readonly (readonly FilingStateCode[])[] = [STATUTORY_BASELINE_STATES, GREAT_LAKES_SOUTHWEST_STATES, COASTAL_INTERIOR_STATES, NORTHEAST_PLAINS_MOUNTAIN_STATES],
  expectedStates: readonly FilingStateCode[] = CALCULATED_STATES,
): void {
  const seen = new Set<FilingStateCode>();
  const duplicates: FilingStateCode[] = [];
  for (const list of coveredLists) {
    for (const state of list) {
      if (seen.has(state)) duplicates.push(state);
      seen.add(state);
    }
  }
  const expectedSet = new Set<FilingStateCode>(expectedStates);
  const missing = expectedStates.filter((state) => !seen.has(state)).sort((a, b) => a.localeCompare(b));
  const extra = [...seen].filter((state) => !expectedSet.has(state)).sort((a, b) => a.localeCompare(b));
  assert.equal(
    duplicates.length,
    0,
    `Apportionment oracle coverage error: duplicate states across oracle lists: ${duplicates.sort((a, b) => a.localeCompare(b)).join(", ")}`,
  );
  assert.equal(
    missing.length,
    0,
    `Apportionment oracle coverage error: CALCULATED_STATES missing independent apportionment oracle: ${missing.join(", ")}`,
  );
  assert.equal(
    extra.length,
    0,
    `Apportionment oracle coverage error: unexpected non-calculated states in oracle lists: ${extra.join(", ")}`,
  );
}

export const DEFAULT_FORMAL_MANIFEST_PATH = "reports/formal-states/execution-manifest.json";

export async function verifyStateTax(options: {
  taxYears?: readonly TaxYear[];
  filingStatuses?: readonly FilingStatus[];
  manifestPath?: string | null;
} = {}) {
  assert.equal(CALCULATED_STATES.length, 42);
  assert.equal(NO_INCOME_TAX_STATES.length, 9);
  assert.deepEqual([...CALCULATED_STATES, ...NO_INCOME_TAX_STATES].sort(), [...US_STATE_CODES].sort());
  assert.deepEqual(Object.keys(STATE_MODULES).sort(), [...CALCULATED_STATES].sort());
  assert.deepEqual([...STATUTORY_APPORTIONMENT_STATES].sort(), [...CALCULATED_STATES].sort());
  assertApportionmentOracleCoverage();
  let arithmeticCases = 0;
  let schedulesChecked = 0;
  let stateProbes = 0;
  let noIncomeTaxCases = 0;
  let federalTaxTableDecreases = 0;
  const issues: string[] = [];
  const authorities = new Set<string>();
  const verifiedShapes = new Set<string>();
  const verify = (schedule: Schedule) => {
    const key = JSON.stringify(schedule);
    if (!verifiedShapes.has(key)) {
      verifiedShapes.add(key);
      arithmeticCases += verifySchedule(schedule);
    }
  };
  for (const rate of [0, 1, 333_333, 499_999, 500_000, 999_999, 1_000_000]) verify({ kind: "rate", rate });
  verify({ kind: "progressive", brackets: [
    { upToCents: 500, rateMillionths: 10_000 },
    { upToCents: Infinity, rateMillionths: 123_457 },
  ] });

  const taxYears = options.taxYears ?? TAX_YEARS;
  const filingStatuses = options.filingStatuses ?? FILING_STATUSES;
  const { boundaryRationals, vectors } = prepareApportionmentAndOstc();
  let apportionmentChecks = verifyBoundaryRationals(boundaryRationals);

  const probeBundlePath = await buildStateScheduleProbeBundle();
  try {
    const tasks: StateTaxShardTask[] = [];
    const scheduleStateChunks = chunkArray(CALCULATED_STATES, 14);
    for (const taxYear of taxYears) for (const filingStatus of filingStatuses) {
      for (const [chunkIndex, states] of scheduleStateChunks.entries()) {
        tasks.push({ kind: "schedule", taxYear, filingStatus, probeBundlePath, states, includeNoIncomeTax: chunkIndex === 0 });
      }
    }
    tasks.push({ kind: "targeted-state-profiles" }, { kind: "local-tax-oracles" }, { kind: "ratio-ostc" }, { kind: "retirement-ss-oracles" }, { kind: "specialized-calculators" }, { kind: "muni-bond-conformity" }, { kind: "credits-specialized-oracles" }, { kind: "ptet-community-property" });
    for (const slice of chunkArray(vectors, CALCULATED_STATES.length)) {
      tasks.push({ kind: "apportionment-ostc", vectors: slice });
    }
    for (const stateChunk of chunkArray(CALCULATED_STATES, 6)) {
      tasks.push({ kind: "apportionment-edge-reciprocity", states: stateChunk });
    }
    const statutoryBaselinePerState = TAX_YEARS.length * ORACLE_FILING_STATUSES.length;
    for (const [i, state] of STATUTORY_BASELINE_STATES.entries()) {
      tasks.push({ kind: "statutory-apportionment", state, startIdx: i * statutoryBaselinePerState });
    }
    const greatLakesSouthwestPerState = TAX_YEARS.length * ORACLE_FILING_STATUSES.length * 2;
    for (const [i, state] of GREAT_LAKES_SOUTHWEST_STATES.entries()) {
      tasks.push({ kind: "great-lakes-southwest-apportionment", state, startIdx: i * greatLakesSouthwestPerState });
    }
    tasks.push({ kind: "great-lakes-southwest-boundaries" });
    const coastalInteriorPerState = TAX_YEARS.length * ORACLE_FILING_STATUSES.length * modes.length;
    for (const [i, state] of COASTAL_INTERIOR_STATES.entries()) {
      tasks.push({ kind: "coastal-interior-apportionment", state, startIdx: i * coastalInteriorPerState });
    }
    tasks.push({ kind: "coastal-interior-specific" });
    const plainsMountainPerState = TAX_YEARS.length * ORACLE_FILING_STATUSES.length * 2;
    for (const [i, state] of PLAINS_MOUNTAIN_STATES.entries()) {
      tasks.push({ kind: "plains-mountain-apportionment", state, startIdx: i * plainsMountainPerState });
    }
    tasks.push({ kind: "plains-mountain-specific" });
    const northeastPlainsMountainPerState = TAX_YEARS.length * ORACLE_FILING_STATUSES.length * modes.length;
    for (const [i, state] of NORTHEAST_PLAINS_MOUNTAIN_STATES.entries()) {
      tasks.push({ kind: "northeast-plains-mountain-apportionment", state, startIdx: i * northeastPlainsMountainPerState });
    }
    for (const stateChunk of chunkArray(CALCULATED_STATES, 6)) {
      tasks.push({ kind: "dividend-caplots-qbi", states: stateChunk });
    }

    const workerCount = resolveFormalWorkerCount(tasks.length);
    const shardResults = workerCount <= 1 || typeof Worker === "undefined"
      ? await (async () => {
        const probe = await loadStateScheduleProbe(probeBundlePath);
        return tasks.map((task) => runStateTaxShard(task, probe));
      })()
      : await runWorkerPool<StateTaxShardTask, StateTaxShardResult>(
        new URL("./state-tax-worker.ts", import.meta.url),
        tasks,
        workerCount,
      );

    const edgeReciprocityTotals: EdgeReciprocityShardCounts = {
      checks: 0,
      reversePairsChecked: 0,
      reciprocalPairsChecked: 0,
      positiveOstcChecked: 0,
      positiveReverseOstcChecked: 0,
    };

    const gitSha = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim();
    const formalCells = new Map<string, FormalCellExecutionRecord>();
    for (const shard of shardResults) {
      if (shard.kind === "schedule") {
        noIncomeTaxCases += shard.noIncomeTaxCases;
        schedulesChecked += shard.schedulesChecked;
        stateProbes += shard.stateProbes;
        federalTaxTableDecreases += shard.federalTaxTableDecreases;
        for (const authority of shard.authorities) authorities.add(authority);
        for (const schedule of shard.schedulesToVerify) verify(schedule);
        issues.push(...shard.issues);
      } else if (shard.kind === "apportionment-edge-reciprocity") {
        apportionmentChecks += shard.checks;
        edgeReciprocityTotals.checks += shard.checks;
        edgeReciprocityTotals.reversePairsChecked += shard.reversePairsChecked;
        edgeReciprocityTotals.reciprocalPairsChecked += shard.reciprocalPairsChecked;
        edgeReciprocityTotals.positiveOstcChecked += shard.positiveOstcChecked;
        edgeReciprocityTotals.positiveReverseOstcChecked += shard.positiveReverseOstcChecked;
      } else {
        apportionmentChecks += shard.checks;
        for (const cell of shard.cells ?? []) {
          const prev = formalCells.get(cell.id);
          if (prev) {
            formalCells.set(cell.id, {
              ...prev,
              checks: prev.checks + cell.checks,
              status: prev.status === "failed" || cell.status === "failed" ? "failed" : "passed",
            });
          } else {
            formalCells.set(cell.id, cell);
          }
        }
      }
    }
    assertEdgeReciprocityCounters(edgeReciprocityTotals);
    const expectedFormalCells = CALCULATED_STATES.length * ORACLE_FILING_STATUSES.length * 2;
    assert.equal(
      formalCells.size,
      expectedFormalCells,
      `Expected ${expectedFormalCells} formal residency cells, got ${formalCells.size}`,
    );
    const manifestPath = options.manifestPath === undefined ? DEFAULT_FORMAL_MANIFEST_PATH : options.manifestPath;
    if (manifestPath !== null) {
      const resolvedManifestPath = resolve(manifestPath);
      mkdirSync(dirname(resolvedManifestPath), { recursive: true });
      const sortedCells = [...formalCells.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      writeFileSync(
        resolvedManifestPath,
        `${JSON.stringify({
          schemaVersion: "1.0.0",
          source: "formal_statutory_bigint",
          gitSha,
          generatedAt: new Date().toISOString(), taxYears: [...taxYears], roundingModes: [...modes],
          cells: sortedCells,
        }, null, 2)}\n`,
      );
    }
  } finally {
    rmSync(probeBundlePath, { force: true });
  }
  if (issues.length) throw new Error(`${issues.length} counterexamples\n${issues.slice(0, 90).join("\n")}`);
  assert.ok(federalTaxTableDecreases > 0, "CHANGED finding: the whole-dollar federal deduction decreases no longer reproduce");
  return { arithmeticCases, distinctSchedules: verifiedShapes.size, schedulesChecked, stateProbes, noIncomeTaxCases, apportionmentChecks, authorities, federalTaxTableDecreases };
}

if ("main" in import.meta && import.meta.main === true) {
  const manifestFlagIndex = process.argv.indexOf("--manifest-out");
  const manifestPath = manifestFlagIndex >= 0 ? process.argv[manifestFlagIndex + 1] : DEFAULT_FORMAL_MANIFEST_PATH;
  const report = await verifyStateTax({ manifestPath });
  console.log(`Checked ${report.schedulesChecked} state/year/status schedules and ${report.noIncomeTaxCases} no-income-tax returns`);
  console.log(`Checked ${report.arithmeticCases} exact-rational cases across ${report.distinctSchedules} rate and bracket shapes`);
  console.log(`Checked ${report.stateProbes} state boundary probes and ${report.apportionmentChecks} apportionment/OSTC checks`);
  for (const authority of [...report.authorities].sort()) console.log(`PASS statutory cliff ${authority}`);
  console.log(`KNOWN ${report.federalTaxTableDecreases} ${federalTaxDeductionAuthority}`);
  console.log("RESULT ok");
}
