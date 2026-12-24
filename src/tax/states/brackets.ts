import type { EngineWarning } from "../core/engine-warning.js";
import {
  countTaxpayersAtLeastAge,
  d,
  federalStandardDeductionForReturn,
  resolveForm2555MagiContext,
  saltLimitForMagiCents,
  saltMagiCents,
  taxParamsFor,
} from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import {
  mulRateHalfUp,
  rateToRational,
  roundRationalHalfUpToCents,
  roundRationalToWholeDollarsCents,
  sumSafeCents,
} from "../core/money.js";
import type { RoundingMode, TaxReturnInput } from "../core/schemas.js";
import {
  communityPropertyMfsStateLines,
  reconcileStateCommunityEstimatedPayments,
  reconcileStateCommunityWithholding,
} from "./community-property.js";
import { combinedExtraStatePaymentsCents, stateEstimatedPaymentLine, stateEstimatedPaymentsForState } from "./estimated-payments.js";
import { isJointSpouseReturn } from "./joint-spouse.js";
import { isMfsMandatoryItemized, resolveStateDeduction } from "./mfs-deduction.js";
import { stateName } from "./registry.js";
import type { FilingStateCode, StateFederalContext, StateModuleOutput, StateReturnLine } from "./types.js";
import { communityPropertyMfsWarnings, crossStateW2Warnings } from "./warnings.js";

export const MILLIONTHS = 1_000_000;
const RATE_DENOMINATOR = BigInt(MILLIONTHS);

export interface ProgressiveBracket {
  upToCents: number;
  rateMillionths: number;
}
export interface TaxScheduleBand extends ProgressiveBracket {
  baseTaxCents: number;
}
export function bracketTable(edgesDollars: readonly number[], ratesMillionths: readonly number[]): ProgressiveBracket[] {
  if (ratesMillionths.length !== edgesDollars.length + 1) {
    throw new RangeError("The last progressive rate must have no upper bound");
  }
  return ratesMillionths.map((rateMillionths, index) => {
    const edge = edgesDollars[index];
    return { upToCents: edge === undefined ? Number.POSITIVE_INFINITY : d(edge), rateMillionths };
  });
}
export function scaledBrackets(brackets: readonly ProgressiveBracket[], numerator: number, denominator: number): ProgressiveBracket[] {
  return brackets.map(({ upToCents, rateMillionths }) => {
    const scaledCents = upToCents === Number.POSITIVE_INFINITY ? upToCents : (upToCents * numerator) / denominator;
    if (!Number.isInteger(scaledCents) && scaledCents !== Number.POSITIVE_INFINITY) {
      throw new RangeError("Scaled bracket edge is not a whole cent");
    }
    return { upToCents: scaledCents, rateMillionths };
  });
}
export function taxSchedule(
  edgesDollars: readonly number[],
  ratesMillionths: readonly number[],
  basesCents: readonly number[],
): TaxScheduleBand[] {
  return bracketTable(edgesDollars, ratesMillionths).map((band, index) => ({ ...band, baseTaxCents: basesCents[index] ?? 0 }));
}
export function applyMillionths(cents: number, rateMillionths: number, { applyRationalRate }: LineMath): number {
  return applyRationalRate(cents, BigInt(rateMillionths), RATE_DENOMINATOR);
}
export function computeProgressiveTaxCents(
  taxableIncomeCents: number,
  upperBoundsDollars: readonly number[],
  ratesMillionths: readonly number[],
  roundingMode: RoundingMode,
): number {
  return computeBracketTaxCents(taxableIncomeCents, bracketTable(upperBoundsDollars, ratesMillionths), roundingMode);
}

