import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { exemptionCount, isJointSpouseReturn, isQss } from "../brackets.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import { NY_HOUSEHOLD_TABLE } from "./ny-local.js";

const NY_TUITION_ELIGIBLE: Partial<Record<FilingStatus, boolean>> = { single: true, hoh: true, mfj: true };
const NY_ESCC_PHASE_START: Record<FilingStatus, number> = { single: d(75_000), hoh: d(75_000), mfj: d(110_000), mfs: d(55_000) };

function nyEsccBaseCents(input: TaxReturnInput): number {
  let totalCents = 0;
  for (const dep of input.federalDependentCredits?.dependents ?? []) {
    if (dep.tin === "none" || dep.meetsCitizenshipRequirement === false) continue;
    const age = dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : sumSafeCents([input.taxYear, -dep.eicDetails.birthYear]));
    if (input.taxYear === 2022 && age !== undefined && age < 4) continue;
    const eligible = age !== undefined ? age >= 0 && age < 17 && dep.qualifyingChildUnder17 !== false : dep.qualifyingChildUnder17 === true;
    if (!eligible) continue;
    const perChildCents = age !== undefined && age < 4 && input.taxYear >= 2025 ? d(1_000) : input.taxYear >= 2026 ? d(500) : d(330);
    totalCents = sumSafeCents([totalCents, perChildCents]);
  }
  return totalCents;
}

export function nyEsccCents(input: TaxReturnInput, federalAgiCents: number): number {
  const baseCents = nyEsccBaseCents(input);
  if (baseCents <= 0) return 0;
  const bandCents = d(1_000);
  const thresholdCents = isQss(input) ? d(75_000) : NY_ESCC_PHASE_START[input.filingStatus];
  if (input.taxYear >= 2025) {
    const flooredAgiCents = Math.floor(Math.max(0, federalAgiCents) / bandCents) * bandCents;
    if (flooredAgiCents <= thresholdCents) return baseCents;
    const bands = (flooredAgiCents - thresholdCents) / bandCents;
    return Math.max(0, sumSafeCents([baseCents, -bands * 1_650]));
  }
  if (federalAgiCents <= thresholdCents) return baseCents;
  const bands = Math.ceil((federalAgiCents - thresholdCents) / bandCents);
  return Math.max(0, sumSafeCents([baseCents, -bands * 1_650]));
}

export { nyCdccRatePercent } from "./ny-cdcc.js";

const IT214_INCOME_LIMIT_CENTS = d(18_000);
const IT214_MAX_AVERAGE_MONTHLY_RENT_CENTS = d(450);

const IT214_RATE_TABLE: readonly (readonly [number, bigint])[] = [
  [3_000, 35n],
  [5_000, 40n],
  [7_000, 45n],
  [9_000, 50n],
  [11_000, 55n],
  [14_000, 60n],
  [18_000, 65n],
];

const IT214_TABLE_A: readonly (readonly [number, number])[] = [
  [3_000, 375],
  [5_000, 330],
  [7_000, 300],
  [9_000, 260],
  [11_000, 230],
  [14_000, 200],
  [18_000, 150],
];

const IT214_TABLE_B: readonly (readonly [number, number])[] = [
  [5_000, 75],
  [9_000, 70],
  [14_000, 60],
  [18_000, 50],
];

function bandValue<T>(table: readonly (readonly [number, T])[], agiCents: number): T | undefined {
  return table.find(([upperDollars]) => agiCents <= d(upperDollars))?.[1];
}

export function nyTuitionCreditCents(input: TaxReturnInput, math: LineMath): number {
  if (!NY_TUITION_ELIGIBLE[input.filingStatus]) return 0;
  return sumSafeCents(
    (input.form8863?.students ?? []).map((student) => {
      const expensesCents = Math.min(d(10_000), student.nyQualifiedTuitionCents ?? 0);
      if (expensesCents === 0) return 0;
      return expensesCents < d(5_000) ? Math.min(d(200), expensesCents) : math.applyRationalRate(expensesCents, 4n, 100n);
    }),
  );
}

