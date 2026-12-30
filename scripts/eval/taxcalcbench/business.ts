import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { sumSafeCents } from "../../../src/tax/engine.js";
import { amortizableDepreciation, groupDepreciation } from "./depreciation.js";
import type { Fields } from "./fields.js";

type Owner = "primary" | "spouse";

const expenses = [
  "advertising",
  "commissions_fees",
  "contract_labor",
  "depletion",
  "employee_benefit",
  "insurance",
  "legal_professional",
  "machinery_equip_rent",
  "mortgage_interest",
  "noFormDepreciation",
  "office_expense",
  "other_interest",
  "other_rent",
  "pension_psp",
  "repairs_maintenance",
  "supplies",
  "tax_licenses",
  "travel",
  "utilities",
  "wages_expense",
];

const MILEAGE_CENTS_PER_MILE = 70;
const VEHICLE_ACTUAL_COSTS = ["car_truck_expense_tax", "car_truck_expense_interest"];
const VEHICLE_ALWAYS_COSTS = ["car_truck_expense_parking", "car_truck_expense_tolls"];

function count(row: Fields, key: string) {
  const value = row.value(key) ?? 0;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid count at ${row.path}.${key}`);
  return value;
}

function vehicleCosts(row: Fields, warnings: string[]): number {
  return sumSafeCents(
    row.list("vehicle_info_group").map((vehicle) => {
      const miles = count(vehicle, "vehicle_business_miles");
      const totalMiles = sumSafeCents([miles, count(vehicle, "vehicle_commuting_miles"), count(vehicle, "vehicle_other_miles")]);
      const businessFraction = totalMiles > 0 ? miles / totalMiles : 0;
      const standard = vehicle.value("vehicle_standard_mileage") === true;
      if (miles && !standard) warnings.push("Vehicle actual expenses not mapped");
      const cents = sumSafeCents([
        standard ? miles * MILEAGE_CENTS_PER_MILE : 0,
        ...VEHICLE_ALWAYS_COSTS.map((key) => vehicle.dollars(key)),
        ...VEHICLE_ACTUAL_COSTS.map((key) => (standard ? Math.round(vehicle.dollars(key) * businessFraction) : vehicle.dollars(key))),
      ]);
      vehicle.ignore(...VEHICLE_ACTUAL_COSTS);
      vehicle.finish();
      return cents;
    }),
  );
}

interface BusinessRow {
  owner: Owner;
  netProfitCents: number;
  grossReceiptsCents: number;
  otherIncomeCents: number;
  returnsAndAllowancesCents: number;
  expensesCents: number;
  homeOffice: { squareFeet: number; owner: Owner } | undefined;
  wagesCents: number;
  ubiaCents: number;
  sstb: boolean;
  keoghCents: number;
  healthInsuranceCents: number;
}

function form8829Deduction(row: Fields, tentativeProfitCents: number, warnings: string[]): number {
  const area = count(row, "business_home_area");
  const totalArea = count(row, "total_home_area");
  const expenseRows = row.list("irs8829_home_expenses");
  if (!expenseRows.length || area <= 0 || totalArea <= 0 || area > totalArea) return 0;
  let directCents = 0;
  let indirectCents = 0;
  for (const expenseRow of expenseRows) {
    for (const key of Object.keys(expenseRow.data).filter((candidate) => candidate.endsWith("_amt_input"))) {
      if (key.endsWith("_direct_amt_input")) directCents = sumSafeCents([directCents, expenseRow.dollars(key)]);
      else indirectCents = sumSafeCents([indirectCents, expenseRow.dollars(key)]);
    }
    expenseRow.finish();
  }
  const basisPoints = Math.round((area * 10_000) / totalArea);
  const proratedIndirectCents = Math.round((indirectCents * basisPoints) / 10_000);
  const uncappedCents = sumSafeCents([directCents, proratedIndirectCents]);
  const deductionCents = Math.min(uncappedCents, Math.max(0, tentativeProfitCents));
  if (deductionCents !== uncappedCents) warnings.push("Form 8829 home office limited to tentative Schedule C profit.");
  return deductionCents;
}

function businessRow(row: Fields, owner: Owner, warnings: string[]): BusinessRow {
  const other = row.list("other_expense_detail").map((item) => {
    item.value("other_expense_detail_desc");
    const cents = item.dollars("other_expense_detail_amt");
    item.finish();
    return cents;
  });
  const meals = row.dollars("meal_entertainment");
  const entertainment = row.dollars("entertainment");
  if (entertainment) warnings.push("Entertainment excluded as nondeductible under IRC 274(a). Meals deducted at 50%.");
  else if (meals) warnings.push("Meals deducted at 50%.");
  const depreciation = groupDepreciation(row.list("depreciable_assets_group"));
  const amortizableRows = row.list("amortizable_assets_group");
  const amortization = sumSafeCents([...amortizableRows.map((item) => amortizableDepreciation(item)), row.dollars("noFormAmortization")]);
  const costs = sumSafeCents([
    ...expenses.map((key) => row.dollars(key)),
    Math.floor(meals / 2),
    vehicleCosts(row, warnings),
    depreciation.federalCents,
    amortization,
    ...other,
  ]);
  const tentativeProfitCents = sumSafeCents([
    row.dollars("gross_receipts_cash"),
    row.dollars("other_income"),
    -row.dollars("returns_allowances"),
    -costs,
  ]);
  const form8829Cents = form8829Deduction(row, tentativeProfitCents, warnings);
  const netProfitCents = sumSafeCents([tentativeProfitCents, -form8829Cents]);
  const area = count(row, "business_home_area");
  const hasForm8829 = row.raw("irs8829_home_expenses") !== undefined;
  const daycareNonexclusive = row.value("daycare_nonexclusive_use");
  const need8829 = row.value("need_8829");
  const homeOffice =
    form8829Cents === 0 && !hasForm8829 && area > 0 && area <= count(row, "total_home_area") && !daycareNonexclusive && !need8829
      ? { squareFeet: area, owner }
      : undefined;
  if (area && form8829Cents > 0)
    warnings.push(
      `Form 8829 actual-method home office prorated at ${Math.floor((area / Math.max(1, count(row, "total_home_area"))) * 10000) / 100}% of allowable home expenses.`,
    );
  else if (area)
    warnings.push(homeOffice ? "Assumed full-year qualifying simplified home office. Confirm eligibility." : "Home office requires review");
  if (row.value("qualified_business") !== true) warnings.push("Verify QBI eligibility for Schedule C");
  const result = {
    owner,
    netProfitCents,
    grossReceiptsCents: row.dollars("gross_receipts_cash"),
    otherIncomeCents: row.dollars("other_income"),
    returnsAndAllowancesCents: row.dollars("returns_allowances"),
    expensesCents: sumSafeCents([costs, form8829Cents]),
    homeOffice,
    wagesCents: row.dollars("wages_paid"),
    ubiaCents: row.dollars("ubia_qualified_property"),
    sstb: row.value("specified_service") === true,
    keoghCents: row.dollars("keogh_contributions"),
    healthInsuranceCents: row.dollars("se_health_insurance"),
  };
  row.finish();
  return result;
}

function ownerTotal(rows: readonly BusinessRow[], owner: Owner, pick: (row: BusinessRow) => number): number {
  return sumSafeCents(rows.filter((row) => row.owner === owner).map(pick));
}

export function businessInputs(data: Fields): Partial<TaxReturnInputDraft> {
  const warnings = data.warnings;
  const rows = data.list("irs1040_schedulec").flatMap((row) => {
    const owner = row.value("who_applies_to");
    if ((owner !== "taxpayer" && owner !== "spouse") || row.value("schc_at_risk") !== true || row.value("material_participate") !== true) {
      warnings.push("Schedule C needs review: unsupported activity count, owner, participation or risk");
      return [];
    }
    return [businessRow(row, owner === "taxpayer" ? "primary" : "spouse", warnings)];
  });
  if (!rows.length) return {};
  const primaryProfit = ownerTotal(rows, "primary", (row) => row.netProfitCents);
  const spouseProfit = ownerTotal(rows, "spouse", (row) => row.netProfitCents);
  const scheduleCOwner: Owner = rows.some((row) => row.owner === "primary") ? "primary" : "spouse";
  const homeOffice = rows.find((row) => row.homeOffice)?.homeOffice;
  const scoped = rows.some((row) => row.keoghCents > 0);
  const healthOwner = rows.find((row) => row.healthInsuranceCents)?.owner;
  if (rows.filter((row) => row.homeOffice).length > 1) warnings.push("Only the first Schedule C home office is mapped");
  return {
    scheduleCOwner,
    scheduleCNetProfitCents: scoped ? 0 : scheduleCOwner === "primary" ? primaryProfit : spouseProfit,
    spouseScheduleCNetProfitCents: scoped ? 0 : scheduleCOwner === "primary" ? spouseProfit : 0,
    homeOffice,
    qbiW2WagesCents: sumSafeCents(rows.map((row) => row.wagesCents)),
    qbiIsSstb: rows.some((row) => row.sstb),
    qbiUbiaCents: sumSafeCents(rows.map((row) => row.ubiaCents)),
    scheduleCBusinesses: scoped
      ? rows.map((row, i) => ({
          id: `schedule-c-${i + 1}`,
          owner: row.owner,
          grossReceiptsCents: row.grossReceiptsCents,
          otherIncomeCents: row.otherIncomeCents,
          returnsAndAllowancesCents: row.returnsAndAllowancesCents,
          otherExpenses: [{ description: "Schedule C questionnaire expenses", amountCents: row.expensesCents }],
          keoghContributionsCents: row.keoghCents,
        }))
      : undefined,
    seHealthInsurance: healthOwner
      ? {
          owner: healthOwner,
          premiumsPaidCents: ownerTotal(rows, healthOwner, (row) => row.healthInsuranceCents),
          employerSubsidizedPlanEligible: false,
        }
      : undefined,
  };
}
