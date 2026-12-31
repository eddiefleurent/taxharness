import { z } from "zod";
import { CARRYFORWARD_JSON_LIMITS, parseBoundedJson, valueExceedsLimits } from "../security/json-guard.js";
import { mulRateHalfUp, sumSafeCents } from "../tax/core/money.js";
import { type FilingStatus, NonNegativeCentsSchema, type TaxReturnInputDraft } from "../tax/core/schemas.js";
import { carriedWashBasis, hydrateCarryovers, type PriorYearCarryoverExtract } from "../tax/index.js";
import type { TaxCalculationResult } from "../tax/results.js";
import {
  CARRYFORWARD_SCHEMA_VERSION,
  CarryforwardPayloadSchema,
  type DeferredWashSaleLotSummary,
  MAX_DEFERRED_WASH_SALE_LOTS,
} from "./carryforward-schemas.js";

export {
  CARRYFORWARD_SCHEMA_VERSION,
  type CarryforwardHydrationExtras,
  extractScalarsFromLedger,
  extractVintagesFromLedger,
  type ForeignTaxVintageDraft,
  REJECTED_LEDGER_WARNING,
  REJECTED_VINTAGES_WARNING,
  rejectedExtrasWarnings,
  SUPPORTED_CARRYFORWARD_SCHEMA_VERSIONS,
  stripCarryforwardExtras,
} from "./carryforward-schemas.js";

export class CarryforwardImportError extends Error {
  override name = "CarryforwardImportError";
}

export interface PriorYearCarryforward {
  schemaVersion: typeof CARRYFORWARD_SCHEMA_VERSION;
  priorTaxYear?: number;
  filingStatus?: FilingStatus;
  shortTermLossCarryforwardCents: number;
  longTermLossCarryforwardCents: number;
  priorYearFederalTaxCents: number;
  priorYearAgiCents: number;
  amtCreditCarryforwardCents: number;
  passiveActivityLossCarryforwardCents: number;
  charitableContributionCarryoverCents: number;
  qbiLossCarryforwardCents: number;
  qbiSstbLossCarryforwardCents?: number;
  traditionalIraBasisCarryforwardCents?: number;
  spouseForm8606BasisCarryforwardCents?: number;
  deferredWashSaleBasisCents?: number;
  deferredWashSaleLots?: DeferredWashSaleLotSummary[];
}

export interface SafeHarborSummary {
  priorYearFederalTaxCents: number;
  priorYearAgiCents: number;
  highIncomeThresholdCents: number;
  highIncomeThresholdApplies: boolean;
  requiredAnnualPaymentCents: number;
}

export interface CarryforwardParseResult {
  provenance: "user_attested";
  carryforward: PriorYearCarryforward;
  taxInputUpdate: Partial<TaxReturnInputDraft>;
  safeHarbor: SafeHarborSummary;
  warnings: string[];
}

export interface MergeCarryforwardOptions {
  overwriteNonZero?: boolean;
}

const SINGLE_OR_JOINT_SAFE_HARBOR_AGI_CENTS = 15_000_000;
const MFS_SAFE_HARBOR_AGI_CENTS = 7_500_000;

