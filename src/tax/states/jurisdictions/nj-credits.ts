import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { stateLines } from "../brackets.js";
import type { StateReturnLine } from "../types.js";
import { type NjMedicalExpenses, njMedicalDeductionCents } from "./nj-income.js";
import type { NjRetirementExclusion } from "./nj-retirement.js";

const NJ_PROP_TAX_CAP: Record<FilingStatus, number> = { single: d(15_000), mfj: d(15_000), hoh: d(15_000), mfs: d(7_500) };
const NJ_PROP_TAX_CREDIT: Record<FilingStatus, number> = { single: d(50), mfj: d(50), hoh: d(50), mfs: d(25) };

export const NJ_PROP_TAX_PRINCIPAL_RESIDENCE_WARNING: EngineWarning = {
  code: "NJ_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK",
  message:
    "New Jersey property tax deduction/credit used the federal Schedule A real-estate tax total; only taxes paid on an eligible New Jersey principal residence qualify.",
};

export function njPropertyTaxOutcome(params: {
  realEstateCents: number;
  eligible: boolean;
  filingStatus: FilingStatus;
  taxableBeforePropTaxCents: number;
  taxOn: (base: number) => number;
  prorate?: (amountCents: number) => number;
  mfsLivedApartAllYear?: boolean;
}): { propTaxDeductionCents: number; propTaxCreditCents: number; taxableIncomeCents: number; taxBeforeCreditsCents: number } {
  const { eligible, taxableBeforePropTaxCents, taxOn, prorate } = params;
  const sharedMainHome = params.filingStatus === "mfs" && params.mfsLivedApartAllYear !== true;
  const filingStatus = params.filingStatus === "mfs" && !sharedMainHome ? "single" : params.filingStatus;
  const realEstateCents = sharedMainHome ? Math.floor((params.realEstateCents + 1) / 2) : params.realEstateCents;
  const baseTaxCents = taxOn(taxableBeforePropTaxCents);
  if (realEstateCents <= 0 || !eligible) {
    return {
      propTaxDeductionCents: 0,
      propTaxCreditCents: 0,
      taxableIncomeCents: taxableBeforePropTaxCents,
      taxBeforeCreditsCents: baseTaxCents,
    };
  }
  const scale = prorate ?? ((amount: number) => amount);
  const capDeductionCents = Math.min(scale(realEstateCents), scale(NJ_PROP_TAX_CAP[filingStatus]));
  const creditOptionCents = scale(NJ_PROP_TAX_CREDIT[filingStatus]);
  const taxableWithDeductionCents = Math.max(0, sumSafeCents([taxableBeforePropTaxCents, -capDeductionCents]));
  const taxWithDeductionCents = taxOn(taxableWithDeductionCents);
  if (capDeductionCents > 0 && sumSafeCents([baseTaxCents, -taxWithDeductionCents]) >= creditOptionCents) {
    return {
      propTaxDeductionCents: capDeductionCents,
      propTaxCreditCents: 0,
      taxableIncomeCents: taxableWithDeductionCents,
      taxBeforeCreditsCents: taxWithDeductionCents,
    };
  }
  return {
    propTaxDeductionCents: 0,
    propTaxCreditCents: creditOptionCents,
    taxableIncomeCents: taxableBeforePropTaxCents,
    taxBeforeCreditsCents: baseTaxCents,
  };
}

