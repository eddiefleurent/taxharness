import { buildCapitalLotContext, type CapitalLotContext } from "./capital-lot-context.js";
import { form8949AdjustmentCents, form8949GainLossCents } from "./core/capital-adjustments.js";
import type { EngineWarning } from "./core/engine-warning.js";
import { isInheritedDate } from "./core/guards.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { CapitalAcquisition, CapitalLot, TaxReturnInput } from "./core/schemas.js";
import {
  type Form1099DADuplicateDisposal,
  type Form1099DAMissingBasisLot,
  type Form1099DAProceedsMismatch,
  form1099DAAssetKey,
  reconcileForm1099DA,
} from "./form-1099-da-reconcile.js";
import { dayNumber } from "./holding-period.js";
import { applyWashSaleChainsWithContext, shareOfCents, type WashSaleChainLink, type WashSaleChainResult } from "./wash-sale-chains.js";
import { type CrossAccountWashSaleMatch, matchParsedCrossAccountGroup, SHARE_SCALE } from "./wash-sale-ledger.js";
import { washSaleRolloverWarnings } from "./wash-sale-rollover.js";

const SPECIAL_VARIOUS = /^various$/i;

function capitalDateWarningsFromDays(
  lot: CapitalLot,
  acquired: number | undefined,
  sold: number | undefined,
  index?: number,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const target = index !== undefined ? { group: "capitalLots" as const, index } : { section: "review-group-capitalLots" };
  const acquiredTrimmed = lot.dateAcquired?.trim();
  if (acquired === undefined && acquiredTrimmed && !SPECIAL_VARIOUS.test(acquiredTrimmed) && !isInheritedDate(acquiredTrimmed)) {
    warnings.push({
      code: "CAPITAL_LOT_INVALID_DATE",
      message: `Capital lot (${lot.id}): invalid acquired date; correct before filing.`,
      target,
    });
  }
  const soldTrimmed = lot.dateSold?.trim();
  if (sold === undefined && soldTrimmed && !SPECIAL_VARIOUS.test(soldTrimmed)) {
    warnings.push({
      code: "CAPITAL_LOT_INVALID_DATE",
      message: `Capital lot (${lot.id}): invalid sold date; correct before filing.`,
      target,
    });
  }
  if (acquired !== undefined && sold !== undefined && acquired > sold) {
    warnings.push({
      code: "CAPITAL_LOT_DATE_ORDER",
      message: `Capital lot (${lot.id}): acquisition date ${lot.dateAcquired} is after sale date ${lot.dateSold}.`,
      target,
    });
  }
  return warnings;
}

export function capitalDateWarnings(
  lot: CapitalLot,
  index?: number,
  preparsed?: { acquiredDay: number | undefined; soldDay: number | undefined },
): EngineWarning[] {
  const acquired = preparsed ? preparsed.acquiredDay : dayNumber(lot.dateAcquired);
  const sold = preparsed ? preparsed.soldDay : dayNumber(lot.dateSold);
  return capitalDateWarningsFromDays(lot, acquired, sold, index);
}

function shareText(match: CrossAccountWashSaleMatch): string {
  const shares =
    match.matchedMicroShares === undefined
      ? ""
      : ` Matched ${Number((match.matchedMicroShares / SHARE_SCALE).toFixed(6))} replacement share(s).`;
  const estimate = match.quantityEstimated ? " Share quantity is missing on a lot, so the whole remaining loss is assumed covered." : "";
  return `${shares}${estimate}`;
}

function lotTarget(lotIndexById: ReadonlyMap<string, number>, lotId: string, field?: string): EngineWarning["target"] {
  const index = lotIndexById.get(lotId);
  if (index === undefined) return { section: "review-group-capitalLots" };
  return field ? { group: "capitalLots", index, field } : { group: "capitalLots", index };
}

