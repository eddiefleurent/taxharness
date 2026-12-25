import type {
  CallTelemetry,
  DecisionsClientConfig,
  EngineRecords,
  ExtractedPagePayload,
  ExtractorConfig,
  Form1098Record,
  Form3921Record,
  Form3922Record,
  NativePdfModels,
  NativePdfRead,
  NormalizedPage,
  StageSpanListener,
} from "../ai/index.js";
import type { IngestMimeType, PriorYearCarryforward, TxfReferenceProfile } from "../parsers/index.js";
import type { Form8962Month } from "../tax/core/form-8962.js";
import type {
  ExtractionFailureReason,
  FilingStatus,
  Form1098E,
  Form1099Div,
  Form1099G,
  Form1099Int,
  Form1099K,
  Form1099Misc,
  Form1099Nec,
  Form1099R,
  Form1099Sa,
  FormSSA1099,
  FormW2G,
  StateCode,
  TaxReturnInput,
  W2,
} from "../tax/core/schemas.js";
import type { Form1099Q } from "../tax/core/schemas-forms.js";
import type { ScheduleK1Detail } from "../tax/core/schemas-k1.js";
import type { PriorYearReturnSummary } from "../tax/index.js";
import type { FileIntakeTelemetry } from "./dedupe-intake-stats.js";
import type { Native1099C, Native1099Ltc } from "./special-forms-assembly.js";

export type { FileIntakeSourceKind, FileIntakeTelemetry } from "./dedupe-intake-stats.js";
export const INGEST_STREAM_TYPE = "application/x-ndjson";
export type IngestProgress =
  { stage: "preparing"; completed: number; total?: number } | { stage: "reading"; completed: number; total: number };
export interface W2OwnerHints {
  primaryNames?: readonly string[];
  spouseNames?: readonly string[];
  primaryTokens?: readonly string[];
  spouseTokens?: readonly string[];
}
export type OwnerAttribution = "primary" | "spouse" | "ambiguous" | "unmatched";
export type StatementLifecycle = "normal" | "corrected" | "superseded_original";

export interface PageStatementMeta {
  lifecycle: StatementLifecycle;
  account: string | null;
  uniqueAccount: string | null;
  recipient: string | null;
  ownerHint?: "primary" | "spouse" | "joint" | null;
  continuation: boolean;
  explicitContinuation?: boolean;
  standaloneHeader?: boolean;
  formKind?: string | null;
}

export type RecordIdentities = WeakMap<object, string>;
export type RecordAccountIds = WeakMap<object, string>;
export type RecordDocIds = WeakMap<object, string>;
export type RecordOwners = WeakMap<object, string>;
export type RecordSummaryFlags = WeakMap<object, boolean>;
export type RecordDocIdSets = WeakMap<object, Set<string>>;
export type RecordMergeLineage = WeakMap<object, readonly object[]>;
export type RecordLifecycleLike = WeakMap<object, { lifecycle: string; recipient?: string | null }>;

export type PipelineMimeType = IngestMimeType | "application/json" | "text/markdown";

type JudgeCheckId = "values_grounded" | "no_dropped_boxes" | "null_zero_correct" | "no_column_swap" | "record_count_correct";
type SecondReadOutcome = "accepted" | "rejected" | "failed";
type EscalationReason = string;

interface ReceiptFailure {
  code: string;
  severity?: "hard" | "soft";
  message?: string;
  formType?: string;
  recordIndex?: number;
  field?: string;
}

interface DisagreementRecord {
  formType: string;
  recordIndex: number;
  field: string;
  valueA: number | string | boolean | null;
  valueB: number | string | boolean | null;
  kind: "value" | "null_vs_zero" | "record_count";
  critical: boolean;
}

interface PageAuditTriage {
  formType: string;
  formTypeConfidence: number;
  route: string;
  model: string;
  costUsd: number | null;
}

interface IngestDocumentCommon {
  filename: string;
  content: Uint8Array | string;
  brokerHint?: string;
  uploadIndex?: number;
}

export type IngestDocument = IngestDocumentCommon &
  (
    | { mimeType: "application/x-txf" | "application/zip"; txfReferenceProfile?: TxfReferenceProfile }
    | { mimeType: Exclude<PipelineMimeType, "application/x-txf" | "application/zip">; txfReferenceProfile?: never }
  );

export class MissingOpenRouterKeyError extends Error {}
export { IngestRowLimitError } from "../parsers/index.js";
export class IngestPageLimitError extends Error {
  constructor(readonly maxPages: number) {
    super("too_many_pages");
  }
}

interface AuditJudgeCheck {
  id: JudgeCheckId;
  yesProb: number;
  passed: boolean;
}

