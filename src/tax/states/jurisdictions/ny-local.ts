import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { computeProgressiveTaxCents, computeScheduledTaxCents, exemptionCount, taxSchedule } from "../brackets.js";
import type { PostOstcAdjustmentParams, PostOstcAdjustmentResult, StateFederalContext, StateReturnLine } from "../types.js";
import { NYC_HOUSEHOLD_FAMILY_BANDS, NYC_HOUSEHOLD_SINGLE_BANDS, nycSchoolPartYearFixedCents } from "./ny-local-tables.js";
import { calculateNyMctmt } from "./ny-mctmt.js";
import { allocateYonkersIncome } from "./ny-yonkers.js";

type NySchedule = "single" | "mfj" | "hoh";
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
export const NY_HOUSEHOLD_TABLE: Record<FilingStatus, "single" | "family" | "mfs"> = {
  single: "single",
  mfj: "family",
  hoh: "family",
  mfs: "mfs",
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
const NYC_SCHOOL_FIXED_DOLLARS: Record<FilingStatus, number> = { single: 63, hoh: 63, mfs: 63, mfj: 125 };
const NYC_SCHOOL_RATE_REDUCTION_PARAMS: Record<NySchedule, { thresholdDollars: number; baseDollars: number }> = {
  single: { thresholdDollars: 12_000, baseDollars: 21 },
  mfj: { thresholdDollars: 21_600, baseDollars: 37 },
  hoh: { thresholdDollars: 14_400, baseDollars: 25 },
};
const NYC_EITC_SLOPE_DENOMINATOR = 5_000_000n;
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
  return math.line(computeScheduledTaxCents(taxableIncomeCents, bands));
}

function nycHouseholdCreditCents(input: TaxReturnInput, fedAgiCents: number): number {
  if (input.primaryClaimable === true) return 0;
  const table = NY_HOUSEHOLD_TABLE[input.filingStatus];
  if (table === "mfs") return 0;
  if (table === "single") {
    for (const [maxDollars, creditDollars] of NYC_HOUSEHOLD_SINGLE_BANDS) {
      if (fedAgiCents <= d(maxDollars)) return d(creditDollars);
    }
    return 0;
  }
  const exemptions = Math.max(1, exemptionCount(input));
  for (const [maxDollars, perPersonDollars] of NYC_HOUSEHOLD_FAMILY_BANDS) {
    if (fedAgiCents <= d(maxDollars)) return d(exemptions * perPersonDollars);
  }
  return 0;
}

function nycSchoolTaxCreditsCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  taxableIncomeCents: number,
  schedule: NySchedule,
  math: LineMath,
): { fixedCents: number; rateReductionCents: number } {
  if (input.primaryClaimable === true) return { fixedCents: 0, rateReductionCents: 0 };
  const taxableIraCents = federal.taxableIraDistributionsCents ?? 0;
  const schoolIncomeCents = Math.max(0, sumSafeCents([federal.agiCents, -taxableIraCents]));
  const fixedCents = schoolIncomeCents <= d(250_000) ? d(NYC_SCHOOL_FIXED_DOLLARS[input.filingStatus]) : 0;
  if (schoolIncomeCents > d(500_000) || taxableIncomeCents <= 0 || taxableIncomeCents > d(500_000)) {
    return { fixedCents, rateReductionCents: 0 };
  }
  const { thresholdDollars, baseDollars } = NYC_SCHOOL_RATE_REDUCTION_PARAMS[schedule];
  const thresholdCents = d(thresholdDollars);
  const rateReductionCents =
    taxableIncomeCents <= thresholdCents
      ? math.applyRationalRate(taxableIncomeCents, 1_710n, 1_000_000n)
      : sumSafeCents([d(baseDollars), math.applyRationalRate(sumSafeCents([taxableIncomeCents, -thresholdCents]), 2_280n, 1_000_000n)]);
  return { fixedCents, rateReductionCents };
}

function nycEitcRateNumerator(nyAgiCents: number): bigint {
  if (nyAgiCents < d(5_000)) return 1_500_000n;
  if (nyAgiCents < d(7_500)) return 1_500_000n - BigInt(nyAgiCents - d(5_000));
  if (nyAgiCents < d(15_000)) return 1_250_000n;
  if (nyAgiCents < d(17_500)) return 1_250_000n - BigInt(nyAgiCents - d(15_000));
  if (nyAgiCents < d(20_000)) return 1_000_000n;
  if (nyAgiCents < d(22_500)) return 1_000_000n - BigInt(nyAgiCents - d(20_000));
  if (nyAgiCents < d(40_000)) return 750_000n;
  if (nyAgiCents < d(42_500)) return 750_000n - BigInt(nyAgiCents - d(40_000));
  return 500_000n;
}

