import type { EngineWarning } from "./core/engine-warning.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import { Form982InputSchema, type ScheduleAInput, ScheduleAInputSchema, type TaxReturnInput } from "./core/schemas.js";
import {
  type AcceleratedDeathBenefitsInput,
  AcceleratedDeathBenefitsInputSchema,
  type IllnessStatus,
} from "./core/schemas-individual-breaks.js";
import { foldForm1095As } from "./form-1095a-coverage.js";

interface ExpandedFormCollections {
  input: TaxReturnInput;
  warnings: EngineWarning[];
}

function foldForm1098s(input: TaxReturnInput, warnings: EngineWarning[]): ScheduleAInput | undefined {
  const form1098s = input.form1098s;
  if (!form1098s || form1098s.length === 0) return input.scheduleA;
  const mortgageInterestCents = sumSafeCents(form1098s.flatMap((r) => [r.box1MortgageInterestCents, r.box6PointsPaidCents]));
  const box2PrincipalCents = sumSafeCents(form1098s.map((r) => r.box2OutstandingPrincipalCents ?? 0));
  const box5PmiCents = sumSafeCents(form1098s.map((r) => r.box5MortgageInsurancePremiumsCents ?? 0));
  const propertyTaxesCents = sumSafeCents(form1098s.map((r) => r.box10PropertyTaxesCents));
  const hasTotals = mortgageInterestCents > 0 || box2PrincipalCents > 0 || box5PmiCents > 0 || propertyTaxesCents > 0;
  const debtLimitCents = taxParamsFor(input.taxYear, input.filingStatus).federal.mortgageDebtLimitCents;
  if (hasTotals) {
    const balanceNote =
      form1098s.length > 1 || box2PrincipalCents > debtLimitCents
        ? " Review the average mortgage balance (especially for mid-year refinances or multiple Form 1098 statements) and confirm whether any loan is grandfathered pre-December 16, 2017."
        : "";
    warnings.push({
      code: "FORM_1098_MORTGAGE_LIMIT_REVIEW",
      message: `Verify the $750,000 ($375,000 MFS) acquisition-debt limit, primary-residence eligibility, and whether Form 1098 Box 10 is deductible property tax rather than insurance/PMI.${balanceNote}`,
    });
  }
  if (!hasTotals) return input.scheduleA;
  if (!input.scheduleA && input.itemizedDeductionsCents > 0) {
    warnings.push({
      code: "FORM_1098_SCHEDULE_A_MISMATCH",
      message: `Explicit itemizedDeductionsCents (${formatUsd(input.itemizedDeductionsCents)}) lump sum was preserved because a Schedule A breakdown formed from the sum of ${form1098s.length} Form 1098 record(s) (interest/points ${formatUsd(mortgageInterestCents)}, property tax ${formatUsd(propertyTaxesCents)}) would replace the lump sum. Reconcile itemizedDeductionsCents against form1098s, or replace the lump sum with explicit scheduleA detail, before filing.`,
    });
    return input.scheduleA;
  }
  const base = input.scheduleA ?? ScheduleAInputSchema.parse({});
  const hasSplitBalance =
    base.mortgagePreDec2017AverageBalanceCents !== undefined || base.mortgagePostDec2017AverageBalanceCents !== undefined;
  const curBalanceCents = hasSplitBalance
    ? sumSafeCents([base.mortgagePreDec2017AverageBalanceCents ?? 0, base.mortgagePostDec2017AverageBalanceCents ?? 0])
    : (base.mortgageAverageBalanceCents ?? 0);
  const enteredMortgageInterestCents = base.mortgageInterestCents;
  const enteredPmiCents = base.mortgageInsurancePremiumsCents ?? 0;
  const enteredPropertyTaxesCents = base.realEstateTaxesCents ?? 0;
  const disagrees =
    (enteredMortgageInterestCents > 0 && enteredMortgageInterestCents !== mortgageInterestCents) ||
    (enteredPropertyTaxesCents > 0 && propertyTaxesCents > 0 && enteredPropertyTaxesCents !== propertyTaxesCents) ||
    (enteredPmiCents > 0 && enteredPmiCents !== box5PmiCents) ||
    (curBalanceCents > 0 && curBalanceCents !== box2PrincipalCents);
  if (disagrees) {
    warnings.push({
      code: "FORM_1098_SCHEDULE_A_MISMATCH",
      message: `Explicit scheduleA mortgage/property-tax fields were preserved to avoid double-counting, but entered fields differ from the sum of ${form1098s.length} Form 1098 record(s) (interest/points ${formatUsd(mortgageInterestCents)}, property tax ${formatUsd(propertyTaxesCents)}). Reconcile scheduleA against form1098s before filing.`,
    });
  }
  const fillMortgageInterest = enteredMortgageInterestCents === 0 && mortgageInterestCents > 0;
  const fillBalance = curBalanceCents === 0 && !hasSplitBalance && box2PrincipalCents > 0;
  const fillPmi = enteredPmiCents === 0 && box5PmiCents > 0;
  const fillPropertyTaxes = enteredPropertyTaxesCents === 0 && propertyTaxesCents > 0;
  if (!fillMortgageInterest && !fillBalance && !fillPmi && !fillPropertyTaxes) return input.scheduleA;
  return {
    ...base,
    ...(fillMortgageInterest ? { mortgageInterestCents } : {}),
    ...(fillBalance ? { mortgageAverageBalanceCents: box2PrincipalCents } : {}),
    ...(fillPmi ? { mortgageInsurancePremiumsCents: box5PmiCents } : {}),
    ...(fillPropertyTaxes ? { realEstateTaxesCents: propertyTaxesCents } : {}),
  };
}

