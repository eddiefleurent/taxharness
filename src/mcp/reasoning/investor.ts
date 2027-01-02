import { applyEquityCompFixesForReturn, excludesSpouseForInput, previewWalletBasisForReturn } from "../../tax/index.js";
import { carryForwardConfirmations } from "../../workspace/confirmations.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../workspace/local-limits.js";
import { sanitizeStoreError, storeErrorFlags } from "../../workspace/lock.js";
import { clearedReviewedWarnings } from "../../workspace/return-edits.js";
import { defaultWorkspaceRoot } from "../../workspace/store.js";
import { same } from "../../workspace/three-way-merge.js";
import {
  buildEquityCompPayload,
  buildWalletBasisPayload,
  dispatchInvestorTool,
  equityCompPreviewMeta,
  FILL_WALLET_BASIS_TOOL,
  INSPECT_WASH_SALES_TOOL,
  INVESTOR_TOOL_NAMES,
  parseFactIds,
  parseWalletBasisOptions,
  RECONCILE_EQUITY_COMP_TOOL,
  walletShortfallPiiLabels,
} from "../core/investor-tools.js";
import { labelsFrom } from "../core/parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "../core/protocol.js";
import { isRecord, toolResult } from "../core/result.js";
import { exceedsComplexityLimits } from "../core/sanitize.js";
import { withLocalInputPathSchema } from "../io/local-input.js";
import { appendWorkspaceEdit, inputAfterEdit, normalizeWorkspaceInput } from "../workspace/binding.js";
import { evaluateWorkspaceInput, totalsOf } from "../workspace/eval.js";
import { validationFailureExtra } from "../workspace/patch-diagnostics.js";
import { hydrateWorkspaceToolArgs, loadEffectiveWorkspaceInput } from "../workspace/sidecar.js";
import {
  deltaPayload,
  loadWorkspace,
  readWorkspaceInput,
  resolveLocalToolArgs,
  type WorkspaceLoaded,
  type WorkspaceToolOptions,
  withLocalWorkspaceSchema,
} from "../workspace/tools.js";

export { INVESTOR_TOOL_NAMES };

const MUTATING = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

function fail(error: string, extra: Record<string, unknown> = {}): McpToolCallResult {
  return toolResult({ error, ...extra }, true);
}

function withApplySchema(tool: McpToolDefinition, applyHint?: string): McpToolDefinition {
  const local = withLocalWorkspaceSchema(withLocalInputPathSchema(tool));
  const properties = isRecord(local.inputSchema.properties) ? local.inputSchema.properties : {};
  return {
    ...local,
    description: [tool.description, applyHint].filter(Boolean).join("; "),
    inputSchema: {
      ...local.inputSchema,
      properties: { ...properties, apply: { type: "boolean" }, expectedRevision: { type: "integer", minimum: 1 } },
    },
    annotations: MUTATING,
  };
}

function withRevisionSchema(tool: McpToolDefinition): McpToolDefinition {
  const local = withLocalWorkspaceSchema(withLocalInputPathSchema(tool));
  const properties = isRecord(local.inputSchema.properties) ? local.inputSchema.properties : {};
  return { ...local, inputSchema: { ...local.inputSchema, properties: { ...properties, revision: { type: "integer", minimum: 1 } } } };
}

const LOCAL_INVESTOR_TOOLS: readonly McpToolDefinition[] = [
  withApplySchema(RECONCILE_EQUITY_COMP_TOOL, "apply:true"),
  withApplySchema(FILL_WALLET_BASIS_TOOL),
  withRevisionSchema(INSPECT_WASH_SALES_TOOL),
];

const LOCAL_INVESTOR_TOOL_MAP: ReadonlyMap<string, McpToolDefinition> = new Map(LOCAL_INVESTOR_TOOLS.map((tool) => [tool.name, tool]));

export function localInvestorTool(name: string): McpToolDefinition | undefined {
  return LOCAL_INVESTOR_TOOL_MAP.get(name);
}

async function dispatchLocalInspectWashSales(args: Record<string, unknown>, root: string): Promise<McpToolCallResult> {
  const sources = ["input", "inputPath", "workspace"].filter((key) => args[key] !== undefined);
  if (sources.length !== 1) return fail("Provide exactly one of input, inputPath, or workspace.");
  if (args.revision !== undefined && args.workspace === undefined) return fail("revision requires workspace.");
  if (args.workspace !== undefined) {
    const read = readWorkspaceInput(args.workspace, root, args.revision);
    if (!read.ok) return fail(read.error);
    return dispatchInvestorTool(INSPECT_WASH_SALES_TOOL.name, { input: read.input }, LOCAL_COMPLEXITY_LIMITS);
  }
  const resolved = await resolveLocalToolArgs(INSPECT_WASH_SALES_TOOL.name, args, root);
  if (!resolved.ok) return fail(resolved.error);
  return dispatchInvestorTool(INSPECT_WASH_SALES_TOOL.name, resolved.args, LOCAL_COMPLEXITY_LIMITS);
}

