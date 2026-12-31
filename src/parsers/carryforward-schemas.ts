import { z } from "zod";
import { CARRYFORWARD_JSON_LIMITS, parseBoundedJson } from "../security/json-guard.js";
import { type CarryoverLedger, CarryoverLedgerSchema } from "../tax/core/continuity.js";
import {
  CentsSchema,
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

export type ForeignTaxVintageDraft = NonNullable<TaxReturnInputDraft["foreignTaxCreditVintages"]>[number];

export interface CarryforwardHydrationExtras {
  carryoverLedger?: CarryoverLedger;
  foreignTaxCreditVintages?: ForeignTaxVintageDraft[];
  rejectedVintages?: boolean;
}

export const REJECTED_VINTAGES_WARNING =
  "Foreign tax credit vintages were not imported: each needs a taxYear of 1980 or later, a non-negative amountCents and a known basket, with at most 32 entries.";

export function stripCarryforwardExtras(raw: unknown): { stripped: unknown; extras: CarryforwardHydrationExtras } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { stripped: raw, extras: {} };
  const extras: CarryforwardHydrationExtras = {};
  const hasLedger = "carryoverLedger" in raw;
  const hasVintages = "foreignTaxCreditVintages" in raw;
  if (hasLedger && raw.carryoverLedger !== undefined) {
    const parsed = CarryoverLedgerSchema.safeParse(raw.carryoverLedger);
    if (parsed.success) extras.carryoverLedger = parsed.data;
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
