import { statSync } from "node:fs";
import { join } from "node:path";
import type { ExtractionReview } from "../export/index.js";
import { stripRootSchema } from "../pipeline/input/parse-input.js";
import { TAX_YEARS } from "../tax/core/schemas.js";
import { diffReturns } from "./diff.js";
import {
  branchExtractionReviews,
  branchSidecarEntries,
  isExtractionReviewEntry,
  pendingWorkspaceExtractionReviews,
} from "./extraction-review.js";
import {
  createHouseholdWithReturn,
  createHubReturn,
  HubNotFoundError,
  HubRuleError,
  hubWorkspaceRef,
  LabelSchema,
  readHubIndexAt,
  readHubReturnInput,
} from "./hub.js";
import type { HubReturn, HubStatus } from "./hub-index.js";
import { type ValidationIssue, validateHubReturnInput } from "./hub-input.js";
import { readWorkspaceSidecarUnlocked, SIDECAR_FILE, writeWorkspaceSidecarUnlocked } from "./sidecar-store.js";
import {
  RunnerDeltaSchema,
  readRunnerCheckoffs,
  saveRunnerDelta,
  tryWithWorkspaceReadRecovery,
  type WorkspaceRef,
  workspaceState,
} from "./store.js";

export type { ValidationIssue } from "./hub-input.js";
export { findDuplicateCollectionIdIssues } from "./hub-input.js";

interface CreateHubReturnServiceRequest {
  householdId?: string | undefined;
  householdLabel?: string | undefined;
  taxYear: number;
  label: string;
  status?: HubStatus | undefined;
  input?: Record<string, unknown> | undefined;
  now: string;
}

interface CreateHubAmendmentServiceRequest {
  workspaceId: string;
  householdId?: string | undefined;
  householdLabel?: string | undefined;
  taxYear?: number | undefined;
  label?: string | undefined;
  status?: HubStatus | undefined;
  input?: Record<string, unknown> | undefined;
  now: string;
}

type HubCreateOutcome =
  | { ok: true; householdId: string; entry: HubReturn }
  | { ok: false; code: "invalid_input"; error: string; issues: ValidationIssue[] }
  | { ok: false; code: "not_found" | "hub_rule"; error: string };

interface HubReturnDiffLine {
  key: string;
  label: string;
  beforeCents: number;
  afterCents: number;
  deltaCents: number;
}

interface HubReturnDiff {
  before: { workspaceId: string; taxYear: number };
  after: { workspaceId: string; taxYear: number };
  priorYear: number;
  currentYear: number;
  changed: number;
  lines: HubReturnDiffLine[];
}

type HubDiffOutcome =
  { ok: true; diff: HubReturnDiff } | { ok: false; code: "self_diff" | "not_found" | "cross_household" | "not_calculable"; error: string };

type HubRunnerCheckoffs = ReturnType<typeof readRunnerCheckoffs>;

function parseTaxYear(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? TAX_YEARS.find((year) => year === value) : undefined;
}

function assertValidLabel(label: string | undefined): void {
  if (label === undefined) return;
  if (!LabelSchema.safeParse(label).success) {
    throw new HubRuleError("Hub change rejected: invalid id, label, tax year or timestamp.");
  }
}

export function createHubReturnValidated(root: string, request: CreateHubReturnServiceRequest): HubCreateOutcome {
  if ((request.householdId === undefined) === (request.householdLabel === undefined)) {
    return { ok: false, code: "hub_rule", error: "Pass exactly one of householdId or householdLabel." };
  }
  const taxYear = parseTaxYear(request.taxYear);
  if (taxYear === undefined) {
    return { ok: false, code: "hub_rule", error: `Unsupported taxYear. Supported tax years: ${TAX_YEARS.join(", ")}.` };
  }
  assertValidLabel(request.householdLabel);
  assertValidLabel(request.label);
  let input: Record<string, unknown> = { taxYear };
  if (request.input !== undefined) {
    const checked = validateHubReturnInput(request.input, taxYear);
    if (!checked.ok) {
      return { ok: false, code: "invalid_input", error: "Invalid TaxReturnInput; no return was created.", issues: checked.issues };
    }
    input = { ...checked.data };
  }
  const shared = {
    taxYear,
    label: request.label,
    input,
    ...(request.status !== undefined && { status: request.status }),
    now: request.now,
  };
  if (request.householdId !== undefined) {
    const entry = createHubReturn(root, { householdId: request.householdId, ...shared });
    return { ok: true, householdId: request.householdId, entry };
  }
  const created = createHouseholdWithReturn(root, { householdLabel: request.householdLabel ?? "Household", ...shared });
  return { ok: true, householdId: created.householdId, entry: created.entry };
}

