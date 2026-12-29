import { businessLossLimitationWarnings } from "./business-consistency-warnings.js";
import {
  applySingleBusinessScheduleCAdjustments,
  evaluateBusinessInvestorSources,
  seEligibleScheduleCProfits,
} from "./business-investor-breaks.js";
import { calculateCapitalLossSpecial } from "./capital-loss-special.js";
import { resolveGiftAnnuityScheduleDGain } from "./core/charitable-gifts.js";
import { evaluateForm2441Benefits } from "./core/form-2441.js";
import { evaluateElectiveDeferrals } from "./core/index.js";
import {
  combinedGamblingWinningsCents,
  form1098EStudentLoanInterestCents,
  infoReturnFederalWithheldCents,
  unemploymentCompensationCents,
  w2gGamblingWinningsCents,
} from "./core/info-return-totals.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { calculateSelfEmploymentTax, summarizeNecAndMisc, w2Box3MissingSeWarnings } from "./core/self-employment.js";
import { includedSsa1099s } from "./core/social-security.js";
import { disabilityPensionEarnedIncomeCents } from "./disability-retirement.js";
import { calculateScheduleF } from "./farm-schedule.js";
import { form2555ExcludedEarnedIncome } from "./form-2555.js";
import { ssTaxableTipsAndWagesByOwner } from "./form-4137-8919.js";
import { calculateForm4562 } from "./form-4562.js";
import { calculateForm4684Income } from "./form-4684.js";
import { calculateRetirementWithForm5329 } from "./form-5329.js";
import { calculateForm6252 } from "./form-6252.js";
import { calculateForm8396CurrentYear } from "./form-8396.js";
import { calculateForm8824 } from "./form-8824.js";
import { calculateSimplifiedForm8829 } from "./form-8829.js";
import { calculateHomeSaleExclusion } from "./home-sale-exclusion.js";
import { summarizeInvestmentIncome } from "./investment-income.js";
import { calculateInvoluntaryConversion, form4684GainOffsetsFor } from "./involuntary-conversion.js";
import { k1SeEarnings, k1SeSources, profitsWithK1Se } from "./k1-self-employment.js";
import { evaluateClergyTax } from "./occupation-rules.js";
import { applyOpportunityZones, opportunityZoneDeadlineWarnings } from "./opportunity-zones.js";
import { calculateQcd } from "./qcd.js";
import { applyQsbsToLots } from "./qsbs.js";
import { attachWashSaleChains, calculateScheduleD, section1231OrdinaryLossCents } from "./schedule-d.js";
import { applyForm4562ToK1s, k1Form4562Inputs } from "./schedule-k1.js";
import type { ExpandedScheduleK1s } from "./schedule-k1-routing.js";
import { buildSeEarningsSnapshot } from "./se-benefits.js";
import { evaluateStatutoryExclusions } from "./statutory-exclusions.js";
import { evaluateTraderMtm } from "./trader-mtm.js";
import type { WashSaleChainResult } from "./wash-sale-chains.js";
export function calculateFederalIncomeSources(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  chain?: WashSaleChainResult,
  oilGasTaxableBaseOverrideCents?: number,
  k1Expansion?: ExpandedScheduleK1s,
) {
  const { line } = math;
  const primaryW2WagesCents = line(sumSafeCents(input.w2s.filter((w) => w.owner !== "spouse").map((w) => w.box1WagesCents)));
  const spouseW2WagesCents = params.includesSpouseWages
    ? line(sumSafeCents(input.w2s.filter((w) => w.owner === "spouse").map((w) => w.box1WagesCents)))
    : 0;
  const w2WagesCents = line(sumSafeCents(input.w2s.map((w) => w.box1WagesCents)));
  const w2FedWithheldCents = line(sumSafeCents(input.w2s.map((w) => w.box2FedWithheldCents)));
  const electiveDeferrals = evaluateElectiveDeferrals(input, params, math);
  const inv = summarizeInvestmentIncome(input, line);
  const { taxableInterestCents, ordinaryDividendsCents, capitalGainDistributionsCents, collectibles28DistributionsCents } = inv;
  const retBase = {
    includesSpouseWages: params.includesSpouseWages,
    spouseForm8606: input.spouseForm8606,
    primaryAge: input.primaryAge,
    spouseAge: input.spouseAge,
    form5329Input: input.form5329,
    yearParams: params.federal.form5329,
  };
  const preQcdRetirement = calculateRetirementWithForm5329(input.form1099Rs, input.form8606, math, retBase);
  const qcdEval = calculateQcd(
    input,
    params,
    {
      grossIraDistributionsCents: preQcdRetirement.grossIraDistributionsCents,
      primaryTaxableIraCents: preQcdRetirement.primaryQcdEligibleIraCents,
      spouseTaxableIraCents: preQcdRetirement.spouseQcdEligibleIraCents,
    },
    math,
  );
  const retirement =
    qcdEval && qcdEval.result.excludedQcdCents > 0
      ? calculateRetirementWithForm5329(input.form1099Rs, input.form8606, math, {
          ...retBase,
          primaryQcdExcludedCents: qcdEval.result.primary.excludedQcdCents,
          spouseQcdExcludedCents: qcdEval.result.spouse?.excludedQcdCents ?? 0,
        })
      : preQcdRetirement;
  const necMisc = summarizeNecAndMisc(input, params, math);
  const biSources = evaluateBusinessInvestorSources(
    input,
    params,
    math,
    Math.max(
      0,
      oilGasTaxableBaseOverrideCents ??
        sumSafeCents([
          w2WagesCents,
          taxableInterestCents,
          ordinaryDividendsCents,
          necMisc.primarySeProfitCents,
          necMisc.spouseSeProfitCents,
        ]),
    ),
    oilGasTaxableBaseOverrideCents !== undefined,
  );
  const adjustedPrimarySeProfitBeforeDepCents = sumSafeCents([necMisc.primarySeProfitCents, biSources.primaryScheduleCDeltaCents]);
  const adjustedSpouseSeProfitBeforeDepCents = sumSafeCents([necMisc.spouseSeProfitCents, biSources.spouseScheduleCDeltaCents]);
  const adjustedScheduleCProfitBeforeDepCents = sumSafeCents([adjustedPrimarySeProfitBeforeDepCents, adjustedSpouseSeProfitBeforeDepCents]);
  const scheduleFEval = calculateScheduleF(input.scheduleF, params.includesSpouseWages, math);
  const scheduleFNetProfitCents = scheduleFEval?.result.line34NetFarmProfitCents ?? 0;
  const k1In = k1Form4562Inputs(input.k1s ?? [], k1Expansion, line);
  const form4562Eval = calculateForm4562(
    input.form4562,
    params,
    {
      defaultScheduleCOwner: input.scheduleCOwner,
      scheduleCNetProfitBefore179Cents: adjustedScheduleCProfitBeforeDepCents,
      w2WagesCents,
      scheduleFNetProfitCents,
      ...k1In,
    },
    math,
  );
  const k1After4562 = applyForm4562ToK1s(input, k1Expansion, k1In.k1Section179Cents, form4562Eval?.result.k1Section179AllowedByIndexCents);
  const dep = form4562Eval?.result;
  const primaryProfitAfterDepCents = sumSafeCents([adjustedPrimarySeProfitBeforeDepCents, -(dep?.primaryScheduleCDepreciationCents ?? 0)]);
  const spouseProfitAfterDepCents = sumSafeCents([adjustedSpouseSeProfitBeforeDepCents, -(dep?.spouseScheduleCDepreciationCents ?? 0)]);
  const form8829 = calculateSimplifiedForm8829(
    input.homeOffice,
    input.scheduleCOwner,
    primaryProfitAfterDepCents,
    spouseProfitAfterDepCents,
    params,
    math,
  );
  const primarySeProfitCents = sumSafeCents([primaryProfitAfterDepCents, -(form8829?.owner === "primary" ? form8829.deductionCents : 0)]);
  const spouseSeProfitCents = sumSafeCents([spouseProfitAfterDepCents, -(form8829?.owner === "spouse" ? form8829.deductionCents : 0)]);
  const scheduleCNetProfitCents = sumSafeCents([primarySeProfitCents, spouseSeProfitCents]);
  const { scheduleCBusinessProfits: unadjusted } = biSources;
  const businessProfits = applySingleBusinessScheduleCAdjustments(unadjusted, primarySeProfitCents, spouseSeProfitCents, dep, form8829);
  const form1099FedWithheldCents = line(
    sumSafeCents([
      sumSafeCents(input.form1099Ints.map((f) => f.box4FedWithheldCents)),
      sumSafeCents(input.form1099Divs.map((f) => f.box4FedWithheldCents)),
      retirement.fedWithheld1099RCents,
      necMisc.necAndMiscFedWithheldCents,
      infoReturnFederalWithheldCents(input),
      ...includedSsa1099s(input.ssa1099s, params.includesSpouseWages).map((s) => s.box6FederalTaxWithheldCents),
    ]),
  );
  const homeSaleEval = calculateHomeSaleExclusion(input.homeSale, params, math);
  const involuntaryConversionEval = calculateInvoluntaryConversion(input.involuntaryConversion, params, math, homeSaleEval?.result);
  const form4684Eval = calculateForm4684Income(
    input.form4684,
    params,
    math,
    form4684GainOffsetsFor(involuntaryConversionEval?.result, input.involuntaryConversion?.term ?? "long"),
  );
  const form6252Eval = calculateForm6252(input.form6252, math);
  const form8824Eval = calculateForm8824(
    input.form8824,
    math,
    input.form8824?.combinedSection121Exclusion && homeSaleEval
      ? { applicableCapCents: homeSaleEval.result.applicableCapCents }
      : undefined,
  );
  const combined121HandledBy8824 = Boolean(input.form8824?.combinedSection121Exclusion && homeSaleEval && form8824Eval);
  const homeConversion =
    homeSaleEval &&
    involuntaryConversionEval?.result.propertyType === "principal_residence" &&
    input.involuntaryConversion?.irc121ExclusionCents === undefined
      ? involuntaryConversionEval.result
      : undefined;
  const suppressHomeSaleOnScheduleD = combined121HandledBy8824 || homeConversion !== undefined;
  const form8396CurrentYear = calculateForm8396CurrentYear(input.form8396, params, math);
  const traderMtmEval = evaluateTraderMtm(input.capitalLots, input.traderMtm, math);
  const qsbsEval = applyQsbsToLots(traderMtmEval.nonMtmLots, params.filingStatus, params.taxYear, math);
  const ozEval = applyOpportunityZones(qsbsEval.lots, input.opportunityZones, math, params.taxYear);
  const cgaGain = resolveGiftAnnuityScheduleDGain(input, math);
  const capLossSpecialEval = calculateCapitalLossSpecial(input.worthlessSecurities, input.nonbusinessBadDebts, params.taxYear, math);
  const scheduleD = calculateScheduleD(
    { ...input, capitalLots: ozEval.lots },
    params,
    capitalGainDistributionsCents,
    math,
    suppressHomeSaleOnScheduleD ? 0 : (homeSaleEval?.result.taxableShortTermGainCents ?? 0),
    suppressHomeSaleOnScheduleD ? 0 : (homeSaleEval?.result.taxableLongTermGainCents ?? 0),
    {
      form6252ShortTermGainCents: form6252Eval?.result.recognizedShortTermGainCents ?? 0,
      form6252LongTermGainCents: form6252Eval?.result.recognizedLongTermGainCents ?? 0,
      form8824ShortTermGainCents: form8824Eval?.result.recognizedShortTermGainCents ?? 0,
      form8824LongTermGainCents: form8824Eval?.result.recognizedLongTermGainCents ?? 0,
      form6781ShortTermGainLossCents: biSources.form6781?.line8ShortTermGainLossCents ?? 0,
      form6781LongTermGainLossCents: biSources.form6781?.line9LongTermGainLossCents ?? 0,
      section1244ShortTermLossCents: biSources.section1244?.scheduleDShortTermLossCents ?? 0,
      section1244LongTermLossCents: biSources.section1244?.scheduleDLongTermLossCents ?? 0,
      involuntaryConversionShortTermGainCents: involuntaryConversionEval?.result.recognizedShortTermGainCents ?? 0,
      involuntaryConversionLongTermGainCents: involuntaryConversionEval?.result.recognizedLongTermGainCents ?? 0,
      capitalLossSpecialShortTermLossCents: capLossSpecialEval?.result.scheduleDShortTermLossCents ?? 0,
      capitalLossSpecialLongTermLossCents: capLossSpecialEval?.result.scheduleDLongTermLossCents ?? 0,
      form4684ShortTermGainCents: form4684Eval?.result.line15ShortTermPersonalGainCents ?? 0,
      form4684LongTermGainCents: form4684Eval?.result.line15LongTermPersonalGainCents ?? 0,
      form4684Section1231GainCents: form4684Eval?.result.sectionBLine39LongTermNetGainCents ?? 0,
      qofInclusionShortTermGainCents: ozEval.result?.scheduleDInclusionShortTermGainCents ?? 0,
      qofInclusionLongTermGainCents: ozEval.result?.scheduleDInclusionLongTermGainCents ?? 0,
      giftAnnuityShortTermGainCents: cgaGain.shortTermGainCents,
      giftAnnuityLongTermGainCents: cgaGain.longTermGainCents,
    },
  );
  if (chain) attachWashSaleChains(scheduleD, chain);
  const totalRate28SourceCents = sumSafeCents([
    line(qsbsEval.summary?.total28RateGainCents ?? 0),
    form6252Eval?.result.recognizedRate28GainCents ?? 0,
    collectibles28DistributionsCents,
  ]);
  if (totalRate28SourceCents > 0) {
    const netStLossCents = Math.max(0, -scheduleD.netShortTermGainLossCents);
    const priorLtLossCents = line(input.priorLongTermLossCarryforwardCents);
    const prefCapGainCents =
      scheduleD.netLongTermGainLossCents > 0 && scheduleD.combinedCapitalGainLossCents > 0
        ? Math.min(scheduleD.netLongTermGainLossCents, scheduleD.combinedCapitalGainLossCents)
        : 0;
    const rate28GainCents = Math.min(
      prefCapGainCents,
      Math.max(0, sumSafeCents([totalRate28SourceCents, -netStLossCents, -priorLtLossCents])),
    );
    if (rate28GainCents > 0) scheduleD.rate28GainCents = rate28GainCents;
  }
  const form4797OrdinaryLossCents = sumSafeCents([
    section1231OrdinaryLossCents(input, math, form4684Eval?.result.sectionBLine39LongTermNetGainCents ?? 0),
    form4684Eval?.result.sectionBLine31NetShortTermCents ?? 0,
    form4684Eval?.result.sectionBLine38aNetLongTermBusinessCents ?? 0,
    biSources.section1244?.form4797OrdinaryLossCents ?? 0,
    traderMtmEval.result?.netOrdinaryGainLossCents ?? 0,
    form6252Eval?.result.ordinaryRecaptureCents ?? 0,
    form8824Eval?.result.ordinaryRecaptureCents ?? 0,
  ]);
  const clergyEval = evaluateClergyTax(input.clergyTax, params.includesSpouseWages, math);
  const statutoryExclusionsEval = evaluateStatutoryExclusions(input.statutoryExclusions, math);
  const primaryFarmProfitCents = scheduleFEval?.result.owner === "primary" ? scheduleFNetProfitCents : 0;
  const spouseFarmProfitCents = scheduleFEval?.result.owner === "spouse" ? scheduleFNetProfitCents : 0;
  const primaryClergyHousingCents = clergyEval?.result.owner === "primary" ? clergyEval.result.seHousingAllowanceIncludedCents : 0;
  const spouseClergyHousingCents = clergyEval?.result.owner === "spouse" ? clergyEval.result.seHousingAllowanceIncludedCents : 0;
  const primaryClergySeExempt = clergyEval?.result.owner === "primary" && clergyEval.result.seExempt;
  const spouseClergySeExempt = clergyEval?.result.owner === "spouse" && clergyEval.result.seExempt;
  const exemptProfitCents =
    input.clergyTax?.ministerialScheduleCProfitCents !== undefined ? line(input.clergyTax.ministerialScheduleCProfitCents) : undefined;
  const k1Se = k1SeEarnings(k1After4562.effectiveInput.k1s ?? [], params.includesSpouseWages, line);
  const sePriorSsWages = ssTaxableTipsAndWagesByOwner(input, params, math);
  const seAdjustments = {
    primaryFarmProfitCents,
    spouseFarmProfitCents,
    primaryClergyHousingCents,
    spouseClergyHousingCents,
    primaryClergySeExempt,
    spouseClergySeExempt,
    ...(primaryClergySeExempt && exemptProfitCents !== undefined && { primaryExemptProfitCents: exemptProfitCents }),
    ...(spouseClergySeExempt && exemptProfitCents !== undefined && { spouseExemptProfitCents: exemptProfitCents }),
  };
  const seSchedC = seEligibleScheduleCProfits(primarySeProfitCents, spouseSeProfitCents, biSources, necMisc);
  const [sePrimaryProfit, seSpouseProfit] = profitsWithK1Se(k1Se, seSchedC[0], seSchedC[1]);
  const se = calculateSelfEmploymentTax(input, params, sePrimaryProfit, seSpouseProfit, math, sePriorSsWages, seAdjustments);
  const seEarnings = buildSeEarningsSnapshot(
    { primarySeProfitCents, spouseSeProfitCents, primaryFarmProfitCents, spouseFarmProfitCents, ...k1Se },
    se,
    params.includesSpouseWages,
    businessProfits,
  );
  const care = evaluateForm2441Benefits(
    input,
    params,
    {
      seEarnings,
      primaryDisabilityPensionCents: disabilityPensionEarnedIncomeCents(input, params, math, "primary"),
      spouseDisabilityPensionCents: disabilityPensionEarnedIncomeCents(input, params, math, "spouse"),
      ...form2555ExcludedEarnedIncome(input, params, math),
    },
    math,
  );
  return {
    unemploymentCompensationCents: line(unemploymentCompensationCents(input)),
    w2gGamblingWinningsCents: line(w2gGamblingWinningsCents(input)),
    gamblingWinningsTotalCents: line(combinedGamblingWinningsCents(input)),
    form1098EStudentLoanInterestCents: line(form1098EStudentLoanInterestCents(input)),
    primaryW2WagesCents,
    spouseW2WagesCents,
    w2WagesCents,
    w2FedWithheldCents,
    electiveDeferrals,
    wagesBeforeTipsCents: sumSafeCents([
      w2WagesCents,
      care.result?.taxableEmployerBenefitsCents ?? 0,
      electiveDeferrals.result?.totalTaxableExcessAddBackCents ?? 0,
      clergyEval?.result.taxableExcessHousingAllowanceCents ?? 0,
    ]),
    sourceWarnings: [
      ...electiveDeferrals.warnings,
      ...(homeSaleEval?.warnings ?? []),
      ...(involuntaryConversionEval?.warnings ?? []),
      ...(form4684Eval?.warnings ?? []),
      ...(form6252Eval?.warnings ?? []),
      ...(form8824Eval?.warnings ?? []),
      ...(form4562Eval?.warnings ?? []),
      ...k1After4562.warnings,
      ...qsbsEval.warnings,
      ...ozEval.warnings,
      ...opportunityZoneDeadlineWarnings(ozEval.result, params.taxYear),
      ...(capLossSpecialEval?.warnings ?? []),
      ...traderMtmEval.warnings,
      ...biSources.warnings,
      ...businessLossLimitationWarnings(input, businessProfits, scheduleFNetProfitCents, params.includesSpouseWages),
      ...(scheduleFEval?.warnings ?? []),
      ...(clergyEval?.warnings ?? []),
      ...(statutoryExclusionsEval?.warnings ?? []),
      ...care.warnings,
      ...w2Box3MissingSeWarnings(input, params, sePrimaryProfit, seSpouseProfit, math, sePriorSsWages, seAdjustments),
    ],
    usTreasuryInterestCents: inv.usTreasuryInterestCents,
    taxableInterestCents,
    taxExemptInterestCents: inv.taxExemptInterestCents,
    ordinaryDividendsCents,
    qualifiedDividendsCents: inv.qualifiedDividendsCents,
    totalRate28SourceCents,
    unrecaptured1250DistributionsCents: inv.unrecaptured1250DistributionsCents,
    section199aDividendsCents: inv.section199aDividendsCents,
    foreignTaxCreditCents: inv.foreignTaxCreditCents,
    usTreasuryDividendCents: inv.usTreasuryDividendCents,
    grossIraDistributionsCents: retirement.grossIraDistributionsCents,
    primaryTaxableIraDistributionCents: retirement.primaryTaxableIraDistributionCents,
    spouseTaxableIraDistributionCents: retirement.spouseTaxableIraDistributionCents,
    qcdEval,
    taxableIraAndPensionCents: retirement.taxableIraAndPensionCents,
    earlyDistributionPenaltyCents: retirement.earlyDistributionPenaltyCents,
    earlyDistribution10PctBaseCents: retirement.earlyDistribution10PctBaseCents,
    earlyDistribution25PctBaseCents: retirement.earlyDistribution25PctBaseCents,
    form8606: retirement.form8606,
    spouseForm8606: retirement.spouseForm8606,
    publicSafety402l: retirement.publicSafety402l,
    form5329: retirement.form5329,
    necMisc,
    scheduleF: scheduleFEval?.result,
    scheduleFNetProfitCents,
    primaryFarmProfitCents,
    spouseFarmProfitCents,
    clergyTax: clergyEval?.result,
    statutoryExclusions: statutoryExclusionsEval?.result,
    scheduleCBreaks: biSources.scheduleCBreaks,
    form6781: biSources.form6781,
    section1244: biSources.section1244,
    section1045: qsbsEval.section1045,
    opportunityZones: ozEval.result,
    capitalLossSpecial: capLossSpecialEval?.result,
    traderMtm: traderMtmEval.result,
    oilGasBreaks: biSources.oilGasBreaks,
    standaloneOilGasRoyaltyNetCents: biSources.standaloneOilGasRoyaltyNetCents,
    standalonePassiveOilGasWorkingInterests: biSources.standalonePassiveOilGasWorkingInterests,
    form4562: form4562Eval?.result,
    form4562Warnings: form4562Eval?.warnings ?? [],
    effectiveInput: k1After4562.effectiveInput,
    form8829,
    primarySeProfitCents,
    spouseSeProfitCents,
    scheduleCNetProfitCents,
    hasScheduleCActivity:
      necMisc.hasScheduleCActivity ||
      Boolean(biSources.oilGasBreaks?.properties.some((p) => p.source === "standalone" && p.nonpassiveWorkingInterest)),
    form1099FedWithheldCents,
    scheduleD,
    scheduleDLots: ozEval.lots,
    netLongTermGainLossCents: scheduleD.netLongTermGainLossCents,
    combinedCapitalGainLossCents: scheduleD.combinedCapitalGainLossCents,
    allowableCapitalGainLossCents: scheduleD.allowableCapitalGainLossCents,
    form4797OrdinaryLossCents,
    seEarnings,
    ...se,
    ...k1SeSources(se, k1Se, { primarySeProfitCents, spouseSeProfitCents, primaryFarmProfitCents, spouseFarmProfitCents }),
    care,
    retirementWarnings: retirement.warnings,
    homeSale: homeSaleEval?.result,
    homeSaleRecognizedLongTermCents: combined121HandledBy8824
      ? 0
      : homeConversion
        ? homeConversion.recognizedLongTermGainCents
        : (homeSaleEval?.result.taxableLongTermGainCents ?? 0),
    involuntaryConversion: involuntaryConversionEval?.result,
    form4684: form4684Eval?.result,
    homeSaleWarnings: [...(homeSaleEval?.warnings ?? []), ...(form6252Eval?.warnings ?? []), ...(form8824Eval?.warnings ?? [])],
    form6252: form6252Eval?.result,
    form8824: form8824Eval?.result,
    qsbs: qsbsEval.summary,
    form8396CurrentYear,
  };
}
