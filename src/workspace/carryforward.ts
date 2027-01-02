import {
  buildCarryforwardFromReturn,
  type CarryforwardHydrationExtras,
  carryoverExtractFromCarryforward,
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
import { mergeCarryoverLedgerEntries, mergeCarryoverLedgers, mergeForeignTaxCreditVintages } from "../tax/carryover-merge.js";
import { type CarryoverLedger, type CarryRow, FTC_BASKET_KINDS } from "../tax/core/index.js";
import { formatUsd, sumSafeCents } from "../tax/core/money.js";
import type { TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { TaxCalculationResult } from "../tax/results.js";

const LEDGER_REVIEW_WARNING = "Imported prior-year carryforward balances require review before filing.";
const CLEARED_LEDGER_LOSS_WARNING =
  "An explicit zero loss carryover cleared conflicting positive entries in the supplied carryover ledger. Verify the ledger before filing.";
const SCALAR_LEDGER_OVERRIDE_WARNING =
  "Imported carryforward scalar balances updated or replaced mismatched entries in the carryover ledger. Verify the ledger before filing.";

function isCharityLedgerKind(kind: CarryRow["kind"]): boolean {
  return kind === "charityCash" || kind === "charityNonCash" || kind === "charityConservation";
}

function reconcileMatchingLedgerWithScalars(
  ledger: CarryoverLedger,
  carryforward: PriorYearCarryforwardSummary,
  isJoint: boolean,
): { ledger: CarryoverLedger; synthesized: boolean; overrodeMismatch: boolean } {
  const scalarPairs: ReadonlyArray<readonly [CarryRow["kind"], number | undefined]> = [
    ["shortTerm", carryforward.shortTermLossCarryforwardCents],
    ["longTerm", carryforward.longTermLossCarryforwardCents],
    ["qbi", carryforward.qbiLossCarryforwardCents],
    ["sstb", carryforward.qbiSstbLossCarryforwardCents],
    ["amt", carryforward.amtCreditCarryforwardCents],
    ["ira", carryforward.traditionalIraBasisCarryforwardCents],
    ["spouseIra", isJoint ? carryforward.spouseForm8606BasisCarryforwardCents : undefined],
  ];
  let entries = ledger.entries.map((entry) => structuredClone(entry));
  let synthesized = false;
  let overrodeMismatch = false;
  for (const [kind, amount] of scalarPairs) {
    if (!amount || amount <= 0) continue;
    const rows = entries.filter((entry) => entry.kind === kind);
    if (rows.length === 0) {
      entries.push({ kind, amountCents: amount, provenance: "user_attested" });
      synthesized = true;
    } else if (sumSafeCents(rows.map((row) => row.amountCents)) !== amount) {
      entries = entries.filter((entry) => entry.kind !== kind);
      entries.push({ kind, amountCents: amount, provenance: "user_attested" });
      synthesized = true;
      overrodeMismatch = true;
    }
  }
  if (carryforward.passiveActivityLossCarryforwardCents > 0 && !entries.some((entry) => entry.kind === "passive")) {
    entries.push({ kind: "passive", amountCents: carryforward.passiveActivityLossCarryforwardCents, provenance: "user_attested" });
    synthesized = true;
  }
  if (carryforward.charitableContributionCarryoverCents > 0 && !entries.some((entry) => isCharityLedgerKind(entry.kind))) {
    entries.push({ kind: "charityCash", amountCents: carryforward.charitableContributionCarryoverCents, provenance: "user_attested" });
    synthesized = true;
  }
  if (!synthesized) return { ledger, synthesized: false, overrodeMismatch: false };
  const warnings = ledger.warnings.length > 0 ? ledger.warnings : [LEDGER_REVIEW_WARNING];
  return { ledger: { ...ledger, reviewed: false, provenance: "user_attested", entries, warnings }, synthesized: true, overrodeMismatch };
}

function clearOverriddenFtcScalars(
  input: TaxReturnInputDraft,
  vintages: readonly ForeignTaxVintageDraft[] | undefined,
): TaxReturnInputDraft {
  if (!vintages?.length) return input;
  const baskets = new Set(vintages.map((v) => v.basket));
  const next = { ...input };
  if (baskets.has("passive") && (next.priorForeignTaxCreditCarryforwardCents ?? 0) > 0) next.priorForeignTaxCreditCarryforwardCents = 0;
  if (baskets.has("general") && (next.priorForeignGeneralTaxCreditCarryforwardCents ?? 0) > 0) {
    next.priorForeignGeneralTaxCreditCarryforwardCents = 0;
  }
  if (baskets.has("foreign_branch") && (next.priorForeignBranchTaxCreditCarryforwardCents ?? 0) > 0) {
    next.priorForeignBranchTaxCreditCarryforwardCents = 0;
  }
  return next;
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
  const { priorYearFederalTaxCents: priorTax, priorYearAgiCents: priorAgi } = carryforward;
  if ((priorTax ?? 0) > 0 || (priorAgi ?? 0) !== 0) {
    const amounts = [
      ...(priorTax !== undefined ? [`prior tax ${formatUsd(priorTax)}`] : []),
      ...(priorAgi !== undefined ? [`AGI ${formatUsd(priorAgi)}`] : []),
    ];
    parts.push(`Form 2210 ${amounts.join(" / ")}`);
  }
  return parts;
}

function applyCarryforwardWithWarnings(
  existing: TaxReturnInputDraft,
  carryforward: PriorYearCarryforwardSummary,
  extras?: CarryforwardHydrationExtras,
): { nextInput: TaxReturnInputDraft; warnings: string[] } {
  const mergeWarnings: string[] = [];
  const explicitLossFields = extras?.explicitLossFields;
  const clearedKinds = new Set<CarryRow["kind"]>([
    ...(explicitLossFields?.shortTerm && carryforward.shortTermLossCarryforwardCents === 0 ? (["shortTerm"] as const) : []),
    ...(explicitLossFields?.longTerm && carryforward.longTermLossCarryforwardCents === 0 ? (["longTerm"] as const) : []),
    ...(explicitLossFields?.qbi && carryforward.qbiLossCarryforwardCents === 0 ? (["qbi"] as const) : []),
    ...(existing.filingStatus === "mfj" && carryforward.spouseForm8606BasisCarryforwardCents === 0 ? (["spouseIra"] as const) : []),
  ]);
  const explicitLedger = extras?.carryoverLedger;
  const sourceYear = explicitLedger?.sourceYear ?? carryforward.priorTaxYear ?? existing.taxYear - 1;
  const validSourceYear = sourceYear + 1 === existing.taxYear;
  const matchingLedger = explicitLedger && validSourceYear ? explicitLedger : undefined;
  const ledgerScalars = extractScalarsFromLedger(matchingLedger);
  const vintages = extras?.foreignTaxCreditVintages ?? extractVintagesFromLedger(matchingLedger) ?? [];
  const mergedVintages = mergeForeignTaxCreditVintages(existing.foreignTaxCreditVintages, vintages, {
    policy: "overwrite_incoming",
    taxYear: existing.taxYear,
  });
  mergeWarnings.push(...mergedVintages.warnings);
  const extract = carryoverExtractFromCarryforward(carryforward, {
    existing,
    workspace: { ledgerScalars, ...(explicitLossFields !== undefined ? { explicitLossFields } : {}), vintages },
  });
  const hydratedDraft = clearOverriddenFtcScalars(
    hydrateCarryovers(existing, extract, { overwrite: true }).nextInput,
    mergedVintages.vintages,
  );
  const ledgerEntries = buildCarryoverLedgerEntries(carryforward, vintages);
  let hydratedLedger: CarryoverLedger | undefined;
  if (matchingLedger) {
    const prepared = reconcileMatchingLedgerWithScalars(matchingLedger, carryforward, existing.filingStatus === "mfj");
    if (prepared.overrodeMismatch) mergeWarnings.push(SCALAR_LEDGER_OVERRIDE_WARNING);
    const mergedLedger = mergeCarryoverLedgers(existing.carryoverLedger, prepared.ledger, {
      policy: "overwrite_incoming",
      clearedKinds,
      reconcileAggregates: true,
      retainedScalars: hydratedDraft,
    });
    if (mergedLedger.clearedFromIncoming) mergeWarnings.push(CLEARED_LEDGER_LOSS_WARNING);
    for (const warning of mergedLedger.warnings) {
      if (!mergeWarnings.includes(warning)) mergeWarnings.push(warning);
    }
    if (mergedLedger.ledger) {
      const baseWarnings = mergedLedger.ledger.warnings;
      const extraWarnings = [
        ...(mergedLedger.clearedFromIncoming ? [CLEARED_LEDGER_LOSS_WARNING] : []),
        ...(prepared.overrodeMismatch ? [SCALAR_LEDGER_OVERRIDE_WARNING] : []),
        ...mergedLedger.warnings,
      ];
      const ledgerWarnings = [...baseWarnings, ...extraWarnings.filter((w) => !baseWarnings.includes(w))].slice(0, 32);
      const needsUnreviewed = mergedLedger.clearedFromIncoming || prepared.synthesized || mergedLedger.warnings.length > 0;
      hydratedLedger = {
        ...mergedLedger.ledger,
        reviewed: needsUnreviewed ? false : (mergedLedger.ledger.reviewed ?? false),
        warnings: ledgerWarnings,
      };
    }
  } else if (
    !explicitLedger &&
    validSourceYear &&
    (ledgerEntries.length > 0 || (existing.carryoverLedger !== undefined && clearedKinds.size > 0))
  ) {
    if (existing.carryoverLedger) {
      const mergedResult = mergeCarryoverLedgerEntries(existing.carryoverLedger.entries, ledgerEntries, {
        policy: "overwrite_incoming",
        clearedKinds,
        reconcileAggregates: true,
        retainedScalars: hydratedDraft,
      });
      mergeWarnings.push(...mergedResult.warnings);
      const baseWarnings = existing.carryoverLedger.warnings.length > 0 ? existing.carryoverLedger.warnings : [LEDGER_REVIEW_WARNING];
      hydratedLedger = {
        ...existing.carryoverLedger,
        reviewed: false,
        entries: mergedResult.entries,
        warnings: [...baseWarnings, ...mergedResult.warnings.filter((w) => !baseWarnings.includes(w))].slice(0, 32),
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
  return {
    nextInput: {
      ...hydratedDraft,
      ...(hydratedLedger ? { carryoverLedger: hydratedLedger } : {}),
      ...(mergedVintages.vintages ? { foreignTaxCreditVintages: mergedVintages.vintages } : {}),
    },
    warnings: mergeWarnings,
  };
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
