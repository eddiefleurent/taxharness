import { z } from "zod";
import { ProgressSchema } from "../pipeline/filing-progress.js";
import { ReviewedWarningsSchema, warningReadinessPolicy } from "../tax/core/index.js";
import { type UnreadPage, UnreadPageSchema } from "../tax/core/schemas.js";
import { isRecord } from "./fs-safe.js";
import { CARRYOVER_CONFIRM_STEP, ConfirmCarryoverLedgerSchema } from "./ledger-review.js";

export const WorkspaceConfirmationsSchema = z.strictObject({
  resolvedUnreadPages: z.array(z.string().min(1).max(300)).max(500),
  confirmedW2Owners: z.record(z.string().min(1).max(200), z.enum(["primary", "spouse"])),
  reviewedWarnings: ReviewedWarningsSchema.optional(),
});

export type WorkspaceConfirmations = z.infer<typeof WorkspaceConfirmationsSchema>;

const ConfirmW2Schema = z.strictObject({
  id: z.string().min(1).max(200).optional(),
  index: z.number().int().min(0).max(25_000).optional(),
  owner: z.enum(["primary", "spouse"]),
});

const WarningCodesArgSchema = z.array(z.string().min(1).max(120)).max(200);

export const ConfirmArgsSchema = z.strictObject({
  workspace: z.string().min(1),
  expectedRevision: z.number().int().min(1).optional(),
  resolveUnreadPageIndices: z.array(z.number().int().min(0).max(25_000)).max(200).optional(),
  resolveUnreadPages: z.array(UnreadPageSchema).max(200).optional(),
  confirmW2Owners: z.array(ConfirmW2Schema).max(200).optional(),
  confirmWarnings: WarningCodesArgSchema.optional(),
  unconfirmWarnings: WarningCodesArgSchema.optional(),
  reviewedWarnings: WarningCodesArgSchema.optional(),
  confirmCarryoverLedger: ConfirmCarryoverLedgerSchema.optional(),
  filingProgress: ProgressSchema.optional(),
});

export type ConfirmArgs = z.infer<typeof ConfirmArgsSchema>;

export function hasFilingProgressUpdate(args: ConfirmArgs): boolean {
  return Boolean(args.filingProgress && Object.keys(args.filingProgress).length > 0);
}

export function parseRevisionConfirmations(raw: unknown): { ok: true; value: WorkspaceConfirmations | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined };
  const parsed = WorkspaceConfirmationsSchema.safeParse(raw);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
}

const SCOPED_UNREAD_KEY = /^rev:([1-9]\d*)\|/;

function plainUnreadPageKey(page: UnreadPage): string {
  return `${page.document}:${page.page}:${page.reason}`;
}

function unreadPageKey(page: UnreadPage, revision: number): string {
  return `rev:${revision}|${plainUnreadPageKey(page)}`;
}

function unreadPageKeyRevision(key: string): number | null {
  const match = SCOPED_UNREAD_KEY.exec(key);
  if (!match?.[1]) return null;
  const rev = Number(match[1]);
  return Number.isSafeInteger(rev) && rev >= 1 ? rev : null;
}

function stripRevisionPrefix(key: string): string {
  return key.replace(SCOPED_UNREAD_KEY, "");
}

export function validateConfirmableWarningCodes(codes: readonly string[] | undefined): { ok: true } | { ok: false; error: string } {
  for (const code of codes ?? []) {
    const policy = warningReadinessPolicy(code);
    if (!policy) {
      return { ok: false, error: "Unknown warning code cannot be confirmed." };
    }
    if (policy.disposition !== "confirmable") {
      const nextStep = code === "CARRYOVER_REVIEW" ? ` ${CARRYOVER_CONFIRM_STEP}` : "";
      return {
        ok: false,
        error: `Warning code "${code}" is ${policy.disposition} and cannot be confirmed via reviewedWarnings.${nextStep}`,
      };
    }
  }
  return { ok: true };
}

