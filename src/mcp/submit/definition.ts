import { PAGE_KINDS, RECORD_ARRAY_KEYS } from "../../ai/native-pdf/native-pdf-schema.js";
import { INTENT_SCHEMA_PROPERTY } from "../core/intent.js";
import type { McpToolDefinition } from "../core/protocol.js";
import { SUBMIT_BATCH_SCHEMA } from "./batch-schema.js";

const DOCUMENT_ITEM_PROPERTIES: Record<string, unknown> = {
  pageNumber: { type: "integer" },
  pageKind: { type: "string", enum: [...PAGE_KINDS, "noise"] },
  legibility: { type: "string", enum: ["clear", "degraded", "illegible", "unclear"] },
  uncertainFields: { type: "array" },
  sourcePath: { type: "string" },
  documentId: { type: "string" },
  taxYear: { type: "integer" },
  formType: { type: "string" },
  record: { type: "object" },
  kind: { type: "string" },
  records: { type: "array" },
  priorYearForm1040: { type: "object" },
  ...Object.fromEntries(RECORD_ARRAY_KEYS.map((key) => [key, { type: "array" }])),
  form3921s: {
    type: "array",
    description: "ISO AMT: corporation, exercisePricePerShareMicros, fmvPerShareAtExerciseMicros ($1=1000000), sharesTransferred (count)",
  },
};

const OWNER_NAMES_SCHEMA = {
  oneOf: [
    { type: "string", maxLength: 8192 },
    { type: "array", items: { type: "string" } },
  ],
};

export const LOCAL_SUBMIT_EXTRACTION_TOOL: McpToolDefinition = {
  name: "taxharness_submit_extraction",
  title: "Submit extraction",
  description: "Validate/dedupe/merge pages or batch",
  inputSchema: {
    type: "object",
    properties: {
      batch: SUBMIT_BATCH_SCHEMA,
      draft: { type: "object" },
      workspace: { type: "string" },
      expectedRevision: { type: "integer" },
      includeInput: { type: "boolean" },
      documents: { type: "array", items: { type: "object", properties: DOCUMENT_ITEM_PROPERTIES } },
      taxYear: { type: "integer" },
      filingStatus: { type: "string", enum: ["single", "mfj", "hoh", "mfs"] },
      state: { type: "string" },
      primaryNames: OWNER_NAMES_SCHEMA,
      spouseNames: OWNER_NAMES_SCHEMA,
      intent: INTENT_SCHEMA_PROPERTY,
    },
    oneOf: [
      { required: ["documents"], not: { required: ["batch"] } },
      { required: ["batch"], properties: { batch: {}, includeInput: {}, intent: {} }, additionalProperties: false },
    ],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      draft: { type: "object" },
      workspace: { type: "string" },
      revision: { type: "integer" },
      appliedCount: { type: "integer" },
      deduplicatedCount: { type: "integer" },
      needs_review: { type: "array" },
      warnings: { type: "array" },
      documents: { type: "array" },
    },
    additionalProperties: true,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
};

export const COUNTED_SUBMIT_KEYS = [
  "w2s",
  "form1099Ints",
  "form1099Divs",
  "form1099Rs",
  "form1099Necs",
  "form1099Miscs",
  "form1099Gs",
  "form1099Ks",
  "formW2Gs",
  "form1098Es",
  "form1099Qs",
  "form1099SAs",
  "ssa1099s",
] as const;
