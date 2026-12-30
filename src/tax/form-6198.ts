import type { EngineWarning } from "./core/engine-warning.js";
import { sumSafeCents } from "./core/money.js";
import type { AtRiskActivityInput, AtRiskTierTotals } from "./core/schemas-pass-through.js";
import { proRataShares } from "./form-7203.js";

type AtRiskLossItem = "capital" | "section1231" | "ordinary" | "taxPreference";

interface AtRiskLossRow {
  item: AtRiskLossItem;
  amountCents: number;
  usedCents: number;
  carryoverOutCents: number;
}

export interface Form6198Result {
  id: string;
  activityName: string;
  line1OrdinaryCents: number;
  line2DispositionCents: number;
  line3OtherIncomeCents: number;
  line4OtherDeductionsCents: number;
  line5ProfitLossCents: number;
  line8BeforeDecreasesCents: number;
  line10aAtRiskCents: number;
  line10bAtRiskCents: number;
  line20AtRiskCents: number;
  line21DeductibleLossCents: number;
  recaptureCents: number;
  items: AtRiskLossRow[];
  currentUsedByTier: AtRiskTierTotals;
  priorUsedByTier: AtRiskTierTotals;
  carryoverOutByTier: AtRiskTierTotals;
  carryoverOutCents: number;
  nextBeginningAtRiskCents: number;
  lossesAllowedToDateCents: number;
  recaptureToDateCents: number;
  warnings: EngineWarning[];
}

function resolvePriorCarryovers(input: AtRiskActivityInput): AtRiskTierTotals {
  const b = input.priorYearCarryovers;
  const capitalCents = b?.capitalCents ?? 0;
  const section1231Cents = b?.section1231Cents ?? 0;
  const ordinaryBase = b?.ordinaryCents ?? 0;
  const taxPreferenceCents = b?.taxPreferenceCents ?? 0;
  const breakdownTotal = sumSafeCents([capitalCents, section1231Cents, ordinaryBase, taxPreferenceCents]);
  const legacyRemainder = Math.max(0, sumSafeCents([input.priorYearNondeductibleCents, -breakdownTotal]));
  return { capitalCents, section1231Cents, ordinaryCents: sumSafeCents([ordinaryBase, legacyRemainder]), taxPreferenceCents };
}

function allocateTier(remaining: number, weights: readonly number[]): { used: number[]; nextRemaining: number } {
  const tierTotal = sumSafeCents(weights);
  const tierAllowed = Math.min(remaining, tierTotal);
  const used = proRataShares(tierAllowed, weights);
  return { used, nextRemaining: sumSafeCents([remaining, -tierAllowed]) };
}

function recaptureFor(atRisk: number, priorAllowed: number, priorRecapture: number): number {
  return Math.min(Math.max(0, -atRisk), Math.max(0, sumSafeCents([priorAllowed, -priorRecapture])));
}

function tierRow(item: AtRiskLossItem, amountCents: number, usedCents: number): AtRiskLossRow {
  return { item, amountCents, usedCents, carryoverOutCents: sumSafeCents([amountCents, -usedCents]) };
}

