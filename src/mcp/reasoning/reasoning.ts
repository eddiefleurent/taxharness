import { createInflate } from "node:zlib";
import { type AcroFormPacketError, acroformToFiledPacket, MAX_SECOND_OPINION_PDF_BYTES } from "../../export/acroform-to-filed-packet.js";
import { isRecord } from "../../tax/core/guards.js";
import { readFileRegularNoFollow } from "../../workspace/fs-safe.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../workspace/local-limits.js";
import { defaultWorkspaceRoot } from "../../workspace/store.js";
import { readinessFromFormFields } from "../core/amend-readiness.js";
import type { McpToolCallResult, McpToolDefinition } from "../core/protocol.js";
import { DIFF_RETURNS_TOOL, dispatchReasoningTool, REASONING_TOOL_NAMES, REASONING_TOOLS } from "../core/reasoning-tools.js";
import { toolResult } from "../core/result.js";
import { SECOND_OPINION_TOOL } from "../core/second-opinion-tool.js";
import { validateLocalFilePath } from "../io/local-fs.js";
import { readLocalTaxInputFile, withLocalInputPathSchema } from "../io/local-input.js";
import { WORKSPACE_PROPERTY } from "../workspace/defs.js";
import { appendIngestWarningsToGaps } from "../workspace/ingest-warnings.js";
import { persistGapSidecar } from "../workspace/sidecar.js";
import { readWorkspaceInput, resolveLocalToolArgs, withLocalWorkspaceSchema } from "../workspace/tools.js";
import { dispatchLocalInvestorTool, INVESTOR_TOOL_NAMES, localInvestorTool } from "./investor.js";

export { REASONING_TOOL_NAMES };

const SECOND_OPINION_PDF_ERRORS: Record<AcroFormPacketError, string> = {
  flat_or_non_acroform:
    "PDF has no filled AcroForm fields (looks flattened, printed, or scanned). Triage it with taxharness_ingest_files pdfPages, read the return pages, and call taxharness_second_opinion with a typed packet whose lines carry evidence page, printedLabel and legibility.",
  no_recognized_fields:
    "PDF contains no recognized TaxHarness AcroForm fields. Extract the filed lines and call taxharness_second_opinion with a typed packet JSON object instead.",
  invalid_or_encrypted_pdf:
    "PDF could not be opened as an unlocked PDF. Remove any password or extract the filed lines and call taxharness_second_opinion with a typed packet JSON object instead.",
  too_large:
    "PDF exceeds the 25 MB or safe expansion limit. Pass the filed return PDF alone, or extract the filed lines and call taxharness_second_opinion with a typed packet JSON object instead.",
  too_complex:
    "PDF structure is too complex to parse safely. Extract the filed lines and call taxharness_second_opinion with a typed packet JSON object instead.",
};

const DIFF_SIDE_SCHEMA = {
  type: "object",
  properties: {
    input: { type: "object" },
    inputPath: { type: "string" },
    workspace: WORKSPACE_PROPERTY,
    revision: { type: "integer", minimum: 1 },
  },
  additionalProperties: false,
};

const LOCAL_DIFF_TOOL: McpToolDefinition = {
  ...DIFF_RETURNS_TOOL,
  description: "Compare what-if returns",
  inputSchema: {
    ...DIFF_RETURNS_TOOL.inputSchema,
    $defs: { s: DIFF_SIDE_SCHEMA },
    properties: {
      ...(isRecord(DIFF_RETURNS_TOOL.inputSchema.properties) ? DIFF_RETURNS_TOOL.inputSchema.properties : {}),
      before: { $ref: "#/$defs/s" },
      after: { $ref: "#/$defs/s" },
    },
  },
};

function withLocalSecondOpinionPdfSchema(tool: McpToolDefinition): McpToolDefinition {
  const schema = tool.inputSchema;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required.filter((entry) => entry !== "packet") : [];
  return {
    ...tool,
    description: `${tool.description}; packetPdfPath`,
    inputSchema: {
      ...schema,
      properties: {
        ...properties,
        packetPdfPath: { type: "string", description: "Absolute filed-packet PDF path; requires input, inputPath, or workspace" },
      },
      required,
    },
  };
}

