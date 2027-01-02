import { calculateScheduleDTaxWorksheet, ordinaryIncomeTax } from "./brackets.js";
import type { EngineWarning } from "./core/engine-warning.js";
import { d, resolveForm2555MagiContext, resolveTerritoryExclusionMagiContext } from "./core/index.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { RoundingMode, TaxReturnInput, TaxYear } from "./core/schemas.js";
import type { Form1116CategoryIncome } from "./foreign-tax-credit.js";

type Form2555Person = NonNullable<TaxReturnInput["foreignEarnedIncome"]>[number];

const FOREIGN_EARNED_INCOME_EXCLUSION_CENTS: Record<TaxYear, number> = {
  2022: d(112_000),
  2023: d(120_000),
  2024: d(126_500),
  2025: d(130_000),
  2026: d(132_900),
};
const PHYSICAL_PRESENCE_DAYS = 330;

interface Form2555PersonResult {
  owner: Form2555Person["owner"];
  qualifies: boolean;
  qualifyingDays: number;
  exclusionLimitCents: number;
  foreignEarnedIncomeCents: number;
  housingBaseCents: number;
  housingLimitCents: number;
  housingAmountCents: number;
  housingExclusionCents: number;
  foreignEarnedIncomeExclusionCents: number;
  totalExclusionCents: number;
  deductionsAllocableCents: number;
  netExclusionCents: number;
  housingDeductionCents: number;
  housingDeductionCarryforwardOutCents: number;
  disallowedForeignTaxCents: number;
}

export interface Form2555Result {
  people: Form2555PersonResult[];
  foreignEarnedIncomeExclusionCents: number;
  housingExclusionCents: number;
  deductionsAllocableCents: number;
  netExclusionCents: number;
  housingDeductionCents: number;
  housingDeductionCarryforwardOutCents: number;
  disallowedForeignTaxCents: number;
  stackingCents: number;
}

function yearDays(year: TaxYear): number {
  return year % 4 === 0 ? 366 : 365;
}

function prorate(amountCents: number, numerator: number, days: number, denominator: number, math: LineMath): number {
  return math.roundRational(BigInt(amountCents) * BigInt(numerator) * BigInt(days), BigInt(denominator));
}

