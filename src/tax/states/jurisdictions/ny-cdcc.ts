import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { scheduleCProfitForOwner } from "../../core/self-employment.js";
import { filerCount, isJointSpouseReturn } from "../brackets.js";
import { excludedDependentCareBenefitsCents } from "../dependent-care-benefits.js";
import type { StateFederalContext } from "../types.js";

const NY_CDCC_LIMITATION_25K_TO_40K: readonly number[] = [
  1099, 1098, 1097, 1095, 1094, 1093, 1091, 1090, 1089, 1087, 1086, 1085, 1083, 1082, 1081, 1079, 1078, 1077, 1075, 1074, 1073, 1071, 1070,
  1069, 1067, 1066, 1065, 1063, 1062, 1061, 1059, 1058, 1057, 1055, 1054, 1053, 1051, 1050, 1049, 1047, 1046, 1045, 1043, 1042, 1041, 1039,
  1038, 1037, 1035, 1034, 1033, 1031, 1030, 1029, 1027, 1026, 1025, 1023, 1022, 1021, 1019, 1018, 1017, 1015, 1014, 1013, 1011, 1010, 1009,
  1007, 1006, 1005, 1003, 1002, 1001,
];

const NY_CDCC_LIMITATION_50K_TO_65K: readonly number[] = [
  1162, 1150, 1137, 1125, 1112, 1099, 1088, 1075, 1062, 1050, 1037, 1025, 1013, 1000, 987, 975, 963, 950, 938, 925, 912, 901, 888, 875, 863,
  927, 913, 900, 886, 872, 859, 845, 831, 819, 805, 791, 778, 764, 750, 737, 723, 709, 696, 682, 668, 656, 642, 628, 615, 601, 1070, 1047,
  1022, 996, 973, 947, 922, 899, 873, 848, 824, 799, 773, 750, 724, 699, 676, 650, 625, 601, 576, 550, 527, 502, 476,
];

function nyCdccLimitationThousandths(agiCents: number): number {
  if (agiCents <= d(25_000)) return 1100;
  if (agiCents <= d(40_000)) {
    const band = Math.ceil((agiCents - d(25_000)) / d(200));
    return NY_CDCC_LIMITATION_25K_TO_40K[Math.min(75, Math.max(1, band)) - 1] ?? 1001;
  }
  if (agiCents <= d(50_000)) return 1000;
  if (agiCents <= d(65_000)) {
    const band = Math.ceil((agiCents - d(50_000)) / d(200));
    return NY_CDCC_LIMITATION_50K_TO_65K[Math.min(75, Math.max(1, band)) - 1] ?? 476;
  }
  if (agiCents <= d(150_000)) return 600;
  return 200;
}

export function nyCdccRatePercent(agiCents: number): bigint {
  return BigInt(nyCdccLimitationThousandths(agiCents));
}

function nyQualifyingPersons(input: TaxReturnInput): number {
  if (input.dependentCareQualifyingPersons !== undefined) return Math.max(0, input.dependentCareQualifyingPersons);
  let count = 0;
  for (const dep of input.federalDependentCredits?.dependents ?? []) {
    const age = dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : input.taxYear - dep.eicDetails.birthYear);
    const disabled = dep.isDisabled === true || dep.eicDetails?.disabled === true;
    if (disabled || (age !== undefined && age < 13)) count += 1;
  }
  if (isJointSpouseReturn(input) && input.spouseIncapableOfSelfCare === true) count += 1;
  return count;
}

function nyCareExpenseCapCents(qualifyingPersons: number): number {
  if (qualifyingPersons <= 0) return 0;
  if (qualifyingPersons === 1) return d(3_000);
  if (qualifyingPersons === 2) return d(6_000);
  if (qualifyingPersons === 3) return d(7_500);
  if (qualifyingPersons === 4) return d(8_500);
  return d(9_000);
}

function nyEarnedIncomeLimitCents(input: TaxReturnInput, federal: StateFederalContext): number {
  if (federal.form2441EarnedIncomeLimitCents !== undefined) return Math.max(0, federal.form2441EarnedIncomeLimitCents);
  const ownerEarned = (owner: "primary" | "spouse"): number => {
    const wages = sumSafeCents(input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents));
    const se = scheduleCProfitForOwner(input, owner, filerCount(input) === 2);
    const halfSe =
      owner === "primary"
        ? (federal.primaryDeductibleHalfSeTaxCents ?? federal.deductibleHalfSeTaxCents ?? 0)
        : filerCount(input) === 2
          ? (federal.spouseDeductibleHalfSeTaxCents ?? 0)
          : 0;
    return Math.max(0, sumSafeCents([wages, se, -halfSe]));
  };
  const primary = ownerEarned("primary");
  return filerCount(input) === 2 ? Math.min(primary, ownerEarned("spouse")) : primary;
}

