import { roundRationalHalfUpToCents, roundRationalToWholeDollarsCents, sumSafeCents } from "./money.js";

const MILLIONTHS = 1_000_000;
const RATE_DENOMINATOR = BigInt(MILLIONTHS);

export interface PrintedTariffBracket {
  upToCents: number;
  rateMillionths: number;
}

export type PrintedTariffAboveCeilingRounding = "wholeDollar" | "cents" | "perBracket";

interface PrintedTariffBandConfig {
  bandWidthCents: number;
  tableCeilingCents: number;
  zeroBelowCents?: number;
  firstBandWidthCents?: number;
  firstBandCeilingCents?: number;
}

type PrintedTariffEvaluator = (
  incomeCents: number,
  brackets: readonly PrintedTariffBracket[],
  rounding: PrintedTariffAboveCeilingRounding,
) => number;

interface PrintedTariffParams extends PrintedTariffBandConfig {
  taxableIncomeCents: number;
  brackets: readonly PrintedTariffBracket[];
  aboveCeilingRounding?: PrintedTariffAboveCeilingRounding;
  evaluateBracketTax?: PrintedTariffEvaluator;
}

function assertSafeInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Expected safe integer for ${name}, received ${value}`);
  }
}

function toSafeCents(value: bigint): number {
  const result = Number(value);
  assertSafeInteger("result", result);
  return sumSafeCents([result]);
}

function validateBandConfig(config: PrintedTariffBandConfig): {
  bandWidthCents: number;
  tableCeilingCents: number;
  zeroBelowCents: number;
  firstBandWidthCents: number | undefined;
  firstBandCeilingCents: number | undefined;
} {
  const { bandWidthCents, tableCeilingCents, zeroBelowCents = 0, firstBandWidthCents, firstBandCeilingCents } = config;
  assertSafeInteger("bandWidthCents", bandWidthCents);
  assertSafeInteger("tableCeilingCents", tableCeilingCents);
  assertSafeInteger("zeroBelowCents", zeroBelowCents);
  if (bandWidthCents <= 0 || bandWidthCents % 2 !== 0) {
    throw new RangeError(`bandWidthCents must be a positive even integer, received ${bandWidthCents}`);
  }
  if (tableCeilingCents < 0 || tableCeilingCents % bandWidthCents !== 0) {
    throw new RangeError(`tableCeilingCents (${tableCeilingCents}) must be a nonnegative multiple of bandWidthCents (${bandWidthCents})`);
  }
  if (zeroBelowCents < 0 || zeroBelowCents > tableCeilingCents) {
    throw new RangeError(`zeroBelowCents (${zeroBelowCents}) must lie within [0, tableCeilingCents (${tableCeilingCents})]`);
  }
  if (firstBandWidthCents !== undefined || firstBandCeilingCents !== undefined) {
    if (firstBandWidthCents === undefined || firstBandCeilingCents === undefined) {
      throw new RangeError("firstBandWidthCents and firstBandCeilingCents must be provided together");
    }
    assertSafeInteger("firstBandWidthCents", firstBandWidthCents);
    assertSafeInteger("firstBandCeilingCents", firstBandCeilingCents);
    if (firstBandWidthCents <= 0 || firstBandWidthCents % 2 !== 0 || firstBandWidthCents > bandWidthCents) {
      throw new RangeError(
        `firstBandWidthCents (${firstBandWidthCents}) must be a positive even integer <= bandWidthCents (${bandWidthCents})`,
      );
    }
    if (
      firstBandCeilingCents < 0 ||
      firstBandCeilingCents > tableCeilingCents ||
      firstBandCeilingCents % firstBandWidthCents !== 0 ||
      firstBandCeilingCents % bandWidthCents !== 0
    ) {
      throw new RangeError(
        `firstBandCeilingCents (${firstBandCeilingCents}) must be a multiple of both firstBandWidthCents and bandWidthCents within [0, tableCeilingCents]`,
      );
    }
  }
  return { bandWidthCents, tableCeilingCents, zeroBelowCents, firstBandWidthCents, firstBandCeilingCents };
}

function validateBrackets(brackets: readonly PrintedTariffBracket[]): void {
  if (brackets.length === 0) {
    throw new RangeError("Brackets are empty");
  }
  let lowerCents = 0;
  for (const [index, { upToCents, rateMillionths }] of brackets.entries()) {
    if (!Number.isInteger(rateMillionths) || rateMillionths < 0 || rateMillionths > MILLIONTHS) {
      throw new RangeError(`Invalid rateMillionths: ${rateMillionths}`);
    }
    if (upToCents !== Number.POSITIVE_INFINITY && (!Number.isSafeInteger(upToCents) || upToCents <= lowerCents)) {
      throw new RangeError("Bracket edges must strictly increase");
    }
    if ((upToCents === Number.POSITIVE_INFINITY) !== (index === brackets.length - 1)) {
      throw new RangeError("Only the last bracket can be unbounded");
    }
    lowerCents = upToCents;
  }
}

function evaluateProgressiveTaxCents(
  incomeCents: number,
  brackets: readonly PrintedTariffBracket[],
  rounding: PrintedTariffAboveCeilingRounding,
): number {
  if (incomeCents <= 0) return 0;
  let lowerCents = 0;
  let taxMillionths = 0n;
  let perBracketCents = 0;
  for (const { upToCents, rateMillionths } of brackets) {
    const upperCents = Math.min(incomeCents, upToCents);
    const sliceMillionths = BigInt(upperCents - lowerCents) * BigInt(rateMillionths);
    if (rounding === "perBracket") {
      perBracketCents = sumSafeCents([perBracketCents, roundRationalHalfUpToCents(sliceMillionths, RATE_DENOMINATOR)]);
    } else {
      taxMillionths += sliceMillionths;
    }
    if (upperCents === incomeCents) break;
    lowerCents = upperCents;
  }
  if (rounding === "perBracket") return perBracketCents;
  return rounding === "wholeDollar"
    ? roundRationalToWholeDollarsCents(taxMillionths, RATE_DENOMINATOR)
    : roundRationalHalfUpToCents(taxMillionths, RATE_DENOMINATOR);
}

export function taxTableBandMidpointCents(taxableIncomeCents: number, config: PrintedTariffBandConfig): number {
  assertSafeInteger("taxableIncomeCents", taxableIncomeCents);
  const { bandWidthCents, tableCeilingCents, zeroBelowCents, firstBandWidthCents, firstBandCeilingCents } = validateBandConfig(config);
  if (taxableIncomeCents <= 0) return 0;
  if (taxableIncomeCents >= tableCeilingCents) {
    return sumSafeCents([taxableIncomeCents]);
  }
  if (taxableIncomeCents < zeroBelowCents) return 0;
  const activeWidth =
    firstBandWidthCents !== undefined && firstBandCeilingCents !== undefined && taxableIncomeCents < firstBandCeilingCents
      ? firstBandWidthCents
      : bandWidthCents;
  const ti = BigInt(taxableIncomeCents);
  const w = BigInt(activeWidth);
  const bandStart = (ti / w) * w;
  const midpoint = bandStart + w / 2n;
  return toSafeCents(midpoint);
}

function validateCeilingMonotonicity(
  config: PrintedTariffBandConfig,
  brackets: readonly PrintedTariffBracket[],
  aboveCeilingRounding: PrintedTariffAboveCeilingRounding,
  evaluateBracketTax: PrintedTariffEvaluator,
): void {
  if (aboveCeilingRounding === "wholeDollar" || config.tableCeilingCents <= 0) return;
  const topBandIncomeCents = taxTableBandMidpointCents(config.tableCeilingCents - 1, config);
  if (topBandIncomeCents <= 0) return;
  const topTableTaxCents = evaluateBracketTax(topBandIncomeCents, brackets, "wholeDollar");
  const ceilingTaxCents = evaluateBracketTax(config.tableCeilingCents, brackets, aboveCeilingRounding);
  if (ceilingTaxCents < topTableTaxCents) {
    throw new RangeError(
      `Printed tariff schedule is non-monotonic across tableCeilingCents (${config.tableCeilingCents}): ` +
        `top table band tax ${topTableTaxCents} exceeds ceiling tax ${ceilingTaxCents} under ${aboveCeilingRounding}`,
    );
  }
}

export function computePrintedTariffTaxCents(params: PrintedTariffParams): number {
  const {
    taxableIncomeCents,
    brackets,
    aboveCeilingRounding = "wholeDollar",
    evaluateBracketTax = evaluateProgressiveTaxCents,
    ...config
  } = params;
  assertSafeInteger("taxableIncomeCents", taxableIncomeCents);
  validateBandConfig(config);
  validateBrackets(brackets);
  validateCeilingMonotonicity(config, brackets, aboveCeilingRounding, evaluateBracketTax);
  if (taxableIncomeCents <= 0) return 0;
  const effectiveIncomeCents = taxTableBandMidpointCents(taxableIncomeCents, config);
  if (effectiveIncomeCents <= 0) return 0;
  const rounding: PrintedTariffAboveCeilingRounding = taxableIncomeCents < config.tableCeilingCents ? "wholeDollar" : aboveCeilingRounding;
  return evaluateBracketTax(effectiveIncomeCents, brackets, rounding);
}

export const printedTaxTableCents = computePrintedTariffTaxCents;
