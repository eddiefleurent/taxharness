import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { Form1099R, Form5329RothIraExcessInput, Form5329TraditionalIraExcessInput } from "./core/schemas.js";
import type { Form5329PartFourOwnerResult, Form5329PartThreeOwnerResult } from "./form-5329-types.js";
import { type Form8606Result, taxableAmountFor1099R } from "./form-8606.js";
import type { IraSpouseDeductionResult } from "./ira-deduction.js";

function iraExcessTax(excessCents: number, yearEndValueCents: number | undefined, math: LineMath) {
  const taxableBaseCents = Math.min(excessCents, yearEndValueCents ?? excessCents);
  const taxCents = math.applyRationalRate(taxableBaseCents, 3n, 50n);
  return { taxableBaseCents, taxCents };
}

export function computeTaxableRothConversionCents(
  form1099Rs: readonly Form1099R[],
  primaryForm8606: Form8606Result | undefined,
  spouseForm8606: Form8606Result | undefined,
  includesSpouseWages: boolean,
  line: LineMath["line"],
): number {
  const primary = primaryForm8606
    ? primaryForm8606.taxableConversionCents
    : line(sumSafeCents(form1099Rs.filter((f) => f.owner !== "spouse" && f.isRothConversion).map((f) => taxableAmountFor1099R(f))));
  const spouse = includesSpouseWages
    ? spouseForm8606
      ? spouseForm8606.taxableConversionCents
      : line(sumSafeCents(form1099Rs.filter((f) => f.owner === "spouse" && f.isRothConversion).map((f) => taxableAmountFor1099R(f))))
    : 0;
  return sumSafeCents([primary, spouse]);
}

export function emptyPartThree(): Form5329PartThreeOwnerResult {
  return {
    line9PriorYearExcessCents: 0,
    line10UnusedLimitCents: 0,
    line11TaxableDistributionsCents: 0,
    line12PriorExcessDistributionsCents: 0,
    line13TotalReductionsCents: 0,
    line14RemainingPriorExcessCents: 0,
    line15CurrentYearExcessCents: 0,
    line16TotalExcessCents: 0,
    taxableBaseCents: 0,
    line17AdditionalTaxCents: 0,
    hasActivity: false,
  };
}

export function emptyPartFour(): Form5329PartFourOwnerResult {
  return {
    line18PriorYearExcessCents: 0,
    line19UnusedLimitCents: 0,
    line20RothDistributionsCents: 0,
    line21TotalReductionsCents: 0,
    line22RemainingPriorExcessCents: 0,
    line23CurrentYearExcessCents: 0,
    line24TotalExcessCents: 0,
    taxableBaseCents: 0,
    line25AdditionalTaxCents: 0,
    hasActivity: false,
  };
}

export function evaluateOwnerPartThree(
  iraSpouse: IraSpouseDeductionResult | undefined,
  excessInput: Form5329TraditionalIraExcessInput | undefined,
  math: LineMath,
): Form5329PartThreeOwnerResult {
  const { line } = math;
  const line9PriorYearExcessCents = line(excessInput?.priorYearExcessCents ?? 0);
  const unusedLimitCents = iraSpouse
    ? Math.max(0, sumSafeCents([iraSpouse.contributionCapCents, -iraSpouse.traditionalContributionCents, -iraSpouse.rothContributionCents]))
    : 0;
  const line10UnusedLimitCents = line9PriorYearExcessCents > 0 ? unusedLimitCents : 0;
  const line11TaxableDistributionsCents = line9PriorYearExcessCents > 0 ? line(excessInput?.taxableDistributionsCents ?? 0) : 0;
  const line12PriorExcessDistributionsCents = line9PriorYearExcessCents > 0 ? line(excessInput?.priorYearExcessDistributionsCents ?? 0) : 0;
  const line13TotalReductionsCents =
    line9PriorYearExcessCents > 0
      ? sumSafeCents([line10UnusedLimitCents, line11TaxableDistributionsCents, line12PriorExcessDistributionsCents])
      : 0;
  const line14RemainingPriorExcessCents = Math.max(0, sumSafeCents([line9PriorYearExcessCents, -line13TotalReductionsCents]));
  const rawCurrentYearExcessCents =
    excessInput?.currentYearExcessOverrideCents !== undefined
      ? line(excessInput.currentYearExcessOverrideCents)
      : (iraSpouse?.traditionalExcessContributionCents ?? 0);
  const timelyWithdrawnCents = line(excessInput?.timelyWithdrawnExcessCents ?? 0);
  const line15CurrentYearExcessCents = Math.max(0, sumSafeCents([rawCurrentYearExcessCents, -timelyWithdrawnCents]));
  const line16TotalExcessCents = sumSafeCents([line14RemainingPriorExcessCents, line15CurrentYearExcessCents]);
  const yearEndTraditionalIraValueCents =
    excessInput?.yearEndTraditionalIraValueCents !== undefined ? line(excessInput.yearEndTraditionalIraValueCents) : undefined;
  const { taxableBaseCents, taxCents: line17AdditionalTaxCents } = iraExcessTax(
    line16TotalExcessCents,
    yearEndTraditionalIraValueCents,
    math,
  );
  const hasActivity =
    line9PriorYearExcessCents > 0 || line15CurrentYearExcessCents > 0 || line16TotalExcessCents > 0 || line17AdditionalTaxCents > 0;

  return {
    line9PriorYearExcessCents,
    line10UnusedLimitCents,
    line11TaxableDistributionsCents,
    line12PriorExcessDistributionsCents,
    line13TotalReductionsCents,
    line14RemainingPriorExcessCents,
    line15CurrentYearExcessCents,
    line16TotalExcessCents,
    ...(yearEndTraditionalIraValueCents !== undefined && { yearEndTraditionalIraValueCents }),
    taxableBaseCents,
    line17AdditionalTaxCents,
    hasActivity,
  };
}