function foldIsoExercises(input: TaxReturnInput, warnings: EngineWarning[]): number {
  const isoExercises = input.isoExercises;
  if (!isoExercises || isoExercises.length === 0) return input.isoBargainElementCents;
  const isoSumCents = sumSafeCents(isoExercises.map((e) => e.bargainElementCents));
  if (isoExercises.some((e) => e.pricesIncomplete === true)) {
    warnings.push({
      code: "ISO_EXERCISES_INCOMPLETE_PRICES",
      message: "One or more Form 3921 ISO exercise records have incomplete share prices; verify the AMT bargain element before filing.",
    });
  }
  if (input.isoBargainElementCents === 0) return isoSumCents;
  if (input.isoBargainElementCents !== isoSumCents) {
    warnings.push({
      code: "ISO_EXERCISES_BARGAIN_ELEMENT_MISMATCH",
      message: `Explicit isoBargainElementCents (${formatUsd(input.isoBargainElementCents)}) was preserved to avoid double-counting, but it differs from the sum of ${isoExercises.length} isoExercises record(s) (${formatUsd(isoSumCents)}). Reconcile Form 3921 totals before filing.`,
    });
  }
  return input.isoBargainElementCents;
}

function hasForm982Exclusion(form982: NonNullable<TaxReturnInput["form982"]>): boolean {
  return (
    form982.title11Bankruptcy ||
    form982.insolvency ||
    form982.qualifiedFarmIndebtedness ||
    form982.qualifiedRealPropertyBusiness ||
    form982.qualifiedPrincipalResidence ||
    form982.studentLoanDeathOrDisability
  );
}

function isNonrecourseProperty1099C(record: NonNullable<TaxReturnInput["form1099Cs"]>[number]): boolean {
  return !record.box5PersonallyLiable && record.box7FairMarketValueOfPropertyCents > 0;
}