function resolveAlias(label: string, primary: number | undefined, alias: number | undefined, fallback: number): number {
  if (primary !== undefined && alias !== undefined && primary !== alias) {
    throw new CarryforwardImportError(`Conflicting values for ${label}`);
  }
  return primary ?? alias ?? fallback;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function computeSafeHarbor(
  priorYearFederalTaxCents: number,
  priorYearAgiCents: number,
  filingStatus?: FilingStatus,
): SafeHarborSummary {
  const highIncomeThresholdCents = filingStatus === "mfs" ? MFS_SAFE_HARBOR_AGI_CENTS : SINGLE_OR_JOINT_SAFE_HARBOR_AGI_CENTS;
  const highIncomeThresholdApplies = priorYearAgiCents > highIncomeThresholdCents;
  const requiredAnnualPaymentCents = highIncomeThresholdApplies
    ? mulRateHalfUp(priorYearFederalTaxCents, 110, 100)
    : priorYearFederalTaxCents;
  return { priorYearFederalTaxCents, priorYearAgiCents, highIncomeThresholdCents, highIncomeThresholdApplies, requiredAnnualPaymentCents };
}

export function totalCapitalLossCarryforwardCents(carryforward: PriorYearCarryforward): number {
  return sumSafeCents([carryforward.shortTermLossCarryforwardCents, carryforward.longTermLossCarryforwardCents]);
}

export function buildCarryforwardFromReturn(
  result: TaxCalculationResult,
  extras: Partial<
    Pick<
      PriorYearCarryforward,
      | "amtCreditCarryforwardCents"
      | "passiveActivityLossCarryforwardCents"
      | "charitableContributionCarryoverCents"
      | "traditionalIraBasisCarryforwardCents"
      | "spouseForm8606BasisCarryforwardCents"
    >
  > = {},
): PriorYearCarryforward {
  const checkedExtras = z
    .strictObject({
      amtCreditCarryforwardCents: NonNegativeCentsSchema.optional(),
      passiveActivityLossCarryforwardCents: NonNegativeCentsSchema.optional(),
      charitableContributionCarryoverCents: NonNegativeCentsSchema.optional(),
      traditionalIraBasisCarryforwardCents: NonNegativeCentsSchema.optional(),
      spouseForm8606BasisCarryforwardCents: NonNegativeCentsSchema.optional(),
    })
    .safeParse(extras);
  if (!checkedExtras.success) {
    throw new CarryforwardImportError(`Invalid carryforward supplemental fields: ${checkedExtras.error.issues[0]?.message ?? "invalid"}`);
  }
  const federal = result.federal;
  const passiveBase = Math.max(0, federal.passiveLossDisallowedCents);
  const passiveTotal =
    checkedExtras.data.passiveActivityLossCarryforwardCents !== undefined
      ? checkedExtras.data.passiveActivityLossCarryforwardCents
      : passiveBase;
  const iraBasis =
    checkedExtras.data.traditionalIraBasisCarryforwardCents ?? Math.max(0, federal.form8606?.remainingBasisCarryforwardCents ?? 0);
  const spouseIraBasis =
    checkedExtras.data.spouseForm8606BasisCarryforwardCents ?? Math.max(0, federal.spouseForm8606?.remainingBasisCarryforwardCents ?? 0);
  const washChains = federal.scheduleD.washSaleChains;
  const unsold = (federal.scheduleD.washSaleRollover?.remaining ?? []).map(({ originYear: _year, ...lot }) => lot);
  const deferredWashLots = [...carriedWashBasis(washChains?.deferred ?? []), ...unsold].filter((entry) => entry.basisAdjustmentCents > 0);
  const deferredWashBasis = sumSafeCents(deferredWashLots.map((entry) => entry.basisAdjustmentCents));

  const carryforward: PriorYearCarryforward = {
    schemaVersion: CARRYFORWARD_SCHEMA_VERSION,
    priorTaxYear: federal.taxYear,
    filingStatus: result.filingStatus,
    shortTermLossCarryforwardCents: Math.max(0, federal.scheduleD.shortTermCapitalLossCarryforwardCents),
    longTermLossCarryforwardCents: Math.max(0, federal.scheduleD.longTermCapitalLossCarryforwardCents),
    priorYearFederalTaxCents: Math.max(0, federal.totalTaxCents),
    priorYearAgiCents: federal.agiCents,
    amtCreditCarryforwardCents: checkedExtras.data.amtCreditCarryforwardCents ?? Math.max(0, federal.amtCreditCarryforwardOutCents),
    passiveActivityLossCarryforwardCents: passiveTotal,
    charitableContributionCarryoverCents: checkedExtras.data.charitableContributionCarryoverCents ?? 0,
    qbiLossCarryforwardCents: Math.max(0, federal.qbiLossCarryforwardOutCents),
    ...(federal.qbiSstbLossCarryforwardOutCents > 0 && { qbiSstbLossCarryforwardCents: federal.qbiSstbLossCarryforwardOutCents }),
    ...(iraBasis > 0 ? { traditionalIraBasisCarryforwardCents: iraBasis } : {}),
    ...(spouseIraBasis > 0 ? { spouseForm8606BasisCarryforwardCents: spouseIraBasis } : {}),
    ...(deferredWashBasis > 0 ? { deferredWashSaleBasisCents: deferredWashBasis } : {}),
    ...(deferredWashLots.length > 0 ? { deferredWashSaleLots: deferredWashLots } : {}),
  };
  return parsePriorYearCarryforward(carryforward).carryforward;
}

export function parsePriorYearCarryforward(input: string | unknown): CarryforwardParseResult {
  let raw: unknown = input;
  if (typeof input === "string") {
    const bounded = parseBoundedJson(input, CARRYFORWARD_JSON_LIMITS);
    if (!bounded.ok) {
      throw new CarryforwardImportError(
        bounded.reason === "invalid_json"
          ? "Invalid prior-year carryforward JSON"
          : "Prior-year carryforward JSON exceeds size or complexity limits",
      );
    }
    raw = bounded.value;
  } else if (valueExceedsLimits(input, CARRYFORWARD_JSON_LIMITS)) {
    throw new CarryforwardImportError("Prior-year carryforward JSON exceeds size or complexity limits");
  }
  if (!isPlainRecord(raw)) {
    throw new CarryforwardImportError("Prior-year carryforward payload must be a JSON object");
  }
  if (raw.schemaVersion === undefined) {
    throw new CarryforwardImportError("Missing required schemaVersion in carryforward payload");
  }
  if (typeof raw.schemaVersion !== "number" || !Number.isInteger(raw.schemaVersion) || raw.schemaVersion !== CARRYFORWARD_SCHEMA_VERSION) {
    throw new CarryforwardImportError(
      `Unsupported carryforward schemaVersion ${String(raw.schemaVersion)}; expected ${CARRYFORWARD_SCHEMA_VERSION}`,
    );
  }
  const parsed = CarryforwardPayloadSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.length ? `${issue.path.join(".")}: ` : "";
    throw new CarryforwardImportError(`Invalid carryforward payload: ${path}${issue?.message ?? "validation failed"}`);
  }

  const data = parsed.data;
  const summary = data.result?.federal ?? data.federal;
  if (data.result && data.federal) {
    throw new CarryforwardImportError("Carryforward payload cannot specify both federal and result");
  }

  const shortTermLossCarryforwardCents = resolveAlias(
    "shortTermLossCarryforwardCents",
    data.shortTermLossCarryforwardCents,
    data.priorShortTermLossCarryforwardCents,
    summary?.scheduleD.shortTermCapitalLossCarryforwardCents ?? 0,
  );
  const longTermLossCarryforwardCents = resolveAlias(
    "longTermLossCarryforwardCents",
    data.longTermLossCarryforwardCents,
    data.priorLongTermLossCarryforwardCents,
    summary?.scheduleD.longTermCapitalLossCarryforwardCents ?? 0,
  );
  const qbiLossCarryforwardCents = resolveAlias(
    "qbiLossCarryforwardCents",
    data.qbiLossCarryforwardCents,
    data.priorQbiLossCarryforwardCents,
    summary?.qbiLossCarryforwardOutCents ?? 0,
  );
  const qbiSstbLossCarryforwardCents = data.qbiSstbLossCarryforwardCents ?? summary?.qbiSstbLossCarryforwardOutCents ?? 0;
  const priorYearFederalTaxCents = data.priorYearFederalTaxCents ?? summary?.totalTaxCents ?? 0;
  const priorYearAgiCents = data.priorYearAgiCents ?? summary?.agiCents ?? 0;
  const amtCreditCarryforwardCents = data.amtCreditCarryforwardCents ?? Math.max(0, summary?.amtCreditCarryforwardOutCents ?? 0);
  const traditionalIraBasisCarryforwardCents =
    data.traditionalIraBasisCarryforwardCents ?? Math.max(0, summary?.form8606?.remainingBasisCarryforwardCents ?? 0);
  const hasExplicitSpouseBasis = data.spouseForm8606BasisCarryforwardCents !== undefined;
  const spouseForm8606BasisCarryforwardCents =
    data.spouseForm8606BasisCarryforwardCents ?? Math.max(0, summary?.spouseForm8606?.remainingBasisCarryforwardCents ?? 0);
  const passiveActivityLossCarryforwardCents = data.passiveActivityLossCarryforwardCents ?? summary?.passiveLossDisallowedCents ?? 0;
  const charitableContributionCarryoverCents = data.charitableContributionCarryoverCents ?? 0;
  const chainWash = summary?.scheduleD.washSaleChains;
  const rolloverWash = summary?.scheduleD.washSaleRollover;
  const chainLots = carriedWashBasis(chainWash?.deferred ?? []);
  const rolloverLots = (rolloverWash?.remaining ?? []).map(({ originYear: _year, ...lot }) => lot);
  const snapshotWashSaleLots = [...chainLots, ...rolloverLots].filter((lot) => lot.basisAdjustmentCents > 0);
  const explicitWashLots = data.deferredWashSaleLots;
  const useExplicitWashLots =
    explicitWashLots !== undefined && (explicitWashLots.length > 0 || data.deferredWashSaleBasisCents !== undefined);
  const deferredWashSaleLots = useExplicitWashLots ? explicitWashLots : snapshotWashSaleLots.length > 0 ? snapshotWashSaleLots : undefined;
  if (deferredWashSaleLots && deferredWashSaleLots.length > MAX_DEFERRED_WASH_SALE_LOTS) {
    throw new CarryforwardImportError(
      `Invalid carryforward payload: deferredWashSaleLots exceeds maximum of ${MAX_DEFERRED_WASH_SALE_LOTS}`,
    );
  }
  const priorTaxYear = data.priorTaxYear ?? summary?.taxYear;
  const filingStatus = data.filingStatus ?? data.result?.filingStatus;

  let deferredWashSaleBasisCents: number;
  let safeHarbor: SafeHarborSummary;
  try {
    const hasSnapshotWash = chainWash !== undefined || rolloverWash !== undefined;
    const snapshotWashSaleBasisCents = hasSnapshotWash
      ? sumSafeCents([
          chainWash?.deferredBasisCarryforwardCents ?? sumSafeCents(chainLots.map((lot) => lot.basisAdjustmentCents)),
          rolloverWash?.remainingDeferredBasisCents ?? sumSafeCents(rolloverLots.map((lot) => lot.basisAdjustmentCents)),
        ])
      : undefined;
    deferredWashSaleBasisCents =
      data.deferredWashSaleBasisCents ??
      (explicitWashLots && explicitWashLots.length > 0
        ? sumSafeCents(explicitWashLots.map((lot) => lot.basisAdjustmentCents))
        : (snapshotWashSaleBasisCents ?? 0));
    sumSafeCents([shortTermLossCarryforwardCents, longTermLossCarryforwardCents]);
    safeHarbor = computeSafeHarbor(priorYearFederalTaxCents, priorYearAgiCents, filingStatus);
  } catch (error) {
    throw new CarryforwardImportError(error instanceof Error ? error.message : "Carryforward amount exceeds safe integer cent range", {
      cause: error,
    });
  }

  const carryforward: PriorYearCarryforward = {
    schemaVersion: CARRYFORWARD_SCHEMA_VERSION,
    ...(priorTaxYear !== undefined ? { priorTaxYear } : {}),
    ...(filingStatus !== undefined ? { filingStatus } : {}),
    shortTermLossCarryforwardCents,
    longTermLossCarryforwardCents,
    priorYearFederalTaxCents,
    priorYearAgiCents,
    amtCreditCarryforwardCents,
    passiveActivityLossCarryforwardCents,
    charitableContributionCarryoverCents,
    qbiLossCarryforwardCents,
    ...(qbiSstbLossCarryforwardCents > 0 && { qbiSstbLossCarryforwardCents }),
    ...(traditionalIraBasisCarryforwardCents > 0 ? { traditionalIraBasisCarryforwardCents } : {}),
    ...(hasExplicitSpouseBasis || spouseForm8606BasisCarryforwardCents > 0 ? { spouseForm8606BasisCarryforwardCents } : {}),
    ...(deferredWashSaleBasisCents > 0 ? { deferredWashSaleBasisCents } : {}),
    ...(deferredWashSaleLots && deferredWashSaleLots.length > 0 ? { deferredWashSaleLots } : {}),
  };

  const taxInputUpdate: Partial<TaxReturnInputDraft> = {
    ...(shortTermLossCarryforwardCents > 0 ? { priorShortTermLossCarryforwardCents: shortTermLossCarryforwardCents } : {}),
    ...(longTermLossCarryforwardCents > 0 ? { priorLongTermLossCarryforwardCents: longTermLossCarryforwardCents } : {}),
    ...(qbiLossCarryforwardCents > 0 ? { priorQbiLossCarryforwardCents: qbiLossCarryforwardCents } : {}),
    ...(qbiSstbLossCarryforwardCents > 0 ? { priorQbiSstbLossCarryforwardCents: qbiSstbLossCarryforwardCents } : {}),
    ...(amtCreditCarryforwardCents > 0 ? { priorYearAmtCreditCents: amtCreditCarryforwardCents } : {}),
    ...(traditionalIraBasisCarryforwardCents > 0 ? { form8606: { priorBasisCents: traditionalIraBasisCarryforwardCents } } : {}),
    ...(spouseForm8606BasisCarryforwardCents > 0 ? { spouseForm8606: { priorBasisCents: spouseForm8606BasisCarryforwardCents } } : {}),
  };

  const warnings: string[] = [];
  if (amtCreditCarryforwardCents > 0) warnings.push("Prior-year AMT credit carryforward imported for review (Form 8801).");
  if (passiveActivityLossCarryforwardCents > 0)
    warnings.push("Prior-year passive activity loss carryforward was NOT applied automatically. Enter it manually on Form 8582.");
  if (charitableContributionCarryoverCents > 0)
    warnings.push("Prior-year charitable contribution carryover was NOT applied automatically. Enter it manually on Schedule A.");
  if (traditionalIraBasisCarryforwardCents > 0)
    warnings.push("Prior-year nondeductible traditional IRA basis imported for review (Form 8606 line 2).");
  if (spouseForm8606BasisCarryforwardCents > 0)
    warnings.push("Prior-year spouse nondeductible traditional IRA basis imported for review (Form 8606 line 2).");
  if (deferredWashSaleBasisCents > 0)
    warnings.push(
      "Prior-year deferred wash-sale basis on open positions was imported for review. Adjust replacement lot basis when those positions are sold.",
    );

  warnings.push(
    "Legacy prior-year history is user-attested. Verify missing amounts, original years and activities; omitted balances are not confirmed zero.",
  );
  return { carryforward, taxInputUpdate, safeHarbor, warnings, provenance: "user_attested" };
}

