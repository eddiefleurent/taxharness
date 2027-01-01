import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { medicareTaxWithheldForW2, medicareWagesForW2, type W2 } from "./core/schemas-info-returns.js";

interface AdditionalMedicareResult {
  medicareWagesCents: number;
  rrtaCompensationCents: number;
  wageTaxCents: number;
  selfEmploymentTaxCents: number;
  rrtaTaxCents: number;
  additionalMedicareTaxCents: number;
  ficaAdditionalMedicareWithheldCents: number;
  additionalMedicareWithheldCents: number;
}

export function calculateAdditionalMedicare(
  w2s: readonly W2[],
  seNetEarningsCents: number,
  params: ReturnTaxParams,
  { line, applyRate, applyRationalRate }: LineMath,
): AdditionalMedicareResult {
  const medicareWagesCents = line(sumSafeCents(w2s.map(medicareWagesForW2)));
  const rrtaCompensationCents = line(sumSafeCents(w2s.map((w) => w.rrtaCompensationCents ?? 0)));
  const medicareTaxWithheldCents = line(sumSafeCents(w2s.map(medicareTaxWithheldForW2)));
  const ficaAdditionalMedicareWithheldCents =
    medicareTaxWithheldCents > 0 ? Math.max(0, medicareTaxWithheldCents - applyRationalRate(medicareWagesCents, 145n, 10000n)) : 0;
  const rrtaAdditionalMedicareWithheldCents = line(sumSafeCents(w2s.map((w) => w.rrtaAdditionalMedicareWithheldCents ?? 0)));
  const additionalMedicareWithheldCents = sumSafeCents([ficaAdditionalMedicareWithheldCents, rrtaAdditionalMedicareWithheldCents]);
  const thresholdCents = params.federal.additionalMedicareThresholdCents;
  const rate = params.federal.additionalMedicareRate;
  const wageTaxCents = applyRate(Math.max(0, sumSafeCents([medicareWagesCents, -thresholdCents])), rate);
  const remainingThresholdCents = Math.max(0, sumSafeCents([thresholdCents, -medicareWagesCents]));
  const selfEmploymentTaxCents = applyRate(Math.max(0, sumSafeCents([seNetEarningsCents, -remainingThresholdCents])), rate);
  const rrtaTaxCents = applyRate(Math.max(0, sumSafeCents([rrtaCompensationCents, -thresholdCents])), rate);
  return {
    medicareWagesCents,
    rrtaCompensationCents,
    wageTaxCents,
    selfEmploymentTaxCents,
    rrtaTaxCents,
    additionalMedicareTaxCents: sumSafeCents([wageTaxCents, selfEmploymentTaxCents, rrtaTaxCents]),
    ficaAdditionalMedicareWithheldCents,
    additionalMedicareWithheldCents,
  };
}
