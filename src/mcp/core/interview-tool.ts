import type { z } from "zod";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import {
  EXPECTED_CATEGORIES,
  InterviewArgs,
  interviewChecklist,
  MAX_PRIOR_1040_TEXT_CHARS,
  mergeInventory,
  parsePriorYear1040Text,
  planInterview,
  priorSummaryToHints,
} from "../../tax/index.js";
import { safeKeyLabel } from "./input-diagnostics.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { labelsFrom, parseTaxInput } from "./parse-input.js";
import type { McpToolCallResult, McpToolDefinition } from "./protocol.js";
import { toolResult } from "./result.js";
import { type ComplexityLimits, sanitizeIssues } from "./sanitize.js";
import { COMPACT_TAX_INPUT_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

export const INTERVIEW_TOOL: McpToolDefinition = {
  name: "taxharness_interview",
  title: "Plan interview",
  description: "Interview questions on deductions, credits and gaps",
  inputSchema: {
    type: "object",
    properties: {
      input: COMPACT_TAX_INPUT_PROPERTY,
      intent: INTENT_SCHEMA_PROPERTY,
      inventory: { type: "array", items: { type: "object" } },
      answers: { type: "object", additionalProperties: { type: "string" } },
      expected: { type: "array", items: { type: "string", enum: [...EXPECTED_CATEGORIES] }, maxItems: EXPECTED_CATEGORIES.length },
      prior: { type: "object" },
      prior1040Text: { type: "string", maxLength: MAX_PRIOR_1040_TEXT_CHARS },
      includeChecklist: { type: "boolean" },
    },
    required: ["input"],
    additionalProperties: false,
  },
  outputSchema: { type: "object", additionalProperties: true },
  annotations: READ_ONLY_ANNOTATIONS,
};

type FormKey = "primaryW2" | "spouseW2" | "interest" | "dividends" | "pension" | "contractor" | "miscellaneous";

function documentsFromInput(input: TaxReturnInput): Array<{ index: number; form: FormKey; result: "entered" | "review" }> {
  const entries: Array<{ form: FormKey; review: boolean }> = [
    ...input.w2s.map<{ form: FormKey; review: boolean }>((w2) => ({
      form: w2.owner === "spouse" ? "spouseW2" : "primaryW2",
      review: w2.ownerUncertain === true,
    })),
    ...input.form1099Ints.map<{ form: FormKey; review: boolean }>(() => ({ form: "interest", review: false })),
    ...input.form1099Divs.map<{ form: FormKey; review: boolean }>(() => ({ form: "dividends", review: false })),
    ...input.form1099Rs.map<{ form: FormKey; review: boolean }>(() => ({ form: "pension", review: false })),
    ...input.form1099Necs.map<{ form: FormKey; review: boolean }>(() => ({ form: "contractor", review: false })),
    ...input.form1099Miscs.map<{ form: FormKey; review: boolean }>(() => ({ form: "miscellaneous", review: false })),
  ];
  return entries.map((entry, index) => ({ index, form: entry.form, result: entry.review ? "review" : "entered" }));
}

function interviewIssues(error: z.ZodError): Array<{ path: string; message: string }> {
  return error.issues.slice(0, 25).map((issue) => {
    if (issue.code === "unrecognized_keys") {
      const keys = issue.keys.map(safeKeyLabel).join(", ");
      return { path: issue.path.map(String).join(".") || "root", message: `Unrecognized field(s): ${keys}.` };
    }
    return { path: issue.path.map(String).join(".") || "root", message: issue.message };
  });
}

export function dispatchInterview(rawArgs: unknown, limits?: ComplexityLimits): McpToolCallResult {
  const args = InterviewArgs.safeParse(rawArgs);
  if (!args.success) return toolResult({ error: "Invalid interview arguments.", issues: interviewIssues(args.error) }, true);
  if (args.data.prior !== undefined && args.data.prior1040Text !== undefined) {
    return toolResult({ error: "Provide either prior or prior1040Text, not both." }, true);
  }
  const parsed = parseTaxInput(args.data.input, limits);
  if (!parsed.ok) {
    return toolResult({ error: "Invalid TaxReturnInput", issues: sanitizeIssues(parsed.issues, labelsFrom(args.data.input)) }, true);
  }
  let prior = args.data.prior;
  if (args.data.prior1040Text !== undefined) {
    const parsedPrior = parsePriorYear1040Text(args.data.prior1040Text);
    if (!parsedPrior.ok) return toolResult({ error: parsedPrior.error }, true);
    prior = priorSummaryToHints(parsedPrior.summary);
  }
  const answers = args.data.answers ?? {};
  const { merged } = mergeInventory(parsed.data, args.data.inventory ?? []);
  const plan = planInterview(parsed.data, answers, prior, args.data.expected, merged);
  return toolResult({
    ...plan,
    questions: plan.questions.map((question) => ({
      ...question,
      answered: answers[question.id] !== undefined && question.options.includes(answers[question.id] ?? ""),
    })),
    documents: args.data.inventory === undefined ? documentsFromInput(parsed.data) : plan.documents,
    ...(parsed.data.carryoverLedger && { expectedDocuments: plan.documents }),
    ...(args.data.includeChecklist === true && { checklist: interviewChecklist(parsed.data.taxYear, plan, answers) }),
  });
}