export function form2555PersonResult(p: Form2555Person, year: TaxYear, math: LineMath): Form2555PersonResult {
  const totalDays = yearDays(year);
  const meetsTest = p.qualifyingTest === "bona_fide_residence" || (p.physicalPresenceFullDays ?? 0) >= PHYSICAL_PRESENCE_DAYS;
  const days = meetsTest ? Math.min(p.qualifyingDays, totalDays) : 0;
  const maxCents = FOREIGN_EARNED_INCOME_EXCLUSION_CENTS[year];
  const exclusionLimitCents = prorate(maxCents, 1, days, totalDays, math);
  const housingBaseCents = prorate(maxCents, 16, days, 100 * totalDays, math);
  const housingLimitCents =
    p.highCostLocalityLimitCents === undefined
      ? prorate(maxCents, 30, days, 100 * totalDays, math)
      : prorate(p.highCostLocalityLimitCents, 1, days, totalDays, math);
  const wagesCents = math.line(p.foreignEarnedWagesCents);
  const selfEmploymentCents = math.line(p.foreignSelfEmploymentIncomeCents);
  const foreignEarnedIncomeCents = sumSafeCents([wagesCents, selfEmploymentCents]);
  const housingAmountCents = Math.max(0, sumSafeCents([Math.min(math.line(p.housingExpensesCents), housingLimitCents), -housingBaseCents]));
  const employerHousingShareCents =
    foreignEarnedIncomeCents > 0
      ? Math.min(wagesCents, math.roundRational(BigInt(housingAmountCents) * BigInt(wagesCents), BigInt(foreignEarnedIncomeCents)))
      : 0;
  const housingExclusionCents = p.electHousingExclusion ? employerHousingShareCents : 0;
  const foreignEarnedIncomeExclusionCents = p.electForeignEarnedIncomeExclusion
    ? Math.min(exclusionLimitCents, sumSafeCents([foreignEarnedIncomeCents, -housingExclusionCents]))
    : 0;
  const totalExclusionCents = sumSafeCents([foreignEarnedIncomeExclusionCents, housingExclusionCents]);
  const deductionsAllocableCents = Math.min(math.line(p.deductionsAllocableToExcludedIncomeCents), totalExclusionCents);
  const deductionBaseCents = selfEmploymentCents > 0 ? sumSafeCents([housingAmountCents, -employerHousingShareCents]) : 0;
  const deductionLimitCents = Math.max(0, sumSafeCents([foreignEarnedIncomeCents, -totalExclusionCents]));
  const currentDeductionCents = Math.min(deductionBaseCents, deductionLimitCents);
  const carryInCents = Math.min(
    math.line(p.priorHousingDeductionCarryforwardCents),
    sumSafeCents([deductionLimitCents, -currentDeductionCents]),
  );
  const foreignTaxCents = math.line(p.foreignTaxOnEarnedIncomeCents);
  return {
    owner: p.owner,
    qualifies: days > 0,
    qualifyingDays: days,
    exclusionLimitCents,
    foreignEarnedIncomeCents,
    housingBaseCents,
    housingLimitCents,
    housingAmountCents,
    housingExclusionCents,
    foreignEarnedIncomeExclusionCents,
    totalExclusionCents,
    deductionsAllocableCents,
    netExclusionCents: sumSafeCents([totalExclusionCents, -deductionsAllocableCents]),
    housingDeductionCents: sumSafeCents([currentDeductionCents, carryInCents]),
    housingDeductionCarryforwardOutCents: sumSafeCents([deductionBaseCents, -currentDeductionCents]),
    disallowedForeignTaxCents:
      foreignEarnedIncomeCents > 0
        ? Math.min(
            foreignTaxCents,
            math.roundRational(BigInt(foreignTaxCents) * BigInt(totalExclusionCents), BigInt(foreignEarnedIncomeCents)),
          )
        : 0,
  };
}

export function calculateForm2555(input: TaxReturnInput, params: ReturnTaxParams, math: LineMath): Form2555Result | undefined {
  const entries = (input.foreignEarnedIncome ?? []).filter((p) => params.includesSpouseWages || p.owner === "primary");
  if (entries.length === 0) return undefined;
  const people = entries.map((p) => form2555PersonResult(p, input.taxYear, math));
  const total = (key: keyof Omit<Form2555PersonResult, "owner" | "qualifies">) => sumSafeCents(people.map((p) => p[key]));
  const netExclusionCents = total("netExclusionCents");
  const housingDeductionCents = total("housingDeductionCents");
  return {
    people,
    foreignEarnedIncomeExclusionCents: total("foreignEarnedIncomeExclusionCents"),
    housingExclusionCents: total("housingExclusionCents"),
    deductionsAllocableCents: total("deductionsAllocableCents"),
    netExclusionCents,
    housingDeductionCents,
    housingDeductionCarryforwardOutCents: total("housingDeductionCarryforwardOutCents"),
    disallowedForeignTaxCents: total("disallowedForeignTaxCents"),
    stackingCents: sumSafeCents([netExclusionCents, housingDeductionCents]),
  };
}

interface ForeignEarnedIncomeTaxInputs {
  taxableIncomeCents: number;
  stackingCents: number;
  netCapitalGainCents: number;
  unrecapturedSection1250GainCents: number;
  rate28GainCents: number;
  scheduleDLine10Cents?: number;
}

