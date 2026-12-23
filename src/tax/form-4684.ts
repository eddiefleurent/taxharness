import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { Form4684Input, Form4684SectionAEventInput, Form4684SectionBEventInput } from "./core/schemas-individual-breaks.js";
import type { EngineWarning } from "./guards.js";
import { inferHoldingPeriod } from "./holding-period.js";

const PERSONAL_EVENT_FLOOR_CENTS = 10_000;
const QUALIFIED_DISASTER_EVENT_FLOOR_CENTS = 50_000;

interface Form4684SectionAPropertyResult {
  description?: string;
  dateAcquired?: string;
  line2BasisCents: number;
  line3InsuranceCents: number;
  line4GainCents: number;
  line5FmvBeforeCents: number;
  line6FmvAfterCents: number;
  line7FmvDeclineCents: number;
  line8SmallerOfBasisOrDeclineCents: number;
  line9LossCents: number;
}

interface Form4684SectionAEventResult {
  description?: string;
  disasterDate?: string;
  femaDisasterCode?: string;
  federallyDeclaredDisaster: boolean;
  stateDeclaredDisaster: boolean;
  isQualifiedDisasterLoss: boolean;
  electPriorYear165i: boolean;
  election165iDeadlineYear?: number;
  excludedIrc139ReliefCents: number;
  properties: Form4684SectionAPropertyResult[];
  line10TotalLossCents: number;
  line11EventFloorCents: number;
  line12NetEventLossCents: number;
  totalEventGainCents: number;
}

interface Form4684SectionBEventResult {
  description?: string;
  dateAcquired?: string;
  discoveryYear?: number;
  holdingPeriod: "short" | "long";
  propertyCategory: "income_producing" | "business";
  profitMotivated: boolean;
  line20BasisCents: number;
  line21InsuranceCents: number;
  line22GainCents: number;
  line23FmvBeforeCents: number;
  line24FmvAfterCents: number;
  line25FmvDeclineCents: number;
  line26SmallerOrBasisCents: number;
  line27LossCents: number;
}

export interface Form4684Result {
  sectionAEvents: Form4684SectionAEventResult[];
  sectionBEvents: Form4684SectionBEventResult[];
  excludedIrc139DisasterReliefCents: number;
  line13TotalPersonalGainsCents: number;
  line14TotalPersonalLossesCents: number;
  line15NetPersonalGainCents: number;
  line15ShortTermPersonalGainCents: number;
  line15LongTermPersonalGainCents: number;
  netQualifiedDisasterLossCents: number;
  line16RemainingPersonalLossCents: number;
  line17AgiFloorCents: number;
  scheduleALine15CasualtyLossCents: number;
  sectionBShortTermIncomeProducingLossCents: number;
  sectionBLongTermIncomeProducingLossCents: number;
  sectionBShortTermBusinessLossCents: number;
  sectionBLongTermBusinessLossCents: number;
  sectionBShortTermGainsCents: number;
  sectionBLongTermGainsCents: number;
  sectionBTotalGainsCents: number;
  sectionBLine31NetShortTermCents: number;
  sectionBLine36LongTermGainsCents: number;
  sectionBLine37LongTermLossesCents: number;
  sectionBLine38aNetLongTermBusinessCents: number;
  sectionBLine38bLongTermScheduleALine16Cents: number;
  sectionBLine39LongTermNetGainCents: number;
  sectionBScheduleALine16LossCents: number;
  totalScheduleALine16LossCents: number;
  hasPriorYear165iElection: boolean;
}

export interface Form4684GainOffsets {
  sectionACents: number;
  sectionBShortTermCents: number;
  sectionBLongTermCents: number;
}

interface Form4684Evaluation {
  result: Form4684Result;
  warnings: EngineWarning[];
}

