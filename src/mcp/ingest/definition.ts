import { TAX_YEARS } from "../../tax/core/schemas.js";
import { INTENT_SCHEMA_PROPERTY } from "../core/intent.js";
import type { McpToolDefinition } from "../core/protocol.js";
import { PDF_PAGES_SCHEMA } from "./pages.js";

export const LOCAL_INGEST_TOOL: McpToolDefinition = {
  name: "taxharness_ingest_files",
  title: "Ingest local files",
  description: "Ingest local files/pdfPages/dryRun. Network calls (OpenRouter) occur ONLY when useByokAi: true.",
  inputSchema: {
    type: "object",
    properties: {
      pdfPages: PDF_PAGES_SCHEMA,
      paths: { type: "array", items: { type: "string" } },
      directories: { type: "array", items: { type: "string" } },
      recursive: { type: "boolean", default: true },
      taxYear: { type: "integer", enum: [...TAX_YEARS] },
      txfReferenceProfile: { type: "string", enum: ["v042", "alternate-brokerage"] },
      filingStatus: { type: "string", enum: ["single", "mfj", "hoh", "mfs"] },
      state: { type: "string" },
      primaryNames: {
        oneOf: [
          { type: "string", maxLength: 8192 },
          { type: "array", items: { type: "string" } },
        ],
      },
      spouseNames: {
        oneOf: [
          { type: "string", maxLength: 8192 },
          { type: "array", items: { type: "string" } },
        ],
      },
      baseInputPath: { type: "string" },
      workspace: { type: "string" },
      expectedRevision: { type: "integer" },
      outputPath: { type: "string" },
      includeInput: { type: "boolean" },
      dryRun: { type: "boolean", default: false },
      useByokAi: { type: "boolean", default: false },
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
      totalCostUsd: { type: "number" },
      pagesNeedingReview: { type: "integer" },
      outputPath: { type: "string" },
      workspace: { type: "string" },
      revision: { type: "integer" },
      input: { type: "object" },
    },
    additionalProperties: true,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};