function nycEitcCents(federalEitcCents: number, nyAgiCents: number, math: LineMath): number {
  if (federalEitcCents <= 0) return 0;
  return math.applyRationalRate(federalEitcCents, nycEitcRateNumerator(Math.max(0, nyAgiCents)), NYC_EITC_SLOPE_DENOMINATOR);
}

function dependentAge(input: TaxReturnInput, dep: { age?: number; eicDetails?: { birthYear?: number } }): number | undefined {
  return dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : sumSafeCents([input.taxYear, -dep.eicDetails.birthYear]));
}

function nycCdccCents(
  input: TaxReturnInput,
  federalAgiCents: number,
  nysCdccCents: number,
  math: LineMath,
): { cents: number; warning?: EngineWarning } {
  if (nysCdccCents <= 0 || federalAgiCents > d(30_000)) return { cents: 0 };
  const deps = input.federalDependentCredits?.dependents ?? [];
  const ages = deps.map((dep) => dependentAge(input, dep));
  const under4Count = ages.filter((age) => age !== undefined && age >= 0 && age < 4).length;
  if (under4Count === 0) return { cents: 0 };
  const totalCareCents = input.dependentCareExpensesCents ?? 0;
  const explicitUnder4Cents = input.nyLocalResidency?.nycUnder4CareExpensesCents;
  let attributableCdccCents = 0;
  if (explicitUnder4Cents !== undefined) {
    if (explicitUnder4Cents <= 0 || totalCareCents <= 0) return { cents: 0 };
    const capped = Math.min(explicitUnder4Cents, totalCareCents);
    attributableCdccCents = math.applyRationalRate(nysCdccCents, BigInt(capped), BigInt(totalCareCents));
  } else {
    const under13Count = ages.filter((age) => age !== undefined && age >= 0 && age < 13).length;
    const has4to12 = ages.some((age) => age !== undefined && age >= 4 && age < 13);
    if (under4Count > 0 && under4Count === under13Count) {
      attributableCdccCents = nysCdccCents;
    } else if (has4to12) {
      return {
        cents: 0,
        warning: {
          code: "NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED",
          message:
            "Enter qualifying child care expenses specifically for children under age 4 to calculate the New York City Child and Dependent Care Credit (Form IT-216).",
        },
      };
    } else {
      return { cents: 0 };
    }
  }
  if (federalAgiCents <= d(25_000)) {
    return { cents: math.applyRationalRate(attributableCdccCents, 75n, 100n) };
  }
  const remainingCents = sumSafeCents([d(30_000), -federalAgiCents]);
  return { cents: math.applyRationalRate(attributableCdccCents, 3n * BigInt(remainingCents), 4n * BigInt(d(5_000))) };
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
  nysTuitionCreditCents: number;
  nycWithholdingCents: number;
  yonkersWithholdingCents: number;
}

interface NyLocalResult {
  nycTaxBeforeCreditsCents: number;
  nycHouseholdCreditCents: number;
  netNycTaxCents: number;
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
  const fullBase = Math.max(
    0,
    sumSafeCents([amountByLine("46"), -amountByLine("63"), -amountByLine("64"), -amountByLine("65"), -amountByLine("68")]),
  );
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
  const { nysEsccCents, nysCdccCents, nysEitcCents, nysTuitionCreditCents, nycWithholdingCents, yonkersWithholdingCents } = params;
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
  const netNycTaxCents = sumSafeCents([nycTaxBeforeCredits, -appliedNycHousehold]);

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
  const nycEitc = nycPartYear ? prorateMonths(nycEitcRaw, nycMonths) : nycEitcRaw;
  const nycCdccResult = nycActive ? nycCdccCents(input, federal.agiCents, nysCdccCents, math) : { cents: 0 };
  const nycCdcc = nycPartYear ? prorateMonths(nycCdccResult.cents, nycMonths) : nycCdccResult.cents;
  const localRefundableCreditsCents = sumSafeCents([schoolCredits.fixedCents, schoolCredits.rateReductionCents, nycEitc, nycCdcc]);

  const netNysTaxForYonkers = Math.max(
    0,
    sumSafeCents([
      nysTaxLine46Cents,
      -nysEsccCents,
      -nysCdccCents,
      -nysEitcCents,
      -nysTuitionCreditCents,
      ...(yonkersPartYear ? [-schoolCredits.fixedCents, -schoolCredits.rateReductionCents] : []),
    ]),
  );
  const yonkersBaseCents = yonkersPartYear
    ? math.line(input.nyLocalResidency?.yonkersPartYearNetStateTaxCents ?? allocateYonkersIncome(input, math, netNysTaxForYonkers))
    : netNysTaxForYonkers;
  const yonkersTaxCents = yonkersActive ? math.applyRationalRate(yonkersBaseCents, 1_675n, 10_000n) : 0;
  const mctmt = calculateNyMctmt(input, federal, math, nycActive, yonkersActive);
  const totalLocalTaxCents = sumSafeCents([netNycTaxCents, yonkersTaxCents, mctmt.taxCents]);