function householdHas65OrOlder(input: TaxReturnInput): boolean {
  const explicit = input.nyRealPropertyTaxCredit?.householdMember65OrOlder;
  if (explicit !== undefined) return explicit;
  const joint = isJointSpouseReturn(input);
  const filers = [input.primaryAge, joint ? input.spouseAge : undefined];
  const dependents = (input.federalDependentCredits?.dependents ?? []).map((dependent) => dependent.age);
  return [...filers, ...dependents].some((age) => age !== undefined && age >= 65);
}

export function nyRealPropertyTaxCreditCents(input: TaxReturnInput, federalAgiCents: number, math: LineMath): number {
  const claim = input.taxYear >= 2025 ? input.nyRealPropertyTaxCredit : undefined;
  if (!claim || input.primaryClaimable === true) return 0;
  if (!claim.occupiedSixMonthsOrMore || claim.ownedRealPropertyOver85k || claim.residenceExemptFromRealPropertyTax) return 0;
  const agiCents = Math.max(0, federalAgiCents);
  if (agiCents > IT214_INCOME_LIMIT_CENTS) return 0;
  let realPropertyTaxCents: number;
  if (claim.tenure === "renter") {
    const included = [
      claim.rentIncludesHeat,
      claim.rentIncludesGas,
      claim.rentIncludesElectricity,
      claim.rentIncludesFurnishings,
      claim.rentIncludesBoard,
    ];
    const adjustedRentPercent =
      claim.rentIncludesBoard && included.every(Boolean)
        ? 50n
        : claim.rentIncludesHeat && claim.rentIncludesGas && claim.rentIncludesElectricity && claim.rentIncludesFurnishings
          ? 75n
          : claim.rentIncludesHeat && claim.rentIncludesGas && claim.rentIncludesElectricity
            ? 80n
            : claim.rentIncludesHeat
              ? 85n
              : 100n;
    const adjustedRentCents = math.applyRationalRate(math.line(claim.rentPaidCents), adjustedRentPercent, 100n);
    const months = Math.max(1, claim.monthsRentPaid ?? 12);
    if (math.applyRationalRate(adjustedRentCents, 1n, BigInt(months)) > IT214_MAX_AVERAGE_MONTHLY_RENT_CENTS) return 0;
    realPropertyTaxCents = math.applyRationalRate(adjustedRentCents, 25n, 100n);
  } else {
    realPropertyTaxCents = sumSafeCents([math.line(claim.propertyTaxesPaidCents), math.line(claim.specialAssessmentsCents)]);
  }
  if (realPropertyTaxCents <= 0) return 0;
  const rate = bandValue(IT214_RATE_TABLE, agiCents);
  if (rate === undefined) return 0;
  if (realPropertyTaxCents <= math.applyRationalRate(agiCents, rate, 1_000n)) return 0;
  return d(bandValue(householdHas65OrOlder(input) ? IT214_TABLE_A : IT214_TABLE_B, agiCents) ?? 0);
}

export function ny2026CreditWarnings(input: TaxReturnInput, realPropertyTaxCreditCents: number, starCreditCents: number): EngineWarning[] {
  return [
    ...provisional2026WarningsIf(input.taxYear, realPropertyTaxCreditCents > 0, "NY_IT214_2026_ESTIMATE"),
    ...provisional2026WarningsIf(input.taxYear, starCreditCents > 0, "NY_STAR_CREDIT_2026_ESTIMATE"),
  ];
}

export function nyTuitionBillsWarnings(input: TaxReturnInput): EngineWarning[] {
  const needsBills = (input.form8863?.students ?? []).some(
    (student) => student.nyQualifiedTuitionCents === undefined && (student.qualifiedExpensesCents > 0 || student.details?.received1098T),
  );
  return needsBills
    ? [
        {
          code: "NY_TUITION_BILLS_REQUIRED",
          message:
            "Review itemized college tuition bills to determine New York qualified tuition; federal education expenses and Form 1098-T are not sufficient.",
        },
      ]
    : [];
}

