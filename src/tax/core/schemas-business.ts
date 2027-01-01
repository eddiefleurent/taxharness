import { z } from "zod";
import { sumSafeCents } from "./money.js";
import { capTierAmounts, prorateRentalDaysCents, smallLandlordSafeHarborAllowedCents } from "./safe-harbor-calculators.js";
import { SCHEDULE_C_INVESTOR_FIELDS, SCHEDULE_C_SPECIAL_FIELDS, ScheduleCStartupCostsSchema } from "./schemas-business-investor.js";
import { falseBool, NonNegativeCentsSchema, nonEmpty, optText, ownerSchema, zeroCents } from "./schemas-forms.js";
import { ScheduleK1InputSchema } from "./schemas-k1.js";
import { SCHEDULE_C_SAFE_HARBOR_FIELDS, SCHEDULE_E_SAFE_HARBOR_FIELDS } from "./schemas-safe-harbors.js";

export * from "./safe-harbor-calculators.js";

const MAX_BUSINESS_RECORDS = 100;
const ScheduleCOtherExpenseSchema = z.object({ description: nonEmpty, amountCents: NonNegativeCentsSchema });
export type ScheduleCOtherExpense = z.infer<typeof ScheduleCOtherExpenseSchema>;
export const ScheduleCBusinessSchema = z.object({
  id: optText,
  owner: ownerSchema.default("primary"),
  businessName: optText,
  sepContributionCents: NonNegativeCentsSchema.optional(),
  keoghContributionsCents: NonNegativeCentsSchema.optional(),
  principalBusiness: optText,
  businessCode: optText,
  ein: optText,
  businessAddress: optText,
  businessCityStateZip: optText,
  accountingMethod: z.enum(["cash", "accrual", "other"]).default("cash"),
  accountingMethodOther: optText,
  materialParticipation: z.boolean().default(true),
  startedOrAcquiredInYear: falseBool,
  requiredToFile1099: z.boolean().optional(),
  filed1099: z.boolean().optional(),
  statutoryEmployee: falseBool,
  grossReceiptsCents: zeroCents.describe(
    "Schedule C Line 1 gross receipts in integer cents. Receipts already on form1099Necs must not be repeated here (leave grossReceiptsCents at 0 when recording expenses against 1099-NEC income).",
  ),
  returnsAndAllowancesCents: zeroCents,
  costOfGoodsSoldCents: zeroCents,
  otherIncomeCents: zeroCents,
  advertisingCents: zeroCents,
  carAndTruckCents: zeroCents.describe(
    "Actual car and truck expenses in integer cents (Line 9). Ignored when vehicleMethod is standard_mileage; enter business parking fees and tolls in parkingAndTollsCents.",
  ),
  parkingAndTollsCents: zeroCents.describe(
    "Business-related parking fees and tolls in integer cents (added to Schedule C Line 9 under both standard_mileage and actual vehicle methods). Under standard_mileage, also report the business share of vehicle loan interest in interestOtherCents (Line 16b) and vehicle personal property tax in taxesAndLicensesCents (Line 23) per Schedule C instructions and Pub. 463.",
  ),
  vehicleMethod: z
    .enum(["actual", "standard_mileage"])
    .optional()
    .describe(
      "Vehicle expense method for Schedule C Line 9: actual expenses (carAndTruckCents) or IRS standard mileage rate (businessMiles). Under standard_mileage, business parking/tolls go in parkingAndTollsCents (Line 9), business vehicle loan interest goes in interestOtherCents (Line 16b), and business vehicle personal property tax goes in taxesAndLicensesCents (Line 23) per Pub. 463.",
    ),
  businessMiles: z.number().int().min(0).max(1_000_000).optional(),
  businessMilesSecondHalf2022: z.number().int().min(0).max(1_000_000).optional(),
  commissionsAndFeesCents: zeroCents,
  contractLaborCents: zeroCents,
  depletionCents: zeroCents,
  depreciationCents: zeroCents,
  employeeBenefitProgramsCents: zeroCents,
  insuranceCents: zeroCents,
  interestMortgageCents: zeroCents,
  interestOtherCents: zeroCents,
  legalAndProfessionalCents: zeroCents,
  officeExpenseCents: zeroCents,
  pensionAndProfitSharingCents: zeroCents,
  rentVehiclesMachineryCents: zeroCents,
  rentOtherPropertyCents: zeroCents,
  repairsAndMaintenanceCents: zeroCents,
  suppliesCents: zeroCents,
  taxesAndLicensesCents: zeroCents,
  travelCents: zeroCents,
  deductibleMealsCents: zeroCents,
  grossMealsCents: NonNegativeCentsSchema.optional(),
  applyMealsFiftyPercentCap: z.boolean().optional(),
  restaurantMeals2022: z.boolean().optional(),
  ...SCHEDULE_C_SPECIAL_FIELDS,
  startupCosts: ScheduleCStartupCostsSchema.optional(),
  utilitiesCents: zeroCents,
  wagesCents: zeroCents,
  ubiaCents: zeroCents,
  energyEfficientBuildingsCents: zeroCents,
  otherExpenses: z.array(ScheduleCOtherExpenseSchema).max(50).default([]),
  homeOfficeCents: zeroCents,
  homeTotalSquareFeet: z.number().int().min(0).max(100_000).optional(),
  homeBusinessSquareFeet: z.number().int().min(0).max(100_000).optional(),
  allInvestmentAtRisk: z.boolean().default(true),
  ...SCHEDULE_C_INVESTOR_FIELDS,
  ...SCHEDULE_C_SAFE_HARBOR_FIELDS,
});
export type ScheduleCBusiness = z.infer<typeof ScheduleCBusinessSchema>;

