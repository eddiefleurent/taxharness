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
import { COMPACT_SCHEMA_CONVENTIONS, compactFieldSchemas, SIGNATURE_SCHEMA_CONVENTIONS, signatureFieldSchemas } from "./compact-schema.js";
import { taxInputJsonSchema } from "./input-diagnostics.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { toolResult } from "./result.js";
import { resolveSchemaPath } from "./schema-path.js";
import { READ_ONLY_ANNOTATIONS, SCHEMA_URI } from "./tool-schemas.js";

const MAX_SCHEMA_FIELDS = 50;

export const TEMPLATE_TOOL: McpToolDefinition = {
  name: "taxharness_template",
  title: "Tax return template",
  description: "Starter TaxReturnInput or field schemas",
  inputSchema: {
    type: "object",
    properties: {
      taxYear: { type: "integer", enum: [...TAX_YEARS], default: 2025 },
      filingStatus: { type: "string", enum: [...FILING_STATUSES], default: "single" },
      state: { type: "string", default: "none" },
      includeExamples: { type: "boolean", default: true },
      fields: { type: "array", items: { type: "string" }, description: 'Paths or ["*"]' },
      detail: { type: "string", enum: ["compact", "full"], default: "compact" },
      verbose: { type: "boolean" },
      raw: { type: "boolean" },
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
  detail: z.enum(["compact", "full"]).optional(),
  verbose: z.boolean().optional(),
  raw: z.boolean().optional(),
});

function lookupFieldSchemas(
  fields: readonly string[],
  options: { raw?: boolean; detail?: "compact" | "full"; verbose?: boolean } = {},
): Record<string, unknown> {
  const raw = options.raw === true;
  const full = raw || options.detail === "full" || options.verbose === true;
  const schema = taxInputJsonSchema();
  const props = isRecord(schema.properties) ? schema.properties : {};
  const fieldSchemas: Record<string, unknown> = {};
  const seenFields = new Set<string>();
  const unknownFieldIndices: number[] = [];
  let unknownFieldCount = 0;
  let listAll = false;
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    if (field === undefined || seenFields.has(field)) continue;
    seenFields.add(field);
    if (field === "*") {
      listAll = true;
      continue;
    }
    const resolved = resolveSchemaPath(props, field);
    if (resolved !== null) {
      if (!Object.hasOwn(fieldSchemas, resolved.canonicalPath)) {
        fieldSchemas[resolved.canonicalPath] = resolved.schema;
      }
      continue;
    }
    unknownFieldCount += 1;
    unknownFieldIndices.push(index);
  }
  const compact = raw ? undefined : full ? compactFieldSchemas(fieldSchemas) : signatureFieldSchemas(fieldSchemas);
  const hasCompactFields = compact !== undefined && Object.keys(compact.fieldSchemas).length > 0;
  return {
    $schema: SCHEMA_URI,
    units:
      "All *Cents fields are integer cents ($1 = 100); *Micros fields are micro-dollars ($1 = 1000000); *Bps and *BasisPoints fields are integer basis points (1% = 100, 100% = 10000); *Percent fields are 0-100 percentages (20% = 20); *Ratio fields are decimal fractions (50% = 0.5); exceptions such as apportionmentRatio may exceed 1 per field schema (e.g. CO, NC, NJ, NY).",
    ...(compact
      ? {
          ...(hasCompactFields ? { conventions: full ? COMPACT_SCHEMA_CONVENTIONS : SIGNATURE_SCHEMA_CONVENTIONS } : {}),
          ...(Object.keys(compact.$defs).length > 0 ? { $defs: compact.$defs } : {}),
          fieldSchemas: compact.fieldSchemas,
        }
      : { fieldSchemas }),
    ...(listAll
      ? {
          hint: 'fields: ["*"] lists all available field names in availableFields with empty fieldSchemas. Call taxharness_template with specific names (e.g. fields: ["w2s", "form1099Rs"]) to inspect their schemas. Dotted/indexed paths work too (e.g. "form8863.students", "scheduleCBusinesses[0].otherExpenses"). Default detail: "compact" returns compact signatures, not 30-50 KB schema dumps.',
        }
      : {}),
    ...(unknownFieldCount > 0 ? { unknownFieldCount, unknownFieldIndices } : {}),
    ...(listAll || unknownFieldCount > 0 ? { availableFields: Object.keys(props).sort() } : {}),
  };
}

function exampleRecords(): Record<string, unknown> {
  return {
    w2s: [{ id: "w2-1", owner: "primary", employer: "Example Employer", box1WagesCents: 0, box2FedWithheldCents: 0 }],
    form1099Ints: [{ id: "int-1", payer: "Example Bank", box1InterestCents: 0, box3UsTreasuryInterestCents: 0 }],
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
    if (parsed.data.fields !== undefined)
      return toolResult(
        lookupFieldSchemas(parsed.data.fields, { raw: parsed.data.raw, detail: parsed.data.detail, verbose: parsed.data.verbose }),
      );
    return toolResult(buildStarterTemplate(parsed.data));
  }
  const field = String(parsed.error.issues[0]?.path[0] ?? "arguments");
  if (field === "fields") {
    return toolResult(
      {
        error: `Invalid fields: expected an array of 1 to ${MAX_SCHEMA_FIELDS} non-empty field name strings (or ["*"] to list all fields).`,
      },
      true,
    );
  }
  const choices: Record<string, string> = {
    taxYear: TAX_YEARS.join(", "),
    filingStatus: FILING_STATUSES.join(", "),
    state: STATE_CODES.join(", "),
    detail: "compact, full",
  };
  return toolResult(
    {
      error: `Unsupported ${field}.${choices[field] ? ` Choose from: ${choices[field]}.` : ` Expected ${field === "raw" || field === "includeExamples" || field === "verbose" ? `${field} to be a boolean.` : "a supported argument."}`}`,
    },
    true,
  );
}
