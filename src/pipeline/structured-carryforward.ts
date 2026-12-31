import type { CarryforwardHydrationExtras, ForeignTaxVintageDraft, PriorYearCarryforward } from "../parsers/index.js";
import {
  carryforwardConflictFields,
  extractScalarsFromLedger,
  extractVintagesFromLedger,
  mergeCarryforwardIntoTaxInput,
} from "../parsers/index.js";
import { hydrateCarryovers } from "../tax/carryover-hydration.js";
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

const ledgersConflict = (a: CarryoverLedger, b: CarryoverLedger): boolean =>
  a.sourceYear !== b.sourceYear ||
  JSON.stringify(a.entries) !== JSON.stringify(b.entries) ||
  JSON.stringify(a.expectedDocuments) !== JSON.stringify(b.expectedDocuments);

const vintagesSig = (list: readonly ForeignTaxVintageDraft[]): string =>
  JSON.stringify(list.map((v) => `${v.basket}:${v.taxYear}:${v.amountCents}`).sort());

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
  let next = mergeCarryforwardIntoTaxInput(mergeBase, cf);
  if (targetStatus !== undefined && existing.filingStatus === undefined) delete next.filingStatus;
  if (cf.amtCreditCarryforwardCents > 0 && !existing.priorYearAmtCreditCents) next.priorYearAmtCreditCents = cf.amtCreditCarryforwardCents;
  if ((cf.priorYearFederalTaxCents > 0 || cf.priorYearAgiCents > 0) && existing.form2210 === undefined) {
    next.form2210 = { priorYearTaxCents: cf.priorYearFederalTaxCents, priorYearAgiCents: cf.priorYearAgiCents };
  }
  const matchingLedger =
    extras?.carryoverLedger &&
    existing.carryoverLedger === undefined &&
    (taxYear === undefined || extras.carryoverLedger.sourceYear + 1 === taxYear)
      ? extras.carryoverLedger
      : undefined;
  if (matchingLedger) {
    next.carryoverLedger = { ...matchingLedger, reviewed: matchingLedger.reviewed ?? false };
    const { spouseIraBasisCents, ...scalars } = extractScalarsFromLedger(matchingLedger);
    const spouseAllowed = targetStatus === undefined || targetStatus === "mfj";
    const extract = { ...scalars, ...(spouseAllowed && spouseIraBasisCents !== undefined ? { spouseIraBasisCents } : {}) };
    const hydrated = hydrateCarryovers(next, extract, { overwrite: false });
    next = hydrated.nextInput;
    for (const w of hydrated.warnings) options?.onWarning?.(w);
  }
  const vintages = extras?.foreignTaxCreditVintages?.length ? extras.foreignTaxCreditVintages : extractVintagesFromLedger(matchingLedger);
  if (
    vintages.length > 0 &&
    !existing.foreignTaxCreditVintages?.length &&
    (taxYear === undefined || vintages.every((v) => v.taxYear < taxYear))
  ) {
    next.foreignTaxCreditVintages = vintages;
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
  const extraConflicts: string[] = [];
  if (ledger && existing.carryoverLedger && ledgersConflict(existing.carryoverLedger, ledger)) extraConflicts.push("carryoverLedger");
  const incomingVintages = extras.foreignTaxCreditVintages;
  const validVintages =
    incomingVintages?.length && (taxYear === undefined || incomingVintages.every((v) => v.taxYear < taxYear))
      ? incomingVintages
      : undefined;
  if (
    validVintages &&
    existing.foreignTaxCreditVintages?.length &&
    vintagesSig(existing.foreignTaxCreditVintages) !== vintagesSig(validVintages)
  ) {
    extraConflicts.push("foreignTaxCreditVintages");
  }
  if (extraConflicts.length > 0) warnings.push(conflictWarning(extraConflicts));
  sink.carryforwards.push(cf);
  sink.carryforwardTaxInput = mergeCarryforwardExtras(existing, cf, extras, sink.taxYear, {
    filingStatus: sink.filingStatus,
    onWarning: (w) => warnings.push(w),
  });
  for (const message of warnings) warn(message);
}
