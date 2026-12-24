import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { businessInvestorParamsFor } from "./core/params.js";
import {
  computeScheduleCBusinessAmounts,
  type ScheduleCBusiness,
  type ScheduleCBusinessAmounts,
  type ScheduleCOtherExpense,
  type ScheduleCStartupCosts,
  type ScheduleEPropertyInput,
  type TaxYear,
} from "./core/schemas.js";
import { evaluateScheduleCSafeHarbors, type ScheduleCSafeHarborsEvaluation } from "./schedule-c-safe-harbors.js";

export interface Section195StartupResult {
  description: string;
  placedInServiceDate: string;
  placedInServiceYear: number;
  placedInServiceMonth: number;
  totalCostCents: number;
  phaseoutReductionCents: number;
  immediateDeductionCents: number;
  amortizableBasisCents: number;
  monthsInCurrentYear: number;
  currentYearAmortizationCents: number;
  totalCurrentYearDeductionCents: number;
  beganInCurrentYear: boolean;
}

export interface ScheduleCBusinessBreakResult {
  businessIndex: number;
  owner: "primary" | "spouse";
  businessName: string;
  vehicleMethod: "actual" | "standard_mileage";
  businessMiles: number;
  carAndTruckCents: number;
  grossMealsCents?: number;
  mealsCapApplied: boolean;
  dotMealsRateApplied: boolean;
  deductibleMealsCents: number;
  rentOtherPropertyCents: number;
  travelCents: number;
  utilitiesCents: number;
  partVExpenses: ScheduleCOtherExpense[];
  creativeExpenses263AhCents: number;
  startup?: Section195StartupResult;
  safeHarbors?: ScheduleCSafeHarborsEvaluation;
  amounts: ScheduleCBusinessAmounts;
}

export interface ScheduleCBreaksSummary {
  businesses: ScheduleCBusinessBreakResult[];
  totalMileageDeductionCents: number;
  totalMealsDeductionCents: number;
  totalCreativeExpenses263AhCents: number;
  totalStartupImmediateCents: number;
  totalStartupAmortizationCents: number;
  totalStartupDeductionCents: number;
  totalBusinessTravelDeductionCents: number;
  totalDeMinimisDeductionCents: number;
  totalPhoneInternetDeductionCents: number;
  totalWorkClothesDeductionCents: number;
  totalAugustaRuleDeductionCents: number;
  warnings: EngineWarning[];
}

function parseStartupDate(startup: ScheduleCStartupCosts, fallbackYear: number): { year: number; month: number; iso: string } {
  const match = startup.placedInServiceDate ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(startup.placedInServiceDate) : null;
  if (match) {
    const year = Number(match[1]);
    const month = Math.max(1, Math.min(12, Number(match[2])));
    return { year, month, iso: `${match[2]}/${match[1]}` };
  }
  const year = startup.placedInServiceYear ?? fallbackYear;
  return { year, month: 1, iso: `01/${year}` };
}

function secondHalfBusinessMiles(business: ScheduleCBusiness, taxYear: TaxYear): number {
  if (businessInvestorParamsFor(taxYear).mileage.secondHalfCentsPerMileTenths === undefined) return 0;
  return business.businessMilesSecondHalf2022 ?? 0;
}

function scheduleCMileage(business: ScheduleCBusiness, taxYear: TaxYear): { totalMiles: number; firstMiles: number; secondMiles: number } {
  const secondHalfMiles = secondHalfBusinessMiles(business, taxYear);
  const totalMiles = business.businessMiles ?? secondHalfMiles;
  const secondMiles = Math.min(secondHalfMiles, totalMiles);
  return { totalMiles, secondMiles, firstMiles: Math.max(0, totalMiles - secondMiles) };
}

function usesStandardMileage(business: ScheduleCBusiness, taxYear: TaxYear): boolean {
  if (business.vehicleMethod !== undefined) return business.vehicleMethod === "standard_mileage";
  return scheduleCMileage(business, taxYear).totalMiles > 0 && business.carAndTruckCents === 0;
}

