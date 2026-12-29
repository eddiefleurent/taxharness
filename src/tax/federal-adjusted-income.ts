import { evaluateForm461ForAdjustedIncome, evaluateForm982ForAdjustedIncome } from "./business-investor-breaks.js";
import { calculateHsaDeduction, form1099SaWarnings } from "./core/form-8889.js";
import { calculateSocialSecurityBenefits, type EngineWarningCode } from "./core/index.js";
import {
  calculateEducatorExpenses,
  calculateStudentLoanInterest,
  reconciledAdoptionExclusionCents,
  socialSecurityExclusionAddBackCents,
  studentLoanExclusionAddBackCents,
} from "./core/individual-adjustments.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import {
  form8606SameYearBasisWarnings,
  mergeForm8606Basis,
  resolveAdjustedIncomeFixedPoint,
} from "./federal-adjusted-income-fixed-point.js";
import type { calculateFederalIncomeSources } from "./federal-income-sources.js";
import { mergeExcessBusinessLossIntoNolCarryforward } from "./form-461.js";
import { calculateForm1099Qs } from "./form-1099q.js";
import { form2555AgiItems } from "./form-2555.js";
import { applyScheduleEDepreciation } from "./form-4562.js";
import { applyForm5329IraExcessParts, calculateRetirementWithForm5329 } from "./form-5329.js";
import { computeTaxableRothConversionCents } from "./form-5329-ira-excess.js";
import { applyForm8815Exclusion, form8815InputWithKnownAge } from "./form-8815.js";
import { calculateAcceleratedDeathBenefits } from "./health-exclusions.js";
import { calculateIraDeduction, type IraCompensationContext } from "./ira-deduction.js";
import { limitPassiveLossWithSection1231 } from "./pass-through-gains.js";
import { evaluateNolForAdjustedIncome } from "./pre-nol-deductions.js";
import { calculateQcd } from "./qcd.js";
import { missingDepreciationWarnings } from "./rental-depreciation-warnings.js";
import { evaluateRentalSafeHarbors } from "./rental-safe-harbors.js";
import { calculateSeHealthInsuranceDeduction, calculateSeRetirementDeduction, seBusinessWarnings } from "./se-benefits.js";
import { evaluateSpecialAdjustmentsForIncome } from "./special-adjustments.js";
import { taxableStateTaxRefundCents } from "./state-tax-refund.js";
export function calculateFederalAdjustedIncome(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  wagesCents: number,
  sources: ReturnType<typeof calculateFederalIncomeSources>,
  unmergedK1CharitableCashCents = 0,
  seHealth?: ReturnType<typeof calculateSeHealthInsuranceDeduction>,
) {
  const { line } = math;
  const { necMisc, deductibleHalfSeTaxCents } = sources;
  const warnings: ReturnType<typeof calculateSocialSecurityBenefits>["warnings"] = [];
  const hsa = calculateHsaDeduction(input, params, math);
  const taxableStateTaxRefundCentsValue = line(taxableStateTaxRefundCents(input));
  const form1099Q = calculateForm1099Qs(input.form1099Qs, params, math, input.iraDeduction);
  const form982Eval = evaluateForm982ForAdjustedIncome(input, params, math);
  const adbEval = calculateAcceleratedDeathBenefits(input.acceleratedDeathBenefits, params, math);
  warnings.push(...form1099Q.warnings, ...form982Eval.warnings, ...(adbEval?.warnings ?? []));
  const form2555 = form2555AgiItems(input, params, math);
  const otherIncomeCents = sumSafeCents([
    necMisc.otherIncomeCents,
    hsa?.taxableIncomeCents ?? 0,
    line(input.alaskaPermanentFundDividendsCents ?? 0),
    sources.gamblingWinningsTotalCents,
    sources.unemploymentCompensationCents,
    taxableStateTaxRefundCentsValue,
    line(input.additionalIncomeCents),
    form1099Q.result?.totalTaxableEarningsCents ?? 0,
    form982Eval.taxableCanceledDebtCents,
    adbEval?.result.taxableExcessCents ?? 0,
    sources.statutoryExclusions?.schedule1ExclusionAdjustmentCents ?? 0,
    form2555.schedule1Line8dCents,
  ]);
  const earlyWithdrawalPenaltyCents = line(sumSafeCents(input.form1099Ints.map((f) => f.box2EarlyWithdrawalPenaltyCents ?? 0)));
  const otherAdjustmentsCents = line(input.adjustmentsToIncomeCents);
  const educatorExpenses = calculateEducatorExpenses(input.educatorExpenses, params, math);
  const seRetirement = calculateSeRetirementDeduction(input, params, sources.seEarnings, math);
  const seHealthInsurance = seHealth ?? calculateSeHealthInsuranceDeduction(input, params, sources.seEarnings, seRetirement, math);
  warnings.push(...seBusinessWarnings(input, sources));
  const adjustmentsBeforeStudentLoanCents = sumSafeCents([
    otherAdjustmentsCents,
    earlyWithdrawalPenaltyCents,
    deductibleHalfSeTaxCents,
    hsa?.deductionCents ?? 0,
    educatorExpenses?.deductionCents ?? 0,
    seRetirement?.deductionCents ?? 0,
    seHealthInsurance?.deductionCents ?? 0,
    form2555.schedule1Line24jCents,
  ]);
  const iraComp: IraCompensationContext = {
    primaryWagesCents: sumSafeCents([sources.primaryW2WagesCents, sources.care.result?.taxableEmployerBenefitsCents ?? 0]),
    spouseWagesCents: sources.spouseW2WagesCents,
    primarySeProfitCents: sources.seEarnings.primary.profitCents,
    spouseSeProfitCents: sources.seEarnings.spouse.profitCents,
    primaryDeductibleHalfSeTaxCents: sources.seEarnings.primary.deductibleHalfSeTaxCents,
    spouseDeductibleHalfSeTaxCents: sources.seEarnings.spouse.deductibleHalfSeTaxCents,
    primarySeRetirementDeductionCents: seRetirement?.owner === "primary" ? seRetirement.deductionCents : 0,
    spouseSeRetirementDeductionCents: seRetirement?.owner === "spouse" ? seRetirement.deductionCents : 0,
    primaryExcludedForeignEarnedIncomeCents: form2555.primaryExcludedForeignEarnedIncomeCents,
    spouseExcludedForeignEarnedIncomeCents: form2555.spouseExcludedForeignEarnedIncomeCents,
  };
  const studentLoanClaimable = input.primaryClaimable === true || (params.includesSpouseWages && input.spouseClaimable === true);
  const form1098EInterestCents = sources.form1098EStudentLoanInterestCents;
  const manualSli = input.studentLoanInterest;
  const manualSliCents = sumSafeCents([manualSli?.interestPaidCents ?? 0, manualSli?.spouseInterestPaidCents ?? 0]);
  const mergedStudentLoanInput = manualSli
    ? { ...manualSli, interestPaidCents: sumSafeCents([manualSliCents, form1098EInterestCents]) }
    : form1098EInterestCents > 0
      ? { interestPaidCents: form1098EInterestCents, form1098EReceived: true, disqualified: false }
      : undefined;
  const studentLoanInput =
    mergedStudentLoanInput && studentLoanClaimable ? { ...mergedStudentLoanInput, disqualified: true } : mergedStudentLoanInput;
  const { passiveInput, additionalRentalCents, ...schedE } = applyScheduleEDepreciation(input, sources.form4562, necMisc.miscRentsCents);
  warnings.push(...schedE.warnings, ...missingDepreciationWarnings(passiveInput));
  warnings.push(...evaluateRentalSafeHarbors(passiveInput.scheduleEProperties, math));
  const evaluateCycle = (
    primaryIraForQcd: number,
    spouseIraForQcd: number,
    iraDedForSs: number,
    primaryNonDed: number,
    spouseNonDed: number,
    specialAboveLineCents: number,
    nolLine8aCents: number,
  ) => {
    const needsRetirementRefresh = primaryIraForQcd > 0 || spouseIraForQcd > 0 || primaryNonDed > 0 || spouseNonDed > 0;
    let ret = {
      form8606: sources.form8606,
      spouseForm8606: sources.spouseForm8606,
      form5329: sources.form5329,
      earlyDistributionPenaltyCents: sources.earlyDistributionPenaltyCents,
      earlyDistribution10PctBaseCents: sources.earlyDistribution10PctBaseCents,
      earlyDistribution25PctBaseCents: sources.earlyDistribution25PctBaseCents,
      retirementWarnings: sources.retirementWarnings,
      taxableIraAndPensionCents: sources.taxableIraAndPensionCents,
      primaryTaxableIraDistributionCents: sources.primaryTaxableIraDistributionCents,
      spouseTaxableIraDistributionCents: sources.spouseTaxableIraDistributionCents,
    };
    let qcdEval = sources.qcdEval;
    if (needsRetirementRefresh) {
      const primaryHasDist = input.form1099Rs.some((f) => f.owner !== "spouse" && (f.iraSepSimple || f.isRothConversion));
      const spouseHasDist =
        params.includesSpouseWages && input.form1099Rs.some((f) => f.owner === "spouse" && (f.iraSepSimple || f.isRothConversion));
      const mergedPrimary8606 = mergeForm8606Basis(input.form8606, primaryNonDed, primaryHasDist);
      const mergedSpouse8606 = params.includesSpouseWages
        ? mergeForm8606Basis(input.spouseForm8606, spouseNonDed, spouseHasDist)
        : input.spouseForm8606;
      const baseOpts = {
        includesSpouseWages: params.includesSpouseWages,
        spouseForm8606: mergedSpouse8606,
        primaryAge: input.primaryAge,
        spouseAge: input.spouseAge,
        form5329Input: input.form5329,
        yearParams: params.federal.form5329,
      };
      const preQcd = calculateRetirementWithForm5329(input.form1099Rs, mergedPrimary8606, math, baseOpts);
      qcdEval = calculateQcd(
        input,
        params,
        {
          grossIraDistributionsCents: preQcd.grossIraDistributionsCents,
          primaryTaxableIraCents: preQcd.primaryQcdEligibleIraCents,
          spouseTaxableIraCents: preQcd.spouseQcdEligibleIraCents,
          primaryCurrentYearDeductibleIraCents: primaryIraForQcd,
          spouseCurrentYearDeductibleIraCents: spouseIraForQcd,
        },
        math,
      );
      const refreshed =
        qcdEval && qcdEval.result.excludedQcdCents > 0
          ? calculateRetirementWithForm5329(input.form1099Rs, mergedPrimary8606, math, {
              ...baseOpts,
              primaryQcdExcludedCents: qcdEval.result.primary.excludedQcdCents,
              spouseQcdExcludedCents: qcdEval.result.spouse?.excludedQcdCents ?? 0,
            })
          : preQcd;
      const { form8606, spouseForm8606, form5329, warnings: retirementWarnings } = refreshed;
      ret = { ...refreshed, form8606, spouseForm8606, form5329, retirementWarnings };
    }
    const incomeBeforeScheduleECents = sumSafeCents([
      wagesCents,
      sources.taxableInterestCents,
      sources.ordinaryDividendsCents,
      ret.taxableIraAndPensionCents,
      sources.allowableCapitalGainLossCents,
      sources.form4797OrdinaryLossCents,
      sources.scheduleCNetProfitCents,
      sources.scheduleFNetProfitCents,
      otherIncomeCents,
    ]);
    const passiveArgs: Parameters<typeof limitPassiveLossWithSection1231> = [
      passiveInput,
      params,
      sumSafeCents([incomeBeforeScheduleECents, nolLine8aCents]),
      sumSafeCents([adjustmentsBeforeStudentLoanCents, specialAboveLineCents]),
      math,
      additionalRentalCents,
      sumSafeCents([necMisc.miscRoyaltiesCents, sources.standaloneOilGasRoyaltyNetCents]),
      deductibleHalfSeTaxCents,
      sources.standalonePassiveOilGasWorkingInterests,
    ];
    const passiveOutcome = limitPassiveLossWithSection1231(...passiveArgs);
    const form461Eval = evaluateForm461ForAdjustedIncome(input, params, sources, math, passiveOutcome);
    const excessBusinessLossAddBackCents = form461Eval.result.schedule1Line8pCents;
    const totalIncomeExSocialSecurityNoNolCents = sumSafeCents([
      incomeBeforeScheduleECents,
      passiveOutcome.scheduleEOrdinaryIncomeCents,
      excessBusinessLossAddBackCents,
    ]);
    const totalIncomeExSocialSecurityCents = sumSafeCents([totalIncomeExSocialSecurityNoNolCents, nolLine8aCents]);
    const magiExSocialSecurityCents = sumSafeCents([
      totalIncomeExSocialSecurityCents,
      -adjustmentsBeforeStudentLoanCents,
      -specialAboveLineCents,
      -iraDedForSs,
      form2555.totalSection911AddBackCents,
      socialSecurityExclusionAddBackCents(input, math),
    ]);
    const socialSecurity = calculateSocialSecurityBenefits(input, magiExSocialSecurityCents, sources.taxExemptInterestCents, math, params);
    const totalIncomeNoNolCents = sumSafeCents([totalIncomeExSocialSecurityNoNolCents, socialSecurity.taxableCents]);
    const totalIncomeWithNolCents = sumSafeCents([totalIncomeNoNolCents, nolLine8aCents]);
    const magiBeforeIraAndStudentLoanCents = sumSafeCents([
      totalIncomeWithNolCents,
      -adjustmentsBeforeStudentLoanCents,
      -specialAboveLineCents,
    ]);
    const taxableRothConversionCents = computeTaxableRothConversionCents(
      input.form1099Rs,
      ret.form8606,
      ret.spouseForm8606,
      params.includesSpouseWages,
      line,
    );
    const iraEval = calculateIraDeduction(
      input,
      params,
      magiBeforeIraAndStudentLoanCents,
      { ...iraComp, taxableRothConversionCents },
      math,
    );
    const iraDeductionCents = iraEval?.result.deductionCents ?? 0;
    const magiBeforeStudentLoanCents = sumSafeCents([
      totalIncomeWithNolCents,
      -adjustmentsBeforeStudentLoanCents,
      -iraDeductionCents,
      -specialAboveLineCents,
    ]);
    const f8815 = applyForm8815Exclusion(
      form8815InputWithKnownAge(input, params.includesSpouseWages),
      params,
      magiBeforeStudentLoanCents,
      sources,
      totalIncomeNoNolCents,
      math,
      form2555.totalSection911AddBackCents,
      reconciledAdoptionExclusionCents(input, math),
      form2555.totalTerritoryAddBackCents,
    );
    const magiForStudentLoanCents = sumSafeCents([
      f8815.totalIncomeCents,
      nolLine8aCents,
      -adjustmentsBeforeStudentLoanCents,
      -iraDeductionCents,
      -specialAboveLineCents,
      form2555.foreignAndTerritoryAddBackCents,
      studentLoanExclusionAddBackCents(input, f8815.form8815?.appliedExclusionCents ?? 0, math),
    ]);
    const studentLoanInterest = calculateStudentLoanInterest(studentLoanInput, params, magiForStudentLoanCents, math);
    const studentLoanDeductionCents = studentLoanInterest?.deductionCents ?? 0;
    const baseAdjustmentsCents = sumSafeCents([adjustmentsBeforeStudentLoanCents, iraDeductionCents, studentLoanDeductionCents]);
    const special = evaluateSpecialAdjustmentsForIncome(
      input,
      sumSafeCents([f8815.totalIncomeCents, nolLine8aCents, -baseAdjustmentsCents]),
      params,
      math,
      sources.electiveDeferrals.result,
    );
    const adjustmentsCents = sumSafeCents([baseAdjustmentsCents, special.totalAboveLineCents]);
    const preNolAgiCents = sumSafeCents([f8815.totalIncomeCents, -adjustmentsCents]);
    const nolEval = evaluateNolForAdjustedIncome(input, params, preNolAgiCents, math, {
      sources,
      f8815,
      adj: { seRetirement, seHealthInsurance, form8582: passiveOutcome.form8582, form461: form461Eval.result },
      qcd: qcdEval?.result,
      specialLine16Extras: special.specialLine16Extras,
      unmergedK1CharitableCashCents,
    });
    const finalTotalIncomeCents = sumSafeCents([f8815.totalIncomeCents, nolEval.schedule1Line8aCents]);
    return {
      ...ret,
      qcdEval,
      passiveArgs,
      passiveOutcome,
      form461Eval,
      socialSecurity,
      totalIncomeCents: finalTotalIncomeCents,
      iraEval,
      special,
      nolEval,
      f8815,
      studentLoanInterest,
      adjustmentsCents,
      magiExSocialSecurityCents,
      magiBeforeStudentLoanCents: magiForStudentLoanCents,
    };
  };
  const cycle = resolveAdjustedIncomeFixedPoint(input.iraDeduction !== undefined, evaluateCycle);
  const {
    passiveOutcome,
    form461Eval,
    iraEval,
    qcdEval,
    special,
    nolEval,
    f8815,
    studentLoanInterest,
    adjustmentsCents,
    magiBeforeStudentLoanCents,
    totalIncomeCents,
    ...cycleFields
  } = cycle;
  const { scheduleEOrdinaryIncomeCents, passiveLossAllowedCents, passiveLossDisallowedCents, form8582 } = passiveOutcome;
  const iraDeduction = iraEval?.result;
  const f5329Excess = applyForm5329IraExcessParts(cycleFields.form5329, {
    iraDeduction,
    iraWarnings: iraEval?.warnings,
    form5329Input: input.form5329,
    includesSpouseWages: params.includesSpouseWages,
    math,
  });
  warnings.push(
    ...form1099SaWarnings(input, params),
    ...cycleFields.socialSecurity.warnings,
    ...(qcdEval?.warnings ?? []),
    ...f5329Excess.warnings,
    ...form8606SameYearBasisWarnings(input, params, iraDeduction),
  );
  const warn = (code: EngineWarningCode, message: string) => warnings.push({ code, message });
  const { grossCents: socialSecurityGrossCents, taxableCents: socialSecurityTaxableCents } = cycleFields.socialSecurity;
  if (manualSliCents > 0 && form1098EInterestCents > 0)
    warn(
      "STUDENT_LOAN_INTEREST_OVERLAP_REVIEW",
      `Student loan interest was entered manually (${formatUsd(manualSliCents)}) and also reported on Form 1098-E (${formatUsd(form1098EInterestCents)}). Confirm they are distinct payments before filing; the overlap may double-count the same interest. If both represent the same 1098-E interest, set studentLoanInterest.interestPaidCents/spouseInterestPaidCents to 0 (or omit studentLoanInterest when no other flags apply) and keep form1098Es.`,
    );
  warnings.push(...f8815.warnings, ...special.warnings, ...nolEval.warnings, ...form461Eval.warnings);
  if (hsa && hsa.excessContributionCents > 0)
    warn(
      "HSA_EXCESS_CONTRIBUTION",
      `HSA contributions exceed the applicable limit by ${formatUsd(hsa.excessContributionCents)}. Confirm the year-end HSA value and any timely excess withdrawal for Form 5329.`,
    );
  if (seRetirement && seRetirement.excessContributionCents > 0)
    warn(
      "SE_RETIREMENT_CONTRIBUTION_LIMITED",
      `Self-employed retirement contributions exceed the statutory limit by ${formatUsd(seRetirement.excessContributionCents)}. Confirm the excess amount before filing.`,
    );
  if (passiveLossDisallowedCents > 0)
    warn(
      "PASSIVE_LOSS_LIMITED_FORM_8582",
      `Carry forward ${formatUsd(passiveLossDisallowedCents)} of disallowed passive rental loss from Form 8582.`,
    );
  return {
    ...cycleFields,
    form5329: f5329Excess.form5329,
    form1099Q: form1099Q.result,
    hsa,
    taxableStateTaxRefundCents: taxableStateTaxRefundCentsValue,
    taxableCanceledDebtCents: form982Eval.taxableCanceledDebtCents,
    otherIncomeCents: sumSafeCents([otherIncomeCents, nolEval.schedule1Line8aCents, form461Eval.result.schedule1Line8pCents]),
    form982: form982Eval.form982,
    form461: form461Eval.result,
    nolCarryforward: mergeExcessBusinessLossIntoNolCarryforward(nolEval.nolCarryforward, form461Eval.result.nolCarryforwardCents),
    educatorExpenses,
    seRetirement,
    seHealthInsurance,
    acceleratedDeathBenefits: adbEval?.result,
    iraDeduction,
    qcd: qcdEval?.result,
    scheduleEOrdinaryIncomeCents,
    passiveLossAllowedCents,
    passiveLossDisallowedCents,
    eicScheduleEInvestmentIncomeCents: passiveOutcome.eicScheduleEInvestmentIncomeCents,
    form8582,
    form8815: f8815.form8815,
    taxableInterestCents: f8815.taxableInterestCents,
    usTreasuryInterestCents: f8815.usTreasuryInterestCents,
    socialSecurityGrossCents,
    socialSecurityTaxableCents,
    totalIncomeCents,
    magiBeforeStudentLoanCents,
    studentLoanInterest,
    earlyWithdrawalPenaltyCents,
    otherAdjustmentsCents,
    form2106: special.form2106,
    form3903: special.form3903,
    legalFeeAdjustments: special.legalFeeAdjustments,
    section501c18d: special.section501c18d,
    section501c18dCents: special.schedule1Line24fCents,
    schedule1Line24fCents: special.schedule1Line24fCents,
    specialLine16Extras: special.specialLine16Extras,
    adjustmentsCents,
    agiCents: sumSafeCents([totalIncomeCents, -adjustmentsCents]),
    warnings,
  };
}
