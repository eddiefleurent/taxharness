import { resolveForm2555MagiContext, resolveTerritoryExclusionMagiContext } from "./core/index.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { ScheduleAInputSchema, type TaxReturnInput } from "./core/schemas.js";
import { federalStandardDeductionFor } from "./core/standard-deduction.js";
import type { StateFederalScheduleAContext } from "./core/state-types.js";
import { scaleItemizedInterestForSection68 } from "./form-1116-interest.js";
import { type Form4684Result, finalizeForm4684Deductions } from "./form-4684.js";
import type { QbiDeduction } from "./form-8995a.js";
import type { EngineWarning } from "./guards.js";
import type { ScheduleALtcContext } from "./health-exclusions.js";
import { calculateObbbDeductions } from "./obbb-deductions.js";
import {
  calculateScheduleA,
  hasEnteredScheduleAEntries,
  limitItemizedDeductions,
  limitNiitAllocableDeductions,
  type ScheduleALine16Extras,
  type ScheduleAResult,
  scheduleAWarnings,
} from "./schedule-a.js";

function buildStateScheduleAContext(
  scheduleAInput: NonNullable<TaxReturnInput["scheduleA"]>,
  scheduleA: ScheduleAResult | undefined,
  gamblingWinningsCents: number,
  math: LineMath,
  ltcContext?: ScheduleALtcContext,
): StateFederalScheduleAContext | undefined {
  if (!scheduleA) return undefined;
  const { line } = math;
  const seHealthLtcUsedTotalCents = sumSafeCents([
    Math.max(0, line(ltcContext?.seHealthLtcUsedPrimaryCents ?? 0)),
    Math.max(0, line(ltcContext?.seHealthLtcUsedSpouseCents ?? 0)),
  ]);
  const qualifiedBoatOrRv = scheduleA.secondHomeBoatOrRvQualified ? scheduleAInput.secondHomeBoatOrRv : undefined;
  return {
    grossMedicalCents: sumSafeCents([line(scheduleAInput.medicalExpensesCents), scheduleA.medicalAdditions.totalAdditionalMedicalCents]),
    ltcAllowedCents: scheduleA.medicalAdditions.ltcAllowedCents,
    ltcQualifiedEnteredCents: Math.max(
      0,
      sumSafeCents([
        sumSafeCents(
          (scheduleAInput.longTermCarePremiums ?? []).filter((item) => item.qualifiedContract).map((item) => line(item.premiumsPaidCents)),
        ),
        -seHealthLtcUsedTotalCents,
      ]),
    ),
    homeImprovementsAllowedCents: scheduleA.medicalAdditions.homeImprovementsAllowedCents,
    medicalDeductibleCents: scheduleA.medicalDeductibleCents,
    mortgageInterestCents: scheduleA.mortgageInterestCents,
    mortgageInterestBeforeMccCents: sumSafeCents([scheduleA.mortgageInterestCents, scheduleA.mortgageInterestCreditReductionCents]),
    mortgageInterestCreditReductionCents: scheduleA.mortgageInterestCreditReductionCents,
    secondHomeBoatOrRvQualified: scheduleA.secondHomeBoatOrRvQualified,
    secondHomeBoatOrRvQualifiedInterestCents: line(qualifiedBoatOrRv?.interestCents ?? 0),
    secondHomeBoatOrRvAverageBalanceCents: line(qualifiedBoatOrRv?.averageBalanceCents ?? 0),
    investmentInterestCents: scheduleA.investmentInterestCents,
    charitableCashCents: sumSafeCents([line(scheduleAInput.charitableCashCents), scheduleA.specializedCharity.additionalCash60Cents]),
    charitableNonCashCents: sumSafeCents([
      line(scheduleAInput.charitableNonCashCents),
      scheduleA.specializedCharity.additionalNonCash30Cents,
      scheduleA.specializedCharity.additionalNonCash50Cents,
    ]),
    charitableVolunteerMileageCents: scheduleA.specializedCharity.volunteerMileageCents,
    charitableDeductibleCents: sumSafeCents([
      scheduleA.charitableCashDeductibleCents,
      scheduleA.charitableNonCashDeductibleCents,
      scheduleA.charitableConservationDeductibleCents,
    ]),
    otherTaxesCents: scheduleA.otherTaxesCents,
    gamblingLossesCents: scheduleA.gamblingLossesCents,
    gamblingLossesUncappedBy90PctCents: Math.min(line(scheduleAInput.gamblingLossesCents ?? 0), line(gamblingWinningsCents)),
    otherItemizedCents: scheduleA.otherItemizedCents,
  };
}

