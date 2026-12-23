import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { sumSafeCents } from "../../../src/tax/engine.js";
import { groupDepreciation } from "./depreciation.js";
import type { Fields } from "./fields.js";

export function rentalInputs(data: Fields): Partial<TaxReturnInputDraft> {
  const rows = data.list("scherentslist");
  if (!rows.length) return {};
  const general = data.group("sche_gen");
  const realEstateProfessional = general.value("REProfessional") === true;
  general.finish();
  const passiveActivities = rows.flatMap((row, index) => {
    const type = row.value("propertyType");
    const royalty = type === "Royalties";
    if (
      (royalty && row.value("royalty_passive_portfolio") !== "Passive") ||
      (!royalty && row.value("atRisk") !== true) ||
      row.value("personalUseDays") ||
      row.value("rentalSold")
    ) {
      data.warnings.push(`Schedule E activity ${index + 1} excluded: review risk, portfolio, disposition or personal use`);
      return [];
    }
    if (row.value("autoExp")) data.warnings.push("Schedule E vehicle expenses not mapped");
    const depreciation = groupDepreciation(row.list("sch_e_depreciable_assets_group"));
    const currentIncomeOrLossCents = sumSafeCents([
      row.dollars("otherIncome"),
      -row.dollars("advertising"),
      -row.dollars("legal"),
      -row.dollars("noFormDepreciation"),
      -depreciation.federalCents,
    ]);
    const activeRentalParticipation = !royalty && row.value("activeParticipation") === true;
    const materialParticipation = !royalty && row.value("material_participant") === true;
    const selfRentalRecharacterization = type === "Self-rental";
    if (selfRentalRecharacterization)
      data.warnings.push(
        "Assumed Self-rental means the owner materially participates in the tenant business. Verify before relying on recharacterization.",
      );
    const section162RentalBusiness = !royalty && row.value("qualified_business") === true && row.value("isQBI") === true;
    if (section162RentalBusiness)
      data.warnings.push("Assumed the rental marked as a qualified business meets section 162. Verify NIIT and QBI eligibility.");
    else if (row.value("isQBI")) data.warnings.push("Schedule E QBI eligibility and amounts require review");
    row.finish();
    return [
      {
        id: `property-${index + 1}`,
        currentIncomeOrLossCents,
        activeRentalParticipation,
        materialParticipation,
        section162RentalBusiness,
        selfRentalRecharacterization,
      },
    ];
  });
  return { realEstateProfessional, passiveActivities };
}