function washSaleWarning(match: CrossAccountWashSaleMatch, lotIndexById: ReadonlyMap<string, number>, partial: boolean): EngineWarning {
  const rest = partial ? " Part of this loss is already applied as a wash sale, so this estimate covers only the remaining shares." : "";
  const ira = match.permanentDisallowance
    ? " An IRA or Roth IRA replacement may permanently disallow the loss under Rev. Rul. 2008-5."
    : "";
  const replacement =
    match.replacementSource === "acquisition" ? `acquisition event ${match.replacementLotId}` : `lot ${match.replacementLotId}`;
  return {
    code: "CROSS_ACCOUNT_WASH_SALE_POSSIBLE",
    message: `Possible wash sale for ${match.securityKey}: loss lot ${match.lossLotId} sold ${match.lossSoldDate}; ${replacement} acquired ${match.replacementAcquiredDate}.${shareText(match)} Estimated disallowed loss ${formatUsd(match.disallowedLossCents)}.${rest} Review account ownership, substantially identical securities and shares.${replacementSourceNote(match)}${ira}`,
    target: lotTarget(lotIndexById, match.lossLotId, "washSaleDisallowedCents"),
  };
}

function replacementSourceNote(match: CrossAccountWashSaleMatch): string {
  return match.replacementSource === "acquisition"
    ? " This match uses an explicit acquisition event and does not change the broker-reported Form 8949 totals."
    : "";
}

function washSaleChainWarning(link: WashSaleChainLink, lotIndexById: ReadonlyMap<string, number>): EngineWarning {
  const replacement = link.replacementSource === "acquisition" ? `acquisition event ${link.replacementId}` : `lot ${link.replacementId}`;
  const shares = Number((link.matchedMicroShares / SHARE_SCALE).toFixed(6));
  const effect = link.permanentDisallowance
    ? "The replacement is in an IRA or Roth IRA, so the loss is permanently disallowed under Rev. Rul. 2008-5 and adds no basis."
    : `The disallowed loss is added to the replacement basis and its holding period now starts ${link.tackedAcquiredDate}.${link.replacementSource === "acquisition" ? " The replacement is still held, so the basis carries forward." : ""}`;
  return {
    code: "WASH_SALE_CHAIN_APPLIED",
    message: `Wash sale applied for ${link.securityKey}: loss lot ${link.lossLotId} sold ${link.lossSoldDate}; ${replacement} acquired ${link.replacementAcquiredDate} covers ${shares} share(s). Disallowed loss ${formatUsd(link.disallowedLossCents)}. ${effect}`,
    target: lotTarget(lotIndexById, link.lossLotId),
  };
}

export function washSaleChainComplexityWarning(): EngineWarning {
  return {
    code: "WASH_SALE_CHAIN_COMPLEXITY_LIMIT",
    message:
      "Wash-sale chaining stopped after reaching the safety complexity limit; remaining cross-account wash sales were not automatically chained. Review Schedule D and Form 8949 manually before filing.",
    target: { section: "review-group-capitalLots" },
  };
}

function form1099DADuplicateWarning(entry: Form1099DADuplicateDisposal, lotIndexById: ReadonlyMap<string, number>): EngineWarning {
  return {
    code: "FORM_1099_DA_DUPLICATE_DISPOSAL",
    message: `Possible duplicate digital-asset disposal for ${entry.assetKey} sold ${entry.dateSold}: Form 1099-DA lot ${entry.reportedLotId} (${formatUsd(entry.reportedProceedsCents)}) matches CSV/wallet lot ${entry.csvLotId} (${formatUsd(entry.csvProceedsCents)}). Importing both without merging double-counts gross proceeds.`,
    target: lotTarget(lotIndexById, entry.reportedLotId),
  };
}

function form1099DAMismatchWarning(entry: Form1099DAProceedsMismatch, lotIndexById: ReadonlyMap<string, number>): EngineWarning {
  return {
    code: "FORM_1099_DA_PROCEEDS_MISMATCH",
    message: `Form 1099-DA proceeds mismatch for ${entry.assetKey} sold ${entry.dateSold}: Form 1099-DA lot ${entry.reportedLotId} (${formatUsd(entry.reportedProceedsCents)}) differs from CSV/wallet lot ${entry.csvLotId} (${formatUsd(entry.csvProceedsCents)}) by ${formatUsd(entry.proceedsDiffCents)}. Reconcile gross proceeds before filing.`,
    target: lotTarget(lotIndexById, entry.reportedLotId, "proceedsCents"),
  };
}

