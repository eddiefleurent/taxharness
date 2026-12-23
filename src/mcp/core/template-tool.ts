import { z } from "zod";
import {
  FILING_STATUSES,
  STATE_CODES,
  StateCodeSchema,
  TAX_YEARS,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  TaxYearSchema,
} from "../../tax/core/schemas.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { toolResult } from "./result.js";
import { READ_ONLY_ANNOTATIONS, SCHEMA_URI } from "./tool-schemas.js";

export const TEMPLATE_TOOL: McpToolDefinition = {
  name: "taxharness_template",
  title: "Tax return template",
  description: `Starter TaxReturnInput; schema ${SCHEMA_URI}`,
  inputSchema: {
    type: "object",
    properties: {
      taxYear: { type: "integer", enum: [...TAX_YEARS], default: 2025 },
      filingStatus: { type: "string", enum: [...FILING_STATUSES], default: "single" },
      state: { type: "string", description: "State code", default: "none" },
      includeExamples: { type: "boolean", default: true },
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
});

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
  if (parsed.success) return toolResult(buildStarterTemplate(parsed.data));
  const field = String(parsed.error.issues[0]?.path[0] ?? "arguments");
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