export function foreignEarnedIncomeTax(
  t: ForeignEarnedIncomeTaxInputs,
  params: Pick<ReturnTaxParams, "federal">,
  roundingMode: RoundingMode,
): { ordinaryTaxCents: number; preferentialTaxCents: number; incomeTaxCents: number } {
  const taxable = t.taxableIncomeCents;
  if (taxable <= 0) return { ordinaryTaxCents: 0, preferentialTaxCents: 0, incomeTaxCents: 0 };
  const stack = Math.max(0, t.stackingCents);
  const gainExcessCents = Math.max(0, sumSafeCents([t.netCapitalGainCents, -taxable]));
  const line4 = calculateScheduleDTaxWorksheet(
    sumSafeCents([taxable, stack]),
    sumSafeCents([t.netCapitalGainCents, -gainExcessCents]),
    sumSafeCents([t.unrecapturedSection1250GainCents, -Math.max(0, sumSafeCents([gainExcessCents, -t.rate28GainCents]))]),
    params,
    roundingMode,
    sumSafeCents([t.rate28GainCents, -gainExcessCents]),
    sumSafeCents([t.scheduleDLine10Cents ?? t.netCapitalGainCents, -gainExcessCents]),
  );
  const line5 = ordinaryIncomeTax(stack, params.federal.ordinaryBrackets, roundingMode);
  const incomeTaxCents = Math.max(0, sumSafeCents([line4.incomeTaxCents, -line5]));
  const preferentialTaxCents = Math.min(line4.preferentialTaxCents, incomeTaxCents);
  return { ordinaryTaxCents: sumSafeCents([incomeTaxCents, -preferentialTaxCents]), preferentialTaxCents, incomeTaxCents };
}

export function form2555RegularTax(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  t: Omit<ForeignEarnedIncomeTaxInputs, "stackingCents">,
) {
  const stackingCents = calculateForm2555(input, params, math)?.stackingCents ?? 0;
  return stackingCents > 0
    ? foreignEarnedIncomeTax({ ...t, stackingCents }, params, input.roundingMode)
    : calculateScheduleDTaxWorksheet(
        t.taxableIncomeCents,
        t.netCapitalGainCents,
        t.unrecapturedSection1250GainCents,
        params,
        input.roundingMode,
        t.rate28GainCents,
        t.scheduleDLine10Cents,
      );
}

export function form2555AgiItems(input: TaxReturnInput, params: ReturnTaxParams, math: LineMath) {
  const f = calculateForm2555(input, params, math);
  const people = f?.people ?? [];
  const totalSection911AddBackCents = resolveForm2555MagiContext(input, math, f).totalSection911AddBackCents;
  const totalTerritoryAddBackCents = resolveTerritoryExclusionMagiContext(input, math).totalTerritoryAddBackCents;
  return {
    schedule1Line8dCents: -(f?.netExclusionCents ?? 0),
    schedule1Line24jCents: f?.housingDeductionCents ?? 0,
    totalSection911AddBackCents,
    totalTerritoryAddBackCents,
    foreignAndTerritoryAddBackCents: sumSafeCents([totalSection911AddBackCents, totalTerritoryAddBackCents]),
    primaryExcludedForeignEarnedIncomeCents: sumSafeCents(people.filter((p) => p.owner === "primary").map((p) => p.totalExclusionCents)),
    spouseExcludedForeignEarnedIncomeCents: sumSafeCents(people.filter((p) => p.owner === "spouse").map((p) => p.totalExclusionCents)),
  };
}

export function form2555ExcludedEarnedIncome(input: TaxReturnInput, params: ReturnTaxParams, math: LineMath) {
  const { primaryExcludedForeignEarnedIncomeCents, spouseExcludedForeignEarnedIncomeCents } = form2555AgiItems(input, params, math);
  return { primaryExcludedForeignEarnedIncomeCents, spouseExcludedForeignEarnedIncomeCents };
}

export function expandForm2555(input: TaxReturnInput, params: ReturnTaxParams, math: LineMath): TaxReturnInput {
  const f = calculateForm2555(input, params, math);
  if (!f) return input;
  return {
    ...input,
    form2555: {
      foreignEarnedIncomeExclusionCents: f.foreignEarnedIncomeExclusionCents,
      foreignHousingExclusionCents: f.housingExclusionCents,
      foreignHousingDeductionCents: f.housingDeductionCents,
      disallowedDeductionsCents: f.deductionsAllocableCents,
    },
    foreignGeneralTaxPaidCents: Math.max(0, sumSafeCents([input.foreignGeneralTaxPaidCents, -f.disallowedForeignTaxCents])),
    ...(input.federalDependentCredits && {
      federalDependentCredits: {
        ...input.federalDependentCredits,
        form2555ExclusionCents: input.federalDependentCredits.form2555ExclusionCents ?? f.stackingCents,
      },
    }),
  };
}

