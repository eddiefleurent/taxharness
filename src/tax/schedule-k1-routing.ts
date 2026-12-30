import type { EngineWarning } from "./core/engine-warning.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { Form1099MiscSchema, ScheduleAInputSchema, type TaxReturnInput } from "./core/schemas.js";
import { Form1099DivSchema, Form1099IntSchema } from "./core/schemas-info-returns.js";
import type { ScheduleK1Detail } from "./core/schemas-k1.js";
import type { BasisLossCategory } from "./core/schemas-pass-through.js";
import { zip } from "./core/zip.js";
import { filterNonJointScheduleK1s } from "./filing-consistency-warnings.js";
import { proRataShares } from "./form-7203.js";
import { k1QbiItem } from "./k1-qbi.js";
import { type K1ScheduleSe, k1ScheduleSeCents, k1SelfEmploymentWarnings } from "./k1-self-employment.js";
import { type K1TierRow, k1TierRows } from "./schedule-k1.js";

type LegacyK1 = NonNullable<TaxReturnInput["k1s"]>[number];

interface K1Routing {
  passiveNetCents: number;
  nonpassiveNetCents: number;
  section179Cents: number;
  section179Passive: boolean;
  shortTermCents: number;
  longTermCents: number;
  unsplitCapitalCarryoverCents: number;
  mixedPriorAtRiskSplit: boolean;
  section1231Cents: number;
  passiveSection1231Cents: number;
  foreignTaxCents: number;
  unroutedOtherDeductionsCents: number;
  charitableCents: number;
  investmentInterestCents: number;
  selfEmployment: K1ScheduleSe;
  qbi: LegacyK1["qbi"];
}

export interface ExpandedScheduleK1s {
  input: TaxReturnInput;
  details: readonly ScheduleK1Detail[];
  rows: K1TierRow[];
  routings: K1Routing[];
  legacyOffset: number;
  unmergedCharitableCashCents: number;
  warnings: EngineWarning[];
}

function allowedOf(row: K1TierRow, category: BasisLossCategory): number {
  return sumSafeCents(row.categories.filter((c) => c.category === category).map((c) => c.afterAtRiskCents));
}

function basisAllowedOf(row: K1TierRow, category: BasisLossCategory): number {
  return sumSafeCents(row.categories.filter((c) => c.category === category).map((c) => c.afterBasisCents));
}

function grossOf(row: K1TierRow, category: BasisLossCategory): number {
  return sumSafeCents(row.categories.filter((c) => c.category === category).map((c) => c.grossCents));
}

function gain(value: number): number {
  return Math.max(0, value);
}

function splitPriorAtRisk(priorUsed: number, tradeWeight: number, rentalWeight: number): [number, number] {
  if (rentalWeight === 0) return [priorUsed, 0];
  if (tradeWeight === 0) return [0, priorUsed];
  const whole = BigInt(tradeWeight) + BigInt(rentalWeight);
  const tradeShare = Number((BigInt(priorUsed) * BigInt(tradeWeight) * 2n + whole) / (whole * 2n));
  return [tradeShare, sumSafeCents([priorUsed, -tradeShare])];
}

