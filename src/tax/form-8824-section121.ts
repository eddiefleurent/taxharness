import { sumSafeCents } from "./core/money.js";

interface RevProc200514Input {
  realizedGainOrLossCents: number;
  netBootReceivedCents: number;
  isRealProperty: boolean;
  requestedRecaptureCents: number;
  totalUnrecaptured1250Cents: number;
  applicableSection121CapCents: number;
  relinquishedBasisCents: number;
  bootPaidCents: number;
  liabilitiesAssumedCents: number;
  exchangeExpensesCents: number;
  cashBootReceivedCents: number;
  liabilitiesRelievedCents: number;
}

interface RevProc200514Result {
  section121ExcludedGainCents: number;
  recognizedGainCents: number;
  deferredGainCents: number;
  newBasisCents: number;
}

export function applyRevProc200514Coordination(input: RevProc200514Input): RevProc200514Result {
  const realizedGainCents = Math.max(0, input.realizedGainOrLossCents);
  const nonExcludableDepreciationGainCents = Math.min(
    realizedGainCents,
    sumSafeCents([input.requestedRecaptureCents, input.totalUnrecaptured1250Cents]),
  );
  const nonDepreciationGainCents = Math.max(0, sumSafeCents([realizedGainCents, -nonExcludableDepreciationGainCents]));
  const section121ExcludedGainCents = Math.min(nonDepreciationGainCents, Math.max(0, input.applicableSection121CapCents));
  const remainingGainAfter121Cents = Math.max(0, sumSafeCents([realizedGainCents, -section121ExcludedGainCents]));
  const taxableBootAbove121Cents = Math.max(0, sumSafeCents([input.netBootReceivedCents, -section121ExcludedGainCents]));
  const recognizedGainCents = input.isRealProperty
    ? Math.min(remainingGainAfter121Cents, taxableBootAbove121Cents)
    : remainingGainAfter121Cents;
  const deferredGainCents = Math.max(0, sumSafeCents([remainingGainAfter121Cents, -recognizedGainCents]));
  const newBasisCents = sumSafeCents([
    input.relinquishedBasisCents,
    input.bootPaidCents,
    input.liabilitiesAssumedCents,
    input.exchangeExpensesCents,
    recognizedGainCents,
    section121ExcludedGainCents,
    -input.cashBootReceivedCents,
    -input.liabilitiesRelievedCents,
  ]);
  return { section121ExcludedGainCents, recognizedGainCents, deferredGainCents, newBasisCents };
}