const CARRYFORWARD_CENT_FIELDS = [
  "shortTermLossCarryforwardCents",
  "longTermLossCarryforwardCents",
  "priorYearFederalTaxCents",
  "priorYearAgiCents",
  "amtCreditCarryforwardCents",
  "passiveActivityLossCarryforwardCents",
  "charitableContributionCarryoverCents",
  "qbiLossCarryforwardCents",
  "qbiSstbLossCarryforwardCents",
  "traditionalIraBasisCarryforwardCents",
  "spouseForm8606BasisCarryforwardCents",
  "deferredWashSaleBasisCents",
] as const;

function washSaleLotsConflict(
  first: readonly DeferredWashSaleLotSummary[] | undefined,
  second: readonly DeferredWashSaleLotSummary[] | undefined,
): boolean {
  if (!first?.length || !second?.length) return false;
  if (first.length !== second.length) return true;
  const sig = (lot: DeferredWashSaleLotSummary) =>
    JSON.stringify([
      lot.acquisitionId,
      lot.lossLotId,
      lot.securityKey,
      lot.microShares,
      lot.basisAdjustmentCents,
      lot.tackedAcquiredDate,
      lot.replacementAcquiredDate ?? "",
    ]);
  const a = first.map(sig).sort();
  const b = second.map(sig).sort();
  return a.some((entry, i) => entry !== b[i]);
}

