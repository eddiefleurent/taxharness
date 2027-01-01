import { makeLineMath } from "../../tax/core/line-math.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode, ScheduleCBusiness, TaxReturnInput } from "../../tax/core/schemas.js";
import { resolveScheduleCBusinessForYear } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";

type ScheduleCBusinessBreakResult = ReturnType<typeof resolveScheduleCBusinessForYear>;

interface TxfResolvedScheduleCBusiness {
  business: ScheduleCBusiness;
  index: number;
  resolved: ScheduleCBusinessBreakResult;
  oilGasDepletionCents: number;
  oilGasIdcCents: number;
  oilGasDeductionCents: number;
  baseExpenseTotalCents: number;
}

export function txfScheduleCBusinesses(
  input: TaxReturnInput,
  includesSpouse: boolean,
  mode: RoundingMode,
  result?: TaxCalculationResult,
): TxfResolvedScheduleCBusiness[] {
  const allBusinesses = input.scheduleCBusinesses ?? [];
  const included = includesSpouse ? allBusinesses : allBusinesses.filter((b) => b.owner !== "spouse");
  const math = makeLineMath(mode);
  const oilGasProps = result?.federal.oilGasBreaks?.properties ?? [];

  return included.map((business, index) => {
    const resolved =
      result?.federal.scheduleCBreaks?.businesses[index] ??
      resolveScheduleCBusinessForYear(business, input.taxYear, math, index, input.scheduleEProperties);
    const attachedOilGas = oilGasProps.filter((p) => p.source === "schedule_c" && p.businessIndex === index);
    const oilGasDepletionCents = sumSafeCents(attachedOilGas.map((p) => p.allowedDepletionCents));
    const oilGasIdcCents = sumSafeCents(attachedOilGas.map((p) => p.idcDeductionCents));
    const oilGasDeductionCents = sumSafeCents([oilGasDepletionCents, oilGasIdcCents]);
    const baseExpenseTotalCents = sumSafeCents([
      resolved.amounts.totalExpensesCents,
      resolved.amounts.homeOfficeCents,
      oilGasDeductionCents,
    ]);
    return { business, index, resolved, oilGasDepletionCents, oilGasIdcCents, oilGasDeductionCents, baseExpenseTotalCents };
  });
}

