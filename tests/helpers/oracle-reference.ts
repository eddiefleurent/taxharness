import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import {
  referenceAmt,
  referenceEic,
  referenceForm2441Benefits,
  referenceForm2441Credit,
  referenceForm5695PartI,
  referenceForm5695PartII,
  referenceForm8962,
} from "./oracle-reference-amt-credits.js";
import {
  referenceHsa,
  referenceIraDeduction,
  referenceObbbDeductions,
  referenceScheduleA,
  referenceSection68Reduction,
} from "./oracle-reference-deductions.js";
import { bandNumerator, countAged, ltcgBands, mulRate, ordinaryBands, roundDiv, sumOf } from "./oracle-reference-math.js";
import { REFERENCE_STATUTORY, type RefStatus, type RefTaxYear, referenceYearParams } from "./oracle-reference-params.js";
import { referenceExtraYearParams } from "./oracle-reference-params-extra.js";

export type ReferenceDependentStatus = "none" | "supported" | "tax_year" | "payroll_alternative";

export interface ReferenceFederal {
  agiCents: number;
  deductionCents: number;
  obbbDeductionsCents: number;
  section68ReductionCents: number;
  hsaDeductionCents: number;
  hsaAdditionalTaxesCents: number;
  iraDeductionCents: number;
  qbiDeductionCents: number;
  taxableIncomeCents: number;
  netCapitalGainCents: number;
  incomeTaxCents: number;
  amtCents: number;
  priorYearAmtCreditUsedCents: number;
  foreignTaxCreditCents: number;
  form2441CreditCents: number;
  form5695CreditCents: number;
  earnedIncomeCreditCents: number;
  netPremiumTaxCreditCents: number;
  excessAptcRepaymentCents: number;
  seTaxCents: number;
  deductibleHalfSeTaxCents: number;
  niitCents: number;
  additionalMedicareTaxCents: number;
  allowedCapitalLossCents: number;
  capitalLossCarryforwardCents: number;
  childTaxCreditAndOdcCents: number;
  additionalChildTaxCreditCents: number;
  dependentStatus: ReferenceDependentStatus;
  totalTaxCents: number;
  totalPaymentsCents: number;
  refundOrOwedCents: number;
}

interface CreditOutcome {
  ctc: number;
  actc: number;
  status: ReferenceDependentStatus;
}

function childCredits(
  draft: TaxReturnInputDraft,
  taxYear: RefTaxYear,
  status: RefStatus,
  inputs: {
    agiCents: number;
    taxLimitCents: number;
    earnedWagesCents: number;
    scheduleCCents: number;
    halfSeCents: number;
    payrollTaxLine21Cents: number;
    eicAndExcessSsLine24Cents: number;
  },
): CreditOutcome {
  const dependents = draft.federalDependentCredits?.dependents ?? [];
  if (dependents.length === 0) return { ctc: 0, actc: 0, status: "none" };
  const children = dependents.filter((dependent) => dependent.qualifyingChildUnder17 === true).length;
  const others = dependents.length - children;
  const total = children * (taxYear < 2025 ? 200_000 : 220_000) + others * REFERENCE_STATUTORY.odcPerDependentCents;
  const excess = Math.max(0, inputs.agiCents - REFERENCE_STATUTORY.ctcPhaseoutCents[status]);
  const steps = Math.ceil(excess / REFERENCE_STATUTORY.ctcPhaseoutStepCents);
  const afterPhaseout = Math.max(0, total - steps * REFERENCE_STATUTORY.ctcPhaseoutReductionCents);
  if (afterPhaseout === 0) return { ctc: 0, actc: 0, status: "supported" };
  const nonrefundable = Math.min(afterPhaseout, Math.max(0, inputs.taxLimitCents));
  const unused = afterPhaseout - nonrefundable;
  const perChildCap = children * { 2022: 150_000, 2023: 160_000, 2024: 170_000, 2025: 170_000, 2026: 170_000 }[taxYear];
  if (unused === 0 || perChildCap === 0) return { ctc: nonrefundable, actc: 0, status: "supported" };
  const earned = Math.max(0, inputs.earnedWagesCents + inputs.scheduleCCents - inputs.halfSeCents);
  const aboveFloor = Math.max(0, earned - REFERENCE_STATUTORY.actcEarnedFloorCents);
  const earnedLimit = mulRate(aboveFloor, REFERENCE_STATUTORY.actcEarnedPercent, 100);
  const refundable = Math.min(unused, perChildCap);
  if (children >= 3 && earnedLimit < refundable) {
    const line23 = inputs.payrollTaxLine21Cents + inputs.halfSeCents;
    const line25 = Math.max(0, line23 - inputs.eicAndExcessSsLine24Cents);
    const line26 = Math.max(earnedLimit, line25);
    return { ctc: nonrefundable, actc: Math.min(refundable, line26), status: "supported" };
  }
  return { ctc: nonrefundable, actc: Math.min(refundable, earnedLimit), status: "supported" };
}