  const creditedLocalWithholdingCents = sumSafeCents([nycActive ? nycWithholdingCents : 0, yonkersActive ? yonkersWithholdingCents : 0]);
  const unsupportedLocalWithholding = (!nycActive && nycWithholdingCents > 0) || (!yonkersActive && yonkersWithholdingCents > 0);

  const warnings: EngineWarning[] = [];
  if (nycFullYear && yonkersFullYear) {
    warnings.push({
      code: "NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY",
      message:
        "New York City and Yonkers cannot both be full-year residences in the same tax year. Set only one of nyLocalResidency.nycFullYearResident or yonkersFullYearResident to true, or use part-year residency if you moved between cities.",
    });
  }
  if (mctmt.exceedsThresholdWithoutZone) {
    warnings.push({
      code: "NY_MCTMT_ZONE_REVIEW",
      message:
        "Self-employment earnings exceed the NY MCTMT threshold. If you work in the Metropolitan Commuter Transportation District (NYC or surrounding counties), set mctmtZone to 'zone1' or 'zone2' (or 'none' if outside the MCTD).",
    });
  }
  if (nycCdccResult.warning) warnings.push(nycCdccResult.warning);
  const local = input.nyLocalResidency;
  const fullYearNo = local?.nycFullYearResident === false && local?.yonkersFullYearResident === false;
  const partYearNo = local?.nycPartYearResident === false && local?.yonkersPartYearResident === false;
  const localExplicitlyNo = nyFullYearAllowed ? fullYearNo : nyPartYearAllowed ? partYearNo : fullYearNo || partYearNo;
  if (unsupportedLocalWithholding) {
    warnings.push({
      code: "NY_LOCAL_WITHHOLDING_UNSUPPORTED",
      message:
        "Local NYC or Yonkers withholding is present without local residency enabled. Set nyLocalResidency: { nycFullYearResident: true } (or yonkersFullYearResident: true); for a part-year NY return set nycPartYearResident: true (or yonkersPartYearResident: true) to calculate Form IT-360.1 NYC/Yonkers tax and credit local withholding.",
    });
  } else if (!nycActive && !yonkersActive && !localExplicitlyNo) {
    warnings.push({
      code: "NY_LOCAL_INCOME_TAX_NOT_INCLUDED",
      message:
        "Form IT-201 amounts shown here cover New York State income tax. Review New York City and Yonkers resident income taxes separately.",
    });
  }

  const lines: StateReturnLine[] = [
    ...(nycActive
      ? [
          {
            line: "47",
            label: nycPartYear ? "New York City part-year taxable income (Form IT-360.1)" : "New York City taxable income",
            amountCents: nycTaxableIncomeCents,
          },
          { line: "47a", label: "New York City resident tax before credits", amountCents: nycTaxBeforeCredits },
          ...(nycHouseholdCredit > 0 ? [{ line: "48", label: "New York City household credit", amountCents: nycHouseholdCredit }] : []),
          { line: "49", label: "Subtract line 48 from line 47a", amountCents: netNycTaxCents },
          { line: "52", label: "New York City tax after credits", amountCents: netNycTaxCents },
          { line: "54", label: "Net New York City resident tax", amountCents: netNycTaxCents },
        ]
      : []),
    ...(mctmt.taxCents > 0
      ? [
          { line: "54a", label: "MCTMT net earnings base", amountCents: mctmt.baseCents },
          {
            line: "54b",
            label: `MCTMT (Zone ${mctmt.zone === "zone1" ? "1" : "2"}, ${(mctmt.rateMillionths / 10_000).toFixed(2)}%)`,
            amountCents: mctmt.taxCents,
          },
        ]
      : []),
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
    ...(totalLocalTaxCents > 0
      ? [{ line: "58", label: "Total New York City, MCTMT, and Yonkers taxes", amountCents: totalLocalTaxCents }]
      : []),
    ...(useTaxCents > 0 ? [{ line: "59", label: "Sales or use tax", amountCents: useTaxCents }] : []),
    ...(schoolCredits.fixedCents > 0
      ? [{ line: "69", label: "New York City school tax credit (fixed amount)", amountCents: schoolCredits.fixedCents }]
      : []),
    ...(schoolCredits.rateReductionCents > 0
      ? [{ line: "69a", label: "New York City school tax credit (rate reduction amount)", amountCents: schoolCredits.rateReductionCents }]
      : []),
    ...(nycEitc > 0 ? [{ line: "70", label: "New York City earned income credit", amountCents: nycEitc }] : []),
  ];

  return {
    nycTaxBeforeCreditsCents: nycTaxBeforeCredits,
    nycHouseholdCreditCents: nycHouseholdCredit,
    netNycTaxCents,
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
