import type { Context } from "hono";
import { z } from "zod";
import { evaluateExportReadiness, exportBlockedResponse } from "../export/index.js";
import { buildWorkpaperBundle } from "../export/workpaper/workpaper-bundle.js";
import { verifyWorkpaperBundle } from "../export/workpaper/workpaper-verify.js";
import { EXTRACTION_REVIEW_CODE, type ExtractionReview, extractionReviewReasons, isWarningReviewed } from "../mcp/core/review-queue.js";
import { branchExtractionReviews } from "../mcp/workspace/extraction-review.js";
import { localApiGuard, parseJsonBody } from "../security/index.js";
import { TaxReturnInputSchema } from "../tax/core/schemas.js";
import { calculateReturn } from "../tax/engine.js";
import {
  deleteHubReturn,
  FiledAutosaveError,
  HubInputInvalidError,
  HubNotFoundError,
  HubRuleError,
  LabelSchema,
  listHub,
  patchHubReturn,
  readHubIndexAt,
  readHubReturnInput,
  renameHousehold,
} from "../workspace/hub.js";
import {
  createHubAmendmentValidated,
  createHubReturnValidated,
  diffHubReturns,
  readHubRunnerCheckoffs,
  updateHubRunnerCheckoffs,
} from "../workspace/hub-service.js";
import { lineageStatus, rollForwardHubReturn } from "../workspace/lineage.js";
import { WorkspaceBusyError, WorkspaceConflictError } from "../workspace/lock.js";
import { RunnerDeltaSchema, WORKSPACE_ID_PATTERN } from "../workspace/store.js";
import { closeHubEventStreams, hubEventStream, hubReturnExists, hubRevisionEvent } from "./hub-events.js";

export interface HubEnv {
  TAXHARNESS_HUB_ROOT?: string;
}
type HubContext = Context<{ Bindings: HubEnv }>;
type FilingPacketLoader = (
  c: HubContext,
  input: Record<string, unknown>,
  extractionReviews?: readonly ExtractionReview[],
) => Promise<{ ok: true; pdf: Uint8Array } | { ok: false; error: string }>;

const Id = z.string().regex(WORKSPACE_ID_PATTERN);
const Label = z.string().trim().min(1).max(120);
const Status = z.enum(["draft", "ready", "filed", "amended"]);
const InputRecord = z.record(z.string(), z.unknown());
const CreateBody = z
  .object({
    householdId: Id.optional(),
    householdLabel: Label.optional(),
    taxYear: z.number().int().min(2000).max(2100),
    label: Label,
    status: Status.optional(),
    amendedFrom: Id.optional(),
    input: InputRecord.optional(),
  })
  .strict()
  .refine((body) => (body.householdId === undefined) !== (body.householdLabel === undefined), "Pass householdId or householdLabel.");
const PatchBody = z
  .object({
    expectedRevision: z.number().int().min(1).optional(),
    label: Label.optional(),
    status: Status.optional(),
    archived: z.boolean().optional(),
    input: z
      .object({ automatic: z.boolean().optional(), expectedHead: z.number().int().min(1), value: InputRecord })
      .strict()
      .optional(),
  })
  .strict()
  .refine((body) => body.expectedRevision !== undefined || body.input !== undefined, "Pass expectedRevision or input.expectedHead.")
  .refine(
    ({ expectedRevision, label, status, archived }) =>
      expectedRevision !== undefined || (label === undefined && status === undefined && archived === undefined),
    "Metadata changes need expectedRevision.",
  );
const CheckoffBody = z.object({ checkoffs: RunnerDeltaSchema }).strict();
const HouseholdBody = z.object({ label: Label }).strict();
const RollBody = z.object({ label: Label.optional() }).strict();
const WorkpaperBody = z.object({ mode: z.enum(["full", "redacted"]), includeFilingPacket: z.boolean().optional() }).strict();

const now = () => new Date().toISOString();

function assertValidLabel(label: string | undefined): void {
  if (label === undefined) return;
  if (!LabelSchema.safeParse(label).success) {
    throw new HubRuleError("Hub change rejected: invalid id, label, tax year or timestamp.");
  }
}

function hubRoot(c: HubContext): string | null {
  const root = c.env?.TAXHARNESS_HUB_ROOT;
  return typeof root === "string" && root.length > 0 ? root : null;
}

function errorResponse(c: HubContext, error: unknown): Response {
  if (error instanceof WorkspaceConflictError) return c.json({ error: "revision_conflict" }, 409);
  if (error instanceof HubInputInvalidError) return c.json({ error: "invalid_input", issues: error.issues }, 422);
  if (error instanceof HubNotFoundError) return c.json({ error: "not_found" }, 404);
  if (error instanceof WorkspaceBusyError) return c.json({ error: "hub_busy" }, 503);
  if (error instanceof HubRuleError) return c.json({ error: "hub_rule", message: error.message }, 422);
  throw error;
}

