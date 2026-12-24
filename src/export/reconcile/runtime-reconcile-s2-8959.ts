import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { scheduleTwoPartTwoTaxCents } from "../../tax/index.js";
import { acroFormYearPipeline } from "../acroform-year-registry.js";
import { hsaScheduleTwoAmounts } from "../federal/f1040s2-fields.js";
import { computeAdditionalMedicareSplit } from "../federal/f8959-fields-2026.js";
import { createSupportingReconciler } from "./runtime-reconcile-helpers.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents, roundCents } from "./runtime-reconcile-shared.js";

export function reconcileSchedule2AndForm8959(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
  input?: TaxReturnInput,
): void {
  const f = result.federal;
  const wholeDollar = f.roundingMode === "wholeDollar";
  const exact = (cents: number) => roundCents(BigInt(cents), wholeDollar);
  const { check, checkNz, primary } = createSupportingReconciler(result, forms, issues);
  const supporting = acroFormYearPipeline(f.taxYear).supportingReconcile;

  const s2 = primary("f1040s2");
  if (s2) {
    const s2Year = supporting.f1040s2;
    const partOne = sumSafeCents([f.amtCents, f.excessAptcRepaymentCents]);
    if (partOne > 0) {
      check(s2, s2Year.fields.line3PartOneTotal, partOne);
      checkNz(s2, s2Year.fields.line2Amt, f.amtCents);
      checkNz(s2, s2Year.fields.line1aExcessAptc, f.excessAptcRepaymentCents);
    }
    const partTwo = scheduleTwoPartTwoTaxCents(f);
    if (partTwo > 0) {
      const hsa = hsaScheduleTwoAmounts(f);
      if (s2Year.layout === "2026") {
        const F = s2Year.fields;
        const line5Cents = sumSafeCents([f.earlyDistributionPenaltyCents, f.form1099Q?.totalAdditionalTaxCents ?? 0]);
        const line18Cents = sumSafeCents([
          f.form5329?.totalPartThreeTaxCents ?? 0,
          f.form5329?.totalPartFourTaxCents ?? 0,
          f.form5329?.totalPartNineTaxCents ?? 0,
          hsa.excessContributionExciseCents,
        ]);
        const line14Cents = sumSafeCents([hsa.distributionTaxCents, hsa.eligibilityTaxCents]);
        const line16aCents = f.form4137?.schedule2Line5Cents ?? 0;
        const line16bCents = f.form8919?.schedule2Line6Cents ?? 0;
        const line16cCents = sumSafeCents([line16aCents, line16bCents]);
        const line17aCents = f.scheduleH?.totalTaxCents ?? 0;
        const line17cCents = f.uncollectedFicaTaxCents;

        check(s2, F.line21TotalOtherTaxes, partTwo);
        checkNz(s2, F.line4SelfEmploymentTax, f.seTaxCents);
        checkNz(s2, F.line5AdditionalRetirementTax, line5Cents);
        checkNz(s2, F.line6NetInvestmentIncomeTax, f.niitCents);
        checkNz(s2, F.line13cHsaDistributionTax, hsa.distributionTaxCents);
        checkNz(s2, F.line13dHsaEligibilityTax, hsa.eligibilityTaxCents);
        checkNz(s2, F.line14TotalAdditionalIncomeTaxes, line14Cents);
        checkNz(s2, F.line16aForm4137Tax, line16aCents);
        checkNz(s2, F.line16bForm8919Tax, line16bCents);
        checkNz(s2, F.line16cSsMedicareSubtotal, line16cCents);
        checkNz(s2, F.line17aHouseholdEmploymentTaxes, line17aCents);
        checkNz(s2, F.line17cUncollectedFicaTax, line17cCents);
        checkNz(s2, F.line18ExcessContributionsTax, line18Cents);

        if (input) {
          const medSplit = computeAdditionalMedicareSplit(input, result);
          const line15Cents = sumSafeCents([f.seTaxCents, line5Cents, f.niitCents, medSplit.seTaxCents, line14Cents]);
          const line17dCents = sumSafeCents([line17aCents, medSplit.totalWageAndRrtaTaxCents, line17cCents]);
          const line20Cents = sumSafeCents([line16cCents, line17dCents, line18Cents]);
          checkNz(s2, F.line11AdditionalMedicareSeTax, medSplit.seTaxCents);
          checkNz(s2, F.line17bAdditionalMedicareWageTax, medSplit.totalWageAndRrtaTaxCents);
          checkNz(s2, F.line15SectionATotal, line15Cents);
          checkNz(s2, F.line17dOtherEmploymentSubtotal, line17dCents);
          checkNz(s2, F.line20SectionBTotal, line20Cents);
        } else {
          const actualMed =
            readFieldCents(issues, "supporting", s2.text, F.line11AdditionalMedicareSeTax) +
            readFieldCents(issues, "supporting", s2.text, F.line17bAdditionalMedicareWageTax);
          checkEqual(
            issues,
            "supporting",
            "line_mismatch",
            actualMed,
            exact(f.additionalMedicareTaxCents),
            F.line11AdditionalMedicareSeTax,
          );
        }
      } else {
        const F = s2Year.fields;
        check(s2, F.line21TotalOtherTaxes, partTwo);
        checkNz(s2, F.line4SelfEmploymentTax, f.seTaxCents);
        checkNz(
          s2,
          F.line8AdditionalRetirementTax,
          sumSafeCents([
            f.earlyDistributionPenaltyCents,
            f.form5329?.totalPartThreeTaxCents ?? 0,
            f.form5329?.totalPartFourTaxCents ?? 0,
            f.form5329?.totalPartNineTaxCents ?? 0,
            hsa.excessContributionExciseCents,
            f.form1099Q?.totalAdditionalTaxCents ?? 0,
          ]),
        );
        checkNz(s2, F.line9HouseholdEmploymentTaxes, f.scheduleH?.totalTaxCents ?? 0);
        checkNz(s2, F.line11AdditionalMedicareTax, f.additionalMedicareTaxCents);
        checkNz(s2, F.line12NetInvestmentIncomeTax, f.niitCents);
        checkNz(s2, F.line13UncollectedFicaTax, f.uncollectedFicaTaxCents);
        check(s2, F.line17cHsaDistributionTax, hsa.distributionTaxCents);
        check(s2, F.line17dHsaEligibilityTax, hsa.eligibilityTaxCents);
        check(s2, F.line18TotalAdditionalTaxes, sumSafeCents([hsa.distributionTaxCents, hsa.eligibilityTaxCents]));
      }
    }
  }

  const f8959 = primary("f8959");
  if (f8959) {
    const f8959Year = supporting.f8959;
    if (f8959Year.layout === "2026") {
      const F = f8959Year.fields;
      const wageAndRrtaTax = readFieldCents(issues, "supporting", f8959.text, F.line12TotalWageAndRrtaTax);
      const seTax = readFieldCents(issues, "supporting", f8959.text, F.line18SelfEmploymentTax);
      checkEqual(
        issues,
        "supporting",
        "line_mismatch",
        wageAndRrtaTax + seTax,
        exact(f.additionalMedicareTaxCents),
        F.line12TotalWageAndRrtaTax,
      );
      if (input) {
        const split = computeAdditionalMedicareSplit(input, result);
        check(f8959, F.line12TotalWageAndRrtaTax, split.totalWageAndRrtaTaxCents);
        if (f.seNetEarningsCents > 0) {
          check(f8959, F.line18SelfEmploymentTax, split.seTaxCents);
        }
      }
      checkNz(f8959, F.line24TotalWithholding, f.additionalMedicareWithheldCents);
    } else {
      check(f8959, f8959Year.fields.line18TotalTax, f.additionalMedicareTaxCents);
    }
  }
}