export function calculateForm6198(input: AtRiskActivityInput): Form6198Result {
  const section1231Loss = input.section1231LossCents;
  const taxPrefLoss = input.taxPreferenceDeductionsCents;
  const prior = resolvePriorCarryovers(input);
  const priorTotal = sumSafeCents([prior.capitalCents, prior.section1231Cents, prior.ordinaryCents, prior.taxPreferenceCents]);
  const line2 = sumSafeCents([input.dispositionGainLossCents, -section1231Loss]);
  const line4 = -sumSafeCents([input.otherDeductionsCents, taxPrefLoss, priorTotal]);
  const line5 = sumSafeCents([input.ordinaryIncomeCents, line2, input.otherIncomeCents, line4]);
  const line8 = sumSafeCents([input.beginningAtRiskCents, input.increasesCents]);
  const line10a = sumSafeCents([line8, -input.decreasesCents]);
  const line10b = Math.max(0, line10a);
  const loss = Math.max(0, -line5);
  const line21 = Math.min(loss, line10b);
  const recaptureCents = recaptureFor(line10a, input.priorLossesAllowedCents, input.priorRecaptureCents);
  const income = sumSafeCents([
    Math.max(0, input.ordinaryIncomeCents),
    Math.max(0, input.dispositionGainLossCents),
    input.otherIncomeCents,
  ]);
  const capCurrent = Math.max(0, -input.dispositionGainLossCents);
  const ordCurrent = Math.max(0, -input.ordinaryIncomeCents);
  const budget0 = sumSafeCents([income, line21]);
  const t1 = allocateTier(budget0, [capCurrent, prior.capitalCents]);
  const t2 = allocateTier(t1.nextRemaining, [section1231Loss, prior.section1231Cents]);
  const t3 = allocateTier(t2.nextRemaining, [ordCurrent, input.otherDeductionsCents, prior.ordinaryCents]);
  const t4 = allocateTier(t3.nextRemaining, [taxPrefLoss, prior.taxPreferenceCents]);
  const row1 = tierRow("capital", sumSafeCents([capCurrent, prior.capitalCents]), sumSafeCents(t1.used));
  const row2 = tierRow("section1231", sumSafeCents([section1231Loss, prior.section1231Cents]), sumSafeCents(t2.used));
  const row3 = tierRow("ordinary", sumSafeCents([ordCurrent, input.otherDeductionsCents, prior.ordinaryCents]), sumSafeCents(t3.used));
  const row4 = tierRow("taxPreference", sumSafeCents([taxPrefLoss, prior.taxPreferenceCents]), sumSafeCents(t4.used));
  const items: AtRiskLossRow[] = [row1, row2, row3, row4];
  const currentUsedByTier: AtRiskTierTotals = {
    capitalCents: sumSafeCents(t1.used.slice(0, 1)),
    section1231Cents: sumSafeCents(t2.used.slice(0, 1)),
    ordinaryCents: sumSafeCents(t3.used.slice(0, 2)),
    taxPreferenceCents: sumSafeCents(t4.used.slice(0, 1)),
  };
  const priorUsedByTier: AtRiskTierTotals = {
    capitalCents: sumSafeCents(t1.used.slice(1)),
    section1231Cents: sumSafeCents(t2.used.slice(1)),
    ordinaryCents: sumSafeCents(t3.used.slice(2)),
    taxPreferenceCents: sumSafeCents(t4.used.slice(1)),
  };
  const carryoverOutByTier: AtRiskTierTotals = {
    capitalCents: row1.carryoverOutCents,
    section1231Cents: row2.carryoverOutCents,
    ordinaryCents: sumSafeCents([row3.carryoverOutCents, recaptureCents]),
    taxPreferenceCents: row4.carryoverOutCents,
  };
  const carryoverOutCents = sumSafeCents([
    carryoverOutByTier.capitalCents,
    carryoverOutByTier.section1231Cents,
    carryoverOutByTier.ordinaryCents,
    carryoverOutByTier.taxPreferenceCents,
  ]);
  const warnings: EngineWarning[] = [];
  if (recaptureCents > 0)
    warnings.push({
      code: "FORM_6198_RECAPTURE",
      message: `${input.activityName}: the amount at risk fell below zero, so losses deducted in earlier years are recaptured as income from the activity (IRC 465(e)).`,
    });
  return {
    id: input.id,
    activityName: input.activityName,
    line1OrdinaryCents: input.ordinaryIncomeCents,
    line2DispositionCents: line2,
    line3OtherIncomeCents: input.otherIncomeCents,
    line4OtherDeductionsCents: line4,
    line5ProfitLossCents: line5,
    line8BeforeDecreasesCents: line8,
    line10aAtRiskCents: line10a,
    line10bAtRiskCents: line10b,
    line20AtRiskCents: line10b,
    line21DeductibleLossCents: line21,
    recaptureCents,
    items,
    currentUsedByTier,
    priorUsedByTier,
    carryoverOutByTier,
    carryoverOutCents,
    nextBeginningAtRiskCents: Math.max(0, sumSafeCents([line10a, -line21, recaptureCents])),
    lossesAllowedToDateCents: sumSafeCents([input.priorLossesAllowedCents, line21]),
    recaptureToDateCents: sumSafeCents([input.priorRecaptureCents, recaptureCents]),
    warnings,
  };
}