export function nyIt203RefundableCredits(params: {
  isNonresident: boolean;
  prorate: (amount: number) => number;
  taxAfterHouseholdCents: number;
  cdccCents: number;
  eitcCents: number;
  starCreditCents: number;
  localRefundableCreditsCents: number;
}): {
  baseTaxCents: number;
  partYearCdccCents: number;
  partYearEitcCents: number;
  refundableCreditsCents: number;
  lines: readonly (readonly [string, string, number])[];
} {
  const { isNonresident, prorate, taxAfterHouseholdCents, cdccCents, eitcCents, starCreditCents, localRefundableCreditsCents } = params;
  const afterCare = sumSafeCents([taxAfterHouseholdCents, -cdccCents]);
  const afterEic = sumSafeCents([Math.max(0, afterCare), -eitcCents]);
  const baseTaxCents = Math.max(0, afterEic);
  const refundable = (balance: number) => (isNonresident || balance >= 0 ? 0 : Math.min(-balance, prorate(-balance)));
  const partYearCdccCents = refundable(afterCare);
  const partYearEitcCents = refundable(afterEic);
  const partYearStarCents = isNonresident ? 0 : starCreditCents;
  const refundableCreditsCents = sumSafeCents([partYearCdccCents, partYearEitcCents, partYearStarCents, localRefundableCreditsCents]);
  const lines: (readonly [string, string, number])[] = [
    ["40", "Tax after household credit", taxAfterHouseholdCents],
    ["41", "New York State child and dependent care credit", cdccCents],
    ["42", "Tax after child and dependent care credit", Math.max(0, afterCare)],
    ["43", "New York State earned income credit", eitcCents],
    ["44", "Base tax", baseTaxCents],
    ...(partYearCdccCents > 0
      ? ([["IT-203-ATT-9", "Part-year resident child and dependent care credit (Form IT-203-ATT, line 9)", partYearCdccCents]] as const)
      : []),
    ...(partYearEitcCents > 0
      ? ([["IT-203-ATT-10", "Part-year resident earned income credit (Form IT-203-ATT, line 10)", partYearEitcCents]] as const)
      : []),
    ...(refundableCreditsCents > 0
      ? ([["61", "Other refundable credits (Form IT-203-ATT, line 17)", refundableCreditsCents]] as const)
      : []),
  ];
  return { baseTaxCents, partYearCdccCents, partYearEitcCents, refundableCreditsCents, lines };
}

const NY_HOUSEHOLD_SINGLE_BANDS: readonly (readonly [number, number])[] = [
  [5_000, 75],
  [6_000, 60],
  [7_000, 50],
  [20_000, 45],
  [25_000, 40],
  [28_000, 20],
];

const NY_HOUSEHOLD_FAMILY_BANDS: readonly (readonly [number, number, number])[] = [
  [5_000, 90, 15],
  [6_000, 75, 15],
  [7_000, 65, 15],
  [20_000, 60, 15],
  [22_000, 60, 10],
  [25_000, 50, 10],
  [28_000, 40, 5],
  [32_000, 20, 5],
];

export function nyHouseholdCreditCents(input: TaxReturnInput, fedAgiCents: number): number {
  const table = NY_HOUSEHOLD_TABLE[input.filingStatus];
  if (table === "mfs") return 0;
  if (table === "single") {
    for (const [maxDollars, creditDollars] of NY_HOUSEHOLD_SINGLE_BANDS) {
      if (fedAgiCents <= d(maxDollars)) return d(creditDollars);
    }
    return 0;
  }
  const exemptions = Math.max(1, exemptionCount(input));
  for (const [maxDollars, baseDollars, perExtraDollars] of NY_HOUSEHOLD_FAMILY_BANDS) {
    if (fedAgiCents <= d(maxDollars)) {
      return d(baseDollars + (exemptions - 1) * perExtraDollars);
    }
  }
  return 0;
}
