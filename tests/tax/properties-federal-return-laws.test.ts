import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import {
  FILING_STATUSES,
  TAX_YEARS,
  type TaxReturnInput,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import type { Federal1040Result } from "../../src/tax/results.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";
import { makeRichReturn } from "../helpers/rich-federal-return.js";

const ALL_CELLS = TAX_YEARS.flatMap((taxYear) =>
  FILING_STATUSES.flatMap((filingStatus) => ROUNDING_MODES.map((roundingMode) => ({ taxYear, filingStatus, roundingMode }))),
);

function assertLaw4aAccountingAndCarryforwards(draft: TaxReturnInputDraft): void {
  const parsed = TaxReturnInputSchema.parse(draft);
  const f = calculateReturnWithState(parsed).federal;
  const math = makeLineMath(parsed.roundingMode);

  expect(f.totalIncomeCents).toBe(
    f.wagesCents +
      f.taxableInterestCents +
      f.ordinaryDividendsCents +
      f.taxableIraAndPensionCents +
      f.scheduleD.allowableCapitalGainLossCents +
      f.form4797OrdinaryLossCents +
      f.scheduleCNetProfitCents +
      f.otherIncomeCents +
      f.scheduleEOrdinaryIncomeCents,
  );
  expect(f.totalIncomeCents - f.adjustmentsCents).toBe(f.agiCents);

  const tiBeforeFloor = f.agiCents - f.deductionCents - f.obbbDeductionsCents - f.qbiDeductionCents;
  expect(f.taxableIncomeCents).toBe(Math.max(0, tiBeforeFloor));

  expect(f.foreignTaxCreditCents).toBeGreaterThanOrEqual(0);
  expect(f.foreignTaxCreditCents).toBeLessThanOrEqual(f.incomeTaxCents);
  const regularAfterFtc = f.incomeTaxCents - f.foreignTaxCreditCents;
  const line18Tax = regularAfterFtc + f.amtCents + f.excessAptcRepaymentCents;
  expect(f.netPremiumTaxCreditCents * f.excessAptcRepaymentCents).toBe(0);
  const breaks = f.individualBreaks;
  const saversCents = breaks?.saversCredit?.creditCents ?? 0;
  const adoption = breaks?.adoptionCredit;
  const adoptionNonrefundableCents = adoption?.nonrefundableCreditCents ?? 0;
  const adoptionRefundableCents = adoption?.refundableCreditCents ?? 0;

  const stack = [
    { name: "CDCC", cents: f.childAndDependentCareCreditCents },
    { name: "8863", cents: f.educationNonrefundableCreditCents },
    { name: "Savers", cents: saversCents },
  ];
  let remainingCents = line18Tax;
  for (const step of stack) {
    expect(step.cents, step.name).toBeGreaterThanOrEqual(0);
    expect(step.cents, step.name).toBeLessThanOrEqual(remainingCents);
    remainingCents -= step.cents;
  }
  expect(f.childTaxCreditAndOdcCents).toBeGreaterThanOrEqual(0);
  expect(f.childTaxCreditAndOdcCents).toBeLessThanOrEqual(remainingCents);
  remainingCents -= f.childTaxCreditAndOdcCents;
  expect(adoptionNonrefundableCents).toBeLessThanOrEqual(remainingCents);
  remainingCents -= adoptionNonrefundableCents;

  const netRegularFor8801 = Math.max(
    0,
    regularAfterFtc +
      f.excessAptcRepaymentCents -
      f.childAndDependentCareCreditCents -
      f.educationNonrefundableCreditCents -
      saversCents -
      f.childTaxCreditAndOdcCents -
      adoptionNonrefundableCents,
  );
  expect(f.priorYearAmtCreditUsedCents).toBeGreaterThanOrEqual(0);
  expect(f.priorYearAmtCreditUsedCents).toBeLessThanOrEqual(netRegularFor8801);
  if (f.form6251) {
    expect(f.priorYearAmtCreditUsedCents).toBe(
      Math.min(f.form6251.priorYearAmtCreditAvailableCents, Math.max(0, netRegularFor8801 - f.form6251.tentativeMinimumTaxCents)),
    );
  }
  if (f.amtCents > 0 && f.excessAptcRepaymentCents === 0) expect(f.priorYearAmtCreditUsedCents).toBe(0);

  const federalIncomeTaxAfterCredits = remainingCents - f.priorYearAmtCreditUsedCents;
  expect(federalIncomeTaxAfterCredits).toBeGreaterThanOrEqual(0);
  expect(f.totalTaxCents).toBe(
    federalIncomeTaxAfterCredits +
      f.seTaxCents +
      f.niitCents +
      f.additionalMedicareTaxCents +
      f.earlyDistributionPenaltyCents +
      (f.hsa?.additionalTaxesCents ?? 0),
  );
  expect(f.totalPaymentsCents).toBe(
    f.totalWithheldCents +
      f.estimatedPaymentsCents +
      f.excessSocialSecurityCreditCents +
      f.additionalChildTaxCreditCents +
      f.earnedIncomeCreditCents +
      f.educationRefundableCreditCents +
      f.netPremiumTaxCreditCents +
      adoptionRefundableCents,
  );
  if (f.form2210) {
    const refundableCreditsCents =
      f.additionalChildTaxCreditCents +
      f.earnedIncomeCreditCents +
      f.educationRefundableCreditCents +
      adoptionRefundableCents +
      f.netPremiumTaxCreditCents;
    expect(f.form2210.currentYearTaxCents).toBe(Math.max(0, f.totalTaxCents - refundableCreditsCents));
  }
  if (adoption) {
    const adoptionRefundableCapByYear: Record<number, number> = { 2022: 0, 2023: 0, 2024: 0, 2025: 500_000, 2026: 512_000 };
    const currentCents = adoption.children.reduce((total, child) => total + child.nonrefundableCreditCents, 0);
    const afterPhaseoutCents = adoption.children.reduce((total, child) => total + child.creditAfterPhaseoutCents, 0);
    expect(adoption.carryforwardInCents + currentCents).toBe(
      adoption.nonrefundableCreditCents + adoption.carryforwardOutCents + adoption.lapsedCarryforwardCents,
    );
    expect(adoption.carryforwardsOut.every((b) => parsed.taxYear - b.originYear < 5)).toBe(true);
    expect(adoption.refundableCreditCents).toBe(adoption.children.reduce((total, child) => total + child.refundableCreditCents, 0));
    for (const child of adoption.children) {
      expect(child.refundableCreditCents).toBe(Math.min(child.creditAfterPhaseoutCents, adoptionRefundableCapByYear[parsed.taxYear] ?? 0));
    }
    expect(adoption.refundableCreditCents + currentCents).toBe(afterPhaseoutCents);
  }
  expect(f.earnedIncomeCreditCents).toBeGreaterThanOrEqual(0);
  expect(f.educationRefundableCreditCents).toBeGreaterThanOrEqual(0);
  expect(f.educationRefundableCreditCents).toBeLessThanOrEqual((parsed.form8863?.students.length ?? 0) * 100_000);
  if (parsed.form8863?.underAge24KiddieTaxIneligible) expect(f.educationRefundableCreditCents).toBe(0);
  if (parsed.earnedIncomeCredit && !parsed.earnedIncomeCredit.allRequiredSsnsValidForEmployment) expect(f.earnedIncomeCreditCents).toBe(0);
  expect(f.refundOrOwedCents).toBe(f.totalPaymentsCents - f.totalTaxCents);

  if (f.scheduleD.combinedCapitalGainLossCents < 0) {
    const lossLine2 = -f.scheduleD.allowableCapitalGainLossCents;
    const usedCapLoss = Math.min(lossLine2, Math.max(0, tiBeforeFloor + lossLine2));
    expect(usedCapLoss + f.scheduleD.capitalLossCarryforwardCents).toBe(-f.scheduleD.combinedCapitalGainLossCents);
    expect(f.scheduleD.shortTermCapitalLossCarryforwardCents + f.scheduleD.longTermCapitalLossCarryforwardCents).toBe(
      f.scheduleD.capitalLossCarryforwardCents,
    );
  } else {
    expect(f.scheduleD.capitalLossCarryforwardCents).toBe(0);
  }

  const passiveMiscs = parsed.form1099Miscs.filter((m) => !m.subjectToSeTax);
  const miscRents = math.line(passiveMiscs.reduce((s, m) => s + m.box1RentsCents, 0));
  const miscRoyalties = math.line(passiveMiscs.reduce((s, m) => s + m.box2RoyaltiesCents, 0));
  const rental = math.line(parsed.scheduleEOrdinaryIncomeCents) + miscRents;
  if (rental < 0) {
    const deductiblePassive = -(f.scheduleEOrdinaryIncomeCents - miscRoyalties);
    expect(deductiblePassive).toBeGreaterThanOrEqual(0);
    expect(f.passiveLossDisallowedCents).toBeGreaterThanOrEqual(0);
    expect(deductiblePassive + f.passiveLossDisallowedCents).toBe(-rental);
  } else {
    expect(f.passiveLossDisallowedCents).toBe(0);
  }

  const rawQbi = f.scheduleCNetProfitCents - f.deductibleHalfSeTaxCents;
  const priorQbi = math.line(parsed.priorQbiLossCarryforwardCents);
  expect(f.qbiDeductionCents).toBeGreaterThanOrEqual(0);
  expect(f.qbiLossCarryforwardOutCents).toBeGreaterThanOrEqual(0);
  if (!parsed.qbiIsSstb) {
    expect(f.qbiLossCarryforwardOutCents).toBe(Math.max(0, priorQbi - rawQbi));
  } else if (rawQbi >= 0) {
    expect(f.qbiLossCarryforwardOutCents).toBeGreaterThanOrEqual(Math.max(0, priorQbi - rawQbi));
    expect(f.qbiLossCarryforwardOutCents).toBeLessThanOrEqual(priorQbi);
  } else {
    expect(f.qbiLossCarryforwardOutCents).toBeGreaterThanOrEqual(priorQbi);
    expect(f.qbiLossCarryforwardOutCents).toBeLessThanOrEqual(priorQbi - rawQbi);
  }

  if (f.form8606) {
    const usedBasis = f.form8606.nontaxableConversionCents + f.form8606.nontaxableDistributionCents;
    expect(usedBasis + f.form8606.remainingBasisCarryforwardCents).toBe(f.form8606.totalBasisCents);
    expect(f.form8606.nontaxableConversionCents + f.form8606.taxableConversionCents).toBe(f.form8606.rothConversionCents);
    expect(f.form8606.nontaxableDistributionCents + f.form8606.taxableTraditionalIraDistributionsCents).toBe(
      f.form8606.traditionalIraDistributionsCents,
    );
  }
  if (f.form6251) {
    expect(f.priorYearAmtCreditUsedCents + f.amtCreditCarryforwardOutCents).toBe(f.form6251.priorYearAmtCreditAvailableCents);
  }
  if (math.line(parsed.priorYearAmtCreditCents) > 0) {
    expect(f.form6251).toEqual(expect.objectContaining({ priorYearAmtCreditAvailableCents: expect.any(Number) }));
    expect(f.priorYearAmtCreditUsedCents + f.amtCreditCarryforwardOutCents).toBe(math.line(parsed.priorYearAmtCreditCents));
  }
}

function crossedStatutoryDiscreteCliff(before: Federal1040Result, after: Federal1040Result): boolean {
  if ((before.seNetEarningsCents === 0) !== (after.seNetEarningsCents === 0)) return true;
  if (before.dependentCredits.finding?.code !== after.dependentCredits.finding?.code) return true;
  if ((before.dependentCredits.schedule8812?.lines[11] ?? 0) !== (after.dependentCredits.schedule8812?.lines[11] ?? 0)) return true;
  if (before.form2441?.applicableRatePercent !== after.form2441?.applicableRatePercent) return true;
  if (before.form2441?.earnedIncomeLimitCents !== after.form2441?.earnedIncomeLimitCents) return true;
  if ((before.obbbDeductions?.tipsDeductionCents ?? 0) !== (after.obbbDeductions?.tipsDeductionCents ?? 0)) return true;
  if ((before.obbbDeductions?.overtimeDeductionCents ?? 0) !== (after.obbbDeductions?.overtimeDeductionCents ?? 0)) return true;
  if ((before.obbbDeductions?.autoLoanInterestDeductionCents ?? 0) !== (after.obbbDeductions?.autoLoanInterestDeductionCents ?? 0))
    return true;
  if (before.qbiDeductionCents !== after.qbiDeductionCents) return true;
  if (
    before.excessAptcRepaymentCents !== after.excessAptcRepaymentCents ||
    before.educationNonrefundableCreditCents !== after.educationNonrefundableCreditCents
  )
    return true;
  if (before.roundingMode === "wholeDollar" && (before.taxableIncomeCents < 10_000_000 || after.taxableIncomeCents < 10_000_000))
    return true;
  return false;
}

function maxContinuousMarginalRate(
  parsed: TaxReturnInput,
  before: Federal1040Result,
  after: Federal1040Result,
  kind: "wages" | "interest" | "ltcg" | "scheduleC",
): number {
  const agiMult = before.passiveLossDisallowedCents !== after.passiveLossDisallowedCents ? 1.5 : 1.0;
  let dedMult = 1.0;
  if (before.deductionUsed === "itemized" || after.deductionUsed === "itemized") {
    if ((before.scheduleA?.saltLimitCents ?? 0) !== (after.scheduleA?.saltLimitCents ?? 0)) dedMult += 0.3;
    if ((before.scheduleA?.medicalDeductibleCents ?? 0) !== (after.scheduleA?.medicalDeductibleCents ?? 0)) dedMult += 0.075;
    if (
      (before.scheduleA?.charitableCashDeductibleCents ?? 0) !== (after.scheduleA?.charitableCashDeductibleCents ?? 0) ||
      (before.scheduleA?.charitableNonCashDeductibleCents ?? 0) !== (after.scheduleA?.charitableNonCashDeductibleCents ?? 0)
    ) {
      dedMult += 0.005;
    }
    if (parsed.taxYear >= 2026) dedMult += 2 / 37;
  }
  if ((before.obbbDeductions?.seniorDeductionCents ?? 0) !== (after.obbbDeductions?.seniorDeductionCents ?? 0)) {
    dedMult += parsed.filingStatus === "mfj" ? 0.12 : 0.06;
  }
  const amtActive = before.amtCents > 0 || after.amtCents > 0;
  const ltcgPushUp = kind !== "ltcg" && before.preferentialTaxCents !== after.preferentialTaxCents ? 0.05 : 0;
  const topIncomeRate = (amtActive && parsed.taxYear === 2026 ? 0.42 : 0.37) + ltcgPushUp;
  const niitRate = before.niitCents !== after.niitCents ? 0.038 * agiMult : 0;
  const seRate = before.seTaxCents !== after.seTaxCents ? 0.1413 : 0;
  const addlMedRate = before.additionalMedicareTaxCents !== after.additionalMedicareTaxCents ? 0.009 : 0;
  return topIncomeRate * agiMult * dedMult + niitRate + seRate + addlMedRate;
}

function perturbIncome(parsed: TaxReturnInput, kind: "wages" | "interest" | "ltcg" | "scheduleC", delta: number): TaxReturnInputDraft {
  if (kind === "wages") {
    return {
      ...parsed,
      w2s: parsed.w2s.map((w, i) =>
        i === 0
          ? {
              ...w,
              box1WagesCents: w.box1WagesCents + delta,
              box5MedicareWagesCents: (w.box5MedicareWagesCents ?? w.box1WagesCents) + delta,
            }
          : w,
      ),
    };
  }
  if (kind === "interest") {
    return {
      ...parsed,
      form1099Ints: parsed.form1099Ints.map((f, i) => (i === 0 ? { ...f, box1InterestCents: f.box1InterestCents + delta } : f)),
    };
  }
  if (kind === "ltcg") return { ...parsed, k1LongTermCapitalGainCents: parsed.k1LongTermCapitalGainCents + delta };
  return { ...parsed, scheduleCNetProfitCents: parsed.scheduleCNetProfitCents + delta };
}

describe("End-to-End Federal Return Laws on calculateReturnWithState", () => {
  it("Law 4a: accounting, credit-stack ordering, and carryforward conservation across all 20 year/status pairs and both rounding modes", () => {
    for (let idx = 0; idx < ALL_CELLS.length; idx++) {
      const { taxYear, filingStatus, roundingMode } = ALL_CELLS[idx]!;
      runProperty({
        name: `Law 4a ${taxYear} ${filingStatus} ${roundingMode}`,
        runs: 14,
        baseSeed: 0x4a00_0000 + idx * 97,
        generate: (rng) =>
          makeRichReturn(rng, taxYear, filingStatus, roundingMode, {
            highIncome: rng.bool(0.3),
            individualBreaks: true,
            modestIncome: rng.bool(0.5),
          }),
        check: assertLaw4aAccountingAndCarryforwards,
      });
    }
  });

  it("Law 4d: every wholeDollar federal output line, credit and carryforward is a whole-dollar cent amount", () => {
    const wholeCells = ALL_CELLS.filter((cell) => cell.roundingMode === "wholeDollar");
    for (let idx = 0; idx < wholeCells.length; idx++) {
      const { taxYear, filingStatus, roundingMode } = wholeCells[idx]!;
      runProperty({
        name: `Law 4d ${taxYear} ${filingStatus} whole-dollar integrality`,
        runs: 24,
        baseSeed: 0x4d00_0000 + idx * 211,
        generate: (rng) =>
          makeRichReturn(rng, taxYear, filingStatus, roundingMode, {
            highIncome: rng.bool(0.2),
            individualBreaks: true,
            modestIncome: rng.bool(0.5),
          }),
        check: (draft) => {
          const f = calculateReturnWithState(TaxReturnInputSchema.parse(draft)).federal;
          const breaks = f.individualBreaks;
          const adoption = breaks?.adoptionCredit;
          const lines: Record<string, number> = {
            totalIncome: f.totalIncomeCents,
            adjustments: f.adjustmentsCents,
            agi: f.agiCents,
            taxableIncome: f.taxableIncomeCents,
            incomeTax: f.incomeTaxCents,
            amt: f.amtCents,
            foreignTaxCredit: f.foreignTaxCreditCents,
            childAndDependentCare: f.childAndDependentCareCreditCents,
            educationNonrefundable: f.educationNonrefundableCreditCents,
            educationRefundable: f.educationRefundableCreditCents,
            netPremiumTaxCredit: f.netPremiumTaxCreditCents,
            excessAptcRepayment: f.excessAptcRepaymentCents,
            earnedIncomeCredit: f.earnedIncomeCreditCents,
            childTaxCreditAndOdc: f.childTaxCreditAndOdcCents,
            additionalChildTaxCredit: f.additionalChildTaxCreditCents,
            priorYearAmtCreditUsed: f.priorYearAmtCreditUsedCents,
            totalTax: f.totalTaxCents,
            totalPayments: f.totalPaymentsCents,
            refundOrOwed: f.refundOrOwedCents,
            amtCreditCarryforwardOut: f.amtCreditCarryforwardOutCents,
            foreignCarryforwardOut: f.foreignTaxCreditCarryforwardOutCents,
            capitalLossCarryforward: f.scheduleD.capitalLossCarryforwardCents,
            qbiLossCarryforwardOut: f.qbiLossCarryforwardOutCents,
            educatorDeduction: breaks?.educatorExpenses?.deductionCents ?? 0,
            studentLoanDeduction: breaks?.studentLoanInterest?.deductionCents ?? 0,
            saversCredit: breaks?.saversCredit?.creditCents ?? 0,
            adoptionRefundable: adoption?.refundableCreditCents ?? 0,
            adoptionNonrefundable: adoption?.nonrefundableCreditCents ?? 0,
            adoptionCarryforwardOut: adoption?.carryforwardOutCents ?? 0,
            adoptionLapsed: adoption?.lapsedCarryforwardCents ?? 0,
            ...Object.fromEntries((adoption?.carryforwardsOut ?? []).map((b) => [`adoptionBucket${b.originYear}`, b.amountCents])),
            ...Object.fromEntries((f.form8863?.students ?? []).map((st) => [`student-${st.id}`, st.qualifiedExpensesCents])),
          };
          for (const [name, cents] of Object.entries(lines)) {
            expect(Math.abs(cents) % 100, `${name}=${cents}`).toBe(0);
          }
        },
      });
    }
  });

  it("Law 4b: income perturbation stays within statutory marginal-rate bounds outside enumerated cliffs, and reproduces 2022 MFS whole-dollar QDCG witness", () => {
    const kinds: readonly ("wages" | "interest" | "ltcg" | "scheduleC")[] = ["wages", "interest", "ltcg", "scheduleC"];
    let checkedNonCliff = 0;
    for (let idx = 0; idx < ALL_CELLS.length; idx++) {
      const { taxYear, filingStatus, roundingMode } = ALL_CELLS[idx]!;
      runProperty({
        name: `Law 4b income envelope ${taxYear} ${filingStatus} ${roundingMode}`,
        runs: 4,
        baseSeed: 0x4b10_0000 + idx * 131,
        generate: (rng) => ({
          draft: makeRichReturn(rng, taxYear, filingStatus, roundingMode, { smoothOnly: rng.bool(0.5), highIncome: rng.bool(0.25) }),
          delta: roundingMode === "wholeDollar" ? rng.int(1, 30) * 100 : rng.int(10_000, 300_000),
        }),
        check: ({ draft, delta }) => {
          const parsed = TaxReturnInputSchema.parse(draft);
          const before = calculateReturnWithState(parsed).federal;
          for (const kind of kinds) {
            const after = calculateReturnWithState(perturbIncome(parsed, kind, delta)).federal;
            if (crossedStatutoryDiscreteCliff(before, after)) continue;
            checkedNonCliff++;
            const deltaTax = after.totalTaxCents - before.totalTaxCents;
            const minAllowed = roundingMode === "wholeDollar" ? -200 : 0;
            const maxAllowed =
              Math.ceil(delta * maxContinuousMarginalRate(parsed, before, after, kind)) + (roundingMode === "wholeDollar" ? 600 : 8);
            expect(deltaTax).toBeGreaterThanOrEqual(minAllowed);
            expect(deltaTax).toBeLessThanOrEqual(maxAllowed);
          }
        },
      });
    }
    expect(checkedNonCliff).toBeGreaterThan(200);

    const base2022Mfs: TaxReturnInputDraft = {
      taxYear: 2022,
      filingStatus: "mfs",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [
        { id: "w-qdcg", owner: "primary", employer: "Employer", box1WagesCents: 25_860_000 + 1_295_000 - 400, box2FedWithheldCents: 0 },
      ],
      form1099Divs: [{ id: "d-qdcg", payer: "Broker", box1aOrdinaryDividendsCents: 400, box1bQualifiedDividendsCents: 400 }],
    };
    const witnessBefore = calculateReturnWithState(base2022Mfs).federal;
    const witnessAfter = calculateReturnWithState({
      ...base2022Mfs,
      w2s: [{ ...base2022Mfs.w2s![0]!, box1WagesCents: base2022Mfs.w2s![0]!.box1WagesCents + 100 }],
    }).federal;
    expect(witnessBefore.taxableIncomeCents).toBe(25_860_000);
    expect(witnessAfter.taxableIncomeCents).toBe(25_860_100);
    expect(witnessAfter.incomeTaxCents - witnessBefore.incomeTaxCents).toBe(-100);
  });

  it("Law 4b: payment perturbations leave totalTax invariant, shift refundOrOwed by +delta, and never worsen Form 2210 safe harbor", () => {
    for (let idx = 0; idx < ALL_CELLS.length; idx++) {
      const { taxYear, filingStatus, roundingMode } = ALL_CELLS[idx]!;
      runProperty({
        name: `Law 4b payment invariance ${taxYear} ${filingStatus} ${roundingMode}`,
        runs: 4,
        baseSeed: 0x4b20_0000 + idx * 149,
        generate: (rng) => ({
          draft: makeRichReturn(rng, taxYear, filingStatus, roundingMode, { forceForm2210: true }),
          delta: roundingMode === "wholeDollar" ? rng.int(1, 500) * 100 : rng.int(1, 250_000),
        }),
        check: ({ draft, delta }) => {
          const parsed = TaxReturnInputSchema.parse(draft);
          const before = calculateReturnWithState(parsed).federal;
          const withMoreWh = calculateReturnWithState({
            ...parsed,
            w2s: parsed.w2s.map((w, i) => (i === 0 ? { ...w, box2FedWithheldCents: w.box2FedWithheldCents + delta } : w)),
          }).federal;
          expect(withMoreWh.totalTaxCents).toBe(before.totalTaxCents);
          expect(withMoreWh.refundOrOwedCents - before.refundOrOwedCents).toBe(delta);
          if (before.form2210!.safeHarborMet) expect(withMoreWh.form2210!.safeHarborMet).toBe(true);
          expect(withMoreWh.form2210!.shortfallCents).toBeLessThanOrEqual(before.form2210!.shortfallCents);

          const estDraft: TaxReturnInputDraft = parsed.form2210?.quarterlyEstimatedPaymentsCents
            ? {
                ...parsed,
                form2210: {
                  ...parsed.form2210,
                  quarterlyEstimatedPaymentsCents: [
                    parsed.form2210.quarterlyEstimatedPaymentsCents[0] + delta,
                    parsed.form2210.quarterlyEstimatedPaymentsCents[1],
                    parsed.form2210.quarterlyEstimatedPaymentsCents[2],
                    parsed.form2210.quarterlyEstimatedPaymentsCents[3],
                  ],
                },
              }
            : { ...parsed, fedEstimatedPaymentsCents: parsed.fedEstimatedPaymentsCents + delta };
          const withMoreEst = calculateReturnWithState(estDraft).federal;
          expect(withMoreEst.totalTaxCents).toBe(before.totalTaxCents);
          expect(withMoreEst.refundOrOwedCents - before.refundOrOwedCents).toBe(delta);
          if (before.form2210!.safeHarborMet) expect(withMoreEst.form2210!.safeHarborMet).toBe(true);
          expect(withMoreEst.form2210!.shortfallCents).toBeLessThanOrEqual(before.form2210!.shortfallCents);
        },
      });
    }
  });

  it("Law 4c: 2026 section 68, QBI, OBBB non-itemizer charity, and standard-vs-itemized selection across all 20 year/status pairs and both modes", () => {
    for (let idx = 0; idx < ALL_CELLS.length; idx++) {
      const { taxYear, filingStatus, roundingMode } = ALL_CELLS[idx]!;
      runProperty({
        name: `Law 4c deduction selection ${taxYear} ${filingStatus} ${roundingMode}`,
        runs: taxYear === 2026 ? 12 : 4,
        baseSeed: 0x4c00_0000 + idx * 173,
        generate: (rng) => makeRichReturn(rng, taxYear, filingStatus, roundingMode, { highIncome: taxYear === 2026 || rng.bool(0.4) }),
        check: (draft) => {
          const parsed = TaxReturnInputSchema.parse(draft);
          const f = calculateReturnWithState(parsed).federal;
          const stdOnly = calculateReturnWithState({
            ...parsed,
            itemizedDeductionsCents: 0,
            scheduleA: undefined,
            spouseItemizes: false,
          }).federal;
          const stdEffective = stdOnly.deductionCents + (stdOnly.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0);
          const mfsForced = parsed.filingStatus === "mfs" && Boolean(parsed.spouseItemizes);

          expect(stdOnly.deductionUsed).toBe("standard");
          if (f.scheduleA) {
            if (taxYear < 2026) expect(f.scheduleA.section68ReductionCents).toBe(0);
            expect(f.scheduleA.section68ReductionCents).toBeGreaterThanOrEqual(0);
            expect(f.scheduleA.itemizedDeductionsCents).toBe(
              f.scheduleA.itemizedBeforeSection68Cents - f.scheduleA.section68ReductionCents,
            );
          }

          if (mfsForced) {
            expect(f.deductionUsed).toBe("itemized");
            const enteredItemizing =
              (parsed.itemizedDeductionsCents ?? 0) > 0 ||
              (f.scheduleA?.itemizedBeforeSection68Cents ?? 0) > 0 ||
              (parsed.qualifiedDisasterLossCents ?? 0) > 0;
            if (enteredItemizing) expect(f.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0).toBe(0);
            else
              expect(f.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0).toBe(
                stdOnly.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0,
              );
          } else {
            expect(f.taxableIncomeCents).toBeLessThanOrEqual(stdOnly.taxableIncomeCents);
            if (f.deductionUsed === "itemized") {
              expect(f.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0).toBe(0);
              expect(f.deductionCents).toBeGreaterThan(stdEffective);
              if (f.scheduleA) expect(f.deductionCents).toBe(f.scheduleA.itemizedDeductionsCents);
            } else {
              expect(f.deductionCents).toBe(stdOnly.deductionCents);
              expect(f.taxableIncomeCents).toBe(stdOnly.taxableIncomeCents);
              expect(f.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0).toBe(
                stdOnly.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0,
              );
              if (f.scheduleA) expect(f.scheduleA.itemizedDeductionsCents).toBeLessThanOrEqual(stdEffective);
            }
          }
        },
      });
    }

    const std2026 = taxParamsFor(2026, "single").federal.standardDeductionCents;
    const charityTieBreak = calculateReturnWithState({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w-1", owner: "primary", employer: "E", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      itemizedDeductionsCents: std2026 + 50_000,
      obbbDeductions: { nonItemizerCharitableCashCents: 100_000 },
    }).federal;
    expect(charityTieBreak.deductionUsed).toBe("standard");
    expect(charityTieBreak.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(100_000);

    const mfsForcedReturn = calculateReturnWithState({
      taxYear: 2026,
      filingStatus: "mfs",
      roundingMode: "cents",
      state: "none",
      spouseItemizes: true,
      w2s: [{ id: "w-2", owner: "primary", employer: "E", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      itemizedDeductionsCents: 100_000,
      obbbDeductions: { nonItemizerCharitableCashCents: 100_000 },
    }).federal;
    expect(mfsForcedReturn.deductionUsed).toBe("itemized");
    expect(mfsForcedReturn.deductionCents).toBe(100_000);
    expect(mfsForcedReturn.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(0);
  });
});