interface AuditJudgeSummary {
  passed: boolean;
  yesProb: number;
  needsEscalation: boolean;
  checks?: readonly AuditJudgeCheck[];
  error?: string;
}

export interface ExtractedInfoRecordLists {
  w2s: W2[];
  form1099Ints: Form1099Int[];
  form1099Divs: Form1099Div[];
  form1099Rs: Form1099R[];
  form1099Necs: Form1099Nec[];
  form1099Miscs: Form1099Misc[];
  form3921s: Form3921Record[];
  form3922s: Form3922Record[];
  form1098s: Form1098Record[];
  form1099Gs: Form1099G[];
  form1099Ks: Form1099K[];
  formW2Gs: FormW2G[];
  form1098Es: Form1098E[];
  form1099Qs: Form1099Q[];
  form1099SAs: Form1099Sa[];
  ssa1099s: FormSSA1099[];
}

export type ReadonlyExtractedInfoRecordLists = {
  [K in keyof ExtractedInfoRecordLists]?: readonly ExtractedInfoRecordLists[K][number][];
};

export type SourceFormat = "csv" | "spreadsheet" | "txf" | "ai-pdf";
export interface PdfSource {
  uploadIndex: number;
  physicalPage?: number;
  format?: SourceFormat;
}

type OptionalRecordSourceKind =
  | "form1099Rs"
  | "form1099Necs"
  | "form1099Miscs"
  | "form1099Gs"
  | "form1099Ks"
  | "formW2Gs"
  | "form1098Es"
  | "form1098s"
  | "form1095As"
  | "form1099Qs"
  | "form1099SAs"
  | "ssa1099s"
  | "scheduleK1s";
export type RecordSources = Record<"w2s" | "form1099Ints" | "form1099Divs" | "capitalLots", Partial<Record<number, PdfSource>>> &
  Partial<Record<OptionalRecordSourceKind, Partial<Record<number, PdfSource>>>>;
interface PageAuditCommon {
  source?: PdfSource;
  filename: string;
  pageIndex: number;
  triage: PageAuditTriage;
  outcome?: "records_extracted" | "nothing_to_import" | "unresolved";
  skipReason?:
    | "rollup_total"
    | "digital_asset_summary"
    | "void_statement"
    | "unsupported_form"
    | "blank_page"
    | "non_reportable_disclosure"
    | "no_tax_content"
    | "supplemental_detail"
    | "prior_year_1040";
  keptPayload?: KeptPayload;
  totalCostUsd: number;
  escalationReasons?: EscalationReason[];
  receipts?: { passed: boolean; hardFail: boolean; failures: ReceiptFailure[] };
  judge?: AuditJudgeSummary | null;
  finalJudge?: AuditJudgeSummary | null;
  disagreements?: DisagreementRecord[];
  needsHumanReview?: boolean;
  noiseRescued?: boolean;
  stateFromPageText?: number;
  secondRead?: SecondReadOutcome;
  legibilityReview?: boolean;
  extractionFailure?: ExtractionFailureReason;
  ownerAttribution?: OwnerAttribution;
  telemetry?: CallTelemetry[];
  disputeKeys?: string[];
  pageProfile?: NativePdfRead["pageProfile"];
  detailGate?: NativePdfRead["detailGate"];
}

export type PageAuditRecord = PageAuditCommon &
  (
    | { skippedAsNoise: true; modelUsed: null; escalated: false; recordsExtracted: 0 }
    | { skippedAsNoise: false; modelUsed: string | null; escalated: boolean; recordsExtracted: number }
  );

export interface DisagreementLogEntry extends DisagreementRecord {
  filename: string;
  pageIndex: number;
}

export interface IngestPipelineResult {
  taxInput: TaxReturnInput;
  audit: PageAuditRecord[];
  recordSources: RecordSources;
  totalCostUsd: number;
  duplicatesDropped: number;
  telemetry: CallTelemetry[];
  disagreements: DisagreementLogEntry[];
  pagesNeedingReview: number;
  importWarnings: Array<{ filename: string; message: string; sources?: PdfSource[] }>;
  fileIntake?: FileIntakeTelemetry[];
  isoExercises?: Form3921Record[];
  esppTransfers?: Form3922Record[];
  form1098s?: Form1098Record[];
  carryforward?: PriorYearCarryforward;
  priorReturnSummary?: PriorYearReturnSummary;
}

interface ExtractedPageEvent {
  filename: string;
  pageIndex: number;
  payload: ExtractedPagePayload;
}

interface PendingPageSpan {
  pageKey: string;
  documentKey: string;
  startedAtMs: number;
  endedAtMs: number;
  attributes: Record<string, string | number | boolean>;
  status: "ok" | "error";
}