function applyToWorkspace(name: string, args: Record<string, unknown>, root: string, now: () => string): McpToolCallResult {
  if (args.workspace === undefined || args.input !== undefined || args.inputPath !== undefined) {
    return fail("apply: true requires workspace and cannot be combined with input or inputPath.");
  }
  const expectedRevision = args.expectedRevision;
  if (typeof expectedRevision !== "number" || !Number.isInteger(expectedRevision) || expectedRevision < 1) {
    return fail("apply: true requires a positive integer expectedRevision.");
  }
  const loaded = loadWorkspace(args.workspace, root);
  if (!loaded.ok) return fail(loaded.error);
  const { ref, head, record } = loaded.loaded;
  if (expectedRevision !== head.head) {
    return fail("Workspace is not at expectedRevision; read status and retry.", { revision: head.head, conflict: true });
  }
  const effective = loadEffectiveWorkspaceInput(loaded.loaded);
  if (!effective.sidecar) {
    return fail(effective.sidecarWarning ?? "Invalid workspace sidecar.", { revision: head.head });
  }
  const before = evaluateWorkspaceInput(effective.input);
  if (!before.ok) {
    return fail(
      "Workspace input no longer validates; patch it to a valid TaxReturnInput.",
      validationFailureExtra(before.issues, head.head),
    );
  }
  const labels = labelsFrom(effective.input);
  const unchangedMeta = {
    delta: null,
    workspace: ref.id,
    revision: head.head,
    canUndo: record.parent !== null,
    canRedo: head.redo.length > 0,
  };

  if (name === RECONCILE_EQUITY_COMP_TOOL.name) {
    const ids = parseFactIds(args.factIds);
    if (!ids.ok) return fail(ids.error);
    const { input: updatedData, applied, reconciliation } = applyEquityCompFixesForReturn(before.evaluation.data, ids.factIds);
    if (applied.length === 0) {
      return toolResult({
        ...buildEquityCompPayload(before.evaluation.data, reconciliation, labels, false),
        appliedCount: 0,
        ...unchangedMeta,
      });
    }
    const nextRaw = inputAfterEdit(record.input, { ...record.input, capitalLots: updatedData.capitalLots });
    const after = evaluateWorkspaceInput(nextRaw);
    if (!after.ok)
      return fail("Applying equity comp fixes failed validation; workspace unchanged.", validationFailureExtra(after.issues, head.head));
    const normalized = inputAfterEdit(record.input, normalizeWorkspaceInput(nextRaw, after.evaluation.data));
    if (same(record.input, normalized)) {
      return toolResult({
        ...buildEquityCompPayload(before.evaluation.data, reconciliation, labels, false),
        appliedCount: 0,
        ...unchangedMeta,
      });
    }
    const confirmations = carryForwardConfirmations(record.confirmations, normalized);
    const next = appendWorkspaceEdit(ref, head.head, record, {
      parent: head.head,
      op: "edit",
      changes: applied.map((entry) => ({
        op: "equity_comp_fix",
        factId: entry.factId,
        lotId: entry.lotId,
        neededAdjustmentCents: entry.neededAdjustmentCents,
      })),
      input: normalized,
      ...(confirmations ? { confirmations } : {}),
      createdAt: now(),
    });
    const nextLoaded: WorkspaceLoaded = { ref, head: { head: next.revision, redo: [] }, record: next };
    const nextEffective = loadEffectiveWorkspaceInput(nextLoaded);
    const nextOutcome = evaluateWorkspaceInput(nextEffective.input);
    const nextEval = nextOutcome.ok ? nextOutcome.evaluation : after.evaluation;
    return toolResult({
      ...buildEquityCompPayload(nextEval.data, reconciliation, labels, true),
      appliedCount: applied.length,
      ...clearedReviewedWarnings(effective.input, nextEffective.input),
      delta: deltaPayload(before.evaluation, nextEval),
      workspace: ref.id,
      revision: next.revision,
      canUndo: next.parent !== null,
      canRedo: false,
      totals: totalsOf(nextEval),
    });
  }

  const opts = parseWalletBasisOptions(args);
  if (!opts.ok) return fail(opts.error);
  const preview = previewWalletBasisForReturn(before.evaluation.data.capitalLots, before.evaluation.data.capitalAcquisitions, {
    method: opts.method,
    specificIds: opts.specificIds,
    excludesSpouse: excludesSpouseForInput(before.evaluation.data),
  });
  const shortfallPiiLabels = walletShortfallPiiLabels(effective.input);
  if (preview.assignments.length === 0) {
    return toolResult({ ...buildWalletBasisPayload(preview, labels, false, shortfallPiiLabels), ...unchangedMeta });
  }
  const nextRaw = inputAfterEdit(record.input, { ...record.input, capitalLots: preview.lots });
  const after = evaluateWorkspaceInput(nextRaw);
  if (!after.ok)
    return fail("Applying wallet basis failed validation; workspace unchanged.", validationFailureExtra(after.issues, head.head));
  const normalized = inputAfterEdit(record.input, normalizeWorkspaceInput(nextRaw, after.evaluation.data));
  if (same(record.input, normalized)) {
    return toolResult({ ...buildWalletBasisPayload(preview, labels, false, shortfallPiiLabels), ...unchangedMeta });
  }
  const confirmations = carryForwardConfirmations(record.confirmations, normalized);
  const next = appendWorkspaceEdit(ref, head.head, record, {
    parent: head.head,
    op: "edit",
    changes: [{ op: "fill_wallet_basis", method: opts.method, rowsChanged: preview.rows.length, basisAddedCents: preview.basisAddedCents }],
    input: normalized,
    ...(confirmations ? { confirmations } : {}),
    createdAt: now(),
  });
  const nextLoaded: WorkspaceLoaded = { ref, head: { head: next.revision, redo: [] }, record: next };
  const nextEffective = loadEffectiveWorkspaceInput(nextLoaded);
  const nextOutcome = evaluateWorkspaceInput(nextEffective.input);
  const nextEval = nextOutcome.ok ? nextOutcome.evaluation : after.evaluation;
  return toolResult({
    ...buildWalletBasisPayload(preview, labels, true, shortfallPiiLabels),
    ...clearedReviewedWarnings(effective.input, nextEffective.input),
    delta: deltaPayload(before.evaluation, nextEval),
    workspace: ref.id,
    revision: next.revision,
    canUndo: next.parent !== null,
    canRedo: false,
    totals: totalsOf(nextEval),
  });
}

