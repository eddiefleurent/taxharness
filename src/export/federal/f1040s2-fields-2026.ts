import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { scheduleTwoPartTwoTaxCents } from "../../tax/index.js";
import { computeAdditionalMedicareSplit } from "./f8959-fields-2026.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: string) => `form1[0].Page1[0].f1_${n}[0]`;
const p2 = (n: string) => `form1[0].Page2[0].f2_${n}[0]`;

export const SCHEDULE_2_2026_FIELDS = {
  line1aExcessAptc: "form1[0].Page1[0].Line1_ReadOrder[0].f1_03[0]",
  line1zAdditionsTotal: p1("11"),
  line2Amt: p1("12"),
  line3PartOneTotal: p1("13"),
  line4SelfEmploymentTax: p1("15"),
  line5AdditionalRetirementTax: p1("16"),
  line6NetInvestmentIncomeTax: p1("17"),
  line11AdditionalMedicareSeTax: p1("22"),
  line13cHsaDistributionTax: p1("27"),
  line13dHsaEligibilityTax: p1("28"),
  line14TotalAdditionalIncomeTaxes: p2("06"),
  line15SectionATotal: p2("07"),
  line16aForm4137Tax: "form1[0].Page2[0].Line16_ReadOrder[0].f2_08[0]",
  line16bForm8919Tax: p2("09"),
  line16cSsMedicareSubtotal: p2("10"),
  line17aHouseholdEmploymentTaxes: "form1[0].Page2[0].Line17_ReadOrder[0].f2_11[0]",
  line17bAdditionalMedicareWageTax: p2("12"),
  line17cUncollectedFicaTax: p2("13"),
  line17dOtherEmploymentSubtotal: p2("14"),
  line18ExcessContributionsTax: p2("15"),
  line20SectionBTotal: p2("19"),
  line21TotalOtherTaxes: p2("20"),
} as const;

export function mapSchedule22026Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const F = SCHEDULE_2_2026_FIELDS;
  const partOneCents = sumSafeCents([federal.amtCents, federal.excessAptcRepaymentCents]);
  if (partOneCents > 0) {
    out.nonZero(F.line1aExcessAptc, federal.excessAptcRepaymentCents);
    out.nonZero(F.line1zAdditionsTotal, federal.excessAptcRepaymentCents);
    out.nonZero(F.line2Amt, federal.amtCents);
    out.amount(F.line3PartOneTotal, partOneCents);
  }
  const partTwoCents = scheduleTwoPartTwoTaxCents(federal);
  if (partTwoCents > 0) {
    const accounts = federal.hsa ? [federal.hsa.primary, ...(federal.hsa.spouse ? [federal.hsa.spouse] : [])] : [];
    const hsaDistTaxCents = sumSafeCents(accounts.map((a) => a.distributionAdditionalTaxCents));
    const hsaEligTaxCents = sumSafeCents(accounts.map((a) => a.part3AdditionalTaxCents));
    const hsaExcessCents = sumSafeCents(accounts.map((a) => a.excessContributionExciseCents));

    const line5Cents = sumSafeCents([federal.earlyDistributionPenaltyCents, federal.form1099Q?.totalAdditionalTaxCents ?? 0]);
    const line18Cents = sumSafeCents([
      federal.form5329?.totalPartThreeTaxCents ?? 0,
      federal.form5329?.totalPartFourTaxCents ?? 0,
      federal.form5329?.totalPartNineTaxCents ?? 0,
      hsaExcessCents,
    ]);

    const medSplit = computeAdditionalMedicareSplit(input, result);
    const line11SeMedCents = medSplit.seTaxCents;
    const line17bWageMedCents = medSplit.totalWageAndRrtaTaxCents;

    const line14Cents = sumSafeCents([hsaDistTaxCents, hsaEligTaxCents]);
    const line15Cents = sumSafeCents([federal.seTaxCents, line5Cents, federal.niitCents, line11SeMedCents, line14Cents]);

    const line16aCents = federal.form4137?.schedule2Line5Cents ?? 0;
    const line16bCents = federal.form8919?.schedule2Line6Cents ?? 0;
    const line16cCents = sumSafeCents([line16aCents, line16bCents]);

    const line17aCents = federal.scheduleH?.totalTaxCents ?? 0;
    const line17cCents = federal.uncollectedFicaTaxCents;
    const line17dCents = sumSafeCents([line17aCents, line17bWageMedCents, line17cCents]);
    const line20Cents = sumSafeCents([line16cCents, line17dCents, line18Cents]);

    out.nonZero(F.line4SelfEmploymentTax, federal.seTaxCents);
    out.nonZero(F.line5AdditionalRetirementTax, line5Cents);
    out.nonZero(F.line6NetInvestmentIncomeTax, federal.niitCents);
    out.nonZero(F.line11AdditionalMedicareSeTax, line11SeMedCents);
    out.nonZero(F.line13cHsaDistributionTax, hsaDistTaxCents);
    out.nonZero(F.line13dHsaEligibilityTax, hsaEligTaxCents);
    out.nonZero(F.line14TotalAdditionalIncomeTaxes, line14Cents);
    out.nonZero(F.line15SectionATotal, line15Cents);

    out.nonZero(F.line16aForm4137Tax, line16aCents);
    out.nonZero(F.line16bForm8919Tax, line16bCents);
    out.nonZero(F.line16cSsMedicareSubtotal, line16cCents);
    out.nonZero(F.line17aHouseholdEmploymentTaxes, line17aCents);
    out.nonZero(F.line17bAdditionalMedicareWageTax, line17bWageMedCents);
    out.nonZero(F.line17cUncollectedFicaTax, line17cCents);
    out.nonZero(F.line17dOtherEmploymentSubtotal, line17dCents);
    out.nonZero(F.line18ExcessContributionsTax, line18Cents);
    out.nonZero(F.line20SectionBTotal, line20Cents);
    out.amount(F.line21TotalOtherTaxes, partTwoCents);

    if (sumSafeCents([line15Cents, line20Cents]) !== partTwoCents) {
      out.diverge(divergence("SCHEDULE_2_PART_II_MISMATCH", "Schedule 2", "its Part II lines do not add up to line 21."));
    }
  }
  return out.done();
}
