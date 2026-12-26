import { withholdingOnFirstPiece } from "./core/capital-lot-withholding.js";
import type { EngineWarning } from "./core/engine-warning.js";
import { expectDefined, formatUsd, sumSafeCents } from "./core/money.js";
import type { CapitalLot, TaxReturnInput } from "./core/schemas.js";
import { dayNumber, inferHoldingPeriod } from "./holding-period.js";
import { shareOfCents } from "./wash-sale-holdings.js";
import { isIraAccountType, SHARE_SCALE, shareUnits, washSaleSecurityKey } from "./wash-sale-ledger.js";

export interface PriorDeferredWash {
  acquisitionId: string;
  lossLotId: string;
  securityKey: string;
  microShares: number;
  basisAdjustmentCents: number;
  tackedAcquiredDate: string;
  replacementAcquiredDate?: string | undefined;
  originYear?: number | undefined;
}

interface WashRolloverApplication {
  lotId: string;
  pieceId: string;
  acquisitionId: string;
  lossLotId: string;
  securityKey: string;
  microShares: number;
  basisAdjustmentCents: number;
  tackedAcquiredDate: string;
  term: "short" | "long";
}

interface WashRolloverHold {
  lotId: string;
  entry: PriorDeferredWash;
  reason: "broker_adjusted" | "missing_replacement_date";
}

export interface WashSaleRolloverSummary {
  applied: WashRolloverApplication[];
  remaining: PriorDeferredWash[];
  held: WashRolloverHold[];
  appliedBasisAdjustmentCents: number;
  remainingDeferredBasisCents: number;
  heldBasisCents: number;
}

interface WashSaleRolloverResult extends WashSaleRolloverSummary {
  lots: CapitalLot[];
}

const ROLLOVER_PIECE = /#rollover-\d+$/;

interface OpenEntry {
  entry: PriorDeferredWash;
  order: number;
  replacementDay: number | undefined;
  takenMicro: number;
  allocatedCents: number;
}

interface Take {
  open: OpenEntry;
  units: number;
  cents: number;
}

function splitCents(total: number, parts: readonly number[], whole: number): number[] {
  let cumulative = 0;
  let allocated = 0;
  return parts.map((part) => {
    cumulative += part;
    const next = shareOfCents(total, cumulative, whole);
    const piece = sumSafeCents([next, -allocated]);
    allocated = next;
    return piece;
  });
}

export function priorDeferredWash(input: Pick<TaxReturnInput, "carryoverLedger" | "taxYear">): PriorDeferredWash[] {
  const ledger = input.carryoverLedger;
  if (!ledger || ledger.sourceYear >= input.taxYear) return [];
  return ledger.entries.flatMap((row) =>
    row.kind === "wash" && row.wash ? [{ ...row.wash, basisAdjustmentCents: row.amountCents, originYear: row.originYear }] : [],
  );
}

function brokerAdjusted(lot: CapitalLot): boolean {
  return (
    (lot.washBasisAdjustmentCents ?? 0) > 0 ||
    lot.washSaleDisallowedCents > 0 ||
    lot.adjustmentCents !== undefined ||
    /[BW]/.test(lot.adjustmentCode ?? "")
  );
}

function candidate(lot: CapitalLot, open: OpenEntry): boolean {
  return (
    open.replacementDay !== undefined &&
    !ROLLOVER_PIECE.test(lot.id) &&
    open.takenMicro < open.entry.microShares &&
    washSaleSecurityKey(lot) === open.entry.securityKey.trim().toUpperCase() &&
    dayNumber(lot.dateAcquired) === open.replacementDay &&
    (lot.basisAcquisitionId === undefined || lot.basisAcquisitionId === open.entry.acquisitionId)
  );
}

function take(open: OpenEntry, units: number): number {
  const { microShares, basisAdjustmentCents } = open.entry;
  const taken = open.takenMicro + units;
  const cents = sumSafeCents([shareOfCents(basisAdjustmentCents, taken, microShares), -open.allocatedCents]);
  open.takenMicro = taken;
  open.allocatedCents = sumSafeCents([open.allocatedCents, cents]);
  return cents;
}

function pieceLots(lot: CapitalLot, units: number, takes: readonly Take[], suffix: (n: number) => string): CapitalLot[] {
  const used = sumSafeCents(takes.map((t) => t.units));
  const parts = used < units ? [...takes.map((t) => t.units), units - used] : takes.map((t) => t.units);
  const whole = parts.length === 1;
  const proceeds = splitCents(lot.proceedsCents, parts, units);
  const basis = splitCents(lot.costBasisCents, parts, units);
  const espp = lot.esppOrdinaryIncomeCents === undefined ? undefined : splitCents(lot.esppOrdinaryIncomeCents, parts, units);
  const reduction = lot.basisReductionCents === undefined ? undefined : splitCents(lot.basisReductionCents, parts, units);
  return parts.map((part, i) => {
    const t = takes[i];
    const sold = lot.dateSold ?? "";
    const tacked = t?.open.entry.tackedAcquiredDate;
    const term = tacked === undefined ? lot.term : (inferHoldingPeriod(tacked, sold) ?? lot.term);
    return {
      ...withholdingOnFirstPiece(lot, i),
      id: i === 0 ? lot.id : suffix(i + 1),
      quantity: whole ? lot.quantity : part / SHARE_SCALE,
      proceedsCents: expectDefined(proceeds[i]),
      costBasisCents: expectDefined(basis[i]),
      term,
      ...(t && { dateAcquired: t.open.entry.tackedAcquiredDate, washBasisAdjustmentCents: t.cents }),
      ...(espp && { esppOrdinaryIncomeCents: expectDefined(espp[i]) }),
      ...(reduction && { basisReductionCents: expectDefined(reduction[i]) }),
    };
  });
}

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareLots(a: { lot: CapitalLot; index: number }, b: { lot: CapitalLot; index: number }): number {
  return (dayNumber(a.lot.dateSold) ?? 0) - (dayNumber(b.lot.dateSold) ?? 0) || a.index - b.index;
}

