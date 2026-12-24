import { type Rational, rateToRational, roundRationalHalfUpToCents, roundRationalToWholeDollarsCents, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams, TaxBracket } from "./core/params.js";
import type { RoundingMode } from "./core/schemas.js";

function forEachBracketSlice(
  taxableCents: number,
  brackets: TaxBracket[],
  startingOffsetCents: number,
  onSlice: (sliceCents: number, rateNum: bigint, rateDen: bigint) => void,
): void {
  if (taxableCents <= 0) return;
  let remaining = taxableCents;
  let cursor = startingOffsetCents;

  for (const bracket of brackets) {
    if (remaining <= 0) break;
    if (cursor >= bracket.upToCents) continue;
    const room = bracket.upToCents === Number.POSITIVE_INFINITY ? remaining : bracket.upToCents - cursor;
    const slice = Math.min(remaining, room);
    const { num, den } = rateToRational(bracket.rate);
    onSlice(slice, num, den);
    cursor += slice;
    remaining -= slice;
  }
}

function bracketTaxRational(taxableCents: number, brackets: TaxBracket[], startingOffsetCents = 0): Rational {
  let totalNum = 0n;
  let totalDen = 1n;

  forEachBracketSlice(taxableCents, brackets, startingOffsetCents, (slice, num, den) => {
    const sliceNum = BigInt(slice) * num;
    if (den === totalDen) {
      totalNum += sliceNum;
    } else {
      totalNum = totalNum * den + sliceNum * totalDen;
      totalDen *= den;
    }
  });

  return { num: totalNum, den: totalDen };
}

function bracketTaxWholeDollarPerSlice(taxableCents: number, brackets: TaxBracket[], startingOffsetCents = 0): number {
  let taxCents = 0;
  forEachBracketSlice(taxableCents, brackets, startingOffsetCents, (slice, num, den) => {
    taxCents += roundRationalToWholeDollarsCents(BigInt(slice) * num, den);
  });
  return taxCents;
}

export function computeBracketTax(taxableCents: number, brackets: TaxBracket[], startingOffsetCents = 0): number {
  const { num, den } = bracketTaxRational(taxableCents, brackets, startingOffsetCents);
  return roundRationalHalfUpToCents(num, den);
}

export function computeScheduleBracketTax(taxableCents: number, brackets: TaxBracket[], roundingMode: RoundingMode): number {
  const { num, den } = bracketTaxRational(taxableCents, brackets, 0);
  return roundingMode === "wholeDollar" ? roundRationalToWholeDollarsCents(num, den) : roundRationalHalfUpToCents(num, den);
}

export function computePreferentialBracketTax(
  taxableCents: number,
  brackets: TaxBracket[],
  startingOffsetCents: number,
  roundingMode: RoundingMode,
): number {
  return roundingMode === "wholeDollar"
    ? bracketTaxWholeDollarPerSlice(taxableCents, brackets, startingOffsetCents)
    : computeBracketTax(taxableCents, brackets, startingOffsetCents);
}

const TAX_TABLE_CEILING_CENTS = 100_000_00;

export function taxTableMidpointCents(taxableCents: number): number {
  const dollars = Math.floor(taxableCents / 100);
  if (dollars < 5) return 0;
  if (dollars < 25) return (5 + Math.floor((dollars - 5) / 10) * 10 + 5) * 100;
  const width = dollars < 3_000 ? 25 : 50;
  return (Math.floor(dollars / width) * width + width / 2) * 100;
}

export function federalTaxTableMidpointCents(taxableCents: number, roundingMode: RoundingMode): number | undefined {
  return roundingMode === "wholeDollar" && taxableCents < TAX_TABLE_CEILING_CENTS ? taxTableMidpointCents(taxableCents) : undefined;
}

export function ordinaryIncomeTax(taxableCents: number, brackets: TaxBracket[], roundingMode: RoundingMode): number {
  if (roundingMode === "cents") return computeBracketTax(taxableCents, brackets);
  const base = taxableCents < TAX_TABLE_CEILING_CENTS ? taxTableMidpointCents(taxableCents) : taxableCents;
  const { num, den } = bracketTaxRational(base, brackets, 0);
  return roundRationalToWholeDollarsCents(num, den);
}

