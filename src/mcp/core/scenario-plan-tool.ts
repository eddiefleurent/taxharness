import { MAX_PLAN_SCENARIOS, planTaxScenarios, ScenarioListSchema, type ScenarioSpec } from "../../tax/scenario-plan.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { invalidTaxInputResult, labelsFrom, parseTaxInput } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { type ComplexityLimits, createDiagnosticSanitizer } from "./sanitize.js";
import { COMPACT_TAX_INPUT_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

const SCENARIO_KINDS_HELP =
  "roth_conversion {amountCents,owner?}, capital_gain_harvest {amountCents,term?:'long'|'short',owner?}, traditional_401k_or_ira {amountCents,accountType?:'401k'|'ira',owner?}, hsa_contribution {amountCents,owner?,coverage?:'self'|'family'}, charitable_gift {amountCents}, filing_status_compare {targetFilingStatus?:'mfj'|'mfs'}, custom_patch {patch}. Optional id/label on any scenario. All amounts are integer cents.";

export const SCENARIO_PLAN_TOOL: McpToolDefinition = {
  name: "taxharness_scenario_plan",
  title: "Plan tax scenarios",
  description: "What-if scenarios, marginal bps & cliff distances",
  inputSchema: {
    type: "object",
    properties: {
      input: COMPACT_TAX_INPUT_PROPERTY,
      scenarios: {
        type: "array",
        description: `1-${MAX_PLAN_SCENARIOS} what-if scenario objects (required kind): ${SCENARIO_KINDS_HELP}`,
        items: { type: "object" },
        minItems: 1,
        maxItems: MAX_PLAN_SCENARIOS,
      },
      includeAllCliffs: {
        type: "boolean",
        description: "Include all statutory cliffs/phaseouts even when not currently active on the return.",
      },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    required: ["input", "scenarios"],
    additionalProperties: false,
  },
  annotations: READ_ONLY_ANNOTATIONS,
};

function parseScenarios(raw: unknown): { ok: true; scenarios: ScenarioSpec[] } | { ok: false; error: string } {
  const parsed = ScenarioListSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.length ? `scenarios.${issue.path.join(".")}` : "scenarios";
    return {
      ok: false,
      error: `Invalid ${path}: ${issue?.message ?? "expected 1-20 valid scenario objects"}. Allowed kinds: roth_conversion, capital_gain_harvest, traditional_401k_or_ira, hsa_contribution, charitable_gift, filing_status_compare, custom_patch.`,
    };
  }
  return { ok: true, scenarios: parsed.data };
}

export function dispatchScenarioPlan(rawArgs: unknown, limits?: ComplexityLimits): McpToolCallResult {
  const args = isRecord(rawArgs) ? rawArgs : {};
  if (args.includeAllCliffs !== undefined && typeof args.includeAllCliffs !== "boolean") {
    return toolResult({ error: "Invalid params: includeAllCliffs must be a boolean." }, true);
  }
  const parsedInput = parseTaxInput(args.input, limits);
  const labels = labelsFrom(args.input);
  if (!parsedInput.ok) {
    return invalidTaxInputResult(parsedInput.issues, labels, "input");
  }
  const parsedScenarios = parseScenarios(args.scenarios);
  if (!parsedScenarios.ok) {
    return toolResult({ error: parsedScenarios.error }, true);
  }
  const sanitize = createDiagnosticSanitizer(labels);
  try {
    const plan = planTaxScenarios(parsedInput.data, parsedScenarios.scenarios, { includeAllCliffs: args.includeAllCliffs === true });
    return toolResult({
      ...plan,
      scenarios: plan.scenarios.map((scenario) => ({
        ...scenario,
        label: sanitize(scenario.label),
        ...(scenario.notes ? { notes: scenario.notes.map(sanitize) } : {}),
      })),
    });
  } catch (err) {
    const message =
      err instanceof RangeError ? sanitize(err.message) : "Scenario calculation could not complete; resolve tax invariants first.";
    return toolResult({ error: message }, true);
  }
}