export function applyReviewedWarningEdits(
  input: Record<string, unknown>,
  confirmWarnings: readonly string[] | undefined,
  unconfirmWarnings: readonly string[] | undefined,
  extraExisting: readonly string[] = [],
): { input: Record<string, unknown>; reviewedWarnings: string[] } {
  const fromInput = Array.isArray(input.reviewedWarnings)
    ? input.reviewedWarnings.filter((entry): entry is string => typeof entry === "string")
    : [];
  const unconfirmSet = new Set(unconfirmWarnings ?? []);
  const combined = [...fromInput, ...extraExisting, ...(confirmWarnings ?? [])];
  const nextReviewed = Array.from(new Set(combined)).filter((code) => !unconfirmSet.has(code));
  if (nextReviewed.length === 0) {
    const { reviewedWarnings: _dropped, ...rest } = input;
    return { input: rest, reviewedWarnings: [] };
  }
  return { input: { ...input, reviewedWarnings: nextReviewed }, reviewedWarnings: nextReviewed };
}

export function buildNextConfirmations(
  input: Record<string, unknown>,
  revision: number,
  args: ConfirmArgs,
  existing?: WorkspaceConfirmations,
): { ok: true; confirmations: WorkspaceConfirmations; reviewedWarnings: string[]; changes: unknown[] } | { ok: false; error: string } {
  const inputUnread = Array.isArray(input.unreadPages) ? input.unreadPages : [];
  const inputUnreadKeys = new Set<string>();
  for (const rawPage of inputUnread) {
    const parsed = UnreadPageSchema.safeParse(rawPage);
    if (parsed.success) inputUnreadKeys.add(plainUnreadPageKey(parsed.data));
  }

  const newUnreadKeys: string[] = [];
  const changes: unknown[] = [];
  for (const index of args.resolveUnreadPageIndices ?? []) {
    const parsedPage = UnreadPageSchema.safeParse(inputUnread[index]);
    if (!parsedPage.success) return { ok: false, error: `Unread page index ${index} not found in workspace.` };
    const key = unreadPageKey(parsedPage.data, revision);
    newUnreadKeys.push(key);
    changes.push({ op: "confirm", kind: "unreadPage", page: parsedPage.data });
  }
  for (const page of args.resolveUnreadPages ?? []) {
    if (!inputUnreadKeys.has(plainUnreadPageKey(page))) {
      return { ok: false, error: `Unread page ${page.document}:${page.page} (${page.reason}) not found in workspace.` };
    }
    const key = unreadPageKey(page, revision);
    newUnreadKeys.push(key);
    changes.push({ op: "confirm", kind: "unreadPage", page });
  }

  const inputW2s = Array.isArray(input.w2s) ? input.w2s : [];
  const newOwners: Record<string, "primary" | "spouse"> = {};
  for (const entry of args.confirmW2Owners ?? []) {
    if ((entry.id === undefined) === (entry.index === undefined)) {
      return { ok: false, error: "Each confirmW2Owners entry needs either id or index, not both." };
    }
    const target =
      entry.index !== undefined
        ? inputW2s[entry.index]
        : inputW2s.find((row) => isRecord(row) && typeof row.id === "string" && row.id === entry.id);
    if (!isRecord(target) || typeof target.id !== "string") {
      return { ok: false, error: "Target W-2 not found in workspace." };
    }
    newOwners[target.id] = entry.owner;
    changes.push({ op: "confirm", kind: "w2Owner", id: target.id, owner: entry.owner });
  }

  for (const code of args.reviewedWarnings ?? []) {
    changes.push({ op: "confirm", kind: "reviewedWarning", code });
  }

  const base = existing ?? { resolvedUnreadPages: [], confirmedW2Owners: {} };
  const scopedExisting = base.resolvedUnreadPages.filter((key) => unreadPageKeyRevision(key) !== null);
  const resolvedUnreadPages = [...new Set([...scopedExisting, ...newUnreadKeys])];
  const confirmedW2Owners = { ...base.confirmedW2Owners, ...newOwners };
  const mergedReviewedWarnings = [...new Set([...(base.reviewedWarnings ?? []), ...(args.reviewedWarnings ?? [])])];
  return {
    ok: true,
    confirmations: {
      resolvedUnreadPages,
      confirmedW2Owners,
      ...(mergedReviewedWarnings.length > 0 ? { reviewedWarnings: mergedReviewedWarnings } : {}),
    },
    reviewedWarnings: mergedReviewedWarnings,
    changes,
  };
}

