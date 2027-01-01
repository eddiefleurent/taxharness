import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { computeProgressiveTaxCents, taxSchedule } from "../brackets.js";
import type { PostOstcAdjustmentParams, PostOstcAdjustmentResult, StateFederalContext, StateReturnLine } from "../types.js";
import { assessNyLocalDuration } from "./ny-local-duration.js";
import { nycSchoolPartYearFixedCents } from "./ny-local-tables.js";
import {
  calculateNyMctmt,
  nyMctmtAllocationEstimateWarning,
  nyMctmtLines,
  nyMctmtZoneReviewWarning,
  nyPartYearCityMctmtRatio,
} from "./ny-mctmt.js";
import {
  nycCdccCents,
  nycEitcCents,
  nycHouseholdCreditCents,
  nycSchoolTaxCreditsCents,
  nycTaxEliminationCreditCents,
} from "./ny-nyc-credits.js";
import type { NySchedule } from "./ny-rate-schedule.js";
import { allocateYonkersIncome } from "./ny-yonkers.js";

const NYC_RATES: readonly number[] = [30_780, 37_620, 38_190, 38_760];
const NYC_BRACKETS: Record<NySchedule, readonly number[]> = {
  single: [12_000, 25_000, 50_000],
  mfj: [21_600, 45_000, 90_000],
  hoh: [14_400, 30_000, 60_000],
};
const NYC_SCHEDULE_BASES_CENTS: Record<NySchedule, readonly number[]> = {
  single: [0, d(369), d(858), d(1_813)],
  mfj: [0, d(665), d(1_545), d(3_264)],
  hoh: [0, d(443), d(1_030), d(2_176)],
};
export const NY_MFS_HOUSEHOLD_WARNING: Partial<Record<FilingStatus, EngineWarning>> = {
  mfs: {
    code: "NY_MFS_HOUSEHOLD_COMBINED_AGI",
    message:
      "New York Household Credit for Married Filing Separately uses both spouses' combined federal AGI (Table 3), which is not collected; $0 applied.",
  },
};
export const NY_HOUSEHOLD_DEPENDENT_WARNING: EngineWarning = {
  code: "NY_HOUSEHOLD_CREDIT_DEPENDENT_CHECK",
  message: "New York Household Credit requires that you cannot be claimed as a dependent on another person's federal income tax return.",
};
export function nyTableMidpointCents(taxableIncomeCents: number): number {
  if (taxableIncomeCents <= 0) return 0;
  if (taxableIncomeCents < 1_300) return 650;
  if (taxableIncomeCents < 2_500) return 1_900;
  if (taxableIncomeCents < 5_000) return 3_750;
  return sumSafeCents([taxableIncomeCents - (taxableIncomeCents % 5_000), 2_500]);
}
function nycTaxBeforeCreditsCents(taxableIncomeCents: number, schedule: NySchedule, math: LineMath): number {
  if (taxableIncomeCents <= 0) return 0;
  if (taxableIncomeCents < d(65_000)) {
    const midpointCents = nyTableMidpointCents(taxableIncomeCents);
    return computeProgressiveTaxCents(midpointCents, NYC_BRACKETS[schedule], NYC_RATES, "wholeDollar");
  }
  const bands = taxSchedule(NYC_BRACKETS[schedule], NYC_RATES, NYC_SCHEDULE_BASES_CENTS[schedule]);
  const bandIndex = bands.findIndex((band) => taxableIncomeCents <= band.upToCents);
  const band = bands[bandIndex];
  if (band === undefined) throw new RangeError("Missing New York City tax band");
  const overCents = sumSafeCents([taxableIncomeCents, -(bands[bandIndex - 1]?.upToCents ?? 0)]);
  return sumSafeCents([band.baseTaxCents, math.applyRationalRate(overCents, BigInt(band.rateMillionths), 1_000_000n)]);
}

interface NyLocalInputs {
  input: TaxReturnInput;
  federal: StateFederalContext;
  math: LineMath;
  schedule: NySchedule;
  nyAgiCents: number;
  taxableIncomeCents: number;
  nysTaxLine46Cents: number;
  nysEsccCents: number;
  nysCdccCents: number;
  nysEitcCents: number;
  nysRealPropertyTaxCreditCents: number;
  nysTuitionCreditCents: number;
  claimsPtetCredit: boolean;
  nycWithholdingCents: number;
  yonkersWithholdingCents: number;
}

