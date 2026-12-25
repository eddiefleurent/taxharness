import { evaluateExportReadiness } from "../../export/index.js";
import { buildWorkpaperBundle } from "../../export/workpaper/workpaper-bundle.js";
import { TAX_YEARS } from "../../tax/core/schemas.js";
import { calculateReturn } from "../../tax/engine.js";
import { isRecord, readFileRegularNoFollow } from "../../workspace/fs-safe.js";
import {
  createHousehold,
  deleteHubReturn,
  HubNotFoundError,
  HubRuleError,
  hubWorkspaceRef,
  LabelSchema,
  listHub,
  readHubIndexAt,
  renameHousehold,
  updateHubReturn,
} from "../../workspace/hub.js";
import { HUB_STATUSES, type HubStatus } from "../../workspace/hub-index.js";
import {
  createHubAmendmentValidated,
  createHubReturnValidated,
  diffHubReturns,
  readHubRunnerCheckoffs,
  updateHubRunnerCheckoffs,
} from "../../workspace/hub-service.js";
import { householdTimeline, lineageStatus, rollForwardHubReturn } from "../../workspace/lineage.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../workspace/local-limits.js";
import { readHead, WORKSPACE_ID_PATTERN } from "../../workspace/store.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import { EXTRACTION_REVIEW_CODE, extractionReviewReasons, isWarningReviewed } from "../core/review-queue.js";
import { collectCallerLabels, createDiagnosticSanitizer, sanitizeDiagnostics } from "../core/sanitize.js";
import { parseTaxInput } from "../core/tools.js";
import { decodeBundleBase64, workpaperVerifyResult } from "../core/workpaper-tool.js";
import { validateLocalFilePath, writeBytesExclusive } from "../io/local-fs.js";
import { renderLocalFilingPacketPdf } from "../packet/filing-packet.js";
import { loadWorkspaceState } from "./binding.js";
import { resolveExportTarget, sanitizeExportWriteError } from "./export.js";
import { branchExtractionReviews } from "./extraction-review.js";
import { HUB_TOOL_NAMES, HUB_TOOLS, LOCAL_WORKPAPER_VERIFY_TOOL, MANAGE_ACTIONS } from "./hub-tools.js";
import { loadEffectiveWorkspaceInput } from "./sidecar.js";

export { HUB_TOOL_NAMES, HUB_TOOLS, LOCAL_WORKPAPER_VERIFY_TOOL };

const MAX_BUNDLE_FILE_BYTES = 256 * 1024 * 1024;

const fail = (error: string, extra: Record<string, unknown> = {}): McpToolCallResult => toolResult({ error, ...extra }, true);

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
const checkArgs = (args: Record<string, unknown>, allowed: readonly string[], scope?: string) => {
  const unknown = Object.keys(args).filter((k) => !allowed.includes(k));
  return unknown.length > 0
    ? fail(`Unknown argument(s)${scope ? ` for ${scope}` : ""}: ${unknown.join(", ")}. Allowed arguments: ${allowed.join(", ")}.`)
    : undefined;
};
const only = (args: Record<string, unknown>, allowed: readonly string[]) => Object.keys(args).every((k) => allowed.includes(k));
const withWorkspaceRevision = <T extends { workspaceId: string }>(root: string, entry: T) => {
  const head = readHead(hubWorkspaceRef(root, entry.workspaceId));
  return head.ok ? { ...entry, workspaceRevision: head.value.head } : entry;
};
const withWorkspaceRevisions = (root: string, listing: ReturnType<typeof listHub>) => ({
  ...listing,
  households: listing.households.map((household) => ({
    ...household,
    returns: household.returns.map((entry) => (entry.state === "workspace" ? withWorkspaceRevision(root, entry) : entry)),
  })),
});
const parseId = (v: unknown, field: string): Parsed<string> =>
  typeof v === "string" && WORKSPACE_ID_PATTERN.test(v) ? { ok: true, value: v } : { ok: false, error: `Pass a valid hub id as ${field}.` };
