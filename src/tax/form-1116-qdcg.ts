import { sumSafeCents } from "./core/money.js";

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