function routeK1(k1: ScheduleK1Detail, row: K1TierRow, realEstateProfessional: boolean): K1Routing {
  const tradeWeight = sumSafeCents([
    gain(k1.ordinaryBusinessCents),
    gain(k1.otherIncomeLossCents),
    grossOf(row, "ordinaryBusiness"),
    grossOf(row, "other"),
  ]);
  const rentalWeight = sumSafeCents([
    gain(k1.netRentalRealEstateCents),
    gain(k1.otherNetRentalCents),
    grossOf(row, "netRentalRealEstate"),
    grossOf(row, "otherNetRental"),
  ]);
  const priorByTier = row.priorAtRiskUsedByTier;
  const [priorTrade, priorRental] = splitPriorAtRisk(priorByTier.ordinaryCents, tradeWeight, rentalWeight);
  const preferenceCents = sumSafeCents([priorByTier.taxPreferenceCents, allowedOf(row, "section59e")]);
  const [preferenceTrade, preferenceRental] = splitPriorAtRisk(preferenceCents, tradeWeight, rentalWeight);
  const trade = sumSafeCents([
    gain(k1.ordinaryBusinessCents),
    gain(k1.otherIncomeLossCents),
    -allowedOf(row, "ordinaryBusiness"),
    -allowedOf(row, "other"),
    -priorTrade,
    -preferenceTrade,
  ]);
  const rental = sumSafeCents([
    gain(k1.netRentalRealEstateCents),
    gain(k1.otherNetRentalCents),
    -allowedOf(row, "netRentalRealEstate"),
    -allowedOf(row, "otherNetRental"),
    -priorRental,
    -preferenceRental,
  ]);
  const section179 = allowedOf(row, "section179");
  const tradePassive = !k1.materialParticipation;
  const net1231 = sumSafeCents([gain(k1.netSection1231GainCents), -allowedOf(row, "netSection1231"), -priorByTier.section1231Cents]);
  const passive1231 = tradePassive ? net1231 : 0;
  const rentalPassive = !(realEstateProfessional && k1.materialParticipation);
  const mixedPriorAtRiskSplit =
    sumSafeCents([priorByTier.ordinaryCents, preferenceCents]) > 0 && tradeWeight > 0 && rentalWeight > 0 && tradePassive !== rentalPassive;
  const capitalGains = [k1.netShortTermCapitalGainCents, k1.netLongTermCapitalGainCents];
  const allowedCapital = sumSafeCents([allowedOf(row, "netCapital"), priorByTier.capitalCents]);
  const capitalLosses = proRataShares(
    allowedCapital,
    capitalGains.map((g) => Math.max(0, -g)),
  );
  const unallocatedCapital = sumSafeCents([allowedCapital, -sumSafeCents(capitalLosses)]);
  const capital = zip(capitalGains, capitalLosses).map(([g, l]) => sumSafeCents([gain(g), -l]));
  return {
    passiveNetCents: sumSafeCents([tradePassive ? trade : 0, rentalPassive ? rental : 0, passive1231]),
    nonpassiveNetCents: sumSafeCents([tradePassive ? 0 : trade, rentalPassive ? 0 : rental, k1.guaranteedPaymentsCents]),
    section179Cents: section179,
    section179Passive: tradePassive,
    shortTermCents: sumSafeCents(capital.slice(0, 1)),
    longTermCents: sumSafeCents([...capital.slice(1), -unallocatedCapital]),
    unsplitCapitalCarryoverCents: unallocatedCapital,
    mixedPriorAtRiskSplit,
    section1231Cents: passive1231 < 0 ? 0 : net1231,
    passiveSection1231Cents: passive1231,
    foreignTaxCents: basisAllowedOf(row, "foreignTaxes"),
    unroutedOtherDeductionsCents: allowedOf(row, "otherDeductions"),
    charitableCents: basisAllowedOf(row, "charitable"),
    investmentInterestCents: allowedOf(row, "investmentInterest"),
    selfEmployment: k1ScheduleSeCents(k1, 0),
    qbi: k1QbiItem(k1, row),
  };
}

function legacyK1(k1: ScheduleK1Detail, routing: K1Routing): LegacyK1 {
  return {
    id: k1.id,
    entityName: k1.entityName,
    entityType: k1.form === "1120S" ? "S" : "P",
    owner: k1.owner,
    ...(k1.ein && { ein: k1.ein }),
    foreignPartnership: false,
    basisComputationRequired: false,
    someNotAtRisk: false,
    passiveIncomeCents: Math.max(0, routing.passiveNetCents),
    passiveLossCents: Math.max(0, -routing.passiveNetCents),
    nonpassiveIncomeCents: Math.max(0, routing.nonpassiveNetCents),
    nonpassiveLossCents: Math.max(0, -routing.nonpassiveNetCents),
    section179Cents: routing.section179Passive ? 0 : routing.section179Cents,
    qbiW2WagesCents: k1.qbiW2WagesCents,
    qbiUbiaCents: k1.qbiUbiaCents,
    selfEmploymentEarningsCents: routing.selfEmployment.scheduleSeCents,
    ...(routing.passiveSection1231Cents > 0 && { passiveSection1231GainCents: routing.passiveSection1231Cents }),
    ...(k1.materialParticipation && routing.section1231Cents > 0 && { nonpassiveSection1231GainCents: routing.section1231Cents }),
    ...(k1.materialParticipation && routing.section1231Cents < 0 && { nonpassiveSection1231LossCents: -routing.section1231Cents }),
    ...(routing.qbi && { qbi: routing.qbi }),
    priorSuspendedLossCents: k1.priorSuspendedPassiveLossCents,
    disposedInFull: k1.disposedInFull,
  };
}