export async function dispatchLocalInvestorTool(
  name: string,
  rawArgs: unknown,
  options: WorkspaceToolOptions = {},
): Promise<McpToolCallResult> {
  if (exceedsComplexityLimits(rawArgs, LOCAL_COMPLEXITY_LIMITS)) {
    return fail("Input exceeds maximum allowed length or complexity limits.");
  }
  const args = isRecord(rawArgs) ? rawArgs : {};
  const root = options.root ?? defaultWorkspaceRoot();
  const now = options.now ?? (() => new Date().toISOString());
  const { intent: _intent, ...cleanArgs } = args;
  try {
    if (name === INSPECT_WASH_SALES_TOOL.name) {
      return await dispatchLocalInspectWashSales(cleanArgs, root);
    }
    if (cleanArgs.apply !== undefined && typeof cleanArgs.apply !== "boolean") {
      return fail("apply must be a boolean.");
    }
    if (cleanArgs.apply === true) {
      return applyToWorkspace(name, cleanArgs, root, now);
    }
    if (cleanArgs.expectedRevision !== undefined) {
      return fail("expectedRevision requires apply: true.");
    }
    const { apply: _apply, expectedRevision: _rev, ...previewArgs } = cleanArgs;
    const sources = ["input", "inputPath", "workspace"].filter((key) => previewArgs[key] !== undefined);
    if (sources.length !== 1) return fail("Provide exactly one of input, inputPath, or workspace.");
    if (previewArgs.workspace !== undefined) {
      const loaded = loadWorkspace(previewArgs.workspace, root);
      if (!loaded.ok) return fail(loaded.error);
      const hydrated = hydrateWorkspaceToolArgs(name, previewArgs, loaded.loaded);
      if (!hydrated.ok) return fail(hydrated.error);
      const result = dispatchInvestorTool(name, hydrated.args, LOCAL_COMPLEXITY_LIMITS);
      if (name === RECONCILE_EQUITY_COMP_TOOL.name && !result.isError && result.structuredContent) {
        const fixCount = Array.isArray(result.structuredContent.fixes) ? result.structuredContent.fixes.length : undefined;
        return toolResult({ ...result.structuredContent, ...equityCompPreviewMeta(loaded.loaded.head.head, fixCount) });
      }
      return result;
    }
    const resolved = await resolveLocalToolArgs(name, previewArgs, root);
    if (!resolved.ok) return fail(resolved.error);
    return dispatchInvestorTool(name, resolved.args, LOCAL_COMPLEXITY_LIMITS);
  } catch (err) {
    return fail(sanitizeStoreError(err), storeErrorFlags(err));
  }
}