const ScheduleEPropertyTypeSchema = z.enum(["1", "2", "3", "4", "5", "6", "7", "8"]);

export const ScheduleEPropertyInputSchema = z.object({
  id: optText,
  name: optText,
  address: optText,
  propertyType: ScheduleEPropertyTypeSchema.default("1"),
  isRoyalty: falseBool,
  fairRentalDays: z.number().int().min(0).max(366).optional(),
  personalUseDays: z.number().int().min(0).max(366).optional(),
  qjv: falseBool,
  rentsReceivedCents: zeroCents,
  royaltiesReceivedCents: zeroCents,
  advertisingCents: zeroCents,
  autoAndTravelCents: zeroCents,
  cleaningAndMaintenanceCents: zeroCents,
  commissionsCents: zeroCents,
  insuranceCents: zeroCents,
  legalAndProfessionalCents: zeroCents,
  managementFeesCents: zeroCents,
  mortgageInterestCents: zeroCents,
  otherInterestCents: zeroCents,
  repairsCents: zeroCents,
  suppliesCents: zeroCents,
  taxesCents: zeroCents,
  utilitiesCents: zeroCents,
  depreciationCents: zeroCents,
  otherExpensesCents: zeroCents,
  otherExpenseDescription: optText,
  expensesCents: zeroCents,
  priorSuspendedLossCents: zeroCents,
  activeRentalParticipation: z.boolean().default(true),
  materialParticipation: z.boolean().optional(),
  selfRentalRecharacterization: z.boolean().optional(),
  section162RentalBusiness: z.boolean().optional(),
  niitRealEstateSafeHarbor: z.boolean().optional(),
  disposedInFull: falseBool,
  ...SCHEDULE_E_SAFE_HARBOR_FIELDS,
});
export type ScheduleEPropertyInput = z.infer<typeof ScheduleEPropertyInputSchema>;