export function carryforwardConflictFields(first: PriorYearCarryforward, second: PriorYearCarryforward): string[] {
  const conflicts: string[] = CARRYFORWARD_CENT_FIELDS.filter((field) => {
    const a = first[field] ?? 0;
    const b = second[field] ?? 0;
    return a !== 0 && b !== 0 && a !== b;
  });
  if (first.priorTaxYear !== undefined && second.priorTaxYear !== undefined && first.priorTaxYear !== second.priorTaxYear)
    conflicts.push("priorTaxYear");
  if (first.filingStatus !== undefined && second.filingStatus !== undefined && first.filingStatus !== second.filingStatus)
    conflicts.push("filingStatus");
  if (washSaleLotsConflict(first.deferredWashSaleLots, second.deferredWashSaleLots)) conflicts.push("deferredWashSaleLots");
  return conflicts;
}

function carryoverExtractFromCarryforward(
  carryforward: PriorYearCarryforward,
  overwrite: boolean,
  existing: Partial<TaxReturnInputDraft> = {},
): PriorYearCarryoverExtract {
  const pick = (value: number | undefined) => (value !== undefined && (value > 0 || overwrite) ? value : undefined);
  const spouse = carryforward.spouseForm8606BasisCarryforwardCents;
  const spouseAllowed = existing.filingStatus === undefined || existing.filingStatus === "mfj";
  const entries = {
    shortTermLossCarryforwardCents: pick(carryforward.shortTermLossCarryforwardCents),
    longTermLossCarryforwardCents: pick(carryforward.longTermLossCarryforwardCents),
    qbiLossCarryforwardCents: pick(carryforward.qbiLossCarryforwardCents),
    qbiSstbLossCarryforwardCents: pick(carryforward.qbiSstbLossCarryforwardCents ?? 0),
    amtCreditCarryforwardCents: pick(carryforward.amtCreditCarryforwardCents),
    primaryIraBasisCents: pick(carryforward.traditionalIraBasisCarryforwardCents ?? 0),
    spouseIraBasisCents: spouseAllowed ? spouse : undefined,
  };
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));
}

export function mergeCarryforwardIntoTaxInput(
  existing: Partial<TaxReturnInputDraft>,
  carryforward: PriorYearCarryforward,
  options: MergeCarryforwardOptions = {},
): Partial<TaxReturnInputDraft> {
  const validated = parsePriorYearCarryforward(carryforward).carryforward;
  const overwrite = options.overwriteNonZero === true;
  const extract = carryoverExtractFromCarryforward(validated, overwrite, existing);
  return hydrateCarryovers(existing, extract, { overwrite }).nextInput;
}