export function njPartYearOutcome(params: {
  input: TaxReturnInput;
  taxOn: (base: number) => number;
  prorateByMonths: (amountCents: number) => number;
  sourcedGrossCents: number;
  retirementExclusion: NjRetirementExclusion;
  exemptionCents: number;
  medicalExpenses: NjMedicalExpenses;
  realEstateCents: number;
  eligibleForPropTax: boolean;
  fullYearCdccCents: number;
  fedEicCents: number;
  ctcFullYearCents: number;
  months: number | undefined;
  math: LineMath;
}): {
  njGrossIncomeCents: number;
  taxableIncomeCents: number;
  totalTaxCents: number;
  refundableCreditsCents: number;
  lines: StateReturnLine[];
  warnings: EngineWarning[];
} {
  const {
    input,
    taxOn,
    prorateByMonths,
    sourcedGrossCents,
    retirementExclusion,
    exemptionCents,
    medicalExpenses,
    realEstateCents,
    eligibleForPropTax,
    fullYearCdccCents,
    fedEicCents,
    ctcFullYearCents,
    months,
    math,
  } = params;
  const sourcedExclusionCents = sumSafeCents([retirementExclusion.pensionCents, retirementExclusion.otherCents]);
  const sourcedNjGrossCents = Math.max(0, sumSafeCents([sourcedGrossCents, -sourcedExclusionCents]));
  const medicalDeductionCents = njMedicalDeductionCents(
    {
      unreimbursedCents: prorateByMonths(medicalExpenses.unreimbursedCents),
      selfEmployedHealthInsuranceCents: prorateByMonths(medicalExpenses.selfEmployedHealthInsuranceCents),
    },
    sourcedNjGrossCents,
    math,
  );
  const taxableBeforePropTaxCents = Math.max(0, sumSafeCents([sourcedNjGrossCents, -exemptionCents, -medicalDeductionCents]));
  const propTax = njPropertyTaxOutcome({
    realEstateCents,
    eligible: eligibleForPropTax,
    filingStatus: input.filingStatus,
    taxableBeforePropTaxCents,
    taxOn,
    prorate: prorateByMonths,
    mfsLivedApartAllYear: input.mfsLivedApartAllYear,
  });
  const pyCdccCents = prorateByMonths(fullYearCdccCents);
  const pyEitcCents = math.applyRationalRate(prorateByMonths(fedEicCents), 40n, 100n);
  const pyCtcCents = prorateByMonths(ctcFullYearCents);
  const refundableCreditsCents = sumSafeCents([pyCdccCents, pyEitcCents, pyCtcCents, propTax.propTaxCreditCents]);
  const warnings: EngineWarning[] = [];
  if (months === undefined) {
    warnings.push({
      code: "NJ_RESIDENCY_MONTHS_REQUIRED",
      message: "Enter New Jersey residency months to calculate the part-year personal exemption.",
    });
  }
  if (medicalDeductionCents > 0) {
    warnings.push({
      code: "NJ_PART_YEAR_MEDICAL_ESTIMATED",
      message:
        "New Jersey part-year medical expenses were estimated by resident months; Worksheet F allows only expenses paid while you were a New Jersey resident.",
    });
  }
  if (propTax.propTaxDeductionCents > 0 || propTax.propTaxCreditCents > 0) {
    warnings.push(NJ_PROP_TAX_PRINCIPAL_RESIDENCE_WARNING);
  }
  return {
    njGrossIncomeCents: sourcedNjGrossCents,
    taxableIncomeCents: propTax.taxableIncomeCents,
    totalTaxCents: propTax.taxBeforeCreditsCents,
    refundableCreditsCents,
    warnings,
    lines: stateLines([
      ...(sourcedExclusionCents > 0
        ? ([
            ["27", "New Jersey resident-period total income", sourcedGrossCents],
            ...(retirementExclusion.pensionCents > 0
              ? ([["28a", "Pension/retirement exclusion", retirementExclusion.pensionCents]] as const)
              : []),
            ...(retirementExclusion.otherCents > 0
              ? ([["28b", "Other retirement income exclusion", retirementExclusion.otherCents]] as const)
              : []),
            ["28c", "Total retirement exclusion amount", sourcedExclusionCents],
          ] as const)
        : []),
      ["29", "New Jersey resident-period gross income", sourcedNjGrossCents],
      ["30", "Prorated personal exemption", exemptionCents],
      ...(medicalDeductionCents > 0 ? ([["31", "Medical expenses (prorated)", medicalDeductionCents]] as const) : []),
      ...(propTax.propTaxDeductionCents > 0 ? ([["41", "Property tax deduction (prorated)", propTax.propTaxDeductionCents]] as const) : []),
      ["42", "New Jersey taxable income", propTax.taxableIncomeCents],
      ["43", "New Jersey income tax", propTax.taxBeforeCreditsCents],
      ...(propTax.propTaxCreditCents > 0 ? ([["56", "Property tax credit (prorated)", propTax.propTaxCreditCents]] as const) : []),
      ...(pyEitcCents > 0 ? ([["58", "New Jersey earned income tax credit (prorated)", pyEitcCents]] as const) : []),
      ...(pyCdccCents > 0 ? ([["64", "New Jersey child and dependent care credit (prorated)", pyCdccCents]] as const) : []),
      ...(pyCtcCents > 0 ? ([["65", "New Jersey Child Tax Credit (prorated)", pyCtcCents]] as const) : []),
    ]),
  };
}
