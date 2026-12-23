import { calculateScheduleDTaxWorksheet, computeScheduleBracketTax } from "./brackets.js";
import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { type ReturnTaxParams, taxParamsFor } from "./core/params.js";
import type { FilingStatus, RoundingMode, ScheduleFInput, ScheduleJInput, TaxYear } from "./core/schemas.js";
import { type HistoricalScheduleJYear, SCHEDULE_J_HISTORICAL_BRACKETS, type ScheduleJBracketPair } from "./schedule-j-brackets.js";

export interface ScheduleFResult {
  owner: "primary" | "spouse";
  principalCropOrActivity: string;
  activityCode: string;
  accountingMethod: "cash" | "accrual";
  materialParticipation: boolean;
  allInvestmentAtRisk: boolean;
  line1aResaleSalesCents: number;
  line1bResaleCostCents: number;
  line1cResaleProfitCents: number;
  line2RaisedSalesCents: number;
  line3bCooperativeCents: number;
  line4bAgProgramsCents: number;
  line8OtherIncomeCents: number;
  line9GrossIncomeCents: number;
  partIII?: ReturnType<typeof computeScheduleFPartIII>;
  conservationEnteredCents: number;
  priorConservationCarryforwardCents: number;
  conservationCapCents: number;
  line12ConservationDeductionCents: number;
  conservationCarryforwardOutCents: number;
  otherFarmExpensesCents: number;
  line33TotalExpensesCents: number;
  line34NetFarmProfitCents: number;
}

type ScheduleJBaseRateYear = HistoricalScheduleJYear | TaxYear;

export interface ScheduleJCurrentYearGains {
  preferentialCapGainCents?: number;
  netCapitalGainCents: number;
  unrecapturedSection1250GainCents: number;
  rate28GainCents: number;
}

interface ScheduleJBaseYearLine {
  baseYearNumber: number;
  rateYearUsed: ScheduleJBaseRateYear;
  filingStatus: FilingStatus;
  baseTaxableIncomeCents: number;
  oneThirdElectedCents: number;
  combinedTaxableIncomeCents: number;
  recomputedTaxCents: number;
  priorYearTaxCents: number;
}

export interface ScheduleJResult {
  line1TaxableIncomeCents: number;
  line2aElectedFarmIncomeCents: number;
  line2bElectedCapitalGainCents: number;
  line2cElectedUnrecapturedSection1250GainCents: number;
  line3AdjustedTaxableIncomeCents: number;
  line4CurrentYearTaxCents: number;
  oneThirdElectedCents: number;
  baseYears: [ScheduleJBaseYearLine, ScheduleJBaseYearLine, ScheduleJBaseYearLine];
  line17TotalTaxCents: number;
  line22PriorBaseTaxesCents: number;
  line23ScheduleJTaxCents: number;
  regularIncomeTaxCents: number;
  applied: boolean;
  taxSavingsCents: number;
}

function clampBaseRateYear(year: number): { rateYear: ScheduleJBaseRateYear; approximated: boolean } {
  if (year < 2019) return { rateYear: 2019, approximated: true };
  if (year === 2019) return { rateYear: 2019, approximated: false };
  if (year === 2020) return { rateYear: 2020, approximated: false };
  if (year === 2021) return { rateYear: 2021, approximated: false };
  if (year === 2022) return { rateYear: 2022, approximated: false };
  if (year === 2023) return { rateYear: 2023, approximated: false };
  if (year === 2024) return { rateYear: 2024, approximated: false };
  if (year === 2025) return { rateYear: 2025, approximated: false };
  if (year === 2026) return { rateYear: 2026, approximated: false };
  return { rateYear: 2026, approximated: true };
}

function bracketsForBaseYear(rateYear: ScheduleJBaseRateYear, filingStatus: FilingStatus): ScheduleJBracketPair {
  if (rateYear === 2019 || rateYear === 2020 || rateYear === 2021) {
    return SCHEDULE_J_HISTORICAL_BRACKETS[rateYear][filingStatus];
  }
  const { ordinaryBrackets, ltcgBrackets } = taxParamsFor(rateYear, filingStatus, false).federal;
  return { ordinaryBrackets, ltcgBrackets };
}

