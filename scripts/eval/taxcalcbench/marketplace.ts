import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { gateStatedNo } from "./family.js";
import type { Fields } from "./fields.js";

export function marketplaceInput(data: Fields, familySize: number, followStatedNo = false): TaxReturnInputDraft["form8962"] {
  const form = data.group("irs8962");
  const dependentModifiedAgiCents = form.dollars("dependents_magi");
  const annual = {
    enrollmentPremiumsCents: gateStatedNo(form, "received_1095a", form.dollars("annual_premium"), followStatedNo),
    slcspCents: gateStatedNo(form, "received_1095a", form.dollars("annual_premium_slcsp"), followStatedNo),
    aptcCents: gateStatedNo(form, "received_1095a", form.dollars("annual_advanced_ptc"), followStatedNo),
  };
  const hasAnnual = annual.enrollmentPremiumsCents !== 0 || annual.slcspCents !== 0 || annual.aptcCents !== 0;
  if (form.value("received_1095a") !== true && !hasAnnual) {
    form.finish();
    return undefined;
  }
  const fullYear = form.value("full_year_coverage_1095a") === true;
  form.ignore(
    "share_policy_alt_calc",
    "dependent_required_to_file",
    "married_in_tax_year",
    "mfs_exception_indicator",
    "full_year_coverage_1095a",
  );
  form.finish();
  if (!fullYear && !hasAnnual) {
    data.warnings.push("Form 8962 monthly 1095-A amounts are not mapped. Premium tax credit omitted.");
    return undefined;
  }
  return { familySize, region: "contiguous", annual, dependentModifiedAgiCents, mfsDomesticAbuseOrAbandonmentException: false };
}
