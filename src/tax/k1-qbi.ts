import type { EngineWarning } from "./core/engine-warning.js";
import { sumSafeCents } from "./core/money.js";
import type { QbiTradeInput, TaxReturnInput } from "./core/schemas.js";
import type { ScheduleK1Detail } from "./core/schemas-k1.js";
import type { BasisLossCategory } from "./core/schemas-pass-through.js";
import { zip } from "./core/zip.js";
import { proRataShares } from "./form-7203.js";
import { type K1TierRow, k1CurrentLosses } from "./schedule-k1.js";

type LegacyK1 = NonNullable<TaxReturnInput["k1s"]>[number];
type LegacyQbi = NonNullable<LegacyK1["qbi"]>;

const QBI_LOSS_CATEGORIES: readonly BasisLossCategory[] = [
  "ordinaryBusiness",
  "netRentalRealEstate",
  "otherNetRental",
  "other",
  "section179",
  "section59e",
];

export function k1QbiItem(k1: ScheduleK1Detail, row: K1TierRow): LegacyQbi | undefined {
  const trade = k1.qbiIncomeCents !== 0 || k1.qbiW2WagesCents > 0 || k1.qbiUbiaCents > 0;
  if (!trade && k1.qbiPtpIncomeCents === 0) return undefined;
  const current = k1CurrentLosses(k1);
  const deferredCents = QBI_LOSS_CATEGORIES.map((category) =>
    sumSafeCents([current[category], ...row.categories.filter((c) => c.category === category).map((c) => -c.afterAtRiskCents)]),
  );
  const { ordinaryCents, taxPreferenceCents } = row.priorAtRiskUsedByTier;
  return {
    trade,
    qbiCents: sumSafeCents([k1.qbiIncomeCents, ...deferredCents, -ordinaryCents, -taxPreferenceCents]),
    ptpCents: k1.qbiPtpIncomeCents,
    isSstb: k1.qbiIsSstb,
    materialParticipation: k1.materialParticipation,
  };
}

export interface PassiveActivityView {
  sourceKind?: string;
  sourceIndex?: number;
  priorSuspendedLossCents: number;
  disallowedCarryforwardOutCents: number;
}

interface K1QbiContext {
  activities: readonly PassiveActivityView[];
  primaryK1HalfSeTaxCents: number;
  spouseK1HalfSeTaxCents: number;
}

function passiveAdjustment(index: number, activities: readonly PassiveActivityView[]): number {
  const activity = activities.find((a) => a.sourceKind === "k1" && a.sourceIndex === index);
  return activity ? sumSafeCents([activity.disallowedCarryforwardOutCents, -activity.priorSuspendedLossCents]) : 0;
}

function k1QbiTrades(k1s: readonly LegacyK1[], excludedIds: ReadonlySet<string>, ctx: K1QbiContext): QbiTradeInput[] {
  const sharesFor = (owner: "primary" | "spouse", total: number) =>
    proRataShares(
      total,
      k1s.map((k1) => ((k1.owner ?? "primary") === owner ? Math.max(0, k1.selfEmploymentEarningsCents ?? 0) : 0)),
    );
  const halfSeShares = zip(sharesFor("primary", ctx.primaryK1HalfSeTaxCents), sharesFor("spouse", ctx.spouseK1HalfSeTaxCents)).map(
    ([primaryShare, spouseShare]) => sumSafeCents([primaryShare, spouseShare]),
  );
  const linked = zip(k1s, halfSeShares).flatMap(([k1, halfSeShare], index) =>
    k1.qbi?.trade === true && !(k1.id !== undefined && excludedIds.has(k1.id)) ? [{ k1, index, qbi: k1.qbi, halfSeShare }] : [],
  );
  return linked.map(({ k1, index, qbi, halfSeShare }, position) => ({
    ...(k1.id !== undefined && { id: k1.id, sourceId: k1.id }),
    name: `K-1 ${position + 1}`,
    qbiCents: sumSafeCents([qbi.qbiCents, passiveAdjustment(index, ctx.activities), -halfSeShare]),
    w2WagesCents: k1.qbiW2WagesCents,
    ubiaCents: k1.qbiUbiaCents,
    isSstb: qbi.isSstb,
    materialParticipation: qbi.materialParticipation,
    ...((k1.selfEmploymentEarningsCents ?? 0) > 0 && { sharesSeDeductions: true, sharesHalfSeTax: false, seOwner: k1.owner ?? "primary" }),
  }));
}

export function k1PtpIncomeCents(k1s: readonly LegacyK1[]): number {
  return sumSafeCents(k1s.map((k1) => k1.qbi?.ptpCents ?? 0));
}

interface ScheduleCQbiSources {
  scheduleCNetProfitCents: number;
  scheduleFNetProfitCents: number;
  hasScheduleCActivity: boolean;
  businessW2WagesCents: number;
  businessUbiaCents: number;
}

function scheduleCTrade(input: TaxReturnInput, sources: ScheduleCQbiSources): QbiTradeInput[] {
  const profitCents = sumSafeCents([sources.scheduleCNetProfitCents, sources.scheduleFNetProfitCents]);
  if (!sources.hasScheduleCActivity && profitCents === 0) return [];
  return [
    {
      id: "schedule-c-and-f",
      name: "Schedule C and F",
      qbiCents: profitCents,
      w2WagesCents: input.qbiW2WagesCents > 0 ? input.qbiW2WagesCents : sources.businessW2WagesCents,
      ubiaCents: input.qbiUbiaCents > 0 ? input.qbiUbiaCents : sources.businessUbiaCents,
      isSstb: input.qbiIsSstb,
      materialParticipation: input.qbiMaterialParticipation,
      sharesSeDeductions: true,
    },
  ];
}

export function qbiInputWithK1Trades(input: TaxReturnInput, sources: ScheduleCQbiSources, ctx: K1QbiContext): TaxReturnInput {
  const userTrades = input.qbiTrades ?? [];
  const excluded = new Set(userTrades.flatMap((t) => [t.sourceId, t.id]).filter((id): id is string => id !== undefined));
  const k1Trades = k1QbiTrades(input.k1s ?? [], excluded, ctx);
  if (k1Trades.length === 0) return input;
  const baseTrades = userTrades.length > 0 ? userTrades : scheduleCTrade(input, sources);
  return { ...input, qbiTrades: [...baseTrades, ...k1Trades] };
}

export function k1QbiWarnings(
  k1s: readonly LegacyK1[],
  section199aDividendsCents: number,
  excessBusinessLossCents: number,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const linked = k1s.some((k1) => k1.qbi !== undefined);
  if (linked && sumSafeCents([section199aDividendsCents, k1PtpIncomeCents(k1s)]) < 0)
    warnings.push({
      code: "PASS_THROUGH_K1_PTP_LOSS_CARRYFORWARD",
      message:
        "K-1 publicly traded partnership losses exceed qualified REIT dividends and PTP income, so the REIT/PTP part of the QBI deduction is zero. TaxHarness does not carry the REIT/PTP loss forward; track it for next year.",
    });
  if (linked && excessBusinessLossCents > 0)
    warnings.push({
      code: "PASS_THROUGH_K1_QBI_EXCESS_BUSINESS_LOSS",
      message:
        "An excess business loss was disallowed this year while a K-1 reports qualified business income. TaxHarness counts the K-1's QBI loss this year; confirm how the disallowed loss affects QBI.",
    });
  return warnings;
}