async function guarded(c: HubContext, fn: (root: string) => Promise<Response> | Response): Promise<Response> {
  const blocked = localApiGuard(c.req.raw);
  if (blocked) return blocked;
  const root = hubRoot(c);
  if (!root) return c.json({ error: "hub_unavailable" }, 503);
  try {
    return await fn(root);
  } catch (error) {
    return errorResponse(c, error);
  }
}

function pathId(c: HubContext): string | null {
  const id = c.req.param("id");
  return id !== undefined && WORKSPACE_ID_PATTERN.test(id) ? id : null;
}

export function handleHubList(c: HubContext): Promise<Response> {
  return guarded(c, (root) => c.json(listHub(root, { includeArchived: c.req.query("archived") === "1" })));
}

export function handleHubCreate(c: HubContext): Promise<Response> {
  return guarded(c, async (root) => {
    const body = await parseJsonBody(c, CreateBody);
    if (!body.ok) return body.response;
    const { householdId, householdLabel, taxYear, label, status, amendedFrom, input } = body.data;
    const created =
      amendedFrom !== undefined
        ? createHubAmendmentValidated(root, {
            workspaceId: amendedFrom,
            householdId,
            householdLabel,
            taxYear,
            label,
            status,
            input,
            now: now(),
          })
        : createHubReturnValidated(root, { householdId, householdLabel, taxYear, label, status, input, now: now() });
    if (!created.ok) {
      if (created.code === "not_found") return c.json({ error: "not_found" }, 404);
      if (created.code === "invalid_input") return c.json({ error: "invalid_input", issues: created.issues }, 422);
      return c.json({ error: "hub_rule" }, 422);
    }
    return c.json({ householdId: created.householdId, entry: created.entry }, 201);
  });
}

export function handleHubRead(c: HubContext): Promise<Response> {
  return guarded(c, (root) => {
    const id = pathId(c);
    if (!id) return c.json({ error: "not_found" }, 404);
    const read = readHubReturnInput(root, id);
    if (!read.ok) return c.json({ error: "not_found" }, 404);
    const checkoffs = readHubRunnerCheckoffs(root, id);
    const { entry, head, input, sidecarError } = read.value;
    return c.json({ entry, head, input, ...(sidecarError ? { sidecarError } : {}), lineage: lineageStatus(root, id), checkoffs });
  });
}

export function handleHubPatch(c: HubContext): Promise<Response> {
  return guarded(c, async (root) => {
    const id = pathId(c);
    if (!id) return c.json({ error: "not_found" }, 404);
    const body = await parseJsonBody(c, z.union([CheckoffBody, PatchBody]));
    if (!body.ok) return body.response;
    if ("checkoffs" in body.data) {
      return c.json({ checkoffs: updateHubRunnerCheckoffs(root, id, body.data.checkoffs) });
    }
    const { expectedRevision, input, ...patch } = body.data;
    assertValidLabel(patch.label);
    try {
      const guard = expectedRevision !== undefined && { expectedRevision };
      return c.json(patchHubReturn(root, id, { ...guard, patch, ...(input !== undefined && { input }), now: now() }));
    } catch (error) {
      if (error instanceof FiledAutosaveError) return c.json({ error: "filed" }, 412);
      if (!(error instanceof WorkspaceConflictError)) throw error;
      return c.json({ error: "revision_conflict", latest: latestRevision(root, id) }, 409);
    }
  });
}

function latestRevision(root: string, id: string): { revision: number; head: number; updatedAt: string } | null {
  const entry = readHubIndexAt(root).returns.find((candidate) => candidate.workspaceId === id);
  const event = hubRevisionEvent(root, id);
  return entry && event ? { revision: entry.revision, head: event.revision, updatedAt: event.updatedAt } : null;
}