function computeScheduleFPartIII(p: NonNullable<ScheduleFInput["accrualPartIII"]>, line: LineMath["line"]) {
  const l37 = line(p.salesCents);
  const l38b = line(p.cooperativeDistributionsTaxableCents);
  const l39b = line(p.agProgramPaymentsTaxableCents);
  const l40a = line(p.cccLoansElectionCents);
  const l40c = line(p.cccLoansForfeitedTaxableCents);
  const l41 = line(p.cropInsuranceProceedsCents);
  const l42 = line(p.customHireIncomeCents);
  const l43 = line(p.otherIncomeCents);
  const l44 = sumSafeCents([l37, l38b, l39b, l40a, l40c, l41, l42, l43]);
  const l45 = line(p.beginningInventoryCents);
  const l46 = line(p.costOfPurchasesCents);
  const l47 = sumSafeCents([l45, l46]);
  const l48 = line(p.endingInventoryCents);
  const l49 = sumSafeCents([l47, -l48]);
  const l50 = sumSafeCents([l44, -l49]);
  return {
    line37SalesCents: l37,
    line38aCooperativeTotalCents: p.cooperativeDistributionsTotalCents !== undefined ? line(p.cooperativeDistributionsTotalCents) : l38b,
    line38bCooperativeTaxableCents: l38b,
    line39aAgProgramsTotalCents: p.agProgramPaymentsTotalCents !== undefined ? line(p.agProgramPaymentsTotalCents) : l39b,
    line39bAgProgramsTaxableCents: l39b,
    line40aCccLoansElectionCents: l40a,
    line40bCccLoansForfeitedCents: p.cccLoansForfeitedCents !== undefined ? line(p.cccLoansForfeitedCents) : l40c,
    line40cCccLoansForfeitedTaxableCents: l40c,
    line41CropInsuranceCents: l41,
    line42CustomHireCents: l42,
    line43OtherIncomeCents: l43,
    line44SubtotalIncomeCents: l44,
    line45BeginningInventoryCents: l45,
    line46CostOfPurchasesCents: l46,
    line47TotalInventoryCents: l47,
    line48EndingInventoryCents: l48,
    line49CostOfProductsSoldCents: l49,
    line50GrossIncomeCents: l50,
  };
}

