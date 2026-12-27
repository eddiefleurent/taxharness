import { d } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { ScheduleAInputSchema, type TaxReturnInput } from "../core/schemas.js";
import type { StateFederalContext } from "./types.js";

const EVENT_FLOOR_CENTS = d(100);
const FEDERAL_QUALIFIED_LOSS_FLOOR_CENTS = d(500);

interface PersonalLossesAboveEventFloor {
  declaredCents: number;
  undeclaredCents: number;
  theftCents: number;
  gainsCents: number;
}

export function personalLossesAboveEventFloor(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
): PersonalLossesAboveEventFloor {
  const { form4684 } = federal;
  if (!form4684 || (form4684.sectionAEvents.length === 0 && form4684.sectionBEvents.length === 0)) {
    const netLossCents = math.line(input.qualifiedDisasterLossCents ?? 0);
    const declaredCents = netLossCents > 0 ? sumSafeCents([netLossCents, FEDERAL_QUALIFIED_LOSS_FLOOR_CENTS, -EVENT_FLOOR_CENTS]) : 0;
    return { declaredCents, undeclaredCents: 0, theftCents: 0, gainsCents: 0 };
  }
  const aboveFloorCents = (lossesCents: number[]) =>
    sumSafeCents(lossesCents.map((lossCents) => Math.max(0, sumSafeCents([lossCents, -EVENT_FLOOR_CENTS]))));
  const eventLossesCents = (federallyDeclared: boolean) =>
    form4684.sectionAEvents
      .filter((event) => !event.electPriorYear165i && event.federallyDeclaredDisaster === federallyDeclared)
      .map((event) => event.line10TotalLossCents);
  const thefts = form4684.sectionBEvents.filter((event) => !event.profitMotivated);
  return {
    declaredCents: aboveFloorCents(eventLossesCents(true)),
    undeclaredCents: aboveFloorCents(eventLossesCents(false)),
    theftCents: aboveFloorCents(thefts.map((event) => sumSafeCents([event.line26SmallerOrBasisCents, -event.line21InsuranceCents]))),
    gainsCents: form4684.line13TotalPersonalGainsCents,
  };
}

interface Pre2018CasualtyLosses {
  personalCents: number;
  incomeProducingCents: number;
  totalCents: number;
}

export function pre2018CasualtyLosses(
  input: TaxReturnInput,
  federal: StateFederalContext,
  agiCents: number,
  math: LineMath,
): Pre2018CasualtyLosses {
  const { declaredCents, undeclaredCents, theftCents, gainsCents } = personalLossesAboveEventFloor(input, federal, math);
  const agiFloorCents = math.applyRationalRate(Math.max(0, agiCents), 1n, 10n);
  const personalCents = Math.max(0, sumSafeCents([declaredCents, undeclaredCents, theftCents, -gainsCents, -agiFloorCents]));
  const incomeProducingCents = federal.form4684?.sectionBScheduleALine16LossCents ?? 0;
  return { personalCents, incomeProducingCents, totalCents: sumSafeCents([personalCents, incomeProducingCents]) };
}

export function withScheduleAForLosses(input: TaxReturnInput, lossCents: number): TaxReturnInput {
  return input.scheduleA || lossCents <= 0 ? input : { ...input, scheduleA: ScheduleAInputSchema.parse({}) };
}