function fenceWarnings(
  k1s: readonly ScheduleK1Detail[],
  routings: readonly K1Routing[],
  form4797Section1231GainCents: number,
): EngineWarning[] {
  const warnings: EngineWarning[] = k1SelfEmploymentWarnings(
    k1s,
    routings.map((r) => r.selfEmployment),
  );
  if (routings.some((r) => r.unroutedOtherDeductionsCents > 0))
    warnings.push({
      code: "PASS_THROUGH_K1_ITEMS_NOT_ROUTED",
      message:
        "K-1 other deductions other than cash charitable contributions and investment interest are not carried to a schedule. Enter any deductible part where it belongs.",
    });
  const otherSection1231GainCents = sumSafeCents([form4797Section1231GainCents, ...routings.map((r) => r.section1231Cents)]);
  if (routings.some((r) => r.passiveSection1231Cents < 0) && otherSection1231GainCents > 0)
    warnings.push({
      code: "PASS_THROUGH_K1_PASSIVE_1231_NETTING",
      message:
        "A passive K-1 section 1231 loss went through Form 8582 and is reported as ordinary loss, while the return also has section 1231 gains. Confirm the net section 1231 result.",
    });
  if (routings.some((r) => r.unsplitCapitalCarryoverCents > 0))
    warnings.push({
      code: "PASS_THROUGH_K1_CAPITAL_CARRYOVER_TERM_DEFAULTED",
      message:
        "An allowed prior-year K-1 capital loss carryover exceeded current-year K-1 capital losses and was routed as long-term capital loss on Schedule D. Confirm short-term versus long-term character.",
    });
  if (routings.some((r) => r.mixedPriorAtRiskSplit))
    warnings.push({
      code: "PASS_THROUGH_K1_MIXED_AT_RISK_CARRYOVER_SPLIT",
      message:
        "A K-1 reports both trade and rental activity with different passive status and a released prior-year at-risk loss carryover. TaxHarness split the carryover proportionally; confirm the trade versus rental allocation.",
    });
  return warnings;
}

function synthetic(k1: ScheduleK1Detail, routing: K1Routing) {
  const ints =
    k1.interestCents > 0
      ? [Form1099IntSchema.parse({ id: `k1-${k1.id}-interest`, payer: k1.entityName, box1InterestCents: k1.interestCents })]
      : [];
  const divs =
    k1.ordinaryDividendsCents > 0 || routing.foreignTaxCents > 0
      ? [
          Form1099DivSchema.parse({
            id: `k1-${k1.id}-dividends`,
            payer: k1.entityName,
            box1aOrdinaryDividendsCents: k1.ordinaryDividendsCents,
            box1bQualifiedDividendsCents: k1.qualifiedDividendsCents,
            box7ForeignTaxPaidCents: routing.foreignTaxCents,
            section199aDividendsCents: k1.qbiReitDividendsCents,
          }),
        ]
      : [];
  const miscs =
    k1.royaltiesCents > 0
      ? [
          Form1099MiscSchema.parse({
            id: `k1-${k1.id}-royalties`,
            payer: k1.entityName,
            owner: k1.owner,
            box2RoyaltiesCents: k1.royaltiesCents,
          }),
        ]
      : [];
  return { ints, divs, miscs };
}