export function effectiveScheduleCCarAndTruckCents(business: ScheduleCBusiness, taxYear: TaxYear, math: LineMath): number {
  const parkingAndTollsCents = math.line(business.parkingAndTollsCents);
  if (!usesStandardMileage(business, taxYear)) return sumSafeCents([math.line(business.carAndTruckCents), parkingAndTollsCents]);
  const mileage = businessInvestorParamsFor(taxYear).mileage;
  const { firstMiles, secondMiles } = scheduleCMileage(business, taxYear);
  const firstCents = firstMiles > 0 ? math.roundRational(BigInt(firstMiles) * BigInt(mileage.centsPerMileTenths), 10n) : 0;
  const secondCents =
    secondMiles > 0 && mileage.secondHalfCentsPerMileTenths !== undefined
      ? math.roundRational(BigInt(secondMiles) * BigInt(mileage.secondHalfCentsPerMileTenths), 10n)
      : 0;
  return sumSafeCents([firstCents, secondCents, parkingAndTollsCents]);
}

export function effectiveScheduleCMealsCents(business: ScheduleCBusiness, taxYear: TaxYear, math: LineMath): number {
  if (business.grossMealsCents === undefined) return math.line(business.deductibleMealsCents);
  const grossCents = math.line(business.grossMealsCents);
  if (business.applyMealsFiftyPercentCap === false) return grossCents;
  const meals = businessInvestorParamsFor(taxYear).meals;
  if (taxYear === 2022 && business.restaurantMeals2022 === true) {
    return math.applyRationalRate(grossCents, meals.restaurantRateNum, meals.restaurantRateDen);
  }
  if (business.dotHoursOfServiceMeals === true) {
    return math.applyRationalRate(grossCents, meals.dotRateNum, meals.dotRateDen);
  }
  return math.applyRationalRate(grossCents, meals.rateNum, meals.rateDen);
}

export function calculateSection195StartupCosts(
  startup: ScheduleCStartupCosts | undefined,
  taxYear: TaxYear,
  math: LineMath,
): Section195StartupResult | undefined {
  if (!startup || startup.totalCostCents <= 0) return undefined;
  const params = businessInvestorParamsFor(taxYear).section195;
  const placed = parseStartupDate(startup, taxYear);
  const totalCostCents = math.line(startup.totalCostCents);
  const phaseoutReductionCents = Math.max(0, sumSafeCents([totalCostCents, -params.phaseoutThresholdCents]));
  const reducedCapCents = Math.max(0, sumSafeCents([params.immediateDeductionCapCents, -phaseoutReductionCents]));
  const firstYearCapCents = Math.min(totalCostCents, reducedCapCents);
  const amortizableBasisCents = Math.max(0, sumSafeCents([totalCostCents, -firstYearCapCents]));

  let immediateDeductionCents = 0;
  let monthsInCurrentYear = 0;
  let currentYearAmortizationCents = 0;

  if (taxYear === placed.year) {
    immediateDeductionCents = firstYearCapCents;
    monthsInCurrentYear = Math.max(0, 13 - placed.month);
    if (amortizableBasisCents > 0 && monthsInCurrentYear > 0) {
      const rawAmort = math.roundRational(BigInt(amortizableBasisCents) * BigInt(monthsInCurrentYear), BigInt(params.amortizationMonths));
      currentYearAmortizationCents = Math.min(amortizableBasisCents, rawAmort);
    }
  } else if (taxYear > placed.year) {
    const priorMonths = 13 - placed.month + (taxYear - placed.year - 1) * 12;
    const remainingMonths = Math.max(0, params.amortizationMonths - priorMonths);
    monthsInCurrentYear = Math.min(12, remainingMonths);
    const priorAmortCents = math.line(startup.priorAmortizationCents);
    const remainingBasisCents = Math.max(0, sumSafeCents([amortizableBasisCents, -priorAmortCents]));
    if (monthsInCurrentYear > 0 && remainingBasisCents > 0) {
      const rawAmort = math.roundRational(BigInt(amortizableBasisCents) * BigInt(monthsInCurrentYear), BigInt(params.amortizationMonths));
      currentYearAmortizationCents = Math.min(remainingBasisCents, rawAmort);
    }
  }

  return {
    description: startup.description?.trim() || "IRC 195 startup costs",
    placedInServiceDate: placed.iso,
    placedInServiceYear: placed.year,
    placedInServiceMonth: placed.month,
    totalCostCents,
    phaseoutReductionCents,
    immediateDeductionCents,
    amortizableBasisCents,
    monthsInCurrentYear,
    currentYearAmortizationCents,
    totalCurrentYearDeductionCents: sumSafeCents([immediateDeductionCents, currentYearAmortizationCents]),
    beganInCurrentYear: taxYear === placed.year,
  };
}

