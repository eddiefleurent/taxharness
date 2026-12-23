import { join } from "node:path";
import { z } from "zod";
import { sumSafeCents } from "../tax/core/money.js";
import { readJson, type StoreResult, writeAtomicExclusive } from "./fs-safe.js";
import { createHubReturn, HubNotFoundError, HubRuleError, hubWorkspaceRef, readHubIndexAt, readHubReturnInput } from "./hub.js";
import type { HubReturn } from "./hub-index.js";
import { ROLLOVER_CATEGORIES, type RolloverPreview, type RolloverRow, rolloverDigest, rolloverPreview } from "./rollover-preview.js";

const ROLLOVER_BASIS_FILE = "rollover-basis.json";

const RowSchema = z
  .object({
    category: z.enum(ROLLOVER_CATEGORIES),
    kind: z.string().min(1).max(64),
    amountCents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    originYear: z.number().int().min(1980).max(2100).optional(),
    source: z.string().min(1).max(200).optional(),
    owner: z.string().min(1).max(16).optional(),
  })
  .strict();
const BasisFileSchema = z.object({ digest: z.string().regex(/^[0-9a-f]{64}$/), rows: z.array(RowSchema).max(20_000) }).strict();

interface TimelineReturn {
  workspaceId: string;
  label: string;
  status: HubReturn["status"];
  archived: boolean;
  rolledForwardFrom?: string;
  amendedFrom?: string;
  effective: boolean;
}
interface HouseholdTimeline {
  householdId: string;
  years: { taxYear: number; returns: TimelineReturn[] }[];
  missingYears: number[];
}

export function householdTimeline(root: string, householdId: string): HouseholdTimeline {
  const index = readHubIndexAt(root);
  if (!index.households.some((household) => household.id === householdId)) throw new HubNotFoundError("Household not found.");
  const returns = index.returns.filter((entry) => entry.householdId === householdId);
  const superseded = new Set(returns.filter((entry) => entry.archivedAt === undefined).flatMap((entry) => entry.amendedFrom ?? []));
  const years = [...new Set(returns.map((entry) => entry.taxYear))].sort((a, b) => a - b);
  const timeline = years.map((taxYear) => {
    const inYear = returns
      .filter((entry) => entry.taxYear === taxYear)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.workspaceId.localeCompare(b.workspaceId));
    const live = inYear.filter((entry) => entry.archivedAt === undefined && !superseded.has(entry.workspaceId));
    const effectiveId = live.at(-1)?.workspaceId;
    return {
      taxYear,
      returns: inYear.map((entry) => {
        const view: TimelineReturn = {
          workspaceId: entry.workspaceId,
          label: entry.label,
          status: entry.status,
          archived: entry.archivedAt !== undefined,
          effective: entry.workspaceId === effectiveId,
        };
        if (entry.rolledForwardFrom !== undefined) view.rolledForwardFrom = entry.rolledForwardFrom;
        if (entry.amendedFrom !== undefined) view.amendedFrom = entry.amendedFrom;
        return view;
      }),
    };
  });
  const missingYears: number[] = [];
  for (let year = (years[0] ?? 0) + 1; year < (years.at(-1) ?? 0); year += 1) if (!years.includes(year)) missingYears.push(year);
  return { householdId, years: timeline, missingYears };
}

export function rollForwardHubReturn(
  root: string,
  parentId: string,
  options: { label?: string; now: string },
): { entry: HubReturn; preview: RolloverPreview } {
  const parent = readHubReturnInput(root, parentId);
  if (!parent.ok) throw new HubNotFoundError(parent.error);
  if (parent.value.sidecarError) throw new HubRuleError(parent.value.sidecarError);
  const preview = rolloverPreview(parent.value.input);
  if (!preview.ok) throw new HubRuleError(preview.error);
  if (preview.value.sourceYear !== parent.value.entry.taxYear)
    throw new HubRuleError("The return's tax year does not match its hub entry.");
  const taxYear = parent.value.entry.taxYear + 1;
  const basis = `${JSON.stringify({ digest: preview.value.digest, rows: preview.value.rows })}\n`;
  const entry = createHubReturn(root, {
    householdId: parent.value.entry.householdId,
    taxYear,
    label: options.label ?? String(taxYear),
    input: JSON.parse(JSON.stringify(preview.value.seed)),
    rolledForwardFrom: parentId,
    rolloverBasis: { parentHead: parent.value.head, digest: preview.value.digest },
    beforePublish: (target) => writeAtomicExclusive(join(target.dir, ROLLOVER_BASIS_FILE), basis),
    now: options.now,
  });
  return { entry, preview: preview.value };
}