export function calculateQdcgTax(
  taxableIncomeCents: number,
  netCapitalGainCents: number,
  params: { federal: Pick<ReturnTaxParams["federal"], "ordinaryBrackets" | "ltcgBrackets"> },
  roundingMode: RoundingMode,
): { ordinaryTaxCents: number; preferentialTaxCents: number; incomeTaxCents: number } {
  const totalPreferentialIncomeCents = Math.min(taxableIncomeCents, netCapitalGainCents);
  const ordinaryTaxableIncomeCents = Math.max(0, taxableIncomeCents - totalPreferentialIncomeCents);

  const regularTaxCents = ordinaryIncomeTax(taxableIncomeCents, params.federal.ordinaryBrackets, roundingMode);
  if (totalPreferentialIncomeCents <= 0) {
    return { ordinaryTaxCents: regularTaxCents, preferentialTaxCents: 0, incomeTaxCents: regularTaxCents };
  }

  const ordinaryPartTaxCents = ordinaryIncomeTax(ordinaryTaxableIncomeCents, params.federal.ordinaryBrackets, roundingMode);
  const preferentialPartTaxCents =
    roundingMode === "wholeDollar"
      ? bracketTaxWholeDollarPerSlice(totalPreferentialIncomeCents, params.federal.ltcgBrackets, ordinaryTaxableIncomeCents)
      : computeBracketTax(totalPreferentialIncomeCents, params.federal.ltcgBrackets, ordinaryTaxableIncomeCents);
  const qdcgTaxCents = ordinaryPartTaxCents + preferentialPartTaxCents;

  if (regularTaxCents < qdcgTaxCents) {
    return { ordinaryTaxCents: regularTaxCents, preferentialTaxCents: 0, incomeTaxCents: regularTaxCents };
  }
  return { ordinaryTaxCents: ordinaryPartTaxCents, preferentialTaxCents: preferentialPartTaxCents, incomeTaxCents: qdcgTaxCents };
}

function roundSliceRate(sliceCents: number, rateNum: bigint, rateDen: bigint, roundingMode: RoundingMode): number {
  const num = BigInt(sliceCents) * rateNum;
  return roundingMode === "wholeDollar" ? roundRationalToWholeDollarsCents(num, rateDen) : roundRationalHalfUpToCents(num, rateDen);
}

export function calculateScheduleDTaxWorksheet(
  taxableIncomeCents: number,
  netCapitalGainCents: number,
  unrecapturedSection1250GainCents: number,
  params: { federal: Pick<ReturnTaxParams["federal"], "ordinaryBrackets" | "ltcgBrackets"> },
  roundingMode: RoundingMode,
  rate28GainCents = 0,
  scheduleDLine10Cents = netCapitalGainCents,
): { ordinaryTaxCents: number; preferentialTaxCents: number; incomeTaxCents: number } {
  if (unrecapturedSection1250GainCents <= 0 && rate28GainCents <= 0) {
    return calculateQdcgTax(taxableIncomeCents, netCapitalGainCents, params, roundingMode);
  }
  const regularTaxCents = ordinaryIncomeTax(taxableIncomeCents, params.federal.ordinaryBrackets, roundingMode);
  const totalNetCapGainCents = Math.min(taxableIncomeCents, netCapitalGainCents);
  if (totalNetCapGainCents <= 0) {
    return { ordinaryTaxCents: regularTaxCents, preferentialTaxCents: 0, incomeTaxCents: regularTaxCents };
  }
  const rateGainCapCents = Math.min(netCapitalGainCents, Math.max(0, scheduleDLine10Cents));
  const s1250Cents = Math.min(rateGainCapCents, Math.max(0, unrecapturedSection1250GainCents));
  const rate28Cents = Math.min(rateGainCapCents - s1250Cents, Math.max(0, rate28GainCents));
  const adjustedNetCapGainCents = netCapitalGainCents - s1250Cents - rate28Cents;
  const zeroFifteenTwentyCents = Math.min(taxableIncomeCents, adjustedNetCapGainCents);
  const ordinaryTaxableIncomeCents = Math.max(0, taxableIncomeCents - netCapitalGainCents);
  const ceiling24Cents = params.federal.ordinaryBrackets[3]?.upToCents ?? 0;
  const taxableMinusLtcgCents = taxableIncomeCents - zeroFifteenTwentyCents;
  const ordinaryRateBaseCents = Math.max(ordinaryTaxableIncomeCents, Math.min(ceiling24Cents, taxableMinusLtcgCents));
  const ordinaryPartTaxCents = ordinaryIncomeTax(ordinaryRateBaseCents, params.federal.ordinaryBrackets, roundingMode);
  const ltcgTaxCents = computePreferentialBracketTax(
    zeroFifteenTwentyCents,
    params.federal.ltcgBrackets,
    ordinaryRateBaseCents,
    roundingMode,
  );
  const absorbedNonLtcgCents = netCapitalGainCents + ordinaryRateBaseCents - taxableIncomeCents;
  const s1250TaxableAt25Cents = Math.max(0, s1250Cents - absorbedNonLtcgCents);
  const rate28TaxableAt28Cents = taxableIncomeCents - ordinaryRateBaseCents - zeroFifteenTwentyCents - s1250TaxableAt25Cents;
  const s1250TaxCents = roundSliceRate(s1250TaxableAt25Cents, 1n, 4n, roundingMode);
  const rate28TaxCents = roundSliceRate(rate28TaxableAt28Cents, 7n, 25n, roundingMode);
  const preferentialPartTaxCents = ltcgTaxCents + s1250TaxCents + rate28TaxCents;
  const worksheetTaxCents = ordinaryPartTaxCents + preferentialPartTaxCents;
  if (regularTaxCents < worksheetTaxCents) {
    return { ordinaryTaxCents: regularTaxCents, preferentialTaxCents: 0, incomeTaxCents: regularTaxCents };
  }
  return { ordinaryTaxCents: ordinaryPartTaxCents, preferentialTaxCents: preferentialPartTaxCents, incomeTaxCents: worksheetTaxCents };
}

