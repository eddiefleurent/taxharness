import { z } from "zod";
import {
  buildFilingPlan,
  DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
  findMissingExternalCheckpoints,
  MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
  reconcileExternalTotals,
} from "../../export/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { StateCodeSchema } from "../../tax/core/schemas.js";
import { calculateReturn } from "../../tax/engine.js";
import { attachBlockerFieldPaths, mcpReturnWarnings } from "./input-diagnostics.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { prepare } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { EXTRACTION_REVIEW_CODE, pendingExtractionReviews, withConfirmable, withPendingExtractionReviews } from "./review-queue.js";
import { type ComplexityLimits, createDiagnosticSanitizer, sanitizeDiagnostics, sanitizeIssues } from "./sanitize.js";
import { COMPACT_TAX_INPUT_PROPERTY, DETAIL_SCHEMA_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

const INT = { type: "integer" };
const REASON_ITEMS = { type: "array" };
const LEGACY_TXF_CON = "Exports the TXF record types listed above; state returns entered separately";
const SELF_CONTAINED_TXF_CON =
  "Exports supported federal TXF records only (W-2, 1099-INT/DIV/R/NEC/MISC/G, SSA-1099, 1098-E, 1099-B/8949, Schedule A/C/E, K-1); state returns entered separately";

const ExternalReturnTotalsSchema = z.strictObject({
  federal: z
    .strictObject({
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
      z.strictObject({
        code: StateCodeSchema,
        taxableIncomeCents: z.number().int().optional(),
        totalTaxCents: z.number().int().optional(),
        withholdingCents: z.number().int().optional(),
        refundOrOwedCents: z.number().int().optional(),
        refundCents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
        amountOwedCents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      }),
    )
    .max(60)
    .optional(),
});

function normalizeExternalTotals(external: z.output<typeof ExternalReturnTotalsSchema>) {
  return {
    ...external,
    states: external.states?.map((state) => {
      const { refundCents, amountOwedCents, ...rest } = state;
      if (rest.refundOrOwedCents === undefined && refundCents !== undefined && amountOwedCents !== undefined) {
        return { ...rest, refundOrOwedCents: sumSafeCents([refundCents, -amountOwedCents]) };
      }
      return rest;
    }),
  };
}

function conflictingStateBalanceIndex(external: z.output<typeof ExternalReturnTotalsSchema>): number {
  return (external.states ?? []).findIndex(
    (state) =>
      state.refundOrOwedCents !== undefined &&
      state.refundCents !== undefined &&
      state.amountOwedCents !== undefined &&
      state.refundOrOwedCents !== sumSafeCents([state.refundCents, -state.amountOwedCents]),
  );
}

function stateBalanceShapeError(external: z.output<typeof ExternalReturnTotalsSchema>): string | null {
  for (const [index, state] of (external.states ?? []).entries()) {
    if ((state.refundCents !== undefined) !== (state.amountOwedCents !== undefined)) {
      return `external.states.${index} must provide refundCents and amountOwedCents together, not only one.`;
    }
    if ((state.refundCents ?? 0) > 0 && (state.amountOwedCents ?? 0) > 0) {
      return `external.states.${index} cannot have both positive refundCents and positive amountOwedCents.`;
    }
  }
  return null;
}

const EXTERNAL_INPUT_SCHEMA = {
  type: "object",
  description:
    "Federal refundOrOwedCents is +refund/-owed. Each state accepts signed refundOrOwedCents or the calculate shape refundCents and amountOwedCents (both together), converted as refundCents - amountOwedCents.",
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
          refundCents: INT,
          amountOwedCents: INT,
        },
        required: ["code", "totalTaxCents"],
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
        irsFreeFileAgiLimitCents: { type: "integer", minimum: 0, default: 5100000 },
        compact: { type: "boolean", default: true },
        detail: DETAIL_SCHEMA_PROPERTY,
        verbose: { type: "boolean" },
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
    description: "Compare totals (default 100; 0 for exact)",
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
  if (
    name === "taxharness_filing_plan" &&
    isRecord(rawArgs) &&
    rawArgs.detail !== undefined &&
    rawArgs.detail !== "compact" &&
    rawArgs.detail !== "full"
  ) {
    return toolResult({ error: 'Invalid params: detail must be "compact" or "full".' }, true);
  }
  if (name === "taxharness_filing_plan" && isRecord(rawArgs) && rawArgs.verbose !== undefined && typeof rawArgs.verbose !== "boolean") {
    return toolResult({ error: "Invalid params: verbose must be a boolean." }, true);
  }
  const sanitize = createDiagnosticSanitizer(labels);

  let result: ReturnType<typeof calculateReturn>;
  try {
    result = calculateReturn(input);
  } catch {
    return toolResult({ error: "Calculation failed: unresolved tax invariants." }, true);
  }

  if (name === "taxharness_filing_plan") {
    let agiLimit: number | undefined;
    if (isRecord(rawArgs) && rawArgs.irsFreeFileAgiLimitCents !== undefined) {
      const rawLimit = rawArgs.irsFreeFileAgiLimitCents;
      if (typeof rawLimit !== "number" || !Number.isSafeInteger(rawLimit) || rawLimit < 0) {
        return toolResult({ error: "Invalid params: irsFreeFileAgiLimitCents must be a non-negative integer." }, true);
      }
      agiLimit = rawLimit;
    }
    const plan = buildFilingPlan(input, result, agiLimit !== undefined ? { irsFreeFileAgiLimitCents: agiLimit } : undefined);
    const pendingReviews = pendingExtractionReviews(isRecord(rawArgs) ? rawArgs.input : undefined, input);
    const { filingReadiness, ...reasons } = withPendingExtractionReviews(
      {
        filingReadiness: plan.readinessStatus,
        blockingReasons: attachBlockerFieldPaths(sanitizeDiagnostics(plan.blockingReasons, sanitize)),
        manualSteps: attachBlockerFieldPaths(sanitizeDiagnostics(plan.manualSteps, sanitize)),
      },
      pendingReviews,
    );
    const payload = {
      ...plan,
      ...reasons,
      readyToFile: plan.readyToFile && pendingReviews.length === 0,
      readinessStatus: filingReadiness,
      warnings: withConfirmable(sanitizeDiagnostics(mcpReturnWarnings(input, result.warnings), sanitize)),
    };
    if (!isRecord(rawArgs) || (rawArgs.compact !== false && rawArgs.detail !== "full" && rawArgs.verbose !== true)) {
      const compactConsFor = (id: string, cons: readonly string[]) =>
        id === "txf" ? cons.map((con) => (con === LEGACY_TXF_CON ? SELF_CONTAINED_TXF_CON : con)) : cons;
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
          ...((eligible || id === "txf") && cons.length ? { cons: compactConsFor(id, cons) } : {}),
        })),
        officialChannels: payload.officialChannels.map(({ id, name, status }) => ({ id, name, status })),
        statePortals: payload.statePortals.map(({ code, efileUrl, paymentUrl }) => ({
          code,
          efileUrl,
          ...(paymentUrl !== efileUrl ? { paymentUrl } : {}),
        })),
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
    return toolResult(
      {
        error: "Invalid params: external must contain valid federal or states totals in integer cents.",
        ...(parsedExternal
          ? {
              issues: sanitizeIssues(
                parsedExternal.error.issues.map((issue) => ({ path: ["external", ...issue.path].join("."), message: issue.message })),
                labels,
              ),
            }
          : {}),
      },
      true,
    );
  }
  let toleranceCents = DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS;
  if (isRecord(rawArgs) && rawArgs.toleranceCents !== undefined) {
    const rawTol = rawArgs.toleranceCents;
    if (typeof rawTol !== "number" || !Number.isSafeInteger(rawTol) || rawTol < 0 || rawTol > MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS) {
      return toolResult(
        { error: `Invalid params: toleranceCents must be an integer between 0 and ${MAX_EXTERNAL_RECONCILE_TOLERANCE_CENTS}.` },
        true,
      );
    }
    toleranceCents = rawTol;
  }
  const shapeError = stateBalanceShapeError(parsedExternal.data);
  if (shapeError) {
    return toolResult({ error: `Invalid params: ${shapeError}` }, true);
  }
  const conflictIndex = conflictingStateBalanceIndex(parsedExternal.data);
  if (conflictIndex >= 0) {
    return toolResult(
      { error: `Invalid params: external.states.${conflictIndex} refundOrOwedCents conflicts with refundCents - amountOwedCents.` },
      true,
    );
  }
  const externalTotals = normalizeExternalTotals(parsedExternal.data);
  const missing = findMissingExternalCheckpoints(input, result, externalTotals);
  if (missing) {
    return toolResult(
      {
        error: "Missing required reconciliation checkpoints.",
        missingCheckpoints: missing,
        required: {
          federal: ["agiCents", "taxableIncomeCents", "totalTaxCents", "refundOrOwedCents"],
          perState: ["totalTaxCents", "refundOrOwedCents or refundCents+amountOwedCents"],
          signConvention:
            "refundOrOwedCents: positive = refund, negative = amount owed; alternatively refundOrOwedCents = refundCents - amountOwedCents.",
        },
      },
      true,
    );
  }
  const reconciled = reconcileExternalTotals(input, result, externalTotals, toleranceCents);
  const pendingReviews = pendingExtractionReviews(isRecord(rawArgs) ? rawArgs.input : undefined, input);
  const readyToSubmit = reconciled.readyToSubmit && pendingReviews.length === 0;
  const likelyCauses = [
    ...reconciled.likelyCauses.map((cause) => sanitize(cause)),
    ...(pendingReviews.length > 0
      ? [
          `Pending extraction review items (${EXTRACTION_REVIEW_CODE}) must be resolved or confirmed via reviewedWarnings before submitting.`,
        ]
      : []),
  ];
  return toolResult({ ...reconciled, readyToSubmit, likelyCauses });
}
