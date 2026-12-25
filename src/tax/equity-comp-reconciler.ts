import { esppBasisAdjustmentCents, form8949AdjustmentCents } from "./core/capital-adjustments.js";
import type { EngineWarning } from "./core/engine-warning.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { type CapitalLot, type EquityCompFact, type EquityCompPlan, normalizeBox12Code, type TaxReturnInput } from "./core/schemas.js";
import { dayNumber, parseDate } from "./holding-period.js";
import { EQUITY_PLAN_LABEL, equityCompShortfallWarnings, section83iElectionTimely, section83iW2Warnings } from "./section-83i.js";
import { shareUnits, WASH_SALE_WINDOW_DAYS, washSaleSecurityKey } from "./wash-sale-ledger.js";

type EquityCompStatus = "fix" | "ok" | "skipped";
type EquityCompDisposition = "compensatory" | "qualifying" | "disqualifying";
type EquityCompSkipReason =
  | "duplicate_fact"
  | "lot_not_found"
  | "lot_not_sold"
  | "broker_adjusted"
  | "wash_sale_reported"
  | "quantity_exceeds_fact"
  | "missing_quantity"
  | "missing_dates"
  | "missing_acquisition_fmv"
  | "missing_grant_values";

export interface EquityLotReconciliation {
  factId: string;
  lotId: string;
  lotIndex: number;
  plan: EquityCompPlan;
  status: EquityCompStatus;
  reason?: EquityCompSkipReason;
  disposition?: EquityCompDisposition;
  proceedsCents: number;
  reportedBasisCents: number;
  actualCostCents: number;
  ordinaryIncomeCents: number;
  correctBasisCents: number;
  currentAdjustmentCents: number;
  neededAdjustmentCents: number;
  adjustedGainCents: number;
  doubleTaxedCents: number;
  incomeThisYear: boolean;
  qsbs: boolean;
}

interface EquityCompW2Evidence {
  box12VCents: number;
  box12GGCents: number;
  box12HHCents: number;
  box14Cents: Record<EquityCompPlan, number>;
}

export interface EquityCompReconciliation {
  lots: EquityLotReconciliation[];
  fixes: EquityLotReconciliation[];
  totalOrdinaryIncomeCents: number;
  totalAdjustmentChangeCents: number;
  w2: EquityCompW2Evidence;
  w2ShortfallCents: Record<EquityCompPlan, number>;
}

const BOX14_PATTERNS: Record<EquityCompPlan, RegExp> = {
  rsu: /\b(rsu|rsus|restricted\s*stock)\b/i,
  espp: /\b(espp|423)\b/i,
  nso: /\b(nsos?|nqsos?|nq\s*(stk|stock)?\s*opt(ion)?s?|non\s*-?\s*qual(ified)?\s*(stock\s*)?opt(ion)?s?)\b/i,
  iso: /\b(iso|isos|incentive\s*stock)\b/i,
  "83i": /\b(83\s*\(?i\)?|qualified\s*equity\s*grant)\b/i,
};

type FactTotals = Pick<EquityCompFact, "actualCostCents" | "acquisitionFmvCents" | "grantFmvCents" | "grantDateOptionPriceCents">;

function scaled(total: number | undefined, part: number, whole: number): number | undefined {
  if (total === undefined || part === whole) return total;
  return Number((BigInt(total) * BigInt(part) * 2n + BigInt(whole)) / (BigInt(whole) * 2n));
}

function dateKey(value: string | undefined): number | undefined {
  const date = value ? parseDate(value) : undefined;
  return date ? date.year * 10_000 + date.month * 100 + date.day : undefined;
}

function afterAnniversary(start: string | undefined, end: string | undefined, years: number): boolean | undefined {
  const from = dateKey(start);
  const to = dateKey(end);
  if (from === undefined || to === undefined) return undefined;
  return to > from + years * 10_000;
}

function nonNegative(cents: number): number {
  return Math.max(0, cents);
}

