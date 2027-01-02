import { businessInvestorFederalFields } from "./business-investor-breaks.js";
import { limitForm2441Credit } from "./core/form-2441.js";
import { makeLineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";
import type { StateModuleResolver } from "./core/state-types.js";
import { calculateFederalHouseholdCredits } from "./federal-household-credits.js";
import { calculateFederalOtherTaxes } from "./federal-other-taxes.js";
import { assembleFederalStateContext } from "./federal-state-context.js";
import { internationalOutcome } from "./foreign-assets.js";
import { parseReturnDraft } from "./form-1095a-coverage.js";
import { evaluateForm2210SafeHarbor, form2210EstimatedPaymentsCents } from "./form-2210.js";
import { buildReturnForm2210Inputs } from "./form-2210-schedule-ai.js";
import { calculateForm2555, expandForm2555, form2555RegularTax } from "./form-2555.js";
import { applyForm8801Credit, exposeForm6251, otherAmtPreferencesCentsFor, privateActivityBondInterestCentsFor } from "./form-6251.js";
import { evaluateForm8615 } from "./form-8615.js";
import { evaluateAmtWithExclusionItems, form8801Fields, isoDispositionWarnings } from "./form-8801.js";
import { evaluateForm8958FromEngine } from "./form-8958.js";
import { expandFormCollections } from "./form-collection-expansion.js";
import { amtForm6251Warnings, collectWarnings, normalizeStatutoryEmployeeW2s } from "./guards.js";
import { evaluateForm8962Credits } from "./household-credits.js";
import { individualBreakWarnings } from "./individual-break-warnings.js";
import { summarizeIndividualBreaks } from "./individual-breaks.js";
import { verifyInvariants, verifyStateWithholdingInvariants } from "./invariants.js";
import { applyScheduleJTax, specialCasesFederalFields } from "./irc-1341.js";
import { applyCappedIndependentIdcPreference } from "./oil-gas-breaks.js";
import { oilGasDeferralAmtPreferenceCents, reconcilePassiveOilGasAmt, resolveFederalIncomeAndDeductions } from "./oil-gas-fixed-point.js";
import { evaluatePassThroughBasis, passThroughBasisWarnings } from "./pass-through-basis.js";
import type { TaxCalculationResult } from "./results.js";
import { applyCapitalLossCarryforward, scheduleDReturnInput } from "./schedule-d.js";
import { expandReturnScheduleK1s, withScheduleK1Waterfall } from "./schedule-k1-routing.js";
import { evaluateStateReturns, stateScopeWarnings } from "./states/client.js";

export type { StateModuleResolver } from "./core/state-types.js";
export function calculateReturnWithState(
  rawInput: TaxReturnInputDraft,
  resolveStateModule: StateModuleResolver = () => undefined,
): TaxCalculationResult {
  const { input: raw, warnings: collectionWarnings } = expandFormCollections(parseReturnDraft(rawInput));
  const params = taxParamsFor(raw.taxYear, raw.filingStatus, raw.qualifyingSurvivingSpouse === true);
  const k1Expansion = expandReturnScheduleK1s(raw, params.includesSpouseWages);
  const sourceInput = expandForm2555(k1Expansion.input, params, makeLineMath(raw.roundingMode));
  const { input: rawIn, chain, rawChain, lotContext } = scheduleDReturnInput(sourceInput, params.includesSpouseWages);
  const input = normalizeStatutoryEmployeeW2s(rawIn, params.includesSpouseWages);
  const invariants = verifyInvariants(sourceInput);
  const warnings = collectWarnings(sourceInput, rawIn.w2s, params.includesSpouseWages, rawChain, lotContext, raw.scheduleK1s);
  const math = makeLineMath(input.roundingMode);
  const resolved = resolveFederalIncomeAndDeductions(input, params, math, chain, k1Expansion);
  const { sources, effectiveInput, wagesCents, adj, effSources, qcdDeductionGuard, dedEval } = resolved;
  const { taxableBeforeQbiCents, taxableIncomeBeforeFloorCents } = resolved;
  const { care, scheduleD, electiveDeferrals } = sources;
  warnings.push(...collectionWarnings, ...sources.sourceWarnings, ...adj.retirementWarnings, ...adj.warnings);
  const { earlyDistributionPenaltyCents, scheduleEOrdinaryIncomeCents, agiCents, totalIncomeCents, hsa } = adj;
  const { ded, irc1341 } = dedEval;
  const { netCapitalGainCents, deductionCents, obbbDeductions, obbbDeductionsCents, qbiDeductionCents } = ded;
  const clampedTaxableIncomeBeforeFloorCents = Math.max(Math.min(0, taxableBeforeQbiCents), taxableIncomeBeforeFloorCents);
  const taxableIncomeCents = Math.max(0, taxableIncomeBeforeFloorCents);
  applyCapitalLossCarryforward(scheduleD, clampedTaxableIncomeBeforeFloorCents);
  if (ded.unrecapturedSection1250GainCents > 0) scheduleD.unrecapturedSection1250GainCents = ded.unrecapturedSection1250GainCents;
  const { scheduleDLine10Cents, unrecapturedSection1250GainCents, rate28GainCents } = ded;
  const t = { taxableIncomeCents, netCapitalGainCents, unrecapturedSection1250GainCents, rate28GainCents, scheduleDLine10Cents };
  const baseTax = form2555RegularTax(input, params, math, t);
  const taxEval = applyScheduleJTax(input.scheduleJ, taxableIncomeCents, baseTax, params, input.roundingMode, math, ded);
  const { scheduleJ, ordinaryTaxCents, preferentialTaxCents, incomeTaxCents } = taxEval;
  warnings.push(...qcdDeductionGuard.warnings, ...ded.warnings, ...dedEval.warnings, ...taxEval.warnings);
  const form8615Eval = evaluateForm8615(input, params, math, effSources, adj, ded, wagesCents, taxableIncomeCents, incomeTaxCents);
  if (form8615Eval) warnings.push(...form8615Eval.warnings);
  const finalIncomeTaxCents = form8615Eval?.result.line18FinalTaxCents ?? incomeTaxCents;
  const other = calculateFederalOtherTaxes(effectiveInput, params, math, effSources, {
    agiCents,
    scheduleEOrdinaryIncomeCents,
    ...(adj.form8582 && { form8582: adj.form8582 }),
    investmentInterestCents: ded.useItemized ? ded.scheduleA?.investmentInterestCents : 0,
    niitAllocableStateTaxCents: ded.useItemized ? (ded.scheduleA?.niitAllocableStateTaxCents ?? 0) : 0,
    itemizedAfterSection68Cents: ded.useItemized ? (ded.scheduleA?.itemizedDeductionsCents ?? 0) : 0,
    totalIncomeCents,
    form1116Gross: resolved.form1116Gross,
    deductionCents: ded.form1116Line3aDeductionCents,
    ...(ded.form1116Itemized && { form1116Itemized: ded.form1116Itemized }),
    taxableIncomeBeforeFloorCents: clampedTaxableIncomeBeforeFloorCents,
    obbbDeductions,
    capitalGainRates: t,
    incomeTaxCents: finalIncomeTaxCents,
    preScheduleJIncomeTaxCents: form8615Eval?.result.line18FinalTaxCents ?? baseTax.incomeTaxCents,
    form1099Q: adj.form1099Q,
  });
  const { foreignCredit, regularTaxAfterForeignCreditCents, amtRegularTaxAfterForeignCreditCents, niitCents, otherTaxesSection } = other;
  const { additionalMedicareTaxCents, additionalMedicareWithheldCents, additionalMedicareWageTaxCents } = other;
  const { additionalMedicareSeTaxCents, ficaAdditionalMedicareWithheldCents } = other;
  const reconciledOilGas = reconcilePassiveOilGasAmt(sources, adj, warnings);
  const { tentativeAmt, exclusionTentativeMinimumTaxCents } = evaluateAmtWithExclusionItems(
    {
      isoBargainElementCents: input.isoBargainElementCents,
      privateActivityBondInterestCents: math.line(privateActivityBondInterestCentsFor(input)),
      qsbsAmtPreferenceCents: math.line(sources.qsbs?.totalAmtPreferenceCents ?? 0),
      otherAmtPreferencesCents: otherAmtPreferencesCentsFor(input, math, reconciledOilGas?.totalAmtPreferenceCents ?? 0),
      taxRefundCents: adj.taxableStateTaxRefundCents,
      independentProducerExcessIdcCents: reconciledOilGas?.independentProducerExcessIdcCents ?? 0,
      unrecapturedSection1250GainCents: ded.unrecapturedSection1250GainCents,
      rate28GainCents: ded.rate28GainCents,
      scheduleDLine10Cents,
      priorYearAmtCreditCents: input.priorYearAmtCreditCents,
      taxableIncomeBeforeFloorCents: clampedTaxableIncomeBeforeFloorCents,
      taxableIncomeCents,
      netCapitalGainCents,
      deductionUsed: ded.deductionUsed,
      deductionCents: ded.useItemized ? deductionCents : sumSafeCents([deductionCents, -ded.effectiveQualifiedDisasterLossCents]),
      saltCappedCents: ded.scheduleA?.saltCappedCents ?? 0,
      otherTaxesCents: ded.scheduleA?.otherTaxesCents ?? 0,
      section68ReductionCents: ded.useItemized ? ded.section68ReductionCents : 0,
      amtLine3aExcludedDeductionsCents: ded.amtForm1116ExcludedDeductionsCents,
      ...(ded.form1116Itemized && { form1116Itemized: ded.form1116Itemized }),
      seniorDeductionCents: obbbDeductions?.seniorDeductionCents,
      taxAfterForeignCreditCents: amtRegularTaxAfterForeignCreditCents,
      appliedForeignTaxCreditCents: foreignCredit.amtDirectCreditCents,
      amtForm1116Baskets: foreignCredit.amtForm1116Baskets,
      kiddieTaxApplies: form8615Eval?.result.applies === true,
      childEarnedIncomeCents: form8615Eval?.earnedIncomeCents ?? 0,
      form2555StackingCents: calculateForm2555(input, params, math)?.stackingCents ?? 0,
    },
    input,
    params,
    input.roundingMode,
    math,
    oilGasDeferralAmtPreferenceCents(reconciledOilGas),
  );
  const cappedIdcCents = tentativeAmt?.independentProducerIdcAmtPreferenceCents ?? 0;
  const oilGasBreaks = applyCappedIndependentIdcPreference(reconciledOilGas, cappedIdcCents, warnings);
  const amtCents = tentativeAmt?.amtCents ?? 0;
  const nontaxableSocialSecurityCents = Math.max(0, sumSafeCents([adj.socialSecurityGrossCents, -adj.socialSecurityTaxableCents]));
  const ptc = evaluateForm8962Credits(input, params, adj, sources.taxExemptInterestCents, math);
  const { form8962, netPremiumTaxCreditCents, excessAptcRepaymentCents } = ptc;
  warnings.push(...foreignCredit.warnings, ...other.niitWarnings, ...ptc.warnings);
  const taxAfterForeignCreditCents = sumSafeCents([regularTaxAfterForeignCreditCents, amtCents, excessAptcRepaymentCents]);
  const form2441 = limitForm2441Credit(care.result, params, agiCents, taxAfterForeignCreditCents, math);
  const childAndDependentCareCreditCents = form2441?.creditCents ?? 0;
  const hc = calculateFederalHouseholdCredits(input, params, math, effSources, {
    agiCents,
    wagesCents,
    taxAfterForeignCreditCents,
    childAndDependentCareCreditCents,
    foreignTaxCreditRequiresForm1116: foreignCredit.requiresForm1116Review,
    additionalMedicareWageTaxCents,
    additionalMedicareSeTaxCents,
    ficaAdditionalMedicareWithheldCents,
    nontaxableSocialSecurityCents,
    eicScheduleEInvestmentIncomeCents: adj.eicScheduleEInvestmentIncomeCents,
  });
  const { educationNonrefundableCreditCents, educationRefundableCreditCents, earnedIncomeCreditCents, saversCreditCents } = hc;
  const { scheduleRCreditCents, taxAfterSaversCreditCents, excessSocialSecurityCreditCents, dependentCredits } = hc;
  const { childTaxCreditAndOdcCents, additionalChildTaxCreditCents, adoptionNonrefundableCreditCents } = hc;
  const { adoptionRefundableCreditCents, form5695, mortgageInterestCreditCents } = hc;
  const form6251 =
    tentativeAmt &&
    applyForm8801Credit(
      tentativeAmt,
      sumSafeCents([
        regularTaxAfterForeignCreditCents,
        -childAndDependentCareCreditCents,
        -educationNonrefundableCreditCents,
        -saversCreditCents,
        -(form5695?.totalCreditCents ?? 0),
        -childTaxCreditAndOdcCents,
        -adoptionNonrefundableCreditCents,
        -mortgageInterestCreditCents,
        -scheduleRCreditCents,
        excessAptcRepaymentCents,
      ]),
    );
  const { priorYearAmtCreditUsedCents = 0, amtCreditCarryforwardOutCents = 0 } = form6251 ?? {};
  warnings.push(...hc.warnings, ...amtForm6251Warnings(amtCents, tentativeAmt, foreignCredit.amtForm1116Baskets));
  const federalIncomeTaxAfterCreditsCents = sumSafeCents([
    taxAfterSaversCreditCents,
    -(form5695?.totalCreditCents ?? 0),
    -childTaxCreditAndOdcCents,
    -adoptionNonrefundableCreditCents,
    -mortgageInterestCreditCents,
    -priorYearAmtCreditUsedCents,
  ]);
  const extraOtherTaxesCents = sumSafeCents([
    earlyDistributionPenaltyCents,
    adj.form5329 ? sumSafeCents([adj.form5329.totalAdditionalTaxCents, -adj.form5329.totalPartOneTaxCents]) : 0,
    hsa?.additionalTaxesCents ?? 0,
    otherTaxesSection.otherTaxesCents,
  ]);
  const totalTaxCents = sumSafeCents([
    federalIncomeTaxAfterCreditsCents,
    sources.seTaxCents,
    niitCents,
    additionalMedicareTaxCents,
    extraOtherTaxesCents,
  ]);
  const totalWithheldCents = sumSafeCents([sources.w2FedWithheldCents, sources.form1099FedWithheldCents, additionalMedicareWithheldCents]);
  const fedEstimatedPaymentsCents = math.line(form2210EstimatedPaymentsCents(input.form2210) ?? input.fedEstimatedPaymentsCents);
  const otherRefundableCreditsCents = sumSafeCents([
    earnedIncomeCreditCents,
    educationRefundableCreditCents,
    adoptionRefundableCreditCents,
    netPremiumTaxCreditCents,
    irc1341?.schedule3Line13zCreditCents ?? 0,
  ]);
  const totalPaymentsCents = sumSafeCents([
    totalWithheldCents,
    fedEstimatedPaymentsCents,
    excessSocialSecurityCreditCents,
    additionalChildTaxCreditCents,
    otherRefundableCreditsCents,
  ]);
  const refundOrOwedCents = totalPaymentsCents - totalTaxCents;
  const f2210In = buildReturnForm2210Inputs(input, params, {
    ...sources,
    ...ded,
    ...other,
    ...hc,
    totalTaxCents,
    otherRefundableCreditsCents,
    totalWithheldCents,
    estimatedPaymentsCents: fedEstimatedPaymentsCents,
    wagesCents,
    amtCents,
    otherTaxesCents: extraOtherTaxesCents,
    finalIncomeTaxCents,
    excessAptcRepaymentCents,
    federalIncomeTaxAfterCreditsCents,
  });
  const form2210Eval = evaluateForm2210SafeHarbor(input.form2210, f2210In, params, math);
  if (form2210Eval) warnings.push(...form2210Eval.warnings);
  const individualBreaks = summarizeIndividualBreaks({ ...adj, ...hc, ...sources, form5695 });
  const breakContext = { agiCents, magiBeforeStudentLoanCents: adj.magiBeforeStudentLoanCents, breaks: individualBreaks };
  warnings.push(...individualBreakWarnings(input, params, breakContext));
  const form8958Eval = evaluateForm8958FromEngine(input, sourceInput, input.state, math.line, sources, adj, wagesCents, totalWithheldCents);
  const federalContext = assembleFederalStateContext({
    input: effectiveInput,
    sources: { ...effSources, taxableIraAndPensionCents: adj.taxableIraAndPensionCents },
    adj,
    hsa,
    obbbDeductions,
    scheduleD,
    form2441,
    agiCents,
    taxableIncomeCents,
    taxableIncomeBeforeFloorCents,
    totalTaxCents,
    federalIncomeTaxBeforeCreditsCents: finalIncomeTaxCents,
    federalIncomeTaxAfterCreditsCents,
    netInvestmentIncomeCents: other.netInvestmentIncomeCents,
    niitCents,
    deductionCents,
    useItemized: ded.useItemized,
    stateScheduleA: ded.stateScheduleA,
    charitableDeductionCents: ded.charitableDeductionCents,
    casualtyAndDisasterLossCents: ded.casualtyAndDisasterLossCents,
    qbiDeductionCents,
    wagesCents,
    additionalMedicareTaxCents,
    totalIncomeCents,
    socialSecurityGrossCents: adj.socialSecurityGrossCents,
    socialSecurityTaxableCents: adj.socialSecurityTaxableCents,
    otherIncomeCents: adj.otherIncomeCents,
    earnedIncomeCredit: hc.earnedIncomeCredit,
    childAndDependentCareCreditCents,
    underSixCreditBaseCents: hc.underSixCreditBaseCents,
    dependentCredits,
    educationNonrefundableCreditCents,
    educationRefundableCreditCents,
    adoptionRefundableCreditCents,
    netPremiumTaxCreditCents,
    form6251,
    form8958: form8958Eval?.result,
  });
  const k1GiftCents = k1Expansion.unmergedCharitableCashCents;
  const { apportioned, stateOutput } = evaluateStateReturns(effectiveInput, k1GiftCents, federalContext, math, resolveStateModule);
  invariants.push(...verifyStateWithholdingInvariants(sourceInput, stateOutput.state, apportioned?.stateReturns, federalContext, math));
  const passThrough = evaluatePassThroughBasis(input);
  const income = [adj.taxableInterestCents, sources.ordinaryDividendsCents, scheduleD.allowableCapitalGainLossCents];
  const intl = internationalOutcome(input, params, math, income, { schedule8812: dependentCredits.schedule8812, obbbDeductions });
  warnings.push(...intl.warnings, ...stateScopeWarnings(input), ...(form8958Eval?.warnings ?? []));
  warnings.push(...passThroughBasisWarnings(passThrough), ...k1Expansion.warnings, ...isoDispositionWarnings(input));
  return {
    filingStatus: input.filingStatus,
    state: stateOutput.state,
    ...(apportioned && { stateReturns: apportioned.stateReturns }),
    federal: {
      taxYear: input.taxYear,
      roundingMode: input.roundingMode,
      wagesCents,
      ...(electiveDeferrals.result && { electiveDeferrals: electiveDeferrals.result }),
      taxableInterestCents: adj.taxableInterestCents,
      taxExemptInterestCents: sources.taxExemptInterestCents,
      ordinaryDividendsCents: sources.ordinaryDividendsCents,
      qualifiedDividendsCents: sources.qualifiedDividendsCents,
      taxableIraAndPensionCents: adj.taxableIraAndPensionCents,
      ...(adj.socialSecurityGrossCents > 0 && {
        socialSecurityGrossCents: adj.socialSecurityGrossCents,
        socialSecurityTaxableCents: adj.socialSecurityTaxableCents,
        ...(adj.socialSecurity.mfsLivedApart && { socialSecurityMfsLivedApart: true }),
        socialSecurityWorksheet: adj.socialSecurity.worksheet,
      }),
      ...(sources.gamblingWinningsTotalCents > 0 && { gamblingWinningsCents: sources.gamblingWinningsTotalCents }),
      ...(sources.unemploymentCompensationCents > 0 && { unemploymentCompensationCents: sources.unemploymentCompensationCents }),
      ...(input.alaskaPermanentFundDividendsCents && {
        alaskaPermanentFundDividendsCents: math.line(input.alaskaPermanentFundDividendsCents),
      }),
      ...(adj.taxableStateTaxRefundCents > 0 && { taxableStateTaxRefundCents: adj.taxableStateTaxRefundCents }),
      otherIncomeCents: adj.otherIncomeCents,
      scheduleD,
      form4797OrdinaryLossCents: sources.form4797OrdinaryLossCents,
      scheduleCNetProfitCents: sources.scheduleCNetProfitCents,
      ...(sources.hasScheduleCActivity && { hasScheduleCActivity: true }),
      scheduleEOrdinaryIncomeCents: adj.scheduleEOrdinaryIncomeCents,
      ...(adj.eicScheduleEInvestmentIncomeCents > 0 && { eicScheduleEInvestmentIncomeCents: adj.eicScheduleEInvestmentIncomeCents }),
      passiveLossAllowedCents: adj.passiveLossAllowedCents,
      passiveLossDisallowedCents: adj.passiveLossDisallowedCents,
      ...(hsa && { hsa }),
      ...(ded.scheduleA && { scheduleA: ded.scheduleA }),
      ...(ded.stateScheduleA && { stateScheduleA: ded.stateScheduleA }),
      ...(sources.form4562 && { form4562: sources.form4562 }),
      ...(ded.form4684 && { form4684: ded.form4684 }),
      ...(sources.involuntaryConversion && { involuntaryConversion: sources.involuntaryConversion }),
      ...(ded.form4952 && { form4952: ded.form4952 }),
      ...(adj.form8815 && { form8815: adj.form8815 }),
      ...(sources.qsbs && { qsbs: sources.qsbs }),
      ...(exposeForm6251(form6251, amtRegularTaxAfterForeignCreditCents) && { form6251 }),
      ...(sources.form6252 && { form6252: sources.form6252 }),
      ...businessInvestorFederalFields({ ...sources, ...(oilGasBreaks && { oilGasBreaks }) }, adj),
      ...passThrough,
      ...withScheduleK1Waterfall(k1Expansion, adj.form8582?.activities ?? [], adj.form461.excessBusinessLossCents, effectiveInput.k1s),
      ...specialCasesFederalFields(sources, adj, irc1341, scheduleJ),
      ...(adj.form8582 && { form8582: adj.form8582 }),
      ...(adj.form8606 && { form8606: adj.form8606 }),
      ...(adj.spouseForm8606 && { spouseForm8606: adj.spouseForm8606 }),
      ...(adj.form5329 && { form5329: adj.form5329 }),
      ...(sources.form8824 && { form8824: sources.form8824 }),
      ...(form2210Eval?.result && { form2210: form2210Eval.result }),
      ...(form8615Eval && { form8615: form8615Eval.result }),
      ...intl.fields,
      ...otherTaxesSection,
      ...(form2441 && { form2441 }),
      ...(hc.form8863 && { form8863: hc.form8863 }),
      ...(form8958Eval && { form8958: form8958Eval.result }),
      ...(form8962 && { form8962 }),
      ...(hc.earnedIncomeCredit && { earnedIncomeCredit: hc.earnedIncomeCredit }),
      ...(obbbDeductions && { obbbDeductions }),
      ...(individualBreaks && { individualBreaks }),
      ...(ded.qbiTrades && { qbiTrades: ded.qbiTrades }),
      seNetEarningsCents: sources.seNetEarningsCents,
      seTaxCents: sources.seTaxCents,
      deductibleHalfSeTaxCents: sources.deductibleHalfSeTaxCents,
      ...(sources.k1DeductibleHalfSeTaxCents > 0 && { k1DeductibleHalfSeTaxCents: sources.k1DeductibleHalfSeTaxCents }),
      earlyWithdrawalPenaltyCents: adj.earlyWithdrawalPenaltyCents,
      otherAdjustmentsCents: adj.otherAdjustmentsCents,
      section501c18dCents: adj.section501c18dCents,
      schedule1Line24fCents: adj.schedule1Line24fCents,
      totalIncomeCents,
      adjustmentsCents: adj.adjustmentsCents,
      agiCents,
      deductionUsed: ded.deductionUsed,
      deductionCents,
      qualifiedDisasterLossCents: ded.effectiveQualifiedDisasterLossCents,
      obbbDeductionsCents,
      qbiDeductionCents,
      qbiLossCarryforwardOutCents: ded.qbiLossCarryforwardOutCents,
      qbiSstbLossCarryforwardOutCents: ded.qbiSstbLossCarryforwardOutCents,
      ...(ded.qbiAboveThreshold && { qbiAboveThreshold: true }),
      taxableIncomeCents,
      ordinaryTaxCents: form8615Eval?.ordinaryTaxCents ?? ordinaryTaxCents,
      preferentialTaxCents,
      taxEvaluatedPreferentialWorksheet: Math.min(netCapitalGainCents, taxableIncomeCents) > 0,
      incomeTaxCents: finalIncomeTaxCents,
      amtCents,
      priorYearAmtCreditUsedCents,
      amtCreditCarryforwardOutCents,
      ...form8801Fields(form6251, exclusionTentativeMinimumTaxCents, amtRegularTaxAfterForeignCreditCents),
      earlyDistributionPenaltyCents,
      childAndDependentCareCreditCents,
      educationNonrefundableCreditCents,
      educationRefundableCreditCents,
      netPremiumTaxCreditCents,
      excessAptcRepaymentCents,
      earnedIncomeCreditCents,
      scheduleRCreditCents,
      ...(hc.scheduleR && { scheduleR: hc.scheduleR }),
      excessSocialSecurityCreditCents,
      dependentCredits,
      childTaxCreditAndOdcCents,
      additionalChildTaxCreditCents,
      totalTaxCents,
      totalWithheldCents,
      estimatedPaymentsCents: fedEstimatedPaymentsCents,
      totalPaymentsCents,
      refundOrOwedCents,
    },
    invariants,
    warnings: [...warnings, ...(apportioned?.warnings ?? stateOutput.state.warnings)],
    warningSources: { federal: [...warnings], multiState: apportioned?.multiStateWarnings ?? [] },
  };
}