export function txfScheduleCManualEntryNotices(
  input: TaxReturnInput,
  includesSpouse: boolean,
  mode: RoundingMode,
  result?: TaxCalculationResult,
): string[] {
  const notices: string[] = [];
  const entries = txfScheduleCBusinesses(input, includesSpouse, mode, result);

  const mileageEntries = entries.filter(
    (entry) =>
      entry.resolved.vehicleMethod === "standard_mileage" && (entry.resolved.businessMiles > 0 || entry.resolved.carAndTruckCents > 0),
  );
  if (mileageEntries.length > 0) {
    const totalMileageCents = sumSafeCents(mileageEntries.map((entry) => entry.resolved.carAndTruckCents));
    notices.push(
      `Schedule C standard mileage deduction (${formatUsd(totalMileageCents)}) is carried in TXF N302 as a lump-sum expense; complete Schedule C Part IV (Information on Your Vehicle) in desktop tax software.`,
    );
  }

  const mealsEntries = entries.filter((entry) => entry.resolved.grossMealsCents !== undefined && entry.resolved.grossMealsCents > 0);
  if (mealsEntries.length > 0) {
    const totalDeductibleMealsCents = sumSafeCents(mealsEntries.map((entry) => entry.resolved.deductibleMealsCents));
    const hasDot = mealsEntries.some((entry) => entry.resolved.dotMealsRateApplied);
    const isFullRestaurantRate = (entry: TxfResolvedScheduleCBusiness) =>
      input.taxYear === 2022 && entry.business.restaurantMeals2022 === true && entry.resolved.mealsCapApplied;
    const hasRestaurant = mealsEntries.some(isFullRestaurantRate);
    const hasStandardCap = mealsEntries.some(
      (entry) => entry.resolved.mealsCapApplied && !entry.resolved.dotMealsRateApplied && !isFullRestaurantRate(entry),
    );
    const limitedLabel =
      hasDot && hasStandardCap ? "50% / 80% DOT cap" : hasDot ? "80% DOT hours-of-service cap" : hasStandardCap ? "50% cap" : undefined;
    const rateLabels = [limitedLabel, hasRestaurant ? "100% restaurant-meals rate for 2022" : undefined].filter(Boolean);
    const capLabel = rateLabels.join(" and ") || "applicable meals cap";
    notices.push(
      `Schedule C deductible meals (${formatUsd(totalDeductibleMealsCents)} after the ${capLabel}) are carried in TXF N302 as a lump-sum expense; verify Schedule C Line 24b in desktop tax software so the meals limit is not applied twice.`,
    );
  }

  const startupEntries = entries.filter((entry) => (entry.resolved.startup?.totalCurrentYearDeductionCents ?? 0) > 0);
  if (startupEntries.length > 0) {
    const totalStartupCents = sumSafeCents(startupEntries.map((entry) => entry.resolved.startup?.totalCurrentYearDeductionCents ?? 0));
    const totalAmortCents = sumSafeCents(startupEntries.map((entry) => entry.resolved.startup?.currentYearAmortizationCents ?? 0));
    const amortNote =
      totalAmortCents > 0 ? ` including ${formatUsd(totalAmortCents)} of current-year amortization requiring Form 4562 Part VI` : "";
    notices.push(
      `Schedule C IRC Section 195 startup costs deduction (${formatUsd(totalStartupCents)}${amortNote}) is carried in TXF N302; verify Schedule C Part V${totalAmortCents > 0 ? " and attach Form 4562 Part VI" : ""} in desktop tax software.`,
    );
  }

  const totalCreativeCents = sumSafeCents(entries.map((entry) => entry.resolved.creativeExpenses263AhCents));
  if (totalCreativeCents > 0) {
    notices.push(
      `Schedule C IRC Section 263A(h) qualified creative expenses (${formatUsd(totalCreativeCents)}) are carried in TXF N302; verify Schedule C Part V reporting in desktop tax software.`,
    );
  }

  const safeHarborParts: string[] = [];
  const totalTravelCents = sumSafeCents(entries.map((entry) => entry.resolved.safeHarbors?.businessTravel?.deductibleCents ?? 0));
  const hasDisallowedTravel = entries.some((entry) => (entry.resolved.safeHarbors?.businessTravel?.disallowedCents ?? 0) > 0);
  if (totalTravelCents > 0 || hasDisallowedTravel) {
    safeHarborParts.push(`business travel (${formatUsd(totalTravelCents)})`);
  }
  const totalDeMinimisCents = sumSafeCents(entries.map((entry) => entry.resolved.safeHarbors?.deMinimis?.deductibleCents ?? 0));
  const hasExcludedDeMinimis = entries.some((entry) => (entry.resolved.safeHarbors?.deMinimis?.excludedOverThresholdCents ?? 0) > 0);
  if (totalDeMinimisCents > 0 || hasExcludedDeMinimis) {
    safeHarborParts.push(`de minimis safe harbor (${formatUsd(totalDeMinimisCents)})`);
  }
  const totalPhoneInternetCents = sumSafeCents(
    entries.map((entry) => entry.resolved.safeHarbors?.phoneInternet?.totalDeductibleCents ?? 0),
  );
  if (totalPhoneInternetCents > 0) {
    safeHarborParts.push(`phone and internet allocation (${formatUsd(totalPhoneInternetCents)})`);
  }
  const totalWorkClothesCents = sumSafeCents(entries.map((entry) => entry.resolved.safeHarbors?.workClothes?.deductibleCents ?? 0));
  const hasDisallowedWorkClothes = entries.some((entry) => (entry.resolved.safeHarbors?.workClothes?.disallowedCents ?? 0) > 0);
  if (totalWorkClothesCents > 0 || hasDisallowedWorkClothes) {
    safeHarborParts.push(`work clothes (${formatUsd(totalWorkClothesCents)})`);
  }
  if (safeHarborParts.length > 0) {
    const deMinimisElection =
      totalDeMinimisCents > 0 ? " and attach the annual Treas. Reg. 1.263(a)-1(f) de minimis safe harbor election statement" : "";
    notices.push(
      `Schedule C safe harbor items (${safeHarborParts.join(", ")}) are reflected in TXF N302; verify line placement${deMinimisElection} in desktop tax software.`,
    );
  }

  const totalAugustaRentCents = sumSafeCents(entries.map((entry) => entry.resolved.safeHarbors?.augustaRule?.grossRentCents ?? 0));
  if (totalAugustaRentCents > 0) {
    notices.push(
      `Schedule C Augusta rule self-rental (${formatUsd(totalAugustaRentCents)}) is not deductible on Schedule C and is not included in TXF N302.`,
    );
  }

  const totalOilGasDepletionCents = sumSafeCents(entries.map((entry) => entry.oilGasDepletionCents));
  const totalOilGasIdcCents = sumSafeCents(entries.map((entry) => entry.oilGasIdcCents));
  const hasUnresolvedScheduleCOilGas = !result && entries.some((entry) => entry.business.oilGas !== undefined);
  if (totalOilGasDepletionCents > 0 || totalOilGasIdcCents > 0 || hasUnresolvedScheduleCOilGas) {
    const totalOilGasCents = sumSafeCents([totalOilGasDepletionCents, totalOilGasIdcCents]);
    const detail =
      totalOilGasCents > 0
        ? `(${formatUsd(totalOilGasCents)}: depletion ${formatUsd(totalOilGasDepletionCents)}, IDC ${formatUsd(totalOilGasIdcCents)}) are carried in TXF N302`
        : "require calculation results to populate TXF N302";
    notices.push(
      `Schedule C oil and gas depletion and intangible drilling costs ${detail}; verify Schedule C Line 12, Form 6251 AMT preferences, and Form 6198 at-risk limits in desktop tax software.`,
    );
  }

  const standaloneWorkingFromResult = (result?.federal.oilGasBreaks?.properties ?? []).filter(
    (p) => p.source === "standalone" && p.nonpassiveWorkingInterest,
  );
  const standaloneWorkingFromInput = !result
    ? (input.oilGasBreaks?.properties ?? []).filter((p) => p.isWorkingInterest && !p.limitedLiability)
    : [];
  if (standaloneWorkingFromResult.length > 0 || standaloneWorkingFromInput.length > 0) {
    const netLabel =
      standaloneWorkingFromResult.length > 0
        ? ` (${formatUsd(sumSafeCents(standaloneWorkingFromResult.map((p) => p.netOilGasIncomeCents)))} net)`
        : "";
    notices.push(
      `Standalone nonpassive oil and gas working interests${netLabel} are omitted from Schedule C TXF copies; enter them manually on Schedule C and verify Form 6251 AMT and Form 6198 at-risk limits in desktop tax software.`,
    );
  }

  return notices;
}