function ordinaryFor(
  fact: EquityCompFact,
  totals: FactTotals,
  lot: CapitalLot,
): { disposition: EquityCompDisposition; ordinary: number } | EquityCompSkipReason {
  const cost = totals.actualCostCents;
  const fmv = totals.acquisitionFmvCents;
  if (fact.plan === "rsu" || fact.plan === "nso") {
    if (fmv === undefined) return "missing_acquisition_fmv";
    return { disposition: "compensatory", ordinary: nonNegative(sumSafeCents([fmv, -cost])) };
  }
  if (fact.plan === "83i") {
    if (fmv === undefined) return "missing_acquisition_fmv";
    return { disposition: "compensatory", ordinary: nonNegative(sumSafeCents([fmv, -cost])) };
  }
  const pastGrant = afterAnniversary(fact.grantDate, lot.dateSold, 2);
  const pastAcquired = afterAnniversary(fact.acquiredDate ?? lot.dateAcquired, lot.dateSold, 1);
  const early = pastGrant === false || pastAcquired === false;
  if (!early && (pastGrant === undefined || pastAcquired === undefined)) return "missing_dates";
  const qualifying = !early;
  const saleGain = sumSafeCents([lot.proceedsCents, -cost]);
  if (qualifying && fact.plan === "iso") return { disposition: "qualifying", ordinary: 0 };
  if (qualifying) {
    if (totals.grantFmvCents === undefined || totals.grantDateOptionPriceCents === undefined) return "missing_grant_values";
    const discount = sumSafeCents([totals.grantFmvCents, -totals.grantDateOptionPriceCents]);
    return { disposition: "qualifying", ordinary: nonNegative(Math.min(saleGain, discount)) };
  }
  if (fmv === undefined) return "missing_acquisition_fmv";
  const spread = sumSafeCents([fmv, -cost]);
  const ordinary = fact.plan === "iso" ? Math.min(spread, saleGain) : spread;
  return { disposition: "disqualifying", ordinary: nonNegative(ordinary) };
}

function factTotals(fact: EquityCompFact, lot: CapitalLot): FactTotals | EquityCompSkipReason {
  const lotUnits = shareUnits(lot.quantity);
  const factUnits = shareUnits(fact.quantity);
  if (factUnits === undefined) return fact;
  if (lotUnits === undefined) return "missing_quantity";
  if (lotUnits > factUnits) return "quantity_exceeds_fact";
  return {
    actualCostCents: scaled(fact.actualCostCents, lotUnits, factUnits) ?? 0,
    acquisitionFmvCents: scaled(fact.acquisitionFmvCents, lotUnits, factUnits),
    grantFmvCents: scaled(fact.grantFmvCents, lotUnits, factUnits),
    grantDateOptionPriceCents: scaled(fact.grantDateOptionPriceCents, lotUnits, factUnits),
  };
}