export function handleHubEvents(c: HubContext): Promise<Response> {
  return guarded(c, (root) => {
    const id = pathId(c);
    if (!id || !hubReturnExists(root, id)) return c.json({ error: "not_found" }, 404);
    const headers = { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-store, no-transform" };
    if (c.req.method === "HEAD") return new Response(null, { headers });
    const stream = hubEventStream(root, id, c.req.raw.signal);
    if (stream === null) {
      return c.json({ error: "too_many_connections" }, 429, { "Cache-Control": "no-store", "Retry-After": "5" });
    }
    return new Response(stream, { headers });
  });
}

export function handleHubHouseholdRename(c: HubContext): Promise<Response> {
  return guarded(c, async (root) => {
    const id = pathId(c);
    if (!id) return c.json({ error: "not_found" }, 404);
    const body = await parseJsonBody(c, HouseholdBody);
    if (!body.ok) return body.response;
    assertValidLabel(body.data.label);
    return c.json({ household: renameHousehold(root, id, body.data.label) });
  });
}

export function handleHubDiff(c: HubContext): Promise<Response> {
  return guarded(c, (root) => {
    const id = pathId(c);
    if (!id) return c.json({ error: "not_found" }, 404);
    const against = c.req.query("against");
    if (against === undefined || against === id) return c.json({ error: "invalid_input" }, 400);
    if (!WORKSPACE_ID_PATTERN.test(against)) return c.json({ error: "not_found" }, 404);
    const compared = diffHubReturns(root, id, against);
    if (!compared.ok) {
      if (compared.code === "self_diff") return c.json({ error: "invalid_input" }, 400);
      if (compared.code === "not_found") return c.json({ error: "not_found" }, 404);
      return c.json({ error: compared.code }, 422);
    }
    return c.json(compared.diff);
  });
}

export function handleHubDelete(c: HubContext): Promise<Response> {
  return guarded(c, (root) => {
    const id = pathId(c);
    const revision = Number(c.req.query("revision"));
    if (!id) return c.json({ error: "not_found" }, 404);
    if (!Number.isSafeInteger(revision) || revision < 1) return c.json({ error: "invalid_input" }, 400);
    deleteHubReturn(root, id, revision);
    closeHubEventStreams(root, id);
    return c.json({ deleted: id });
  });
}

export function handleHubRollForward(c: HubContext): Promise<Response> {
  return guarded(c, async (root) => {
    const id = pathId(c);
    if (!id) return c.json({ error: "not_found" }, 404);
    const body = await parseJsonBody(c, RollBody);
    if (!body.ok) return body.response;
    assertValidLabel(body.data.label);
    const { entry, preview } = rollForwardHubReturn(root, id, {
      ...(body.data.label !== undefined && { label: body.data.label }),
      now: now(),
    });
    const summary = {
      sourceYear: preview.sourceYear,
      targetYear: preview.targetYear,
      rows: preview.rows,
      totals: preview.totals,
      warnings: preview.warnings,
      digest: preview.digest,
    };
    return c.json({ entry, preview: summary }, 201);
  });
}

export function handleHubWorkpaper(c: HubContext, loadFilingPacket: FilingPacketLoader): Promise<Response> {
  return guarded(c, async (root) => {
    const id = pathId(c);
    if (!id) return c.json({ error: "not_found" }, 404);
    const body = await parseJsonBody(c, WorkpaperBody);
    if (!body.ok) return body.response;
    const read = readHubReturnInput(root, id);
    if (!read.ok) return c.json({ error: "not_found" }, 404);
    if (read.value.sidecarError) return c.json({ error: "sidecar_corrupt" }, 422);
    if (body.data.includeFilingPacket && body.data.mode === "redacted") return c.json({ error: "pdf_not_allowed_in_redacted_mode" }, 422);
    const reviews = isWarningReviewed(read.value.input, EXTRACTION_REVIEW_CODE)
      ? []
      : branchExtractionReviews(read.value.sidecar, {
          ref: read.value.ref,
          head: { head: read.value.head },
          record: { revision: read.value.head, parent: read.value.parent },
        });
    if (reviews.length > 0) {
      const parsed = TaxReturnInputSchema.safeParse(read.value.input);
      if (!parsed.success) return c.json({ error: "invalid_return" }, 422);
      let result: ReturnType<typeof calculateReturn>;
      try {
        result = calculateReturn(parsed.data);
      } catch {
        return c.json({ error: "calculation_invariants" }, 422);
      }
      const gate = evaluateExportReadiness(parsed.data, result, {
        mode: "transfer-sheet",
        additionalReasons: extractionReviewReasons(reviews),
        parsedInput: parsed.data,
      });
      if (!gate.ok) return exportBlockedResponse(gate.readiness);
    }
    let filingPacketPdf: Uint8Array | undefined;
    if (body.data.includeFilingPacket) {
      const packet = await loadFilingPacket(c, read.value.input, reviews);
      if (!packet.ok) return c.json({ error: "filing_packet_unavailable", reason: packet.error }, 422);
      filingPacketPdf = packet.pdf;
    }
    const built = buildWorkpaperBundle(read.value.input, { mode: body.data.mode, ...(filingPacketPdf && { filingPacketPdf }) });
    if (!built.ok) return c.json({ error: built.error }, 422);
    const name = `taxharness-workpaper-${read.value.entry.taxYear}-${body.data.mode}.zip`;
    return new Response(built.zip.slice(), {
      headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" },
    });
  });
}

export function handleWorkpaperVerify(c: HubContext): Promise<Response> {
  const blocked = localApiGuard(c.req.raw);
  if (blocked) return Promise.resolve(blocked);
  return (async () => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    const report = verifyWorkpaperBundle(bytes);
    return c.json(report, report.ok ? 200 : 422);
  })();
}