export function computeBracketTaxCents(
  taxableIncomeCents: number,
  brackets: readonly ProgressiveBracket[],
  roundingMode: RoundingMode | "perBracket",
): number {
  const incomeCents = Math.max(0, sumSafeCents([taxableIncomeCents]));
  if (brackets.length === 0) throw new RangeError("Brackets are empty");
  if (incomeCents === 0) return 0;
  let lowerCents = 0;
  let taxMillionths = 0n;
  let roundedTaxCents = 0;
  for (const [index, { upToCents, rateMillionths }] of brackets.entries()) {
    if (!Number.isInteger(rateMillionths) || rateMillionths < 0 || rateMillionths > MILLIONTHS) {
      throw new RangeError("Invalid rate millionths");
    }
    if (upToCents !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(upToCents) || upToCents <= lowerCents)) {
      throw new RangeError("Bracket edges must increase");
    }
    if ((upToCents === Number.POSITIVE_INFINITY) !== (index === brackets.length - 1)) {
      throw new RangeError("Only the last bracket can be unbounded");
    }
    const upperCents = Math.min(incomeCents, upToCents);
    const sliceMillionths = BigInt(upperCents - lowerCents) * BigInt(rateMillionths);
    if (roundingMode === "perBracket") {
      roundedTaxCents = sumSafeCents([roundedTaxCents, roundRationalHalfUpToCents(sliceMillionths, RATE_DENOMINATOR)]);
    } else {
      taxMillionths += sliceMillionths;
    }
    if (upperCents === incomeCents) break;
    lowerCents = upperCents;
  }
  if (roundingMode === "perBracket") return roundedTaxCents;
  return roundingMode === "wholeDollar"
    ? roundRationalToWholeDollarsCents(taxMillionths, RATE_DENOMINATOR)
    : roundRationalHalfUpToCents(taxMillionths, RATE_DENOMINATOR);
}

export function computeScheduledTaxCents(taxableCents: number, bands: readonly TaxScheduleBand[]): number {
  if (!Number.isSafeInteger(taxableCents)) {
    throw new RangeError(`Expected safe integer cents, received ${taxableCents}`);
  }
  let lowerCents = 0;
  for (const [index, band] of bands.entries()) {
    if (taxableCents <= band.upToCents) {
      const taxCents = sumSafeCents([
        band.baseTaxCents,
        mulRateHalfUp(Math.max(0, taxableCents - lowerCents), band.rateMillionths, MILLIONTHS),
      ]);
      return Math.min(taxCents, bands[index + 1]?.baseTaxCents ?? taxCents);
    }
    lowerCents = band.upToCents;
  }
  throw new RangeError("Missing top tax band");
}

export function computeFlatTaxCents(taxableIncomeCents: number, rateMillionths: number, roundingMode: RoundingMode): number {
  return computeProgressiveTaxCents(taxableIncomeCents, [], [rateMillionths], roundingMode);
}

import { form1099StateWithholdingCents, w2LocalWithholdingForState, w2StateAmounts } from "./state-withholding.js";

export {
  communityPropertyMfsStateLines,
  form1099StateWithholdingCents,
  isMfsMandatoryItemized,
  reconcileStateCommunityWithholding,
  resolveStateDeduction,
  w2LocalWithholdingForState,
};

export function w2WithholdingForState(input: TaxReturnInput, code: FilingStateCode, { line }: LineMath): number {
  return line(sumSafeCents([...w2StateAmounts(input, code), form1099StateWithholdingCents(input, code)]));
}
export function treasuryInterestCents(input: TaxReturnInput, { line }: LineMath): number {
  const ordinaryCents = sumSafeCents(input.form1099Ints.map((form) => form.box1InterestCents));
  const treasuryCents = sumSafeCents(input.form1099Ints.map((form) => form.box3UsTreasuryInterestCents));
  return sumSafeCents([line(sumSafeCents([ordinaryCents, treasuryCents])), -line(ordinaryCents)]);
}
export function federalObligationCents(input: TaxReturnInput, treasuryDividendCents: number, math: LineMath): number {
  return sumSafeCents([treasuryInterestCents(input, math), math.line(treasuryDividendCents)]);
}
export function federalTreasuryIncomeCents(federal: StateFederalContext, math: LineMath): number {
  return math.line(sumSafeCents([federal.usTreasuryInterestCents, federal.usTreasuryDividendCents]));
}
export function positiveNetLongTermGainCents(federal: StateFederalContext): number {
  return Math.max(0, Math.min(federal.netLongTermGainLossCents, federal.combinedCapitalGainLossCents));
}
export function federalBasicStandardDeductionCents(
  input: Pick<TaxReturnInput, "taxYear"> & Partial<Pick<TaxReturnInput, "filingStatus">>,
): number {
  return taxParamsFor(input.taxYear, input.filingStatus ?? "mfj").federal.standardDeductionCents;
}
export function federalStandardDeductionCents(input: TaxReturnInput, federal: StateFederalContext): number {
  return isMfsMandatoryItemized(input)
    ? 0
    : federalStandardDeductionForReturn({ ...input, earnedIncomeCents: federal.eicEarnedIncomeCents });
}
export { isJointSpouseReturn, isQss } from "./joint-spouse.js";
export function filerCount(target: Pick<TaxReturnInput, "filingStatus" | "qualifyingSurvivingSpouse">): number {
  return isJointSpouseReturn(target) ? 2 : 1;
}
export function dependentCount(input: TaxReturnInput): number {
  return input.federalDependentCredits?.dependents?.length ?? 0;
}
export function seniorCount(input: TaxReturnInput): number {
  return countTaxpayersAtLeastAge(input, 65, isJointSpouseReturn(input));
}
export function qualifyingChildUnder17Count(input: TaxReturnInput): number {
  return input.federalDependentCredits?.dependents?.filter((dep) => dep.qualifyingChildUnder17 === true).length ?? 0;
}
export function exemptionCount(input: TaxReturnInput): number {
  return filerCount(input) + dependentCount(input);
}
export function taxableAfter(baseCents: number, subtractionCents: number): number {
  return Math.max(0, sumSafeCents([baseCents, -subtractionCents]));
}
export function stateLines(rows: readonly (readonly [string, string, number])[]): StateReturnLine[] {
  return rows.map(([line, label, amountCents]) => ({ line, label, amountCents }));
}

