import type { CarryforwardHydrationExtras, PriorYearCarryforward } from "../parsers/index.js";
import {
  carryforwardConflictFields,
  extractScalarsFromLedger,
  extractVintagesFromLedger,
  mergeCarryforwardIntoTaxInput,
} from "../parsers/index.js";
import { hydrateCarryovers } from "../tax/carryover-hydration.js";
import {
  CHARITY_AGGREGATE_CONFLICT_WARNING,
  FTC_SCALAR_CONFLICT_WARNING,
  FTC_VINTAGE_LIMIT_WARNING,
  LEDGER_ENTRY_LIMIT_WARNING,
  mergeCarryoverLedgers,
  mergeForeignTaxCreditVintages,
  PASSIVE_AGGREGATE_CONFLICT_WARNING,
} from "../tax/carryover-merge.js";
import type { CarryoverLedger } from "../tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../tax/core/schemas.js";

function withLedgerScalars(cf: PriorYearCarryforward, ledger: CarryoverLedger | undefined, taxYear?: TaxYear): PriorYearCarryforward {
  if (!ledger || (taxYear !== undefined && ledger.sourceYear + 1 !== taxYear)) return cf;
  const s = extractScalarsFromLedger(ledger);
  const qbiSstb = cf.qbiSstbLossCarryforwardCents || s.qbiSstbLossCarryforwardCents;
  const ira = cf.traditionalIraBasisCarryforwardCents || s.primaryIraBasisCents;
  const spouseIra = cf.spouseForm8606BasisCarryforwardCents || s.spouseIraBasisCents;
  return {
    ...cf,
    shortTermLossCarryforwardCents: cf.shortTermLossCarryforwardCents || s.shortTermLossCarryforwardCents || 0,
    longTermLossCarryforwardCents: cf.longTermLossCarryforwardCents || s.longTermLossCarryforwardCents || 0,
    qbiLossCarryforwardCents: cf.qbiLossCarryforwardCents || s.qbiLossCarryforwardCents || 0,
    amtCreditCarryforwardCents: cf.amtCreditCarryforwardCents || s.amtCreditCarryforwardCents || 0,
    ...(qbiSstb ? { qbiSstbLossCarryforwardCents: qbiSstb } : {}),
    ...(ira ? { traditionalIraBasisCarryforwardCents: ira } : {}),
    ...(spouseIra ? { spouseForm8606BasisCarryforwardCents: spouseIra } : {}),
  };
}

const conflictWarning = (fields: readonly string[]): string =>
  `A second carryforward file conflicts with the first (${fields.join(", ")}). Amounts from the first file were kept. Verify which prior-year return is correct.`;

export function carryforwardWarnings(
  cf: PriorYearCarryforward,
  first: PriorYearCarryforward | undefined,
  taxYear: TaxYear | undefined,
): string[] {
  const warnings: string[] = [];
  if (taxYear !== undefined && cf.priorTaxYear !== undefined && cf.priorTaxYear !== taxYear - 1) {
    warnings.push(
      `Carryforward file is for tax year ${cf.priorTaxYear}, but a ${taxYear} return needs the ${taxYear - 1} carryforward. Verify the file before relying on these amounts.`,
    );
  }
  const conflicts = first ? carryforwardConflictFields(first, cf) : [];
  if (conflicts.length > 0) warnings.push(conflictWarning(conflicts));
  return warnings;
}

