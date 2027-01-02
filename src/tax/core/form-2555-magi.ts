import type { LineMath } from "./line-math.js";
import { sumSafeCents } from "./money.js";

interface Form2555MagiSources {
  form2555?: {
    foreignEarnedIncomeExclusionCents?: number;
    foreignHousingExclusionCents?: number;
    foreignHousingDeductionCents?: number;
    disallowedDeductionsCents?: number;
  };
  scheduleA?: { foreignEarnedIncomeExclusionCents?: number; foreignHousingExclusionCents?: number; foreignHousingDeductionCents?: number };
  form8582MagiAdjustments?: {
    foreignEarnedIncomeExclusionCents?: number;
    foreignHousingExclusionCents?: number;
    foreignHousingDeductionCents?: number;
  };
  iraDeduction?: { foreignEarnedIncomeExclusionCents?: number; foreignHousingExclusionOrDeductionCents?: number };
  form8815?: { foreignEarnedIncomeExclusionCents?: number; foreignHousingExclusionOrDeductionCents?: number };
  federalDependentCredits?: { form2555ExclusionCents?: number };
}

interface StructuredForm2555Summary {
  foreignEarnedIncomeExclusionCents: number;
  housingExclusionCents: number;
  deductionsAllocableCents: number;
  housingDeductionCents: number;
}

export interface Form2555MagiContext {
  foreignEarnedIncomeExclusionCents: number;
  foreignHousingExclusionCents: number;
  grossSection911ExclusionCents: number;
  disallowedDeductionsCents: number;
  netExclusionCents: number;
  housingDeductionCents: number;
  totalSection911AddBackCents: number;
  niitNetAddBackCents: number;
  hasSection911Benefit: boolean;
  hasConflict: boolean;
}

interface Form2555NiitMagiResolution {
  foreignEarnedIncomeExclusionCents: number;
  foreignHousingExclusionCents: number;
  grossSection911ExclusionCents: number;
  disallowedDeductionsCents: number;
  netAddBackCents: number;
  hasConflict: boolean;
}

const ZERO_MAGI_CONTEXT: Form2555MagiContext = {
  foreignEarnedIncomeExclusionCents: 0,
  foreignHousingExclusionCents: 0,
  grossSection911ExclusionCents: 0,
  disallowedDeductionsCents: 0,
  netExclusionCents: 0,
  housingDeductionCents: 0,
  totalSection911AddBackCents: 0,
  niitNetAddBackCents: 0,
  hasSection911Benefit: false,
  hasConflict: false,
};

function hasPositiveConflict(values: readonly number[]): boolean {
  return new Set(values.filter((value) => value > 0)).size > 1;
}

export function resolveForm2555MagiContext(
  input: Form2555MagiSources | undefined,
  { line }: Pick<LineMath, "line">,
  structured?: StructuredForm2555Summary,
): Form2555MagiContext {
  if (!input && !structured) return ZERO_MAGI_CONTEXT;
  const feieValues = [
    structured ? line(structured.foreignEarnedIncomeExclusionCents) : 0,
    line(input?.form2555?.foreignEarnedIncomeExclusionCents ?? 0),
    line(input?.scheduleA?.foreignEarnedIncomeExclusionCents ?? 0),
    line(input?.form8582MagiAdjustments?.foreignEarnedIncomeExclusionCents ?? 0),
    line(input?.iraDeduction?.foreignEarnedIncomeExclusionCents ?? 0),
    line(input?.form8815?.foreignEarnedIncomeExclusionCents ?? 0),
  ];
  const foreignEarnedIncomeExclusionCents = Math.max(0, ...feieValues);

  const housingExclusionValues = [
    structured ? line(structured.housingExclusionCents) : 0,
    line(input?.form2555?.foreignHousingExclusionCents ?? 0),
    line(input?.scheduleA?.foreignHousingExclusionCents ?? 0),
    line(input?.form8582MagiAdjustments?.foreignHousingExclusionCents ?? 0),
  ];
  const foreignHousingExclusionCents = Math.max(0, ...housingExclusionValues);

  const housingDeductionValues = [
    structured ? line(structured.housingDeductionCents) : 0,
    line(input?.form2555?.foreignHousingDeductionCents ?? 0),
    line(input?.scheduleA?.foreignHousingDeductionCents ?? 0),
    line(input?.form8582MagiAdjustments?.foreignHousingDeductionCents ?? 0),
  ];
  const explicitHousingDeductionCents = Math.max(0, ...housingDeductionValues);

  const combinedHousingValues = [
    line(input?.iraDeduction?.foreignHousingExclusionOrDeductionCents ?? 0),
    line(input?.form8815?.foreignHousingExclusionOrDeductionCents ?? 0),
  ];
  const combinedHousingComponentsCents = sumSafeCents([foreignHousingExclusionCents, explicitHousingDeductionCents]);
  const combinedHousingConflict =
    hasPositiveConflict(combinedHousingValues) ||
    (combinedHousingComponentsCents > 0 &&
      combinedHousingValues.some(
        (v) => v > 0 && v !== combinedHousingComponentsCents && v !== foreignHousingExclusionCents && v !== explicitHousingDeductionCents,
      ));
  const extraCombinedHousingCents = Math.max(0, sumSafeCents([Math.max(0, ...combinedHousingValues), -combinedHousingComponentsCents]));
  const housingDeductionCents = sumSafeCents([explicitHousingDeductionCents, extraCombinedHousingCents]);

  const disallowedValues = [
    structured ? line(structured.deductionsAllocableCents) : 0,
    line(input?.form2555?.disallowedDeductionsCents ?? 0),
  ];
  const disallowedDeductionsCents = Math.max(0, ...disallowedValues);
  const componentExclusionCents = sumSafeCents([foreignEarnedIncomeExclusionCents, foreignHousingExclusionCents]);
  const componentNetExclusionCents = Math.max(0, sumSafeCents([componentExclusionCents, -disallowedDeductionsCents]));
  const componentGrossWithHousingCents = sumSafeCents([componentExclusionCents, housingDeductionCents]);
  const componentNetWithHousingCents = sumSafeCents([componentNetExclusionCents, housingDeductionCents]);
  const dependentCreditsExclusionCents = line(input?.federalDependentCredits?.form2555ExclusionCents ?? 0);

  const dependentMatchesKnownTotal =
    dependentCreditsExclusionCents > 0 &&
    (dependentCreditsExclusionCents === componentExclusionCents ||
      dependentCreditsExclusionCents === componentNetExclusionCents ||
      dependentCreditsExclusionCents === componentGrossWithHousingCents ||
      dependentCreditsExclusionCents === componentNetWithHousingCents);

  const grossSection911ExclusionCents =
    dependentMatchesKnownTotal ||
    (componentExclusionCents === 0 && housingDeductionCents > 0 && dependentCreditsExclusionCents === housingDeductionCents)
      ? componentExclusionCents
      : componentExclusionCents === 0 && housingDeductionCents > 0
        ? Math.max(0, sumSafeCents([dependentCreditsExclusionCents, -housingDeductionCents]))
        : Math.max(componentExclusionCents, dependentCreditsExclusionCents);

  const totalConflict =
    dependentCreditsExclusionCents > 0 && (componentExclusionCents > 0 || housingDeductionCents > 0) && !dependentMatchesKnownTotal;

  const netExclusionCents = Math.max(0, sumSafeCents([grossSection911ExclusionCents, -disallowedDeductionsCents]));
  const totalSection911AddBackCents = Math.max(
    sumSafeCents([netExclusionCents, housingDeductionCents]),
    dependentMatchesKnownTotal ? componentNetWithHousingCents : dependentCreditsExclusionCents,
  );
  const niitNetAddBackCents = netExclusionCents;
  const hasSection911Benefit = totalSection911AddBackCents > 0 || grossSection911ExclusionCents > 0;
  const hasConflict =
    hasPositiveConflict(feieValues) ||
    hasPositiveConflict(housingExclusionValues) ||
    hasPositiveConflict(housingDeductionValues) ||
    hasPositiveConflict(disallowedValues) ||
    combinedHousingConflict ||
    totalConflict;

  return {
    foreignEarnedIncomeExclusionCents,
    foreignHousingExclusionCents,
    grossSection911ExclusionCents,
    disallowedDeductionsCents,
    netExclusionCents,
    housingDeductionCents,
    totalSection911AddBackCents,
    niitNetAddBackCents,
    hasSection911Benefit,
    hasConflict,
  };
}