export function applyWorkspaceConfirmations(
  input: Record<string, unknown>,
  confirmations?: WorkspaceConfirmations,
  revision?: number,
): Record<string, unknown> {
  if (!confirmations) return input;
  const hasUnread = confirmations.resolvedUnreadPages.length > 0 && revision !== undefined;
  const hasOwners = Object.keys(confirmations.confirmedW2Owners).length > 0;
  const hasReviewedWarnings = (confirmations.reviewedWarnings?.length ?? 0) > 0;
  if (!hasUnread && !hasOwners && !hasReviewedWarnings) return input;
  const next: Record<string, unknown> = { ...input };
  if (hasUnread && Array.isArray(input.unreadPages)) {
    const resolved = new Set(confirmations.resolvedUnreadPages);
    const remaining = input.unreadPages.filter((page) => {
      const parsed = UnreadPageSchema.safeParse(page);
      return !parsed.success || !resolved.has(unreadPageKey(parsed.data, revision));
    });
    if (remaining.length > 0) next.unreadPages = remaining;
    else delete next.unreadPages;
  }
  if (hasOwners && Array.isArray(input.w2s)) {
    next.w2s = input.w2s.map((row) => {
      if (!isRecord(row) || typeof row.id !== "string") return row;
      if (!Object.hasOwn(confirmations.confirmedW2Owners, row.id)) return row;
      const targetOwner = confirmations.confirmedW2Owners[row.id];
      if (row.owner === targetOwner && row.ownerUncertain !== true) return row;
      return { ...row, owner: targetOwner, ownerUncertain: false };
    });
  }
  if (hasReviewedWarnings) {
    const existing = Array.isArray(input.reviewedWarnings)
      ? input.reviewedWarnings.filter((entry): entry is string => typeof entry === "string")
      : [];
    const merged = [...new Set([...existing, ...(confirmations.reviewedWarnings ?? [])])];
    if (merged.length > 0) next.reviewedWarnings = merged;
  }
  return next;
}

export function mergeConfirmations(
  primary?: WorkspaceConfirmations,
  secondary?: WorkspaceConfirmations,
  secondaryRevision?: number,
): WorkspaceConfirmations | undefined {
  if (!primary && !secondary) return undefined;
  const secondaryUnread =
    secondary?.resolvedUnreadPages.filter((key) =>
      secondaryRevision === undefined ? true : unreadPageKeyRevision(key) === secondaryRevision,
    ) ?? [];
  const resolvedUnreadPages = [...new Set([...(primary?.resolvedUnreadPages ?? []), ...secondaryUnread])];
  const confirmedW2Owners = { ...(secondary?.confirmedW2Owners ?? {}), ...(primary?.confirmedW2Owners ?? {}) };
  const reviewedWarnings = [...new Set([...(primary?.reviewedWarnings ?? []), ...(secondary?.reviewedWarnings ?? [])])];
  if (resolvedUnreadPages.length === 0 && Object.keys(confirmedW2Owners).length === 0 && reviewedWarnings.length === 0) {
    return undefined;
  }
  return { resolvedUnreadPages, confirmedW2Owners, ...(reviewedWarnings.length > 0 ? { reviewedWarnings } : {}) };
}

