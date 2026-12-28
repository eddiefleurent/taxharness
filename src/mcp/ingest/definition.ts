import { INTENT_SCHEMA_PROPERTY } from "../core/intent.js";
import type { McpToolDefinition } from "../core/protocol.js";
import { PDF_PAGES_SCHEMA } from "./pages.js";

const OWNER_NAMES_SCHEMA = { type: ["string", "array"] };

export const LOCAL_INGEST_TOOL: McpToolDefinition = {
  name: "taxharness_ingest_files",
  title: "Ingest local files",
  description: "Local imports, dryRun and pdfPages (triage/read/render).",
  inputSchema: {
    type: "object",
    properties: {
      pdfPages: PDF_PAGES_SCHEMA,
      paths: { type: "array", items: { type: "string" } },
      directories: { type: "array", items: { type: "string" } },
      recursive: { type: "boolean", default: true },
      taxYear: { type: "integer" },
      txfReferenceProfile: { type: "string", enum: ["v042", "alternate-brokerage"] },
      filingStatus: { type: "string", enum: ["single", "mfj", "hoh", "mfs"] },
      state: { type: "string" },
      primaryNames: OWNER_NAMES_SCHEMA,
      spouseNames: OWNER_NAMES_SCHEMA,
      baseInputPath: { type: "string" },
      workspace: { type: "string" },
      expectedRevision: { type: "integer" },
      outputPath: { type: "string" },
      includeInput: { type: "boolean" },
      dryRun: { type: "boolean", default: false },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      taxYear: { type: "integer" },
      filingStatus: { type: "string" },
      counts: { type: "object" },
      parsedCounts: { type: "object" },
      duplicatesDropped: { type: "integer" },
      warnings: { type: "array" },
      files: { type: "array" },
      outputPath: { type: "string" },
      workspace: { type: "string" },
      revision: { type: "integer" },
      input: { type: "object" },
    },
    additionalProperties: true,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};