interface CarryoverDelta {
  category: RolloverRow["category"];
  kind: string;
  owner?: string;
  source?: string;
  originYear?: number;
  recordedCents: number;
  currentCents: number;
  deltaCents: number;
}
type LineageStatus =
  | { kind: "root" }
  | { kind: "amendment"; parentId: string }
  | {
      kind: "rolled_forward";
      parentId: string;
      parentHeadChanged: boolean;
      stale: boolean;
      reason?: "parent_missing" | "parent_unrollable" | "basis_missing";
      deltas: CarryoverDelta[];
    };

function rowKey(row: RolloverRow): string {
  return JSON.stringify([row.category, row.kind, row.owner ?? null, row.source ?? null, row.originYear ?? null]);
}

function aggregate(rows: readonly RolloverRow[]): Map<string, { row: RolloverRow; cents: number }> {
  const totals = new Map<string, { row: RolloverRow; cents: number }>();
  for (const row of rows) {
    const key = rowKey(row);
    const current = totals.get(key);
    totals.set(key, { row, cents: sumSafeCents([current?.cents ?? 0, row.amountCents]) });
  }
  return totals;
}

export function carryoverDeltas(recorded: readonly RolloverRow[], current: readonly RolloverRow[]): CarryoverDelta[] {
  const before = aggregate(recorded);
  const after = aggregate(current);
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort();
  const deltas: CarryoverDelta[] = [];
  for (const key of keys) {
    const recordedCents = before.get(key)?.cents ?? 0;
    const currentCents = after.get(key)?.cents ?? 0;
    if (recordedCents === currentCents) continue;
    const { row } = after.get(key) ?? before.get(key) ?? { row: undefined };
    if (!row) continue;
    const delta: CarryoverDelta = {
      category: row.category,
      kind: row.kind,
      recordedCents,
      currentCents,
      deltaCents: sumSafeCents([currentCents, -recordedCents]),
    };
    if (row.owner !== undefined) delta.owner = row.owner;
    if (row.source !== undefined) delta.source = row.source;
    if (row.originYear !== undefined) delta.originYear = row.originYear;
    deltas.push(delta);
  }
  return deltas;
}

function readBasisRows(root: string, id: string): StoreResult<RolloverRow[]> {
  const read = readJson(join(hubWorkspaceRef(root, id).dir, ROLLOVER_BASIS_FILE), "rollover basis");
  if (!read.ok) return read;
  const parsed = BasisFileSchema.safeParse(read.value);
  if (!parsed.success || rolloverDigest(parsed.data.rows) !== parsed.data.digest) return { ok: false, error: "Invalid rollover basis." };
  return { ok: true, value: parsed.data.rows };
}

export function lineageStatus(root: string, id: string): LineageStatus {
  const entry = readHubIndexAt(root).returns.find((candidate) => candidate.workspaceId === id);
  if (!entry) throw new HubNotFoundError("Return not found.");
  if (entry.amendedFrom !== undefined) return { kind: "amendment", parentId: entry.amendedFrom };
  const parentId = entry.rolledForwardFrom;
  if (parentId === undefined) return { kind: "root" };
  const parent = readHubReturnInput(root, parentId);
  if (!parent.ok) return { kind: "rolled_forward", parentId, parentHeadChanged: true, stale: true, reason: "parent_missing", deltas: [] };
  const parentHeadChanged = parent.value.head !== entry.rolloverBasis?.parentHead;
  const current = rolloverPreview(parent.value.input);
  if (!current.ok) return { kind: "rolled_forward", parentId, parentHeadChanged, stale: true, reason: "parent_unrollable", deltas: [] };
  const recorded = readBasisRows(root, id);
  if (!recorded.ok || entry.rolloverBasis === undefined) {
    return { kind: "rolled_forward", parentId, parentHeadChanged, stale: true, reason: "basis_missing", deltas: [] };
  }
  const stale = current.value.digest !== entry.rolloverBasis.digest;
  return { kind: "rolled_forward", parentId, parentHeadChanged, stale, deltas: carryoverDeltas(recorded.value, current.value.rows) };
}