function form1099DAMissingBasisWarning(entry: Form1099DAMissingBasisLot, lotIndexById: ReadonlyMap<string, number>): EngineWarning {
  const sold = entry.dateSold ? ` sold ${entry.dateSold}` : "";
  return {
    code: "FORM_1099_DA_MISSING_BASIS",
    message: `Form 1099-DA lot ${entry.lotId} (${entry.assetKey}, ${entry.broker}${sold}) reports ${formatUsd(entry.proceedsCents)} in gross proceeds with zero cost basis and noncovered status. TY2025 Form 1099-DA reports gross proceeds without cost basis, so 100% of proceeds would be taxed unless cost basis is supplied.`,
    target: lotTarget(lotIndexById, entry.lotId, "costBasisCents"),
  };
}

function unreportedCryptoMissingBasisWarning(entry: Form1099DAMissingBasisLot, lotIndexById: ReadonlyMap<string, number>): EngineWarning {
  const sold = entry.dateSold ? ` sold ${entry.dateSold}` : "";
  return {
    code: "FORM_1099_DA_MISSING_BASIS",
    message: `Digital-asset lot ${entry.lotId} (${entry.assetKey}, ${entry.broker}${sold}) reports ${formatUsd(entry.proceedsCents)} in gross proceeds with zero cost basis and missing acquisition date. Supply the acquisition date and cost basis so 100% of proceeds are not taxed as short-term gain.`,
    target: lotTarget(lotIndexById, entry.lotId, "costBasisCents"),
  };
}

