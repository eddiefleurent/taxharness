import { calculateEducatorExpenses, calculateStudentLoanInterest } from "../../src/tax/core/individual-adjustments.ts";
import {
  allocateProportionally,
  allocateProportionallyExact,
  roundRationalHalfUpToCents,
  roundRationalToWholeDollarsCents,
  roundToWholeDollarsCents,
  sumSafeCents,
} from "../../src/tax/core/money.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { schedule8812Exclusions, schedule8812UncollectedFicaAndRrtaCents } from "../../src/tax/dependent-credits-special.ts";
import { calculateForm4952, investmentCapitalGains } from "../../src/tax/form-4952.ts";
import { calculateForm8396CurrentYear, finalizeForm8396Credit } from "../../src/tax/form-8396.ts";
import { calculateScheduleR } from "../../src/tax/schedule-r.ts";
import { expectEq } from "./bun_sync_runner_core_checks_helpers.js";

export function runCoreCreditChecks(input, { math, p2025s, p2025mfj, p2025mfs, p2025qss }) {
  // core/params.ts (QSS overrides)
  if ((input.worksheets?.dependent?.length ?? 0) > 0) {
    expectEq(p2025qss.federal.dependentCreditsPhaseoutThresholdCents, 20_000_000, "params QSS dependentCreditsPhaseoutThreshold");
    expectEq(p2025qss.federal.directForeignTaxCreditCapCents, 30_000, "params QSS directForeignTaxCreditCap");

    // dependent-credits-special.ts
    const exNone = schedule8812Exclusions({ dependents: [] }, math, 0);
    expectEq(exNone.hasStructuredInputs, false, "sch8812Excl none");
    expectEq(schedule8812Exclusions({ dependents: [], puertoRicoExcludedIncomeCents: 0 }, math, 0).hasStructuredInputs, true, "sch8812Excl PR");
    expectEq(schedule8812Exclusions({ dependents: [], form2555ExclusionCents: 0 }, math, 0).hasStructuredInputs, true, "sch8812Excl 2555");
    expectEq(schedule8812Exclusions({ dependents: [], form4563ExclusionCents: 0 }, math, 0).hasStructuredInputs, true, "sch8812Excl 4563");
    const exAddBack = schedule8812Exclusions({ dependents: [], form2555ExclusionCents: 100 }, math, 1);
    expectEq(exAddBack.line2bCents, 100, "sch8812Excl max(100, 1)");
    expectEq(schedule8812Exclusions({ dependents: [] }, math, 1).hasStructuredInputs, true, "sch8812Excl addBack=1");
    const exTerr1 = schedule8812Exclusions({ dependents: [] }, math, 0, 1);
    expectEq(exTerr1.hasStructuredInputs, true, "sch8812Excl territory=1");
    expectEq(exTerr1.line2aCents, 0, "sch8812Excl territory=1 line2a");
    expectEq(exTerr1.line2cCents, 0, "sch8812Excl territory=1 line2c");
    expectEq(exTerr1.line2dCents, 1, "sch8812Excl territory=1 line2d");
    const exTerr2c = schedule8812Exclusions({ dependents: [], form4563ExclusionCents: 1 }, math, 0, 50);
    expectEq(exTerr2c.line2aCents, 0, "sch8812Excl territory->2c line2a");
    expectEq(exTerr2c.line2cCents, 1, "sch8812Excl territory->2c line2c");
    expectEq(exTerr2c.line2dCents, 50, "sch8812Excl territory->2c line2d");
    const exTerrBoth = schedule8812Exclusions({ dependents: [], puertoRicoExcludedIncomeCents: 1, form4563ExclusionCents: 10 }, math, 0, 50);
    expectEq(exTerrBoth.line2aCents, 1, "sch8812Excl territory both line2a");
    expectEq(exTerrBoth.line2cCents, 10, "sch8812Excl territory both line2c");
    expectEq(exTerrBoth.line2dCents, 50, "sch8812Excl territory both line2d");
    const exTerrLower = schedule8812Exclusions({ dependents: [], puertoRicoExcludedIncomeCents: 100 }, math, 0, 50);
    expectEq(exTerrLower.line2aCents, 100, "sch8812Excl territory<raw line2a");
    expectEq(exTerrLower.line2cCents, 0, "sch8812Excl territory<raw line2c");
    expectEq(exTerrLower.line2dCents, 100, "sch8812Excl territory<raw line2d");
    const exTerr2555 = schedule8812Exclusions({ dependents: [], puertoRicoExcludedIncomeCents: 30, form4563ExclusionCents: 20 }, math, 7, 50);
    expectEq(exTerr2555.line2dCents, 57, "sch8812Excl territory + 2555 line2d");
    expectEq(schedule8812UncollectedFicaAndRrtaCents([], math).rrtaTier1TaxCents, 0, "sch8812Uncollected empty");
  }

  // core/money.ts
  if ((input.tapers?.length ?? 0) > 0) {
    expectEq(sumSafeCents([]), 0, "money sumSafeCents empty");
    expectEq(roundRationalHalfUpToCents(-3n, 2n), -2, "money roundHalfUp negative");
    expectEq(roundRationalHalfUpToCents(1n, 10n), 0, "money roundHalfUp +0");
    expectEq(roundRationalHalfUpToCents(-1n, 10n), 0, "money roundHalfUp -0");
    expectEq(roundRationalToWholeDollarsCents(-150n, 1n), -200, "money roundWholeDollars negative");
    expectEq(roundRationalToWholeDollarsCents(10n, 1n), 0, "money roundWholeDollars +0");
    expectEq(roundRationalToWholeDollarsCents(-10n, 1n), 0, "money roundWholeDollars -0");
    expectEq(roundToWholeDollarsCents(50), 100, "money roundToWholeDollarsCents 50");
    expectEq(Object.is(roundRationalHalfUpToCents(-1n, 10n), 0), true, "money safeCentsFromBigInt 0n negative is +0");
    expectEq(JSON.stringify(allocateProportionally(0, [10, 20], roundRationalHalfUpToCents)), "[0,0]", "money allocProp total=0");
    expectEq(JSON.stringify(allocateProportionally(1, [0, 0], roundRationalHalfUpToCents)), "[0,0]", "money allocProp weight=0");
    expectEq(JSON.stringify(allocateProportionally(1, [1, 0], roundRationalHalfUpToCents)), "[1,0]", "money allocProp 1 into [1,0]");
    expectEq(JSON.stringify(allocateProportionally(100, [1, 1], roundRationalHalfUpToCents)), "[1,1]", "money allocProp capped by weight");
    expectEq(JSON.stringify(allocateProportionally(2, [2, 2], roundRationalHalfUpToCents)), "[1,1]", "money allocProp 2 into [2,2] kills cumWeight=1");
    expectEq(JSON.stringify(allocateProportionally(5, [10, 0, 10], roundRationalHalfUpToCents)), "[3,0,2]", "money allocProp zero middle weight");
    expectEq(JSON.stringify(allocateProportionallyExact(10, [5, 5], roundRationalHalfUpToCents)), "[5,5]", "money allocPropExact rem=0");
    expectEq(JSON.stringify(allocateProportionallyExact(10, [1, 1], roundRationalToWholeDollarsCents)), "[0,10]", "money allocPropExact rem!=0 last index");
    expectEq(JSON.stringify(allocateProportionallyExact(10, [1, 0], roundRationalToWholeDollarsCents)), "[10,0]", "money allocPropExact rem!=0 skips trailing 0 weight");
    expectEq(JSON.stringify(allocateProportionallyExact(1, [1, 0], roundRationalToWholeDollarsCents)), "[1,0]", "money allocPropExact 1-cent weight at index 0");
  }

  // core/individual-adjustments.ts, form-8396.ts, schedule-r.ts
  if ((input.extraForms?.creditWaterfall?.length ?? 0) > 0) {
    // individual-adjustments.ts
    const edSingle = calculateEducatorExpenses(
      { primaryEligibleEducator: true, primaryExpensesCents: 100_000, spouseEligibleEducator: true, spouseExpensesCents: 100_000 },
      p2025s,
      math,
    );
    expectEq(edSingle.primaryDeductionCents, 30_000, "educator single capped");
    expectEq(edSingle.spouseDeductionCents, 0, "educator single ignores spouse");
    const edInelig = calculateEducatorExpenses(
      { primaryEligibleEducator: false, primaryExpensesCents: 10_000, spouseEligibleEducator: true, spouseExpensesCents: 10_000 },
      p2025mfj,
      math,
    );
    expectEq(edInelig.primaryDeductionCents, 0, "educator primary ineligible");
    expectEq(edInelig.spouseDeductionCents, 10_000, "educator mfj spouse");
    const sliMfs = calculateStudentLoanInterest({ interestPaidCents: 100_000, disqualified: false }, p2025mfs, 5_000_000, math);
    expectEq(sliMfs.disallowedReason, "married_filing_separately", "sli mfs");
    expectEq(sliMfs.phaseoutStartCents, 0, "sli mfs start=0");
    expectEq(sliMfs.phaseoutEndCents, 0, "sli mfs end=0");
    expectEq(sliMfs.phaseoutReductionCents, 0, "sli mfs red=0");
    expectEq(sliMfs.deductionCents, 0, "sli mfs ded=0");
    const sliDisq = calculateStudentLoanInterest({ interestPaidCents: 100_000, disqualified: true }, p2025s, 5_000_000, math);
    expectEq(sliDisq.disallowedReason, "disqualified", "sli disqualified");
    expectEq(sliDisq.phaseoutReductionCents, 0, "sli disq red=0");
    expectEq(sliDisq.deductionCents, 0, "sli disq ded=0");
    const sliFull = calculateStudentLoanInterest({ interestPaidCents: 500_000, disqualified: false }, p2025s, 20_000_000, math);
    expectEq(sliFull.deductionCents, 0, "sli phased out to 0");
    expectEq(sliFull.phaseoutReductionCents, 250_000, "sli capped at 2500");

    // form-8396.ts
    const f8396Zero = calculateForm8396CurrentYear({ mortgageInterestPaidCents: 0, certificateCreditRatePercent: 20, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math);
    expectEq(f8396Zero.rawCurrentYearCreditCents, 0, "f8396 zero interest");
    expectEq(f8396Zero.highRateCapApplied, false, "f8396 rate=20 not high-rate");
    const f8396Rate0 = calculateForm8396CurrentYear({ mortgageInterestPaidCents: 100_000, certificateCreditRatePercent: 0, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math);
    expectEq(f8396Rate0.rawCurrentYearCreditCents, 0, "f8396 zero rate");
    const f8396High = calculateForm8396CurrentYear({ mortgageInterestPaidCents: 2_000_000, certificateCreditRatePercent: 21, ownershipSharePercent: 50, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math);
    expectEq(f8396High.highRateCapApplied, true, "f8396 rate=21 high-rate");
    expectEq(f8396High.highRateCapCents, 100_000, "f8396 50% ownership share cap");
    expectEq(f8396High.currentYearCreditCents, 100_000, "f8396 capped at highRateCap");
    const f8396One = calculateForm8396CurrentYear({ mortgageInterestPaidCents: 10, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math);
    expectEq(f8396One.rawCurrentYearCreditCents, 1, "f8396 1-cent raw");
    expectEq(calculateForm8396CurrentYear({ mortgageInterestPaidCents: 1, certificateCreditRatePercent: 50, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math).rawCurrentYearCreditCents, 1, "f8396 1-cent interest");
    expectEq(calculateForm8396CurrentYear({ mortgageInterestPaidCents: 1000, certificateCreditRatePercent: 1, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, p2025s, math).rawCurrentYearCreditCents, 10, "f8396 1% rate");
    expectEq(finalizeForm8396Credit(undefined, f8396One, 100, math), undefined, "f8396 finalize undef input");
    expectEq(finalizeForm8396Credit({ mortgageInterestPaidCents: 10, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, undefined, 100, math), undefined, "f8396 finalize undef currentYear");
    const f8396LadderInput = { mortgageInterestPaidCents: 1_000_000, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 50_000, carryforwardFromTwoYearsAgoCents: 40_000, carryforwardFromOneYearAgoCents: 30_000 };
    const f8396Cur = calculateForm8396CurrentYear(f8396LadderInput, p2025s, math);
    const f8396Fin = finalizeForm8396Credit(f8396LadderInput, f8396Cur, 120_000, math);
    expectEq(f8396Fin.result.expiredCarryforwardCents, 30_000, "f8396 ladder expired");
    expectEq(f8396Fin.result.carryforwardOutCents, 70_000, "f8396 ladder carryOut");
    expectEq(f8396Fin.warnings.length, 2, "f8396 ladder 2 warnings");
    const f8396TwoYr = finalizeForm8396Credit({ mortgageInterestPaidCents: 0, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 200, carryforwardFromOneYearAgoCents: 0 }, f8396Rate0, 100, math);
    expectEq(f8396TwoYr.result.carryforwardOutFromTwoYearsAgoCents, 100, "f8396 usedFromTwoYearsAgo min");
    const f8396OneCarry = finalizeForm8396Credit({ mortgageInterestPaidCents: 10, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 1, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, f8396One, 0, math);
    expectEq(f8396OneCarry.warnings.length, 2, "f8396 1-cent carry and expired warnings");
    const f8396AllUsed = finalizeForm8396Credit({ mortgageInterestPaidCents: 10, certificateCreditRatePercent: 10, carryforwardFromThreeYearsAgoCents: 0, carryforwardFromTwoYearsAgoCents: 0, carryforwardFromOneYearAgoCents: 0 }, f8396One, 10, math);
    expectEq(f8396AllUsed.warnings.length, 0, "f8396 no warnings when fully used");

    // schedule-r.ts
    const schRBoth = calculateScheduleR(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", primaryAge: 65, spouseAge: 65, scheduleR: { primaryDisabled: false, spouseDisabled: false } }),
      p2025mfj,
      math,
      { agiCents: 500_000, nontaxableSocialSecurityCents: 0, taxLimitCents: 500_000 },
    );
    expectEq(schRBoth.statutoryInitialCents, 750_000, "schR both 65 statutory");
    expectEq(schRBoth.initialAmountCents, 750_000, "schR both 65 initial");
    expectEq(schRBoth.reductionCents, 0, "schR agi below limit");
    const schRDisabled = calculateScheduleR(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        primaryAge: 40,
        scheduleR: { primaryDisabled: true, nontaxablePensionAndDisabilityCents: 0 },
        form1099Rs: [{ id: "d1", payer: "P", owner: "primary", box1GrossDistributionCents: 100_000, box2aTaxableAmountCents: 100_000, disabilityBeforeMinimumRetirementAge: true }],
      }),
      p2025s,
      math,
      { agiCents: 5_000_000, nontaxableSocialSecurityCents: 0, taxLimitCents: -100 },
    );
    expectEq(schRDisabled.initialAmountCents, 100_000, "schR disabled cap");
    expectEq(schRDisabled.creditBaseCents, 0, "schR creditBase clamped at 0");
    expectEq(schRDisabled.creditCents, 0, "schR creditCents clamped at 0");
    expectEq(schRDisabled.taxLimitCents, 0, "schR negative taxLimit clamped at 0");
    const schRNoAge = calculateScheduleR(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", scheduleR: { primaryDisabled: false } }),
      p2025s,
      math,
      { agiCents: 0, nontaxableSocialSecurityCents: 0, taxLimitCents: 100_000 },
    );
    const schRZeroLimit = calculateScheduleR(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", primaryAge: 65, spouseAge: 65, scheduleR: { primaryDisabled: false, spouseDisabled: false } }),
      p2025mfj,
      math,
      { agiCents: 500_000, nontaxableSocialSecurityCents: 0, taxLimitCents: 0 },
    );
    expectEq(schRZeroLimit.creditCents, 0, "schR zero taxLimit clamps credit to 0");
    expectEq(schRNoAge, undefined, "schR undef age not qualifying");
  }

  // form-4952.ts
  if ((input.extraForms?.form8960?.length ?? 0) > 0) {
    const empty4952 = calculateForm4952(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents" }),
      { taxableInterestCents: 0, ordinaryDividendsCents: 0, qualifiedDividendsCents: 0, combinedCapitalGainLossCents: 0, netLongTermGainLossCents: 0 },
      math,
    );
    expectEq(empty4952.hasInput, false, "f4952 empty");
    expectEq(empty4952.electedPreferentialCents, 0, "f4952 empty elecPref");
    expectEq(empty4952.electedCapitalGainCents, 0, "f4952 empty elecCapGain");
    expectEq(empty4952.deductibleCents, 0, "f4952 empty ded");

    const topOnly = calculateForm4952(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        investmentInterestExpenseCents: 1,
        priorYearInvestmentInterestCarryforwardCents: 0,
        electQualifiedDividendsAndLtcgCents: 0,
      }),
      { taxableInterestCents: 100, ordinaryDividendsCents: 100, qualifiedDividendsCents: 50, combinedCapitalGainLossCents: 200, netLongTermGainLossCents: 100 },
      math,
    );
    expectEq(topOnly.hasInput, true, "f4952 topExpense=1");
    expectEq(topOnly.deductibleCents, 1, "f4952 topExpense=1 ded");
    expectEq(topOnly.result.grossInvestmentIncomeCents, 250, "f4952 nonPref cap gain = 100");
    expectEq(topOnly.result.priorYearCarryforwardCents, 0, "f4952 priorCarry=0");
    expectEq(topOnly.result.investmentExpensesCents, 0, "f4952 invExp=0");
    expectEq(topOnly.electedPreferentialCents, 0, "f4952 no schInterest election=0");

    const topCarryOnly = calculateForm4952(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", priorYearInvestmentInterestCarryforwardCents: 1 }),
      { taxableInterestCents: -100, ordinaryDividendsCents: 0, qualifiedDividendsCents: 0, combinedCapitalGainLossCents: -50, netLongTermGainLossCents: 100 },
      math,
    );
    expectEq(topCarryOnly.hasInput, true, "f4952 topCarry=1");
    expectEq(topCarryOnly.result.grossInvestmentIncomeCents, 0, "f4952 gross clamped at 0");
    expectEq(topCarryOnly.result.netInvestmentIncomeCents, 0, "f4952 nii clamped at 0");

    const ltNegCombined = calculateForm4952(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", electQualifiedDividendsAndLtcgCents: 100 }),
      { taxableInterestCents: 0, ordinaryDividendsCents: 0, qualifiedDividendsCents: 0, combinedCapitalGainLossCents: -50, netLongTermGainLossCents: 100 },
      math,
    );
    expectEq(ltNegCombined.electedCapitalGainCents, 0, "f4952 lt>0 combined<0 electedCapGain=0");

    const topElecOnly = calculateForm4952(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", electQualifiedDividendsAndLtcgCents: 1 }),
      { taxableInterestCents: 0, ordinaryDividendsCents: 10, qualifiedDividendsCents: 10, combinedCapitalGainLossCents: 1, netLongTermGainLossCents: 1 },
      math,
    );
    expectEq(topElecOnly.hasInput, true, "f4952 topElection=1");
    expectEq(topElecOnly.electedCapitalGainCents, 1, "f4952 electedCapGain=1");

    const capGainMin = calculateForm4952(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", electQualifiedDividendsAndLtcgCents: 500 }),
      { taxableInterestCents: 0, ordinaryDividendsCents: 100, qualifiedDividendsCents: 100, combinedCapitalGainLossCents: 50, netLongTermGainLossCents: 200 },
      math,
    );
    expectEq(capGainMin.electedCapitalGainCents, 50, "f4952 min(lt, combined) & min(elec, eligCapGain)");

    const invCapHome = investmentCapitalGains({
      taxableInterestCents: 0,
      ordinaryDividendsCents: 0,
      qualifiedDividendsCents: 0,
      combinedCapitalGainLossCents: 1_000,
      netLongTermGainLossCents: 800,
      scheduleD: {},
      involuntaryConversion: { propertyType: "other", recognizedGainCents: 100, recognizedLongTermGainCents: 100 },
    });
    expectEq(invCapHome.investmentCombinedCents, 1_000, "f4952 scheduleD undef homeSale & non-residence invConv");
    const invCapNoSchD = investmentCapitalGains({
      taxableInterestCents: 0,
      ordinaryDividendsCents: 0,
      qualifiedDividendsCents: 0,
      combinedCapitalGainLossCents: 1_000,
      netLongTermGainLossCents: 800,
      involuntaryConversion: { propertyType: "principal_residence", recognizedGainCents: 200, recognizedLongTermGainCents: 150 },
    });
    expectEq(invCapNoSchD.investmentCombinedCents, 800, "f4952 residence invConv subtracted");
    expectEq(invCapNoSchD.investmentNetLongTermCents, 650, "f4952 residence lt subtracted");
  }
}