export function selectDeductions(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  agiCents: number,
  qbiAt: (taxableIncomeBeforeQbiCents: number) => QbiDeduction,
  math: LineMath,
  seHealthInsuranceDeductionCents = 0,
  mccInterestReductionCents = 0,
  investmentInterestCents = 0,
  scheduleCNetProfitCents?: number,
  deductibleHalfSeTaxCents?: number,
  w2WagesCents?: number,
  line16Extras?: ScheduleALine16Extras,
  preAgiForm4684?: Form4684Result,
  ltcContext?: ScheduleALtcContext,
  scheduleFNetProfitCents?: number,
  unmergedK1CharitableCashCents = 0,
) {
  const { line } = math;
  const warnings: EngineWarning[] = [];
  const obbbEval = calculateObbbDeductions(input, params, agiCents, "standard", math, unmergedK1CharitableCashCents);
  const standardCharityCents = obbbEval.result?.nonItemizerCharitableDeductionCents ?? 0;
  const commonObbbCents = sumSafeCents([obbbEval.result?.totalDeductionCents ?? 0, -standardCharityCents]);
  const incomeBeforeItemizingCents = sumSafeCents([agiCents, -commonObbbCents]);
  const hasLine16Extras =
    (line16Extras?.impairmentRelatedWorkExpensesCents ?? 0) > 0 ||
    (line16Extras?.irc1341DeductionCents ?? 0) > 0 ||
    (line16Extras?.excessEducatorExpensesCents ?? 0) > 0;
  const baseScheduleAInput =
    input.scheduleA ??
    (input.itemizedDeductionsCents === 0 && (investmentInterestCents > 0 || hasLine16Extras) ? ScheduleAInputSchema.parse({}) : undefined);
  const adjustedScheduleAInput =
    baseScheduleAInput && seHealthInsuranceDeductionCents > 0
      ? {
          ...baseScheduleAInput,
          medicalExpensesCents: Math.max(0, sumSafeCents([baseScheduleAInput.medicalExpensesCents, -seHealthInsuranceDeductionCents])),
        }
      : baseScheduleAInput;
  const section911AddBackCents = resolveForm2555MagiContext(input, math).totalSection911AddBackCents;
  const territoryAddBackCents = resolveTerritoryExclusionMagiContext(input, math).totalTerritoryAddBackCents;
  const gamblingWinningsCents = sumSafeCents([
    input.gamblingWinningsCents ?? 0,
    sumSafeCents(input.formW2Gs.map((f) => f.box1GrossWinningsCents)),
  ]);
  const scheduleABeforeLimit = adjustedScheduleAInput
    ? calculateScheduleA(
        adjustedScheduleAInput,
        agiCents,
        params,
        math,
        agiCents,
        mccInterestReductionCents,
        investmentInterestCents,
        gamblingWinningsCents,
        line16Extras,
        { primaryAge: input.primaryAge, spouseAge: input.spouseAge, ...ltcContext },
        section911AddBackCents,
        territoryAddBackCents,
      )
    : undefined;
  if (input.scheduleA) {
    warnings.push(...scheduleAWarnings(input.scheduleA, params, math));
    const form8396PaidCents = line(input.form8396?.mortgageInterestPaidCents ?? 0);
    const hasScheduleAMortgageInterest = line(input.scheduleA.mortgageInterestCents) > 0;
    if (form8396PaidCents > 0 && !hasScheduleAMortgageInterest && hasEnteredScheduleAEntries(input.scheduleA)) {
      const creditReductionCents = Math.max(0, line(mccInterestReductionCents));
      const deductibleBalanceCents = Math.max(0, sumSafeCents([form8396PaidCents, -creditReductionCents]));
      const hasCa = input.state === "CA" || (input.partYearStates ?? []).some((entry) => entry.state === "CA");
      const caNote = hasCa
        ? " On California Schedule CA (540), Part II, line 8, column C, California restores the federal Form 8396 reduction so the full qualified mortgage interest is deductible on CA up to CA debt limits."
        : "";
      warnings.push({
        code: "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING",
        message: `Form 8396 reports ${formatUsd(form8396PaidCents)} of mortgage interest paid while Schedule A has other itemized amounts but $0 mortgage interest. Enter the Form 1098 mortgage interest in scheduleA.mortgageInterestCents so Schedule A line 8 reflects the deductible balance (${formatUsd(deductibleBalanceCents)} after the ${formatUsd(creditReductionCents)} Form 8396 line 3 reduction under IRC section 163(g)); it is not added automatically.${caNote}`,
        target: { section: "review-section-obbb", field: "scheduleA" },
      });
    }
  }
  const enteredItemizedCents = line(input.itemizedDeductionsCents);
  const subtotalMccReductionCents =
    !scheduleABeforeLimit &&
    enteredItemizedCents > 0 &&
    mccInterestReductionCents > 0 &&
    !input.form8396?.itemizedSubtotalIncludesMccReduction
      ? Math.min(enteredItemizedCents, line(mccInterestReductionCents))
      : 0;
  if (subtotalMccReductionCents > 0) {
    warnings.push({
      code: "FORM_8396_ITEMIZED_SUBTOTAL_REDUCED",
      message: `Reduced entered itemized deductions by ${formatUsd(subtotalMccReductionCents)} for the Form 8396 current-year credit under IRC section 163(g). Set itemizedSubtotalIncludesMccReduction if the entered subtotal already reflects this reduction.`,
    });
  }
  const form4684 = preAgiForm4684 ? finalizeForm4684Deductions(preAgiForm4684, agiCents, math) : undefined;
  const structuredForm4684 = form4684 && (form4684.sectionAEvents.length > 0 || form4684.sectionBEvents.length > 0) ? form4684 : undefined;
  const legacyDisasterCents = structuredForm4684 ? 0 : line(input.qualifiedDisasterLossCents ?? 0);
  const disaster = structuredForm4684 ? structuredForm4684.netQualifiedDisasterLossCents : legacyDisasterCents;
  const form4684ScheduleALine15Cents = form4684?.scheduleALine15CasualtyLossCents ?? 0;
  const form4684SectionBTheftCents = form4684?.sectionBScheduleALine16LossCents ?? 0;
  const totalForm4684ItemizedCents = sumSafeCents([disaster, form4684ScheduleALine15Cents, form4684SectionBTheftCents]);
  if (legacyDisasterCents > 0)
    warnings.push({
      code: "QUALIFIED_DISASTER_LOSS_REVIEW",
      message: "Verify the net qualified disaster loss and attach Form 4684 with Schedule A.",
    });
  if (
    input.scheduleA?.investmentInterest ||
    (input.investmentInterestExpenseCents ?? 0) > 0 ||
    (input.priorYearInvestmentInterestCarryforwardCents ?? 0) > 0
  )
    warnings.push({
      code: "INVESTMENT_INTEREST_REVIEW",
      message: "Review investment-property income, elections and unused interest carryforward on Form 4952. Attach the form if required.",
    });
  const unmergedK1CharitableDeductibleCents =
    unmergedK1CharitableCashCents > 0
      ? calculateScheduleA(ScheduleAInputSchema.parse({ charitableCashCents: unmergedK1CharitableCashCents }), agiCents, params, math)
          .charitableCashDeductibleCents
      : 0;
  const baseScheduleAOrRaw =
    scheduleABeforeLimit?.itemizedBeforeSection68Cents ??
    sumSafeCents([enteredItemizedCents, -subtotalMccReductionCents, investmentInterestCents, unmergedK1CharitableDeductibleCents]);
  const itemizedBeforeSection68Cents = sumSafeCents([totalForm4684ItemizedCents, baseScheduleAOrRaw]);
  const baseLine3aBeforeSection68Cents =
    scheduleABeforeLimit?.form1116Line3aBeforeSection68Cents ?? sumSafeCents([enteredItemizedCents, -subtotalMccReductionCents]);
  const itemizedLine3aBeforeSection68Cents = sumSafeCents([totalForm4684ItemizedCents, baseLine3aBeforeSection68Cents]);
  const amtForm1116ExcludedRawCents = scheduleABeforeLimit
    ? sumSafeCents([
        scheduleABeforeLimit.charitableCashDeductibleCents,
        scheduleABeforeLimit.charitableNonCashDeductibleCents,
        scheduleABeforeLimit.charitableConservationDeductibleCents,
        scheduleABeforeLimit.mortgageInterestCents,
        scheduleABeforeLimit.mortgageInsurancePremiumsCents,
        scheduleABeforeLimit.investmentInterestCents,
      ])
    : sumSafeCents([investmentInterestCents, unmergedK1CharitableDeductibleCents]);
  const preliminarySection68Cents = limitItemizedDeductions(itemizedBeforeSection68Cents, incomeBeforeItemizingCents, params, math);
  const itemizedQbi =
    preliminarySection68Cents > 0 ? qbiAt(sumSafeCents([incomeBeforeItemizingCents, -itemizedBeforeSection68Cents])) : undefined;
  const section68ReductionCents = itemizedQbi
    ? limitItemizedDeductions(
        itemizedBeforeSection68Cents,
        sumSafeCents([incomeBeforeItemizingCents, -itemizedQbi.qbiDeductionCents]),
        params,
        math,
      )
    : 0;
  const itemizedDeductionsCents = sumSafeCents([itemizedBeforeSection68Cents, -section68ReductionCents]);
  const line3aSection68ReductionCents =
    section68ReductionCents > 0 && itemizedBeforeSection68Cents > 0 && itemizedLine3aBeforeSection68Cents > 0
      ? Math.min(
          itemizedLine3aBeforeSection68Cents,
          math.roundRational(
            BigInt(section68ReductionCents) * BigInt(itemizedLine3aBeforeSection68Cents),
            BigInt(itemizedBeforeSection68Cents),
          ),
        )
      : 0;
  const itemizedForm1116Line3aCents = sumSafeCents([itemizedLine3aBeforeSection68Cents, -line3aSection68ReductionCents]);
  const lossOnlyScheduleA =
    !scheduleABeforeLimit && totalForm4684ItemizedCents > 0
      ? calculateScheduleA(ScheduleAInputSchema.parse({}), agiCents, params, math, agiCents, 0, investmentInterestCents, 0)
      : undefined;
  const baseScheduleA = scheduleABeforeLimit ?? (enteredItemizedCents === 0 ? lossOnlyScheduleA : undefined);
  const standardDeductionCents = sumSafeCents([
    federalStandardDeductionFor(
      {
        ...input,
        ...(scheduleCNetProfitCents !== undefined && {
          scheduleCNetProfitCents,
          spouseScheduleCNetProfitCents: 0,
          scheduleCOwner: "primary" as const,
        }),
        ...(scheduleFNetProfitCents !== undefined && { scheduleFNetProfitCents }),
        ...(deductibleHalfSeTaxCents !== undefined && { deductibleHalfSeTaxCents }),
        ...(w2WagesCents !== undefined && { w2WagesCents }),
      },
      params,
    ),
    disaster,
  ]);
  const standardPathCents = sumSafeCents([standardDeductionCents, standardCharityCents]);
  const useItemized =
    input.electItemized === true ||
    (params.federal.spouseItemizingForcesItemized && input.spouseItemizes === true) ||
    itemizedDeductionsCents > standardPathCents;
  const deductionUsed = useItemized ? ("itemized" as const) : ("standard" as const);
  const deductionCents = useItemized ? itemizedDeductionsCents : standardDeductionCents;
  const niitAllowed = baseScheduleA
    ? limitNiitAllocableDeductions(
        baseScheduleA.investmentInterestCents,
        baseScheduleA.niitAllocableStateTaxCents,
        useItemized ? itemizedDeductionsCents : 0,
        params,
        math,
      )
    : undefined;
  const scheduleA = baseScheduleA && {
    ...baseScheduleA,
    itemizedBeforeSection68Cents,
    section68ReductionCents,
    itemizedDeductionsCents,
    form1116Line3aBeforeSection68Cents: itemizedLine3aBeforeSection68Cents,
    form1116Line3aDeductionCents: itemizedForm1116Line3aCents,
    ...(niitAllowed && {
      niitAllowedInvestmentInterestCents: niitAllowed.investmentInterestCents,
      niitAllowedStateLocalForeignTaxCents: niitAllowed.niitAllocableStateTaxCents,
    }),
  };
  const form1116Line3aDeductionCents = useItemized ? itemizedForm1116Line3aCents : standardDeductionCents;
  const amtForm1116ExcludedDeductionsCents = useItemized ? amtForm1116ExcludedRawCents : 0;
  const rawMortgageInterestCents = sumSafeCents([scheduleA?.mortgageInterestCents ?? 0, scheduleA?.mortgageInsurancePremiumsCents ?? 0]);
  const rawInvestmentInterestCents = scheduleA?.investmentInterestCents ?? investmentInterestCents;
  const form1116Itemized = useItemized
    ? {
        mortgageInterestCents: rawMortgageInterestCents,
        investmentInterestCents: rawInvestmentInterestCents,
        ...(section68ReductionCents > 0 && {
          regularMortgageInterestCents: scaleItemizedInterestForSection68(
            rawMortgageInterestCents,
            section68ReductionCents,
            itemizedBeforeSection68Cents,
            math.roundRational,
          ),
          regularInvestmentInterestCents: scaleItemizedInterestForSection68(
            rawInvestmentInterestCents,
            section68ReductionCents,
            itemizedBeforeSection68Cents,
            math.roundRational,
          ),
        }),
      }
    : undefined;
  const spouseForcedWithoutEnteredItemizing =
    params.federal.spouseItemizingForcesItemized === true &&
    input.spouseItemizes === true &&
    input.electItemized !== true &&
    !hasEnteredScheduleAEntries(input.scheduleA) &&
    (scheduleABeforeLimit?.itemizedBeforeSection68Cents ?? 0) <= 0 &&
    enteredItemizedCents <= 0 &&
    totalForm4684ItemizedCents <= 0 &&
    investmentInterestCents <= 0 &&
    unmergedK1CharitableDeductibleCents <= 0;
  const obbbDeductions =
    useItemized && obbbEval.result && !spouseForcedWithoutEnteredItemizing
      ? { ...obbbEval.result, nonItemizerCharitableDeductionCents: 0, totalDeductionCents: commonObbbCents }
      : obbbEval.result;
  const obbbDeductionsCents = obbbDeductions?.totalDeductionCents ?? 0;
  warnings.push(...obbbEval.warnings);
  const qbi = qbiAt(sumSafeCents([agiCents, -deductionCents, -obbbDeductionsCents]));
  const stateScheduleAComponents = buildStateScheduleAContext(
    adjustedScheduleAInput ?? ScheduleAInputSchema.parse({}),
    scheduleA ?? lossOnlyScheduleA,
    gamblingWinningsCents,
    math,
    ltcContext,
  );
  const stateScheduleA = stateScheduleAComponents && {
    ...stateScheduleAComponents,
    ...(input.scheduleA && { enteredCharitableCashCents: line(input.scheduleA.charitableCashCents) }),
    qualifiedDisasterLossCents: disaster,
    casualtyLossBeforeFloorCents: form4684?.line16RemainingPersonalLossCents ?? 0,
    casualtyAndTheftLossCents: totalForm4684ItemizedCents,
  };
  return {
    form4684,
    effectiveQualifiedDisasterLossCents: disaster,
    casualtyAndDisasterLossCents: sumSafeCents([disaster, form4684ScheduleALine15Cents]),
    scheduleA,
    stateScheduleA,
    itemizedBeforeSection68Cents,
    section68ReductionCents,
    useItemized,
    deductionUsed,
    deductionCents,
    form1116Line3aDeductionCents,
    form1116Itemized,
    amtForm1116ExcludedDeductionsCents,
    obbbDeductions,
    obbbDeductionsCents,
    qbi,
    warnings,
  };
}
