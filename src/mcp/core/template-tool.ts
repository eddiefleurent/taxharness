import { z } from "zod";
import { isRecord } from "../../tax/core/guards.js";
import {
  FILING_STATUSES,
  STATE_CODES,
  StateCodeSchema,
  TAX_YEARS,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  TaxYearSchema,
} from "../../tax/core/schemas.js";
import { safeKeyLabel, taxInputJsonSchema } from "./input-diagnostics.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { toolResult } from "./result.js";
import { READ_ONLY_ANNOTATIONS, SCHEMA_URI } from "./tool-schemas.js";

const MAX_SCHEMA_FIELDS = 20;
const FIELD_LIKE_KEY = /^(?=.*[A-Za-z])[A-Za-z0-9_.-]{1,64}$/;
const SENSITIVE_ID_PATTERN = /\d{3}-\d{2}-\d{4}|\d{2}-\d{7}|\d{9}/;

export const TEMPLATE_TOOL: McpToolDefinition = {
  name: "taxharness_template",
  title: "Tax return template",
  description: `Starter TaxReturnInput or fields; ${SCHEMA_URI}`,
  inputSchema: {
    type: "object",
    properties: {
      taxYear: { type: "integer", enum: [...TAX_YEARS], default: 2025 },
      filingStatus: { type: "string", enum: [...FILING_STATUSES], default: "single" },
      state: { type: "string", description: "State code", default: "none" },
      includeExamples: { type: "boolean", default: true },
      fields: { type: "array", items: { type: "string" } },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    additionalProperties: false,
  },
  outputSchema: { type: "object", additionalProperties: true },
  annotations: READ_ONLY_ANNOTATIONS,
};

const TemplateArgsSchema = z.object({
  taxYear: TaxYearSchema.optional(),
  filingStatus: z.enum(FILING_STATUSES).optional(),
  state: StateCodeSchema.optional(),
  includeExamples: z.boolean().optional(),
  fields: z.array(z.string().trim().min(1).max(120)).min(1).max(MAX_SCHEMA_FIELDS).optional(),
});

function unknownFieldLabel(field: string): string {
  if (SENSITIVE_ID_PATTERN.test(field)) return "<non-identifier key>";
  return FIELD_LIKE_KEY.test(field) ? field : safeKeyLabel(field);
}

function lookupFieldSchemas(fields: readonly string[]): Record<string, unknown> {
  const schema = taxInputJsonSchema();
  const props = isRecord(schema.properties) ? schema.properties : {};
  const fieldSchemas: Record<string, unknown> = {};
  const unknownFields: string[] = [];
  const seenFields = new Set<string>();
  const seenUnknown = new Set<string>();
  let listAll = false;
  for (const field of fields) {
    if (seenFields.has(field)) continue;
    seenFields.add(field);
    if (field === "*") {
      listAll = true;
      continue;
    }
    if (Object.hasOwn(props, field)) {
      fieldSchemas[field] = props[field];
      continue;
    }
    const label = unknownFieldLabel(field);
    if (seenUnknown.has(label)) continue;
    seenUnknown.add(label);
    unknownFields.push(label);
  }
  return {
    $schema: SCHEMA_URI,
    units: "All *Cents fields are integer cents ($1 = 100); *Micros fields are micro-dollars ($1 = 1000000).",
    fieldSchemas,
    ...(unknownFields.length > 0 ? { unknownFields } : {}),
    ...(listAll || unknownFields.length > 0 ? { availableFields: Object.keys(props).sort() } : {}),
  };
}

function exampleRecords(): Record<string, unknown> {
  return {
    w2s: [{ id: "w2-1", owner: "primary", employer: "Example Employer", box1WagesCents: 0, box2FedWithheldCents: 0 }],
    form1099Ints: [{ id: "int-1", payer: "Example Bank", box1InterestCents: 0 }],
    form1099Divs: [{ id: "div-1", payer: "Example Broker", box1aOrdinaryDividendsCents: 0 }],
    form1099Necs: [{ id: "nec-1", payer: "Example Client", box1NonemployeeCompensationCents: 0 }],
    capitalLots: [
      {
        id: "lot-1",
        source: "1099-b",
        broker: "Example Broker",
        description: "Example lot",
        term: "long",
        proceedsCents: 0,
        costBasisCents: 0,
      },
    ],
  };
}

function buildStarterTemplate(options: z.infer<typeof TemplateArgsSchema> = {}): TaxReturnInputDraft {
  const template: TaxReturnInputDraft & { $schema: string } = {
    $schema: SCHEMA_URI,
    taxYear: options.taxYear ?? 2025,
    filingStatus: options.filingStatus ?? "single",
    state: options.state ?? "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    ...(options.includeExamples === false ? {} : exampleRecords()),
  };
  TaxReturnInputSchema.parse(template);
  return template;
}

export function dispatchTemplateCall(rawArgs: unknown): McpToolCallResult {
  const parsed = TemplateArgsSchema.safeParse(rawArgs ?? {});
  if (parsed.success) {
    if (parsed.data.fields !== undefined) return toolResult(lookupFieldSchemas(parsed.data.fields));
    return toolResult(buildStarterTemplate(parsed.data));
  }
  const field = String(parsed.error.issues[0]?.path[0] ?? "arguments");
  if (field === "fields") {
    return toolResult({ error: `Invalid fields: expected an array of 1 to ${MAX_SCHEMA_FIELDS} non-empty field name strings.` }, true);
  }
  const choices: Record<string, string> = {
    taxYear: TAX_YEARS.join(", "),
    filingStatus: FILING_STATUSES.join(", "),
    state: STATE_CODES.join(", "),
  };
  return toolResult(
    { error: `Unsupported ${field}.${choices[field] ? ` Choose from: ${choices[field]}.` : " Expected includeExamples to be a boolean."}` },
    true,
  );
}
