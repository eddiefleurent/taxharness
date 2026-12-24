import { standaloneOilGasRoyaltiesFor } from "./business-investor-breaks.js";
import { form8949AdjustmentCents, form8949GainLossCents } from "./core/capital-adjustments.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { computeScheduleCBusinessAmounts, computeScheduleEPropertyAmounts, type TaxReturnInput } from "./core/schemas.js";
import type { calculateFederalAdjustedIncome } from "./federal-adjusted-income.js";
import type { calculateFederalIncomeSources } from "./federal-income-sources.js";
import type { ExpandedScheduleK1s } from "./schedule-k1-routing.js";

type Sources = ReturnType<typeof calculateFederalIncomeSources>;
type AdjustedIncome = Pick<
  ReturnType<typeof calculateFederalAdjustedIncome>,
  "totalIncomeCents" | "scheduleEOrdinaryIncomeCents" | "nolCarryforward" | "form461"
>;
type Line = LineMath["line"];

export interface Form1116GrossIncome {
  grossIncomeCents: number;
  businessDeductionsCents: number;
  netOnlySources: string[];
}

const gainOnly = (cents: number): number => Math.max(0, cents);
const lossOnly = (cents: number): number => Math.max(0, -cents);

function scheduleCDeductionsCents(input: TaxReturnInput, sources: Sources, includesSpouse: boolean, line: Line): number {
  const { necMisc } = sources;
  const manualNetCents = [
    includesSpouse || input.scheduleCOwner === "primary" ? line(input.scheduleCNetProfitCents) : 0,
    includesSpouse ? line(input.spouseScheduleCNetProfitCents) : 0,
  ];
  const grossCents = sumSafeCents([
    necMisc.primaryScalarSeProfitCents,
    necMisc.spouseScalarSeProfitCents,
    necMisc.primaryExpensesCents,
    necMisc.spouseExpensesCents,
    ...manualNetCents.map(lossOnly),
    ...(input.scheduleCBusinesses ?? [])
      .filter((business) => includesSpouse || business.owner !== "spouse")
      .map((business) => computeScheduleCBusinessAmounts(business, line).grossIncomeCents),
    ...(sources.oilGasBreaks?.properties ?? [])
      .filter((property) => property.source === "standalone" && property.nonpassiveWorkingInterest)
      .map((property) => property.grossIncomeCents),
  ]);
  return sumSafeCents([grossCents, -sources.scheduleCNetProfitCents]);
}

function k1GrossCents(input: TaxReturnInput, expansion: ExpandedScheduleK1s | undefined, line: Line): number {
  const rows = (input.k1s ?? []).map((k1, index) => {
    const detail = expansion?.details[index - expansion.legacyOffset];
    const section1231Cents = k1.passiveSection1231GainCents ?? 0;
    const routedCents = sumSafeCents([k1.passiveIncomeCents, k1.nonpassiveIncomeCents, -section1231Cents]);
    const beforeLossesCents = detail
      ? sumSafeCents([
          gainOnly(detail.ordinaryBusinessCents),
          gainOnly(detail.netRentalRealEstateCents),
          gainOnly(detail.otherNetRentalCents),
          gainOnly(detail.otherIncomeLossCents),
          detail.guaranteedPaymentsCents,
        ])
      : gainOnly(routedCents);
    return {
      columnsCents: sumSafeCents([line(k1.passiveIncomeCents), line(k1.nonpassiveIncomeCents)]),
      section1231Cents,
      nettedLossesCents: sumSafeCents([beforeLossesCents, -routedCents]),
    };
  });
  return sumSafeCents([
    ...rows.map((row) => row.columnsCents),
    -line(sumSafeCents(rows.map((row) => row.section1231Cents))),
    line(sumSafeCents(rows.map((row) => row.nettedLossesCents))),
  ]);
}

function scheduleEDeductionsCents(
  input: TaxReturnInput,
  sources: Sources,
  adj: AdjustedIncome,
  expansion: ExpandedScheduleK1s | undefined,
  line: Line,
): number {
  const activities = input.passiveActivities ?? [];
  const grossCents = sumSafeCents([
    ...(input.scheduleEProperties ?? []).map((property) => {
      const amounts = computeScheduleEPropertyAmounts(property, line);
      return sumSafeCents([amounts.rentsCents, amounts.royaltiesCents]);
    }),
    ...activities.map((activity) => gainOnly(line(activity.currentIncomeOrLossCents))),
    activities.length === 0 ? gainOnly(line(input.scheduleEOrdinaryIncomeCents)) : 0,
    sources.necMisc.miscRentsCents,
    sources.necMisc.miscRoyaltiesCents,
    ...standaloneOilGasRoyaltiesFor(sources.oilGasBreaks?.properties ?? [], input, line).map((property) => property.grossIncomeCents),
    ...sources.standalonePassiveOilGasWorkingInterests.map((property) => property.grossIncomeCents),
    k1GrossCents(input, expansion, line),
  ]);
  return sumSafeCents([grossCents, -adj.scheduleEOrdinaryIncomeCents]);
}

