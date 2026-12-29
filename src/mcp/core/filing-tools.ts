import { z } from "zod";
import {
  buildFilingPlan,
  DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
  findMissingExternalCheckpoints,
  MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
  reconcileExternalTotals,
} from "../../export/index.js";
import { StateCodeSchema } from "../../tax/core/schemas.js";
import { calculateReturn } from "../../tax/engine.js";
import { fieldPathFor } from "./input-diagnostics.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { prepare } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import {
  EXTRACTION_REVIEW_CODE,
  extractionReviewsOf,
  isWarningReviewed,
  withConfirmable,
  withPendingExtractionReviews,
} from "./review-queue.js";
import { type ComplexityLimits, createDiagnosticSanitizer, type SanitizedDiagnostic, sanitizeDiagnostics } from "./sanitize.js";
import { COMPACT_TAX_INPUT_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

const INT = { type: "integer" };
const REASON_ITEMS = { type: "array" };

const ExternalReturnTotalsSchema = z.object({
  federal: z
    .object({
      wagesCents: z.number().int().optional(),
      totalIncomeCents: z.number().int().optional(),
      agiCents: z.number().int().optional(),
      deductionCents: z.number().int().optional(),
      taxableIncomeCents: z.number().int().optional(),
      totalTaxCents: z.number().int().optional(),
      totalWithheldCents: z.number().int().optional(),
      totalPaymentsCents: z.number().int().optional(),
      refundOrOwedCents: z.number().int().optional(),
    })
    .optional(),
  states: z
    .array(
      z.object({
        code: StateCodeSchema,
        taxableIncomeCents: z.number().int().optional(),
        totalTaxCents: z.number().int().optional(),
        withholdingCents: z.number().int().optional(),
        refundOrOwedCents: z.number().int().optional(),
      }),
    )
    .max(60)
    .optional(),
});

const EXTERNAL_INPUT_SCHEMA = {
  type: "object",
  description: "refundOrOwedCents (+refund/-owed)",
  properties: {
    federal: {
      type: "object",
      properties: {
        agiCents: INT,
        taxableIncomeCents: INT,
        totalTaxCents: INT,
        refundOrOwedCents: INT,
        totalPaymentsCents: INT,
        wagesCents: INT,
        totalIncomeCents: INT,
        deductionCents: INT,
        totalWithheldCents: INT,
      },
      required: ["agiCents", "taxableIncomeCents", "totalTaxCents", "refundOrOwedCents"],
      additionalProperties: false,
    },
    states: {
      type: "array",
      maxItems: 60,
      items: {
        type: "object",
        properties: {
          code: { type: "string" },
          totalTaxCents: INT,
          refundOrOwedCents: INT,
          withholdingCents: INT,
          taxableIncomeCents: INT,
        },
        required: ["code", "totalTaxCents", "refundOrOwedCents"],
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

export const FILING_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "taxharness_filing_plan",
    title: "Filing plan",
    description: "Filing readiness, channels, forms",
    inputSchema: {
      type: "object",
      properties: {
        input: COMPACT_TAX_INPUT_PROPERTY,
        irsFreeFileAgiLimitCents: { type: "integer", minimum: 0, description: "Default 5100000" },
        compact: { type: "boolean" },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["input"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        taxYear: INT,
        readyToFile: { type: "boolean" },
        readinessStatus: { type: "string", enum: ["ready", "draft"] },
        blockingReasons: REASON_ITEMS,
        manualSteps: REASON_ITEMS,
        warnings: REASON_ITEMS,
        options: REASON_ITEMS,
        officialChannels: REASON_ITEMS,
        statePortals: REASON_ITEMS,
        sections: REASON_ITEMS,
        expectedTotals: { type: "object" },
        paperPacket: { type: "object" },
      },
      required: [
        "taxYear",
        "readyToFile",
        "readinessStatus",
        "blockingReasons",
        "manualSteps",
        "warnings",
        "options",
        "sections",
        "expectedTotals",
        "paperPacket",
      ],
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
  {
    name: "taxharness_reconcile_external",
    title: "Reconcile provider totals",
    description: "Compare totals (toleranceCents default 100, 0 for exact)",
    inputSchema: {
      type: "object",
      properties: {
        input: COMPACT_TAX_INPUT_PROPERTY,
        external: EXTERNAL_INPUT_SCHEMA,
        toleranceCents: { type: "integer", minimum: 0, maximum: MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["input", "external"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: {
        matched: { type: "boolean" },
        exactMatched: { type: "boolean" },
        readyToSubmit: { type: "boolean" },
        toleranceCents: INT,
        federalDiffs: REASON_ITEMS,
        stateDiffs: REASON_ITEMS,
        likelyCauses: REASON_ITEMS,
      },
    },
    annotations: READ_ONLY_ANNOTATIONS,
  },
];

export function dispatchFilingToolCall(name: string, rawArgs: unknown, limits?: ComplexityLimits): McpToolCallResult | null {
  if (name !== "taxharness_filing_plan" && name !== "taxharness_reconcile_external") return null;
  const prepared = prepare(rawArgs, limits);
  if (!prepared.ok) return prepared.result;
  const { input, labels } = prepared;
  if (name === "taxharness_filing_plan" && isRecord(rawArgs) && rawArgs.compact !== undefined && typeof rawArgs.compact !== "boolean") {
    return toolResult({ error: "Invalid params: compact must be a boolean." }, true);
  }
  const sanitize = createDiagnosticSanitizer(labels);

  let result: ReturnType<typeof calculateReturn>;
  try {
    result = calculateReturn(input);
  } catch {
    return toolResult({ error: "Calculation failed: unresolved tax invariants." }, true);
  }

  if (name === "taxharness_filing_plan") {
    const agiLimit =
      isRecord(rawArgs) && typeof rawArgs.irsFreeFileAgiLimitCents === "number" && Number.isFinite(rawArgs.irsFreeFileAgiLimitCents)
        ? Math.max(0, Math.trunc(rawArgs.irsFreeFileAgiLimitCents))
        : undefined;
    const plan = buildFilingPlan(input, result, agiLimit !== undefined ? { irsFreeFileAgiLimitCents: agiLimit } : undefined);
    const attachFieldPath = (item: SanitizedDiagnostic) => {
      const fieldPath = fieldPathFor(item.code);
      return { ...item, ...(fieldPath ? { fieldPath } : {}) };
    };
    const pendingReviews = isRecord(rawArgs) && !isWarningReviewed(input, EXTRACTION_REVIEW_CODE) ? extractionReviewsOf(rawArgs.input) : [];
    const { filingReadiness, ...reasons } = withPendingExtractionReviews(
      {
        filingReadiness: plan.readinessStatus,
        blockingReasons: sanitizeDiagnostics(plan.blockingReasons, sanitize).map(attachFieldPath),
        manualSteps: sanitizeDiagnostics(plan.manualSteps, sanitize).map(attachFieldPath),
      },
      pendingReviews,
    );
    const payload = {
      ...plan,
      ...reasons,
      readyToFile: plan.readyToFile && pendingReviews.length === 0,
      readinessStatus: filingReadiness,
      warnings: withConfirmable(sanitizeDiagnostics(result.warnings, sanitize)),
    };
    if (isRecord(rawArgs) && rawArgs.compact === true) {
      return toolResult({
        taxYear: payload.taxYear,
        filingStatus: payload.filingStatus,
        readyToFile: payload.readyToFile,
        readinessStatus: payload.readinessStatus,
        blockingReasons: payload.blockingReasons,
        manualSteps: payload.manualSteps,
        ...(payload.needs_review ? { needs_review: payload.needs_review } : {}),
        warnings: payload.warnings,
        options: payload.options.map(({ id, name, eligible, recommended, estimatedCostUsd, disqualifiers, cons }) => ({
          id,
          name,
          eligible,
          recommended,
          estimatedCostUsd,
          ...(disqualifiers.length ? { disqualifiers } : {}),
          ...(id === "txf" && cons.length ? { cons } : {}),
        })),
        officialChannels: payload.officialChannels.map(({ id, name, status, guidance }) => ({ id, name, status, guidance })),
        statePortals: payload.statePortals,
        ...(payload.exportReadiness2026 !== undefined ? { exportReadiness2026: payload.exportReadiness2026 } : {}),
        sections: payload.sections
          .filter((section) => section.present)
          .map(({ id, title, present, notes }) => ({ id, title, present, ...(notes.length ? { notes } : {}) })),
        expectedTotals: payload.expectedTotals,
        paperPacket: {
          supported: payload.paperPacket.supported,
          irsMailingAddress: payload.paperPacket.irsMailingAddress,
          requiredAttachments: payload.paperPacket.requiredAttachments,
          handFillPiiFields: payload.paperPacket.handFillPiiFields,
        },
        compact: true,
      });
    }
    return toolResult(payload);
  }

  const parsedExternal = isRecord(rawArgs) ? ExternalReturnTotalsSchema.safeParse(rawArgs.external) : null;
  if (!parsedExternal?.success) {
    return toolResult({ error: "Invalid params: external must contain valid federal or states totals in integer cents." }, true);
  }
  const missing = findMissingExternalCheckpoints(input, result, parsedExternal.data);
  if (missing) {
    return toolResult(
      {
        error: "Missing required reconciliation checkpoints.",
        missingCheckpoints: missing,
        required: {
          federal: ["agiCents", "taxableIncomeCents", "totalTaxCents", "refundOrOwedCents"],
          perState: ["totalTaxCents", "refundOrOwedCents"],
          signConvention: "refundOrOwedCents: positive = refund, negative = amount owed.",
        },
      },
      true,
    );
  }
  const toleranceCents =
    isRecord(rawArgs) && typeof rawArgs.toleranceCents === "number" && Number.isFinite(rawArgs.toleranceCents)
      ? Math.max(0, Math.trunc(rawArgs.toleranceCents))
      : DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS;
  const reconciled = reconcileExternalTotals(input, result, parsedExternal.data, toleranceCents);
  return toolResult({ ...reconciled, likelyCauses: reconciled.likelyCauses.map((cause) => sanitize(cause)) });
}