export interface PageStageResult {
  audit: PageAuditRecord;
  telemetry: CallTelemetry[];
  disagreements: DisagreementLogEntry[];
  importWarnings: Array<{ filename: string; message: string }>;
  unsupportedForms: string[];
  records: EngineRecords | null;
  nativePage?: NormalizedPage;
  nativeRecords?: EngineRecords[];
  educationHealth?: NativeEducationHealth;
  specialForms?: NativeSpecialForms;
  priorReturnSummary?: PriorYearReturnSummary;
  pageIdentity: string;
  statementMeta?: PageStatementMeta;
  verifiedAccount?: string;
  pagesNeedingReview: number;
  costUsd: number;
  extractedPage: ExtractedPageEvent | null;
  pageSpan?: PendingPageSpan;
  extractionFailure?: ExtractionFailureReason;
}

export interface IngestPipelineDeps {
  maxReturnCostUsd?: number;
  nativePdfModels?: Partial<NativePdfModels>;
  renderPageImage?: (documentIndex: number, pageIndex: number) => Promise<string | null>;
  decisionsConfig: DecisionsClientConfig;
  extractorConfig: ExtractorConfig;
  signal?: AbortSignal;
  onProgress?: (progress: IngestProgress) => void;
  maxPages?: number;
  maxStructuredRows?: number;
  maxUnpackedZipFiles?: number;
  maxUnpackedZipBytes?: number;
  ownerHints?: W2OwnerHints;
  filingStatus?: FilingStatus;
  scheduleCOwner?: "primary" | "spouse";
  state?: StateCode;
  concurrency?: number;
  maxOpenPdfDocuments?: number;
  beforeModelRepair?: () => Promise<void>;
  beforeModelPage?: () => Promise<void>;
  onModelPageTelemetry?: (telemetry: readonly CallTelemetry[]) => void | Promise<void>;
  afterModelPage?: (telemetry: readonly CallTelemetry[]) => void | Promise<void>;
  trace?: StageSpanListener;
  onExtractedPage?: (page: { filename: string; pageIndex: number; payload: ExtractedPagePayload }) => void;
  onNativePage?: (page: { filename: string; pageIndex: number; nativePage: NormalizedPage }) => void;
}

export interface DetailRepair {
  resume: () => Promise<PageStageResult>;
}

type KeptPayload = "first" | "frontier";

export interface Native1098T {
  institution: string;
  studentName: string | undefined;
  accountLast4?: string;
  corrected?: boolean;
  documentIndex?: number;
  pageIndex?: number;
  box1Cents: number;
  box4Cents: number;
  box5Cents: number;
  box6Cents: number;
  box7: boolean;
  halfTime: boolean;
  graduate: boolean;
}

export interface Native1095A {
  marketplaceIdentifier?: string;
  policyNumber?: string;
  recipientName?: string;
  accountLast4?: string;
  ownerHint?: "primary" | "spouse" | "joint" | "unknown";
  corrected?: boolean;
  documentIndex?: number;
  pageIndex?: number;
  months: Array<{ month: number } & Form8962Month>;
  annual?: Form8962Month;
}
export interface NativeEducationHealth {
  form1098Ts: Native1098T[];
  form1095As: Native1095A[];
}
export interface NativeScheduleK1 {
  owner: "primary" | "spouse" | undefined;
  ein?: string;
  entityName: string;
  form: ScheduleK1Detail["form"] | undefined;
  recipientName: string | undefined;
  accountLast4: string | undefined;
  corrected?: boolean;
  documentIndex?: number;
  pageIndex?: number;
  finalK1: boolean;
  amounts: Record<
    | "ordinaryBusinessCents"
    | "netRentalRealEstateCents"
    | "otherNetRentalCents"
    | "guaranteedPaymentsCents"
    | "interestCents"
    | "ordinaryDividendsCents"
    | "qualifiedDividendsCents"
    | "royaltiesCents"
    | "netShortTermCapitalGainCents"
    | "netLongTermCapitalGainCents"
    | "netSection1231GainCents"
    | "otherIncomeLossCents"
    | "section179Cents"
    | "otherDeductionsCents"
    | "selfEmploymentEarningsCents"
    | "foreignTaxesPaidCents"
    | "amtAdjustmentCents"
    | "taxExemptIncomeCents"
    | "nondeductibleExpensesCents"
    | "distributionsCents"
    | "qbiIncomeCents"
    | "qbiW2WagesCents"
    | "qbiUbiaCents",
    number
  >;
}

export interface NativeSpecialForms {
  form1099Ltcs: Native1099Ltc[];
  form1099Cs: Native1099C[];
  scheduleK1s?: NativeScheduleK1[];
}