function deductionInputs(
  input: TaxReturnInput,
  routings: readonly K1Routing[],
): { fields: Partial<TaxReturnInput>; unmergedCharitableCashCents: number } {
  const charitable = sumSafeCents(routings.map((r) => r.charitableCents));
  const interest = sumSafeCents(routings.map((r) => r.investmentInterestCents));
  const mergeCharitableIntoScheduleA = charitable > 0 && (input.scheduleA !== undefined || input.itemizedDeductionsCents === 0);
  const scheduleA = input.scheduleA ?? ScheduleAInputSchema.parse({});
  return {
    fields: {
      ...(mergeCharitableIntoScheduleA && {
        scheduleA: { ...scheduleA, charitableCashCents: sumSafeCents([scheduleA.charitableCashCents, charitable]) },
      }),
      ...(interest > 0 && { investmentInterestExpenseCents: sumSafeCents([input.investmentInterestExpenseCents ?? 0, interest]) }),
    },
    unmergedCharitableCashCents: mergeCharitableIntoScheduleA ? 0 : charitable,
  };
}

function withoutDetailedK1s(input: TaxReturnInput): TaxReturnInput {
  const { scheduleK1s: _expanded, ...rest } = input;
  return rest;
}

function unmergedCharityWarnings(cents: number): EngineWarning[] {
  if (cents <= 0) return [];
  return [
    {
      code: "K1_CHARITY_ADDED_TO_ITEMIZED_SUBTOTAL",
      message: `Schedule K-1 charitable contributions of ${formatUsd(cents)} are added to the entered itemized subtotal. Remove them from that subtotal if already included, and track any amount over the AGI limit as a carryover.`,
    },
  ];
}

export function expandReturnScheduleK1s(input: TaxReturnInput, includesSpouse: boolean): ExpandedScheduleK1s {
  return expandScheduleK1s(filterNonJointScheduleK1s(input, includesSpouse));
}

export function expandScheduleK1s(input: TaxReturnInput): ExpandedScheduleK1s {
  const k1s = input.scheduleK1s ?? [];
  const legacyOffset = input.k1s?.length ?? 0;
  if (!k1s.length) return { input, details: [], rows: [], routings: [], legacyOffset, unmergedCharitableCashCents: 0, warnings: [] };
  const tierInputs = {
    sCorpBases: [...(input.sCorpBases ?? [])],
    partnershipBases: [...(input.partnershipBases ?? [])],
    atRiskActivities: [...(input.atRiskActivities ?? [])],
  };
  const tiers = k1TierRows(k1s, tierInputs);
  const routings = zip(k1s, tiers.rows).map(([k1, row]) => routeK1(k1, row, input.realEstateProfessional === true));
  const pairs = zip(k1s, routings);
  const extras = pairs.map(([k1, routing]) => synthetic(k1, routing));
  const deductions = deductionInputs(input, routings);
  const sum = (pick: (r: K1Routing) => number, base: number) => sumSafeCents([base, ...routings.map(pick)]);
  const amt = input.amtPreferences;
  return {
    input: {
      ...withoutDetailedK1s(input),
      k1s: [...(input.k1s ?? []), ...pairs.map(([k1, routing]) => legacyK1(k1, routing))],
      form1099Ints: [...input.form1099Ints, ...extras.flatMap((e) => e.ints)],
      form1099Divs: [...input.form1099Divs, ...extras.flatMap((e) => e.divs)],
      form1099Miscs: [...input.form1099Miscs, ...extras.flatMap((e) => e.miscs)],
      ...deductions.fields,
      k1ShortTermCapitalGainCents: sum((r) => r.shortTermCents, input.k1ShortTermCapitalGainCents),
      k1LongTermCapitalGainCents: sum((r) => r.longTermCents, input.k1LongTermCapitalGainCents),
      form4797Section1231GainCents: sum((r) => r.section1231Cents, input.form4797Section1231GainCents),
      ...(input.sCorpBases && { sCorpBases: tierInputs.sCorpBases }),
      ...(input.partnershipBases && { partnershipBases: tierInputs.partnershipBases }),
      ...(input.atRiskActivities && { atRiskActivities: tierInputs.atRiskActivities }),
      ...(k1s.some((k1) => k1.amtAdjustmentCents !== 0) && {
        amtPreferences: {
          depreciationAdjustmentCents: amt?.depreciationAdjustmentCents ?? 0,
          passiveActivitiesAdjustmentCents: amt?.passiveActivitiesAdjustmentCents ?? 0,
          lossLimitationsAdjustmentCents: amt?.lossLimitationsAdjustmentCents ?? 0,
          depletionPreferenceCents: amt?.depletionPreferenceCents ?? 0,
          intangibleDrillingCostsCents: amt?.intangibleDrillingCostsCents ?? 0,
          taxRefundAdjustmentCents: amt?.taxRefundAdjustmentCents ?? 0,
          otherAdjustmentsCents: sumSafeCents([amt?.otherAdjustmentsCents ?? 0, ...k1s.map((k1) => k1.amtAdjustmentCents)]),
        },
      }),
    },
    details: k1s,
    rows: tiers.rows,
    routings,
    legacyOffset,
    unmergedCharitableCashCents: deductions.unmergedCharitableCashCents,
    warnings: [
      ...tiers.warnings,
      ...fenceWarnings(k1s, routings, input.form4797Section1231GainCents),
      ...unmergedCharityWarnings(deductions.unmergedCharitableCashCents),
    ],
  };
}

