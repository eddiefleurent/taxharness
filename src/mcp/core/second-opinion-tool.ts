import { calculateReturn } from "../../tax/engine.js";
import { AuditInputSchema, FiledPacketSchema, PACKET_FORMS, secondOpinion } from "../../tax/index.js";
import { amendmentReadiness } from "./amend-readiness.js";
import { INTENT_SCHEMA_PROPERTY } from "./intent.js";
import { invalidTaxInputResult, labelsFrom, parseTaxInput, stripRootSchema } from "./parse-input.js";
import type { McpToolDefinition } from "./protocol.js";
import { isRecord, toolResult } from "./result.js";
import { type ComplexityLimits, sanitizeIssues } from "./sanitize.js";
import { COMPACT_TAX_INPUT_PROPERTY, READ_ONLY_ANNOTATIONS } from "./tool-schemas.js";

const taxInput = { ...COMPACT_TAX_INPUT_PROPERTY, required: ["taxYear", "filingStatus", "state", "roundingMode"] };

export const SECOND_OPINION_TOOL: McpToolDefinition = {
  name: "taxharness_second_opinion",
  title: "Audit filed packet",
  description: "Audit filed lines; replay input+inputsConfirmed",
  annotations: READ_ONLY_ANNOTATIONS,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["input", "packet"],
    properties: {
      input: taxInput,
      packet: {
        type: "object",
        additionalProperties: false,
        required: ["taxYear", "lines"],
        properties: {
          taxYear: { type: "integer", description: "Must match workspace year" },
          schedule2Layout: {
            type: "string",
            enum: ["legacy", "ty2026"],
            description: "Schedule 2 line layout for 2026 packets (use legacy for older extracted JSON with lines 11/12/13)",
          },
          input: taxInput,
          inputsConfirmed: { type: "boolean" },
          lines: {
            type: "array",
            minItems: 1,
            maxItems: 500,
            items: {
              type: "object",
              required: ["form", "line", "amountCents"],
              additionalProperties: false,
              properties: {
                form: { type: "string", enum: PACKET_FORMS },
                state: { type: "string" },
                line: { type: "string", maxLength: 64 },
                amountCents: { type: "integer" },
                evidence: {
                  type: "object",
                  additionalProperties: false,
                  required: ["page", "printedLabel", "legibility"],
                  properties: {
                    page: { type: "integer", minimum: 1, maximum: 500 },
                    printedLabel: { type: "string", maxLength: 160 },
                    legibility: { type: "string", enum: ["clear", "degraded"] },
                    sourceKind: { type: "string", enum: ["acroform", "local_mcp", "manual"] },
                  },
                },
              },
            },
          },
        },
      },
      intent: INTENT_SCHEMA_PROPERTY,
    },
  },
};

export function auditPacket(args: Record<string, unknown>, limits?: ComplexityLimits) {
  try {
    const rawInput = isRecord(args.input) ? stripRootSchema(args.input) : args.input;
    const inputLabels = labelsFrom(args.input);
    const parsed = parseTaxInput(rawInput, limits);
    if (!parsed.ok) return invalidTaxInputResult(parsed.issues, inputLabels);
    const auditInput = AuditInputSchema.safeParse(rawInput);
    if (!auditInput.success)
      return toolResult(
        {
          error: "Supply a valid return with explicit taxYear, filingStatus, state and roundingMode.",
          issues: sanitizeIssues(
            auditInput.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
            inputLabels,
          ),
        },
        true,
      );
    const rawPacket =
      isRecord(args.packet) && isRecord(args.packet.input) ? { ...args.packet, input: stripRootSchema(args.packet.input) } : args.packet;
    const packet = FiledPacketSchema.safeParse(rawPacket);
    if (!packet.success)
      return toolResult(
        {
          error:
            "Invalid filed packet. Supply typed, integer-cent lines and explicit replay settings; omit unverified inputs. Set state on State lines only.",
          issues: sanitizeIssues(
            packet.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
            [...labelsFrom(args.input), ...labelsFrom(isRecord(args.packet) ? args.packet.input : undefined)],
          ),
        },
        true,
      );
    if (packet.data.taxYear === undefined)
      return toolResult(
        { error: "Invalid filed packet: packet.taxYear is required. Supply the filed return's tax year so lines are compared." },
        true,
      );
    const report = secondOpinion(parsed.data, calculateReturn(parsed.data), packet.data, calculateReturn);
    return toolResult({ ...report, amendReadiness: amendmentReadiness(report, packet.data) });
  } catch {
    return toolResult({ error: "Could not audit this packet. Verify the year, supported amounts and input records." }, true);
  }
}
