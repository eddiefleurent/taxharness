import { z } from "zod";
import { allocateProportionallyExact, sumSafeCents } from "./money.js";
import { falseBool, NonNegativeCentsSchema, optText, zeroCents } from "./schemas-forms.js";

const ScheduleCBusinessTravelSchema = z.object({
  airfareCents: zeroCents,
  lodgingCents: zeroCents,
  groundTransportCents: zeroCents,
  otherTravelCents: zeroCents,
  awayFromTaxHome: z.boolean().default(true),
  primarilyBusiness: z.boolean().default(true),
});
export type ScheduleCBusinessTravel = z.infer<typeof ScheduleCBusinessTravelSchema>;

const ScheduleCDeMinimisItemSchema = z.object({
  description: optText,
  unitCostCents: NonNegativeCentsSchema,
  quantity: z.number().int().min(1).max(10_000).default(1),
});

const ScheduleCDeMinimisSafeHarborSchema = z.object({
  hasApplicableFinancialStatement: falseBool,
  electSafeHarbor: z.boolean().default(true),
  items: z.array(ScheduleCDeMinimisItemSchema).max(100).default([]),
});
export type ScheduleCDeMinimisSafeHarbor = z.infer<typeof ScheduleCDeMinimisSafeHarborSchema>;

const ScheduleCPhoneInternetSchema = z.object({
  phoneAnnualCents: zeroCents,
  phoneBusinessUsePercent: z.number().min(0).max(100).default(0),
  internetAnnualCents: zeroCents,
  internetBusinessUsePercent: z.number().min(0).max(100).default(0),
  isSecondDedicatedLine: falseBool,
});
export type ScheduleCPhoneInternet = z.infer<typeof ScheduleCPhoneInternetSchema>;

const ScheduleCWorkClothesSchema = z.object({
  costCents: zeroCents,
  upkeepCents: zeroCents,
  requiredForWork: z.boolean().default(true),
  notSuitableForEverydayWear: z.boolean().default(true),
});
export type ScheduleCWorkClothes = z.infer<typeof ScheduleCWorkClothesSchema>;

const ScheduleCAugustaRuleSchema = z.object({
  daysRented: z.number().int().min(0).max(366).default(0),
  dailyFairMarketRentCents: zeroCents,
  linkedScheduleEPropertyIndex: z.number().int().min(0).max(100).optional(),
  fairMarketRateDocumented: z.boolean().default(true),
  bonaFideBusinessMeetings: z.boolean().default(true),
});
export type ScheduleCAugustaRule = z.infer<typeof ScheduleCAugustaRuleSchema>;

export const SCHEDULE_C_SAFE_HARBOR_FIELDS = {
  businessTravel: ScheduleCBusinessTravelSchema.optional(),
  deMinimisSafeHarbor: ScheduleCDeMinimisSafeHarborSchema.optional(),
  phoneInternet: ScheduleCPhoneInternetSchema.optional(),
  workClothes: ScheduleCWorkClothesSchema.optional(),
  augustaRule: ScheduleCAugustaRuleSchema.optional(),
} as const;

const ScheduleESmallLandlordSafeHarborSchema = z.object({
  electSafeHarbor: falseBool,
  unadjustedBuildingBasisCents: zeroCents,
  averageAnnualGrossReceiptsCents: zeroCents,
  qualifyingMaintenanceAndImprovementsCents: zeroCents,
});
type ScheduleESmallLandlordSafeHarbor = z.infer<typeof ScheduleESmallLandlordSafeHarborSchema>;

export const SCHEDULE_E_SAFE_HARBOR_FIELDS = {
  averageGuestStayDays: z.number().min(0).max(366).optional(),
  smallLandlordSafeHarbor: ScheduleESmallLandlordSafeHarborSchema.optional(),
} as const;

const Form4562VehicleCategorySchema = z.enum(["none", "passenger_auto", "heavy_suv", "heavy_non_suv"]);
export type Form4562VehicleCategory = z.infer<typeof Form4562VehicleCategorySchema>;

const Form4562CostSegregationSchema = z.object({
  fiveYearCents: zeroCents,
  sevenYearCents: zeroCents,
  fifteenYearCents: zeroCents,
  studyCompleted: falseBool,
});

export const FORM_4562_VEHICLE_COSTSEG_FIELDS = {
  vehicleCategory: Form4562VehicleCategorySchema.optional(),
  gvwrLbs: z.number().int().min(0).max(200_000).optional(),
  costSegregation: Form4562CostSegregationSchema.optional(),
} as const;

export const SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS = 100_000_000;
export const SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS = 1_000_000_000;
const SMALL_LANDLORD_ANNUAL_CAP_CENTS = 1_000_000;

export function smallLandlordAnnualCapCents(unadjustedBuildingBasisCents: number): number {
  const twoPercentCents = Number((BigInt(unadjustedBuildingBasisCents) * 2n * 2n + 100n) / 200n);
  return Math.min(twoPercentCents, SMALL_LANDLORD_ANNUAL_CAP_CENTS);
}

export function smallLandlordSafeHarborAllowedCents(
  sh: ScheduleESmallLandlordSafeHarbor | undefined,
  otherAnnualMaintenanceCents: number,
  line: (cents: number) => number = (cents) => cents,
): number {
  if (!sh?.electSafeHarbor) return 0;
  const basis = line(sh.unadjustedBuildingBasisCents);
  const grossReceipts = line(sh.averageAnnualGrossReceiptsCents);
  const qualifying = line(sh.qualifyingMaintenanceAndImprovementsCents);
  if (basis <= 0 || qualifying <= 0) return 0;
  if (basis > SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS || grossReceipts > SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS) return 0;
  const totalAnnualBuildingMaintenanceCents = sumSafeCents([otherAnnualMaintenanceCents, qualifying]);
  return totalAnnualBuildingMaintenanceCents <= smallLandlordAnnualCapCents(basis) ? qualifying : 0;
}

export function prorateRentalDaysCents(amountCents: number, rentalDays: number, totalDaysUsed: number): number {
  if (amountCents <= 0 || rentalDays <= 0 || totalDaysUsed <= 0) return 0;
  if (rentalDays >= totalDaysUsed) return amountCents;
  const numerator = BigInt(amountCents) * BigInt(rentalDays);
  const denominator = BigInt(totalDaysUsed);
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

export function capTierAmounts(raw: readonly number[], allowedCents: number): number[] {
  if (sumSafeCents([...raw]) <= allowedCents) return [...raw];
  return allocateProportionallyExact(allowedCents, [...raw], (num, den) => Number((num * 2n + den) / (den * 2n)));
}