const parseLabel = (v: unknown, field = "label"): Parsed<string> => {
  const parsed = LabelSchema.safeParse(v);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: `Invalid ${field}.` };
};
const parseRevision = (v: unknown): Parsed<number> =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= 1
    ? { ok: true, value: v }
    : { ok: false, error: "expectedRevision must be a positive integer." };
const parseStatus = (v: unknown): Parsed<HubStatus | undefined> => {
  if (v === undefined) return { ok: true, value: undefined };
  const found = typeof v === "string" ? HUB_STATUSES.find((s) => s === v) : undefined;
  return found !== undefined ? { ok: true, value: found } : { ok: false, error: "status must be draft, ready, filed, or amended." };
};
const parseTaxYear = (v: unknown): Parsed<number> => {
  const found = typeof v === "number" && Number.isInteger(v) ? TAX_YEARS.find((year) => year === v) : undefined;
  return found !== undefined ? { ok: true, value: found } : { ok: false, error: `taxYear must be one of ${TAX_YEARS.join(", ")}.` };
};
const parseOptionalInput = (v: unknown): Parsed<Record<string, unknown> | undefined> =>
  v === undefined
    ? { ok: true, value: undefined }
    : isRecord(v)
      ? { ok: true, value: v }
      : { ok: false, error: "input must be an object." };

