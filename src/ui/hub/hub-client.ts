import { z } from "zod";
import { EXTRACTION_REVIEW_CODE, type ExtractionReviewFacts, isWarningReviewed } from "../../export/export-readiness.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { structuralEqual } from "../../workspace/return-edits.js";
import { apiFetch, subscribeEvents } from "../shared/local-client.js";

const STATUSES = ["draft", "ready", "filed", "amended"] as const;
export const ReturnRowSchema = z.object({
  workspaceId: z.string(),
  householdId: z.string(),
  taxYear: z.number().int(),
  label: z.string(),
  status: z.enum(STATUSES),
  revision: z.number().int(),
  archivedAt: z.string().optional(),
  rolledForwardFrom: z.string().optional(),
  amendedFrom: z.string().optional(),
  state: z.enum(["workspace", "missing", "corrupt"]).optional(),
});
const DeltaSchema = z.object({
  category: z.string(),
  kind: z.string(),
  recordedCents: z.number(),
  currentCents: z.number(),
  deltaCents: z.number(),
});
const LineageSchema = z.union([
  z.object({ kind: z.literal("root") }),
  z.object({ kind: z.literal("amendment"), parentId: z.string() }),
  z.object({
    kind: z.literal("rolled_forward"),
    parentId: z.string(),
    parentHeadChanged: z.boolean(),
    stale: z.boolean(),
    deltas: z.array(DeltaSchema),
  }),
]);
const DraftSchema = z.custom<TaxReturnInputDraft>((value) => TaxReturnInputSchema.safeParse(value).success);
const ReviewSchema = z.object({ code: z.string(), pageNumber: z.number().int().optional(), overflowCount: z.number().int().optional() });
export const ReadSchema = z.object({
  entry: ReturnRowSchema,
  head: z.number().int(),
  input: DraftSchema,
  lineage: LineageSchema,
  sidecarError: z.string().optional(),
  extractionReviews: z.array(ReviewSchema).default([]),
});
const CheckoffReplySchema = z.object({ checkoffs: z.record(z.string(), z.record(z.string(), z.string())) });
export const PatchSchema = z.object({ entry: ReturnRowSchema, head: z.number().int(), adjusted: z.boolean().optional() });
const EventSchema = z.union([
  z.object({
    type: z.literal("workspace_changed"),
    workspaceId: z.string(),
    revision: z.number().int(),
    hubRevision: z.number().int().optional(),
    status: z.enum(STATUSES).optional(),
    archived: z.boolean().optional(),
  }),
  z.object({
    type: z.literal("metadata_changed"),
    workspaceId: z.string(),
    revision: z.number().int(),
    status: z.enum(STATUSES),
    archived: z.boolean(),
    updatedAt: z.string(),
  }),
  z.object({ type: z.enum(["checkoffs_changed", "reviews_changed"]), workspaceId: z.string() }),
]);

export interface HubMetadataUpdate {
  revision: number;
  status: z.infer<typeof ReturnRowSchema>["status"];
  archived: boolean;
  updatedAt?: string;
  connected?: boolean;
}

export interface HubActiveReturn {
  workspaceId: string;
  label: string;
  taxYear: number;
  revision: number;
  head: number;
  status?: z.infer<typeof ReturnRowSchema>["status"];
  archivedAt?: string;
  lineage: z.infer<typeof LineageSchema>;
  sidecarError?: string;
  extractionReviews: readonly ExtractionReviewFacts[];
}

export const HUB_WORKSPACES = "/api/hub/workspaces";
export const hubReturnPath = (workspaceId: string) => `${HUB_WORKSPACES}/${encodeURIComponent(workspaceId)}`;

export const hubJson = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

type HubFailure = { kind: "missing" } | { kind: "failed" };
type HubRead = { kind: "read"; head: number; input: TaxReturnInputDraft };
type HubSaveOutcome = { kind: "filed" } | { kind: "saved"; head: number; adjusted: boolean } | { kind: "conflict" } | HubFailure;

export interface HubSyncApi {
  read(workspaceId: string): Promise<HubRead | HubFailure>;
  save(workspaceId: string, expectedHead: number, input: TaxReturnInputDraft, explicit?: boolean): Promise<HubSaveOutcome>;
}