function evaluateSectionAEvent(
  event: Form4684SectionAEventInput,
  taxYear: number,
  math: LineMath,
  warnings: EngineWarning[],
): Form4684SectionAEventResult {
  const { line } = math;
  const eventIrc139Cents = line(event.irc139ReliefCents);
  let remainingIrc139OffsetCents = event.insuranceIncludesIrc139Relief ? eventIrc139Cents : 0;

  if (event.insuranceIncludesIrc139Relief && eventIrc139Cents > 0) {
    warnings.push({
      code: "IRC_139_RELIEF_EXCLUDED_FROM_INSURANCE",
      message: `Excluded ${formatUsd(eventIrc139Cents)} of IRC section 139 qualified disaster relief from Form 4684 insurance reimbursement to prevent double-counting.`,
    });
  }

  const properties: Form4684SectionAPropertyResult[] = event.properties.map((prop) => {
    const line2BasisCents = line(prop.costOrAdjustedBasisCents);
    const rawInsuranceCents = line(prop.insuranceOrReimbursementCents);
    const offsetCents = Math.min(rawInsuranceCents, remainingIrc139OffsetCents);
    remainingIrc139OffsetCents = sumSafeCents([remainingIrc139OffsetCents, -offsetCents]);
    const line3InsuranceCents = sumSafeCents([rawInsuranceCents, -offsetCents]);
    const line4GainCents = Math.max(0, sumSafeCents([line3InsuranceCents, -line2BasisCents]));
    const line5FmvBeforeCents = line4GainCents > 0 ? 0 : line(prop.fmvBeforeCents);
    const line6FmvAfterCents = line4GainCents > 0 ? 0 : line(prop.fmvAfterCents);
    const line7FmvDeclineCents = line4GainCents > 0 ? 0 : Math.max(0, sumSafeCents([line5FmvBeforeCents, -line6FmvAfterCents]));
    const line8SmallerOfBasisOrDeclineCents = line4GainCents > 0 ? 0 : Math.min(line2BasisCents, line7FmvDeclineCents);
    const line9LossCents = line4GainCents > 0 ? 0 : Math.max(0, sumSafeCents([line8SmallerOfBasisOrDeclineCents, -line3InsuranceCents]));
    return {
      ...(prop.description !== undefined && { description: prop.description }),
      ...(prop.dateAcquired !== undefined && { dateAcquired: prop.dateAcquired }),
      line2BasisCents,
      line3InsuranceCents,
      line4GainCents,
      line5FmvBeforeCents,
      line6FmvAfterCents,
      line7FmvDeclineCents,
      line8SmallerOfBasisOrDeclineCents,
      line9LossCents,
    };
  });

  const line10TotalLossCents = sumSafeCents(properties.map((p) => p.line9LossCents));
  const totalEventGainCents = sumSafeCents(properties.map((p) => p.line4GainCents));
  const isQualifiedDisasterLoss = event.federallyDeclaredDisaster && event.isQualifiedDisasterLoss;
  const line11EventFloorCents =
    line10TotalLossCents > 0 ? (isQualifiedDisasterLoss ? QUALIFIED_DISASTER_EVENT_FLOOR_CENTS : PERSONAL_EVENT_FLOOR_CENTS) : 0;
  const line12NetEventLossCents = Math.max(0, sumSafeCents([line10TotalLossCents, -line11EventFloorCents]));
  const electPriorYear165i = event.federallyDeclaredDisaster && event.electPriorYear165i;
  const election165iDeadlineYear = electPriorYear165i ? taxYear + 1 : undefined;
  const disasterEligible = event.federallyDeclaredDisaster || (taxYear >= 2026 && event.stateDeclaredDisaster);
  if (electPriorYear165i) {
    warnings.push({
      code: "IRC_165I_PRIOR_YEAR_ELECTION",
      message: `IRC section 165(i) prior-year disaster election recorded for ${taxYear - 1} (election due by October 15, ${taxYear + 1}); this disaster loss is excluded from current-year Form 4684 deductions.`,
    });
  }
  if (!disasterEligible && line12NetEventLossCents > 0) {
    warnings.push({
      code: "FORM_4684_NON_FEDERALLY_DECLARED_LIMITED",
      message:
        "Personal casualty losses outside a federally declared or state-declared disaster area are deductible only to the extent of personal casualty gains under IRC section 165(h)(5).",
    });
  }
  return {
    ...(event.description !== undefined && { description: event.description }),
    ...(event.disasterDate !== undefined && { disasterDate: event.disasterDate }),
    ...(event.femaDisasterCode !== undefined && { femaDisasterCode: event.femaDisasterCode }),
    federallyDeclaredDisaster: event.federallyDeclaredDisaster,
    stateDeclaredDisaster: event.stateDeclaredDisaster,
    isQualifiedDisasterLoss,
    electPriorYear165i,
    ...(election165iDeadlineYear !== undefined && { election165iDeadlineYear }),
    excludedIrc139ReliefCents: eventIrc139Cents,
    properties,
    line10TotalLossCents,
    line11EventFloorCents,
    line12NetEventLossCents,
    totalEventGainCents,
  };
}
function evaluateSectionBEvent(event: Form4684SectionBEventInput, math: LineMath, warnings: EngineWarning[]): Form4684SectionBEventResult {
  const { line } = math;
  const line20BasisCents = line(event.costOrAdjustedBasisCents);
  const line21InsuranceCents = line(event.insuranceOrReimbursementCents);
  const line22GainCents = Math.max(0, sumSafeCents([line21InsuranceCents, -line20BasisCents]));
  const line23FmvBeforeCents = line22GainCents > 0 ? 0 : line(event.fmvBeforeCents);
  const line24FmvAfterCents = line22GainCents > 0 ? 0 : line(event.fmvAfterCents);
  const line25FmvDeclineCents = line22GainCents > 0 ? 0 : Math.max(0, sumSafeCents([line23FmvBeforeCents, -line24FmvAfterCents]));
  const line26SmallerOrBasisCents =
    line22GainCents > 0 ? 0 : event.isTotalLossOrTheft ? line20BasisCents : Math.min(line20BasisCents, line25FmvDeclineCents);
  const rawLossCents = line22GainCents > 0 ? 0 : Math.max(0, sumSafeCents([line26SmallerOrBasisCents, -line21InsuranceCents]));
  const line27LossCents = event.profitMotivated ? rawLossCents : 0;

  if (!event.profitMotivated && rawLossCents > 0) {
    warnings.push({
      code: "FORM_4684_SECTION_B_PROFIT_MOTIVE_REQUIRED",
      message:
        "Theft loss on Form 4684 Section B requires a transaction entered into for profit under IRC section 165(c)(2); non-profit-motivated theft loss was disallowed.",
    });
  }
  return {
    ...(event.description !== undefined && { description: event.description }),
    ...(event.dateAcquired !== undefined && { dateAcquired: event.dateAcquired }),
    ...(event.discoveryYear !== undefined && { discoveryYear: event.discoveryYear }),
    holdingPeriod: event.holdingPeriod,
    propertyCategory: event.propertyCategory,
    profitMotivated: event.profitMotivated,
    line20BasisCents,
    line21InsuranceCents,
    line22GainCents,
    line23FmvBeforeCents,
    line24FmvAfterCents,
    line25FmvDeclineCents,
    line26SmallerOrBasisCents,
    line27LossCents,
  };
}

