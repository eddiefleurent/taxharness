import type { TaxReturnInput } from "../../tax/core/schemas.js";
import {
  MAX_PLAN_SCENARIOS,
  planTaxScenarios,
  type ScenarioCliffEvaluation,
  ScenarioListSchema,
  type ScenarioSpec,
} from "../../tax/scenario-plan.js";
import { findUnknownKeys, taxInputJsonSchema, unknownKeyIssues } from "./input-diagnostics.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { invalidTaxInputResult, labelsFrom, parseTaxInput, validationHintFields } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { type ComplexityLimits, createDiagnosticSanitizer, sanitizeIssues } from "./sanitize.js";
import { COMPACT_TAX_INPUT_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

const NEAR_CLIFF_HEADROOM_CENTS = 1_000_000;
const FORBIDDEN_MERGE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

const SCENARIO_KINDS_HELP =
  "roth_conversion {amountCents,owner?}, capital_gain_harvest {amountCents (+gain/-TLH),term?,owner?}, traditional_401k_or_ira {amountCents,accountType?,owner?}, hsa_contribution {amountCents,owner?,coverage?}, charitable_gift {amountCents}, filing_status_compare {targetFilingStatus?}, custom_patch {patch: partial TaxReturnInput}";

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
        description: `1-${MAX_PLAN_SCENARIOS} scenarios (cents, opt id/label) with kind: ${SCENARIO_KINDS_HELP}`,
        items: { type: "object" },
        minItems: 1,
        maxItems: MAX_PLAN_SCENARIOS,
      },
      includeAllCliffs: { type: "boolean", description: "Return all cliffs per scenario (default: base/triggered/resolved/near)" },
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

function deepMergePatch(base: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    const existing = out[key];
    out[key] = isRecord(value) && isRecord(existing) ? deepMergePatch(existing, value) : value;
  }
  return out;
}

function rootTaxInputKeys(): string[] {
  const schema = taxInputJsonSchema();
  return isRecord(schema.properties) ? Object.keys(schema.properties) : [];
}

function validateCustomPatch(
  baseInput: TaxReturnInput,
  patch: Record<string, unknown>,
  index: number,
  baseLabels: readonly string[],
  limits?: ComplexityLimits,
): McpToolCallResult | null {
  if (Object.keys(patch).length === 0) return null;
  const combinedLabels = [...new Set([...baseLabels, ...labelsFrom(patch)])].sort((a, b) => b.length - a.length);
  const sanitize = createDiagnosticSanitizer(combinedLabels);
  const patchUnknown = findUnknownKeys(patch);
  const merged = deepMergePatch(Object.fromEntries(Object.entries(baseInput)), patch);
  const mergedUnknown = patchUnknown.length > 0 ? patchUnknown : findUnknownKeys(merged);
  const parsed = mergedUnknown.length > 0 ? null : parseTaxInput(merged, limits);
  if (mergedUnknown.length === 0 && parsed?.ok) return null;

  const rawIssues = mergedUnknown.length > 0 ? unknownKeyIssues(mergedUnknown, "reject") : parsed && !parsed.ok ? parsed.issues : [];
  const sanitized = sanitizeIssues(rawIssues, combinedLabels);
  const hints = validationHintFields(sanitized);
  const hasRootUnknown = mergedUnknown.some((entry) => entry.path === "");
  const validKeys = hasRootUnknown ? { ...hints.validKeys, patch: rootTaxInputKeys() } : hints.validKeys;
  const hint = hints.hint ?? (hasRootUnknown ? 'Inspect exact field shapes with taxharness_template({ fields: ["*"] }).' : undefined);
  const pathPrefix = `scenarios.${index}.patch`;
  const issues = sanitizeIssues(
    rawIssues.map((issue) => ({ ...issue, path: !issue.path || issue.path === "root" ? pathPrefix : `${pathPrefix}.${issue.path}` })),
    combinedLabels,
  );
  const unknownKeys = mergedUnknown.map((entry) => ({ ...entry, path: sanitize(entry.path), key: sanitize(entry.key) }));
  return toolResult(
    {
      error: `Invalid custom_patch in scenarios[${index}]`,
      issues,
      ...(unknownKeys.length > 0 ? { unknownKeys } : {}),
      ...(validKeys && Object.keys(validKeys).length > 0 ? { validKeys } : {}),
      ...(hint ? { hint } : {}),
    },
    true,
  );
}

function isRelevantScenarioCliff(cliff: ScenarioCliffEvaluation): boolean {
  if (cliff.triggeredByScenario === true || cliff.resolvedByScenario === true) return true;
  if (cliff.active) return false;
  if (cliff.additionalIncomeToTriggerCents !== null) {
    return cliff.additionalIncomeToTriggerCents > 0 && cliff.additionalIncomeToTriggerCents <= NEAR_CLIFF_HEADROOM_CENTS;
  }
  return cliff.distanceCents >= 0 && cliff.distanceCents <= NEAR_CLIFF_HEADROOM_CENTS;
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
  const rawScenarios = Array.isArray(args.scenarios) ? args.scenarios : [];
  for (let index = 0; index < parsedScenarios.scenarios.length; index += 1) {
    const spec = parsedScenarios.scenarios[index];
    if (spec?.kind !== "custom_patch") continue;
    const rawEntry = rawScenarios[index];
    const rawPatch = isRecord(rawEntry) && isRecord(rawEntry.patch) ? rawEntry.patch : spec.patch;
    const patchError = validateCustomPatch(parsedInput.data, rawPatch, index, labels, limits);
    if (patchError) return patchError;
  }
  const allLabels = [
    ...new Set([...labels, ...parsedScenarios.scenarios.flatMap((spec) => (spec.kind === "custom_patch" ? labelsFrom(spec.patch) : []))]),
  ].sort((a, b) => b.length - a.length);
  const sanitize = createDiagnosticSanitizer(allLabels);
  const includeAllCliffs = args.includeAllCliffs === true;
  try {
    const plan = planTaxScenarios(parsedInput.data, parsedScenarios.scenarios, { includeAllCliffs });
    return toolResult({
      ...plan,
      scenarios: plan.scenarios.map((scenario) => ({
        ...scenario,
        label: sanitize(scenario.label),
        cliffs: includeAllCliffs ? scenario.cliffs : scenario.cliffs.filter(isRelevantScenarioCliff),
        ...(scenario.notes ? { notes: scenario.notes.map(sanitize) } : {}),
      })),
    });
  } catch (err) {
    const message =
      err instanceof RangeError ? sanitize(err.message) : "Scenario calculation could not complete; resolve tax invariants first.";
    return toolResult({ error: message }, true);
  }
}