export const LOCAL_REASONING_TOOLS: readonly McpToolDefinition[] = REASONING_TOOLS.map((tool) => {
  if (tool.name === DIFF_RETURNS_TOOL.name) return LOCAL_DIFF_TOOL;
  const investorTool = localInvestorTool(tool.name);
  if (investorTool) return investorTool;
  const localTool = withLocalWorkspaceSchema(withLocalInputPathSchema(tool));
  return tool.name === SECOND_OPINION_TOOL.name ? withLocalSecondOpinionPdfSchema(localTool) : localTool;
});

function isAmendReadiness(value: unknown): value is Parameters<typeof readinessFromFormFields>[0] {
  return (
    isRecord(value) &&
    typeof value.candidate === "boolean" &&
    Array.isArray(value.degradedIndexes) &&
    Array.isArray(value.hints) &&
    value.hints.every((hint) => typeof hint === "string")
  );
}

async function resolveSide(
  raw: unknown,
  label: string,
  root: string,
): Promise<{ ok: true; side: { input: unknown } } | { ok: false; error: string }> {
  if (!isRecord(raw)) return { ok: false, error: `${label} must be an object.` };
  if (Object.keys(raw).some((key) => !Object.hasOwn(DIFF_SIDE_SCHEMA.properties, key)))
    return { ok: false, error: `${label} accepts only input, inputPath, workspace and revision.` };
  const sources = ["input", "inputPath", "workspace"].filter((key) => raw[key] !== undefined);
  if (sources.length !== 1) return { ok: false, error: `${label} needs exactly one of input, inputPath, or workspace.` };
  if (raw.revision !== undefined && raw.workspace === undefined) return { ok: false, error: `${label}.revision needs workspace.` };
  if (raw.input !== undefined) return { ok: true, side: { input: raw.input } };
  const read =
    raw.inputPath !== undefined ? await readLocalTaxInputFile(raw.inputPath) : readWorkspaceInput(raw.workspace, root, raw.revision);
  return read.ok ? { ok: true, side: { input: read.input } } : { ok: false, error: `${label}: ${read.error}` };
}

function ensureDecompressionStream(): void {
  if (typeof globalThis.DecompressionStream === "function") return;
  class ZlibDecompressionStream {
    readonly readable: ReadableStream<Uint8Array>;
    readonly writable: WritableStream<Uint8Array>;
    constructor(format: string) {
      if (format !== "deflate") throw new RangeError(`Unsupported compression format: ${format}`);
      const inflate = createInflate();
      this.readable = new ReadableStream<Uint8Array>({
        start(controller) {
          inflate.on("data", (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)));
          inflate.on("end", () => controller.close());
          inflate.on("error", (err) => controller.error(err));
        },
        cancel() {
          inflate.destroy();
        },
      });
      this.writable = new WritableStream<Uint8Array>({
        write(chunk) {
          return new Promise((resolve, reject) => {
            inflate.write(chunk, (err) => (err ? reject(err) : resolve()));
          });
        },
        close() {
          return new Promise((resolve, reject) => {
            inflate.end((err?: Error | null) => (err ? reject(err) : resolve()));
          });
        },
        abort() {
          inflate.destroy();
        },
      });
    }
  }
  Object.defineProperty(globalThis, "DecompressionStream", { value: ZlibDecompressionStream, configurable: true });
}