interface RegularForm1116RateGroups {
  worldwideNetCapitalGainCents: number;
  worldwide25Cents: number;
  worldwide28Cents: number;
}

export function resolveRegularForm1116RateGroups(
  line18Cents: number,
  netCapitalGainCents: number,
  unrecapturedSection1250GainCents: number,
  rate28GainCents: number,
  scheduleDLine10Cents: number,
  ceiling24Cents: number,
): RegularForm1116RateGroups {
  const ncg = Math.max(0, netCapitalGainCents);
  if (ncg <= 0) {
    return { worldwideNetCapitalGainCents: 0, worldwide25Cents: 0, worldwide28Cents: 0 };
  }
  if (unrecapturedSection1250GainCents <= 0 && rate28GainCents <= 0) {
    return { worldwideNetCapitalGainCents: ncg, worldwide25Cents: 0, worldwide28Cents: 0 };
  }
  const taxable = Math.max(0, line18Cents);
  const rateGainCapCents = Math.min(ncg, Math.max(0, scheduleDLine10Cents));
  const s1250Cents = Math.min(rateGainCapCents, Math.max(0, unrecapturedSection1250GainCents));
  const rate28Cents = Math.min(sumSafeCents([rateGainCapCents, -s1250Cents]), Math.max(0, rate28GainCents));
  const adjustedNetCapGainCents = sumSafeCents([ncg, -s1250Cents, -rate28Cents]);
  const zeroFifteenTwentyCents = Math.min(taxable, adjustedNetCapGainCents);
  const ordinaryTaxableIncomeCents = Math.max(0, sumSafeCents([taxable, -ncg]));
  const taxableMinusLtcgCents = sumSafeCents([taxable, -zeroFifteenTwentyCents]);
  const ordinaryRateBaseCents = Math.max(ordinaryTaxableIncomeCents, Math.min(ceiling24Cents, taxableMinusLtcgCents));
  const absorbedNonLtcgCents = sumSafeCents([ncg, ordinaryRateBaseCents, -taxable]);
  const worldwide25Cents = Math.max(0, sumSafeCents([s1250Cents, -absorbedNonLtcgCents]));
  const worldwide28Cents = Math.max(0, sumSafeCents([taxable, -ordinaryRateBaseCents, -zeroFifteenTwentyCents, -worldwide25Cents]));
  return { worldwideNetCapitalGainCents: zeroFifteenTwentyCents, worldwide25Cents, worldwide28Cents };
}
