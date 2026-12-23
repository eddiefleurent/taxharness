import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { scheduleTwoPartTwoTaxCents } from "../../tax/index.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: string) => `form1[0].Page1[0].f1_${n}[0]`;
const p2 = (n: string) => `form1[0].Page2[0].f2_${n}[0]`;

export const SCHEDULE_2_FIELDS = {
  line1aExcessAptc: "form1[0].Page1[0].Line1a_ReadOrder[0].f1_03[0]",
  line1zAdditionsTotal: p1("11"),
  line2Amt: p1("12"),
  line3PartOneTotal: p1("13"),
  line4SelfEmploymentTax: p1("15"),
  line5Form4137Tax: p1("16"),
  line6Form8919Tax: p1("17"),
  line7SsMedicareSubtotal: p1("18"),
  line8AdditionalRetirementTax: p1("19"),
  line9HouseholdEmploymentTaxes: p1("20"),
  line11AdditionalMedicareTax: p1("22"),
  line12NetInvestmentIncomeTax: p1("23"),
  line13UncollectedFicaTax: p1("24"),
  line17cHsaDistributionTax: p2("04"),
  line17dHsaEligibilityTax: p2("05"),
  line17zOtherTaxes: p2("20"),
  line18TotalAdditionalTaxes: p2("21"),
  line21TotalOtherTaxes: p2("24"),
} as const;

interface HsaScheduleTwoAmounts {
  distributionTaxCents: number;
  eligibilityTaxCents: number;
  excessContributionExciseCents: number;
}

export function hsaScheduleTwoAmounts(federal: TaxCalculationResult["federal"]): HsaScheduleTwoAmounts {
  const accounts = federal.hsa ? [federal.hsa.primary, ...(federal.hsa.spouse ? [federal.hsa.spouse] : [])] : [];
  return {
    distributionTaxCents: sumSafeCents(accounts.map((account) => account.distributionAdditionalTaxCents)),
    eligibilityTaxCents: sumSafeCents(accounts.map((account) => account.part3AdditionalTaxCents)),
    excessContributionExciseCents: sumSafeCents(accounts.map((account) => account.excessContributionExciseCents)),
  };
}

export function scheduleTwoTriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.amtCents > 0 || result.federal.excessAptcRepaymentCents > 0 || scheduleTwoPartTwoTaxCents(result.federal) > 0;
}

export function mapSchedule2Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const F = SCHEDULE_2_FIELDS;
  const partOneCents = sumSafeCents([federal.amtCents, federal.excessAptcRepaymentCents]);
  if (partOneCents > 0) {
    out.nonZero(F.line1aExcessAptc, federal.excessAptcRepaymentCents);
    out.nonZero(F.line1zAdditionsTotal, federal.excessAptcRepaymentCents);
    out.nonZero(F.line2Amt, federal.amtCents);
    out.amount(F.line3PartOneTotal, partOneCents);
  }
  const partTwoCents = scheduleTwoPartTwoTaxCents(federal);
  if (partTwoCents > 0) {
    const hsa = hsaScheduleTwoAmounts(federal);
    const line8Cents = sumSafeCents([
      federal.earlyDistributionPenaltyCents,
      federal.form5329?.totalPartThreeTaxCents ?? 0,
      federal.form5329?.totalPartFourTaxCents ?? 0,
      federal.form5329?.totalPartNineTaxCents ?? 0,
      hsa.excessContributionExciseCents,
      federal.form1099Q?.totalAdditionalTaxCents ?? 0,
    ]);
    out.nonZero(F.line4SelfEmploymentTax, federal.seTaxCents);
    out.nonZero(F.line5Form4137Tax, federal.form4137?.schedule2Line5Cents ?? 0);
    out.nonZero(F.line6Form8919Tax, federal.form8919?.schedule2Line6Cents ?? 0);
    out.nonZero(
      F.line7SsMedicareSubtotal,
      sumSafeCents([federal.form4137?.schedule2Line5Cents ?? 0, federal.form8919?.schedule2Line6Cents ?? 0]),
    );
    out.nonZero(F.line8AdditionalRetirementTax, line8Cents);
    out.nonZero(F.line9HouseholdEmploymentTaxes, federal.scheduleH?.totalTaxCents ?? 0);
    out.nonZero(F.line11AdditionalMedicareTax, federal.additionalMedicareTaxCents);
    out.nonZero(F.line12NetInvestmentIncomeTax, federal.niitCents);
    out.nonZero(F.line13UncollectedFicaTax, federal.uncollectedFicaTaxCents);
    out.nonZero(F.line17cHsaDistributionTax, hsa.distributionTaxCents);
    out.nonZero(F.line17dHsaEligibilityTax, hsa.eligibilityTaxCents);
    const hsaTotalCents = sumSafeCents([hsa.distributionTaxCents, hsa.eligibilityTaxCents]);
    out.nonZero(F.line18TotalAdditionalTaxes, hsaTotalCents);
    out.amount(F.line21TotalOtherTaxes, partTwoCents);
    const mappedCents = sumSafeCents([
      federal.seTaxCents,
      federal.form4137?.schedule2Line5Cents ?? 0,
      federal.form8919?.schedule2Line6Cents ?? 0,
      line8Cents,
      federal.scheduleH?.totalTaxCents ?? 0,
      federal.additionalMedicareTaxCents,
      federal.niitCents,
      federal.uncollectedFicaTaxCents,
      hsaTotalCents,
    ]);
    if (mappedCents !== partTwoCents) {
      out.diverge(divergence("SCHEDULE_2_PART_II_MISMATCH", "Schedule 2", "its Part II lines do not add up to line 21."));
    }
  }
  return out.done();
}
