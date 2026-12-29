import { z } from "zod";
import { ProgressSchema } from "../pipeline/filing-progress.js";
import type { PageAuditRecord, RecordSources } from "../pipeline/types.js";
import { MAX_RETURN_BYTES } from "../security/json-guard.js";
import {
  ExtractionFailureReasonSchema,
  FilingStatusSchema,
  RoundingModeSchema,
  StateCodeSchema,
  TaxReturnInputSchema,
  TaxYearSchema,
} from "../tax/core/schemas.js";
import { AnswersSchema, EXPECTED_CATEGORIES, InventorySchema, PriorYearReturnSummarySchema } from "../tax/index.js";
import { ArchivedFiledReturnSchema } from "./filed-archive-schema.js";

export const SNAPSHOT_FORMAT = "taxharness-return-snapshot" as const;
export const SNAPSHOT_LEGACY_VERSION = 1 as const;
export const SNAPSHOT_VERSION = 2 as const;
export const MAX_SNAPSHOT_BYTES = MAX_RETURN_BYTES;

const PdfSourceSchema = z.strictObject({
  uploadIndex: z.number().int().min(0).max(10_000),
  physicalPage: z.number().int().min(1).max(10_000).optional(),
  format: z.enum(["csv", "spreadsheet", "txf", "ai-pdf"]).optional(),
});

const ImportWarningSchema = z.strictObject({
  filename: z.string().max(1_000),
  message: z.string().max(10_000),
  sources: z.array(PdfSourceSchema).max(500).optional(),
});

const SnapshotOptionsSchema = z.strictObject({
  taxYear: TaxYearSchema,
  filingStatus: FilingStatusSchema,
  state: StateCodeSchema,
  roundingMode: RoundingModeSchema,
  qualifyingSurvivingSpouse: z.boolean().optional(),
});

const ConfirmationsSchema = z
  .object({})
  .catchall(z.string().max(10_000))
  .refine((value) => Object.keys(value).length <= 5_000, "Too many confirmations");

const RecordSourceIndexMapSchema = z
  .object({})
  .catchall(PdfSourceSchema)
  .refine(
    (value) => Object.keys(value).every((key) => /^\d+$/.test(key)) && Object.keys(value).length <= 10_000,
    "Invalid record source index map",
  );

const SnapshotRecordSourcesSchema: z.ZodType<RecordSources> = z.strictObject({
  w2s: RecordSourceIndexMapSchema,
  form1099Ints: RecordSourceIndexMapSchema,
  form1099Divs: RecordSourceIndexMapSchema,
  capitalLots: RecordSourceIndexMapSchema,
  form1099Rs: RecordSourceIndexMapSchema.optional(),
  form1099Necs: RecordSourceIndexMapSchema.optional(),
  form1099Miscs: RecordSourceIndexMapSchema.optional(),
  form1099Gs: RecordSourceIndexMapSchema.optional(),
  form1099Ks: RecordSourceIndexMapSchema.optional(),
  formW2Gs: RecordSourceIndexMapSchema.optional(),
  form1098Es: RecordSourceIndexMapSchema.optional(),
  form1098s: RecordSourceIndexMapSchema.optional(),
  form1095As: RecordSourceIndexMapSchema.optional(),
  form1099SAs: RecordSourceIndexMapSchema.optional(),
  ssa1099s: RecordSourceIndexMapSchema.optional(),
});

const UnreadDocsSchema = z
  .object({})
  .catchall(z.number().int().min(0).max(100_000))
  .refine((value) => Object.keys(value).length <= 5_000, "Too many unread document entries");

const SnapshotImportSourcesSchema = z.strictObject({
  records: SnapshotRecordSourcesSchema.optional(),
  unreadDocs: UnreadDocsSchema.optional(),
});

const PriorHintsSchema = z.strictObject({
  priorTaxYear: z.number().int(),
  hadBankInterest: z.boolean().optional(),
  hadRetirement: z.boolean().optional(),
  hadSideGig: z.boolean().optional(),
  hadBrokerage: z.boolean().optional(),
});

const SubmittedPathDigestsSchema = z.array(z.string().regex(/^[0-9a-f]{64}$/)).max(10_000);

export const PriorYearsByDigestSchema = z.record(
  z.string().regex(/^[0-9a-f]{64}$/),
  z.union([z.array(z.number().int()), z.record(z.string().regex(/^(page|year):\d+$/), z.number().int())]),
);

export type PriorYearsByDigest = z.infer<typeof PriorYearsByDigestSchema>;
const SubmittedProvenanceEntrySchema = z.strictObject({
  pathDigest: z.string().regex(/^[0-9a-f]{64}$/),
  formKind: z.enum(["form1098", "form1095A"]),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
});
const SubmittedProvenanceSchema = z.array(SubmittedProvenanceEntrySchema).max(10_000);
const ArchivedFiledReturnsSchema = z.array(ArchivedFiledReturnSchema).max(1_000);

