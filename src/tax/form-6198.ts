import type { EngineWarning } from "./core/engine-warning.js";
import { sumSafeCents } from "./core/money.js";
import type { AtRiskActivityInput } from "./core/schemas-pass-through.js";
import { zip } from "./core/zip.js";
import { proRataShares } from "./form-7203.js";

type AtRiskLossItem = "ordinary" | "disposition" | "otherDeductions";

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
  carryoverOutCents: number;
  nextBeginningAtRiskCents: number;
  lossesAllowedToDateCents: number;
  recaptureToDateCents: number;
  warnings: EngineWarning[];
}

function lossItems(input: AtRiskActivityInput): [AtRiskLossItem, number][] {
  return [
    ["ordinary", Math.max(0, -input.ordinaryIncomeCents)],
    ["disposition", Math.max(0, -input.dispositionGainLossCents)],
    ["otherDeductions", sumSafeCents([input.otherDeductionsCents, input.priorYearNondeductibleCents])],
  ];
}

function recaptureFor(atRisk: number, priorAllowed: number, priorRecapture: number): number {
  return Math.min(Math.max(0, -atRisk), Math.max(0, sumSafeCents([priorAllowed, -priorRecapture])));
}

export function calculateForm6198(input: AtRiskActivityInput): Form6198Result {
  const line4 = -sumSafeCents([input.otherDeductionsCents, input.priorYearNondeductibleCents]);
  const line5 = sumSafeCents([input.ordinaryIncomeCents, input.dispositionGainLossCents, input.otherIncomeCents, line4]);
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
  const pairs = lossItems(input);
  const used = proRataShares(
    sumSafeCents([income, line21]),
    pairs.map(([, amount]) => amount),
  );
  const items = zip(pairs, used).map(([[item, amountCents], usedCents]) => ({
    item,
    amountCents,
    usedCents,
    carryoverOutCents: sumSafeCents([amountCents, -usedCents]),
  }));
  const carryoverOutCents = sumSafeCents([...items.map((row) => row.carryoverOutCents), recaptureCents]);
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
    line2DispositionCents: input.dispositionGainLossCents,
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
    carryoverOutCents,
    nextBeginningAtRiskCents: Math.max(0, sumSafeCents([line10a, -line21, recaptureCents])),
    lossesAllowedToDateCents: sumSafeCents([input.priorLossesAllowedCents, line21]),
    recaptureToDateCents: sumSafeCents([input.priorRecaptureCents, recaptureCents]),
    warnings,
  };
}