export function shouldClearExtractionConfirmation(
  previous: readonly ExtractionReviewFacts[],
  next: readonly ExtractionReviewFacts[],
  remoteInput: { reviewedWarnings?: unknown },
): boolean {
  return next.length > 0 && !structuralEqual(previous, next) && !isWarningReviewed(remoteInput, EXTRACTION_REVIEW_CODE);
}

export function hubActiveReturn({ entry, head, lineage, sidecarError, extractionReviews }: z.infer<typeof ReadSchema>): HubActiveReturn {
  const { workspaceId, label, taxYear, revision, status, archivedAt } = entry;
  return {
    workspaceId,
    label,
    taxYear,
    revision,
    head,
    status,
    ...(archivedAt !== undefined && { archivedAt }),
    lineage,
    ...(sidecarError !== undefined && { sidecarError }),
    extractionReviews,
  };
}

export async function readHubReturn(workspaceId: string): Promise<(HubRead & { active: HubActiveReturn }) | HubFailure> {
  try {
    const response = await apiFetch(hubReturnPath(workspaceId));
    if (response.status === 404) return { kind: "missing" };
    const read = ReadSchema.safeParse(await response.json());
    if (!read.success) return { kind: "failed" };
    return { kind: "read", head: read.data.head, input: read.data.input, active: hubActiveReturn(read.data) };
  } catch {
    return { kind: "failed" };
  }
}

export const hubSyncApi: HubSyncApi = {
  read: readHubReturn,
  async save(workspaceId, expectedHead, input, explicit = false) {
    try {
      const response = await apiFetch(
        hubReturnPath(workspaceId),
        hubJson("PATCH", { input: { automatic: !explicit, expectedHead, value: input } }),
      );
      if (response.status === 404) return { kind: "missing" };
      if (response.status === 412) return { kind: "filed" };
      if (response.status === 409) return { kind: "conflict" };
      const saved = PatchSchema.safeParse(await response.json());
      return saved.success ? { kind: "saved", head: saved.data.head, adjusted: saved.data.adjusted === true } : { kind: "failed" };
    } catch {
      return { kind: "failed" };
    }
  },
};

async function checkoffRequest(workspaceId: string, init?: RequestInit) {
  try {
    const response = await apiFetch(hubReturnPath(workspaceId), init);
    const reply = CheckoffReplySchema.safeParse(await response.json());
    return response.ok && reply.success ? reply.data.checkoffs : null;
  } catch {
    return null;
  }
}

export interface RunnerDelta {
  provider: string;
  set: Record<string, string>;
  remove: string[];
}

export const hubCheckoffApi = {
  read: (workspaceId: string) => checkoffRequest(workspaceId),
  save: (workspaceId: string, checkoffs: RunnerDelta) => checkoffRequest(workspaceId, hubJson("PATCH", { checkoffs })),
};

export function subscribeHubRevisions(
  workspaceId: string,
  onRevision: (revision: number) => void,
  onCheckoffs: () => void,
  onMetadata?: (update: HubMetadataUpdate) => void,
  onReviews?: () => void,
): () => void {
  return subscribeEvents(`${hubReturnPath(workspaceId)}/events`, (data) => {
    const event = EventSchema.safeParse(data);
    if (!event.success || event.data.workspaceId !== workspaceId) return;
    if (event.data.type === "workspace_changed") {
      onRevision(event.data.revision);
      onCheckoffs();
      onReviews?.();
      if (event.data.hubRevision !== undefined && event.data.status !== undefined && event.data.archived !== undefined) {
        onMetadata?.({ revision: event.data.hubRevision, status: event.data.status, archived: event.data.archived, connected: true });
      }
    } else if (event.data.type === "metadata_changed") {
      onMetadata?.({
        revision: event.data.revision,
        status: event.data.status,
        archived: event.data.archived,
        updatedAt: event.data.updatedAt,
      });
    } else if (event.data.type === "reviews_changed") {
      onReviews?.();
    } else {
      onCheckoffs();
    }
  });
}