export function calculateForm4684Income(
  input: Form4684Input | undefined,
  params: ReturnTaxParams,
  math: LineMath,
  offsets?: Form4684GainOffsets,
): Form4684Evaluation | undefined {
  if (!input) return undefined;
  const hasContent = input.sectionAEvents.length > 0 || input.sectionBEvents.length > 0 || input.irc139DisasterReliefCents > 0;
  if (!hasContent) return undefined;

  const warnings: EngineWarning[] = [];
  const sectionAEvents = input.sectionAEvents.map((ev) => evaluateSectionAEvent(ev, params.taxYear, math, warnings));
  const sectionBEvents = input.sectionBEvents.map((ev) => evaluateSectionBEvent(ev, math, warnings));

  const excludedIrc139DisasterReliefCents = sumSafeCents([
    math.line(input.irc139DisasterReliefCents),
    ...sectionAEvents.map((ev) => ev.excludedIrc139ReliefCents),
  ]);

  const currentYearSectionA = sectionAEvents.filter((ev) => !ev.electPriorYear165i);
  let rawShortTermPersonalGainsCents = 0;
  let rawLongTermPersonalGainsCents = 0;
  for (const ev of currentYearSectionA) {
    for (const prop of ev.properties) {
      if (prop.line4GainCents <= 0) continue;
      const term = prop.dateAcquired && ev.disasterDate ? (inferHoldingPeriod(prop.dateAcquired, ev.disasterDate) ?? "long") : "long";
      if (term === "short") {
        rawShortTermPersonalGainsCents = sumSafeCents([rawShortTermPersonalGainsCents, prop.line4GainCents]);
      } else {
        rawLongTermPersonalGainsCents = sumSafeCents([rawLongTermPersonalGainsCents, prop.line4GainCents]);
      }
    }
  }
  const rawPersonalGainsCents = sumSafeCents([rawShortTermPersonalGainsCents, rawLongTermPersonalGainsCents]);
  const line13TotalPersonalGainsCents = Math.max(0, sumSafeCents([rawPersonalGainsCents, -math.line(offsets?.sectionACents ?? 0)]));

  const qualifiedDisasterLine12Cents = sumSafeCents(
    currentYearSectionA.filter((ev) => ev.isQualifiedDisasterLoss).map((ev) => ev.line12NetEventLossCents),
  );
  const regularDisasterLine12Cents = sumSafeCents(
    currentYearSectionA
      .filter((ev) => (ev.federallyDeclaredDisaster || (params.taxYear >= 2026 && ev.stateDeclaredDisaster)) && !ev.isQualifiedDisasterLoss)
      .map((ev) => ev.line12NetEventLossCents),
  );
  const nonFederalLine12Cents = sumSafeCents(
    currentYearSectionA
      .filter((ev) => !ev.federallyDeclaredDisaster && !(params.taxYear >= 2026 && ev.stateDeclaredDisaster))
      .map((ev) => ev.line12NetEventLossCents),
  );
  const allowedNonFederalLine12Cents = Math.min(nonFederalLine12Cents, line13TotalPersonalGainsCents);
  const line14TotalPersonalLossesCents = sumSafeCents([
    qualifiedDisasterLine12Cents,
    regularDisasterLine12Cents,
    allowedNonFederalLine12Cents,
  ]);

  let line15NetPersonalGainCents = 0;
  let line15ShortTermPersonalGainCents = 0;
  let line15LongTermPersonalGainCents = 0;
  let netQualifiedDisasterLossCents = 0;
  let line16RemainingPersonalLossCents = 0;

  if (line13TotalPersonalGainsCents > line14TotalPersonalLossesCents) {
    line15NetPersonalGainCents = sumSafeCents([line13TotalPersonalGainsCents, -line14TotalPersonalLossesCents]);
    if (rawShortTermPersonalGainsCents === 0) {
      line15LongTermPersonalGainCents = line15NetPersonalGainCents;
    } else if (rawLongTermPersonalGainsCents === 0) {
      line15ShortTermPersonalGainCents = line15NetPersonalGainCents;
    } else {
      line15ShortTermPersonalGainCents = Math.min(
        line15NetPersonalGainCents,
        math.applyRationalRate(line15NetPersonalGainCents, BigInt(rawShortTermPersonalGainsCents), BigInt(rawPersonalGainsCents)),
      );
      line15LongTermPersonalGainCents = sumSafeCents([line15NetPersonalGainCents, -line15ShortTermPersonalGainCents]);
    }
  } else if (line14TotalPersonalLossesCents > line13TotalPersonalGainsCents) {
    const excessLossCents = sumSafeCents([line14TotalPersonalLossesCents, -line13TotalPersonalGainsCents]);
    netQualifiedDisasterLossCents = Math.min(excessLossCents, qualifiedDisasterLine12Cents);
    line16RemainingPersonalLossCents = Math.max(
      0,
      sumSafeCents([line14TotalPersonalLossesCents, -line13TotalPersonalGainsCents, -netQualifiedDisasterLossCents]),
    );
  }

  const sectionBShortTermIncomeProducingLossCents = sumSafeCents(
    sectionBEvents
      .filter((ev) => ev.holdingPeriod === "short" && ev.propertyCategory === "income_producing")
      .map((ev) => ev.line27LossCents),
  );
  const sectionBLongTermIncomeProducingLossCents = sumSafeCents(
    sectionBEvents
      .filter((ev) => ev.holdingPeriod === "long" && ev.propertyCategory === "income_producing")
      .map((ev) => ev.line27LossCents),
  );
  const sectionBShortTermBusinessLossCents = sumSafeCents(
    sectionBEvents.filter((ev) => ev.holdingPeriod === "short" && ev.propertyCategory === "business").map((ev) => ev.line27LossCents),
  );
  const sectionBLongTermBusinessLossCents = sumSafeCents(
    sectionBEvents.filter((ev) => ev.holdingPeriod === "long" && ev.propertyCategory === "business").map((ev) => ev.line27LossCents),
  );
  const netTermGainsCents = (term: "short" | "long", offsetCents: number) =>
    Math.max(
      0,
      sumSafeCents([...sectionBEvents.filter((ev) => ev.holdingPeriod === term).map((ev) => ev.line22GainCents), -math.line(offsetCents)]),
    );
  const sectionBShortTermGainsCents = netTermGainsCents("short", offsets?.sectionBShortTermCents ?? 0);
  const sectionBLongTermGainsCents = netTermGainsCents("long", offsets?.sectionBLongTermCents ?? 0);
  const sectionBTotalGainsCents = sumSafeCents([sectionBShortTermGainsCents, sectionBLongTermGainsCents]);
  const sectionBLine31NetShortTermCents = sumSafeCents([sectionBShortTermGainsCents, -sectionBShortTermBusinessLossCents]);
  const sectionBLine36LongTermGainsCents = sectionBLongTermGainsCents;
  const sectionBLine37LongTermLossesCents = sumSafeCents([sectionBLongTermBusinessLossCents, sectionBLongTermIncomeProducingLossCents]);
  const longTermLossesExceedGains = sectionBLine37LongTermLossesCents > sectionBLine36LongTermGainsCents;
  const sectionBLine38aNetLongTermBusinessCents = longTermLossesExceedGains
    ? sumSafeCents([sectionBLine36LongTermGainsCents, -sectionBLongTermBusinessLossCents])
    : 0;
  const sectionBLine38bLongTermScheduleALine16Cents = longTermLossesExceedGains ? sectionBLongTermIncomeProducingLossCents : 0;
  const sectionBLine39LongTermNetGainCents = longTermLossesExceedGains
    ? 0
    : sumSafeCents([sectionBLine36LongTermGainsCents, -sectionBLine37LongTermLossesCents]);
  const sectionBScheduleALine16LossCents = sumSafeCents([
    sectionBShortTermIncomeProducingLossCents,
    sectionBLine38bLongTermScheduleALine16Cents,
  ]);
  const totalScheduleALine16LossCents = sumSafeCents([netQualifiedDisasterLossCents, sectionBScheduleALine16LossCents]);

  return {
    result: {
      sectionAEvents,
      sectionBEvents,
      excludedIrc139DisasterReliefCents,
      line13TotalPersonalGainsCents,
      line14TotalPersonalLossesCents,
      line15NetPersonalGainCents,
      line15ShortTermPersonalGainCents,
      line15LongTermPersonalGainCents,
      netQualifiedDisasterLossCents,
      line16RemainingPersonalLossCents,
      line17AgiFloorCents: 0,
      scheduleALine15CasualtyLossCents: 0,
      sectionBShortTermIncomeProducingLossCents,
      sectionBLongTermIncomeProducingLossCents,
      sectionBShortTermBusinessLossCents,
      sectionBLongTermBusinessLossCents,
      sectionBShortTermGainsCents,
      sectionBLongTermGainsCents,
      sectionBTotalGainsCents,
      sectionBLine31NetShortTermCents,
      sectionBLine36LongTermGainsCents,
      sectionBLine37LongTermLossesCents,
      sectionBLine38aNetLongTermBusinessCents,
      sectionBLine38bLongTermScheduleALine16Cents,
      sectionBLine39LongTermNetGainCents,
      sectionBScheduleALine16LossCents,
      totalScheduleALine16LossCents,
      hasPriorYear165iElection: sectionAEvents.some((ev) => ev.electPriorYear165i),
    },
    warnings,
  };
}

export function finalizeForm4684Deductions(preAgi: Form4684Result, agiCents: number, math: LineMath): Form4684Result {
  const { line16RemainingPersonalLossCents } = preAgi;
  if (line16RemainingPersonalLossCents <= 0) {
    return { ...preAgi, line17AgiFloorCents: 0, scheduleALine15CasualtyLossCents: 0 };
  }
  const line17AgiFloorCents = math.applyRationalRate(Math.max(0, agiCents), 1n, 10n);
  const scheduleALine15CasualtyLossCents = Math.max(0, sumSafeCents([line16RemainingPersonalLossCents, -line17AgiFloorCents]));
  return { ...preAgi, line17AgiFloorCents, scheduleALine15CasualtyLossCents };
}

export function calculateForm4684(
  input: Form4684Input | undefined,
  agiCents: number,
  params: ReturnTaxParams,
  math: LineMath,
  offsets?: Form4684GainOffsets,
): Form4684Evaluation | undefined {
  const preAgi = calculateForm4684Income(input, params, math, offsets);
  if (!preAgi) return undefined;
  return { result: finalizeForm4684Deductions(preAgi.result, agiCents, math), warnings: preAgi.warnings };
}