interface NyLocalResult {
  nycTaxBeforeCreditsCents: number;
  nycHouseholdCreditCents: number;
  netNycTaxCents: number;
  it203Lines: (readonly [string, string, number])[];
  it203SeparateCreditsCents: number;
  yonkersTaxCents: number;
  mctmtTaxCents: number;
  totalLocalTaxCents: number;
  useTaxCents: number;
  nycSchoolFixedCents: number;
  nycSchoolRateReductionCents: number;
  nycEitcCents: number;
  nycCdccCents: number;
  localRefundableCreditsCents: number;
  creditedLocalWithholdingCents: number;
  nycPartYear: boolean;
  yonkersPartYear: boolean;
  nycTaxableIncomeCents: number;
  yonkersBaseCents: number;
  warnings: EngineWarning[];
  lines: StateReturnLine[];
}

export function adjustNyYonkersForOtherStateCredit(params: PostOstcAdjustmentParams): PostOstcAdjustmentResult {
  const { input, residency, state, statutory, otherStateTaxCreditCents, math } = params;
  const isPartYear = residency === "part_year";
  const targetLines = isPartYear ? statutory?.lines : state.lines;
  const yonkersKey = isPartYear ? "360.1-yonkers" : "55";
  const totalKey = isPartYear ? "360.1-total" : "58";
  const yonkersLine = targetLines?.find((row) => row.line === yonkersKey);
  if (!targetLines || !yonkersLine || yonkersLine.amountCents <= 0 || otherStateTaxCreditCents <= 0) return { deltaCents: 0 };
  const amountByLine = (line: string) => state.lines.find((row) => row.line === line)?.amountCents ?? 0;
  const fullBase = Math.max(0, sumSafeCents([amountByLine("46"), ...["63", "64", "65", "67", "68"].map((line) => -amountByLine(line))]));
  const pyAmount = (line: string) => statutory?.lines.find((row) => row.line === line)?.amountCents ?? 0;
  const partYearBase = Math.max(0, sumSafeCents([pyAmount("44"), -pyAmount("IT-203-ATT-9"), -pyAmount("IT-203-ATT-10")]));
  const pyYonkers =
    isPartYear || (input.nyLocalResidency?.yonkersFullYearResident !== true && input.nyLocalResidency?.yonkersPartYearResident === true);
  const explicitBase = pyYonkers ? input.nyLocalResidency?.yonkersPartYearNetStateTaxCents : undefined;
  const school = pyYonkers ? sumSafeCents([amountByLine("69"), amountByLine("69a")]) : 0;
  const base = explicitBase ?? sumSafeCents([isPartYear ? partYearBase : fullBase, -school]);
  const net = Math.max(0, sumSafeCents([base, -otherStateTaxCreditCents]));
  const allocated = pyYonkers && explicitBase === undefined ? allocateYonkersIncome(input, math, net) : net;
  const newYonkers = math.applyRationalRate(allocated, 1_675n, 10_000n);
  const deltaCents = Math.max(0, sumSafeCents([yonkersLine.amountCents, -newYonkers]));
  const updated = targetLines.map((row) => {
    if (row.line === yonkersKey) return { ...row, amountCents: sumSafeCents([yonkersLine.amountCents, -deltaCents]) };
    if (row.line === totalKey) return { ...row, amountCents: Math.max(0, sumSafeCents([row.amountCents, -deltaCents])) };
    return row;
  });
  return isPartYear ? { statutoryLines: updated, deltaCents } : { lines: updated, deltaCents };
}