async function dispatchLocalSecondOpinion(rawArgs: unknown, root: string): Promise<McpToolCallResult> {
  const args = isRecord(rawArgs) ? rawArgs : {};
  const hasPacket = args.packet !== undefined;
  const hasPacketPdfPath = args.packetPdfPath !== undefined;
  if (hasPacket && hasPacketPdfPath) {
    return toolResult({ error: "Provide either packet or packetPdfPath, not both." }, true);
  }
  if (!hasPacket && !hasPacketPdfPath) {
    return toolResult({ error: "Provide either packet or packetPdfPath." }, true);
  }
  if (hasPacketPdfPath && args.input === undefined && args.inputPath === undefined && args.workspace === undefined) {
    return toolResult({ error: "packetPdfPath requires input, inputPath, or workspace." }, true);
  }
  const { packetPdfPath, ...restArgs } = args;
  const resolved = await resolveLocalToolArgs(SECOND_OPINION_TOOL.name, restArgs, root);
  if (!resolved.ok) return toolResult({ error: resolved.error }, true);
  if (!hasPacketPdfPath) {
    return dispatchReasoningTool(SECOND_OPINION_TOOL.name, resolved.args, LOCAL_COMPLEXITY_LIMITS, true);
  }
  const checked = validateLocalFilePath(packetPdfPath, "packetPdfPath");
  if (!checked.ok) return toolResult({ error: checked.error }, true);
  const read = readFileRegularNoFollow(checked.path, MAX_SECOND_OPINION_PDF_BYTES, "packetPdfPath");
  if (!read.ok) return toolResult({ error: read.error }, true);
  ensureDecompressionStream();
  let extracted: Awaited<ReturnType<typeof acroformToFiledPacket>>;
  try {
    extracted = await acroformToFiledPacket(read.bytes);
  } catch {
    extracted = { ok: false, error: "invalid_or_encrypted_pdf" };
  }
  if (!extracted.ok) {
    return toolResult({ code: extracted.error, error: SECOND_OPINION_PDF_ERRORS[extracted.error] }, true);
  }
  const result = dispatchReasoningTool(
    SECOND_OPINION_TOOL.name,
    { ...resolved.args, packet: extracted.packet },
    LOCAL_COMPLEXITY_LIMITS,
    true,
  );
  if (result.isError || !isRecord(result.structuredContent)) return result;
  const readiness = result.structuredContent.amendReadiness;
  return toolResult({
    ...result.structuredContent,
    ...(isAmendReadiness(readiness) && { amendReadiness: readinessFromFormFields(readiness) }),
    extractedFormCount: extracted.extractedFormCount,
    skippedFieldCount: extracted.skippedFieldCount,
    extractedLineCount: extracted.packet.lines.length,
  });
}

export async function dispatchLocalReasoningTool(
  name: string,
  rawArgs: unknown,
  root = defaultWorkspaceRoot(),
): Promise<McpToolCallResult> {
  if (INVESTOR_TOOL_NAMES.has(name)) {
    return dispatchLocalInvestorTool(name, rawArgs, { root });
  }
  if (name === SECOND_OPINION_TOOL.name) {
    return dispatchLocalSecondOpinion(rawArgs, root);
  }
  if (name !== DIFF_RETURNS_TOOL.name) {
    const resolved = await resolveLocalToolArgs(name, rawArgs ?? {}, root);
    if (!resolved.ok) return toolResult({ error: resolved.error }, true);
    const result = dispatchReasoningTool(name, resolved.args, LOCAL_COMPLEXITY_LIMITS, true);
    if (name === "taxharness_check_gaps" && !result.isError && isRecord(rawArgs) && rawArgs.workspace !== undefined) {
      const persisted = persistGapSidecar(rawArgs, root);
      if (!persisted.ok) return toolResult({ error: persisted.error }, true);
      return appendIngestWarningsToGaps(result, rawArgs.workspace, root);
    }
    return result;
  }
  const args = isRecord(rawArgs) ? rawArgs : {};
  const before = await resolveSide(args.before, "before", root);
  if (!before.ok) return toolResult({ error: before.error }, true);
  const after = await resolveSide(args.after, "after", root);
  if (!after.ok) return toolResult({ error: after.error }, true);
  return dispatchReasoningTool(name, { ...args, before: before.side, after: after.side }, LOCAL_COMPLEXITY_LIMITS);
}