export function carryForwardConfirmations(
  existing: WorkspaceConfirmations | undefined,
  nextInput: Record<string, unknown>,
): WorkspaceConfirmations | undefined {
  if (!existing) return undefined;
  const w2Ids = new Set(
    (Array.isArray(nextInput.w2s) ? nextInput.w2s : [])
      .filter(
        (row): row is Record<string, unknown> =>
          isRecord(row) && typeof row.id === "string" && row.ownerUncertain !== true && row.owner === existing.confirmedW2Owners[row.id],
      )
      .map((row) => String(row.id)),
  );
  const confirmedW2Owners: Record<string, "primary" | "spouse"> = {};
  for (const [id, owner] of Object.entries(existing.confirmedW2Owners)) {
    if (w2Ids.has(id)) confirmedW2Owners[id] = owner;
  }
  const activeUnread = new Set(
    (Array.isArray(nextInput.unreadPages) ? nextInput.unreadPages : [])
      .map((page) => UnreadPageSchema.safeParse(page))
      .filter((parsed): parsed is { success: true; data: UnreadPage } => parsed.success)
      .map((parsed) => plainUnreadPageKey(parsed.data)),
  );
  const resolvedUnreadPages = existing.resolvedUnreadPages.filter((key) => !activeUnread.has(stripRevisionPrefix(key)));
  const activeReviewed = new Set(
    Array.isArray(nextInput.reviewedWarnings)
      ? nextInput.reviewedWarnings.filter((entry): entry is string => typeof entry === "string")
      : [],
  );
  const reviewedWarnings = (existing.reviewedWarnings ?? []).filter((code) => activeReviewed.has(code));
  if (resolvedUnreadPages.length === 0 && Object.keys(confirmedW2Owners).length === 0 && reviewedWarnings.length === 0) {
    return undefined;
  }
  return { resolvedUnreadPages, confirmedW2Owners, ...(reviewedWarnings.length > 0 ? { reviewedWarnings } : {}) };
}

export function serializeWorkspaceConfirmations(
  confirmations: WorkspaceConfirmations | undefined,
  legacyRevision?: number,
): Record<string, string> {
  if (!confirmations) return {};
  const out: Record<string, string> = {};
  for (const key of confirmations.resolvedUnreadPages) {
    if (legacyRevision === undefined || unreadPageKeyRevision(key) === legacyRevision) {
      out[`unreadPage:${key}`] = "resolved";
    }
  }
  for (const [id, owner] of Object.entries(confirmations.confirmedW2Owners)) {
    out[`w2Owner:${id}`] = owner;
  }
  for (const code of confirmations.reviewedWarnings ?? []) {
    out[`reviewedWarning:${code}`] = "reviewed";
  }
  return out;
}

export function reconcileSidecarConfirmations(
  confirmations: WorkspaceConfirmations | undefined,
  targetRecord: { revision: number; input: Record<string, unknown> },
): { next: WorkspaceConfirmations | undefined; changed: boolean } {
  if (!confirmations) return { next: undefined, changed: false };
  const targetRev = targetRecord.revision;
  const resolvedUnreadPages = confirmations.resolvedUnreadPages.filter((key) => unreadPageKeyRevision(key) === targetRev);
  const w2Ids = new Set(
    (Array.isArray(targetRecord.input.w2s) ? targetRecord.input.w2s : [])
      .filter((row): row is Record<string, unknown> => isRecord(row) && typeof row.id === "string")
      .map((row) => String(row.id)),
  );
  const confirmedW2Owners: Record<string, "primary" | "spouse"> = {};
  for (const [id, owner] of Object.entries(confirmations.confirmedW2Owners)) {
    if (w2Ids.has(id)) confirmedW2Owners[id] = owner;
  }
  const changed =
    resolvedUnreadPages.length !== confirmations.resolvedUnreadPages.length ||
    Object.keys(confirmedW2Owners).length !== Object.keys(confirmations.confirmedW2Owners).length ||
    (confirmations.reviewedWarnings !== undefined && confirmations.reviewedWarnings.length > 0);
  if (!changed) return { next: confirmations, changed: false };
  if (resolvedUnreadPages.length === 0 && Object.keys(confirmedW2Owners).length === 0) {
    return { next: undefined, changed: true };
  }
  return { next: { resolvedUnreadPages, confirmedW2Owners }, changed: true };
}