function foldForm1099Cs(input: TaxReturnInput, warnings: EngineWarning[]): TaxReturnInput["form982"] {
  const form1099Cs = input.form1099Cs;
  if (!form1099Cs || form1099Cs.length === 0) return input.form982;
  const hasNonrecourseProperty = form1099Cs.some(isNonrecourseProperty1099C);
  const hasRecourseProperty = form1099Cs.some((r) => r.box5PersonallyLiable && r.box7FairMarketValueOfPropertyCents > 0);
  const codRecords = form1099Cs.filter((r) => !isNonrecourseProperty1099C(r));
  const canceledDebtCents = sumSafeCents(codRecords.map((r) => r.box2AmountOfDebtDischargedCents));
  const hasBankruptcy = codRecords.some((r) => r.box6IdentifiableEventCode === "A");
  const allBankruptcy = codRecords.every((r) => r.box6IdentifiableEventCode === "A");
  if (hasNonrecourseProperty) {
    warnings.push({
      code: "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION",
      message:
        "Form 1099-C reports a nonrecourse property disposition (Box 5 unchecked with Box 7 FMV populated); excluded from ordinary canceled-debt income under Treas. Reg. section 1.1001-2 and must be reported on Form 8949, Schedule D, or Form 4797 using adjusted basis.",
    });
  }
  if (hasRecourseProperty) {
    warnings.push({
      code: "FORM_1099C_RECOURSE_PROPERTY_DISPOSITION",
      message:
        "Form 1099-C reports a recourse property disposition (Box 5 checked with Box 7 FMV populated); bifurcate ordinary canceled-debt income from deemed sale gain or loss on Form 8949, Schedule D, or Form 4797 using Box 7 FMV and adjusted basis.",
    });
  }
  if (hasBankruptcy && !allBankruptcy) {
    warnings.push({
      code: "FORM_1099C_MIXED_BANKRUPTCY_CODES",
      message:
        "Form 1099-C records mix Title 11 bankruptcy (Box 6 code A) with non-bankruptcy discharges; title11Bankruptcy was left false so non-bankruptcy debt is not silently excluded.",
    });
  }
  let resolved = input.form982;
  const interestUnadjusted = !resolved || resolved.canceledDebtCents === 0 || resolved.canceledDebtCents === canceledDebtCents;
  if (interestUnadjusted && codRecords.some((r) => r.box3InterestIncludedCents > 0)) {
    warnings.push({
      code: "FORM_1099C_BOX3_INTEREST_REVIEW",
      message:
        "Form 1099-C Box 3 includes canceled interest; confirm whether the interest was nondeductible personal interest or exclude deductible interest under IRC section 108(e)(2) via form982.canceledDebtCents.",
    });
  }
  if (!resolved || resolved.canceledDebtCents === 0) {
    if (canceledDebtCents > 0) {
      const base = resolved ?? Form982InputSchema.parse({});
      const title11Bankruptcy = base.title11Bankruptcy || (!hasForm982Exclusion(base) && allBankruptcy);
      resolved = { ...base, canceledDebtCents, title11Bankruptcy };
    }
  } else if (resolved.canceledDebtCents !== canceledDebtCents) {
    warnings.push({
      code: "FORM_1099C_FORM_982_MISMATCH",
      message: `Explicit form982.canceledDebtCents (${formatUsd(resolved.canceledDebtCents)}) was preserved to avoid double-counting, but it differs from the sum of ${codRecords.length} Form 1099-C record(s) (${formatUsd(canceledDebtCents)}). Reconcile form982 against form1099Cs before filing.`,
    });
  }
  if (resolved && resolved.canceledDebtCents > 0 && !hasForm982Exclusion(resolved)) {
    warnings.push({
      code: "FORM_1099C_INSOLVENCY_REVIEW",
      message:
        "Review Form 1099-C canceled debt for IRC section 108 exclusions (such as insolvency with liabilities and assets immediately before discharge) and required Form 982 Part II tax attribute reductions before filing.",
    });
  }
  return resolved;
}

function hasAdbBenefitAmounts(adb: AcceleratedDeathBenefitsInput | undefined): boolean {
  if (!adb) return false;
  return (
    adb.grossBenefitsReceivedCents > 0 ||
    (adb.grossLtcPaymentsCents ?? 0) > 0 ||
    (adb.qualifiedLtcPaymentsCents ?? 0) > 0 ||
    (adb.acceleratedDeathBenefitsCents ?? 0) > 0
  );
}

function hasCompleteForm8853Override(adb: AcceleratedDeathBenefitsInput | undefined): boolean {
  if (!adb || adb.grossBenefitsReceivedCents === 0) return false;
  const { grossLtcPaymentsCents, qualifiedLtcPaymentsCents, acceleratedDeathBenefitsCents } = adb;
  if (grossLtcPaymentsCents === undefined) return false;
  if (qualifiedLtcPaymentsCents === undefined) return false;
  if (acceleratedDeathBenefitsCents === undefined) return false;
  return (
    qualifiedLtcPaymentsCents <= grossLtcPaymentsCents &&
    sumSafeCents([qualifiedLtcPaymentsCents, acceleratedDeathBenefitsCents]) === adb.grossBenefitsReceivedCents
  );
}

