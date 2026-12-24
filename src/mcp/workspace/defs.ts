import { filingStages } from "../../pipeline/filing-progress.js";
import { RoundingModeSchema, TAX_YEARS } from "../../tax/core/schemas.js";
import { INTENT_SCHEMA_PROPERTY } from "../core/intent.js";
import type { McpToolDefinition } from "../core/protocol.js";
import { amendmentSchema } from "../packet/amend.js";
import { HUB_TOOL_NAMES, HUB_TOOLS } from "./hub.js";

export const WORKSPACE_PROPERTY = { type: "string" };
const MUTATING = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const OPERATION_SCHEMA = {
  type: "object",
  properties: {
    op: {
      type: "string",
      enum: ["set", "add", "update", "remove", "merge"],
      description:
        "set/merge: field+value; add: collection+record (or value if primitive); update: collection+id|index+changes (or value); remove: collection+id|index",
    },
    field: { type: "string", description: "Top-level non-collection key; no dots (set/merge)" },
    value: { description: "set/merge value (null clears); scalar for primitive add/update" },
    collection: { type: "string", description: "Array collection e.g. w2s, capitalLots, scheduleCBusinesses (add/update/remove)" },
    id: { type: "string", description: "Record id (update/remove)" },
    index: { type: "integer", minimum: 0, description: "0-based index (update/remove)" },
    record: { description: "New item object (add)" },
    changes: { description: "Partial object merge; null deletes key (update)" },
  },
  required: ["op"],
};

export const WORKSPACE_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "taxharness_workspace_open",
    description: "Open a workspace or create with one source: input, inputPath, taxYear, rollForwardFrom or rollForwardFromPacket.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: WORKSPACE_PROPERTY,
        rollForwardFrom: { type: "string" },
        rollForwardFromPacket: { type: "object", description: "Prior packet; carryovers" },
        input: { type: "object" },
        inputPath: { type: "string" },
        taxYear: { type: "integer", enum: [...TAX_YEARS] },
        filingStatus: { type: "string", enum: ["single", "mfj", "hoh", "mfs"] },
        state: { type: "string" },
        roundingMode: { type: "string", enum: [...RoundingModeSchema.options] },
        partYearStates: { type: "array", items: { type: "object", required: ["state", "residency"] }, minItems: 1 },
        repairSidecar: { type: "boolean" },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["workspace"],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  {
    name: "taxharness_workspace_patch",
    description:
      "Apply operations atomically and return recalculated totals. Use set/merge (field, value) for non-collection fields, add (collection, record) for object collections, update (collection, id|index, changes), remove (collection, id|index), and expectedRevision to reject stale edits.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: WORKSPACE_PROPERTY,
        operations: { type: "array", items: OPERATION_SCHEMA, minItems: 1, maxItems: 500 },
        expectedRevision: { type: "integer" },
        includeHistory: { type: "boolean" },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["workspace", "operations"],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  {
    name: "taxharness_workspace_undo",
    description: "Undo revisions. Use expectedRevision to reject stale edits.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: WORKSPACE_PROPERTY,
        steps: { type: "integer", minimum: 1, maximum: 100, default: 1 },
        expectedRevision: { type: "integer" },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["workspace"],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  {
    name: "taxharness_workspace_redo",
    description: "Redo revisions. Use expectedRevision to reject stale edits.",
    inputSchema: {
      type: "object",
      properties: {
        workspace: WORKSPACE_PROPERTY,
        steps: { type: "integer", minimum: 1, maximum: 100, default: 1 },
        expectedRevision: { type: "integer" },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["workspace"],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  {
    name: "taxharness_workspace_status",
    description: "Status/readiness/totals",
    inputSchema: {
      type: "object",
      properties: {
        workspace: WORKSPACE_PROPERTY,
        includeInput: { type: "boolean" },
        includeFields: { type: "boolean" },
        includeHistory: { type: "boolean" },
        historyLimit: { type: "integer", minimum: 1, maximum: 500, default: 20 },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["workspace"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "taxharness_workspace_export_snapshot",
    description: "Write .taxharness.json",
    inputSchema: {
      type: "object",
      properties: {
        workspace: WORKSPACE_PROPERTY,
        outputPath: { type: "string" },
        outputDir: { type: "string" },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["workspace"],
      oneOf: [{ required: ["outputPath"] }, { required: ["outputDir"] }],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  {
    name: "taxharness_workspace_export_carryforward",
    description: "Carryforward JSON",
    inputSchema: {
      type: "object",
      properties: {
        workspace: WORKSPACE_PROPERTY,
        outputPath: { type: "string" },
        outputDir: { type: "string" },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["workspace"],
      oneOf: [{ required: ["outputPath"] }, { required: ["outputDir"] }],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  {
    name: "taxharness_workspace_confirm",
    description: "Confirm pages/W-2s/warnings/filing",
    inputSchema: {
      type: "object",
      properties: {
        workspace: WORKSPACE_PROPERTY,
        expectedRevision: { type: "integer" },
        resolveUnreadPageIndices: { type: "array", items: { type: "integer" } },
        resolveUnreadPages: { type: "array", items: { type: "object" } },
        confirmW2Owners: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              index: { type: "integer", minimum: 0, maximum: 25_000 },
              owner: { type: "string", enum: ["primary", "spouse"] },
            },
            required: ["owner"],
            oneOf: [{ required: ["id"] }, { required: ["index"] }],
            additionalProperties: false,
          },
        },
        confirmWarnings: {
          type: "array",
          items: { type: "string" },
          description: "Active codes with confirmable: true; EXTRACTION_NEEDS_REVIEW clears needs_review after checking sources",
        },
        unconfirmWarnings: { type: "array", items: { type: "string" } },
        reviewedWarnings: { type: "array", items: { type: "string" } },
        confirmCarryoverLedger: {
          type: "object",
          properties: { sourceYear: { type: "integer" }, entryCount: { type: "integer", minimum: 0 } },
          required: ["sourceYear", "entryCount"],
          additionalProperties: false,
        },
        filingProgress: {
          type: "object",
          description: "Keys: federal or state code",
          additionalProperties: { type: "string", enum: [...filingStages] },
        },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["workspace"],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  {
    name: "taxharness_roll_forward",
    description: "Seed next-year",
    inputSchema: {
      type: "object",
      properties: { workspace: WORKSPACE_PROPERTY, rollForwardFrom: { type: "string" }, intent: INTENT_SCHEMA_PROPERTY },
      required: ["workspace", "rollForwardFrom"],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  { name: "taxharness_amend_return", description: "1040-X vs filed", inputSchema: amendmentSchema, annotations: MUTATING },
  ...HUB_TOOLS,
];

export const WORKSPACE_TOOL_NAMES: ReadonlySet<string> = new Set([...WORKSPACE_TOOLS.map((tool) => tool.name), ...HUB_TOOL_NAMES]);
