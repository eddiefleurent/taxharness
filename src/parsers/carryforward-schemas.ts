import { z } from "zod";
import { CentsSchema, FilingStatusSchema, NonNegativeCentsSchema } from "../tax/core/schemas.js";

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
