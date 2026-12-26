import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { scheduleCProfitForOwner, summarizeNecAndMisc, w2Box3MissingSeWarnings, w2SsWagesTipsAndRrtaCents } from "../../src/tax/core/self-employment.ts";

const BUSINESS_AMOUNTS = [
  "grossReceiptsCents", "returnsAndAllowancesCents", "costOfGoodsSoldCents", "otherIncomeCents", "advertisingCents", "carAndTruckCents",
  "parkingAndTollsCents", "commissionsAndFeesCents", "contractLaborCents", "depletionCents", "depreciationCents", "employeeBenefitProgramsCents",
  "insuranceCents", "interestMortgageCents", "interestOtherCents", "legalAndProfessionalCents", "officeExpenseCents",
  "pensionAndProfitSharingCents", "rentVehiclesMachineryCents", "rentOtherPropertyCents", "repairsAndMaintenanceCents", "suppliesCents",
  "taxesAndLicensesCents", "travelCents", "deductibleMealsCents", "utilitiesCents", "wagesCents", "energyEfficientBuildingsCents",
  "homeOfficeCents",
];
const NO_AMOUNTS = Object.fromEntries(BUSINESS_AMOUNTS.map((key) => [key, 0]));

function toInput(given) {
  const { scheduleCBusinesses, ...rest } = given;
  if (!scheduleCBusinesses) return rest;
  return { ...rest, scheduleCBusinesses: scheduleCBusinesses.map((row) => ({ ...NO_AMOUNTS, otherExpenses: [], ...row })) };
}

function blankBox3(c) {
  const params = taxParamsFor(c.year, c.status);
  return w2Box3MissingSeWarnings({ w2s: c.w2s }, params, c.primaryProfit, c.spouseProfit, makeLineMath(c.mode)).map((warning) => {
    const [, dollars] = /Schedule SE taxes \$([\d,.]+) of/.exec(warning.message) ?? [];
    return { index: warning.target.index, taxedCents: Number(dollars?.replaceAll(/[,.]/g, "")) };
  });
}

export function run(c) {
  if (c.kind === "blankBox3") return blankBox3(c);
  if (c.kind === "wages") return { primary: w2SsWagesTipsAndRrtaCents(c.w2s, "primary"), spouse: w2SsWagesTipsAndRrtaCents(c.w2s, "spouse") };
  const input = toInput(c.input);
  if (c.kind === "summary") return summarizeNecAndMisc(input, taxParamsFor(2025, c.status), makeLineMath(c.mode));
  return {
    primary: scheduleCProfitForOwner(input, "primary", c.joint),
    spouse: scheduleCProfitForOwner(input, "spouse", c.joint),
  };
}