function manageHub(args: Record<string, unknown>, root: string, now: () => string): McpToolCallResult {
  const action = typeof args.action === "string" ? args.action : undefined;
  switch (action) {
    case "create_household": {
      const bad = checkArgs(args, ["action", "label", "householdLabel"], action);
      if (bad) return bad;
      if (args.label !== undefined && args.householdLabel !== undefined && args.label !== args.householdLabel) {
        return fail("label and householdLabel conflict. Pass only label.");
      }
      const field = args.label === undefined && args.householdLabel !== undefined ? "householdLabel" : "label";
      const label = parseLabel(args[field], field);
      if (!label.ok) return fail(label.error);
      return toolResult({ household: createHousehold(root, label.value, now()) });
    }
    case "rename_household": {
      const bad = checkArgs(args, ["action", "householdId", "label"], action);
      if (bad) return bad;
      const householdId = parseId(args.householdId, "householdId");
      if (!householdId.ok) return fail(householdId.error);
      const label = parseLabel(args.label);
      if (!label.ok) return fail(label.error);
      return toolResult({ household: renameHousehold(root, householdId.value, label.value) });
    }
    case "create_return": {
      const bad = checkArgs(args, ["action", "householdId", "householdLabel", "taxYear", "label", "status", "input"], action);
      if (bad) return bad;
      if ((args.householdId === undefined) === (args.householdLabel === undefined)) {
        return fail("Pass exactly one of householdId or householdLabel.");
      }
      const taxYear = parseTaxYear(args.taxYear);
      if (!taxYear.ok) return fail(taxYear.error);
      const label = parseLabel(args.label);
      if (!label.ok) return fail(label.error);
      const status = parseStatus(args.status);
      if (!status.ok) return fail(status.error);
      const input = parseOptionalInput(args.input);
      if (!input.ok) return fail(input.error);
      let householdId: string | undefined;
      let householdLabel: string | undefined;
      if (args.householdId !== undefined) {
        const parsedId = parseId(args.householdId, "householdId");
        if (!parsedId.ok) return fail(parsedId.error);
        householdId = parsedId.value;
      } else {
        const parsedLabel = parseLabel(args.householdLabel, "householdLabel");
        if (!parsedLabel.ok) return fail(parsedLabel.error);
        householdLabel = parsedLabel.value;
      }
      const created = createHubReturnValidated(root, {
        householdId,
        householdLabel,
        taxYear: taxYear.value,
        label: label.value,
        status: status.value,
        input: input.value,
        now: now(),
      });
      if (!created.ok) return fail(created.error, created.code === "invalid_input" ? { issues: created.issues } : {});
      return toolResult({ householdId: created.householdId, entry: withWorkspaceRevision(root, created.entry) });
    }
    case "update_return": {
      const bad = checkArgs(args, ["action", "workspace", "expectedRevision", "label", "status", "archived"], action);
      if (bad) return bad;
      const workspace = parseId(args.workspace, "workspace");
      if (!workspace.ok) return fail(workspace.error);
      const rev = parseRevision(args.expectedRevision);
      if (!rev.ok) return fail(rev.error);
      if (args.label === undefined && args.status === undefined && args.archived === undefined) {
        return fail("Pass at least one of label, status, or archived.");
      }
      const label = args.label !== undefined ? parseLabel(args.label) : undefined;
      if (label && !label.ok) return fail(label.error);
      const status = parseStatus(args.status);
      if (!status.ok) return fail(status.error);
      if (args.archived !== undefined && typeof args.archived !== "boolean") return fail("archived must be a boolean.");
      const patch = {
        ...(label?.ok && { label: label.value }),
        ...(status.value !== undefined && { status: status.value }),
        ...(typeof args.archived === "boolean" && { archived: args.archived }),
      };
      return toolResult({ entry: updateHubReturn(root, workspace.value, rev.value, patch, now()) });
    }
    case "delete_return": {
      const bad = checkArgs(args, ["action", "workspace", "expectedRevision"], action);
      if (bad) return bad;
      const workspace = parseId(args.workspace, "workspace");
      if (!workspace.ok) return fail(workspace.error);
      const rev = parseRevision(args.expectedRevision);
      if (!rev.ok) return fail(rev.error);
      deleteHubReturn(root, workspace.value, rev.value);
      return toolResult({ deleted: workspace.value });
    }
    case "roll_forward": {
      const bad = checkArgs(args, ["action", "workspace", "label"], action);
      if (bad) return bad;
      const workspace = parseId(args.workspace, "workspace");
      if (!workspace.ok) return fail(workspace.error);
      const label = args.label !== undefined ? parseLabel(args.label) : undefined;
      if (label && !label.ok) return fail(label.error);
      const { entry, preview } = rollForwardHubReturn(root, workspace.value, { ...(label?.ok && { label: label.value }), now: now() });
      return toolResult({
        entry: withWorkspaceRevision(root, entry),
        preview: {
          sourceYear: preview.sourceYear,
          targetYear: preview.targetYear,
          rows: preview.rows,
          totals: preview.totals,
          warnings: preview.warnings,
          digest: preview.digest,
        },
      });
    }
    case "create_amendment": {
      const bad = checkArgs(args, ["action", "workspace", "label", "status", "input"], action);
      if (bad) return bad;
      const workspace = parseId(args.workspace, "workspace");
      if (!workspace.ok) return fail(workspace.error);
      const label = args.label !== undefined ? parseLabel(args.label) : undefined;
      if (label && !label.ok) return fail(label.error);
      const status = parseStatus(args.status);
      if (!status.ok) return fail(status.error);
      const input = parseOptionalInput(args.input);
      if (!input.ok) return fail(input.error);
      const created = createHubAmendmentValidated(root, {
        workspaceId: workspace.value,
        label: label?.ok ? label.value : undefined,
        status: status.value,
        input: input.value,
        now: now(),
      });
      if (!created.ok) return fail(created.error, created.code === "invalid_input" ? { issues: created.issues } : {});
      return toolResult({ householdId: created.householdId, entry: withWorkspaceRevision(root, created.entry) });
    }
    case "read_checkoffs": {
      const bad = checkArgs(args, ["action", "workspace"], action);
      if (bad) return bad;
      const workspace = parseId(args.workspace, "workspace");
      if (!workspace.ok) return fail(workspace.error);
      return toolResult({ workspace: workspace.value, checkoffs: readHubRunnerCheckoffs(root, workspace.value) });
    }
    case "update_checkoffs": {
      const bad = checkArgs(args, ["action", "workspace", "checkoffs"], action);
      if (bad) return bad;
      const workspace = parseId(args.workspace, "workspace");
      if (!workspace.ok) return fail(workspace.error);
      return toolResult({ workspace: workspace.value, checkoffs: updateHubRunnerCheckoffs(root, workspace.value, args.checkoffs) });
    }
    default:
      return fail(`Unsupported action. Use one of: ${MANAGE_ACTIONS.join(", ")}.`);
  }
}