export function calculateScheduleF(
  input: ScheduleFInput | undefined,
  includesSpouseWages: boolean,
  math: LineMath,
): { result: ScheduleFResult; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const { line, applyRationalRate } = math;
  const owner: "primary" | "spouse" = input.owner === "spouse" && includesSpouseWages ? "spouse" : "primary";
  const conservationEnteredCents = line(input.conservationExpensesCents);
  const priorConservationCarryforwardCents = line(input.priorConservationCarryforwardCents);
  const totalConservationAvailableCents = sumSafeCents([conservationEnteredCents, priorConservationCarryforwardCents]);
  const otherFarmExpensesCents = line(input.otherFarmExpensesCents);

  const isAccrualPartIII = input.accountingMethod === "accrual" && input.accrualPartIII !== undefined;
  const partIII = isAccrualPartIII && input.accrualPartIII ? computeScheduleFPartIII(input.accrualPartIII, line) : undefined;
  const line1aResaleSalesCents = partIII ? 0 : line(input.livestockResaleSalesCents);
  const line1bResaleCostCents = partIII ? 0 : line(input.livestockResaleCostCents);
  const line1cResaleProfitCents = sumSafeCents([line1aResaleSalesCents, -line1bResaleCostCents]);
  const line2RaisedSalesCents = partIII ? 0 : line(input.raisedProductsSalesCents);
  const line3bCooperativeCents = partIII ? 0 : line(input.cooperativeDistributionsCents);
  const line4bAgProgramsCents = partIII ? 0 : line(input.agProgramPaymentsCents);
  const line8OtherIncomeCents = partIII ? 0 : line(input.otherFarmIncomeCents);
  const line9GrossIncomeCents = partIII
    ? partIII.line50GrossIncomeCents
    : sumSafeCents([line1cResaleProfitCents, line2RaisedSalesCents, line3bCooperativeCents, line4bAgProgramsCents, line8OtherIncomeCents]);
  const hasActivity = partIII
    ? partIII.line44SubtotalIncomeCents !== 0 ||
      partIII.line45BeginningInventoryCents !== 0 ||
      partIII.line46CostOfPurchasesCents !== 0 ||
      partIII.line48EndingInventoryCents !== 0
    : line1aResaleSalesCents !== 0 ||
      line1bResaleCostCents !== 0 ||
      line2RaisedSalesCents !== 0 ||
      line3bCooperativeCents !== 0 ||
      line4bAgProgramsCents !== 0 ||
      line8OtherIncomeCents !== 0;
  if (!hasActivity && totalConservationAvailableCents === 0 && otherFarmExpensesCents === 0) return undefined;

  const conservationCapCents = line9GrossIncomeCents > 0 ? applyRationalRate(line9GrossIncomeCents, 1n, 4n) : 0;
  const line12ConservationDeductionCents = Math.min(totalConservationAvailableCents, conservationCapCents);
  const conservationCarryforwardOutCents = sumSafeCents([totalConservationAvailableCents, -line12ConservationDeductionCents]);
  const line33TotalExpensesCents = sumSafeCents([line12ConservationDeductionCents, otherFarmExpensesCents]);
  const line34NetFarmProfitCents = sumSafeCents([line9GrossIncomeCents, -line33TotalExpensesCents]);

  const warnings: EngineWarning[] = [];
  if (conservationCarryforwardOutCents > 0) {
    warnings.push({
      code: "SCHEDULE_F_CONSERVATION_CARRYFORWARD",
      message: `IRC 175 soil and water conservation expenses exceeded 25% of gross farm income (${formatUsd(conservationCapCents)}); carry forward ${formatUsd(conservationCarryforwardOutCents)} to future tax years.`,
    });
  }

  return {
    result: {
      owner,
      principalCropOrActivity: input.principalCropOrActivity?.trim() || "Farming",
      activityCode: input.activityCode?.trim() || "111998",
      accountingMethod: input.accountingMethod,
      materialParticipation: input.materialParticipation,
      allInvestmentAtRisk: input.allInvestmentAtRisk,
      line1aResaleSalesCents,
      line1bResaleCostCents,
      line1cResaleProfitCents,
      line2RaisedSalesCents,
      line3bCooperativeCents,
      line4bAgProgramsCents,
      line8OtherIncomeCents,
      line9GrossIncomeCents,
      ...(partIII && { partIII }),
      conservationEnteredCents,
      priorConservationCarryforwardCents,
      conservationCapCents,
      line12ConservationDeductionCents,
      conservationCarryforwardOutCents,
      otherFarmExpensesCents,
      line33TotalExpensesCents,
      line34NetFarmProfitCents,
    },
    warnings,
  };
}