export function form1116GeneralIncome(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  manualExclusionCents: number,
): Form1116CategoryIncome | undefined {
  if (input.foreignGeneralIncomeCents === undefined) return undefined;
  const enteredCents = math.line(input.foreignGeneralIncomeCents);
  const expensesCents = math.line(input.foreignGeneralExpensesCents ?? 0);
  const f = calculateForm2555(input, params, math);
  if (!f)
    return {
      foreignIncomeCents: enteredCents,
      relatedExpensesCents: expensesCents,
      grossForeignIncomeCents: sumSafeCents([enteredCents, manualExclusionCents]),
    };
  const alreadyNettedCents = Math.max(0, sumSafeCents([f.deductionsAllocableCents, -expensesCents]));
  const exclusionCents = sumSafeCents([f.foreignEarnedIncomeExclusionCents, f.housingExclusionCents]);
  return {
    foreignIncomeCents: Math.max(0, sumSafeCents([enteredCents, alreadyNettedCents, -exclusionCents])),
    relatedExpensesCents: sumSafeCents([Math.max(0, sumSafeCents([expensesCents, -f.deductionsAllocableCents])), f.housingDeductionCents]),
    grossForeignIncomeCents: enteredCents,
  };
}

export function form2555Warnings(
  input: TaxReturnInput,
  f: Form2555Result | undefined,
  math: Pick<LineMath, "line"> = { line: (v) => v },
): EngineWarning[] {
  if (!f) return [];
  const warnings: EngineWarning[] = [];
  const target = { section: "review-section-advanced-forms" } as const;
  for (const p of f.people.filter((r) => !r.qualifies && r.foreignEarnedIncomeCents > 0))
    warnings.push({
      code: "FORM_2555_TEST_NOT_MET",
      message: `The ${p.owner === "spouse" ? "spouse's" : "taxpayer's"} Form 2555 does not meet the bona fide residence or 330-day physical presence test, so no foreign earned income or housing is excluded.`,
      target,
    });
  if (f.housingDeductionCarryforwardOutCents > 0)
    warnings.push({
      code: "FORM_2555_HOUSING_DEDUCTION_CARRYFORWARD",
      message: `${formatUsd(f.housingDeductionCarryforwardOutCents)} of foreign housing deduction exceeds this year's limit and may be deducted next year only, within next year's limit.`,
      target,
    });
  if (f.disallowedForeignTaxCents > 0)
    warnings.push({
      code: "FORM_2555_FOREIGN_TAX_SCALED_DOWN",
      message: `${formatUsd(f.disallowedForeignTaxCents)} of foreign tax on excluded earned income is not creditable (IRC section 911(d)(6)) and was removed from the general-category Form 1116.`,
      target,
    });
  const hasManualIraCompOverride =
    input.iraDeduction?.primary?.taxableCompensationOverrideCents !== undefined ||
    input.iraDeduction?.spouse?.taxableCompensationOverrideCents !== undefined;
  const hasOpaqueItemizedTotal = input.itemizedDeductionsCents > 0 && !input.scheduleA;
  const hasManualMagiConflict = resolveForm2555MagiContext(input, math, f).hasConflict;
  if (f.stackingCents > 0 && (hasManualIraCompOverride || hasOpaqueItemizedTotal || hasManualMagiConflict))
    warnings.push({
      code: "FORM_2555_MAGI_REVIEW",
      message:
        "Manual IRA compensation overrides, lump-sum itemized deductions, or conflicting schedule overrides were entered alongside Form 2555. Confirm those manual amounts reflect your Form 2555 foreign earned income exclusion and housing deduction.",
      target,
    });
  return warnings;
}
