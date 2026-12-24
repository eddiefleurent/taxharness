import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { sumSafeCents } from "../../../src/tax/engine.js";
import { type California179Allowance, groupDepreciation } from "./depreciation.js";
import { gateStatedNo, statedNo } from "./family.js";
import type { Fields } from "./fields.js";

function scheduleCIncluded(row: Fields): boolean {
  const owner = row.value("who_applies_to");
  return (owner === "taxpayer" || owner === "spouse") && row.value("schc_at_risk") === true && row.value("material_participate") === true;
}

function scheduleEIncluded(row: Fields): boolean {
  const royalty = row.value("propertyType") === "Royalties";
  return !(
    (royalty && row.value("royalty_passive_portfolio") !== "Passive") ||
    (!royalty && row.value("atRisk") !== true) ||
    row.value("personalUseDays") ||
    row.value("rentalSold")
  );
}

function californiaDepreciationDifferenceCents(data: Fields): number {
  let federalCents = 0;
  let caCents = 0;
  const ca179Allowance: California179Allowance = { remainingByYearCents: new Map() };
  for (const row of data.list("irs1040_schedulec")) {
    if (!scheduleCIncluded(row)) continue;
    const totals = groupDepreciation(row.list("depreciable_assets_group"), false, ca179Allowance);
    federalCents = sumSafeCents([federalCents, totals.federalCents]);
    caCents = sumSafeCents([caCents, totals.caCents]);
  }
  for (const row of data.list("scherentslist")) {
    if (!scheduleEIncluded(row)) continue;
    const totals = groupDepreciation(row.list("sch_e_depreciable_assets_group"), false, ca179Allowance);
    federalCents = sumSafeCents([federalCents, totals.federalCents]);
    caCents = sumSafeCents([caCents, totals.caCents]);
  }
  return sumSafeCents([federalCents, -caCents]);
}

export function californiaAdjustments(data: Fields, form: Fields, followStatedNo: boolean, federalData?: Fields) {
  const schedule = data.group("ca_form540_schca");
  schedule.ignore("reqd_employee_for_ca");
  const diff = federalData ? californiaDepreciationDifferenceCents(federalData) : 0;
  const whistleblowerFees = federalData ? Math.max(0, federalData.group("adjustments").dollars("attorneyFeesIRSAward")) : 0;
  const additions = sumSafeCents([
    schedule.dollars("add_gross_income"),
    schedule.dollars("add_net_loss"),
    Math.max(0, diff),
    whistleblowerFees,
  ]);
  const subtractions = sumSafeCents([
    schedule.dollars("sub_net_profit"),
    schedule.dollars("sub_setax"),
    schedule.dollars("sub_sehi"),
    Math.max(0, -diff),
  ]);
  schedule.finish();
  const owed = form.dollars("use_tax");
  const useTax = statedNo(form.value("subject_to_use_tax")) && followStatedNo ? 0 : owed;
  return { caScheduleCaAdditionsCents: additions, caScheduleCaSubtractionsCents: subtractions, caUseTaxCents: useTax };
}

export function newYorkCredits(
  forms: Fields,
  followStatedNo = false,
): Pick<TaxReturnInputDraft, "nyRealPropertyTaxCredit" | "nyStarCreditCents"> {
  const rent = forms.group("ny_IT214");
  rent.ignore("address_for_qualifying_property", "street_address", "city", "zip", "exempt_property_taxes");
  const owner = rent.value("owner_type");
  const tenure: "renter" | "homeowner" | undefined = owner === "renter" || owner === "homeowner" ? owner : undefined;
  const claim = tenure
    ? {
        tenure,
        rentPaidCents: rent.dollars("total_rent_paid"),
        rentIncludesHeat: rent.value("heat") === true,
        rentIncludesGas: rent.value("gas") === true,
        rentIncludesElectricity: rent.value("electricity") === true,
        rentIncludesFurnishings: rent.value("furnishings") === true,
        rentIncludesBoard: rent.value("board") === true,
        monthsRentPaid: Number(rent.value("number_months_lived")) || undefined,
        propertyTaxesPaidCents: tenure === "homeowner" ? rent.dollars("property_taxes_paid") : 0,
        specialAssessmentsCents: rent.dollars("special_assessments"),
        occupiedSixMonthsOrMore: rent.value("occupy_residence_six_or_more_months") === true,
        ownedRealPropertyOver85k: rent.value("property_value_more_than_threshold") === true,
        residenceExemptFromRealPropertyTax: rent.value("residence_property_tax_exempt") === true,
      }
    : undefined;
  rent.ignore("property_taxes_paid", "reside_in_nursing_home");
  rent.finish();
  const star = forms.group("ny_IT119");
  const underpaid = sumSafeCents([
    gateStatedNo(star, "received_star_notice", star.dollars("underpayment_amount1"), followStatedNo),
    gateStatedNo(star, "received_star_notice", star.dollars("underpayment_amount2"), followStatedNo),
  ]);
  star.ignore("received_star_notice");
  star.ignore(...Object.keys(star.data).filter((key) => /^(star_|property\d|have_|who_)/.test(key)));
  star.finish();
  return { nyRealPropertyTaxCredit: claim, nyStarCreditCents: underpaid };
}

export function newYorkAlimonyPaid(data: Fields): number {
  const adjustments = data.group("adjustments");
  const alimonyPaid = adjustments.dollars("alimonyPaidAmount");
  adjustments.ignore("alimonyPaidDate", "alimonyPaidID");
  adjustments.finish();
  return alimonyPaid;
}