const SnapshotIngestWarningSchema = z.strictObject({
  fileIndex: z.number().int().min(0).optional(),
  code: z.string().min(1).max(120).optional(),
  message: z.string().min(1).max(2_000),
});

export type SnapshotPriorHints = z.infer<typeof PriorHintsSchema>;
export type SnapshotIngestWarning = z.infer<typeof SnapshotIngestWarningSchema>;
export type SnapshotSubmittedProvenanceEntry = z.infer<typeof SubmittedProvenanceEntrySchema>;

const JudgeCheckSchema = z.strictObject({
  id: z.enum(["values_grounded", "no_dropped_boxes", "null_zero_correct", "no_column_swap", "record_count_correct"]),
  yesProb: z.number().finite().min(0).max(1),
  passed: z.boolean(),
});

const JudgeSummarySchema = z.strictObject({
  passed: z.boolean(),
  yesProb: z.number().finite().min(0).max(1),
  needsEscalation: z.boolean(),
  checks: z.array(JudgeCheckSchema).max(20).optional(),
  error: z.string().max(2_000).optional(),
});

const ReceiptFailureSchema = z.strictObject({
  code: z.string().max(200),
  severity: z.enum(["hard", "soft"]).optional(),
  message: z.string().max(2_000).optional(),
  formType: z.string().max(100).optional(),
  recordIndex: z.number().int().min(0).max(100_000).optional(),
  field: z.string().max(200).optional(),
});

const DisagreementValueSchema = z.union([z.number().finite(), z.string().max(2_000), z.boolean(), z.null()]);

const DisagreementRecordSchema = z.strictObject({
  formType: z.string().max(100),
  recordIndex: z.number().int().min(0).max(100_000),
  field: z.string().max(200),
  valueA: DisagreementValueSchema,
  valueB: DisagreementValueSchema,
  kind: z.enum(["value", "null_vs_zero", "record_count"]),
  critical: z.boolean(),
});

const CallTelemetrySchema = z.strictObject({
  stage: z.enum(["triage", "extract_a", "extract_b", "escalation", "second_read", "judge"]),
  model: z.string().max(200),
  promptTokens: z.number().int().min(0).nullable(),
  cachedPromptTokens: z.number().int().min(0).nullable().optional(),
  completionTokens: z.number().int().min(0).nullable(),
  estimatedCostUsd: z.number().finite().min(0),
  costReported: z.boolean(),
  latencyMs: z.number().finite().min(0),
  startedAtMs: z.number().finite().min(0).optional(),
  escalated: z.boolean(),
  shadowDisagreements: z.number().int().min(0),
  ok: z.boolean(),
  error: z.string().max(1_000).optional(),
  errorDetail: z.string().max(4_000).optional(),
  schemaIssues: z.array(z.string().max(500)).max(200).optional(),
  disputeKeys: z.array(z.string().max(500)).max(200).optional(),
});

const PageAuditTriageSchema = z.strictObject({
  formType: z.string().max(100),
  formTypeConfidence: z.number().finite().min(0).max(1),
  route: z.string().max(100),
  model: z.string().max(200),
  costUsd: z.number().finite().min(0).nullable(),
});

const auditCommonShape = {
  source: PdfSourceSchema.optional(),
  filename: z.string().max(1_000),
  pageIndex: z.number().int().min(0).max(100_000),
  triage: PageAuditTriageSchema,
  outcome: z.enum(["records_extracted", "nothing_to_import", "unresolved"]).optional(),
  skipReason: z
    .enum([
      "rollup_total",
      "digital_asset_summary",
      "void_statement",
      "unsupported_form",
      "blank_page",
      "non_reportable_disclosure",
      "no_tax_content",
      "supplemental_detail",
      "prior_year_1040",
    ])
    .optional(),
  keptPayload: z.enum(["first", "frontier"]).optional(),
  totalCostUsd: z.number().finite().min(0),
  escalationReasons: z.array(z.string().max(500)).max(100).optional(),
  receipts: z.strictObject({ passed: z.boolean(), hardFail: z.boolean(), failures: z.array(ReceiptFailureSchema).max(500) }).optional(),
  judge: JudgeSummarySchema.nullable().optional(),
  finalJudge: JudgeSummarySchema.nullable().optional(),
  disagreements: z.array(DisagreementRecordSchema).max(500).optional(),
  needsHumanReview: z.boolean().optional(),
  noiseRescued: z.boolean().optional(),
  stateFromPageText: z.number().int().min(0).max(1_000).optional(),
  secondRead: z.enum(["accepted", "rejected", "failed"]).optional(),
  legibilityReview: z.boolean().optional(),
  extractionFailure: ExtractionFailureReasonSchema.optional(),
  ownerAttribution: z.enum(["primary", "spouse", "ambiguous", "unmatched"]).optional(),
  telemetry: z.array(CallTelemetrySchema).max(100).optional(),
  disputeKeys: z.array(z.string().max(500)).max(200).optional(),
  pageProfile: z
    .enum(["brokerage_detail", "brokerage_summary", "supplemental_detail", "w2", "simple_1099", "prior_1040", "other"])
    .optional(),
  detailGate: z
    .enum([
      "deferred_verified",
      "deferred_repaired",
      "not_pure",
      "row_checksum_fail",
      "no_statement_match",
      "dual_default",
      "supplemental_skipped",
      "supplemental_extracted",
    ])
    .optional(),
};