export function calculateScheduleJ(
  input: ScheduleJInput | undefined,
  taxableIncomeCents: number,
  regularIncomeTaxCents: number,
  params: Pick<ReturnTaxParams, "filingStatus" | "federal"> & { taxYear: number },
  roundingMode: RoundingMode,
  math: LineMath,
  currentYearGains: ScheduleJCurrentYearGains = { netCapitalGainCents: 0, unrecapturedSection1250GainCents: 0, rate28GainCents: 0 },
): { result: ScheduleJResult; warnings: EngineWarning[] } | undefined {
  if (!input) return undefined;
  const line1TaxableIncomeCents = Math.max(0, taxableIncomeCents);
  const line2aElectedFarmIncomeCents = Math.min(math.line(input.electedFarmIncomeCents), line1TaxableIncomeCents);
  if (line2aElectedFarmIncomeCents <= 0) return undefined;

  const currentNetCapitalGainCents = Math.max(0, currentYearGains.netCapitalGainCents);
  const currentS1250GainCents = Math.min(currentNetCapitalGainCents, Math.max(0, currentYearGains.unrecapturedSection1250GainCents));
  const currentRate28GainCents = Math.min(
    sumSafeCents([currentNetCapitalGainCents, -currentS1250GainCents]),
    Math.max(0, currentYearGains.rate28GainCents),
  );
  const requestedLine2bCents = math.line(input.electedCapitalGainCents);
  const line2bElectedCapitalGainCents = Math.min(
    line2aElectedFarmIncomeCents,
    currentNetCapitalGainCents,
    currentYearGains.preferentialCapGainCents ?? currentNetCapitalGainCents,
    requestedLine2bCents,
  );
  const non1250CapitalGainCents = Math.max(0, sumSafeCents([currentNetCapitalGainCents, -currentS1250GainCents]));
  const minLine2cCents = Math.max(0, sumSafeCents([line2bElectedCapitalGainCents, -non1250CapitalGainCents]));
  const line2cElectedUnrecapturedSection1250GainCents = Math.min(
    line2bElectedCapitalGainCents,
    currentS1250GainCents,
    Math.max(math.line(input.electedUnrecapturedSection1250GainCents), minLine2cCents),
  );

  const line3AdjustedTaxableIncomeCents = sumSafeCents([line1TaxableIncomeCents, -line2aElectedFarmIncomeCents]);
  const line4NetCapitalGainCents = Math.max(0, sumSafeCents([currentNetCapitalGainCents, -line2bElectedCapitalGainCents]));
  const line4S1250GainCents = Math.min(
    line4NetCapitalGainCents,
    Math.max(0, sumSafeCents([currentS1250GainCents, -line2cElectedUnrecapturedSection1250GainCents])),
  );
  const line4Rate28GainCents = Math.min(sumSafeCents([line4NetCapitalGainCents, -line4S1250GainCents]), currentRate28GainCents);
  const line4CurrentYearTaxCents = calculateScheduleDTaxWorksheet(
    line3AdjustedTaxableIncomeCents,
    line4NetCapitalGainCents,
    line4S1250GainCents,
    params,
    roundingMode,
    line4Rate28GainCents,
  ).incomeTaxCents;
  const oneThirdElectedCents = math.roundRational(BigInt(line2aElectedFarmIncomeCents), 3n);
  const oneThirdElectedCapitalGainCents = math.roundRational(BigInt(line2bElectedCapitalGainCents), 3n);
  const oneThirdElectedS1250GainCents = math.roundRational(BigInt(line2cElectedUnrecapturedSection1250GainCents), 3n);

  const warnings: EngineWarning[] = [];
  let hadApproximatedBaseYear = false;

  const evalBaseYear = (
    offset: number,
    baseTaxableRaw: number,
    priorTaxRaw: number,
    statusOverride: FilingStatus | undefined,
    baseNetCapitalGainRaw: number,
    baseS1250GainRaw: number,
    baseRate28GainRaw: number,
  ): ScheduleJBaseYearLine => {
    const baseYearNumber = params.taxYear - offset;
    const { rateYear, approximated } = clampBaseRateYear(baseYearNumber);
    if (approximated) hadApproximatedBaseYear = true;
    const filingStatus = statusOverride ?? params.filingStatus;
    const baseBrackets = bracketsForBaseYear(rateYear, filingStatus);
    const baseTaxableIncomeCents = math.line(baseTaxableRaw);
    const priorYearTaxCents = math.line(priorTaxRaw);
    const combinedTaxableIncomeCents = sumSafeCents([baseTaxableIncomeCents, oneThirdElectedCents]);
    const baseNetCapGainCents = math.line(baseNetCapitalGainRaw);
    const baseS1250Cents = Math.min(baseNetCapGainCents, math.line(baseS1250GainRaw));
    const baseRate28Cents = Math.min(sumSafeCents([baseNetCapGainCents, -baseS1250Cents]), math.line(baseRate28GainRaw));
    const combinedNetCapGainCents = sumSafeCents([baseNetCapGainCents, oneThirdElectedCapitalGainCents]);
    const combinedS1250Cents = Math.min(combinedNetCapGainCents, sumSafeCents([baseS1250Cents, oneThirdElectedS1250GainCents]));
    const combinedRate28Cents = Math.min(sumSafeCents([combinedNetCapGainCents, -combinedS1250Cents]), baseRate28Cents);
    const recomputedTaxCents =
      combinedTaxableIncomeCents <= 0
        ? 0
        : combinedNetCapGainCents > 0
          ? calculateScheduleDTaxWorksheet(
              combinedTaxableIncomeCents,
              combinedNetCapGainCents,
              combinedS1250Cents,
              { federal: baseBrackets },
              roundingMode,
              combinedRate28Cents,
            ).incomeTaxCents
          : computeScheduleBracketTax(combinedTaxableIncomeCents, baseBrackets.ordinaryBrackets, roundingMode);
    return {
      baseYearNumber,
      rateYearUsed: rateYear,
      filingStatus,
      baseTaxableIncomeCents,
      oneThirdElectedCents,
      combinedTaxableIncomeCents,
      recomputedTaxCents,
      priorYearTaxCents,
    };
  };

  const b1 = evalBaseYear(
    3,
    input.baseYear1TaxableIncomeCents,
    input.baseYear1TaxCents,
    input.baseYear1FilingStatus,
    input.baseYear1NetCapitalGainCents,
    input.baseYear1UnrecapturedSection1250GainCents,
    input.baseYear1Rate28GainCents,
  );
  const b2 = evalBaseYear(
    2,
    input.baseYear2TaxableIncomeCents,
    input.baseYear2TaxCents,
    input.baseYear2FilingStatus,
    input.baseYear2NetCapitalGainCents,
    input.baseYear2UnrecapturedSection1250GainCents,
    input.baseYear2Rate28GainCents,
  );
  const b3 = evalBaseYear(
    1,
    input.baseYear3TaxableIncomeCents,
    input.baseYear3TaxCents,
    input.baseYear3FilingStatus,
    input.baseYear3NetCapitalGainCents,
    input.baseYear3UnrecapturedSection1250GainCents,
    input.baseYear3Rate28GainCents,
  );

  if (hadApproximatedBaseYear) {
    warnings.push({
      code: "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED",
      message:
        "Schedule J base years outside supported statutory bracket years (2019-2026) were evaluated using clamped tax brackets; verify base-year bracket schedules before filing.",
    });
  }

  const line17TotalTaxCents = sumSafeCents([line4CurrentYearTaxCents, b1.recomputedTaxCents, b2.recomputedTaxCents, b3.recomputedTaxCents]);
  const line22PriorBaseTaxesCents = sumSafeCents([b1.priorYearTaxCents, b2.priorYearTaxCents, b3.priorYearTaxCents]);
  const line23ScheduleJTaxCents = Math.max(0, sumSafeCents([line17TotalTaxCents, -line22PriorBaseTaxesCents]));
  const applied = line23ScheduleJTaxCents < regularIncomeTaxCents;
  const taxSavingsCents = applied ? sumSafeCents([regularIncomeTaxCents, -line23ScheduleJTaxCents]) : 0;

  return {
    result: {
      line1TaxableIncomeCents,
      line2aElectedFarmIncomeCents,
      line2bElectedCapitalGainCents,
      line2cElectedUnrecapturedSection1250GainCents,
      line3AdjustedTaxableIncomeCents,
      line4CurrentYearTaxCents,
      oneThirdElectedCents,
      baseYears: [b1, b2, b3],
      line17TotalTaxCents,
      line22PriorBaseTaxesCents,
      line23ScheduleJTaxCents,
      regularIncomeTaxCents,
      applied,
      taxSavingsCents,
    },
    warnings,
  };
}