export function applyWashSaleRollover(lots: readonly CapitalLot[], deferred: readonly PriorDeferredWash[]): WashSaleRolloverResult {
  const opens: OpenEntry[] = deferred
    .map((entry, order) => ({ entry, order, replacementDay: dayNumber(entry.replacementAcquiredDate), takenMicro: 0, allocatedCents: 0 }))
    .sort(
      (a, b) =>
        (a.replacementDay ?? 0) - (b.replacementDay ?? 0) ||
        byText(a.entry.acquisitionId, b.entry.acquisitionId) ||
        byText(a.entry.lossLotId, b.entry.lossLotId) ||
        a.order - b.order,
    );
  const held: WashRolloverHold[] = [];
  const applied: WashRolloverApplication[] = [];
  const out = [...lots];
  const extras: CapitalLot[] = [];
  const sold = lots
    .map((lot, index) => ({ lot, index }))
    .filter(({ lot }) => lot.dateSold !== undefined && lot.source !== "crypto" && !isIraAccountType(lot.accountType))
    .sort(compareLots);
  for (const { lot, index } of sold) {
    const units = shareUnits(lot.quantity);
    if (units === undefined) continue;
    const matches = opens.filter((open) => candidate(lot, open));
    if (!matches.length) continue;
    const takes: Take[] = [];
    let left = units;
    for (const open of matches) {
      if (left === 0) break;
      const units = Math.min(left, open.entry.microShares - open.takenMicro);
      takes.push({ open, units, cents: take(open, units) });
      left -= units;
    }
    if (brokerAdjusted(lot)) {
      for (const t of takes)
        held.push({
          lotId: lot.id,
          entry: { ...t.open.entry, microShares: t.units, basisAdjustmentCents: t.cents },
          reason: "broker_adjusted",
        });
      continue;
    }
    const pieces = pieceLots(lot, units, takes, (n) => `${lot.id}#rollover-${n}`);
    const [first, ...rest] = pieces;
    if (first === undefined) continue;
    out[index] = first;
    extras.push(...rest);
    takes.forEach((t, i) => {
      const piece = pieces[i];
      if (!piece) return;
      const { acquisitionId, lossLotId, securityKey, tackedAcquiredDate } = t.open.entry;
      const basisAdjustmentCents = t.cents;
      applied.push({
        lotId: lot.id,
        pieceId: piece.id,
        acquisitionId,
        lossLotId,
        securityKey,
        microShares: t.units,
        basisAdjustmentCents,
        tackedAcquiredDate,
        term: piece.term,
      });
    });
  }
  const remaining: PriorDeferredWash[] = [];
  for (const open of opens) {
    if (open.replacementDay === undefined) held.push({ lotId: "", entry: open.entry, reason: "missing_replacement_date" });
    const microShares = open.entry.microShares - open.takenMicro;
    if (microShares <= 0) continue;
    const basisAdjustmentCents = sumSafeCents([open.entry.basisAdjustmentCents, -open.allocatedCents]);
    remaining.push({ ...open.entry, microShares, basisAdjustmentCents });
  }
  return {
    lots: [...out, ...extras],
    applied,
    remaining,
    held,
    appliedBasisAdjustmentCents: sumSafeCents(applied.map((a) => a.basisAdjustmentCents)),
    remainingDeferredBasisCents: sumSafeCents(remaining.map((r) => r.basisAdjustmentCents)),
    heldBasisCents: sumSafeCents(held.filter((h) => h.reason === "broker_adjusted").map((h) => h.entry.basisAdjustmentCents)),
  };
}

export function washSaleRolloverWarnings(summary: WashSaleRolloverSummary, lotIndexById: ReadonlyMap<string, number>): EngineWarning[] {
  const target = (lotId: string): EngineWarning["target"] => {
    const index = lotIndexById.get(lotId);
    return index === undefined ? { section: "review-group-capitalLots" } : { group: "capitalLots", index };
  };
  const warnings: EngineWarning[] = summary.applied.map((a) => ({
    code: "WASH_SALE_ROLLOVER_APPLIED",
    message: `Prior-year deferred wash-sale basis applied for ${a.securityKey}: lot ${a.pieceId} covers ${Number((a.microShares / SHARE_SCALE).toFixed(6))} share(s), adds ${formatUsd(a.basisAdjustmentCents)} to basis (Form 8949 code B) and its holding period now starts ${a.tackedAcquiredDate}. Confirm the broker did not already include it.`,
    target: target(a.lotId),
  }));
  for (const h of summary.held)
    warnings.push({
      code: "WASH_SALE_ROLLOVER_REVIEW",
      message:
        h.reason === "broker_adjusted"
          ? `Prior-year deferred wash-sale basis of ${formatUsd(h.entry.basisAdjustmentCents)} for ${h.entry.securityKey} matches lot ${h.lotId}, which already has a broker or manual adjustment. It was not added again; confirm the reported basis includes it.`
          : `Prior-year deferred wash-sale basis of ${formatUsd(h.entry.basisAdjustmentCents)} for ${h.entry.securityKey} has no replacement acquisition date, so it cannot be matched to a sale. It carries forward unchanged.`,
      target: h.lotId ? target(h.lotId) : { section: "review-group-capitalLots" },
    });
  return warnings;
}