export function mergeCarryforwardExtras(
  existing: Partial<TaxReturnInputDraft>,
  cf: PriorYearCarryforward,
  extras?: CarryforwardHydrationExtras,
  taxYear?: TaxYear,
  options?: { filingStatus?: FilingStatus; onWarning?: (message: string) => void },
): Partial<TaxReturnInputDraft> {
  const targetStatus = options?.filingStatus ?? existing.filingStatus;
  const mergeBase =
    targetStatus !== undefined && existing.filingStatus === undefined ? { ...existing, filingStatus: targetStatus } : existing;
  let next = mergeCarryforwardIntoTaxInput(mergeBase, cf, options?.onWarning ? { onWarning: options.onWarning } : {});
  if (targetStatus !== undefined && existing.filingStatus === undefined) delete next.filingStatus;
  if (cf.amtCreditCarryforwardCents > 0 && !existing.priorYearAmtCreditCents) next.priorYearAmtCreditCents = cf.amtCreditCarryforwardCents;
  const incomingLedger =
    extras?.carryoverLedger && (taxYear === undefined || extras.carryoverLedger.sourceYear + 1 === taxYear)
      ? extras.carryoverLedger
      : undefined;
  if (incomingLedger) {
    const { spouseIraBasisCents, ...scalars } = extractScalarsFromLedger(incomingLedger);
    const spouseAllowed = targetStatus === undefined || targetStatus === "mfj";
    const extract = { ...scalars, ...(spouseAllowed && spouseIraBasisCents !== undefined ? { spouseIraBasisCents } : {}) };
    const hydrated = hydrateCarryovers(next, extract, { overwrite: false });
    next = hydrated.nextInput;
    for (const w of hydrated.warnings) options?.onWarning?.(w);
    const ledgerMerge = mergeCarryoverLedgers(existing.carryoverLedger, incomingLedger, {
      policy: "keep_existing",
      reconcileAggregates: true,
      retainedScalars: next,
    });
    if (ledgerMerge.ledger) {
      next.carryoverLedger = { ...ledgerMerge.ledger, reviewed: ledgerMerge.ledger.reviewed ?? false };
    }
    if (ledgerMerge.conflicts > 0 && existing.carryoverLedger !== undefined) {
      options?.onWarning?.(conflictWarning(["carryoverLedger"]));
    }
    for (const warning of ledgerMerge.warnings) {
      if (
        warning === LEDGER_ENTRY_LIMIT_WARNING ||
        warning === CHARITY_AGGREGATE_CONFLICT_WARNING ||
        warning === PASSIVE_AGGREGATE_CONFLICT_WARNING
      ) {
        options?.onWarning?.(warning);
      }
    }
  }
  const vintages = extras?.foreignTaxCreditVintages?.length ? extras.foreignTaxCreditVintages : extractVintagesFromLedger(incomingLedger);
  if (vintages.length > 0 && (taxYear === undefined || vintages.every((v) => v.taxYear < taxYear))) {
    const effectiveTaxYear = taxYear ?? existing.taxYear ?? (incomingLedger ? incomingLedger.sourceYear + 1 : undefined);
    const vintageMerge = mergeForeignTaxCreditVintages(existing.foreignTaxCreditVintages, vintages, {
      policy: "keep_existing",
      ...(effectiveTaxYear !== undefined ? { taxYear: effectiveTaxYear } : {}),
      existingScalars: next,
    });
    if (vintageMerge.vintages) next.foreignTaxCreditVintages = vintageMerge.vintages;
    if (vintageMerge.conflicts > 0 && (existing.foreignTaxCreditVintages?.length ?? 0) > 0) {
      options?.onWarning?.(conflictWarning(["foreignTaxCreditVintages"]));
    }
    for (const warning of vintageMerge.warnings) {
      if (warning === FTC_SCALAR_CONFLICT_WARNING || warning === FTC_VINTAGE_LIMIT_WARNING) {
        options?.onWarning?.(warning);
      }
    }
  }
  return next;
}

export function applyCarryforwardImport(
  sink: {
    carryforwards?: PriorYearCarryforward[];
    carryforwardTaxInput?: Partial<TaxReturnInputDraft>;
    taxYear?: TaxYear;
    filingStatus?: FilingStatus;
  },
  cf: PriorYearCarryforward,
  extras: CarryforwardHydrationExtras,
  warn: (message: string) => void,
): void {
  sink.carryforwards ??= [];
  const { taxYear } = sink;
  const existing = sink.carryforwardTaxInput ?? {};
  const ledger =
    extras.carryoverLedger && (taxYear === undefined || extras.carryoverLedger.sourceYear + 1 === taxYear)
      ? extras.carryoverLedger
      : undefined;
  const firstCf = sink.carryforwards[0];
  const warnings = carryforwardWarnings(
    withLedgerScalars(cf, ledger, taxYear),
    firstCf ? withLedgerScalars(firstCf, existing.carryoverLedger, taxYear) : undefined,
    taxYear,
  );
  sink.carryforwards.push(cf);
  sink.carryforwardTaxInput = mergeCarryforwardExtras(existing, cf, extras, sink.taxYear, {
    filingStatus: sink.filingStatus,
    onWarning: (w) => {
      if (!warnings.includes(w)) warnings.push(w);
    },
  });
  for (const message of warnings) warn(message);
}