export function referenceFederal(draft: TaxReturnInputDraft): ReferenceFederal {
  const taxYear = draft.taxYear as RefTaxYear;
  const status: RefStatus = (draft.filingStatus ?? "mfj") as RefStatus;
  const params = referenceYearParams(taxYear);
  const extra = referenceExtraYearParams(taxYear);

  const w2s = (draft.w2s ?? []).filter((w2) => status === "mfj" || w2.owner !== "spouse");
  const primaryW2Wages = sumOf(w2s.filter((w2) => (w2.owner ?? "primary") === "primary").map((w2) => w2.box1WagesCents));
  const spouseW2Wages = status === "mfj" ? sumOf(w2s.filter((w2) => w2.owner === "spouse").map((w2) => w2.box1WagesCents)) : 0;
  const medicareWages = sumOf(w2s.map((w2) => w2.box5MedicareWagesCents ?? w2.box1WagesCents));
  const medicareWithheld = sumOf(w2s.map((w2) => w2.box6MedicareWithheldCents));
  const w2Withheld = sumOf(w2s.map((w2) => w2.box2FedWithheldCents));
  const scheduleCOwner = draft.scheduleCOwner ?? "primary";
  const ownerSsWages = sumOf(w2s.filter((w2) => (w2.owner ?? "primary") === scheduleCOwner).map((w2) => w2.box3SsWagesCents));

  const scheduleC = draft.scheduleCNetProfitCents ?? 0;
  const seBase = scheduleC > 0 ? mulRate(scheduleC, 9235, 10000) : 0;
  const hasSe = seBase >= 40000;
  const seNet = hasSe ? seBase : 0;
  const ssCap = Math.max(0, params.ssWageBaseCents - ownerSsWages);
  const seTax = hasSe ? mulRate(Math.min(seNet, ssCap), 124, 1000) + mulRate(seNet, 29, 1000) : 0;
  const halfSe = mulRate(seTax, 1, 2);

  const primarySe = scheduleCOwner === "primary" ? scheduleC : 0;
  const spouseSe = status === "mfj" && scheduleCOwner === "spouse" ? scheduleC : 0;
  const primaryHalfSe = scheduleCOwner === "primary" ? halfSe : 0;
  const spouseHalfSe = status === "mfj" && scheduleCOwner === "spouse" ? halfSe : 0;
  const form2441Benefits = referenceForm2441Benefits(draft, status, extra, {
    primaryEarnedCents: Math.max(0, primaryW2Wages + primarySe - primaryHalfSe),
    spouseEarnedCents: Math.max(0, spouseW2Wages + spouseSe - spouseHalfSe),
  });
  const wages = primaryW2Wages + spouseW2Wages + form2441Benefits.taxableEmployerBenefitsCents;

  const ints = draft.form1099Ints ?? [];
  const divs = draft.form1099Divs ?? [];
  const interest = sumOf(ints.map((i) => i.box1InterestCents)) + sumOf(ints.map((i) => i.box3UsTreasuryInterestCents));
  const taxExemptInterest = sumOf(ints.map((i) => i.box8TaxExemptInterestCents)) + sumOf(divs.map((d) => d.exemptInterestDividendsCents));
  const earlyPenalties = sumOf(ints.map((i) => i.box2EarlyWithdrawalPenaltyCents));
  const ordinaryDividends = sumOf(divs.map((d) => d.box1aOrdinaryDividendsCents));
  const qualifiedDividends = sumOf(divs.map((d) => Math.min(d.box1bQualifiedDividendsCents ?? 0, d.box1aOrdinaryDividendsCents)));
  const capitalGainDistributions = sumOf(divs.map((d) => d.box2aCapitalGainDistCents));
  const sec199aDividends = sumOf(divs.map((d) => d.section199aDividendsCents));
  const foreignTaxTotal = sumOf(divs.map((d) => d.box7ForeignTaxPaidCents));
  const fed1099Withheld = sumOf(ints.map((i) => i.box4FedWithheldCents)) + sumOf(divs.map((d) => d.box4FedWithheldCents));

  const lots = draft.capitalLots ?? [];
  const lotGain = (term: "short" | "long"): number =>
    lots
      .filter((lot) => lot.term === term)
      .reduce((acc, lot) => {
        const adjustment =
          lot.adjustmentCents ?? Math.min(lot.washSaleDisallowedCents ?? 0, Math.max(0, lot.costBasisCents - lot.proceedsCents));
        return acc + lot.proceedsCents - lot.costBasisCents + adjustment;
      }, 0);
  const netShortTerm = lotGain("short") + (draft.k1ShortTermCapitalGainCents ?? 0) - (draft.priorShortTermLossCarryforwardCents ?? 0);
  const netLongTerm =
    lotGain("long") +
    Math.max(0, draft.form4797Section1231GainCents ?? 0) +
    (draft.k1LongTermCapitalGainCents ?? 0) +
    capitalGainDistributions -
    (draft.priorLongTermLossCarryforwardCents ?? 0);
  const combinedCapital = netShortTerm + netLongTerm;
  const allowedCapital = Math.max(combinedCapital, -REFERENCE_STATUTORY.capitalLossLimitCents[status]);

  const hsa = referenceHsa(draft, status, extra);
  const gamblingWinnings = (draft.gamblingWinningsCents ?? 0) + sumOf((draft.formW2Gs ?? []).map((g) => g.box1GrossWinningsCents));
  const otherIncome = hsa.taxableIncomeCents + gamblingWinnings + (draft.additionalIncomeCents ?? 0);
  const adjustmentsBeforeIra = (draft.adjustmentsToIncomeCents ?? 0) + earlyPenalties + halfSe + hsa.deductionCents;
  const section1231OrdinaryLoss = Math.min(0, draft.form4797Section1231GainCents ?? 0);
  const incomeBeforeScheduleE = wages + interest + ordinaryDividends + allowedCapital + section1231OrdinaryLoss + scheduleC + otherIncome;
  const reportedScheduleE = draft.scheduleEOrdinaryIncomeCents ?? 0;
  let scheduleE = reportedScheduleE;
  if (reportedScheduleE < 0) {
    const isMfs = status === "mfs";
    const active = (draft.scheduleEActiveRentalParticipation ?? true) && (!isMfs || (draft.scheduleEMfsLivedApartAllYear ?? false));
    const maxAllowance = isMfs ? 1_250_000 : 2_500_000;
    const zeroAtMagi = isMfs ? 7_500_000 : 15_000_000;
    const halfSeAddBack = draft.taxYear <= 2025 ? halfSe : 0;
    const magiBeforeScheduleE = Math.max(0, incomeBeforeScheduleE - adjustmentsBeforeIra + halfSeAddBack);
    const allowance = active ? Math.min(maxAllowance, mulRate(Math.max(0, zeroAtMagi - magiBeforeScheduleE), 1, 2)) : 0;
    const deductibleLoss = Math.min(-reportedScheduleE, allowance);
    scheduleE = deductibleLoss === 0 ? 0 : -deductibleLoss;
  }
  const totalIncome = incomeBeforeScheduleE + scheduleE;
  const magiBeforeIra = totalIncome - adjustmentsBeforeIra;
  const iraDeductionCents = referenceIraDeduction(draft, status, extra, magiBeforeIra, {
    primaryCompCents: Math.max(0, primaryW2Wages + form2441Benefits.taxableEmployerBenefitsCents + Math.max(0, primarySe - primaryHalfSe)),
    spouseCompCents: Math.max(0, spouseW2Wages + Math.max(0, spouseSe - spouseHalfSe)),
  });
  const agi = totalIncome - adjustmentsBeforeIra - iraDeductionCents;

  const prefCapGain = netLongTerm > 0 && combinedCapital > 0 ? Math.min(netLongTerm, combinedCapital) : 0;
  const netCapitalGain = qualifiedDividends + prefCapGain;

  const computeQbi = (taxableBeforeQbi: number): number => {
    const threshold = params.qbiThresholdCents[status];
    const phaseIn = params.qbiPhaseInCents[status];
    const sstb = draft.qbiIsSstb ?? false;
    const excess = taxableBeforeQbi - threshold;
    const applicableNum = !sstb || excess <= 0 ? 1 : excess >= phaseIn ? 0 : phaseIn - excess;
    const applicableDen = !sstb || excess <= 0 ? 1 : phaseIn;
    const applied = (cents: number): number => mulRate(cents, applicableNum, applicableDen);
    const businessNet = applied(scheduleC - halfSe) - (draft.priorQbiLossCarryforwardCents ?? 0);
    const tentative = businessNet > 0 ? roundDiv(BigInt(businessNet), 5n) : 0;
    const w2Limited = applied(draft.qbiW2WagesCents ?? 0);
    const ubiaLimited = applied(draft.qbiUbiaCents ?? 0);
    const wageLimit = roundDiv(BigInt(w2Limited), 2n);
    const wageUbiaLimit = roundDiv(BigInt(w2Limited), 4n) + roundDiv(BigInt(ubiaLimited), 40n);
    const greater = Math.max(wageLimit, wageUbiaLimit);
    const phasedIn = excess > 0 && excess < phaseIn && tentative > greater ? tentative - mulRate(tentative - greater, excess, phaseIn) : 0;
    const businessComponent = excess <= 0 ? tentative : Math.max(Math.min(tentative, greater), phasedIn);
    const reitComponent = roundDiv(BigInt(sec199aDividends), 5n);
    const incomeLimit = roundDiv(BigInt(Math.max(0, taxableBeforeQbi - netCapitalGain)), 5n);
    const minimumQbi = taxYear >= 2026 && (draft.qbiMaterialParticipation ?? true) && businessNet >= 100_000 ? 40_000 : 0;
    return Math.max(minimumQbi, Math.min(businessComponent + reitComponent, incomeLimit));
  };

  const blindBoxes = (draft.primaryBlind ? 1 : 0) + (status === "mfj" && draft.spouseBlind ? 1 : 0);
  const agedBoxes = countAged(draft, 65, status) + blindBoxes;
  const standard = params.standardDeductionCents[status] + agedBoxes * extra.agedAdditionalCents[status];
  const obbbStd = referenceObbbDeductions(draft, status, agi, "standard", extra);
  const commonObbb = obbbStd.totalCents - obbbStd.nonItemizerCharityCents;
  const incomeBeforeItemizing = agi - commonObbb;
  const scheduleA = referenceScheduleA(draft, taxYear, status, agi, gamblingWinnings, extra);
  const itemizedBeforeSection68 = scheduleA ? scheduleA.itemizedBeforeSection68Cents : (draft.itemizedDeductionsCents ?? 0);
  const ordinaryTops = params.ordinaryTopsCents[status];
  const prelimSection68 = referenceSection68Reduction(taxYear, itemizedBeforeSection68, incomeBeforeItemizing, ordinaryTops);
  const itemizedQbi = prelimSection68 > 0 ? computeQbi(Math.max(0, incomeBeforeItemizing - itemizedBeforeSection68)) : undefined;
  const section68ReductionCents =
    itemizedQbi !== undefined
      ? referenceSection68Reduction(taxYear, itemizedBeforeSection68, incomeBeforeItemizing - itemizedQbi, ordinaryTops)
      : 0;
  const itemizedDeductions = itemizedBeforeSection68 - section68ReductionCents;
  const standardPath = standard + obbbStd.nonItemizerCharityCents;
  const useItemized =
    draft.electItemized === true || (status === "mfs" && draft.spouseItemizes === true) || itemizedDeductions > standardPath;
  const deductionUsed: "standard" | "itemized" = useItemized ? "itemized" : "standard";
  const deduction = useItemized ? itemizedDeductions : standard;
  const obbbDeductionsCents = useItemized ? commonObbb : obbbStd.totalCents;
  const qbiDeduction =
    useItemized && itemizedQbi !== undefined
      ? itemizedQbi
      : computeQbi(Math.max(0, agi - (useItemized ? itemizedBeforeSection68 : deduction) - obbbDeductionsCents));

  const taxableBeforeQbiFloor = agi - deduction - obbbDeductionsCents;
  const rawTaxableBeforeFloor = taxableBeforeQbiFloor - qbiDeduction;
  const taxableBeforeFloor = Math.max(Math.min(0, taxableBeforeQbiFloor), rawTaxableBeforeFloor);
  const taxable = Math.max(0, taxableBeforeFloor);

  const ltcgTops = params.ltcgTopsCents[status];
  const regularTax = roundDiv(bandNumerator(0, taxable, ordinaryBands(ordinaryTops)), 100n);
  const preferential = Math.min(taxable, netCapitalGain);
  const ordinaryPortion = taxable - preferential;
  const ordinaryTax = roundDiv(bandNumerator(0, ordinaryPortion, ordinaryBands(ordinaryTops)), 100n);
  const preferentialTax = roundDiv(bandNumerator(ordinaryPortion, taxable, ltcgBands(ltcgTops)), 100n);
  const incomeTax = preferential > 0 ? Math.min(regularTax, ordinaryTax + preferentialTax) : regularTax;

  const foreignTaxCredit = Math.min(foreignTaxTotal, incomeTax);
  const regularTaxAfterForeign = incomeTax - foreignTaxCredit;

  const amt = referenceAmt(draft, status, params, extra, {
    taxableBeforeFloorCents: taxableBeforeFloor,
    taxableIncomeCents: taxable,
    netCapitalGainCents: netCapitalGain,
    deductionUsed,
    deductionCents: deduction,
    saltCappedCents: scheduleA?.saltCappedCents ?? 0,
    otherTaxesCents: scheduleA?.otherTaxesCents ?? 0,
    section68ReductionCents: useItemized ? section68ReductionCents : 0,
    seniorDeductionCents: obbbStd.seniorCents,
    regularTaxAfterForeignCents: regularTaxAfterForeign,
    appliedForeignTaxCreditCents: foreignTaxCredit,
  });

  const form8962 = referenceForm8962(draft, status, agi, taxExemptInterest, extra);
  const taxAfterForeign = regularTaxAfterForeign + amt.amtCents + form8962.excessAptcRepaymentCents;
  const form2441CreditCents = referenceForm2441Credit(form2441Benefits, status, agi, taxAfterForeign, extra);
  const taxAfterCare = taxAfterForeign - form2441CreditCents;

  const eicEarned = wages + (status !== "mfj" && scheduleCOwner === "spouse" ? 0 : scheduleC) - halfSe;
  const eicInvestment =
    interest +
    taxExemptInterest +
    ordinaryDividends +
    Math.max(0, allowedCapital - Math.max(0, draft.form4797Section1231GainCents ?? 0)) +
    Math.max(0, scheduleE);
  const earnedIncomeCreditCents = referenceEic(draft, status, extra, {
    earnedIncomeCents: eicEarned,
    agiCents: agi,
    investmentIncomeCents: eicInvestment,
  });

  const form5695PartII = referenceForm5695PartII(draft, taxAfterCare, extra);
  const taxAfter5695PartII = taxAfterCare - form5695PartII;

  const lossRoom = Math.max(0, taxableBeforeFloor - allowedCapital);
  const capitalUsed = combinedCapital < 0 ? Math.min(-allowedCapital, lossRoom) : 0;
  const carryforward = combinedCapital < 0 ? -combinedCapital - capitalUsed : 0;

  const niiBase = Math.max(0, interest + ordinaryDividends + allowedCapital + scheduleE);
  const niit = mulRate(Math.min(niiBase, Math.max(0, agi - REFERENCE_STATUTORY.niitThresholdCents[status])), 38, 1000);
  const medicareThreshold = REFERENCE_STATUTORY.additionalMedicareThresholdCents[status];
  const additionalMedicareWageTax = mulRate(Math.max(0, medicareWages - medicareThreshold), 9, 1000);
  const additionalMedicareSeTax = mulRate(Math.max(0, seNet - Math.max(0, medicareThreshold - medicareWages)), 9, 1000);
  const additionalMedicare = additionalMedicareWageTax + additionalMedicareSeTax;
  const additionalWithheld = medicareWithheld > 0 ? Math.max(0, medicareWithheld - mulRate(medicareWages, 145, 10000)) : 0;
  const ssWithheld = sumOf(w2s.map((w2) => w2.socialSecurityTaxWithheldCents));
  const payrollTaxLine21 = Math.max(
    0,
    ssWithheld + medicareWithheld - additionalWithheld + additionalMedicareWageTax + mulRate(additionalMedicareSeTax, 1, 2),
  );

  const dependent = childCredits(draft, taxYear, status, {
    agiCents: agi,
    taxLimitCents: taxAfter5695PartII,
    earnedWagesCents: wages,
    scheduleCCents: scheduleC,
    halfSeCents: halfSe,
    payrollTaxLine21Cents: payrollTaxLine21,
    eicAndExcessSsLine24Cents: earnedIncomeCreditCents,
  });

  const taxAfterDependent = taxAfter5695PartII - dependent.ctc;
  const form5695PartI = referenceForm5695PartI(draft, taxYear, taxAfterDependent, extra);
  const form5695CreditCents = form5695PartII + form5695PartI;

  const form8801NetRegular =
    regularTaxAfterForeign - form2441CreditCents - form5695CreditCents - dependent.ctc + form8962.excessAptcRepaymentCents;
  const priorYearAmtCreditUsedCents = Math.min(
    amt.priorYearAmtCreditAvailableCents,
    Math.max(0, form8801NetRegular - amt.tentativeMinimumTaxCents),
  );

  const incomeTaxAfterCredits = taxAfterDependent - form5695PartI - priorYearAmtCreditUsedCents;
  const totalTax = incomeTaxAfterCredits + seTax + niit + additionalMedicare + hsa.additionalTaxesCents;
  const totalPayments =
    w2Withheld +
    fed1099Withheld +
    additionalWithheld +
    (draft.fedEstimatedPaymentsCents ?? 0) +
    dependent.actc +
    earnedIncomeCreditCents +
    form8962.netPremiumTaxCreditCents;

  return {
    agiCents: agi,
    deductionCents: deduction,
    obbbDeductionsCents,
    section68ReductionCents: useItemized ? section68ReductionCents : 0,
    hsaDeductionCents: hsa.deductionCents,
    hsaAdditionalTaxesCents: hsa.additionalTaxesCents,
    iraDeductionCents,
    qbiDeductionCents: qbiDeduction,
    taxableIncomeCents: taxable,
    netCapitalGainCents: netCapitalGain,
    incomeTaxCents: incomeTax,
    amtCents: amt.amtCents,
    priorYearAmtCreditUsedCents,
    foreignTaxCreditCents: foreignTaxCredit,
    form2441CreditCents,
    form5695CreditCents,
    earnedIncomeCreditCents,
    netPremiumTaxCreditCents: form8962.netPremiumTaxCreditCents,
    excessAptcRepaymentCents: form8962.excessAptcRepaymentCents,
    seTaxCents: seTax,
    deductibleHalfSeTaxCents: halfSe,
    niitCents: niit,
    additionalMedicareTaxCents: additionalMedicare,
    allowedCapitalLossCents: allowedCapital,
    capitalLossCarryforwardCents: carryforward,
    childTaxCreditAndOdcCents: dependent.ctc,
    additionalChildTaxCreditCents: dependent.actc,
    dependentStatus: dependent.status,
    totalTaxCents: totalTax,
    totalPaymentsCents: totalPayments,
    refundOrOwedCents: totalPayments - totalTax,
  };
}