export function splitRefundableCredits(
  taxBeforeRefundableCents: number,
  refundableTotalCents: number,
): { totalTaxCents: number; refundableCreditsCents: number; ostcEligibleTaxCents: number; absorbedRefundableCreditsCents: number } {
  const taxCents = Math.max(0, taxBeforeRefundableCents);
  const creditsCents = Math.max(0, refundableTotalCents);
  return {
    totalTaxCents: Math.max(0, sumSafeCents([taxCents, -creditsCents])),
    refundableCreditsCents: Math.max(0, sumSafeCents([creditsCents, -taxCents])),
    ostcEligibleTaxCents: taxCents,
    absorbedRefundableCreditsCents: Math.min(taxCents, creditsCents),
  };
}

interface CalculatedStateAmounts {
  code: FilingStateCode;
  formName: string;
  federal?: StateFederalContext;
  taxableIncomeCents: number;
  totalTaxCents: number;
  ostcEligibleTaxCents?: number;
  ptetCreditEligibleTaxCents?: number;
  absorbedRefundableCreditsCents?: number;
  localTaxCents?: number;
  localWithholdingCents?: number;
  refundableCreditsCents?: number;
  appliedCreditsCents?: number;
  postApportionmentCreditCents?: number;
  additionalWithholdingCents?: number;
  lines: StateReturnLine[];
  withholdingLine?: string;
  refundLine?: string;
  amountOwedLine?: string;
  stateNamedPaymentLines?: { withholding: string; refund: string; owed: string };
  warnings?: EngineWarning[];
}

