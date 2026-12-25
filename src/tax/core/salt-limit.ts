import type { LineMath } from "./line-math.js";
import { rateToRational, sumSafeCents } from "./money.js";
import type { ReturnTaxParams } from "./params.js";
import type { ScheduleAInput } from "./schemas.js";
import { linearPhaseoutCents, taperRoundingFor } from "./tapers.js";

export function saltMagiCents(
  input: ScheduleAInput,
  agiCents: number,
  { line }: LineMath,
  section911AddBackCents?: number,
  territoryAddBackCents?: number,
): number {
  const section911Cents =
    section911AddBackCents !== undefined
      ? section911AddBackCents
      : sumSafeCents([
          line(input.foreignEarnedIncomeExclusionCents ?? 0),
          line(input.foreignHousingExclusionCents ?? 0),
          line(input.foreignHousingDeductionCents ?? 0),
        ]);
  const territoryCents = territoryAddBackCents !== undefined ? territoryAddBackCents : line(input.possessionIncomeExclusionCents ?? 0);
  return sumSafeCents([agiCents, section911Cents, territoryCents]);
}

export function saltLimitForMagiCents(magiCents: number, params: ReturnTaxParams, math: LineMath): number {
  const { capCents, phaseDown } = params.federal.salt[params.filingStatus];
  if (!phaseDown) return capCents;
  const worksheet = params.federal.salt.single;
  const { num: rateNum, den: rateDen } = rateToRational(phaseDown.rate);
  const line9Cents = linearPhaseoutCents({
    maxCents: worksheet.capCents,
    floorCents: worksheet.floorCents,
    incomeCents: magiCents,
    startCents: phaseDown.thresholdCents,
    rateNum,
    rateDen,
    rounding: taperRoundingFor(math),
  });
  return phaseDown.separateReturnHalf ? math.roundRational(BigInt(line9Cents), 2n) : line9Cents;
}