export const BUSINESS_INPUT_FIELDS = {
  scheduleCBusinesses: z
    .array(ScheduleCBusinessSchema)
    .max(MAX_BUSINESS_RECORDS)
    .optional()
    .describe(
      "Individual Schedule C businesses (integer cents). Receipts already entered on form1099Necs (or SE form1099Miscs) must not be repeated in grossReceiptsCents; leave grossReceiptsCents at 0 to pair expenses with form1099Necs for the same owner.",
    ),
  scheduleEProperties: z.array(ScheduleEPropertyInputSchema).max(MAX_BUSINESS_RECORDS).optional(),
  k1s: z.array(ScheduleK1InputSchema).max(MAX_BUSINESS_RECORDS).optional(),
} as const;

export interface ScheduleCBusinessAmounts {
  grossReceiptsCents: number;
  returnsAndAllowancesCents: number;
  line3SubtotalCents: number;
  costOfGoodsSoldCents: number;
  grossProfitCents: number;
  otherIncomeCents: number;
  grossIncomeCents: number;
  otherExpensesTotalCents: number;
  totalExpensesCents: number;
  tentativeProfitCents: number;
  homeOfficeCents: number;
  netProfitCents: number;
}

export function computeScheduleCBusinessAmounts(
  business: ScheduleCBusiness,
  line: (cents: number) => number = (cents) => cents,
): ScheduleCBusinessAmounts {
  const grossReceiptsCents = line(business.grossReceiptsCents);
  const returnsAndAllowancesCents = line(business.returnsAndAllowancesCents);
  const line3SubtotalCents = sumSafeCents([grossReceiptsCents, -returnsAndAllowancesCents]);
  const costOfGoodsSoldCents = line(business.costOfGoodsSoldCents);
  const grossProfitCents = sumSafeCents([line3SubtotalCents, -costOfGoodsSoldCents]);
  const otherIncomeCents = line(business.otherIncomeCents);
  const grossIncomeCents = sumSafeCents([grossProfitCents, otherIncomeCents]);
  const otherExpensesTotalCents = sumSafeCents(business.otherExpenses.map((item) => line(item.amountCents)));
  const totalExpensesCents = sumSafeCents([
    line(business.advertisingCents),
    line(business.carAndTruckCents),
    line(business.parkingAndTollsCents),
    line(business.commissionsAndFeesCents),
    line(business.contractLaborCents),
    line(business.depletionCents),
    line(business.depreciationCents),
    line(business.employeeBenefitProgramsCents),
    line(business.insuranceCents),
    line(business.interestMortgageCents),
    line(business.interestOtherCents),
    line(business.legalAndProfessionalCents),
    line(business.officeExpenseCents),
    line(business.pensionAndProfitSharingCents),
    line(business.rentVehiclesMachineryCents),
    line(business.rentOtherPropertyCents),
    line(business.repairsAndMaintenanceCents),
    line(business.suppliesCents),
    line(business.taxesAndLicensesCents),
    line(business.travelCents),
    line(business.deductibleMealsCents),
    line(business.utilitiesCents),
    line(business.wagesCents),
    line(business.energyEfficientBuildingsCents),
    otherExpensesTotalCents,
  ]);
  const tentativeProfitCents = sumSafeCents([grossIncomeCents, -totalExpensesCents]);
  const homeOfficeCents = line(business.homeOfficeCents);
  const netProfitCents = sumSafeCents([tentativeProfitCents, -homeOfficeCents]);
  return {
    grossReceiptsCents,
    returnsAndAllowancesCents,
    line3SubtotalCents,
    costOfGoodsSoldCents,
    grossProfitCents,
    otherIncomeCents,
    grossIncomeCents,
    otherExpensesTotalCents,
    totalExpensesCents,
    tentativeProfitCents,
    homeOfficeCents,
    netProfitCents,
  };
}

export function isScheduleERoyaltyProperty(prop: ScheduleEPropertyInput): boolean {
  return prop.isRoyalty || prop.propertyType === "6" || (prop.royaltiesReceivedCents > 0 && prop.rentsReceivedCents === 0);
}

