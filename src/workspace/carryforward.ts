import {
  buildCarryforwardFromReturn,
  type CarryforwardHydrationExtras,
  extractScalarsFromLedger,
  extractVintagesFromLedger,
  type ForeignTaxVintageDraft,
  type PriorYearCarryforward,
  parsePriorYearCarryforward,
  rejectedExtrasWarnings,
  stripCarryforwardExtras,
} from "../parsers/carryforward.js";
import { parseReturnJson } from "../security/json-guard.js";
import { hydrateCarryovers } from "../tax/carryover-hydration.js";
import { type CarryoverLedger, type CarryRow, FTC_BASKET_KINDS } from "../tax/core/index.js";
import { formatUsd, sumSafeCents } from "../tax/core/money.js";
import type { TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { PriorYearCarryoverExtract } from "../tax/filed-packet-evidence.js";
import type { TaxCalculationResult } from "../tax/results.js";

const LEDGER_REVIEW_WARNING = "Imported prior-year carryforward balances require review before filing.";
const CHARITY_AGGREGATE_CONFLICT_WARNING =
  "Imported charitable contribution carryover total differs from existing detailed ledger rows. Existing dated and categorized rows were kept for review.";
const PASSIVE_AGGREGATE_CONFLICT_WARNING =
  "Imported passive activity loss carryover total differs from existing detailed ledger rows. Existing activity-level rows were kept for review.";
const CLEARED_LEDGER_LOSS_WARNING =
  "An explicit zero loss carryover cleared conflicting positive entries in the supplied carryover ledger. Verify the ledger before filing.";

function isCharityKind(kind: CarryRow["kind"]): boolean {
  return kind === "charityCash" || kind === "charityNonCash" || kind === "charityConservation";
}

function reconcileAggregateRow(
  merged: CarryRow[],
  row: CarryRow,
  matches: (entry: CarryRow) => boolean,
  conflictWarning: string,
  warnings: string[],
): boolean {
  const matched = merged.filter(matches);
  if (matched.length === 0) return false;
  const total = sumSafeCents(matched.map((entry) => entry.amountCents));
  if (total === row.amountCents) return true;
  warnings.push(conflictWarning);
  return true;
}

function mergeLedgerEntries(
  existing: readonly CarryRow[],
  incoming: readonly CarryRow[],
  clearedKinds: ReadonlySet<CarryRow["kind"]> = new Set(),
): { entries: CarryRow[]; warnings: string[] } {
  const merged = existing.filter((entry) => !clearedKinds.has(entry.kind));
  const warnings: string[] = [];
  const claimed = new Set<number>();
  const initialLength = merged.length;
  for (const row of incoming) {
    let exactIndex = -1;
    for (let i = 0; i < initialLength; i++) {
      const entry = merged[i];
      if (
        entry &&
        !claimed.has(i) &&
        entry.kind === row.kind &&
        entry.originYear === row.originYear &&
        entry.source === row.source &&
        entry.lossCategory === row.lossCategory
      ) {
        exactIndex = i;
        break;
      }
    }
    if (exactIndex >= 0) {
      merged[exactIndex] = row;
      claimed.add(exactIndex);
      continue;
    }
    if (
      row.kind === "charityCash" &&
      row.originYear === undefined &&
      row.source === undefined &&
      reconcileAggregateRow(merged, row, (entry) => isCharityKind(entry.kind), CHARITY_AGGREGATE_CONFLICT_WARNING, warnings)
    ) {
      continue;
    }
    if (
      row.kind === "passive" &&
      row.originYear === undefined &&
      row.source === undefined &&
      reconcileAggregateRow(merged, row, (entry) => entry.kind === "passive", PASSIVE_AGGREGATE_CONFLICT_WARNING, warnings)
    ) {
      continue;
    }
    merged.push(row);
  }
  return { entries: merged, warnings };
}

function buildCarryoverLedgerEntries(carryforward: PriorYearCarryforwardSummary, vintages?: readonly ForeignTaxVintageDraft[]): CarryRow[] {
  const entries: CarryRow[] = [];
  const push = (kind: CarryRow["kind"], amountCents: number | undefined) => {
    if (amountCents && amountCents > 0) entries.push({ kind, amountCents, provenance: "user_attested" });
  };
  push("shortTerm", carryforward.shortTermLossCarryforwardCents);
  push("longTerm", carryforward.longTermLossCarryforwardCents);
  push("qbi", carryforward.qbiLossCarryforwardCents);
  push("sstb", carryforward.qbiSstbLossCarryforwardCents);
  push("amt", carryforward.amtCreditCarryforwardCents);
  push("ira", carryforward.traditionalIraBasisCarryforwardCents);
  push("spouseIra", carryforward.spouseForm8606BasisCarryforwardCents);
  push("passive", carryforward.passiveActivityLossCarryforwardCents);
  push("charityCash", carryforward.charitableContributionCarryoverCents);
  for (const vintage of vintages ?? []) {
    if (vintage.amountCents <= 0) continue;
    entries.push({
      kind: FTC_BASKET_KINDS[vintage.basket],
      amountCents: vintage.amountCents,
      originYear: vintage.taxYear,
      provenance: "user_attested",
    });
  }
  return entries;
}

export { CARRYFORWARD_SCHEMA_VERSION } from "../parsers/carryforward.js";

export type PriorYearCarryforwardSummary = PriorYearCarryforward;

type CarryforwardImportResult =
  | { ok: true; nextInput: TaxReturnInputDraft; carryforward: PriorYearCarryforwardSummary; summary: string; warnings: string[] }
  | { ok: false; error: string };

export function parseCarryforwardPayload(raw: unknown): { carryforward: PriorYearCarryforwardSummary; warnings: string[] } {
  if (typeof raw === "string") {
    throw new Error("Prior-year carryforward payload must be a JSON object");
  }
  const { carryforward, warnings } = parsePriorYearCarryforward(raw);
  return { carryforward, warnings };
}

export function carryforwardFromResult(result: TaxCalculationResult): PriorYearCarryforwardSummary {
  return buildCarryforwardFromReturn(result);
}

function carryforwardExportFilename(result: TaxCalculationResult): string {
  return `taxharness-carryforward-${result.federal.taxYear}-to-${result.federal.taxYear + 1}.json`;
}

export function buildCarryforwardExport(result: TaxCalculationResult): { json: string; filename: string } {
  return { json: `${JSON.stringify(carryforwardFromResult(result), null, 2)}\n`, filename: carryforwardExportFilename(result) };
}

function summaryParts(carryforward: PriorYearCarryforwardSummary): string[] {
  const parts: string[] = [];
  const iraBasis = carryforward.traditionalIraBasisCarryforwardCents ?? 0;
  const spouseIraBasis = carryforward.spouseForm8606BasisCarryforwardCents ?? 0;
  if (carryforward.shortTermLossCarryforwardCents > 0)
    parts.push(`ST capital loss ${formatUsd(carryforward.shortTermLossCarryforwardCents)}`);
  if (carryforward.longTermLossCarryforwardCents > 0)
    parts.push(`LT capital loss ${formatUsd(carryforward.longTermLossCarryforwardCents)}`);
  if (carryforward.qbiLossCarryforwardCents > 0) parts.push(`QBI loss ${formatUsd(carryforward.qbiLossCarryforwardCents)}`);
  const qbiSstbLoss = carryforward.qbiSstbLossCarryforwardCents ?? 0;
  if (qbiSstbLoss > 0) parts.push(`SSTB QBI loss ${formatUsd(qbiSstbLoss)}`);
  if (carryforward.amtCreditCarryforwardCents > 0) parts.push(`AMT credit ${formatUsd(carryforward.amtCreditCarryforwardCents)}`);
  if (iraBasis > 0) parts.push(`Form 8606 IRA basis ${formatUsd(iraBasis)}`);
  if (spouseIraBasis > 0) parts.push(`Spouse Form 8606 IRA basis ${formatUsd(spouseIraBasis)}`);
  const deferredWashBasis = carryforward.deferredWashSaleBasisCents ?? 0;
  if (deferredWashBasis > 0) parts.push(`deferred wash-sale basis ${formatUsd(deferredWashBasis)}`);
  if (carryforward.priorYearFederalTaxCents > 0 || carryforward.priorYearAgiCents !== 0) {
    parts.push(
      `Form 2210 prior tax ${formatUsd(carryforward.priorYearFederalTaxCents)} / AGI ${formatUsd(carryforward.priorYearAgiCents)}`,
    );
  }
  return parts;
}

function applyCarryforwardWithWarnings(
  existing: TaxReturnInputDraft,
  carryforward: PriorYearCarryforwardSummary,
  extras?: CarryforwardHydrationExtras,
): { nextInput: TaxReturnInputDraft; warnings: string[] } {
  const mergeWarnings: string[] = [];
  const iraBasis = carryforward.traditionalIraBasisCarryforwardCents ?? 0;
  const spouseIraBasis = carryforward.spouseForm8606BasisCarryforwardCents;
  const isJoint = existing.filingStatus === "mfj";
  const { priorYearFederalTaxCents, priorYearAgiCents } = carryforward;
  const explicitLossFields = extras?.explicitLossFields;
  const clearedKinds = new Set<CarryRow["kind"]>([
    ...(explicitLossFields?.shortTerm && carryforward.shortTermLossCarryforwardCents === 0 ? (["shortTerm"] as const) : []),
    ...(explicitLossFields?.longTerm && carryforward.longTermLossCarryforwardCents === 0 ? (["longTerm"] as const) : []),
    ...(explicitLossFields?.qbi && carryforward.qbiLossCarryforwardCents === 0 ? (["qbi"] as const) : []),
  ]);
  const explicitLedger = extras?.carryoverLedger;
  const sourceYear = explicitLedger?.sourceYear ?? carryforward.priorTaxYear ?? existing.taxYear - 1;
  const validSourceYear = sourceYear + 1 === existing.taxYear;
  const matchingLedger = explicitLedger && validSourceYear ? explicitLedger : undefined;
  const ledgerScalars = extractScalarsFromLedger(matchingLedger);
  const vintages = extras?.foreignTaxCreditVintages ?? extractVintagesFromLedger(matchingLedger) ?? [];
  const effectiveSpouseBasis = spouseIraBasis ?? ledgerScalars.spouseIraBasisCents;
  const applySpouseBasis =
    isJoint &&
    effectiveSpouseBasis !== undefined &&
    ((effectiveSpouseBasis > 0 && existing.spouseForm8606?.priorBasisCents === undefined) ||
      (effectiveSpouseBasis === 0 && existing.spouseForm8606 !== undefined));
  const ledgerEntries = buildCarryoverLedgerEntries(carryforward, vintages);
  let hydratedLedger: CarryoverLedger | undefined;
  if (matchingLedger) {
    const filteredEntries =
      clearedKinds.size > 0 ? matchingLedger.entries.filter((entry) => !clearedKinds.has(entry.kind)) : matchingLedger.entries;
    const clearedFromLedger = filteredEntries.length !== matchingLedger.entries.length;
    if (clearedFromLedger) mergeWarnings.push(CLEARED_LEDGER_LOSS_WARNING);
    const baseWarnings = matchingLedger.warnings;
    const ledgerWarnings = clearedFromLedger ? [...baseWarnings, CLEARED_LEDGER_LOSS_WARNING] : baseWarnings;
    hydratedLedger = {
      ...matchingLedger,
      reviewed: clearedFromLedger ? false : (matchingLedger.reviewed ?? false),
      entries: filteredEntries,
      warnings: ledgerWarnings,
    };
  } else if (
    !explicitLedger &&
    validSourceYear &&
    (ledgerEntries.length > 0 || (existing.carryoverLedger !== undefined && clearedKinds.size > 0))
  ) {
    if (existing.carryoverLedger) {
      const mergedResult = mergeLedgerEntries(existing.carryoverLedger.entries, ledgerEntries, clearedKinds);
      mergeWarnings.push(...mergedResult.warnings);
      const baseWarnings = existing.carryoverLedger.warnings.length > 0 ? existing.carryoverLedger.warnings : [LEDGER_REVIEW_WARNING];
      hydratedLedger = {
        ...existing.carryoverLedger,
        reviewed: false,
        entries: mergedResult.entries,
        warnings: [...baseWarnings, ...mergedResult.warnings.filter((w) => !baseWarnings.includes(w))],
      };
    } else {
      hydratedLedger = {
        version: 1,
        reviewed: false,
        sourceYear,
        provenance: "user_attested",
        entries: ledgerEntries,
        expectedDocuments: [],
        warnings: [LEDGER_REVIEW_WARNING],
      };
    }
  } else {
    hydratedLedger = existing.carryoverLedger;
  }
  const stCents =
    explicitLossFields?.shortTerm || carryforward.shortTermLossCarryforwardCents > 0
      ? carryforward.shortTermLossCarryforwardCents
      : ledgerScalars.shortTermLossCarryforwardCents;
  const ltCents =
    explicitLossFields?.longTerm || carryforward.longTermLossCarryforwardCents > 0
      ? carryforward.longTermLossCarryforwardCents
      : ledgerScalars.longTermLossCarryforwardCents;
  const qbiCents =
    explicitLossFields?.qbi || carryforward.qbiLossCarryforwardCents > 0
      ? carryforward.qbiLossCarryforwardCents
      : ledgerScalars.qbiLossCarryforwardCents;
  const sstb = carryforward.qbiSstbLossCarryforwardCents || ledgerScalars.qbiSstbLossCarryforwardCents || 0;
  const amt = carryforward.amtCreditCarryforwardCents || ledgerScalars.amtCreditCarryforwardCents || 0;
  const effectiveIraBasis = iraBasis || ledgerScalars.primaryIraBasisCents || 0;
  const extract: PriorYearCarryoverExtract = {
    ...((stCents !== undefined || existing.priorShortTermLossCarryforwardCents === undefined) && {
      shortTermLossCarryforwardCents: stCents ?? 0,
    }),
    ...((ltCents !== undefined || existing.priorLongTermLossCarryforwardCents === undefined) && {
      longTermLossCarryforwardCents: ltCents ?? 0,
    }),
    ...((qbiCents !== undefined || existing.priorQbiLossCarryforwardCents === undefined) && { qbiLossCarryforwardCents: qbiCents ?? 0 }),
    ...(sstb > 0 && { qbiSstbLossCarryforwardCents: sstb }),
    ...(amt > 0 && { amtCreditCarryforwardCents: amt }),
    ...(effectiveIraBasis > 0 && { primaryIraBasisCents: effectiveIraBasis }),
    ...(applySpouseBasis && effectiveSpouseBasis !== undefined && { spouseIraBasisCents: effectiveSpouseBasis }),
    ...((priorYearFederalTaxCents > 0 || priorYearAgiCents !== 0) && {
      safeHarbor: { priorYearTaxCents: priorYearFederalTaxCents, priorYearAgiCents },
    }),
    ...(vintages.length > 0 && {
      foreignTaxCreditVintages: vintages.map((v) => ({ basket: v.basket, originYear: v.taxYear, amountCents: v.amountCents })),
    }),
  };
  const { nextInput } = hydrateCarryovers(existing, extract, { overwrite: true });
  return { nextInput: { ...nextInput, ...(hydratedLedger ? { carryoverLedger: hydratedLedger } : {}) }, warnings: mergeWarnings };
}

export function applyCarryforwardToInput(
  existing: TaxReturnInputDraft,
  carryforward: PriorYearCarryforwardSummary,
  extras?: CarryforwardHydrationExtras,
): TaxReturnInputDraft {
  return applyCarryforwardWithWarnings(existing, carryforward, extras).nextInput;
}

export function importCarryforwardJson(existing: TaxReturnInputDraft, jsonText: string): CarryforwardImportResult {
  let raw: unknown;
  try {
    raw = parseReturnJson(jsonText);
  } catch {
    return { ok: false, error: "Invalid prior-year carryforward JSON" };
  }
  try {
    const { stripped, extras } = stripCarryforwardExtras(raw);
    const { carryforward, warnings } = parseCarryforwardPayload(stripped);
    const expectedPriorYear = existing.taxYear - 1;
    if (carryforward.priorTaxYear !== undefined && carryforward.priorTaxYear !== expectedPriorYear) {
      return { ok: false, error: `Expected a ${expectedPriorYear} carryforward JSON; got ${carryforward.priorTaxYear}` };
    }
    const parts = summaryParts(carryforward);
    const yearLabel = carryforward.priorTaxYear ? `${carryforward.priorTaxYear} ` : "";
    const detail = parts.length > 0 ? parts.join(", ") : "no non-zero carryforward balances";
    const applied = applyCarryforwardWithWarnings(existing, carryforward, extras);
    return {
      ok: true,
      nextInput: applied.nextInput,
      carryforward,
      summary: `Imported ${yearLabel}carryforward JSON (${detail}).`,
      warnings: [...warnings, ...rejectedExtrasWarnings(extras), ...applied.warnings],
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Invalid prior-year carryforward JSON." };
  }
}

export function applyCarryforwardFileTexts(
  initial: TaxReturnInputDraft | null,
  fallbackOptions: Pick<TaxReturnInputDraft, "taxYear" | "filingStatus" | "state" | "roundingMode">,
  entries: readonly { name: string; text: string }[],
):
  | { ok: true; nextInput: TaxReturnInputDraft; message: string; warnings: string[]; carryforward?: PriorYearCarryforwardSummary }
  | { ok: false; message: string } {
  let current: TaxReturnInputDraft = initial ?? { ...fallbackOptions, w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [] };
  const summaries: string[] = [];
  const warnings: string[] = [];
  let lastCarryforward: PriorYearCarryforwardSummary | undefined;
  for (const { name, text } of entries) {
    const imported = importCarryforwardJson(current, text);
    if (!imported.ok) return { ok: false, message: `${name}: ${imported.error}` };
    current = imported.nextInput;
    lastCarryforward = imported.carryforward;
    summaries.push(imported.summary);
    warnings.push(...imported.warnings);
  }
  return {
    ok: true,
    nextInput: current,
    message: summaries.join(" "),
    warnings,
    ...(lastCarryforward ? { carryforward: lastCarryforward } : {}),
  };
}