function lineage(args: Record<string, unknown>, root: string): McpToolCallResult {
  const bad = checkArgs(args, ["workspace", "against"], "taxharness_hub_lineage");
  if (bad) return bad;
  const workspace = parseId(args.workspace, "workspace");
  if (!workspace.ok) return fail(workspace.error);
  const index = readHubIndexAt(root);
  const entry = index.returns.find((candidate) => candidate.workspaceId === workspace.value);
  if (!entry) return fail("Return not found in the Returns Hub.");
  const status = lineageStatus(root, entry.workspaceId);
  let diff: unknown;
  if (args.against !== undefined) {
    const against = parseId(args.against, "against");
    if (!against.ok) return fail(against.error);
    const computed = diffHubReturns(root, entry.workspaceId, against.value);
    if (!computed.ok) return fail(computed.error);
    diff = computed.diff;
  } else {
    const parentId = status.kind === "root" ? undefined : status.parentId;
    if (parentId !== undefined) {
      const computed = diffHubReturns(root, entry.workspaceId, parentId);
      if (computed.ok) diff = computed.diff;
    }
  }
  const lineageView = status.kind === "rolled_forward" ? { ...status, deltasScope: "carryover_ledger" } : status;
  return toolResult({
    entry,
    lineage: lineageView,
    timeline: householdTimeline(root, entry.householdId),
    ...(diff !== undefined && { diff, diffScope: "full_return" }),
  });
}

async function exportWorkpaper(args: Record<string, unknown>, root: string): Promise<McpToolCallResult> {
  const bad = checkArgs(
    args,
    ["workspace", "mode", "includeFilingPacket", "outputPath", "outputDir"],
    "taxharness_workspace_export_workpaper",
  );
  if (bad) return bad;
  if (args.mode !== "full" && args.mode !== "redacted") return fail("mode must be full or redacted.");
  if (args.includeFilingPacket !== undefined && typeof args.includeFilingPacket !== "boolean") {
    return fail("includeFilingPacket must be a boolean.");
  }
  if (args.includeFilingPacket === true && args.mode === "redacted") {
    return fail("Filing packet PDF cannot be included in redacted workpaper mode.");
  }
  const loaded = loadWorkspaceState(args.workspace, root);
  if (!loaded.ok) return fail(loaded.error);
  const effective = loadEffectiveWorkspaceInput(loaded.loaded);
  if (!effective.sidecar) return fail(effective.sidecarWarning ?? "Invalid workspace sidecar.");
  const { input } = effective;
  const reviews = isWarningReviewed(input, EXTRACTION_REVIEW_CODE) ? [] : branchExtractionReviews(effective.sidecar, loaded.loaded);
  if (reviews.length > 0) {
    const parsed = parseTaxInput(input, LOCAL_COMPLEXITY_LIMITS);
    if (!parsed.ok) return fail("Workpaper not built: invalid_return.");
    let result: ReturnType<typeof calculateReturn>;
    try {
      result = calculateReturn(parsed.data);
    } catch {
      return toolResult({ error: "Export blocked: unresolved tax invariants.", invariants: [] }, true);
    }
    const labels = new Set<string>();
    collectCallerLabels(parsed.data, labels);
    const sanitize = createDiagnosticSanitizer([...labels].sort((a, b) => b.length - a.length));
    const invariants = sanitizeDiagnostics(result.invariants, sanitize);
    const gate = evaluateExportReadiness(parsed.data, result, {
      mode: "transfer-sheet",
      additionalReasons: extractionReviewReasons(reviews),
      parsedInput: parsed.data,
    });
    if (invariants.length > 0 || !gate.ok) {
      return toolResult(
        {
          error: invariants.length > 0 ? "Export blocked: unresolved tax invariants." : "Export blocked: return is not filing-ready.",
          status: gate.readiness.status,
          reasons: sanitizeDiagnostics(gate.readiness.reasons, sanitize),
          invariants,
        },
        true,
      );
    }
  }
  let filingPacketPdf: Uint8Array | undefined;
  if (args.includeFilingPacket === true) {
    const packet = await renderLocalFilingPacketPdf(input, LOCAL_COMPLEXITY_LIMITS, reviews);
    if (!packet.ok) return fail(packet.error);
    filingPacketPdf = packet.pdf;
  }
  const built = buildWorkpaperBundle(input, { mode: args.mode, ...(filingPacketPdf && { filingPacketPdf }) });
  if (!built.ok) return fail(`Workpaper not built: ${built.error}.`);
  const target = resolveExportTarget(args, `taxharness-workpaper-${built.manifest.taxYear}-${args.mode}.zip`);
  if (!target.ok) return fail(target.error);
  try {
    writeBytesExclusive(target.path, built.zip);
  } catch (err) {
    return fail(sanitizeExportWriteError(err));
  }
  const { entries, omitted, mode, taxYear } = built.manifest;
  return toolResult({ path: target.path, mode, taxYear, bytes: built.zip.length, entries, omitted });
}

