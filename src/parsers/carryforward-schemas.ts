import { z } from "zod";
import { CARRYFORWARD_JSON_LIMITS, parseBoundedJson } from "../security/json-guard.js";
import { type CarryoverLedger, CarryoverLedgerSchema, FTC_BASKET_KINDS } from "../tax/core/index.js";
import { sumSafeCents } from "../tax/core/money.js";
import {
  CentsSchema,
  type FilingStatus,
  FilingStatusSchema,
  NonNegativeCentsSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../tax/core/schemas.js";

export const CARRYFORWARD_SCHEMA_VERSION = 1 as const;
export const SUPPORTED_CARRYFORWARD_SCHEMA_VERSIONS = [1] as const;

export interface DeferredWashSaleLotSummary {
  acquisitionId: string;
  lossLotId: string;
  securityKey: string;
  microShares: number;
  basisAdjustmentCents: number;
  tackedAcquiredDate: string;
  replacementAcquiredDate?: string | undefined;
}

const DeferredWashSaleLotSchema = z.strictObject({
  acquisitionId: z.string().trim().min(1).max(160),
  lossLotId: z.string().trim().max(160),
  securityKey: z.string().trim().min(1).max(160),
  microShares: z.number().int().min(1),
  basisAdjustmentCents: NonNegativeCentsSchema,
  tackedAcquiredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  replacementAcquiredDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});

const PriorTaxYearSchema = z.number().int().min(2000).max(2099);
const OriginYearSchema = z.number().int().min(1980).max(2100);
export const MAX_DEFERRED_WASH_SALE_LOTS = 500;

const ChainWashSaleLotSchema = DeferredWashSaleLotSchema.extend({
  submittedAcquisitionId: DeferredWashSaleLotSchema.shape.acquisitionId.optional(),
});
const RolloverWashSaleLotSchema = DeferredWashSaleLotSchema.extend({ originYear: OriginYearSchema.optional() });

const FederalSummarySchema = z.object({
  taxYear: PriorTaxYearSchema.optional(),
  agiCents: CentsSchema,
  totalTaxCents: NonNegativeCentsSchema,
  passiveLossDisallowedCents: NonNegativeCentsSchema.optional(),
  qbiLossCarryforwardOutCents: NonNegativeCentsSchema.optional(),
  qbiSstbLossCarryforwardOutCents: NonNegativeCentsSchema.optional(),
  amtCreditCarryforwardOutCents: CentsSchema.optional(),
  form8606: z.object({ remainingBasisCarryforwardCents: CentsSchema }).optional(),
  spouseForm8606: z.object({ remainingBasisCarryforwardCents: CentsSchema }).optional(),
  scheduleD: z.object({
    shortTermCapitalLossCarryforwardCents: NonNegativeCentsSchema,
    longTermCapitalLossCarryforwardCents: NonNegativeCentsSchema,
    washSaleChains: z
      .object({
        deferredBasisCarryforwardCents: NonNegativeCentsSchema,
        deferred: z.array(ChainWashSaleLotSchema).max(MAX_DEFERRED_WASH_SALE_LOTS).optional(),
      })
      .optional(),
    washSaleRollover: z
      .object({
        remainingDeferredBasisCents: NonNegativeCentsSchema.optional(),
        remaining: z.array(RolloverWashSaleLotSchema).max(MAX_DEFERRED_WASH_SALE_LOTS).optional(),
      })
      .optional(),
  }),
});

const SupplementalFieldsSchema = {
  priorTaxYear: PriorTaxYearSchema.optional(),
  filingStatus: FilingStatusSchema.optional(),
  shortTermLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  longTermLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  priorShortTermLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  priorLongTermLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  priorYearFederalTaxCents: NonNegativeCentsSchema.optional(),
  priorYearAgiCents: CentsSchema.optional(),
  amtCreditCarryforwardCents: NonNegativeCentsSchema.optional(),
  passiveActivityLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  charitableContributionCarryoverCents: NonNegativeCentsSchema.optional(),
  qbiLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  qbiSstbLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  priorQbiLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  traditionalIraBasisCarryforwardCents: NonNegativeCentsSchema.optional(),
  spouseForm8606BasisCarryforwardCents: NonNegativeCentsSchema.optional(),
  deferredWashSaleBasisCents: NonNegativeCentsSchema.optional(),
  deferredWashSaleLots: z.array(DeferredWashSaleLotSchema).max(MAX_DEFERRED_WASH_SALE_LOTS).optional(),
};

export const CarryforwardPayloadSchema = z.strictObject({
  schemaVersion: z.literal(CARRYFORWARD_SCHEMA_VERSION),
  ...SupplementalFieldsSchema,
  federal: FederalSummarySchema.optional(),
  result: z.object({ filingStatus: FilingStatusSchema.optional(), federal: FederalSummarySchema }).optional(),
});

export interface PriorYearCarryforward {
  schemaVersion: typeof CARRYFORWARD_SCHEMA_VERSION;
  priorTaxYear?: number;
  filingStatus?: FilingStatus;
  shortTermLossCarryforwardCents: number;
  longTermLossCarryforwardCents: number;
  priorYearFederalTaxCents?: number;
  priorYearAgiCents?: number;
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

export type ForeignTaxVintageDraft = NonNullable<TaxReturnInputDraft["foreignTaxCreditVintages"]>[number];

interface ExplicitLossFields {
  shortTerm?: boolean;
  longTerm?: boolean;
  qbi?: boolean;
}

export interface CarryforwardHydrationExtras {
  carryoverLedger?: CarryoverLedger;
  foreignTaxCreditVintages?: ForeignTaxVintageDraft[];
  rejectedVintages?: boolean;
  rejectedLedger?: boolean;
  explicitLossFields?: ExplicitLossFields;
}

export const REJECTED_VINTAGES_WARNING =
  "Foreign tax credit vintages were not imported: each needs a taxYear of 1980 or later, a non-negative amountCents and a known basket, with at most 32 entries.";

export const REJECTED_LEDGER_WARNING = "Carryover ledger was not imported: verify the ledger schema, entry years, and review warnings.";

export function rejectedExtrasWarnings(extras: CarryforwardHydrationExtras): string[] {
  return [...(extras.rejectedVintages ? [REJECTED_VINTAGES_WARNING] : []), ...(extras.rejectedLedger ? [REJECTED_LEDGER_WARNING] : [])];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readExplicitLossFields(raw: Record<string, unknown>): ExplicitLossFields {
  const result = isRecord(raw.result) ? raw.result : undefined;
  const federal = isRecord(result?.federal) ? result.federal : isRecord(raw.federal) ? raw.federal : undefined;
  const scheduleD = isRecord(federal?.scheduleD) ? federal.scheduleD : undefined;
  const shortTerm =
    raw.shortTermLossCarryforwardCents !== undefined ||
    raw.priorShortTermLossCarryforwardCents !== undefined ||
    scheduleD?.shortTermCapitalLossCarryforwardCents !== undefined;
  const longTerm =
    raw.longTermLossCarryforwardCents !== undefined ||
    raw.priorLongTermLossCarryforwardCents !== undefined ||
    scheduleD?.longTermCapitalLossCarryforwardCents !== undefined;
  const qbi =
    raw.qbiLossCarryforwardCents !== undefined ||
    raw.priorQbiLossCarryforwardCents !== undefined ||
    federal?.qbiLossCarryforwardOutCents !== undefined;
  return { ...(shortTerm ? { shortTerm: true } : {}), ...(longTerm ? { longTerm: true } : {}), ...(qbi ? { qbi: true } : {}) };
}

export function extractVintagesFromLedger(ledger: CarryoverLedger | undefined): ForeignTaxVintageDraft[] {
  if (!ledger) return [];
  const vintages: ForeignTaxVintageDraft[] = [];
  for (const row of ledger.entries) {
    const basket = Object.entries(FTC_BASKET_KINDS).find(([, kind]) => kind === row.kind)?.[0];
    if (
      (basket === "passive" || basket === "general" || basket === "foreign_branch") &&
      row.originYear !== undefined &&
      row.amountCents > 0
    ) {
      vintages.push({ basket, taxYear: row.originYear, amountCents: row.amountCents });
    }
  }
  return vintages;
}

export function extractScalarsFromLedger(ledger: CarryoverLedger | undefined): {
  shortTermLossCarryforwardCents?: number;
  longTermLossCarryforwardCents?: number;
  qbiLossCarryforwardCents?: number;
  qbiSstbLossCarryforwardCents?: number;
  amtCreditCarryforwardCents?: number;
  primaryIraBasisCents?: number;
  spouseIraBasisCents?: number;
} {
  if (!ledger) return {};
  const total = (kind: CarryoverLedger["entries"][number]["kind"]) =>
    sumSafeCents(ledger.entries.filter((row) => row.kind === kind).map((row) => row.amountCents));
  const st = total("shortTerm");
  const lt = total("longTerm");
  const qbi = total("qbi");
  const sstb = total("sstb");
  const amt = total("amt");
  const ira = total("ira");
  const spouseIra = total("spouseIra");
  return {
    ...(st > 0 ? { shortTermLossCarryforwardCents: st } : {}),
    ...(lt > 0 ? { longTermLossCarryforwardCents: lt } : {}),
    ...(qbi > 0 ? { qbiLossCarryforwardCents: qbi } : {}),
    ...(sstb > 0 ? { qbiSstbLossCarryforwardCents: sstb } : {}),
    ...(amt > 0 ? { amtCreditCarryforwardCents: amt } : {}),
    ...(ira > 0 ? { primaryIraBasisCents: ira } : {}),
    ...(spouseIra > 0 ? { spouseIraBasisCents: spouseIra } : {}),
  };
}

export function stripCarryforwardExtras(raw: unknown): { stripped: unknown; extras: CarryforwardHydrationExtras } {
  if (!isRecord(raw)) return { stripped: raw, extras: {} };
  const extras: CarryforwardHydrationExtras = { explicitLossFields: readExplicitLossFields(raw) };
  const hasLedger = "carryoverLedger" in raw;
  const hasVintages = "foreignTaxCreditVintages" in raw;
  if (hasLedger && raw.carryoverLedger !== undefined) {
    const parsed = CarryoverLedgerSchema.safeParse(raw.carryoverLedger);
    if (parsed.success) extras.carryoverLedger = parsed.data;
    else extras.rejectedLedger = true;
  }
  if (hasVintages && raw.foreignTaxCreditVintages !== undefined) {
    const parsed = TaxReturnInputSchema.shape.foreignTaxCreditVintages.safeParse(raw.foreignTaxCreditVintages);
    if (!parsed.success) extras.rejectedVintages = true;
    else if (parsed.data && parsed.data.length > 0) extras.foreignTaxCreditVintages = parsed.data;
  }
  const stripped =
    hasLedger || hasVintages
      ? Object.fromEntries(Object.entries(raw).filter(([k]) => k !== "carryoverLedger" && k !== "foreignTaxCreditVintages"))
      : raw;
  return { stripped, extras };
}

export function parseCarryforwardJsonExtras(input: string): { stripped: unknown; extras: CarryforwardHydrationExtras } {
  const bounded = parseBoundedJson(input, CARRYFORWARD_JSON_LIMITS);
  if (!bounded.ok) {
    throw new Error(
      bounded.reason === "invalid_json"
        ? "Invalid prior-year carryforward JSON"
        : "Prior-year carryforward JSON exceeds size or complexity limits",
    );
  }
  return stripCarryforwardExtras(bounded.value);
}