export function buildCalculatedStateResult(input: TaxReturnInput, math: LineMath, amounts: CalculatedStateAmounts): StateModuleOutput {
  const { code, formName, lines, withholdingLine = "wh", refundLine = "refund", amountOwedLine = "owed", stateNamedPaymentLines } = amounts;
  const name = stateName(code);
  const cpWithholding = reconcileStateCommunityWithholding(input, code, amounts.federal);
  const withholdingCents = cpWithholding.isComplete ? math.line(cpWithholding.taxpayerCents) : w2WithholdingForState(input, code, math);
  const localWithholdingCents = Math.max(0, math.line(amounts.localWithholdingCents ?? 0));
  const additionalWithholdingCents = Math.max(0, math.line(amounts.additionalWithholdingCents ?? 0));
  const cpEstimated = reconcileStateCommunityEstimatedPayments(input, code, amounts.federal);
  const estimatedPaymentsCents = cpEstimated.isComplete
    ? math.line(sumSafeCents([cpEstimated.taxpayerCents, combinedExtraStatePaymentsCents(input, code)]))
    : stateEstimatedPaymentsForState(input, code, math);
  const taxableIncomeCents = math.line(amounts.taxableIncomeCents);
  const taxAfterNonrefundableCents = Math.max(0, math.line(amounts.totalTaxCents));
  const ostcEligibleTaxCents =
    amounts.ostcEligibleTaxCents !== undefined ? Math.max(0, math.line(amounts.ostcEligibleTaxCents)) : taxAfterNonrefundableCents;
  const refundableCents = Math.max(0, math.line(amounts.refundableCreditsCents ?? 0));
  const totalTaxCents = Math.max(0, sumSafeCents([taxAfterNonrefundableCents, -refundableCents]));
  const excessRefundableCents = Math.max(0, sumSafeCents([refundableCents, -taxAfterNonrefundableCents]));
  const absorbedRefundableCreditsCents = sumSafeCents([
    Math.max(0, math.line(amounts.absorbedRefundableCreditsCents ?? 0)),
    Math.min(taxAfterNonrefundableCents, refundableCents),
  ]);
  const ptetCreditEligibleTaxCents =
    amounts.ptetCreditEligibleTaxCents !== undefined
      ? Math.max(0, math.line(amounts.ptetCreditEligibleTaxCents))
      : absorbedRefundableCreditsCents > 0
        ? ostcEligibleTaxCents
        : undefined;
  const balanceCents = sumSafeCents([
    withholdingCents,
    localWithholdingCents,
    additionalWithholdingCents,
    estimatedPaymentsCents,
    excessRefundableCents,
    -totalTaxCents,
  ]);
  const refund = balanceCents >= 0;
  const paymentLines: StateReturnLine[] = [
    {
      line: stateNamedPaymentLines?.withholding ?? withholdingLine,
      label: `${stateNamedPaymentLines ? name : "State"} withholding`,
      amountCents: withholdingCents,
    },
    ...(estimatedPaymentsCents > 0
      ? [stateEstimatedPaymentLine(code, estimatedPaymentsCents, stateNamedPaymentLines ? name : undefined)]
      : []),
    {
      line: refund ? (stateNamedPaymentLines?.refund ?? refundLine) : (stateNamedPaymentLines?.owed ?? amountOwedLine),
      label: `${stateNamedPaymentLines ? name : "State-only"} ${refund ? "refund" : "amount owed"}`,
      amountCents: Math.abs(balanceCents),
    },
  ];
  const appliedCreditsCents = Math.max(0, math.line(amounts.appliedCreditsCents ?? 0));
  const w2Warnings = crossStateW2Warnings(input);
  const stateWarnings = [...(amounts.warnings ?? []), ...communityPropertyMfsWarnings(input, code, amounts.federal)];
  return {
    state: {
      code,
      name,
      status: "calculated",
      formName,
      taxableIncomeCents,
      totalTaxCents,
      ...(amounts.localTaxCents !== undefined ? { localTaxCents: math.line(amounts.localTaxCents) } : {}),
      ...(localWithholdingCents > 0 ? { localWithholdingCents } : {}),
      withholdingCents,
      estimatedPaymentsCents,
      ...(excessRefundableCents > 0 ? { refundableCreditsCents: excessRefundableCents } : {}),
      ...(absorbedRefundableCreditsCents > 0 ? { absorbedRefundableCreditsCents } : {}),
      refundCents: Math.max(0, balanceCents),
      amountOwedCents: Math.max(0, -balanceCents),
      lines: [...lines.map((row) => ({ ...row, amountCents: math.line(row.amountCents) })), ...paymentLines],
      warnings: stateNamedPaymentLines ? [...stateWarnings, ...w2Warnings] : [...w2Warnings, ...stateWarnings],
    },
    nc: null,
    ostcEligibleTaxCents,
    ...(ptetCreditEligibleTaxCents !== undefined ? { ptetCreditEligibleTaxCents } : {}),
    ...(absorbedRefundableCreditsCents > 0 ? { absorbedRefundableCreditsCents } : {}),
    postApportionmentCreditCents: amounts.postApportionmentCreditCents ?? 0,
    ...(appliedCreditsCents > 0 ? { appliedCreditsCents } : {}),
  };
}

