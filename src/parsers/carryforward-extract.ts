import type { TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { PriorYearCarryoverExtract } from "../tax/filed-packet-evidence.js";
import type { ForeignTaxVintageDraft, PriorYearCarryforward } from "./carryforward-schemas.js";

interface LedgerScalars {
  shortTermLossCarryforwardCents?: number;
  longTermLossCarryforwardCents?: number;
  qbiLossCarryforwardCents?: number;
  qbiSstbLossCarryforwardCents?: number;
  amtCreditCarryforwardCents?: number;
  primaryIraBasisCents?: number;
  spouseIraBasisCents?: number;
}

interface ExplicitLossFlags {
  shortTerm?: boolean;
  longTerm?: boolean;
  qbi?: boolean;
}

interface CarryoverExtractBuildOptions {
  overwrite?: boolean;
  existing?: Partial<TaxReturnInputDraft>;
  workspace?: { ledgerScalars: LedgerScalars; explicitLossFields?: ExplicitLossFlags; vintages: readonly ForeignTaxVintageDraft[] };
}

function buildSafeHarborExtract(carryforward: PriorYearCarryforward): PriorYearCarryoverExtract["safeHarbor"] {
  const { priorYearFederalTaxCents, priorYearAgiCents, filingStatus } = carryforward;
  if ((priorYearFederalTaxCents ?? 0) === 0 && (priorYearAgiCents ?? 0) === 0 && filingStatus === undefined) return undefined;
  const harbor = {
    ...(priorYearFederalTaxCents !== undefined && { priorYearTaxCents: priorYearFederalTaxCents }),
    ...(priorYearAgiCents !== undefined && { priorYearAgiCents }),
    ...(filingStatus !== undefined && { priorYearFilingStatus: filingStatus }),
  };
  return harbor;
}

export function carryoverExtractFromCarryforward(
  carryforward: PriorYearCarryforward,
  options: CarryoverExtractBuildOptions = {},
): PriorYearCarryoverExtract {
  const existing = options.existing ?? {};
  const safeHarbor = buildSafeHarborExtract(carryforward);
  if (options.workspace) {
    const { ledgerScalars, explicitLossFields, vintages } = options.workspace;
    const isJoint = existing.filingStatus === "mfj";
    const effectiveSpouseBasis = carryforward.spouseForm8606BasisCarryforwardCents ?? ledgerScalars.spouseIraBasisCents;
    const applySpouseBasis =
      isJoint &&
      effectiveSpouseBasis !== undefined &&
      ((effectiveSpouseBasis > 0 && existing.spouseForm8606?.priorBasisCents === undefined) ||
        (effectiveSpouseBasis === 0 && existing.spouseForm8606 !== undefined));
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
    const effectiveIraBasis = (carryforward.traditionalIraBasisCarryforwardCents ?? 0) || ledgerScalars.primaryIraBasisCents || 0;
    return {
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
      ...(safeHarbor !== undefined && { safeHarbor }),
      ...(vintages.length > 0 && {
        foreignTaxCreditVintages: vintages.map((v) => ({ basket: v.basket, originYear: v.taxYear, amountCents: v.amountCents })),
      }),
    };
  }
  const overwrite = options.overwrite === true;
  const pick = (value: number | undefined) => (value !== undefined && (value > 0 || overwrite) ? value : undefined);
  const spouseAllowed = existing.filingStatus === undefined || existing.filingStatus === "mfj";
  const entries = {
    shortTermLossCarryforwardCents: pick(carryforward.shortTermLossCarryforwardCents),
    longTermLossCarryforwardCents: pick(carryforward.longTermLossCarryforwardCents),
    qbiLossCarryforwardCents: pick(carryforward.qbiLossCarryforwardCents),
    qbiSstbLossCarryforwardCents: pick(carryforward.qbiSstbLossCarryforwardCents ?? 0),
    amtCreditCarryforwardCents: pick(carryforward.amtCreditCarryforwardCents),
    primaryIraBasisCents: pick(carryforward.traditionalIraBasisCarryforwardCents ?? 0),
    spouseIraBasisCents: spouseAllowed ? carryforward.spouseForm8606BasisCarryforwardCents : undefined,
    safeHarbor,
  };
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));
}