export function resolveScheduleCBusinessForYear(
  business: ScheduleCBusiness,
  taxYear: TaxYear,
  math: LineMath,
  businessIndex = 0,
  scheduleEProperties?: readonly ScheduleEPropertyInput[],
): ScheduleCBusinessBreakResult {
  const carAndTruckCents = effectiveScheduleCCarAndTruckCents(business, taxYear, math);
  const deductibleMealsCents = effectiveScheduleCMealsCents(business, taxYear, math);
  const startup = calculateSection195StartupCosts(business.startupCosts, taxYear, math);
  const creativeExpenses263AhCents = math.line(business.creativeExpenses263AhCents ?? 0);
  const safeHarbors = evaluateScheduleCSafeHarbors(business, scheduleEProperties, math);
  const travelCents = sumSafeCents([math.line(business.travelCents), safeHarbors.travelDeltaCents]);
  const utilitiesCents = sumSafeCents([math.line(business.utilitiesCents), safeHarbors.utilitiesDeltaCents]);
  const rentOtherPropertyCents = sumSafeCents([math.line(business.rentOtherPropertyCents), safeHarbors.rentOtherPropertyDeltaCents]);
  const extraOtherExpenses = [
    ...(creativeExpenses263AhCents > 0
      ? [{ description: "Qualified creative expenses (IRC 263A(h))", amountCents: creativeExpenses263AhCents }]
      : []),
    ...(startup && startup.immediateDeductionCents > 0
      ? [{ description: `${startup.description} (IRC 195 first-year deduction)`, amountCents: startup.immediateDeductionCents }]
      : []),
    ...(startup && startup.currentYearAmortizationCents > 0
      ? [
          {
            description: `${startup.description} (IRC 195 amortization, Form 4562 Part VI)`,
            amountCents: startup.currentYearAmortizationCents,
          },
        ]
      : []),
    ...safeHarbors.otherExpenses,
  ];
  const effectiveBusiness: ScheduleCBusiness =
    carAndTruckCents === business.carAndTruckCents &&
    business.parkingAndTollsCents === 0 &&
    deductibleMealsCents === business.deductibleMealsCents &&
    travelCents === business.travelCents &&
    utilitiesCents === business.utilitiesCents &&
    rentOtherPropertyCents === business.rentOtherPropertyCents &&
    extraOtherExpenses.length === 0
      ? business
      : {
          ...business,
          carAndTruckCents,
          parkingAndTollsCents: 0,
          deductibleMealsCents,
          travelCents,
          utilitiesCents,
          rentOtherPropertyCents,
          otherExpenses: [...business.otherExpenses, ...extraOtherExpenses],
        };
  const partVExpenses: ScheduleCOtherExpense[] = [
    ...business.otherExpenses
      .map((item) => ({ description: item.description, amountCents: math.line(item.amountCents) }))
      .filter((item) => item.amountCents > 0),
    ...extraOtherExpenses.filter((item) => item.amountCents > 0),
  ];
  const amounts = computeScheduleCBusinessAmounts(effectiveBusiness, math.line);
  return {
    businessIndex,
    owner: business.owner,
    businessName: business.businessName?.trim() || `Business ${businessIndex + 1}`,
    vehicleMethod: usesStandardMileage(business, taxYear) ? "standard_mileage" : "actual",
    businessMiles: scheduleCMileage(business, taxYear).totalMiles,
    carAndTruckCents,
    ...(business.grossMealsCents !== undefined && { grossMealsCents: math.line(business.grossMealsCents) }),
    mealsCapApplied: business.grossMealsCents !== undefined && business.applyMealsFiftyPercentCap !== false,
    dotMealsRateApplied:
      business.grossMealsCents !== undefined &&
      business.applyMealsFiftyPercentCap !== false &&
      business.dotHoursOfServiceMeals === true &&
      !(taxYear === 2022 && business.restaurantMeals2022 === true),
    deductibleMealsCents,
    rentOtherPropertyCents,
    travelCents,
    utilitiesCents,
    partVExpenses,
    creativeExpenses263AhCents,
    ...(startup && { startup }),
    ...(safeHarbors.hasAnyStructured && { safeHarbors }),
    amounts,
  };
}