export function evaluateOwnerPartFour(
  iraSpouse: IraSpouseDeductionResult | undefined,
  excessInput: Form5329RothIraExcessInput | undefined,
  math: LineMath,
): Form5329PartFourOwnerResult {
  const { line } = math;
  const line18PriorYearExcessCents = line(excessInput?.priorYearExcessCents ?? 0);
  const unusedRothLimitCents = iraSpouse
    ? Math.max(0, sumSafeCents([iraSpouse.rothContributionLimitCents, -iraSpouse.rothContributionCents]))
    : 0;
  const line19UnusedLimitCents = line18PriorYearExcessCents > 0 ? unusedRothLimitCents : 0;
  const line20RothDistributionsCents = line18PriorYearExcessCents > 0 ? line(excessInput?.rothDistributionsCents ?? 0) : 0;
  const line21TotalReductionsCents =
    line18PriorYearExcessCents > 0 ? sumSafeCents([line19UnusedLimitCents, line20RothDistributionsCents]) : 0;
  const line22RemainingPriorExcessCents = Math.max(0, sumSafeCents([line18PriorYearExcessCents, -line21TotalReductionsCents]));
  const rawCurrentYearExcessCents =
    excessInput?.currentYearExcessOverrideCents !== undefined
      ? line(excessInput.currentYearExcessOverrideCents)
      : (iraSpouse?.rothExcessContributionCents ?? 0);
  const timelyWithdrawnCents = line(excessInput?.timelyWithdrawnExcessCents ?? 0);
  const line23CurrentYearExcessCents = Math.max(0, sumSafeCents([rawCurrentYearExcessCents, -timelyWithdrawnCents]));
  const line24TotalExcessCents = sumSafeCents([line22RemainingPriorExcessCents, line23CurrentYearExcessCents]);
  const yearEndRothIraValueCents =
    excessInput?.yearEndRothIraValueCents !== undefined ? line(excessInput.yearEndRothIraValueCents) : undefined;
  const { taxableBaseCents, taxCents: line25AdditionalTaxCents } = iraExcessTax(line24TotalExcessCents, yearEndRothIraValueCents, math);
  const hasActivity =
    line18PriorYearExcessCents > 0 || line23CurrentYearExcessCents > 0 || line24TotalExcessCents > 0 || line25AdditionalTaxCents > 0;

  return {
    line18PriorYearExcessCents,
    line19UnusedLimitCents,
    line20RothDistributionsCents,
    line21TotalReductionsCents,
    line22RemainingPriorExcessCents,
    line23CurrentYearExcessCents,
    line24TotalExcessCents,
    ...(yearEndRothIraValueCents !== undefined && { yearEndRothIraValueCents }),
    taxableBaseCents,
    line25AdditionalTaxCents,
    hasActivity,
  };
}
