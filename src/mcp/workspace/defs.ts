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
      description: "set/merge:field+value;add:collection+record;update:collection+id|index+changes;remove:collection+id|index",
    },
    field: { type: "string", description: "No dots" },
    value: { description: "null clears" },
    collection: {
      type: "string",
      description:
        "Array; 1099-INT: box1InterestCents, box3UsTreasuryInterestCents, box4FedWithheldCents, box6ForeignTaxPaidCents, box8TaxExemptInterestCents, box17StateWithholdingCents",
    },
    id: { type: "string", description: "Id" },
    index: { type: "integer", minimum: 0, description: "0-based" },
    record: { description: "Item" },
    changes: { description: "Merge; null deletes" },
  },
  required: ["op"],
};

export const WORKSPACE_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "taxharness_workspace_open",
    description: "input|inputPath|taxYear+filingStatus+state(or partYearStates)|rollForwardFrom|rollForwardFromPacket",
    inputSchema: {
      type: "object",
      properties: {
        workspace: WORKSPACE_PROPERTY,
        rollForwardFrom: { type: "string" },
        rollForwardFromPacket: { type: "object" },
        input: { type: "object" },
        inputPath: { type: "string" },
        taxYear: { type: "integer", enum: [...TAX_YEARS], description: "Blank return needs filingStatus and state or partYearStates" },
        filingStatus: { type: "string", enum: ["single", "mfj", "hoh", "mfs"] },
        state: {
          type: "string",
          description: 'Blank taxYear opens only (not input); required unless partYearStates; use "none" for no state',
        },
        roundingMode: {
          type: "string",
          enum: [...RoundingModeSchema.options],
          description: "Blank taxYear default wholeDollar; roll-forward keeps workspace rounding; prior packet defaults cents",
        },
        partYearStates: {
          type: "array",
          description: "Replaces state; optional residentDays/stateSourceIncomeCents",
          items: {
            type: "object",
            properties: { state: { type: "string" }, residency: { type: "string", enum: ["full_year", "part_year", "nonresident"] } },
            required: ["state", "residency"],
          },
          minItems: 1,
        },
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
    description: "Atomic (record/changes) add/update/remove by id",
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
    description: "Undo",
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
    description: "Redo",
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
    description: "Status, readiness, totals",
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
    description: "Save .taxharness.json",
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
    description: "Confirm pages/W-2s/warnings",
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
          description: "Confirmable codes; EXTRACTION_NEEDS_REVIEW clears after review",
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
          description: "federal or state code",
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
    description: "New target FROM source",
    inputSchema: {
      type: "object",
      properties: {
        workspace: {
          type: "string",
          description:
            "Target workspace to create for the new tax year: a new standalone workspace id, or a new hub return label when the source is in the Returns Hub. Pass only one target name.",
        },
        targetWorkspace: {
          type: "string",
          description:
            "Alias for workspace: the target workspace to create for the new tax year. Pass only one target name; do not pass both workspace and targetWorkspace.",
        },
        rollForwardFrom: {
          type: "string",
          description: "Existing source workspace id to roll forward FROM, usually the prior-year return. Pass only one source name.",
        },
        sourceWorkspace: {
          type: "string",
          description:
            "Alias for rollForwardFrom: the existing source workspace id to roll forward FROM. Pass only one source name; do not pass both rollForwardFrom and sourceWorkspace.",
        },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      allOf: [
        { oneOf: [{ required: ["workspace"] }, { required: ["targetWorkspace"] }] },
        { oneOf: [{ required: ["rollForwardFrom"] }, { required: ["sourceWorkspace"] }] },
      ],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  { name: "taxharness_amend_return", description: "Amend (1040-X)", inputSchema: amendmentSchema, annotations: MUTATING },
  ...HUB_TOOLS,
];

export const WORKSPACE_TOOL_NAMES: ReadonlySet<string> = new Set([...WORKSPACE_TOOLS.map((tool) => tool.name), ...HUB_TOOL_NAMES]);