function nettedK1LossesCents(totalCents: number, routedCents: readonly number[], reportedCents: readonly number[], line: Line): number {
  const enteredCents = sumSafeCents([totalCents, -sumSafeCents(routedCents)]);
  return sumSafeCents([line(sumSafeCents([gainOnly(enteredCents), ...reportedCents.map(gainOnly)])), -line(totalCents)]);
}

function capitalAndOrdinaryLossesCents(
  input: TaxReturnInput,
  sources: Sources,
  expansion: ExpandedScheduleK1s | undefined,
  line: Line,
): number {
  const { scheduleD, form6781, section1244, capitalLossSpecial, form4684, traderMtm } = sources;
  const details = expansion?.details ?? [];
  const routings = expansion?.routings ?? [];
  const lotLossesCents = sumSafeCents(
    sources.scheduleDLots.map((lot) =>
      lossOnly(form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot))),
    ),
  );
  return sumSafeCents([
    scheduleD.combinedCapitalGainLossCents,
    -scheduleD.allowableCapitalGainLossCents,
    line(lotLossesCents),
    line(input.priorShortTermLossCarryforwardCents),
    line(input.priorLongTermLossCarryforwardCents),
    nettedK1LossesCents(
      input.k1ShortTermCapitalGainCents,
      routings.map((r) => r.shortTermCents),
      details.map((k1) => k1.netShortTermCapitalGainCents),
      line,
    ),
    nettedK1LossesCents(
      input.k1LongTermCapitalGainCents,
      routings.map((r) => r.longTermCents),
      details.map((k1) => k1.netLongTermCapitalGainCents),
      line,
    ),
    nettedK1LossesCents(
      input.form4797Section1231GainCents,
      routings.map((r) => r.section1231Cents),
      details.map((k1) => k1.netSection1231GainCents),
      line,
    ),
    form6781
      ? sumSafeCents([form6781.line2TotalGainCents, gainOnly(form6781.line4Form1099BAdjustmentsCents), -form6781.line7NetGainLossCents])
      : 0,
    section1244?.totalQualifiedLossCents ?? 0,
    -(capitalLossSpecial?.scheduleDShortTermLossCents ?? 0),
    -(capitalLossSpecial?.scheduleDLongTermLossCents ?? 0),
    form4684
      ? sumSafeCents([
          form4684.line13TotalPersonalGainsCents,
          -form4684.line15NetPersonalGainCents,
          form4684.sectionBTotalGainsCents,
          -form4684.sectionBLine31NetShortTermCents,
          -form4684.sectionBLine38aNetLongTermBusinessCents,
          -form4684.sectionBLine39LongTermNetGainCents,
        ])
      : 0,
    ...(traderMtm?.entries ?? []).map((entry) => lossOnly(entry.ordinaryGainLossCents)),
  ]);
}

function netOnlySources(input: TaxReturnInput): string[] {
  const hasK1Activity = (input.k1s ?? []).some(
    (k1) => k1.passiveIncomeCents > 0 || k1.passiveLossCents > 0 || k1.nonpassiveIncomeCents > 0 || k1.nonpassiveLossCents > 0,
  );
  return [
    ...(input.scheduleCNetProfitCents !== 0 || input.spouseScheduleCNetProfitCents !== 0 ? ["Schedule C net profit"] : []),
    ...(input.scheduleEOrdinaryIncomeCents !== 0 || (input.passiveActivities ?? []).some((a) => a.currentIncomeOrLossCents !== 0)
      ? ["Schedule E net income"]
      : []),
    ...(hasK1Activity ? ["Schedule K-1 income"] : []),
  ];
}

export function form1116GrossIncome(
  input: TaxReturnInput,
  includesSpouse: boolean,
  { line }: LineMath,
  sources: Sources,
  adj: AdjustedIncome,
  expansion?: ExpandedScheduleK1s,
): Form1116GrossIncome {
  const businessDeductionsCents = sumSafeCents([
    scheduleCDeductionsCents(input, sources, includesSpouse, line),
    sources.scheduleF?.line33TotalExpensesCents ?? 0,
  ]);
  return {
    grossIncomeCents: sumSafeCents([
      adj.totalIncomeCents,
      -(adj.nolCarryforward?.schedule1Line8aCents ?? 0),
      -adj.form461.schedule1Line8pCents,
      businessDeductionsCents,
      scheduleEDeductionsCents(input, sources, adj, expansion, line),
      capitalAndOrdinaryLossesCents(input, sources, expansion, line),
    ]),
    businessDeductionsCents,
    netOnlySources: netOnlySources(input),
  };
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
