import { z } from "zod";
import { CentsSchema, FilingStatusSchema, NonNegativeCentsSchema, US_STATE_CODES } from "./core/schemas.js";
import { PACKET_FORMS } from "./second-opinion-lines.js";

const PACKET_CENTS_LIMIT = 9_000_000_000_000_000;
const DIGIT_SEPARATORS = /(?<=\p{Nd})[\s.\-/\u2010-\u2015\u2212]+(?=\p{Nd})/gu;
const NINO_SHAPE = /(?<![\p{L}\p{N}])[A-Z]{2}(?:[\s-]?\p{Nd}{2}){3}[\s-]?[A-D](?![\p{L}\p{N}])/iu;

function hasTaxIdShape(text: string): boolean {
  const folded = text.normalize("NFKC");
  return /\p{Nd}{9,}/u.test(folded.replace(DIGIT_SEPARATORS, "")) || NINO_SHAPE.test(folded);
}

const safeText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((text) => !hasTaxIdShape(text), "Remove taxpayer identification numbers from extracted text.");
const originYear = z.int().min(1980).max(2100);
const isoDate = z.iso.date();

export const FiledLineEvidenceSchema = z.strictObject({
  page: z.int().min(1).max(500),
  printedLabel: safeText(160),
  legibility: z.enum(["clear", "degraded"]),
  sourceKind: z.enum(["acroform", "byok_pdf", "local_mcp", "manual"]).optional(),
});
export type FiledLineEvidence = z.output<typeof FiledLineEvidenceSchema>;

export const filedLineShape = {
  form: z.enum(PACKET_FORMS),
  line: z.string().trim().min(1).max(64),
  state: z.enum(US_STATE_CODES).optional(),
  amountCents: z.int().min(-PACKET_CENTS_LIMIT).max(PACKET_CENTS_LIMIT),
};

export function stateMatchesForm(row: { form: string; state?: string | undefined }): boolean {
  return (row.form === "State") === (row.state !== undefined);
}

export const DeferredWashLotExtractSchema = z.strictObject({
  acquisitionId: z.string().trim().min(1).max(160),
  lossLotId: z.string().trim().max(160),
  securityKey: z.string().trim().min(1).max(160),
  microShares: z.int().positive(),
  basisAdjustmentCents: NonNegativeCentsSchema,
  tackedAcquiredDate: isoDate,
  replacementAcquiredDate: isoDate.optional(),
});

const CARRYOVER_CITATION_FIELDS = [
  "shortTermLossCarryforwardCents",
  "longTermLossCarryforwardCents",
  "passiveLossCarryforwardCents",
  "nolPre2018CarryforwardCents",
  "nolPost2017CarryforwardCents",
  "amtCreditCarryforwardCents",
  "qbiLossCarryforwardCents",
  "qbiSstbLossCarryforwardCents",
  "primaryIraBasisCents",
  "spouseIraBasisCents",
  "foreignTaxCreditVintages",
  "charitableVintages",
  "priorYearAgiCents",
  "priorYearTaxCents",
] as const;
export type CarryoverCitationField = (typeof CARRYOVER_CITATION_FIELDS)[number];

const CarryoverCitationSchema = z.strictObject({
  field: z.enum(CARRYOVER_CITATION_FIELDS),
  originYear: originYear.optional(),
  basket: z.enum(["passive", "general", "foreign_branch"]).optional(),
  charityKind: z.enum(["cash", "nonCash", "conservation"]).optional(),
  evidence: FiledLineEvidenceSchema,
});
export type CarryoverCitation = z.output<typeof CarryoverCitationSchema>;

export const PriorYearCarryoverExtractSchema = z.strictObject({
  shortTermLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  longTermLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  deferredWashSaleLots: z.array(DeferredWashLotExtractSchema).max(500).optional(),
  foreignTaxCreditVintages: z
    .array(z.strictObject({ basket: z.enum(["passive", "general", "foreign_branch"]), originYear, amountCents: NonNegativeCentsSchema }))
    .max(32)
    .optional(),
  charitableVintages: z
    .array(z.strictObject({ kind: z.enum(["cash", "nonCash", "conservation"]), originYear, amountCents: NonNegativeCentsSchema }))
    .max(64)
    .optional(),
  passiveLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  nolPre2018CarryforwardCents: NonNegativeCentsSchema.optional(),
  nolPost2017CarryforwardCents: NonNegativeCentsSchema.optional(),
  amtCreditCarryforwardCents: NonNegativeCentsSchema.optional(),
  qbiLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  qbiSstbLossCarryforwardCents: NonNegativeCentsSchema.optional(),
  primaryIraBasisCents: NonNegativeCentsSchema.optional(),
  spouseIraBasisCents: NonNegativeCentsSchema.optional(),
  safeHarbor: z
    .strictObject({
      priorYearAgiCents: CentsSchema.optional(),
      priorYearTaxCents: NonNegativeCentsSchema.optional(),
      priorYearFilingStatus: FilingStatusSchema.optional(),
    })
    .optional(),
  citations: z.array(CarryoverCitationSchema).max(128).optional(),
});
export type PriorYearCarryoverExtract = z.output<typeof PriorYearCarryoverExtractSchema>;

const FiledDraftLineSchema = z.strictObject({ ...filedLineShape, evidence: FiledLineEvidenceSchema }).refine(stateMatchesForm);

export const FiledPacketDraftSchema = z.strictObject({
  taxYear: z.int().min(2000).max(2100).optional(),
  confirmed: z.boolean().default(false),
  lines: z.array(FiledDraftLineSchema).max(500),
  carryovers: PriorYearCarryoverExtractSchema.optional(),
  omittedPages: z.array(z.int().min(1).max(500)).max(500).optional(),
  warnings: z.array(safeText(500)).max(64),
});
export type FiledPacketDraft = z.output<typeof FiledPacketDraftSchema>;

export function confirmedPacketLines(draft: FiledPacketDraft) {
  if (!draft.confirmed) return { ok: false as const, reason: "Confirm the extracted lines before comparing or rolling forward." };
  if (!draft.lines.length) return { ok: false as const, reason: "Add at least one confirmed line." };
  return { ok: true as const, taxYear: draft.taxYear, lines: draft.lines };
}