const SnapshotAuditRecordSchema: z.ZodType<PageAuditRecord> = z.union([
  z.strictObject({
    ...auditCommonShape,
    skippedAsNoise: z.literal(true),
    modelUsed: z.null(),
    escalated: z.literal(false),
    recordsExtracted: z.literal(0),
  }),
  z.strictObject({
    ...auditCommonShape,
    skippedAsNoise: z.literal(false),
    modelUsed: z.string().max(200).nullable(),
    escalated: z.boolean(),
    recordsExtracted: z.number().int().min(0).max(100_000),
  }),
]);

function optionsMatchTaxInput(body: {
  options: z.infer<typeof SnapshotOptionsSchema>;
  taxInput: z.infer<typeof TaxReturnInputSchema>;
}): boolean {
  return (
    body.taxInput.taxYear === body.options.taxYear &&
    body.taxInput.filingStatus === body.options.filingStatus &&
    body.taxInput.state === body.options.state &&
    body.taxInput.roundingMode === body.options.roundingMode &&
    (body.taxInput.qualifyingSurvivingSpouse === true) === (body.options.qualifyingSurvivingSpouse === true)
  );
}

export const OPTIONS_MISMATCH_MESSAGE =
  "Snapshot tax year, filing status, state, rounding mode, and surviving spouse status must match the return options";

export const SnapshotV1BodySchema = z
  .strictObject({
    options: SnapshotOptionsSchema,
    taxInput: TaxReturnInputSchema,
    confirmations: ConfirmationsSchema,
    importWarnings: z.array(ImportWarningSchema).max(5_000),
  })
  .refine(optionsMatchTaxInput, OPTIONS_MISMATCH_MESSAGE);

export const SnapshotV2BodySchema = z
  .strictObject({
    options: SnapshotOptionsSchema,
    taxInput: TaxReturnInputSchema,
    confirmations: ConfirmationsSchema,
    importWarnings: z.array(ImportWarningSchema).max(5_000),
    deferredCategories: z.array(z.string().max(200)).max(500),
    checkedTransferLines: z.array(z.string().max(500)).max(5_000),
    expectedIncomeTypes: z.array(z.string().max(200)).max(100),
    expected: z.array(z.enum(EXPECTED_CATEGORIES)).max(EXPECTED_CATEGORIES.length).optional(),
    filingProgress: ProgressSchema,
    inventory: InventorySchema,
    answers: AnswersSchema,
    importSources: SnapshotImportSourcesSchema.optional(),
    audit: z.array(SnapshotAuditRecordSchema).max(5_000).optional(),
    prior: PriorHintsSchema.optional(),
    priorSummary: PriorYearReturnSummarySchema.optional(),
    ingestWarnings: z.array(SnapshotIngestWarningSchema).max(500).optional(),
    priorYearsByDigest: PriorYearsByDigestSchema.optional(),
    submittedPathDigests: SubmittedPathDigestsSchema.optional(),
    submittedProvenance: SubmittedProvenanceSchema.optional(),
    filedArchives: ArchivedFiledReturnsSchema.optional(),
    archivedFiledReturns: ArchivedFiledReturnsSchema.optional(),
    archivedReturns: ArchivedFiledReturnsSchema.optional(),
    filedReturns: ArchivedFiledReturnsSchema.optional(),
    archives: ArchivedFiledReturnsSchema.optional(),
  })
  .refine(optionsMatchTaxInput, OPTIONS_MISMATCH_MESSAGE);

export const SnapshotEnvelopeSchema = z.strictObject({
  format: z.literal(SNAPSHOT_FORMAT),
  version: z.union([z.literal(SNAPSHOT_LEGACY_VERSION), z.literal(SNAPSHOT_VERSION)]),
  savedAt: z.iso.datetime(),
  checksum: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  body: z.unknown(),
});
