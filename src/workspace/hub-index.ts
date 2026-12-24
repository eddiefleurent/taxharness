import { join } from "node:path";
import { z } from "zod";
import { readJson, type StoreResult } from "./fs-safe.js";
import { WORKSPACE_ID_PATTERN } from "./store.js";

export const HUB_INDEX_FILE = "hub-index.json";
const HUB_INDEX_KIND = "taxharness-hub-index";
const HUB_INDEX_SCHEMA_VERSION = 1;
export const HUB_STATUSES = ["draft", "ready", "filed", "amended"] as const;
const HUB_MIN_TAX_YEAR = 2000;
const HUB_MAX_TAX_YEAR = 2100;

const IdSchema = z.string().regex(WORKSPACE_ID_PATTERN);
export const LabelSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => ![...value].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f), "control characters are not allowed");
const TimestampSchema = z.string().min(1).max(40);

const HubStatusSchema = z.enum(HUB_STATUSES);
const HubTaxYearSchema = z.number().int().min(HUB_MIN_TAX_YEAR).max(HUB_MAX_TAX_YEAR);

const HouseholdSchema = z
  .object({ id: IdSchema, label: LabelSchema, createdAt: TimestampSchema, archivedAt: TimestampSchema.optional() })
  .strict();

const ReturnSchema = z
  .object({
    workspaceId: IdSchema,
    householdId: IdSchema,
    taxYear: HubTaxYearSchema,
    label: LabelSchema,
    status: HubStatusSchema,
    rolledForwardFrom: IdSchema.optional(),
    amendedFrom: IdSchema.optional(),
    rolloverBasis: z
      .object({ parentHead: z.number().int().min(1), digest: z.string().regex(/^[0-9a-f]{64}$/) })
      .strict()
      .optional(),
    archivedAt: TimestampSchema.optional(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    revision: z.number().int().min(1),
  })
  .strict();

const IndexSchema = z
  .object({
    schemaVersion: z.literal(HUB_INDEX_SCHEMA_VERSION),
    kind: z.literal(HUB_INDEX_KIND),
    revision: z.number().int().min(0),
    households: z.array(HouseholdSchema).max(10_000),
    returns: z.array(ReturnSchema).max(10_000),
  })
  .strict();

export type HubStatus = z.infer<typeof HubStatusSchema>;
export type HubHousehold = z.infer<typeof HouseholdSchema>;
export type HubReturn = z.infer<typeof ReturnSchema>;
export type HubIndex = z.infer<typeof IndexSchema>;

function emptyHubIndex(): HubIndex {
  return { schemaVersion: HUB_INDEX_SCHEMA_VERSION, kind: HUB_INDEX_KIND, revision: 0, households: [], returns: [] };
}

function hubIndexProblems(index: HubIndex): string[] {
  const problems: string[] = [];
  const households = new Set<string>();
  for (const household of index.households) {
    if (households.has(household.id)) problems.push("duplicate household id");
    households.add(household.id);
  }
  const returns = new Map<string, HubReturn>();
  for (const entry of index.returns) {
    if (returns.has(entry.workspaceId) || households.has(entry.workspaceId)) problems.push("duplicate return id");
    returns.set(entry.workspaceId, entry);
    if (!households.has(entry.householdId)) problems.push("return points at an unknown household");
  }
  for (const entry of index.returns) {
    for (const pointer of [entry.rolledForwardFrom, entry.amendedFrom]) {
      if (pointer === undefined) continue;
      const parent = returns.get(pointer);
      if (!parent || parent.workspaceId === entry.workspaceId) problems.push("lineage points at an unknown return");
      else if (parent.householdId !== entry.householdId) problems.push("lineage crosses households");
    }
    if (entry.rolledForwardFrom !== undefined && returns.get(entry.rolledForwardFrom)?.taxYear !== entry.taxYear - 1) {
      problems.push("roll-forward parent is not the prior tax year");
    }
    if (entry.rolloverBasis !== undefined && entry.rolledForwardFrom === undefined) problems.push("rollover basis without a parent");
    if (entry.amendedFrom !== undefined && returns.get(entry.amendedFrom)?.taxYear !== entry.taxYear) {
      problems.push("amendment parent is not the same tax year");
    }
  }
  return problems;
}

export function parseHubReturn(raw: unknown): HubReturn | null {
  const parsed = ReturnSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export function validHubIndex(index: HubIndex): StoreResult<HubIndex> {
  const parsed = IndexSchema.safeParse(index);
  if (!parsed.success) return { ok: false, error: "Hub change rejected: invalid id, label, tax year or timestamp." };
  const problems = hubIndexProblems(parsed.data);
  if (problems.length > 0) return { ok: false, error: `Hub change rejected: ${problems[0]}.` };
  return { ok: true, value: parsed.data };
}

export function readHubIndex(root: string): StoreResult<HubIndex> {
  const read = readJson(join(root, HUB_INDEX_FILE), "hub index");
  if (!read.ok) {
    if (read.error.endsWith("file not found.")) return { ok: true, value: emptyHubIndex() };
    return { ok: false, error: "Invalid hub index: unreadable or corrupted file." };
  }
  const parsed = IndexSchema.safeParse(read.value);
  if (!parsed.success || hubIndexProblems(parsed.data).length > 0) {
    return { ok: false, error: "Invalid hub index: corrupted file." };
  }
  return { ok: true, value: parsed.data };
}