function verify(args: Record<string, unknown>): McpToolCallResult {
  if (!only(args, ["bundlePath", "bundleBase64"]) || (args.bundlePath === undefined) === (args.bundleBase64 === undefined)) {
    return fail("Pass exactly one of bundlePath or bundleBase64.");
  }
  if (args.bundleBase64 !== undefined) {
    const bytes = decodeBundleBase64(args.bundleBase64);
    return bytes ? workpaperVerifyResult(bytes) : fail("bundleBase64 must be a base64-encoded workpaper ZIP.");
  }
  const checked = validateLocalFilePath(args.bundlePath, "bundlePath");
  if (!checked.ok) return fail(checked.error);
  const read = readFileRegularNoFollow(checked.path, MAX_BUNDLE_FILE_BYTES, "bundlePath");
  if (!read.ok) return fail(read.error);
  return workpaperVerifyResult(read.bytes);
}

export async function dispatchHubTool(
  name: string,
  args: Record<string, unknown>,
  root: string,
  now: () => string,
): Promise<McpToolCallResult> {
  try {
    switch (name) {
      case "taxharness_hub_list": {
        const bad = checkArgs(args, ["archived"], "taxharness_hub_list");
        if (bad) return bad;
        return toolResult(withWorkspaceRevisions(root, listHub(root, { includeArchived: args.archived === true })));
      }
      case "taxharness_hub_manage":
        return manageHub(args, root, now);
      case "taxharness_hub_archive": {
        if (
          !only(args, ["workspace", "expectedRevision", "archived"]) ||
          typeof args.workspace !== "string" ||
          typeof args.expectedRevision !== "number"
        ) {
          return fail("Pass workspace and expectedRevision.");
        }
        if (args.archived !== undefined && typeof args.archived !== "boolean") return fail("archived must be a boolean.");
        const archived = args.archived === undefined ? true : args.archived;
        return toolResult({ entry: updateHubReturn(root, args.workspace, args.expectedRevision, { archived }, now()) });
      }
      case "taxharness_hub_lineage":
        return lineage(args, root);
      case "taxharness_workspace_export_workpaper":
        return await exportWorkpaper(args, root);
      default:
        return verify(args);
    }
  } catch (err) {
    if (err instanceof HubNotFoundError || err instanceof HubRuleError) return fail(err.message);
    throw err;
  }
}