function foldForm1099Ltcs(input: TaxReturnInput, warnings: EngineWarning[]): AcceleratedDeathBenefitsInput | undefined {
  const form1099Ltcs = input.form1099Ltcs;
  if (!form1099Ltcs || form1099Ltcs.length === 0) return input.acceleratedDeathBenefits;
  const grossLtcPaymentsCents = sumSafeCents(form1099Ltcs.map((r) => r.box1GrossLtcBenefitsCents));
  const qualifiedLtcPaymentsCents = sumSafeCents(
    form1099Ltcs.filter((r) => r.box4QualifiedContract).map((r) => r.box1GrossLtcBenefitsCents),
  );
  const acceleratedDeathBenefitsCents = sumSafeCents(form1099Ltcs.map((r) => r.box2AcceleratedDeathBenefitsCents));
  const grossBenefitsReceivedCents = sumSafeCents([grossLtcPaymentsCents, acceleratedDeathBenefitsCents]);
  if (
    form1099Ltcs.some((r) => r.box1GrossLtcBenefitsCents > 0 && !r.box4QualifiedContract) &&
    !hasCompleteForm8853Override(input.acceleratedDeathBenefits)
  ) {
    warnings.push({
      code: "FORM_1099_LTC_NONQUALIFIED_CONTRACT",
      message:
        "Form 1099-LTC record(s) report Box 1 long-term care benefits without Box 4 (qualified contract) checked; non-qualified LTC payments are excluded from Form 8853 line 18 and require manual review.",
    });
  }
  const hasTerminal = form1099Ltcs.some((r) => r.box5TerminallyIll);
  const hasChronic = form1099Ltcs.some((r) => r.box5ChronicallyIll);
  const allTerminalOnly = form1099Ltcs.every((r) => r.box5TerminallyIll && !r.box5ChronicallyIll);
  const allChronicOnly = form1099Ltcs.every((r) => r.box5ChronicallyIll && !r.box5TerminallyIll);
  let illnessStatus: IllnessStatus = "none";
  if (allTerminalOnly) illnessStatus = "terminally_ill";
  else if (allChronicOnly) illnessStatus = "chronically_ill";
  else if (hasTerminal || hasChronic) {
    warnings.push({
      code: "FORM_1099_LTC_MIXED_ILLNESS_STATUS",
      message:
        "Form 1099-LTC records report mixed or conflicting Box 5 illness checkboxes; illnessStatus was left as none for manual review.",
    });
  }
  const hasPerDiem = form1099Ltcs.some((r) => r.box3PerDiem);
  const hasReimbursed = form1099Ltcs.some((r) => r.box3ReimbursedAmount);
  if (hasPerDiem && hasReimbursed) {
    warnings.push({
      code: "FORM_1099_LTC_MIXED_PAYMENT_TYPE",
      message: "Form 1099-LTC records mark both per diem and reimbursed amount; verify Box 3 payment type before filing.",
    });
  }
  const isPerDiem = hasPerDiem && !hasReimbursed;
  if (hasAdbBenefitAmounts(input.acceleratedDeathBenefits)) {
    const cur = input.acceleratedDeathBenefits;
    if (cur) {
      const breakdownDisagrees =
        (cur.grossLtcPaymentsCents !== undefined && cur.grossLtcPaymentsCents !== grossLtcPaymentsCents) ||
        (cur.qualifiedLtcPaymentsCents !== undefined && cur.qualifiedLtcPaymentsCents !== qualifiedLtcPaymentsCents) ||
        (cur.acceleratedDeathBenefitsCents !== undefined && cur.acceleratedDeathBenefitsCents !== acceleratedDeathBenefitsCents);
      if (cur.grossBenefitsReceivedCents !== grossBenefitsReceivedCents || breakdownDisagrees) {
        warnings.push({
          code: "FORM_1099_LTC_ADB_MISMATCH",
          message: `Explicit acceleratedDeathBenefits (${formatUsd(cur.grossBenefitsReceivedCents)}) was preserved to avoid double-counting, but it differs from the sum of ${form1099Ltcs.length} Form 1099-LTC record(s) (${formatUsd(grossBenefitsReceivedCents)}). Reconcile acceleratedDeathBenefits against form1099Ltcs before filing.`,
        });
      }
    }
    return input.acceleratedDeathBenefits;
  }
  if (grossBenefitsReceivedCents <= 0) return input.acceleratedDeathBenefits;
  const base = input.acceleratedDeathBenefits ?? AcceleratedDeathBenefitsInputSchema.parse({});
  return {
    ...base,
    grossBenefitsReceivedCents,
    grossLtcPaymentsCents,
    qualifiedLtcPaymentsCents,
    acceleratedDeathBenefitsCents,
    illnessStatus: base.illnessStatus !== "none" ? base.illnessStatus : illnessStatus,
    isPerDiem: base.isPerDiem || isPerDiem,
    form1099LtcReceived: true,
  };
}

export function expandFormCollections(input: TaxReturnInput): ExpandedFormCollections {
  const warnings: EngineWarning[] = [];
  const form8962 = foldForm1095As(input, warnings);
  const scheduleA = foldForm1098s(input, warnings);
  const isoBargainElementCents = foldIsoExercises(input, warnings);
  const form982 = foldForm1099Cs(input, warnings);
  const acceleratedDeathBenefits = foldForm1099Ltcs(input, warnings);
  if (
    form8962 === input.form8962 &&
    scheduleA === input.scheduleA &&
    isoBargainElementCents === input.isoBargainElementCents &&
    form982 === input.form982 &&
    acceleratedDeathBenefits === input.acceleratedDeathBenefits
  ) {
    return { input, warnings };
  }
  return {
    input: {
      ...input,
      ...(form8962 !== undefined ? { form8962 } : {}),
      ...(scheduleA !== undefined ? { scheduleA } : {}),
      isoBargainElementCents,
      ...(form982 !== undefined ? { form982 } : {}),
      ...(acceleratedDeathBenefits !== undefined ? { acceleratedDeathBenefits } : {}),
    },
    warnings,
  };
}