interface ScheduleK1WaterfallRow extends K1TierRow {
  passiveNetCents: number;
  nonpassiveNetCents: number;
  passiveAllowedLossCents: number;
  passiveSuspendedCents: number;
  selfEmploymentCents: number;
  qbiCents: number;
}

export interface ScheduleK1Waterfall {
  rows: ScheduleK1WaterfallRow[];
  excessBusinessLossCents: number;
}

interface PassiveActivityView {
  sourceKind?: string;
  sourceIndex?: number;
  allowedLossCents: number;
  disallowedCarryforwardOutCents: number;
}

function scheduleK1Waterfall(
  expanded: ExpandedScheduleK1s,
  activities: readonly PassiveActivityView[],
  excessBusinessLossCents: number,
  effectiveK1s?: readonly LegacyK1[],
): ScheduleK1Waterfall | undefined {
  if (!expanded.rows.length) return undefined;
  const rows = zip(expanded.rows, expanded.routings).map(([row, routing], i) => {
    const k1Index = expanded.legacyOffset + i;
    const activity = activities.find((a) => a.sourceKind === "k1" && a.sourceIndex === k1Index);
    const eff = effectiveK1s?.[k1Index];
    const passiveNetCents = eff ? sumSafeCents([eff.passiveIncomeCents, -eff.passiveLossCents]) : routing.passiveNetCents;
    const selfEmploymentCents = eff?.selfEmploymentEarningsCents ?? routing.selfEmployment.scheduleSeCents;
    const qbiCents = eff ? (eff.qbi?.trade ? eff.qbi.qbiCents : 0) : routing.qbi?.trade ? routing.qbi.qbiCents : 0;
    return {
      ...row,
      passiveNetCents,
      nonpassiveNetCents: routing.nonpassiveNetCents,
      passiveAllowedLossCents: activity?.allowedLossCents ?? 0,
      passiveSuspendedCents: activity?.disallowedCarryforwardOutCents ?? 0,
      selfEmploymentCents,
      qbiCents,
    };
  });
  return { rows, excessBusinessLossCents };
}

export function withScheduleK1Waterfall(
  expanded: ExpandedScheduleK1s,
  activities: readonly PassiveActivityView[],
  excessBusinessLossCents: number,
  effectiveK1s?: readonly LegacyK1[],
): { scheduleK1Waterfall?: ScheduleK1Waterfall } {
  const waterfall = scheduleK1Waterfall(expanded, activities, excessBusinessLossCents, effectiveK1s);
  return waterfall ? { scheduleK1Waterfall: waterfall } : {};
}