function nyFederalCdccRatePercent(federalAgiCents: number): number {
  if (federalAgiCents <= d(15_000)) return 35;
  const steps = Math.ceil((federalAgiCents - d(15_000)) / d(2_000));
  return Math.max(20, 35 - steps);
}

function nyIt216CreditCents(input: TaxReturnInput, federal: StateFederalContext, nyAgiCents: number, math: LineMath): number {
  const expensesCents = Math.max(0, math.line(input.dependentCareExpensesCents ?? 0));
  if (expensesCents <= 0) return 0;
  const qualifyingPersons = nyQualifyingPersons(input);
  const expenseCapCents = nyCareExpenseCapCents(qualifyingPersons);
  if (expenseCapCents <= 0) return 0;
  const earnedLimitCents = nyEarnedIncomeLimitCents(input, federal);
  const excludedCents = excludedDependentCareBenefitsCents(input, federal, expensesCents, earnedLimitCents, math);
  const reducedCapCents = Math.max(0, sumSafeCents([expenseCapCents, -excludedCents]));
  const netExpensesCents = Math.max(0, sumSafeCents([expensesCents, -excludedCents]));
  const qualifyingExpenseLimitCents = Math.min(netExpensesCents, reducedCapCents, earnedLimitCents);
  if (qualifyingExpenseLimitCents <= 0) return 0;
  const federalRatePercent = nyFederalCdccRatePercent(federal.agiCents);
  const tentativeCreditCents = math.applyRationalRate(qualifyingExpenseLimitCents, BigInt(federalRatePercent), 100n);
  return math.applyRationalRate(tentativeCreditCents, BigInt(nyCdccLimitationThousandths(nyAgiCents)), 1000n);
}

function ny2026CdccRateTenThousandths(nyAgiCents: number): bigint {
  if (nyAgiCents <= d(15_000)) return 5500n;
  const excessCents = sumSafeCents([nyAgiCents, -d(15_000)]);
  const reductionUnits = (BigInt(excessCents) + 2000n) / 4000n;
  return 5500n - reductionUnits < 400n ? 400n : 5500n - reductionUnits;
}

function ny2026ChildCareCreditCents(input: TaxReturnInput, federal: StateFederalContext, nyAgiCents: number, math: LineMath): number {
  const nyEntry = input.partYearStates?.find((entry) => entry.state === "NY");
  if (nyEntry && nyEntry.residency !== "full_year") return 0;
  const expensesCents = Math.max(0, math.line(input.dependentCareExpensesCents ?? 0));
  if (expensesCents <= 0) return 0;
  const expenseCapCents = nyCareExpenseCapCents(nyQualifyingPersons(input));
  if (expenseCapCents <= 0) return 0;
  const earnedLimitCents = nyEarnedIncomeLimitCents(input, federal);
  const excludedCents = excludedDependentCareBenefitsCents(input, federal, expensesCents, earnedLimitCents, math);
  const netExpensesCents = Math.max(0, sumSafeCents([expensesCents, -excludedCents]));
  const qualifyingExpenseLimitCents = Math.min(netExpensesCents, expenseCapCents, earnedLimitCents);
  if (qualifyingExpenseLimitCents <= 0) return 0;
  const rate = ny2026CdccRateTenThousandths(nyAgiCents);
  const tentativeCreditCents = math.applyRationalRate(qualifyingExpenseLimitCents, rate, 10_000n);
  if (nyAgiCents <= d(750_000)) return tentativeCreditCents;
  const excessThousands = Math.floor(sumSafeCents([nyAgiCents, -d(750_000)]) / d(1_000));
  return Math.max(0, sumSafeCents([tentativeCreditCents, -(excessThousands * d(20))]));
}

export function nyCdccCents(input: TaxReturnInput, federal: StateFederalContext, nyAgiCents: number, math: LineMath): number {
  if (input.filingStatus === "mfs" && input.mfsLivedApartAllYear !== true) return 0;
  return input.taxYear >= 2026
    ? ny2026ChildCareCreditCents(input, federal, nyAgiCents, math)
    : nyIt216CreditCents(input, federal, nyAgiCents, math);
}
