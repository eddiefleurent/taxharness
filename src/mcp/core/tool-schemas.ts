import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import type { McpToolAnnotations } from "./protocol.js";

export const READ_ONLY_ANNOTATIONS: McpToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const SCHEMA_URI = "taxharness://schema/tax-return-input";

const ARRAY_SCHEMA = { type: "array" };

const TAX_INPUT_PROPERTIES = {
  taxYear: { type: "integer" },
  filingStatus: { type: "string" },
  state: { type: "string", description: "Ignored if partYearStates set" },
  partYearStates: { type: "array", description: "Replaces state" },
  roundingMode: { type: "string", enum: ["cents", "wholeDollar"] },
  w2s: ARRAY_SCHEMA,
  federalDependentCredits: { type: "object" },
};

const CALCULATE_INPUT_PROPERTIES = {
  ...TAX_INPUT_PROPERTIES,
  form1099Ints: ARRAY_SCHEMA,
  form1099Divs: ARRAY_SCHEMA,
  capitalLots: ARRAY_SCHEMA,
  scheduleCNetProfitCents: { type: "integer" },
};

export const COMPACT_TAX_INPUT_PROPERTY = { type: "object", additionalProperties: true };

export const TAX_INPUT_OBJECT_SCHEMA = {
  type: "object",
  properties: { input: { type: "object", properties: TAX_INPUT_PROPERTIES, additionalProperties: true }, intent: INTENT_SCHEMA_PROPERTY },
  required: ["input"],
  additionalProperties: false,
};

export const CALCULATE_INPUT_OBJECT_SCHEMA = {
  ...TAX_INPUT_OBJECT_SCHEMA,
  properties: {
    input: { type: "object", properties: CALCULATE_INPUT_PROPERTIES, additionalProperties: true },
    intent: INTENT_SCHEMA_PROPERTY,
  },
};

export const COMPACT_TAX_INPUT_OBJECT_SCHEMA = {
  type: "object",
  properties: { input: COMPACT_TAX_INPUT_PROPERTY, intent: INTENT_SCHEMA_PROPERTY },
  required: ["input"],
  additionalProperties: false,
};

export const DETAIL_SCHEMA_PROPERTY = { type: "string", enum: ["compact", "full"], default: "compact" };

export const RECEIPTS_INPUT_SCHEMA = {
  type: "object",
  properties: {
    input: COMPACT_TAX_INPUT_PROPERTY,
    intent: INTENT_SCHEMA_PROPERTY,
    lines: { type: "array", items: { type: "string" } },
    includeAll: { type: "boolean" },
    detail: DETAIL_SCHEMA_PROPERTY,
    verbose: { type: "boolean" },
  },
  required: ["input"],
  additionalProperties: false,
};

const READINESS_OUTPUT_PROPERTIES = {
  filingReadiness: { type: "string", enum: ["ready", "draft"] },
  blockingReasons: ARRAY_SCHEMA,
  manualSteps: ARRAY_SCHEMA,
};

export const CALCULATION_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    taxYear: { type: "integer" },
    filingStatus: { type: "string" },
    roundingMode: { type: "string" },
    summaryUsd: {
      type: "object",
      properties: {
        totalIncome: { type: "string" },
        agi: { type: "string" },
        taxableIncome: { type: "string" },
        federalTax: { type: "string" },
        federalWithholding: { type: "string" },
        federalRefund: { type: "string" },
        federalBalanceDue: { type: "string" },
        states: ARRAY_SCHEMA,
      },
      additionalProperties: false,
    },
    federal: {
      type: "object",
      properties: { deductionUsed: { type: "string", enum: ["standard", "itemized"] }, form2210: { type: "object" } },
      additionalProperties: { type: "integer" },
    },
    states: ARRAY_SCHEMA,
    warnings: ARRAY_SCHEMA,
    invariants: ARRAY_SCHEMA,
    ...READINESS_OUTPUT_PROPERTIES,
  },
  additionalProperties: true,
};

export const VALIDATE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    issues: ARRAY_SCHEMA,
    unknownKeys: ARRAY_SCHEMA,
    hints: ARRAY_SCHEMA,
    ...READINESS_OUTPUT_PROPERTIES,
  },
};