export function resolveForm2555NiitMagi(input: Form2555MagiSources | undefined, math: Pick<LineMath, "line">): Form2555NiitMagiResolution {
  const ctx = resolveForm2555MagiContext(input, math);
  return {
    foreignEarnedIncomeExclusionCents: ctx.foreignEarnedIncomeExclusionCents,
    foreignHousingExclusionCents: ctx.foreignHousingExclusionCents,
    grossSection911ExclusionCents: ctx.grossSection911ExclusionCents,
    disallowedDeductionsCents: ctx.disallowedDeductionsCents,
    netAddBackCents: ctx.niitNetAddBackCents,
    hasConflict: ctx.hasConflict,
  };
}

interface TerritoryExclusionMagiSources {
  federalDependentCredits?: { puertoRicoExcludedIncomeCents?: number; form4563ExclusionCents?: number };
  scheduleA?: { possessionIncomeExclusionCents?: number };
  form8582MagiAdjustments?: { possessionIncomeExclusionCents?: number };
}

interface TerritoryExclusionMagiContext {
  puertoRicoExcludedIncomeCents: number;
  form4563ExclusionCents: number;
  totalTerritoryAddBackCents: number;
  unattributedTerritoryCents: number;
  hasConflict: boolean;
}

export function resolveTerritoryExclusionMagiContext(
  { federalDependentCredits, scheduleA, form8582MagiAdjustments }: TerritoryExclusionMagiSources,
  { line }: Pick<LineMath, "line">,
): TerritoryExclusionMagiContext {
  const puertoRicoCents = federalDependentCredits?.puertoRicoExcludedIncomeCents ?? 0;
  const form4563Cents = federalDependentCredits?.form4563ExclusionCents ?? 0;
  const puertoRicoExcludedIncomeCents = line(puertoRicoCents);
  const form4563ExclusionCents = line(form4563Cents);
  const itemizedCents = sumSafeCents([puertoRicoExcludedIncomeCents, form4563ExclusionCents]);
  const possessionTotals = [
    line(scheduleA?.possessionIncomeExclusionCents ?? 0),
    line(form8582MagiAdjustments?.possessionIncomeExclusionCents ?? 0),
  ];
  const hasConflict =
    hasPositiveConflict([itemizedCents, ...possessionTotals]) &&
    hasPositiveConflict([line(sumSafeCents([puertoRicoCents, form4563Cents])), ...possessionTotals]);
  const totalTerritoryAddBackCents = itemizedCents > 0 && !hasConflict ? itemizedCents : Math.max(itemizedCents, ...possessionTotals);
  return {
    puertoRicoExcludedIncomeCents,
    form4563ExclusionCents,
    totalTerritoryAddBackCents,
    unattributedTerritoryCents: sumSafeCents([totalTerritoryAddBackCents, -itemizedCents]),
    hasConflict,
  };
}