export function calculateNyLocalTax(params: NyLocalInputs): NyLocalResult {
  const { input, federal, math, schedule, nyAgiCents, taxableIncomeCents, nysTaxLine46Cents } = params;
  const { nysEsccCents, nysCdccCents, nysEitcCents, nysTuitionCreditCents, nysRealPropertyTaxCreditCents } = params;
  const { nycWithholdingCents, yonkersWithholdingCents } = params;
  const nyEntry = input.partYearStates?.find((entry) => entry.state === "NY");
  const nyFullYearAllowed = !nyEntry || nyEntry.residency === "full_year";
  const nyPartYearAllowed = nyEntry?.residency !== "nonresident";
  const nycFullYear = nyFullYearAllowed && input.nyLocalResidency?.nycFullYearResident === true;
  const yonkersFullYear = nyFullYearAllowed && input.nyLocalResidency?.yonkersFullYearResident === true;
  const nycPartYear = !nycFullYear && nyPartYearAllowed && input.nyLocalResidency?.nycPartYearResident === true;
  const yonkersPartYear = !yonkersFullYear && nyPartYearAllowed && input.nyLocalResidency?.yonkersPartYearResident === true;
  const nycActive = nycFullYear || nycPartYear;
  const yonkersActive = yonkersFullYear || yonkersPartYear;
  const useTaxCents = math.line(input.nyLocalResidency?.useTaxCents ?? 0);
  const nycMonths = nycPartYear ? (input.nyLocalResidency?.nycMonthsResident ?? 12) : 12;
  const prorateMonths = (cents: number, months: number): number => math.applyRationalRate(cents, BigInt(months), 12n);
  const nycTaxableIncomeCents = nycPartYear
    ? math.line(input.nyLocalResidency?.nycPartYearTaxableIncomeCents ?? prorateMonths(taxableIncomeCents, nycMonths))
    : taxableIncomeCents;

  const nycTaxBeforeCredits = nycActive ? nycTaxBeforeCreditsCents(nycTaxableIncomeCents, schedule, math) : 0;
  const nycHouseholdCreditRaw = nycActive ? nycHouseholdCreditCents(input, federal.agiCents) : 0;
  const nycHouseholdCredit = nycPartYear ? prorateMonths(nycHouseholdCreditRaw, nycMonths) : nycHouseholdCreditRaw;
  const appliedNycHousehold = Math.min(nycTaxBeforeCredits, nycHouseholdCredit);
  const nycTaxAfterHousehold = sumSafeCents([nycTaxBeforeCredits, -appliedNycHousehold]);

  const schoolRaw = nycActive
    ? nycSchoolTaxCreditsCents(input, federal, nycTaxableIncomeCents, schedule, math)
    : { fixedCents: 0, rateReductionCents: 0 };
  const schoolCredits = nycPartYear
    ? {
        fixedCents: schoolRaw.fixedCents <= 0 ? 0 : nycSchoolPartYearFixedCents(input.filingStatus, nycMonths),
        rateReductionCents: schoolRaw.rateReductionCents,
      }
    : schoolRaw;
  const nycEitcRaw = nycActive ? nycEitcCents(federal.earnedIncomeCreditCents ?? 0, nyAgiCents, math) : 0;
  const nycPeriodShare = (periodCents: number | undefined, fullYearCents: number): bigint => {
    if (periodCents === undefined) return BigInt(mulRateHalfUp(nycMonths, 10_000, 12));
    const periodLineCents = math.line(periodCents);
    if (periodLineCents <= 0) return 0n;
    return periodLineCents >= fullYearCents ? 10_000n : BigInt(mulRateHalfUp(periodLineCents, 10_000, fullYearCents));
  };
  const nycEitc = nycPartYear
    ? math.applyRationalRate(nycEitcRaw, nycPeriodShare(input.nyLocalResidency?.nycPartYearNyAgiCents, nyAgiCents), 10_000n)
    : nycEitcRaw;
  const nycCdccResult = nycActive ? nycCdccCents(input, federal.agiCents, nysCdccCents, math) : { cents: 0 };
  const nycNonrefundableCareCreditCents = nycPartYear ? Math.min(nycCdccResult.cents, nycTaxAfterHousehold) : 0;
  const nycCareCreditLeftCents = sumSafeCents([nycCdccResult.cents, -nycNonrefundableCareCreditCents]);
  const nycCdcc = nycPartYear
    ? math.applyRationalRate(
        nycCareCreditLeftCents,
        nycPeriodShare(input.nyLocalResidency?.nycPartYearFederalAgiCents, federal.agiCents),
        10_000n,
      )
    : nycCareCreditLeftCents;
  const netNycTaxCents = sumSafeCents([nycTaxAfterHousehold, -nycNonrefundableCareCreditCents]);
  const nycEliminationCreditCents =
    nycActive && !params.claimsPtetCredit
      ? nycTaxEliminationCreditCents(input, federal, { netNycTaxCents, refundableCareCreditCents: nycCdcc, eitcCents: nycEitc }, math)
      : 0;
  const localRefundableCreditsCents = sumSafeCents([
    schoolCredits.fixedCents,
    schoolCredits.rateReductionCents,
    nycEitc,
    nycCdcc,
    nycEliminationCreditCents,
  ]);

  const netNysTaxForYonkers = Math.max(
    0,
    sumSafeCents([
      nysTaxLine46Cents,
      -nysEsccCents,
      -nysCdccCents,
      -nysEitcCents,
      -nysTuitionCreditCents,
      -nysRealPropertyTaxCreditCents,
      ...(yonkersPartYear ? [-schoolCredits.fixedCents, -schoolCredits.rateReductionCents] : []),
    ]),
  );
  const yonkersBaseCents = yonkersPartYear
    ? math.line(input.nyLocalResidency?.yonkersPartYearNetStateTaxCents ?? allocateYonkersIncome(input, math, netNysTaxForYonkers))
    : netNysTaxForYonkers;
  const yonkersTaxCents = yonkersActive ? math.applyRationalRate(yonkersBaseCents, 1_675n, 10_000n) : 0;
  const mctmtRatio =
    nyFullYearAllowed && !nycFullYear && !yonkersFullYear
      ? nyPartYearCityMctmtRatio(input, nycPartYear, yonkersPartYear, nycMonths)
      : undefined;
  const mctmt = calculateNyMctmt(input, federal, math, nycActive, yonkersActive, mctmtRatio);
  const totalLocalTaxCents = sumSafeCents([netNycTaxCents, yonkersTaxCents, mctmt.taxCents]);

  const creditedLocalWithholdingCents = sumSafeCents([nycActive ? nycWithholdingCents : 0, yonkersActive ? yonkersWithholdingCents : 0]);
  const unsupportedLocalWithholding = (!nycActive && nycWithholdingCents > 0) || (!yonkersActive && yonkersWithholdingCents > 0);

  const warnings: EngineWarning[] = [];
  const warn = (code: EngineWarning["code"], message: string) => warnings.push({ code, message });
  if ((nycFullYear && yonkersActive) || (yonkersFullYear && nycActive)) {
    warn(
      "NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY",
      "A full-year New York City or Yonkers resident cannot also be a full-year or part-year resident of the other city in the same tax year. Keep only the full-year city in nyLocalResidency, or, if you moved between the cities, set nycPartYearResident and yonkersPartYearResident instead. If spouses filing jointly had different city residency, each spouse's city tax must be computed separately under the Form IT-201 and Form IT-360.1 instructions; the combined amounts here do not do that.",
    );
  }
  const duration = assessNyLocalDuration({
    taxYear: input.taxYear,
    filingStatus: input.filingStatus,
    qualifyingSurvivingSpouse: input.qualifyingSurvivingSpouse,
    nyStateResidency: nyEntry?.residency,
    nyStateResidentMonths: nyEntry?.residentMonths,
    nyStateResidentDays: nyEntry?.residentDays,
    nyStateStartDate: nyEntry?.startDate,
    nyStateEndDate: nyEntry?.endDate,
    nyLocalResidency: input.nyLocalResidency,
    nycEitcEligible: nycEitcRaw > 0,
    nycCdccRefundableEligible: nycCareCreditLeftCents > 0,
  });
  warnings.push(...duration.warnings);
  if (mctmt.exceedsThresholdWithoutZone) warnings.push(nyMctmtZoneReviewWarning("it201"));
  if (mctmt.allocationEstimated) warnings.push(nyMctmtAllocationEstimateWarning("it201"));
  if (nycCdccResult.warning) warnings.push(nycCdccResult.warning);
  const local = input.nyLocalResidency;
  const fullYearNo = local?.nycFullYearResident === false && local?.yonkersFullYearResident === false;
  const partYearNo = local?.nycPartYearResident === false && local?.yonkersPartYearResident === false;
  const localExplicitlyNo = nyFullYearAllowed ? fullYearNo : nyPartYearAllowed ? partYearNo : fullYearNo || partYearNo;
  if (unsupportedLocalWithholding) {
    warn(
      "NY_LOCAL_WITHHOLDING_UNSUPPORTED",
      "Local NYC or Yonkers withholding is present without local residency enabled. Set nyLocalResidency: { nycFullYearResident: true } (or yonkersFullYearResident: true); for a part-year NY return set nycPartYearResident: true (or yonkersPartYearResident: true) to calculate Form IT-360.1 NYC/Yonkers tax and credit local withholding.",
    );
  } else if (!nycActive && !yonkersActive && !localExplicitlyNo) {
    warn(
      "NY_LOCAL_INCOME_TAX_NOT_INCLUDED",
      `Form ${nyFullYearAllowed ? "IT-201" : "IT-203"} amounts shown here cover New York State income tax. Review New York City and Yonkers resident income taxes separately.`,
    );
  }

  const pos = (line: string, label: string, amountCents: number): StateReturnLine[] =>
    amountCents > 0 ? [{ line, label, amountCents }] : [];
  const lines: StateReturnLine[] = [
    ...(nycActive
      ? [
          {
            line: "47",
            label: nycPartYear ? "New York City part-year taxable income (Form IT-360.1)" : "New York City taxable income",
            amountCents: nycTaxableIncomeCents,
          },
          { line: "47a", label: "New York City resident tax before credits", amountCents: nycTaxBeforeCredits },
          ...pos("48", "New York City household credit", nycHouseholdCredit),
          { line: "49", label: "Subtract line 48 from line 47a", amountCents: nycTaxAfterHousehold },
          { line: "52", label: "New York City tax after credits", amountCents: nycTaxAfterHousehold },
          ...pos("53", "New York City nonrefundable child and dependent care credit (Form IT-216)", nycNonrefundableCareCreditCents),
          { line: "54", label: "Net New York City resident tax", amountCents: netNycTaxCents },
        ]
      : []),
    ...nyMctmtLines(mctmt),
    ...(yonkersActive
      ? [
          {
            line: "55",
            label: yonkersPartYear
              ? "Yonkers part-year resident income tax surcharge (Form IT-360.1)"
              : "Yonkers resident income tax surcharge",
            amountCents: yonkersTaxCents,
          },
        ]
      : []),
    ...pos("58", "Total New York City, MCTMT, and Yonkers taxes", totalLocalTaxCents),
    ...pos("59", "Sales or use tax", useTaxCents),
    ...pos("69", "New York City school tax credit (fixed amount)", schoolCredits.fixedCents),
    ...pos("69a", "New York City school tax credit (rate reduction amount)", schoolCredits.rateReductionCents),
    ...pos("70", "New York City earned income credit", nycEitc),
    ...pos("70a", "New York City income tax elimination credit (Form IT-270)", nycEliminationCreditCents),
  ];

  return {
    nycTaxBeforeCreditsCents: nycTaxBeforeCredits,
    nycHouseholdCreditCents: nycHouseholdCredit,
    netNycTaxCents,
    it203Lines: [
      ["52", "New York City nonrefundable child and dependent care credit (Form IT-216)", nycNonrefundableCareCreditCents] as const,
      ["60", "Part-year New York City school tax credit (fixed amount)", schoolCredits.fixedCents] as const,
      ["60a", "New York City school tax credit (rate reduction amount)", schoolCredits.rateReductionCents] as const,
      ["60b", "New York City income tax elimination credit (Form IT-270)", nycEliminationCreditCents] as const,
    ].filter(([, , cents]) => nycPartYear && cents > 0),
    it203SeparateCreditsCents: nycPartYear
      ? sumSafeCents([schoolCredits.fixedCents, schoolCredits.rateReductionCents, nycEliminationCreditCents])
      : 0,
    yonkersTaxCents,
    mctmtTaxCents: mctmt.taxCents,
    totalLocalTaxCents,
    useTaxCents,
    nycSchoolFixedCents: schoolCredits.fixedCents,
    nycSchoolRateReductionCents: schoolCredits.rateReductionCents,
    nycEitcCents: nycEitc,
    nycCdccCents: nycCdcc,
    localRefundableCreditsCents,
    creditedLocalWithholdingCents,
    nycPartYear,
    yonkersPartYear,
    nycTaxableIncomeCents,
    yonkersBaseCents,
    warnings,
    lines,
  };
}