function currentBasisAdjustment(lot: CapitalLot): number {
  if (lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W") return form8949AdjustmentCents(lot);
  return esppBasisAdjustmentCents(lot);
}

function skipped(
  fact: EquityCompFact,
  lot: CapitalLot | undefined,
  lotIndex: number,
  reason: EquityCompSkipReason,
): EquityLotReconciliation {
  return {
    factId: fact.id,
    lotId: fact.lotId,
    lotIndex,
    plan: fact.plan,
    status: "skipped",
    reason,
    proceedsCents: lot?.proceedsCents ?? 0,
    reportedBasisCents: lot?.costBasisCents ?? 0,
    actualCostCents: fact.actualCostCents,
    ordinaryIncomeCents: 0,
    correctBasisCents: lot?.costBasisCents ?? 0,
    currentAdjustmentCents: lot ? currentBasisAdjustment(lot) : 0,
    neededAdjustmentCents: lot ? currentBasisAdjustment(lot) : 0,
    adjustedGainCents: 0,
    doubleTaxedCents: 0,
    incomeThisYear: false,
    qsbs: lot?.isQsbs === true,
  };
}

const yearOf = (value: string | undefined): number | undefined => (value ? parseDate(value)?.year : undefined);

function incomeThisYear(fact: EquityCompFact, lot: CapitalLot): boolean {
  if (fact.plan === "espp" || fact.plan === "iso") return true;
  if (fact.plan === "83i" && section83iElectionTimely(fact.section83iElectionDate, fact.acquiredDate ?? lot.dateAcquired) !== false) {
    const inclusionYear = yearOf(fact.section83iInclusionDate);
    if (inclusionYear !== undefined) return inclusionYear === yearOf(lot.dateSold);
  }
  const acquired = yearOf(fact.acquiredDate ?? lot.dateAcquired);
  return acquired === undefined || acquired === yearOf(lot.dateSold);
}

function washReplacement(lot: CapitalLot, lots: readonly CapitalLot[]): boolean {
  const acquired = dayNumber(lot.dateAcquired);
  if ((lot.washBasisAdjustmentCents ?? 0) > 0) return true;
  if (acquired === undefined) return false;
  const security = washSaleSecurityKey(lot);
  return lots.some((other) => {
    const sold = dayNumber(other.dateSold);
    const washed = other.washSaleDisallowedCents > 0 || (other.adjustmentCode ?? "").includes("W");
    return (
      other !== lot &&
      washed &&
      sold !== undefined &&
      Math.abs(sold - acquired) <= WASH_SALE_WINDOW_DAYS &&
      washSaleSecurityKey(other) === security
    );
  });
}

function reconcileFact(
  fact: EquityCompFact,
  lot: CapitalLot | undefined,
  lotIndex: number,
  lots: readonly CapitalLot[],
): EquityLotReconciliation {
  if (!lot) return skipped(fact, lot, lotIndex, "lot_not_found");
  if (!lot.dateSold) return skipped(fact, lot, lotIndex, "lot_not_sold");
  const totals = factTotals(fact, lot);
  if (typeof totals === "string") return skipped(fact, lot, lotIndex, totals);
  const outcome = ordinaryFor(fact, totals, lot);
  if (typeof outcome === "string") return skipped(fact, lot, lotIndex, outcome);
  const correctBasisCents = sumSafeCents([totals.actualCostCents, outcome.ordinary]);
  const neededAdjustmentCents = sumSafeCents([lot.costBasisCents, -correctBasisCents]);
  const currentAdjustmentCents = currentBasisAdjustment(lot);
  const base = {
    factId: fact.id,
    lotId: lot.id,
    lotIndex,
    plan: fact.plan,
    disposition: outcome.disposition,
    proceedsCents: lot.proceedsCents,
    reportedBasisCents: lot.costBasisCents,
    actualCostCents: totals.actualCostCents,
    ordinaryIncomeCents: outcome.ordinary,
    correctBasisCents,
    currentAdjustmentCents,
    neededAdjustmentCents,
    adjustedGainCents: sumSafeCents([lot.proceedsCents, -correctBasisCents]),
    doubleTaxedCents: nonNegative(sumSafeCents([currentAdjustmentCents, -neededAdjustmentCents])),
    incomeThisYear: incomeThisYear(fact, lot),
    qsbs: lot.isQsbs === true,
  };
  if ((lot.washBasisAdjustmentCents ?? 0) > 0) return { ...base, status: "skipped", reason: "wash_sale_reported" };
  if (currentAdjustmentCents === neededAdjustmentCents) return { ...base, status: "ok" };
  if (lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W" && (lot.adjustmentCents !== 0 || lot.adjustmentCode))
    return { ...base, status: "skipped", reason: "broker_adjusted" };
  if ((neededAdjustmentCents > 0 && (lot.washSaleDisallowedCents > 0 || lot.adjustmentCode === "W")) || washReplacement(lot, lots))
    return { ...base, status: "skipped", reason: "wash_sale_reported" };
  return { ...base, status: "fix" };
}

function w2Evidence(input: Pick<TaxReturnInput, "w2s">): EquityCompW2Evidence {
  const box12Sum = (code: string) =>
    sumSafeCents(
      input.w2s
        .flatMap((w2) => (w2.box12 ?? []).filter((entry) => normalizeBox12Code(entry.code) === code))
        .map((entry) => entry.amountCents),
    );
  const items = input.w2s.flatMap((w2) => w2.box14Items ?? []);
  const box14 = (plan: EquityCompPlan) =>
    sumSafeCents(items.filter((item) => BOX14_PATTERNS[plan].test(item.code)).map((item) => item.amountCents));
  return {
    box12VCents: box12Sum("V"),
    box12GGCents: box12Sum("GG"),
    box12HHCents: box12Sum("HH"),
    box14Cents: { rsu: box14("rsu"), espp: box14("espp"), iso: box14("iso"), nso: box14("nso"), "83i": box14("83i") },
  };
}

function planEvidence(w2s: TaxReturnInput["w2s"], plan: EquityCompPlan): number {
  if (plan === "nso") {
    return sumSafeCents(
      w2s.map((w2) => {
        const evidence = w2Evidence({ w2s: [w2] });
        return Math.max(evidence.box12VCents, evidence.box14Cents.nso);
      }),
    );
  }
  if (plan === "83i") {
    return sumSafeCents(
      w2s.map((w2) => {
        const evidence = w2Evidence({ w2s: [w2] });
        return Math.max(evidence.box12GGCents, evidence.box14Cents["83i"]);
      }),
    );
  }
  return w2Evidence({ w2s }).box14Cents[plan];
}

export function reconcileEquityComp(
  input: Pick<TaxReturnInput, "capitalLots" | "equityCompFacts" | "w2s">,
  excludesSpouse = false,
): EquityCompReconciliation {
  const lotIndexById = new Map<string, number>();
  input.capitalLots.forEach((lot, index) => {
    if (!lotIndexById.has(lot.id)) lotIndexById.set(lot.id, index);
  });
  const claimed = new Set<string>();
  const lots = input.equityCompFacts.map((fact) => {
    const index = lotIndexById.get(fact.lotId);
    const lot = index === undefined ? undefined : input.capitalLots[index];
    if (claimed.has(fact.lotId)) return skipped(fact, lot, index ?? -1, "duplicate_fact");
    claimed.add(fact.lotId);
    return reconcileFact(fact, lot, index ?? -1, input.capitalLots);
  });
  const fixes = lots.filter((entry) => entry.status === "fix");
  const ownerOf = (entry: EquityLotReconciliation) => {
    const owner = input.capitalLots[entry.lotIndex]?.owner;
    return owner === "primary" || owner === "spouse" ? owner : "unknown";
  };
  const counted = lots.filter((entry) => !(excludesSpouse && ownerOf(entry) === "spouse"));
  const w2 = w2Evidence(input);
  const owners = ["primary", "spouse"] as const;
  const byOwner = owners.map((owner) => input.w2s.filter((entry) => entry.owner === owner));
  const income = (plan: EquityCompPlan, owner: string) =>
    sumSafeCents(
      counted
        .filter((entry) => entry.plan === plan && entry.incomeThisYear && ownerOf(entry) === owner)
        .map((entry) => entry.ordinaryIncomeCents),
    );
  const shortfall = (plan: EquityCompPlan) => {
    const owned = owners.map((owner, index) => sumSafeCents([income(plan, owner), -planEvidence(byOwner[index] ?? [], plan)]));
    const leftover = sumSafeCents(owned.map((gap) => nonNegative(-gap)));
    return sumSafeCents([...owned.map(nonNegative), nonNegative(sumSafeCents([income(plan, "unknown"), -leftover]))]);
  };
  return {
    lots,
    fixes,
    totalOrdinaryIncomeCents: sumSafeCents(counted.map((entry) => entry.ordinaryIncomeCents)),
    totalAdjustmentChangeCents: sumSafeCents(
      fixes.map((entry) => sumSafeCents([entry.neededAdjustmentCents, -entry.currentAdjustmentCents])),
    ),
    w2,
    w2ShortfallCents: {
      rsu: shortfall("rsu"),
      espp: shortfall("espp"),
      iso: shortfall("iso"),
      nso: shortfall("nso"),
      "83i": shortfall("83i"),
    },
  };
}

export function fixedEquityLot(lot: CapitalLot, entry: EquityLotReconciliation): CapitalLot {
  const { esppOrdinaryIncomeCents: _espp, basisReductionCents: _reduction, ...withoutBasis } = lot;
  const { adjustmentCents: _adjustment, adjustmentCode: _code, ...rest } = withoutBasis;
  const otherCodes = (lot.adjustmentCode ?? "").replace(/B/g, "");
  const kept = lot.adjustmentCode === "W" ? withoutBasis : otherCodes ? { ...rest, adjustmentCode: otherCodes } : rest;
  if (entry.neededAdjustmentCents < 0) return { ...kept, esppOrdinaryIncomeCents: -entry.neededAdjustmentCents };
  if (entry.neededAdjustmentCents === 0) return kept;
  return { ...kept, basisReductionCents: entry.neededAdjustmentCents };
}

export function applyEquityCompFixes<T extends Pick<TaxReturnInput, "capitalLots" | "equityCompFacts" | "w2s">>(
  input: T,
  factIds?: ReadonlySet<string>,
): T {
  const fixes = reconcileEquityComp(input).fixes.filter((entry) => !factIds || factIds.has(entry.factId));
  if (fixes.length === 0) return input;
  const capitalLots = [...input.capitalLots];
  for (const entry of fixes) {
    const lot = capitalLots[entry.lotIndex];
    if (lot) capitalLots[entry.lotIndex] = fixedEquityLot(lot, entry);
  }
  return { ...input, capitalLots };
}

export function equityCompWarnings(
  input: Pick<TaxReturnInput, "capitalLots" | "equityCompFacts" | "w2s">,
  excludesSpouse = false,
): EngineWarning[] {
  const w2Only = w2Evidence({ w2s: excludesSpouse ? input.w2s.filter((w) => w.owner !== "spouse") : input.w2s });
  const lotById = new Map(input.capitalLots.map((lot) => [lot.id, lot]));
  const activeFacts = excludesSpouse
    ? input.equityCompFacts.filter((f) => lotById.get(f.lotId)?.owner !== "spouse")
    : input.equityCompFacts;
  const lotAcquiredById = new Map(input.capitalLots.map((lot) => [lot.id, lot.dateAcquired]));
  const section83iWarnings = section83iW2Warnings(w2Only.box12GGCents, w2Only.box12HHCents, activeFacts, lotAcquiredById);
  if (input.equityCompFacts.length === 0) return section83iWarnings;
  const result = reconcileEquityComp(input, excludesSpouse);
  const owned = result.fixes.filter((entry) => !(excludesSpouse && input.capitalLots[entry.lotIndex]?.owner === "spouse"));
  const fixes = owned.map((entry): EngineWarning => {
    const direction =
      entry.doubleTaxedCents > 0
        ? `The reported basis leaves ${formatUsd(entry.doubleTaxedCents)} of W-2 income taxed twice.`
        : `The reported basis is ${formatUsd(sumSafeCents([entry.neededAdjustmentCents, -entry.currentAdjustmentCents]))} too high.`;
    return {
      code: "EQUITY_COMP_BASIS_MISMATCH",
      message: `${EQUITY_PLAN_LABEL[entry.plan]} lot ${entry.lotId}: broker basis ${formatUsd(entry.reportedBasisCents)}, correct basis ${formatUsd(entry.correctBasisCents)} (cost ${formatUsd(entry.actualCostCents)} plus ordinary income ${formatUsd(entry.ordinaryIncomeCents)}). ${direction} Apply the Form 8949 Code B adjustment of ${formatUsd(entry.neededAdjustmentCents)}.`,
      target: { group: "capitalLots", index: entry.lotIndex, field: "costBasisCents" },
    };
  });
  const review = result.lots.flatMap((entry): EngineWarning[] => {
    const lot = input.capitalLots[entry.lotIndex];
    if (!lot || entry.status !== "skipped" || (excludesSpouse && lot.owner === "spouse")) return [];
    if (entry.reason !== "wash_sale_reported" && entry.reason !== "broker_adjusted") return [];
    if (entry.reason === "broker_adjusted" && (lot.adjustmentCode ?? "").includes("W")) return [];
    const gap = sumSafeCents([entry.neededAdjustmentCents, -entry.currentAdjustmentCents, -(lot.washBasisAdjustmentCents ?? 0)]);
    if (gap === 0) return [];
    const why = entry.reason === "broker_adjusted" ? "the broker reported its own adjustment" : "a wash sale touches it";
    return [
      {
        code: "EQUITY_COMP_BASIS_MISMATCH",
        message: `${EQUITY_PLAN_LABEL[entry.plan]} lot ${entry.lotId}: broker basis ${formatUsd(entry.reportedBasisCents)}, correct basis ${formatUsd(entry.correctBasisCents)} (cost ${formatUsd(entry.actualCostCents)} plus ordinary income ${formatUsd(entry.ordinaryIncomeCents)}). It was not changed because ${why}. Check this lot's basis by hand.`,
        target: { group: "capitalLots", index: entry.lotIndex, field: "costBasisCents" },
      },
    ];
  });
  return [...section83iWarnings, ...fixes, ...review, ...equityCompShortfallWarnings(result.w2ShortfallCents)];
}