function isScheduleEUsedAsResidence(prop: ScheduleEPropertyInput): boolean {
  const fairRentalDays = prop.fairRentalDays;
  const personalUseDays = prop.personalUseDays ?? 0;
  return fairRentalDays !== undefined && personalUseDays > 14 && personalUseDays * 10 > fairRentalDays;
}

function isScheduleESection280aEligible(prop: ScheduleEPropertyInput): boolean {
  return !isScheduleERoyaltyProperty(prop) && prop.propertyType !== "4" && prop.propertyType !== "5";
}

export function isScheduleEUnderMastersExclusion(prop: ScheduleEPropertyInput): boolean {
  const fairRentalDays = prop.fairRentalDays;
  return (
    isScheduleESection280aEligible(prop) &&
    isScheduleEUsedAsResidence(prop) &&
    fairRentalDays !== undefined &&
    fairRentalDays >= 1 &&
    fairRentalDays < 15
  );
}

export function isScheduleESection280aApplicable(prop: ScheduleEPropertyInput): boolean {
  return isScheduleESection280aEligible(prop) && isScheduleEUsedAsResidence(prop) && !isScheduleEUnderMastersExclusion(prop);
}

export const SCHEDULE_E_EXPENSE_KEYS = [
  "advertisingCents",
  "autoAndTravelCents",
  "cleaningAndMaintenanceCents",
  "commissionsCents",
  "insuranceCents",
  "legalAndProfessionalCents",
  "managementFeesCents",
  "mortgageInterestCents",
  "otherInterestCents",
  "repairsCents",
  "suppliesCents",
  "taxesCents",
  "utilitiesCents",
  "depreciationCents",
  "otherExpensesCents",
] as const;
type ScheduleEExpenseKey = (typeof SCHEDULE_E_EXPENSE_KEYS)[number];

interface ScheduleEPropertyAmounts extends Record<ScheduleEExpenseKey, number> {
  rentsCents: number;
  royaltiesCents: number;
  tier1Cents: number;
  tier2Cents: number;
  tier3Cents: number;
  totalExpensesCents: number;
  netCents: number;
  mastersExcluded: boolean;
  section280aApplicable: boolean;
}

function buildScheduleEExpenses(fn: (key: ScheduleEExpenseKey) => number): Record<ScheduleEExpenseKey, number> {
  return {
    advertisingCents: fn("advertisingCents"),
    autoAndTravelCents: fn("autoAndTravelCents"),
    cleaningAndMaintenanceCents: fn("cleaningAndMaintenanceCents"),
    commissionsCents: fn("commissionsCents"),
    insuranceCents: fn("insuranceCents"),
    legalAndProfessionalCents: fn("legalAndProfessionalCents"),
    managementFeesCents: fn("managementFeesCents"),
    mortgageInterestCents: fn("mortgageInterestCents"),
    otherInterestCents: fn("otherInterestCents"),
    repairsCents: fn("repairsCents"),
    suppliesCents: fn("suppliesCents"),
    taxesCents: fn("taxesCents"),
    utilitiesCents: fn("utilitiesCents"),
    depreciationCents: fn("depreciationCents"),
    otherExpensesCents: fn("otherExpensesCents"),
  };
}

