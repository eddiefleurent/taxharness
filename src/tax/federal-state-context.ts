import { form8949AdjustmentCents } from "./core/capital-adjustments.js";
import type { EarnedIncomeCreditResult } from "./core/eic.js";
import type { limitForm2441Credit } from "./core/form-2441.js";
import type { Form8958Result } from "./core/index.js";
import { makeLineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { miscOwner, taxParamsFor } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { StateFederalContext, StateFederalScheduleAContext } from "./core/state-types.js";
import type { selectDeductions } from "./deduction-selection.js";
import type { DependentCreditsResult } from "./dependent-credits.js";
import { disabilityPensionEarnedIncomeCents } from "./disability-retirement.js";
import type { calculateFederalAdjustedIncome } from "./federal-adjusted-income.js";
import type { calculateFederalIncomeSources } from "./federal-income-sources.js";
import {
  allocateCapitalGainLossCents,
  allocateNetMiscRentsCents,
  allocateSocialSecurityTaxableCents,
  allocateStudentLoanInterestCents,
  calculateAdjustedTmtCents,
  splitJointCapitalCents,
  spouseOwnerShareCents,
} from "./federal-state-allocations.js";
import { form2555AgiItems } from "./form-2555.js";
import type { Form6251Result } from "./form-6251.js";
import { isIraDistribution, taxableAmountFor1099R } from "./form-8606.js";
import { applyQcdScheduleAGuard } from "./qcd.js";
import { ownerSep } from "./se-benefits.js";

export function assembleFederalStateContext(values: {
  input: TaxReturnInput;
  sources: ReturnType<typeof calculateFederalIncomeSources>;
  adj: ReturnType<typeof calculateFederalAdjustedIncome>;
  hsa: ReturnType<typeof calculateFederalAdjustedIncome>["hsa"];
  obbbDeductions: ReturnType<typeof selectDeductions>["obbbDeductions"];
  scheduleD: ReturnType<typeof calculateFederalIncomeSources>["scheduleD"];
  form2441: ReturnType<typeof limitForm2441Credit>;
  agiCents: number;
  taxableIncomeCents: number;
  taxableIncomeBeforeFloorCents: number;
  totalTaxCents: number;
  federalIncomeTaxBeforeCreditsCents?: number;
  federalIncomeTaxAfterCreditsCents: number;
  netInvestmentIncomeCents: number;
  niitCents: number;
  deductionCents: number;
  useItemized: boolean;
  investmentInterestCents?: number;
  stateScheduleA?: StateFederalScheduleAContext;
  charitableDeductionCents?: number;
  casualtyAndDisasterLossCents?: number;
  qbiDeductionCents: number;
  wagesCents: number;
  additionalMedicareTaxCents: number;
  totalIncomeCents: number;
  socialSecurityGrossCents: number;
  socialSecurityTaxableCents: number;
  otherIncomeCents: number;
  earnedIncomeCredit: EarnedIncomeCreditResult | undefined;
  childAndDependentCareCreditCents: number;
  childAndDependentCareTentativeCreditCents?: number;
  underSixCreditBaseCents: number;
  dependentCredits: DependentCreditsResult;
  educationNonrefundableCreditCents: number;
  educationRefundableCreditCents: number;
  adoptionRefundableCreditCents: number;
  netPremiumTaxCreditCents: number;
  foreignTaxCreditCents?: number;
  form6251?: Form6251Result;
  form8958?: Form8958Result;
}): StateFederalContext {
  const {
    input,
    sources,
    adj: {
      educatorExpenses,
      studentLoanInterest,
      iraDeduction,
      primaryTaxableIraDistributionCents,
      spouseTaxableIraDistributionCents,
      scheduleEOrdinaryIncomeCents,
      seRetirement,
      seHealthInsurance,
      earlyDistributionPenaltyCents,
      earlyDistribution10PctBaseCents,
      earlyDistribution25PctBaseCents,
    },
    hsa,
    obbbDeductions,
    scheduleD,
    form2441,
    agiCents,
    taxableIncomeCents,
    taxableIncomeBeforeFloorCents,
    totalTaxCents,
    federalIncomeTaxAfterCreditsCents,
    niitCents,
    deductionCents,
    useItemized,
    qbiDeductionCents,
    wagesCents,
    additionalMedicareTaxCents,
    totalIncomeCents,
    socialSecurityGrossCents,
    socialSecurityTaxableCents,
    otherIncomeCents,
    earnedIncomeCredit,
    childAndDependentCareCreditCents,
    childAndDependentCareTentativeCreditCents,
    dependentCredits: { childTaxCreditAndOdcCents, additionalChildTaxCreditCents, schedule8812 },
    educationNonrefundableCreditCents,
    educationRefundableCreditCents,
    adoptionRefundableCreditCents,
    netPremiumTaxCreditCents,
  } = values;
  const rentMath = makeLineMath(input.roundingMode);
  const returnParams = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const rawPrimaryRents = rentMath.line(
    sumSafeCents(input.form1099Miscs.filter((f) => miscOwner(f, input) === "primary" && !f.subjectToSeTax).map((f) => f.box1RentsCents)),
  );
  const rawSpouseRents = rentMath.line(
    sumSafeCents(input.form1099Miscs.filter((f) => miscOwner(f, input) === "spouse" && !f.subjectToSeTax).map((f) => f.box1RentsCents)),
  );
  const { primaryNetMiscRentsCents, spouseNetMiscRentsCents } = allocateNetMiscRentsCents(
    rawPrimaryRents,
    rawSpouseRents,
    scheduleEOrdinaryIncomeCents,
    sources.necMisc.miscRoyaltiesCents,
    rentMath,
  );
  const nonIraPensionByOwner = (owner: "primary" | "spouse"): number =>
    sumSafeCents(
      input.form1099Rs
        .filter((f) => (f.owner ?? "primary") === owner && !isIraDistribution(f))
        .map((f) => rentMath.line(taxableAmountFor1099R(f))),
    );
  const rothConvByOwner = (owner: "primary" | "spouse"): number =>
    (owner === "primary" ? values.adj.form8606 : values.adj.spouseForm8606)?.taxableConversionCents ??
    rentMath.line(
      sumSafeCents(
        input.form1099Rs.filter((f) => (f.owner ?? "primary") === owner && f.isRothConversion).map((f) => taxableAmountFor1099R(f)),
      ),
    );
  const ssGrossByOwner = (owner: "primary" | "spouse"): number =>
    Math.max(
      0,
      rentMath.line(sumSafeCents(input.ssa1099s.filter((f) => (f.recipient ?? "primary") === owner).map((f) => f.box5NetBenefitsCents))),
    );
  const primarySsGrossCents = ssGrossByOwner("primary");
  const spouseSsGrossCents = returnParams.includesSpouseWages ? ssGrossByOwner("spouse") : 0;
  const { primarySocialSecurityTaxableCents, spouseSocialSecurityTaxableCents } = allocateSocialSecurityTaxableCents(
    primarySsGrossCents,
    spouseSsGrossCents,
    socialSecurityTaxableCents,
    rentMath,
  );
  const spouseNonTreasuryInvestmentCents = sumSafeCents([
    ...input.form1099Ints.map((f) => spouseOwnerShareCents(f.owner, rentMath.line(f.box1InterestCents), rentMath)),
    ...input.form1099Divs.map((f) =>
      spouseOwnerShareCents(
        f.owner,
        Math.max(0, sumSafeCents([rentMath.line(f.box1aOrdinaryDividendsCents), -rentMath.line(f.usTreasuryDividendCents ?? 0)])),
        rentMath,
      ),
    ),
  ]);
  const lotRawCents = (owner: "primary" | "spouse" | "joint"): number =>
    sumSafeCents(
      input.capitalLots
        .filter((lot) => lot.owner === owner)
        .map((lot) => sumSafeCents([lot.proceedsCents, -lot.costBasisCents, form8949AdjustmentCents(lot)])),
    );
  const capDistRawCents = (owner: "primary" | "spouse" | "joint"): number =>
    sumSafeCents(input.form1099Divs.filter((f) => f.owner === owner).map((f) => f.box2aCapitalGainDistCents));
  const ownedRawCents = (owner: "primary" | "spouse"): number =>
    sumSafeCents([rentMath.line(sumSafeCents([lotRawCents(owner), capDistRawCents(owner)]))]);
  const jointRawCents = rentMath.line(sumSafeCents([lotRawCents("joint"), capDistRawCents("joint")]));
  const { rawPrimaryCapitalCents, rawSpouseCapitalCents } = splitJointCapitalCents(
    ownedRawCents("primary"),
    ownedRawCents("spouse"),
    jointRawCents,
    rentMath,
  );
  const { primaryCapitalGainLossCents, spouseCapitalGainLossCents } = allocateCapitalGainLossCents(
    rawPrimaryCapitalCents,
    rawSpouseCapitalCents,
    scheduleD.combinedCapitalGainLossCents,
    scheduleD.allowableCapitalGainLossCents,
    rentMath,
  );
  const studentLoanDeductionCents = studentLoanInterest?.deductionCents ?? 0;
  const manualStudentLoan = input.studentLoanInterest;
  const manualPrimaryStudentLoanCents = manualStudentLoan && manualStudentLoan.owner !== "spouse" ? manualStudentLoan.interestPaidCents : 0;
  const manualSpouseStudentLoanCents = sumSafeCents([
    manualStudentLoan?.owner === "spouse" ? (manualStudentLoan.interestPaidCents ?? 0) : 0,
    manualStudentLoan?.spouseInterestPaidCents ?? 0,
  ]);
  const studentLoanWeightCents = (owner: "primary" | "spouse"): number =>
    sumSafeCents([
      owner === "primary" ? manualPrimaryStudentLoanCents : manualSpouseStudentLoanCents,
      rentMath.line(sumSafeCents(input.form1098Es.filter((f) => f.owner === owner).map((f) => f.box1StudentLoanInterestCents))),
    ]);
  const { primaryStudentLoanInterestDeductionCents, spouseStudentLoanInterestDeductionCents } = allocateStudentLoanInterestCents(
    studentLoanDeductionCents,
    studentLoanWeightCents("primary"),
    studentLoanWeightCents("spouse"),
    returnParams.includesSpouseWages,
    rentMath,
  );
  const qsbsExcludedGainCents = sources.qsbs?.totalExcludedGainCents ?? 0;
  const section911 = form2555AgiItems(input, returnParams, rentMath);
  return {
    ...(input.primaryAge !== undefined && { primaryAge: input.primaryAge }),
    ...(input.spouseAge !== undefined && { spouseAge: input.spouseAge }),
    agiCents,
    taxableIncomeCents,
    taxableIncomeBeforeFloorCents,
    totalFederalTaxCents: totalTaxCents,
    federalIncomeTaxCents: Math.max(0, sumSafeCents([totalTaxCents, -sources.seTaxCents])),
    ...(values.federalIncomeTaxBeforeCreditsCents !== undefined && {
      federalIncomeTaxBeforeCreditsCents: values.federalIncomeTaxBeforeCreditsCents,
    }),
    federalIncomeTaxAfterCreditsCents,
    schedule2Line5TaxCents: sumSafeCents([earlyDistributionPenaltyCents, values.adj.form1099Q?.totalAdditionalTaxCents ?? 0]),
    schedule2Line8TaxCents: sumSafeCents([
      earlyDistributionPenaltyCents,
      values.adj.form5329?.totalPartThreeTaxCents ?? 0,
      values.adj.form5329?.totalPartFourTaxCents ?? 0,
      values.adj.form5329?.totalPartNineTaxCents ?? 0,
      hsa?.primary.excessContributionExciseCents ?? 0,
      hsa?.spouse?.excessContributionExciseCents ?? 0,
      values.adj.form1099Q?.totalAdditionalTaxCents ?? 0,
    ]),
    federalNetInvestmentIncomeCents: values.netInvestmentIncomeCents,
    federalNetInvestmentIncomeTaxCents: niitCents,
    deductionCents,
    usedItemizedDeduction: useItemized,
    ...(values.stateScheduleA && {
      scheduleA: {
        ...values.stateScheduleA,
        ...(input.scheduleA && {
          enteredCharitableCashCents: applyQcdScheduleAGuard(input, values.adj.qcd, rentMath).input.scheduleA?.charitableCashCents,
        }),
      },
    }),
    investmentInterestCents: values.investmentInterestCents ?? values.stateScheduleA?.investmentInterestCents,
    ...(values.charitableDeductionCents !== undefined && { charitableDeductionCents: values.charitableDeductionCents }),
    ...(values.casualtyAndDisasterLossCents !== undefined && { casualtyAndDisasterLossCents: values.casualtyAndDisasterLossCents }),
    ...(sources.form4684 && { form4684: sources.form4684 }),
    qbiDeductionCents,
    hasScheduleF: sources.scheduleF !== undefined,
    wagesCents,
    deductibleHalfSeTaxCents: sources.deductibleHalfSeTaxCents,
    primarySeProfitCents: sources.primarySeProfitCents,
    spouseSeProfitCents: sources.spouseSeProfitCents,
    primaryDeductibleHalfSeTaxCents: sources.primaryDeductibleHalfSeTaxCents,
    spouseDeductibleHalfSeTaxCents: sources.spouseDeductibleHalfSeTaxCents,
    primarySeRetirementDeductionCents: ownerSep(seRetirement, "primary"),
    spouseSeRetirementDeductionCents: ownerSep(seRetirement, "spouse"),
    primarySeHealthInsuranceDeductionCents: seHealthInsurance?.owner === "primary" ? seHealthInsurance.deductionCents : 0,
    spouseSeHealthInsuranceDeductionCents: seHealthInsurance?.owner === "spouse" ? seHealthInsurance.deductionCents : 0,
    primaryTaxableNonIraPensionCents: nonIraPensionByOwner("primary"),
    spouseTaxableNonIraPensionCents: nonIraPensionByOwner("spouse"),
    miscRoyaltiesCents: sources.necMisc.miscRoyaltiesCents,
    seTaxCents: sources.seTaxCents,
    selfEmploymentNetEarningsCents: sources.seNetEarningsCents,
    additionalMedicareTaxCents,
    educatorExpenseDeductionCents: educatorExpenses?.deductionCents ?? 0,
    primaryEducatorDeductionCents: educatorExpenses?.primaryDeductionCents ?? 0,
    spouseEducatorDeductionCents: educatorExpenses?.spouseDeductionCents ?? 0,
    studentLoanInterestDeductionCents: studentLoanInterest?.deductionCents ?? 0,
    primaryStudentLoanInterestDeductionCents,
    spouseStudentLoanInterestDeductionCents,
    primaryCapitalGainLossCents,
    spouseCapitalGainLossCents,
    unemploymentCompensationCents: sources.unemploymentCompensationCents,
    taxableStateTaxRefundCents: values.adj.taxableStateTaxRefundCents,
    farmProfit: sources.scheduleF,
    taxableCanceledDebtCents: values.adj.taxableCanceledDebtCents,
    gamblingWinningsCents: sources.gamblingWinningsTotalCents,
    hsaDeductionCents: hsa?.deductionCents ?? 0,
    primaryHsaDeductionCents: hsa?.primary.deductionCents ?? 0,
    spouseHsaDeductionCents: hsa?.spouse?.deductionCents ?? 0,
    primaryHsaTaxableIncomeCents: hsa?.primary.taxableIncomeCents ?? 0,
    spouseHsaTaxableIncomeCents: hsa?.spouse?.taxableIncomeCents ?? 0,
    primaryIraDeductionCents: iraDeduction?.primary.deductionCents ?? 0,
    spouseIraDeductionCents: iraDeduction?.spouse?.deductionCents ?? 0,
    eicEarnedIncomeCents: sumSafeCents([
      wagesCents,
      disabilityPensionEarnedIncomeCents(input, returnParams, rentMath),
      !returnParams.includesSpouseWages && input.scheduleCOwner === "spouse" ? 0 : sources.scheduleCNetProfitCents,
      sources.scheduleFNetProfitCents,
      -sources.deductibleHalfSeTaxCents,
    ]),
    eicEffectiveEarnedIncomeCents: earnedIncomeCredit?.effectiveEarnedIncomeCents ?? 0,
    ...(earnedIncomeCredit?.disqualifiedReason === undefined && {
      eicQualifiedEarnedIncomeCents: earnedIncomeCredit?.effectiveEarnedIncomeCents ?? 0,
    }),
    investmentIncomeCents: sumSafeCents([
      sources.taxableInterestCents,
      sources.taxExemptInterestCents,
      sources.ordinaryDividendsCents,
      Math.max(0, sumSafeCents([scheduleD.allowableCapitalGainLossCents, -Math.max(0, scheduleD.form4797Section1231GainLossCents)])),
      values.adj.eicScheduleEInvestmentIncomeCents,
    ]),
    ...(obbbDeductions && {
      tipDeductionCents: obbbDeductions.tipsDeductionCents,
      overtimeDeductionCents: obbbDeductions.overtimeDeductionCents,
      seniorDeductionCents: obbbDeductions.seniorDeductionCents,
      autoLoanInterestDeductionCents: obbbDeductions.autoLoanInterestDeductionCents,
      obbbTotalDeductionCents: sumSafeCents([
        obbbDeductions.tipsDeductionCents,
        obbbDeductions.overtimeDeductionCents,
        obbbDeductions.seniorDeductionCents,
        obbbDeductions.autoLoanInterestDeductionCents,
      ]),
    }),
    totalIncomeCents,
    earlyDistributionPenaltyCents,
    earlyDistribution10PctBaseCents,
    earlyDistribution25PctBaseCents,
    taxableIraAndPensionCents: sources.taxableIraAndPensionCents,
    primaryTaxableIraDistributionCents,
    spouseTaxableIraDistributionCents,
    primaryTaxableRothConversionCents: rothConvByOwner("primary"),
    spouseTaxableRothConversionCents: returnParams.includesSpouseWages ? rothConvByOwner("spouse") : 0,
    primaryNetMiscRentsCents,
    spouseNetMiscRentsCents,
    spouseNonTreasuryInvestmentCents,
    taxableIraDistributionsCents: sumSafeCents([primaryTaxableIraDistributionCents, spouseTaxableIraDistributionCents]),
    ...(socialSecurityGrossCents > 0 && {
      socialSecurityGrossCents,
      socialSecurityTaxableCents,
      primarySocialSecurityTaxableCents,
      spouseSocialSecurityTaxableCents,
      incomeExceptSocialSecurityCents: sumSafeCents([values.adj.magiExSocialSecurityCents, sources.taxExemptInterestCents]),
    }),
    otherIncomeCents,
    taxableInterestCents: sources.taxableInterestCents,
    ordinaryDividendsCents: sources.ordinaryDividendsCents,
    usTreasuryInterestCents: sources.usTreasuryInterestCents,
    usTreasuryDividendCents: sources.usTreasuryDividendCents,
    netLongTermGainLossCents: sources.netLongTermGainLossCents,
    netShortTermGainLossCents: scheduleD.netShortTermGainLossCents,
    combinedCapitalGainLossCents: sources.combinedCapitalGainLossCents,
    allowableCapitalGainLossCents: scheduleD.allowableCapitalGainLossCents,
    ...(qsbsExcludedGainCents > 0 && { qsbsExcludedGainCents }),
    section1045DeferredGainCents: sources.section1045?.totalDeferredGainCents ?? 0,
    opportunityFundDeferredGainCents: sources.opportunityZones?.totalDeferredGainCents ?? 0,
    opportunityFundInclusionGainCents: sumSafeCents([
      sources.opportunityZones?.scheduleDInclusionShortTermGainCents ?? 0,
      sources.opportunityZones?.scheduleDInclusionLongTermGainCents ?? 0,
    ]),
    netOperatingLossDeductionCents: values.adj.nolCarryforward?.allowedDeductionCents ?? 0,
    section911ExclusionCents: -section911.schedule1Line8dCents,
    foreignHousingDeductionCents: section911.schedule1Line24jCents,
    ...(sources.homeSale && { homeSaleExcludedGainCents: sources.homeSale.excludedGainCents }),
    scheduleEOrdinaryIncomeCents,
    bonusDepreciationCents: sources.form4562?.bonusDepreciationCents ?? 0,
    earnedIncomeCreditCents: earnedIncomeCredit?.creditCents ?? 0,
    childAndDependentCareCreditCents,
    childAndDependentCareTentativeCreditCents: childAndDependentCareTentativeCreditCents ?? form2441?.tentativeCreditCents ?? 0,
    underSixCreditBaseCents: values.underSixCreditBaseCents,
    childTaxCreditAndOdcCents,
    additionalChildTaxCreditCents,
    ...(schedule8812?.lines[13] !== undefined && {
      schedule8812: {
        taxLimitCents: schedule8812.lines[13],
        earnedIncomeCents: schedule8812.lines["18a"],
        payrollTaxOverCreditsCents: schedule8812.lines[25],
      },
    }),
    educationNonrefundableCreditCents,
    educationRefundableCreditCents,
    adoptionRefundableCreditCents,
    netPremiumTaxCreditCents,
    foreignTaxCreditCents: values.foreignTaxCreditCents ?? 0,
    ...(form2441 && {
      form2441EarnedIncomeLimitCents: form2441.earnedIncomeLimitCents,
      form2441CreditRatePercent: form2441.applicableRatePercent,
      form2441ExcludedEmployerBenefitsCents: form2441.excludedEmployerBenefitsCents,
      form2441EligibleExpensesCents: form2441.eligibleExpensesCents,
    }),
    ...(values.form6251 && {
      form6251: {
        adjustedTmt: calculateAdjustedTmtCents.bind(null, input, values.form6251, taxableIncomeCents),
        amtiCents: values.form6251.amtiCents,
        exemptionCents: values.form6251.exemptionCents,
        amtTaxableExcessCents: values.form6251.amtTaxableExcessCents,
        tentativeMinimumTaxCents: values.form6251.tentativeMinimumTaxCents,
        amtCents: values.form6251.amtCents,
        isoBargainElementCents: values.form6251.isoBargainElementCents,
        privateActivityBondInterestCents: values.form6251.privateActivityBondInterestCents,
        otherAmtPreferencesCents: values.form6251.otherAmtPreferencesCents ?? 0,
        taxRefundCents: values.form6251.taxRefundCents ?? 0,
      },
    }),
    ...(values.form8958 && { form8958: values.form8958 }),
  };
}
