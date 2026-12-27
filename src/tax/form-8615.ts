import { calculateQdcgTax, calculateScheduleDTaxWorksheet } from "./brackets.js";
import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { form8615ParamsFor, type ReturnTaxParams, taxParamsFor } from "./core/params.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "./core/schemas.js";
import type { Form8615Input } from "./core/schemas-forms.js";
import { clampCents, line5WorksheetPreferential, prorateCents } from "./form-8615-worksheet.js";
export interface Form8615Result {
  applies: boolean;
  subjectToKiddieTax: boolean;
  parentInfoMissing: boolean;
  baseAmountCents: number;
  secondThresholdCents: number;
  line1UnearnedIncomeCents: number;
  line2StandardOrItemizedBaseCents: number;
  line3ExcessUnearnedIncomeCents: number;
  line4ChildTaxableIncomeCents: number;
  line5NetUnearnedIncomeCents: number;
  line6ParentTaxableIncomeCents: number;
  line7OtherChildrenNetUnearnedIncomeCents: number;
  line8ParentPlusChildrenTaxableIncomeCents: number;
  line9TaxOnLine8Cents: number;
  line10ParentTaxOnLine6Cents: number;
  line11TentativeParentTaxCents: number;
  line12aNetUnearnedPlusOtherChildrenCents: number;
  line12bChildShareNumeratorCents: number;
  line12bChildShareDenominatorCents: number;
  line13AllocableParentalTaxCents: number;
  line14ChildTaxAtChildRateBaseCents: number;
  line15TaxOnLine14Cents: number;
  line16Line13PlusLine15Cents: number;
  line17RegularTaxOnLine4Cents: number;
  line18FinalTaxCents: number;
  parentQualifiedDividendsAndLtcgCents: number;
  childQualifiedDividendsAndLtcgCents: number;
  childPreferentialInNetUnearnedCents: number;
  childQualifiedDividendsInNetUnearnedCents: number;
  childNetCapitalGainInNetUnearnedCents: number;
  parentPlusChildPreferentialOnLine8Cents: number;
  rateGainReviewRequired: boolean;
}
interface Form8615Args {
  input: Form8615Input;
  taxYear: TaxYear;
  childFilingStatus: FilingStatus;
  childParams: ReturnTaxParams;
  math: LineMath;
  totalIncomeCents: number;
  earnedIncomeCents: number;
  taxableIncomeCents: number;
  childQualifiedDividendsAndLtcgCents: number;
  childRegularTaxCents: number;
  useItemized: boolean;
  childQualifiedDividendsCents?: number;
  childNetCapitalGainCents?: number;
  childAgiCents?: number;
  childWorksheet3DeductionCents?: number;
  earlyWithdrawalPenaltyCents?: number;
  rate28GainCents?: number;
  unrecapturedSection1250GainCents?: number;
  qualifyingSurvivingSpouse?: boolean;
}
export function evaluateForm8615(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  sources: { scheduleCNetProfitCents: number; scheduleFNetProfitCents?: number; qualifiedDividendsCents?: number },
  adj: {
    totalIncomeCents: number;
    agiCents?: number;
    earlyWithdrawalPenaltyCents?: number;
    nolCarryforward?: { schedule1Line8aCents: number };
    form461?: { schedule1Line8pCents: number };
  },
  ded: {
    useItemized: boolean;
    netCapitalGainCents: number;
    scheduleDLine10Cents?: number;
    rate28GainCents?: number;
    unrecapturedSection1250GainCents?: number;
    scheduleA?: { itemizedDeductionsCents: number };
    deductionCents?: number;
    deductionUsed?: "standard" | "itemized";
  },
  wagesCents: number,
  taxableIncomeCents: number,
  incomeTaxCents: number,
): { result: Form8615Result; warnings: EngineWarning[]; ordinaryTaxCents: number; earnedIncomeCents: number } | undefined {
  if (!input.form8615) return undefined;
  const combinedPrefCents = Math.max(0, ded.netCapitalGainCents);
  const qualifiedDividendsCents = Math.min(combinedPrefCents, Math.max(0, sources.qualifiedDividendsCents ?? combinedPrefCents));
  const directlyConnectedCents = ded.useItemized ? (input.form8615.itemizedDeductionsDirectlyConnectedCents ?? 0) : 0;
  const itemizedTotalCents = ded.scheduleA?.itemizedDeductionsCents ?? ded.deductionCents ?? directlyConnectedCents;
  const worksheet3DeductionCents = ded.useItemized
    ? Math.max(0, sumSafeCents([itemizedTotalCents, -directlyConnectedCents]))
    : (ded.deductionCents ?? params.federal.standardDeductionCents);
  const computedEarnedIncomeCents = sumSafeCents([
    wagesCents,
    Math.max(0, sources.scheduleCNetProfitCents),
    Math.max(0, sources.scheduleFNetProfitCents ?? 0),
  ]);
  const earnedIncomeCents = input.form8615.earnedIncomeCents ?? Math.max(0, computedEarnedIncomeCents);
  const businessLossesCents = sumSafeCents([
    Math.max(0, -sources.scheduleCNetProfitCents),
    Math.max(0, -(sources.scheduleFNetProfitCents ?? 0)),
  ]);
  const incomeBeforeLossesCents = sumSafeCents([
    adj.totalIncomeCents,
    Math.max(0, sumSafeCents([businessLossesCents, -(adj.form461?.schedule1Line8pCents ?? 0)])),
    -(adj.nolCarryforward?.schedule1Line8aCents ?? 0),
  ]);
  const eval8615 = calculateForm8615({
    input: input.form8615,
    taxYear: input.taxYear,
    childFilingStatus: input.filingStatus,
    childParams: params,
    math,
    totalIncomeCents: incomeBeforeLossesCents,
    earnedIncomeCents: computedEarnedIncomeCents,
    taxableIncomeCents,
    childQualifiedDividendsAndLtcgCents: combinedPrefCents,
    childQualifiedDividendsCents: qualifiedDividendsCents,
    childNetCapitalGainCents: Math.max(0, sumSafeCents([combinedPrefCents, -qualifiedDividendsCents])),
    childAgiCents: adj.agiCents,
    childWorksheet3DeductionCents: worksheet3DeductionCents,
    earlyWithdrawalPenaltyCents: adj.earlyWithdrawalPenaltyCents ?? 0,
    rate28GainCents: ded.rate28GainCents ?? 0,
    unrecapturedSection1250GainCents: ded.unrecapturedSection1250GainCents ?? 0,
    qualifyingSurvivingSpouse: input.qualifyingSurvivingSpouse === true,
    childRegularTaxCents: incomeTaxCents,
    useItemized: ded.useItemized,
  });
  const regularSplit = calculateScheduleDTaxWorksheet(
    taxableIncomeCents,
    ded.netCapitalGainCents,
    ded.unrecapturedSection1250GainCents ?? 0,
    params,
    math.wholeDollar ? "wholeDollar" : "cents",
    ded.rate28GainCents ?? 0,
    ded.scheduleDLine10Cents,
  );
  const ordinaryTaxCents = sumSafeCents([regularSplit.ordinaryTaxCents, eval8615.result.line18FinalTaxCents, -incomeTaxCents]);
  return { ...eval8615, ordinaryTaxCents, earnedIncomeCents };
}
function isChildSubjectToKiddieTax(input: Form8615Input): boolean {
  if (input.childSubjectToKiddieTax !== undefined) return input.childSubjectToKiddieTax;
  if (input.atLeastOneParentAliveAtYearEnd === false) return false;
  const age = input.childAgeAtYearEnd;
  if (age === undefined) return false;
  if (age < 18) return true;
  if (age === 18) return input.earnedIncomeNotMoreThanHalfSupport === true;
  if (age < 24) return input.childFullTimeStudent === true && input.earnedIncomeNotMoreThanHalfSupport === true;
  return false;
}
function taxWithPreferential(args: {
  taxableCents: number;
  preferentialCents: number;
  rate28GainCents: number;
  unrecapturedSection1250GainCents: number;
  params: ReturnTaxParams;
  roundingMode: "wholeDollar" | "cents";
}): number {
  const preferential = clampCents(args.preferentialCents, 0, Math.max(0, args.taxableCents));
  if (args.rate28GainCents > 0 || args.unrecapturedSection1250GainCents > 0) {
    return calculateScheduleDTaxWorksheet(
      Math.max(0, args.taxableCents),
      preferential,
      Math.max(0, args.unrecapturedSection1250GainCents),
      args.params,
      args.roundingMode,
      Math.max(0, args.rate28GainCents),
    ).incomeTaxCents;
  }
  return calculateQdcgTax(Math.max(0, args.taxableCents), preferential, args.params, args.roundingMode).incomeTaxCents;
}
export function calculateForm8615(args: Form8615Args): { result: Form8615Result; warnings: EngineWarning[] } {
  const { input, math } = args;
  const yearParams = form8615ParamsFor(args.taxYear);
  const baseAmountCents = yearParams.baseAmountCents;
  const secondThresholdCents = yearParams.secondThresholdCents;
  const subjectToKiddieTax = isChildSubjectToKiddieTax(input);
  const earnedIncomeCents = input.earnedIncomeCents ?? Math.max(0, args.earnedIncomeCents);
  const earlyWithdrawalPenaltyCents = Math.max(0, args.earlyWithdrawalPenaltyCents ?? 0);
  const line1UnearnedIncomeCents = math.line(
    input.unearnedIncomeCents ?? Math.max(0, sumSafeCents([args.totalIncomeCents, -earnedIncomeCents, -earlyWithdrawalPenaltyCents])),
  );
  const line4ChildTaxableIncomeCents = math.line(Math.max(0, args.taxableIncomeCents));
  const itemizedDirectCents = args.useItemized ? math.line(input.itemizedDeductionsDirectlyConnectedCents ?? 0) : 0;
  const line2StandardOrItemizedBaseCents = args.useItemized
    ? Math.max(secondThresholdCents, sumSafeCents([baseAmountCents, itemizedDirectCents]))
    : secondThresholdCents;
  const line3ExcessUnearnedIncomeCents = Math.max(0, sumSafeCents([line1UnearnedIncomeCents, -line2StandardOrItemizedBaseCents]));
  const line5NetUnearnedIncomeCents = Math.min(line3ExcessUnearnedIncomeCents, line4ChildTaxableIncomeCents);
  const line17RegularTaxOnLine4Cents = args.childRegularTaxCents;
  const splitSupplied = args.childQualifiedDividendsCents !== undefined || args.childNetCapitalGainCents !== undefined;
  const childQualifiedDividendsRawCents = Math.max(0, args.childQualifiedDividendsCents ?? args.childQualifiedDividendsAndLtcgCents);
  const derivedNetCapitalGainCents = Math.max(
    0,
    sumSafeCents([args.childQualifiedDividendsAndLtcgCents, -childQualifiedDividendsRawCents]),
  );
  const childNetCapitalGainRawCents = splitSupplied ? Math.max(0, args.childNetCapitalGainCents ?? derivedNetCapitalGainCents) : 0;
  const childPreferentialRawCents = sumSafeCents([childQualifiedDividendsRawCents, childNetCapitalGainRawCents]);
  const childPreferentialCents = Math.min(line4ChildTaxableIncomeCents, Math.max(0, childPreferentialRawCents));
  const worksheet = line5WorksheetPreferential({
    qualifiedDividendsCents: childQualifiedDividendsRawCents,
    netCapitalGainCents: childNetCapitalGainRawCents,
    line1Cents: line1UnearnedIncomeCents,
    line2Cents: line2StandardOrItemizedBaseCents,
    line3Cents: line3ExcessUnearnedIncomeCents,
    line5Cents: line5NetUnearnedIncomeCents,
    baseCents: baseAmountCents,
    secondThresholdCents,
    directlyConnectedCents: itemizedDirectCents,
    agiCents: args.childAgiCents ?? Math.max(0, args.totalIncomeCents),
    worksheet3DeductionCents:
      args.childWorksheet3DeductionCents ??
      (args.useItemized ? 0 : (args.childParams.federal.standardDeductionCents ?? secondThresholdCents)),
    math,
  });
  const childQualifiedDividendsInNetUnearnedCents = worksheet.qualifiedDividendsCents;
  const childNetCapitalGainInNetUnearnedCents = worksheet.netCapitalGainCents;
  const childPreferentialInNetUnearnedCents = sumSafeCents([
    childQualifiedDividendsInNetUnearnedCents,
    childNetCapitalGainInNetUnearnedCents,
  ]);
  const parentQualifiedDividendsAndLtcgCents = math.line(input.parentQualifiedDividendsAndLtcgCents ?? 0);
  const line7OtherChildrenNetUnearnedIncomeCents = math.line(input.otherChildrenNetUnearnedIncomeCents ?? 0);
  const parentTaxableIncomeCents = input.parentTaxableIncomeCents === undefined ? 0 : math.line(input.parentTaxableIncomeCents);
  const siblingGains = input.otherChildrenPreferentialIncome;
  const siblingPreferentialCents = sumSafeCents([
    math.line(siblingGains?.qualifiedDividendsCents ?? 0),
    math.line(siblingGains?.netCapitalGainCents ?? 0),
  ]);
  const siblingRate28GainCents = math.line(siblingGains?.rate28GainCents ?? 0);
  const siblingUnrecaptured1250GainCents = math.line(siblingGains?.unrecapturedSection1250GainCents ?? 0);
  const parentInfoMissing = input.parentTaxableIncomeCents === undefined || input.parentFilingStatus === undefined;
  const filingJointReturn = args.childFilingStatus === "mfj" && args.qualifyingSurvivingSpouse !== true;
  const thresholdApplies =
    subjectToKiddieTax && !filingJointReturn && line1UnearnedIncomeCents > secondThresholdCents && line4ChildTaxableIncomeCents > 0;
  const applies = thresholdApplies;
  const parentRate28GainCents = math.line(Math.max(0, input.parentRate28GainCents ?? 0));
  const parentUnrecapturedSection1250GainCents = math.line(Math.max(0, input.parentUnrecapturedSection1250GainCents ?? 0));
  const rateGainReviewRequired = applies && (parentRate28GainCents > 0 || parentUnrecapturedSection1250GainCents > 0);
  const warnings: EngineWarning[] = [];
  if (applies && parentInfoMissing) {
    warnings.push({
      code: "FORM_8615_PARENT_INFO_MISSING",
      message:
        "Form 8615 applies but parent filing status or parent taxable income is missing; the child's regular tax is used until Form 8615 parent information is entered.",
    });
  }
  if (applies && line7OtherChildrenNetUnearnedIncomeCents > 0 && siblingGains === undefined) {
    warnings.push({
      code: "FORM_8615_SIBLING_PREFERENTIAL_REVIEW",
      message:
        "Form 8615 applies and other children have net unearned income, but their qualified dividends, net capital gain, and 28%/1250 rate gains were not supplied; enter the amounts included on line 7 (zero if none) before filing.",
    });
  }
  if (rateGainReviewRequired) {
    warnings.push({
      code: "FORM_8615_RATE_GAIN_REVIEW",
      message:
        "Form 8615 applies and the parent has 28% rate gain or unrecaptured section 1250 gain; review the Schedule D Tax Worksheet amounts used for the parent-rate tax before filing.",
    });
  }
  const line6ParentTaxableIncomeCents = applies && !parentInfoMissing ? parentTaxableIncomeCents : 0;
  const line8ParentPlusChildrenTaxableIncomeCents =
    applies && !parentInfoMissing
      ? sumSafeCents([line5NetUnearnedIncomeCents, line6ParentTaxableIncomeCents, line7OtherChildrenNetUnearnedIncomeCents])
      : 0;
  const parentPrefFullCents = Math.max(0, parentQualifiedDividendsAndLtcgCents);
  const parentPrefForLine10Cents = Math.min(line6ParentTaxableIncomeCents, parentPrefFullCents);
  const parentPlusChildPreferentialOnLine8Cents = Math.min(
    line8ParentPlusChildrenTaxableIncomeCents,
    sumSafeCents([parentPrefFullCents, childPreferentialInNetUnearnedCents, siblingPreferentialCents]),
  );
  const childRate28GainCents = clampCents(args.rate28GainCents ?? 0, 0, childNetCapitalGainRawCents);
  const childUnrecapturedSection1250GainCents = clampCents(args.unrecapturedSection1250GainCents ?? 0, 0, childNetCapitalGainRawCents);
  const childRateGainInNetShare = (totalCents: number): number => {
    if (totalCents <= 0 || childNetCapitalGainRawCents <= 0) return 0;
    return clampCents(prorateCents(totalCents, childNetCapitalGainInNetUnearnedCents, childNetCapitalGainRawCents, math), 0, totalCents);
  };
  const childRate28InLine5Cents = childRateGainInNetShare(childRate28GainCents);
  const childUnrecaptured1250InLine5Cents = childRateGainInNetShare(childUnrecapturedSection1250GainCents);
  const parentRate28ForLine9Cents = Math.min(parentPrefFullCents, parentRate28GainCents);
  const parentUnrecaptured1250ForLine9Cents = Math.min(
    Math.max(0, sumSafeCents([parentPrefFullCents, -parentRate28ForLine9Cents])),
    parentUnrecapturedSection1250GainCents,
  );
  const parentRate28ForLine10Cents = Math.min(parentPrefForLine10Cents, parentRate28GainCents);
  const parentUnrecaptured1250ForLine10Cents = Math.min(
    Math.max(0, sumSafeCents([parentPrefForLine10Cents, -parentRate28ForLine10Cents])),
    parentUnrecapturedSection1250GainCents,
  );
  const roundingMode = math.wholeDollar ? "wholeDollar" : "cents";
  let line9TaxOnLine8Cents = 0;
  let line10ParentTaxOnLine6Cents = 0;
  const parentFilingStatus = input.parentFilingStatus;
  if (applies && !parentInfoMissing && parentFilingStatus !== undefined) {
    const parentParams = taxParamsFor(args.taxYear, parentFilingStatus);
    line9TaxOnLine8Cents = taxWithPreferential({
      taxableCents: line8ParentPlusChildrenTaxableIncomeCents,
      preferentialCents: parentPlusChildPreferentialOnLine8Cents,
      rate28GainCents: sumSafeCents([parentRate28ForLine9Cents, childRate28InLine5Cents, siblingRate28GainCents]),
      unrecapturedSection1250GainCents: sumSafeCents([
        parentUnrecaptured1250ForLine9Cents,
        childUnrecaptured1250InLine5Cents,
        siblingUnrecaptured1250GainCents,
      ]),
      params: parentParams,
      roundingMode,
    });
    line10ParentTaxOnLine6Cents = taxWithPreferential({
      taxableCents: line6ParentTaxableIncomeCents,
      preferentialCents: parentPrefForLine10Cents,
      rate28GainCents: parentRate28ForLine10Cents,
      unrecapturedSection1250GainCents: parentUnrecaptured1250ForLine10Cents,
      params: parentParams,
      roundingMode,
    });
  }
  const line11TentativeParentTaxCents = Math.max(0, sumSafeCents([line9TaxOnLine8Cents, -line10ParentTaxOnLine6Cents]));
  const line12aNetUnearnedPlusOtherChildrenCents = sumSafeCents([line5NetUnearnedIncomeCents, line7OtherChildrenNetUnearnedIncomeCents]);
  const line12bChildShareNumeratorCents = line5NetUnearnedIncomeCents;
  const line12bChildShareDenominatorCents = line12aNetUnearnedPlusOtherChildrenCents > 0 ? line12aNetUnearnedPlusOtherChildrenCents : 1;
  const line13AllocableParentalTaxCents =
    applies && !parentInfoMissing && line12aNetUnearnedPlusOtherChildrenCents > 0
      ? math.roundRational(
          BigInt(line11TentativeParentTaxCents) * BigInt(line12bChildShareNumeratorCents),
          BigInt(line12bChildShareDenominatorCents),
        )
      : 0;
  const line14ChildTaxAtChildRateBaseCents = Math.max(0, sumSafeCents([line4ChildTaxableIncomeCents, -line5NetUnearnedIncomeCents]));
  const childPreferentialOutsideNetUnearnedCents = Math.max(
    0,
    Math.min(line14ChildTaxAtChildRateBaseCents, sumSafeCents([childPreferentialCents, -childPreferentialInNetUnearnedCents])),
  );
  const line15TaxOnLine14Cents =
    applies && !parentInfoMissing
      ? taxWithPreferential({
          taxableCents: line14ChildTaxAtChildRateBaseCents,
          preferentialCents: childPreferentialOutsideNetUnearnedCents,
          rate28GainCents: Math.max(0, sumSafeCents([childRate28GainCents, -childRate28InLine5Cents])),
          unrecapturedSection1250GainCents: Math.max(
            0,
            sumSafeCents([childUnrecapturedSection1250GainCents, -childUnrecaptured1250InLine5Cents]),
          ),
          params: args.childParams,
          roundingMode,
        })
      : 0;
  const line16Line13PlusLine15Cents = sumSafeCents([line13AllocableParentalTaxCents, line15TaxOnLine14Cents]);
  const line18FinalTaxCents =
    applies && !parentInfoMissing ? Math.max(line16Line13PlusLine15Cents, line17RegularTaxOnLine4Cents) : line17RegularTaxOnLine4Cents;
  const result: Form8615Result = {
    applies,
    subjectToKiddieTax,
    parentInfoMissing: applies ? parentInfoMissing : false,
    baseAmountCents,
    secondThresholdCents,
    line1UnearnedIncomeCents,
    line2StandardOrItemizedBaseCents,
    line3ExcessUnearnedIncomeCents,
    line4ChildTaxableIncomeCents,
    line5NetUnearnedIncomeCents,
    line6ParentTaxableIncomeCents,
    line7OtherChildrenNetUnearnedIncomeCents,
    line8ParentPlusChildrenTaxableIncomeCents,
    line9TaxOnLine8Cents,
    line10ParentTaxOnLine6Cents,
    line11TentativeParentTaxCents,
    line12aNetUnearnedPlusOtherChildrenCents,
    line12bChildShareNumeratorCents,
    line12bChildShareDenominatorCents,
    line13AllocableParentalTaxCents,
    line14ChildTaxAtChildRateBaseCents,
    line15TaxOnLine14Cents,
    line16Line13PlusLine15Cents,
    line17RegularTaxOnLine4Cents,
    line18FinalTaxCents,
    parentQualifiedDividendsAndLtcgCents,
    childQualifiedDividendsAndLtcgCents: childPreferentialCents,
    childPreferentialInNetUnearnedCents,
    childQualifiedDividendsInNetUnearnedCents,
    childNetCapitalGainInNetUnearnedCents,
    parentPlusChildPreferentialOnLine8Cents,
    rateGainReviewRequired,
  };
  return { result, warnings };
}
