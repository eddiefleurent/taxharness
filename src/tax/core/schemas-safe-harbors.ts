import { z } from "zod";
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
  phoneBusinessUsePercent: z
    .number()
    .min(0)
    .max(100)
    .default(0)
    .describe("Business-use percentage of phone service on a 0-100 scale (60% = 60, 100% = 100)."),
  internetAnnualCents: zeroCents,
  internetBusinessUsePercent: z
    .number()
    .min(0)
    .max(100)
    .default(0)
    .describe("Business-use percentage of internet service on a 0-100 scale (60% = 60, 100% = 100)."),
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
export type ScheduleESmallLandlordSafeHarbor = z.infer<typeof ScheduleESmallLandlordSafeHarborSchema>;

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