interface StateItemizedOptions {
  medicalFloorPercent?: number;
  includeStateAndLocalTaxes?: boolean;
  includeRealEstateTaxes?: boolean;
  includePersonalPropertyTaxes?: boolean;
  realEstateTaxCapCents?: number;
  mortgageAndPropertyCapCents?: number;
  mortgageCapCents?: number;
  saltCapCents?: number;
  includeCharitable?: boolean;
  includeOtherItemized?: boolean;
  totalCapCents?: number;
}
export function federalSaltCapCents(input: TaxReturnInput, federalAgiCents: number, math: LineMath): number {
  const params = taxParamsFor(input.taxYear, input.filingStatus);
  const addBack = resolveForm2555MagiContext(input, math).totalSection911AddBackCents;
  const magiCents = input.scheduleA
    ? saltMagiCents(input.scheduleA, federalAgiCents, math, addBack)
    : sumSafeCents([federalAgiCents, addBack]);
  return saltLimitForMagiCents(magiCents, params, math);
}
export function stateItemizedDeductionCents(input: TaxReturnInput, agiCents: number, opts?: StateItemizedOptions): number {
  const sch = input.scheduleA;
  if (!sch) return 0;
  const positiveAgiCents = Math.max(0, agiCents);
  const floorRate = rateToRational(opts?.medicalFloorPercent ?? 7.5);
  const floorBps = roundRationalHalfUpToCents(floorRate.num * 100n, floorRate.den);
  const medicalFloorCents = floorBps > 0 ? mulRateHalfUp(positiveAgiCents, floorBps, 10_000) : 0;
  const medicalCents = Math.max(0, sumSafeCents([sch.medicalExpensesCents, -medicalFloorCents]));
  const cap = (v: number, lim?: number) => (lim !== undefined ? Math.min(v, lim) : v);
  const mortgageCents = cap(Math.max(0, sch.mortgageInterestCents), opts?.mortgageCapCents);
  const includeRealEstate = opts?.includeRealEstateTaxes !== false;
  const includePersonalProperty = opts?.includePersonalPropertyTaxes ?? includeRealEstate;
  const propertyTaxesCents = cap(
    sumSafeCents([
      includeRealEstate ? Math.max(0, sch.realEstateTaxesCents ?? 0) : 0,
      includePersonalProperty ? Math.max(0, sch.personalPropertyTaxesCents ?? 0) : 0,
    ]),
    opts?.realEstateTaxCapCents,
  );
  const mortgageAndPropertyCents = cap(sumSafeCents([mortgageCents, propertyTaxesCents]), opts?.mortgageAndPropertyCapCents);
  const saltCents = cap(opts?.includeStateAndLocalTaxes ? Math.max(0, sch.stateAndLocalTaxesCents) : 0, opts?.saltCapCents);
  const charityCents =
    opts?.includeCharitable === false ? 0 : sumSafeCents([Math.max(0, sch.charitableCashCents), Math.max(0, sch.charitableNonCashCents)]);
  const otherCents = opts?.includeOtherItemized === false ? 0 : Math.max(0, sch.otherItemizedCents);
  return cap(sumSafeCents([medicalCents, mortgageAndPropertyCents, saltCents, charityCents, otherCents]), opts?.totalCapCents);
}
const FICA_SS_RATE_MILLIONTHS = 62_000;
const FICA_MEDICARE_RATE_MILLIONTHS = 14_500;
function adultFicaCents(w2s: TaxReturnInput["w2s"], ssWageBaseCents: number, math: LineMath, perAdultCapCents?: number): number {
  const explicitSsCents = sumSafeCents(w2s.map((w) => Math.max(0, w.socialSecurityTaxWithheldCents)));
  const computedSsWagesCents = sumSafeCents(
    w2s.map((w) => (w.socialSecurityTaxWithheldCents > 0 ? 0 : w.box3SsWagesCents > 0 ? w.box3SsWagesCents : w.box1WagesCents)),
  );
  const explicitMedCents = sumSafeCents(w2s.map((w) => Math.max(0, w.box6MedicareWithheldCents)));
  const computedMedWagesCents = sumSafeCents(
    w2s.map((w) => (w.box6MedicareWithheldCents > 0 ? 0 : (w.box5MedicareWagesCents ?? w.box1WagesCents))),
  );
  const ssTaxCents = Math.min(
    applyMillionths(ssWageBaseCents, FICA_SS_RATE_MILLIONTHS, math),
    sumSafeCents([explicitSsCents, applyMillionths(computedSsWagesCents, FICA_SS_RATE_MILLIONTHS, math)]),
  );
  const totalCents = sumSafeCents([
    ssTaxCents,
    explicitMedCents,
    applyMillionths(computedMedWagesCents, FICA_MEDICARE_RATE_MILLIONTHS, math),
  ]);
  return perAdultCapCents !== undefined ? Math.min(perAdultCapCents, totalCents) : totalCents;
}

export function stateFicaDeductionCents(input: TaxReturnInput, math: LineMath, opts?: { perAdultCapCents?: number }): number {
  const ssWageBaseCents = taxParamsFor(input.taxYear, input.filingStatus).federal.oasdiWageBaseCents;
  const joint = isJointSpouseReturn(input);
  const primaryW2s = joint ? input.w2s.filter((w2) => w2.owner !== "spouse") : input.w2s;
  const spouseW2s = joint ? input.w2s.filter((w2) => w2.owner === "spouse") : [];
  return sumSafeCents([
    adultFicaCents(primaryW2s, ssWageBaseCents, math, opts?.perAdultCapCents),
    adultFicaCents(spouseW2s, ssWageBaseCents, math, opts?.perAdultCapCents),
  ]);
}