export function summarizeScheduleCBreaks(
  businesses: readonly ScheduleCBusiness[],
  taxYear: TaxYear,
  math: LineMath,
  scheduleEProperties?: readonly ScheduleEPropertyInput[],
): ScheduleCBreaksSummary | undefined {
  if (businesses.length === 0) return undefined;
  const resolved = businesses.map((biz, index) => resolveScheduleCBusinessForYear(biz, taxYear, math, index, scheduleEProperties));
  const hasAnyStructured = resolved.some(
    (row) =>
      row.vehicleMethod === "standard_mileage" ||
      row.grossMealsCents !== undefined ||
      row.creativeExpenses263AhCents > 0 ||
      row.startup !== undefined ||
      row.safeHarbors !== undefined,
  );
  if (!hasAnyStructured) return undefined;
  const warnings: EngineWarning[] = [];
  const totalCreativeExpenses263AhCents = sumSafeCents(resolved.map((row) => row.creativeExpenses263AhCents));
  if (totalCreativeExpenses263AhCents > 0) {
    warnings.push({
      code: "IRC_263AH_CREATIVE_COSTS_EXPENSED",
      message: `Qualified creative expenses (${formatUsd(totalCreativeExpenses263AhCents)}) deducted currently on Schedule C under IRC 263A(h) exemption from uniform capitalization.`,
    });
  }
  const totalStartupAmortizationCents = sumSafeCents(resolved.map((row) => row.startup?.currentYearAmortizationCents ?? 0));
  if (totalStartupAmortizationCents > 0) {
    warnings.push({
      code: "SECTION_195_AMORTIZATION_FORM_4562",
      message: `IRC 195 startup cost amortization (${formatUsd(totalStartupAmortizationCents)}) is reported on Form 4562, Part VI and carried to Schedule C, Part V.`,
    });
  }
  businesses.forEach((business, index) => {
    const row = resolved[index];
    if (row?.vehicleMethod !== "standard_mileage") return;
    if (business.carAndTruckCents > 0) {
      warnings.push({
        code: "SCHEDULE_C_CAR_AND_TRUCK_IGNORED_WITH_STANDARD_MILEAGE",
        message: `${row.businessName}: carAndTruckCents (${formatUsd(math.line(business.carAndTruckCents))}) was ignored because vehicleMethod is "standard_mileage" (actual car expenses cannot be combined with the standard mileage rate). Enter business parking fees and tolls in parkingAndTollsCents.`,
      });
    }
    const secondHalfMiles = secondHalfBusinessMiles(business, taxYear);
    if (secondHalfMiles <= row.businessMiles) return;
    warnings.push({
      code: "SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL",
      message: `${row.businessName}: July-December business miles (${secondHalfMiles}) exceed total business miles (${row.businessMiles}). Total business miles must cover the full year; only ${row.businessMiles} miles were deducted.`,
    });
  });
  for (const row of resolved) {
    if (row.safeHarbors) warnings.push(...row.safeHarbors.warnings);
  }
  return {
    businesses: resolved,
    totalMileageDeductionCents: sumSafeCents(resolved.map((row) => (row.vehicleMethod === "standard_mileage" ? row.carAndTruckCents : 0))),
    totalMealsDeductionCents: sumSafeCents(resolved.map((row) => row.deductibleMealsCents)),
    totalCreativeExpenses263AhCents,
    totalStartupImmediateCents: sumSafeCents(resolved.map((row) => row.startup?.immediateDeductionCents ?? 0)),
    totalStartupAmortizationCents,
    totalStartupDeductionCents: sumSafeCents(resolved.map((row) => row.startup?.totalCurrentYearDeductionCents ?? 0)),
    totalBusinessTravelDeductionCents: sumSafeCents(resolved.map((row) => row.safeHarbors?.businessTravel?.deductibleCents ?? 0)),
    totalDeMinimisDeductionCents: sumSafeCents(resolved.map((row) => row.safeHarbors?.deMinimis?.deductibleCents ?? 0)),
    totalPhoneInternetDeductionCents: sumSafeCents(resolved.map((row) => row.safeHarbors?.phoneInternet?.totalDeductibleCents ?? 0)),
    totalWorkClothesDeductionCents: sumSafeCents(resolved.map((row) => row.safeHarbors?.workClothes?.deductibleCents ?? 0)),
    totalAugustaRuleDeductionCents: sumSafeCents(resolved.map((row) => row.safeHarbors?.augustaRule?.deductibleCents ?? 0)),
    warnings,
  };
}
