import { HUB_STATUSES } from "../../workspace/hub-index.js";
import { INTENT_SCHEMA_PROPERTY } from "../core/intent.js";
import type { McpToolDefinition } from "../core/protocol.js";
import { WORKPAPER_VERIFY_TOOL } from "../core/workpaper-tool.js";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const MUTATING = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const WORKSPACE = { type: "string" };
const INT = { type: "integer" };
const BOOL = { type: "boolean" };
const STATUS = { type: "string", enum: [...HUB_STATUSES] };

export const MANAGE_ACTIONS = [
  "create_household",
  "rename_household",
  "create_return",
  "update_return",
  "delete_return",
  "roll_forward",
  "create_amendment",
  "read_checkoffs",
  "update_checkoffs",
] as const;

export const HUB_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "taxharness_hub_list",
    description: "List hub households and returns",
    inputSchema: { type: "object", properties: { archived: BOOL, intent: INTENT_SCHEMA_PROPERTY }, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: "taxharness_hub_manage",
    description: "create_return(householdId|label,taxYear,label) roll_forward(workspace,label?) create_amendment(workspace)",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: [...MANAGE_ACTIONS] },
        householdId: WORKSPACE,
        householdLabel: WORKSPACE,
        workspace: WORKSPACE,
        taxYear: INT,
        label: WORKSPACE,
        status: STATUS,
        archived: BOOL,
        expectedRevision: INT,
        input: { type: "object" },
        checkoffs: { type: "object" },
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["action"],
      additionalProperties: false,
    },
    annotations: { ...MUTATING, destructiveHint: true },
  },
  {
    name: "taxharness_hub_archive",
    description: "Archive return",
    inputSchema: {
      type: "object",
      properties: { workspace: WORKSPACE, expectedRevision: INT, archived: { ...BOOL, default: true }, intent: INTENT_SCHEMA_PROPERTY },
      required: ["workspace", "expectedRevision"],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
  {
    name: "taxharness_hub_lineage",
    description: "Return timeline, stale data, diff",
    inputSchema: {
      type: "object",
      properties: { workspace: WORKSPACE, against: WORKSPACE, intent: INTENT_SCHEMA_PROPERTY },
      required: ["workspace"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "taxharness_workspace_export_workpaper",
    description: "Export workpaper ZIP",
    inputSchema: {
      type: "object",
      properties: {
        workspace: WORKSPACE,
        mode: { type: "string", enum: ["full", "redacted"] },
        includeFilingPacket: BOOL,
        outputPath: WORKSPACE,
        outputDir: WORKSPACE,
        intent: INTENT_SCHEMA_PROPERTY,
      },
      required: ["workspace", "mode"],
      oneOf: [{ required: ["outputPath"] }, { required: ["outputDir"] }],
      additionalProperties: false,
    },
    annotations: MUTATING,
  },
];

export const LOCAL_WORKPAPER_VERIFY_TOOL: McpToolDefinition = {
  ...WORKPAPER_VERIFY_TOOL,
  inputSchema: {
    type: "object",
    properties: { bundlePath: WORKSPACE, bundleBase64: WORKSPACE, intent: INTENT_SCHEMA_PROPERTY },
    oneOf: [{ required: ["bundlePath"] }, { required: ["bundleBase64"] }],
    additionalProperties: false,
  },
};

export const HUB_TOOL_NAMES: ReadonlySet<string> = new Set([...HUB_TOOLS, LOCAL_WORKPAPER_VERIFY_TOOL].map((tool) => tool.name));
