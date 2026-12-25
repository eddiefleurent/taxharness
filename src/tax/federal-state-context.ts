import { form8949AdjustmentCents } from "./core/capital-adjustments.js";
import type { limitForm2441Credit } from "./core/form-2441.js";
import type { Form8958Result } from "./core/index.js";
import { makeLineMath } from "./core/line-math.js";
import { allocateProportionally, sumSafeCents } from "./core/money.js";
import { miscOwner, taxParamsFor } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { StateFederalContext, StateFederalScheduleAContext } from "./core/state-types.js";
import type { selectDeductions } from "./deduction-selection.js";
import { disabilityPensionEarnedIncomeCents } from "./disability-retirement.js";
import type { calculateFederalAdjustedIncome } from "./federal-adjusted-income.js";
import type { calculateFederalIncomeSources } from "./federal-income-sources.js";
import { calculateForm6251Line7Tax, type Form6251Result } from "./form-6251.js";
import { isIraDistribution, taxableAmountFor1099R } from "./form-8606.js";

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
  earnedIncomeCreditCents: number;
  childAndDependentCareCreditCents: number;
  childAndDependentCareTentativeCreditCents?: number;
  underSixCreditBaseCents: number;
  childTaxCreditAndOdcCents: number;
  additionalChildTaxCreditCents: number;
  educationNonrefundableCreditCents: number;
  educationRefundableCreditCents: number;
  adoptionRefundableCreditCents: number;
  netPremiumTaxCreditCents: number;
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
    earnedIncomeCreditCents,
    childAndDependentCareCreditCents,
    childAndDependentCareTentativeCreditCents,
    childTaxCreditAndOdcCents,
    additionalChildTaxCreditCents,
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
  const netScheduleERents = Math.max(0, sumSafeCents([scheduleEOrdinaryIncomeCents, -sources.necMisc.miscRoyaltiesCents]));
  const totalRawRents = sumSafeCents([rawPrimaryRents, rawSpouseRents]);
  const [primaryNetMiscRentsCents = 0, spouseNetMiscRentsCents = 0] =
    totalRawRents > 0
      ? allocateProportionally(Math.min(totalRawRents, netScheduleERents), [rawPrimaryRents, rawSpouseRents], rentMath.roundRational)
      : [0, 0];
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
  const spouseShareCents = (owner: "primary" | "spouse" | "joint" | undefined, cents: number): number =>
    owner === "spouse" ? cents : owner === "joint" ? rentMath.applyRationalRate(cents, 1n, 2n) : 0;
  const ssGrossByOwner = (owner: "primary" | "spouse"): number =>
    Math.max(
      0,
      rentMath.line(sumSafeCents(input.ssa1099s.filter((f) => (f.recipient ?? "primary") === owner).map((f) => f.box5NetBenefitsCents))),
    );
  const primarySsGrossCents = ssGrossByOwner("primary");
  const spouseSsGrossCents = returnParams.includesSpouseWages ? ssGrossByOwner("spouse") : 0;
  const totalSsGrossCents = sumSafeCents([primarySsGrossCents, spouseSsGrossCents]);
  const [primarySocialSecurityTaxableCents = 0, spouseSocialSecurityTaxableCents = 0] =
    totalSsGrossCents > 0 && socialSecurityTaxableCents > 0
      ? allocateProportionally(socialSecurityTaxableCents, [primarySsGrossCents, spouseSsGrossCents], rentMath.roundRational)
      : [0, 0];
  const spouseNonTreasuryInvestmentCents = sumSafeCents([
    ...input.form1099Ints.map((f) => spouseShareCents(f.owner, rentMath.line(f.box1InterestCents))),
    ...input.form1099Divs.map((f) =>
      spouseShareCents(
        f.owner,
        Math.max(0, sumSafeCents([rentMath.line(f.box1aOrdinaryDividendsCents), -rentMath.line(f.usTreasuryDividendCents ?? 0)])),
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
  const jointPrimaryCents = rentMath.applyRationalRate(jointRawCents, 1n, 2n);
  const rawPrimaryCapitalCents = sumSafeCents([ownedRawCents("primary"), jointPrimaryCents]);
  const rawSpouseCapitalCents = sumSafeCents([ownedRawCents("spouse"), sumSafeCents([jointRawCents, -jointPrimaryCents])]);
  const combinedCapitalCents = scheduleD.combinedCapitalGainLossCents;
  const allowableCapitalCents = scheduleD.allowableCapitalGainLossCents;
  const attributedCapitalCents = sumSafeCents([rawPrimaryCapitalCents, rawSpouseCapitalCents]);
  const scaledCapitalShareCents = (rawCents: number): number => {
    if (combinedCapitalCents === 0) return rawCents;
    const sign = combinedCapitalCents < 0 ? -1n : 1n;
    return rentMath.roundRational(BigInt(allowableCapitalCents) * BigInt(rawCents) * sign, BigInt(Math.abs(combinedCapitalCents)));
  };
  const disallowedLossCents =
    combinedCapitalCents < 0 && allowableCapitalCents > combinedCapitalCents
      ? sumSafeCents([allowableCapitalCents, -combinedCapitalCents])
      : 0;
  const bothLossesCents = sumSafeCents([-rawPrimaryCapitalCents, -rawSpouseCapitalCents]);
  const primaryLossShareCents =
    rawPrimaryCapitalCents < 0 && rawSpouseCapitalCents < 0 && bothLossesCents > 0
      ? rentMath.roundRational(BigInt(disallowedLossCents) * BigInt(-rawPrimaryCapitalCents), BigInt(bothLossesCents))
      : 0;
  const primaryCapitalGainLossCents =
    disallowedLossCents > 0 && rawPrimaryCapitalCents >= 0 && rawSpouseCapitalCents < 0
      ? rawPrimaryCapitalCents
      : disallowedLossCents > 0 && rawPrimaryCapitalCents < 0 && rawSpouseCapitalCents >= 0
        ? sumSafeCents([rawPrimaryCapitalCents, disallowedLossCents])
        : disallowedLossCents > 0 && rawPrimaryCapitalCents < 0 && rawSpouseCapitalCents < 0
          ? sumSafeCents([rawPrimaryCapitalCents, primaryLossShareCents])
          : scaledCapitalShareCents(rawPrimaryCapitalCents);
  const spouseCapitalGainLossCents =
    disallowedLossCents > 0 && rawPrimaryCapitalCents >= 0 && rawSpouseCapitalCents < 0
      ? sumSafeCents([rawSpouseCapitalCents, disallowedLossCents])
      : disallowedLossCents > 0 && rawPrimaryCapitalCents < 0 && rawSpouseCapitalCents >= 0
        ? rawSpouseCapitalCents
        : disallowedLossCents > 0 && rawPrimaryCapitalCents < 0 && rawSpouseCapitalCents < 0
          ? sumSafeCents([allowableCapitalCents, -primaryCapitalGainLossCents])
          : combinedCapitalCents === 0
            ? rawSpouseCapitalCents
            : sumSafeCents([scaledCapitalShareCents(attributedCapitalCents), -primaryCapitalGainLossCents]);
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
  const primaryStudentLoanWeightCents = studentLoanWeightCents("primary");
  const spouseStudentLoanWeightCents = studentLoanWeightCents("spouse");
  const totalStudentLoanWeightCents = sumSafeCents([primaryStudentLoanWeightCents, spouseStudentLoanWeightCents]);
  const primaryStudentLoanInterestDeductionCents =
    studentLoanDeductionCents <= 0
      ? 0
      : totalStudentLoanWeightCents > 0
        ? rentMath.roundRational(
            BigInt(studentLoanDeductionCents) * BigInt(primaryStudentLoanWeightCents),
            BigInt(totalStudentLoanWeightCents),
          )
        : studentLoanDeductionCents;
  const spouseStudentLoanInterestDeductionCents = returnParams.includesSpouseWages
    ? sumSafeCents([studentLoanDeductionCents, -primaryStudentLoanInterestDeductionCents])
    : 0;
  const qsbsExcludedGainCents = sources.qsbs?.totalExcludedGainCents ?? 0;
  return {
    ...(input.primaryAge !== undefined && { primaryAge: input.primaryAge }),
    ...(input.spouseAge !== undefined && { spouseAge: input.spouseAge }),
    agiCents,
    taxableIncomeCents,
    taxableIncomeBeforeFloorCents,
    totalFederalTaxCents: totalTaxCents,
    federalIncomeTaxCents: Math.max(0, sumSafeCents([totalTaxCents, -sources.seTaxCents])),
    federalIncomeTaxAfterCreditsCents,
    federalNetInvestmentIncomeCents: values.netInvestmentIncomeCents,
    federalNetInvestmentIncomeTaxCents: niitCents,
    deductionCents,
    usedItemizedDeduction: useItemized,
    ...(values.stateScheduleA && { scheduleA: values.stateScheduleA }),
    investmentInterestCents: values.investmentInterestCents ?? values.stateScheduleA?.investmentInterestCents,
    ...(values.charitableDeductionCents !== undefined && { charitableDeductionCents: values.charitableDeductionCents }),
    ...(values.casualtyAndDisasterLossCents !== undefined && { casualtyAndDisasterLossCents: values.casualtyAndDisasterLossCents }),
    qbiDeductionCents,
    wagesCents,
    deductibleHalfSeTaxCents: sources.deductibleHalfSeTaxCents,
    primarySeProfitCents: sources.primarySeProfitCents,
    spouseSeProfitCents: sources.spouseSeProfitCents,
    primaryDeductibleHalfSeTaxCents: sources.primaryDeductibleHalfSeTaxCents,
    spouseDeductibleHalfSeTaxCents: sources.spouseDeductibleHalfSeTaxCents,
    primarySeRetirementDeductionCents: seRetirement?.owner === "primary" ? seRetirement.deductionCents : 0,
    spouseSeRetirementDeductionCents: seRetirement?.owner === "spouse" ? seRetirement.deductionCents : 0,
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
    ...(sources.homeSale && { homeSaleExcludedGainCents: sources.homeSale.excludedGainCents }),
    scheduleEOrdinaryIncomeCents,
    earnedIncomeCreditCents,
    childAndDependentCareCreditCents,
    childAndDependentCareTentativeCreditCents: childAndDependentCareTentativeCreditCents ?? form2441?.tentativeCreditCents ?? 0,
    underSixCreditBaseCents: values.underSixCreditBaseCents,
    childTaxCreditAndOdcCents,
    additionalChildTaxCreditCents,
    educationNonrefundableCreditCents,
    educationRefundableCreditCents,
    adoptionRefundableCreditCents,
    netPremiumTaxCreditCents,
    ...(form2441 && {
      form2441EarnedIncomeLimitCents: form2441.earnedIncomeLimitCents,
      form2441CreditRatePercent: form2441.applicableRatePercent,
      form2441ExcludedEmployerBenefitsCents: form2441.excludedEmployerBenefitsCents,
      form2441EligibleExpensesCents: form2441.eligibleExpensesCents,
    }),
    ...(values.form6251 && {
      form6251: {
        adjustedTmt: adjustedTmt.bind(null, input, values.form6251, taxableIncomeCents),
        amtiCents: values.form6251.amtiCents,
        exemptionCents: values.form6251.exemptionCents,
        amtTaxableExcessCents: values.form6251.amtTaxableExcessCents,
        tentativeMinimumTaxCents: values.form6251.tentativeMinimumTaxCents,
        amtCents: values.form6251.amtCents,
        isoBargainElementCents: values.form6251.isoBargainElementCents,
        privateActivityBondInterestCents: values.form6251.privateActivityBondInterestCents,
        otherAmtPreferencesCents: values.form6251.otherAmtPreferencesCents ?? 0,
      },
    }),
    ...(values.form8958 && { form8958: values.form8958 }),
  };
}
function adjustedTmt(input: TaxReturnInput, form: Form6251Result, taxableIncomeCents: number, amti: number) {
  const { taxYear, filingStatus, qualifyingSurvivingSpouse, roundingMode } = input;
  const math = makeLineMath(roundingMode);
  const { federal } = taxParamsFor(taxYear, filingStatus, qualifyingSurvivingSpouse === true);
  const { exemptionCents, phaseoutThresholdCents } = federal.amt;
  const reduction = math.applyRate(Math.max(0, sumSafeCents([amti, -phaseoutThresholdCents])), federal.amtPhaseoutRate);
  const exemption = Math.max(0, sumSafeCents([exemptionCents, -reduction]));
  const tax = calculateForm6251Line7Tax(
    {
      amtTaxableExcessCents: Math.max(0, sumSafeCents([amti, -exemption])),
      taxableIncomeCents,
      netCapitalGainCents: form.netCapitalGainCents ?? 0,
      unrecapturedSection1250GainCents: form.unrecapturedSection1250GainCents,
      rate28GainCents: form.rate28GainCents,
      form2555StackingCents: form.form2555StackingCents,
    },
    federal,
    roundingMode,
    math,
  ).line7Cents;
  return Math.max(0, sumSafeCents([tax, -(form.amtForeignTaxCreditCents ?? 0)]));
}