export function nondividendDistributionWarnings(form1099Divs: TaxReturnInput["form1099Divs"], excludesSpouse = false): EngineWarning[] {
  return form1099Divs.flatMap((form, index) => {
    const cents = form.box3NondividendDistributionsCents ?? 0;
    if (cents <= 0 || (excludesSpouse && form.owner === "spouse")) return [];
    return [
      {
        code: "FORM_1099DIV_NONDIVIDEND_DISTRIBUTION",
        message: `Form 1099-DIV from ${form.payer} reports ${formatUsd(cents)} in Box 3 nondividend distributions (return of capital). Reduce your cost basis in the underlying shares by this amount; any excess over basis is a capital gain to report on Form 8949 and Schedule D. TaxHarness does not adjust basis or compute this gain automatically.`,
        target: { group: "form1099Divs" as const, index, field: "box3NondividendDistributionsCents" },
      },
    ];
  });
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function capitalWarningsWithContext(
  context: CapitalLotContext,
  excludesSpouse = false,
  precomputedChain?: WashSaleChainResult,
): EngineWarning[] {
  const { lotIndexById, lots: parsedLots } = context;
  const form1099DA = context.hasCryptoLots ? reconcileForm1099DA(context.rawLots) : undefined;
  const chain = precomputedChain ?? applyWashSaleChainsWithContext(context);
  const linked = new Set(chain.links.map((link) => `${link.lossLotId}\0${link.replacementSource}\0${link.replacementId}`));
  const exact = (match: CrossAccountWashSaleMatch) =>
    linked.has(`${match.lossLotId}\0${match.replacementSource}\0${match.replacementLotId}`);
  const matchedByLoss = new Map<string, number>();
  for (const link of chain.links) {
    matchedByLoss.set(link.lossLotId, sumSafeCents([matchedByLoss.get(link.lossLotId) ?? 0, link.matchedMicroShares]));
  }
  const parsedAt = (index: number | undefined) => (index === undefined ? undefined : parsedLots[index]);
  const settled = (id: string) => {
    const units = parsedAt(lotIndexById.get(id))?.units;
    return units !== undefined && (matchedByLoss.get(id) ?? 0) >= units;
  };
  const left = new Map<string, number>();
  const advisory: Array<{ match: CrossAccountWashSaleMatch; partial: boolean }> = [];
  if (!context.singleLedgerAccount) {
    const keys = [...context.securityGroups.keys()].sort(compareText);
    for (const key of keys) {
      const group = context.securityGroups.get(key);
      if (group === undefined || group.singleLedgerAccount) continue;
      let hasUnsettledLoss = false;
      for (const entry of group.lots) {
        const { lot, soldDay } = entry;
        if (
          lot.isMarkToMarket === true ||
          soldDay === undefined ||
          lot.washSaleDisallowedCents !== 0 ||
          lot.adjustmentCode?.includes("W")
        ) {
          continue;
        }
        const economic = form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot));
        if (economic < 0 && !settled(lot.id)) {
          hasUnsettledLoss = true;
          break;
        }
      }
      if (!hasUnsettledLoss) continue;
      for (const match of matchParsedCrossAccountGroup(key, group.lots, group.acquisitions)) {
        if (exact(match) || settled(match.lossLotId)) continue;
        const chained = matchedByLoss.get(match.lossLotId) ?? 0;
        const parsed = parsedAt(lotIndexById.get(match.lossLotId));
        if (chained === 0 || match.matchedMicroShares === undefined || parsed === undefined) {
          advisory.push({ match, partial: false });
          continue;
        }
        const open = left.get(match.lossLotId) ?? sumSafeCents([parsed.units ?? 0, -chained]);
        const units = Math.min(open, match.matchedMicroShares);
        left.set(match.lossLotId, open - units);
        if (units <= 0) continue;
        const disallowedLossCents = shareOfCents(match.disallowedLossCents, units, match.matchedMicroShares);
        const basisAdjustmentCents = match.permanentDisallowance ? 0 : disallowedLossCents;
        advisory.push({ match: { ...match, matchedMicroShares: units, disallowedLossCents, basisAdjustmentCents }, partial: true });
      }
    }
  }
  const ownerOf = (id: string) => parsedAt(lotIndexById.get(id))?.lot.owner;
  const shown = chain.links.filter(
    (link) =>
      !excludesSpouse ||
      ownerOf(link.lossLotId) !== "spouse" ||
      (link.replacementSource === "lot" && ownerOf(link.replacementId) !== "spouse"),
  );
  const warnings: EngineWarning[] = [];
  for (const parsed of parsedLots) {
    for (const w of capitalDateWarningsFromDays(parsed.lot, parsed.acquiredDay, parsed.soldDay, parsed.index)) {
      warnings.push(w);
    }
  }
  for (const link of shown) warnings.push(washSaleChainWarning(link, lotIndexById));
  if (chain.truncated) warnings.push(washSaleChainComplexityWarning());
  if (chain.rollover) warnings.push(...washSaleRolloverWarnings(chain.rollover, lotIndexById));
  for (const { match, partial } of advisory) warnings.push(washSaleWarning(match, lotIndexById, partial));
  if (form1099DA) {
    for (const entry of form1099DA.duplicateDisposals) warnings.push(form1099DADuplicateWarning(entry, lotIndexById));
    for (const entry of form1099DA.proceedsMismatches) warnings.push(form1099DAMismatchWarning(entry, lotIndexById));
    for (const entry of form1099DA.missingBasisLots) warnings.push(form1099DAMissingBasisWarning(entry, lotIndexById));
    const missingBasisIds = new Set(form1099DA.missingBasisLots.map((entry) => entry.lotId));
    const unreportedMissingBasis = context.rawLots
      .filter(
        (lot) =>
          (!excludesSpouse || lot.owner !== "spouse") &&
          lot.source === "crypto" &&
          lot.reportedOn1099B === false &&
          lot.proceedsCents > 0 &&
          lot.costBasisCents === 0 &&
          lot.basisAcquisitionId === undefined &&
          !lot.dateAcquired?.trim() &&
          !missingBasisIds.has(lot.id),
      )
      .map((lot) => ({
        assetKey: form1099DAAssetKey(lot),
        dateSold: lot.dateSold ?? "",
        lotId: lot.id,
        broker: lot.broker,
        proceedsCents: lot.proceedsCents,
      }))
      .sort(
        (a, b) =>
          compareText(a.assetKey, b.assetKey) ||
          compareText(a.dateSold, b.dateSold) ||
          a.proceedsCents - b.proceedsCents ||
          compareText(a.lotId, b.lotId),
      );
    for (const entry of unreportedMissingBasis) warnings.push(unreportedCryptoMissingBasisWarning(entry, lotIndexById));
  }
  return warnings;
}

export function capitalWarnings(
  lots: CapitalLot[],
  acquisitions: readonly CapitalAcquisition[] = [],
  excludesSpouse = false,
  precomputedChain?: WashSaleChainResult,
): EngineWarning[] {
  return capitalWarningsWithContext(buildCapitalLotContext(lots, acquisitions), excludesSpouse, precomputedChain);
}