export function computeScheduleEPropertyAmounts(
  prop: ScheduleEPropertyInput,
  line: (cents: number) => number = (cents) => cents,
): ScheduleEPropertyAmounts {
  const mastersExcluded = isScheduleEUnderMastersExclusion(prop);
  const section280aApplicable = isScheduleESection280aApplicable(prop);
  const fairRentalDays = prop.fairRentalDays ?? 0;
  const zeroExpenses = buildScheduleEExpenses(() => 0);
  const flags = { mastersExcluded, section280aApplicable };
  if (mastersExcluded || (section280aApplicable && fairRentalDays === 0)) {
    return {
      ...zeroExpenses,
      rentsCents: 0,
      royaltiesCents: 0,
      tier1Cents: 0,
      tier2Cents: 0,
      tier3Cents: 0,
      totalExpensesCents: 0,
      netCents: 0,
      ...flags,
    };
  }
  const expenses = buildScheduleEExpenses((key) => line(prop[key]));
  const slshCents = smallLandlordSafeHarborAllowedCents(
    prop.smallLandlordSafeHarbor,
    sumSafeCents([expenses.repairsCents, expenses.cleaningAndMaintenanceCents]),
    line,
  );
  if (slshCents > 0) expenses.repairsCents = sumSafeCents([expenses.repairsCents, slshCents]);
  expenses.otherExpensesCents = sumSafeCents([line(prop.otherExpensesCents), line(prop.expensesCents)]);
  const rentsCents = line(prop.rentsReceivedCents);
  const royaltiesCents = line(prop.royaltiesReceivedCents);
  if (!section280aApplicable) {
    const totalExpensesCents = sumSafeCents(SCHEDULE_E_EXPENSE_KEYS.map((key) => expenses[key]));
    return {
      ...expenses,
      rentsCents,
      royaltiesCents,
      tier1Cents: 0,
      tier2Cents: 0,
      tier3Cents: 0,
      totalExpensesCents,
      netCents: sumSafeCents([rentsCents, royaltiesCents, -totalExpensesCents]),
      ...flags,
    };
  }
  const grossCents = sumSafeCents([rentsCents, royaltiesCents]);
  const prorated = (cents: number) => prorateRentalDaysCents(cents, fairRentalDays, fairRentalDays + (prop.personalUseDays ?? 0));
  const tier1Raw = [prorated(expenses.mortgageInterestCents), prorated(expenses.taxesCents)];
  const tier1Cents = Math.min(grossCents, sumSafeCents(tier1Raw));
  const [mortgageInterestCents = 0, taxesCents = 0] = capTierAmounts(tier1Raw, tier1Cents);
  const tier2Keys: readonly ScheduleEExpenseKey[] = [
    "advertisingCents",
    "commissionsCents",
    "managementFeesCents",
    "autoAndTravelCents",
    "cleaningAndMaintenanceCents",
    "insuranceCents",
    "legalAndProfessionalCents",
    "otherInterestCents",
    "repairsCents",
    "suppliesCents",
    "utilitiesCents",
    "otherExpensesCents",
  ];
  const tier2Raw = tier2Keys.map((key, idx) => (idx < 3 ? expenses[key] : prorated(expenses[key])));
  const tier2Cents = Math.min(Math.max(0, sumSafeCents([grossCents, -tier1Cents])), sumSafeCents(tier2Raw));
  const tier2 = capTierAmounts(tier2Raw, tier2Cents);
  const tier2Expenses: Partial<Record<ScheduleEExpenseKey, number>> = {};
  tier2Keys.forEach((key, idx) => {
    tier2Expenses[key] = tier2[idx] ?? 0;
  });
  const tier3Cents = Math.min(prorated(expenses.depreciationCents), Math.max(0, sumSafeCents([grossCents, -tier1Cents, -tier2Cents])));
  const totalExpensesCents = sumSafeCents([tier1Cents, tier2Cents, tier3Cents]);
  return {
    ...expenses,
    ...tier2Expenses,
    mortgageInterestCents,
    taxesCents,
    depreciationCents: tier3Cents,
    rentsCents,
    royaltiesCents,
    tier1Cents,
    tier2Cents,
    tier3Cents,
    totalExpensesCents,
    netCents: sumSafeCents([grossCents, -totalExpensesCents]),
    ...flags,
  };
}

export function computeScheduleEPropertyTotalExpensesCents(
  prop: ScheduleEPropertyInput,
  line: (cents: number) => number = (cents) => cents,
): number {
  return computeScheduleEPropertyAmounts(prop, line).totalExpensesCents;
}

export function computeScheduleEPropertyNetCents(prop: ScheduleEPropertyInput, line: (cents: number) => number = (cents) => cents): number {
  return computeScheduleEPropertyAmounts(prop, line).netCents;
}