export function createHubAmendmentValidated(root: string, request: CreateHubAmendmentServiceRequest): HubCreateOutcome {
  assertValidLabel(request.label);
  const parent = readHubReturnInput(root, request.workspaceId);
  if (!parent.ok) return { ok: false, code: "not_found", error: parent.error };
  if (parent.value.sidecarError) return { ok: false, code: "hub_rule", error: parent.value.sidecarError };
  if (request.householdLabel !== undefined) {
    return { ok: false, code: "hub_rule", error: "Amendments must belong to the parent return's household." };
  }
  if (request.householdId !== undefined && parent.value.entry.householdId !== request.householdId) {
    return { ok: false, code: "hub_rule", error: "Amendment householdId must match the parent return's household." };
  }
  const parentTaxYear = parseTaxYear(parent.value.entry.taxYear);
  if (parentTaxYear === undefined) {
    return { ok: false, code: "hub_rule", error: `Unsupported taxYear. Supported tax years: ${TAX_YEARS.join(", ")}.` };
  }
  if (request.taxYear !== undefined && parseTaxYear(request.taxYear) !== parentTaxYear) {
    return { ok: false, code: "hub_rule", error: "Amendment taxYear must match the parent return's taxYear." };
  }
  let input = stripRootSchema(parent.value.input);
  if (request.input !== undefined) {
    const checked = validateHubReturnInput(request.input, parentTaxYear);
    if (!checked.ok) {
      return { ok: false, code: "invalid_input", error: "Invalid TaxReturnInput; no amendment was created.", issues: checked.issues };
    }
    input = { ...checked.data };
  }
  const inheritedWarnings = branchSidecarEntries(parent.value.sidecar, {
    ref: parent.value.ref,
    head: { head: parent.value.head },
    record: { revision: parent.value.head, parent: parent.value.parent },
  }).map(({ revision: _revision, ...entry }) => ({ ...entry, revision: 1 }));
  const entry = createHubReturn(root, {
    householdId: parent.value.entry.householdId,
    taxYear: parentTaxYear,
    label: request.label ?? `${parentTaxYear} (amended)`,
    input,
    ...(request.status !== undefined && { status: request.status }),
    amendedFrom: request.workspaceId,
    ...(inheritedWarnings.length > 0
      ? {
          beforePublish: (target) => {
            const written = writeWorkspaceSidecarUnlocked(target, { schemaVersion: 1, ingestWarnings: inheritedWarnings });
            if (!written.ok) throw new HubRuleError(written.error);
          },
        }
      : {}),
    now: request.now,
  });
  return { ok: true, householdId: parent.value.entry.householdId, entry };
}

export function diffHubReturns(root: string, workspaceId: string, againstId: string): HubDiffOutcome {
  if (againstId === workspaceId) return { ok: false, code: "self_diff", error: "Cannot diff a return against itself." };
  const after = readHubReturnInput(root, workspaceId);
  if (!after.ok) return { ok: false, code: "not_found", error: "Return not found in the Returns Hub." };
  const before = readHubReturnInput(root, againstId);
  if (!before.ok) return { ok: false, code: "not_found", error: "Comparison return not found in the Returns Hub." };
  if (after.value.entry.householdId !== before.value.entry.householdId) {
    return { ok: false, code: "cross_household", error: "Cannot diff returns from different households." };
  }
  const computed = diffReturns(before.value.input, after.value.input);
  if (!computed.ok) return { ok: false, code: "not_calculable", error: computed.error };
  return {
    ok: true,
    diff: {
      before: { workspaceId: againstId, taxYear: before.value.entry.taxYear },
      after: { workspaceId, taxYear: after.value.entry.taxYear },
      priorYear: computed.value.priorYear,
      currentYear: computed.value.currentYear,
      changed: computed.value.changed,
      lines: computed.value.lines.map((line) => ({
        key: line.key,
        label: line.label,
        beforeCents: line.priorCents,
        afterCents: line.currentCents,
        deltaCents: line.deltaCents,
      })),
    },
  };
}

function requireHubWorkspaceRef(root: string, workspaceId: string): WorkspaceRef {
  const exists = readHubIndexAt(root).returns.some((entry) => entry.workspaceId === workspaceId);
  if (!exists) throw new HubNotFoundError("Return not found.");
  const ref = hubWorkspaceRef(root, workspaceId);
  if (workspaceState(ref) !== "workspace") throw new HubNotFoundError("Return workspace is missing or corrupted.");
  return ref;
}

export { evaluateWorkpaperExtractionReviewGate } from "./extraction-review.js";
export { SIDECAR_FILE } from "./sidecar-store.js";

type ReviewSnapshot = { stamp: string; reviews: string };

export function storedReviewSnapshot(ref: WorkspaceRef, last: ReviewSnapshot | null): ReviewSnapshot | null {
  try {
    const info = statSync(join(ref.dir, SIDECAR_FILE), { throwIfNoEntry: false });
    const stamp = info ? `${info.ino}:${info.mtimeMs}:${info.size}` : "";
    if (last?.stamp === stamp) return last;
    const read = tryWithWorkspaceReadRecovery(ref, () => readWorkspaceSidecarUnlocked(ref));
    if (!read.acquired || !read.value.ok) return last;
    return { stamp, reviews: JSON.stringify((read.value.value.ingestWarnings ?? []).filter(isExtractionReviewEntry)) };
  } catch {
    return last;
  }
}

type HubReturnRead = Extract<ReturnType<typeof readHubReturnInput>, { ok: true }>["value"];

function hubReviewBranch({ ref, head, parent }: HubReturnRead) {
  return { ref, head: { head }, record: { revision: head, parent } };
}

export function hubExtractionReviews(read: HubReturnRead): ExtractionReview[] {
  return branchExtractionReviews(read.sidecar, hubReviewBranch(read));
}

export function pendingHubExtractionReviews(
  read: HubReturnRead,
  submitted: { reviewedWarnings?: unknown } = read.input,
): ExtractionReview[] {
  const branch = hubReviewBranch(read);
  const saved = pendingWorkspaceExtractionReviews(read.sidecar, branch, read.input);
  return saved.length > 0 ? saved : pendingWorkspaceExtractionReviews(read.sidecar, branch, submitted);
}

export function readHubRunnerCheckoffs(root: string, workspaceId: string): HubRunnerCheckoffs {
  return readRunnerCheckoffs(requireHubWorkspaceRef(root, workspaceId));
}

export function updateHubRunnerCheckoffs(root: string, workspaceId: string, rawDelta: unknown): HubRunnerCheckoffs {
  const parsed = RunnerDeltaSchema.safeParse(rawDelta);
  if (!parsed.success) throw new HubRuleError("Invalid runner checkoffs delta.");
  return saveRunnerDelta(requireHubWorkspaceRef(root, workspaceId), parsed.data);
}
