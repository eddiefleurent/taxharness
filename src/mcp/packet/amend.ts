import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { hasOfficialAcroFormTemplates, SUPPORTED_ACROFORM_YEARS } from "../../export/acroform-years.js";
import {
  buildAmendmentBlockedPayload,
  fill1040XDraft,
  generateAmendmentPacket,
  mapAmendmentExportError,
  preflightAmendmentExport,
} from "../../export/index.js";
import { stripRootSchema } from "../../pipeline/input/parse-input.js";
import { calculateReturn } from "../../tax/engine.js";
import {
  AmendmentSchema,
  AuditInputSchema,
  calculateAmendment,
  type FiledValues,
  FiledValuesSchema,
  hasUnresolvedW2Owners,
  markUnresolvedW2Owners,
} from "../../tax/index.js";
import { errorCode, isRecord, readFileRegularNoFollow, validateOutputDir } from "../../workspace/fs-safe.js";
import { attachBlockerFieldPaths } from "../core/input-diagnostics.js";
import { INTENT_SCHEMA_PROPERTY } from "../core/intent.js";
import { LEGACY_FILED_VALUE_KEYS, toolResult } from "../core/result.js";
import { extractionReviewReasons, pendingExtractionReviews } from "../core/review-queue.js";
import { collectCallerLabels, createDiagnosticSanitizer, sanitizeDiagnostics, sanitizeIssues } from "../core/sanitize.js";
import { cleanupWrittenFiles, writePdfExclusive } from "../io/local-fs.js";
import { AMENDMENT_HINT } from "./amend-hint.js";
import { isTemplateFailureError, LocalTemplateError, templateErrorMessage } from "./template-error.js";

const taxInput = { type: "object" };
const amount = { type: "integer", minimum: 0 };
const filedValueProperty = { type: "object" };
const FILED_VALUE_KEYS = ["filedValues", ...LEGACY_FILED_VALUE_KEYS] as const;
const FILED_VALUE_KEY_SET = new Set<string>(FILED_VALUE_KEYS);
export const amendmentSchema = {
  type: "object",
  additionalProperties: false,
  required: ["amendment"],
  oneOf: [{ required: ["input"] }, { required: ["inputPath"] }, { required: ["workspace"] }],
  properties: {
    input: taxInput,
    inputPath: { type: "string" },
    workspace: { type: "string" },
    intent: INTENT_SCHEMA_PROPERTY,
    outputDir: { type: "string" },
    packet: { type: "boolean" },
    filedValues: filedValueProperty,
    amendment: {
      type: "object",
      additionalProperties: false,
      required: ["original", "previouslyAdjusted", "paidCents", "overpaymentCents", "reason", "confirmed"],
      properties: {
        original: taxInput,
        adjusted: taxInput,
        previouslyAdjusted: { type: "boolean" },
        paidCents: amount,
        overpaymentCents: amount,
        statePayments: { type: "object", description: "{ST:{paidCents,overpaymentCents}}; required per changed state for packet:true" },
        filedValues: filedValueProperty,
        reason: { type: "string", enum: ["income", "deductions", "credits", "payments", "other"] },
        confirmed: { type: "boolean", const: true },
      },
    },
  },
};

function pickFirstDefined(record: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) if (record[key] !== undefined) return record[key];
  return undefined;
}

function unwrapFiledValues(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  if (raw.values !== undefined) return raw.values;
  if (isRecord(raw.body) && raw.body.values !== undefined) return raw.body.values;
  return raw;
}

function archiveBody(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw)) return null;
  if (isRecord(raw.body)) return raw.body;
  return raw;
}

function stripFiledValueKeys(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) if (!FILED_VALUE_KEY_SET.has(key)) out[key] = value;
  return out;
}

function extractAmendment(raw: Record<string, unknown>): { amendment: unknown; source: unknown } {
  const topLevel = pickFirstDefined(raw, FILED_VALUE_KEYS);
  const rawAmendment = raw.amendment;
  if (!isRecord(rawAmendment)) return { amendment: rawAmendment, source: topLevel };
  const nested = pickFirstDefined(rawAmendment, FILED_VALUE_KEYS);
  const source = topLevel !== undefined ? topLevel : nested;
  const cleaned = stripFiledValueKeys(rawAmendment);
  if (cleaned.original === undefined && source !== undefined) {
    const body = archiveBody(source);
    if (body && body.input !== undefined) cleaned.original = body.input;
  }
  if (isRecord(cleaned.original)) cleaned.original = stripRootSchema(cleaned.original);
  if (isRecord(cleaned.adjusted)) cleaned.adjusted = stripRootSchema(cleaned.adjusted);
  return { amendment: cleaned, source };
}

function resolveFiledValues(
  raw: unknown,
  taxYear: number,
  labels: readonly string[],
): { ok: true; values?: FiledValues } | { ok: false; error: string; issues?: Array<{ path: string; message: string }> } {
  if (raw === undefined) return { ok: true };
  const body = archiveBody(raw);
  if (body && typeof body.taxYear === "number" && body.taxYear !== taxYear) {
    return { ok: false, error: "Filed values tax year must match the corrected return." };
  }
  const parsed = FiledValuesSchema.safeParse(unwrapFiledValues(raw));
  if (!parsed.success) {
    return {
      ok: false,
      error: "Invalid filedValues: supply frozen filed Form 1040-X baseline values.",
      issues: sanitizeIssues(
        parsed.error.issues.map((issue) => ({ path: ["filedValues", ...issue.path].join("."), message: issue.message })),
        labels,
      ),
    };
  }
  return { ok: true, values: parsed.data };
}

const DEFAULT_PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function loadTemplateManifest(taxYear: number, packageRoot = DEFAULT_PACKAGE_ROOT): { year: number; bytes: Uint8Array } {
  const fallbackYear = SUPPORTED_ACROFORM_YEARS.at(-1) ?? 2025;
  const safeYear = Number.isInteger(taxYear) && taxYear >= 2000 && taxYear <= 2100 ? taxYear : fallbackYear;
  const years = safeYear === fallbackYear ? [safeYear] : [safeYear, fallbackYear];
  for (const year of years) {
    const candidates = [
      join(packageRoot, "scripts", "dev", `forms-${year}.sha256`),
      join(packageRoot, "dist", "forms", `forms-${year}.sha256`),
    ];
    for (const candidate of candidates) {
      const read = readFileRegularNoFollow(candidate, 100_000, "template manifest");
      if (read.ok) return { year, bytes: read.bytes };
      if (read.code !== "ENOENT")
        throw new LocalTemplateError("Official IRS template pins could not be read locally. Run make fetch-forms.");
    }
  }
  throw new LocalTemplateError("Official IRS template pins are missing locally. Run make fetch-forms.");
}

function packetTemplates(taxYear: number, templatesDir?: string, packageRoot = DEFAULT_PACKAGE_ROOT) {
  const fallbackYear = SUPPORTED_ACROFORM_YEARS.at(-1) ?? 2025;
  const manifest = loadTemplateManifest(taxYear, packageRoot);
  const pins = new Map<string, string>();
  for (const line of new TextDecoder().decode(manifest.bytes).split(/\r?\n/)) {
    const [hash, file] = line.trim().split(/\s+/);
    if (hash && file && /^(?:f[a-z0-9]+|states\/[a-z0-9_]+)\.pdf$/.test(file)) pins.set(file, hash);
  }
  return async (key: string) => {
    const file = `${key}.pdf`;
    const hash = pins.get(file);
    if (!hash) return undefined;
    const dirs =
      templatesDir !== undefined
        ? [templatesDir]
        : [
            join(packageRoot, "assets", "forms", String(manifest.year)),
            join(packageRoot, "dist", "forms", String(manifest.year)),
            ...(key === "f1040x" && manifest.year !== fallbackYear
              ? [join(packageRoot, "assets", "forms", String(fallbackYear)), join(packageRoot, "dist", "forms", String(fallbackYear))]
              : []),
          ];
    for (const dir of dirs) {
      const template = readFileRegularNoFollow(join(dir, file), 15_000_000, "official template");
      if (!template.ok) {
        if (template.code === "ENOENT") continue;
        throw new LocalTemplateError(`Official IRS template ${file} could not be loaded safely. Run make fetch-forms.`);
      }
      if (createHash("sha256").update(template.bytes).digest("hex") !== hash) {
        throw new LocalTemplateError(`Official IRS template ${file} failed integrity verification. Run make fetch-forms.`);
      }
      return template.bytes;
    }
    return undefined;
  };
}

function createScopedTemplateLoader(taxYear: number, templatesDir?: string, packageRoot?: string) {
  const loadTemplate = packetTemplates(taxYear, templatesDir, packageRoot);
  return hasOfficialAcroFormTemplates(taxYear) ? loadTemplate : async (key: string) => (key === "f1040x" ? loadTemplate(key) : undefined);
}

async function saveDraft(dir: string, file: string, bytes: Uint8Array, written: string[]) {
  const check = validateOutputDir(dir);
  if (!check.ok) throw new Error(check.error);
  await mkdir(check.dir, { recursive: true, mode: 0o700 });
  const target = validateOutputDir(check.dir);
  if (!target.ok) throw new Error(target.error);
  writePdfExclusive(join(target.dir, file), bytes, written);
}

function collectAmendLabels(sources: readonly unknown[], extraLabels: readonly string[] = []): string[] {
  const labelSet = new Set<string>(extraLabels.filter((label) => label.trim().length >= 2));
  for (const source of sources) collectCallerLabels(source, labelSet);
  return [...labelSet].sort((a, b) => b.length - a.length);
}

function amendmentSanitizer(sources: readonly unknown[], extraLabels: readonly string[] = []): (text: string) => string {
  return createDiagnosticSanitizer(collectAmendLabels(sources, extraLabels));
}

export async function amendReturn(
  args: Record<string, unknown>,
  options?: { templatesDir?: string; packageRoot?: string; generatePacket?: typeof generateAmendmentPacket },
) {
  const written: string[] = [];
  const pathLabels = typeof args.outputDir === "string" ? [args.outputDir] : [];
  const callerLabels = collectAmendLabels([args.input, args.amendment], pathLabels);
  try {
    const reviewSource = args.input;
    const rawInput = isRecord(args.input) ? stripRootSchema(args.input) : args.input;
    const allowedKeys = ["input", "amendment", "outputDir", "packet", ...FILED_VALUE_KEYS];
    if (Object.keys(args).some((k) => !allowedKeys.includes(k))) {
      return toolResult({ error: "Supply the corrected return input and amendment details." }, true);
    }
    const input = AuditInputSchema.safeParse(rawInput);
    if (!input.success) {
      return toolResult(
        {
          error: "Invalid corrected return input.",
          issues: sanitizeIssues(
            input.error.issues.map((issue) => ({ path: ["input", ...issue.path].join("."), message: issue.message })),
            callerLabels,
          ),
        },
        true,
      );
    }
    if (args.packet !== undefined && typeof args.packet !== "boolean") return toolResult({ error: "packet must be a boolean." }, true);
    const extracted = extractAmendment(args);
    const reviewReasons = extractionReviewReasons(pendingExtractionReviews(reviewSource, input.data));
    const frozen = resolveFiledValues(extracted.source, input.data.taxYear, callerLabels);
    if (!frozen.ok) {
      return toolResult({ error: frozen.error, ...(frozen.issues ? { issues: frozen.issues } : {}) }, true);
    }
    const amendment = extracted.amendment;
    const parsedAmendment = AmendmentSchema.safeParse(amendment);
    if (!parsedAmendment.success) {
      return toolResult(
        {
          error: "Invalid amendment details.",
          hint: AMENDMENT_HINT,
          issues: sanitizeIssues(
            parsedAmendment.error.issues.map((issue) => ({ path: ["amendment", ...issue.path].join("."), message: issue.message })),
            callerLabels,
          ),
        },
        true,
      );
    }
    if (args.packet === true) {
      const dir = validateOutputDir(args.outputDir);
      if (!dir.ok) return toolResult({ error: dir.error }, true);
      if (hasUnresolvedW2Owners(rawInput)) markUnresolvedW2Owners(input.data);
      const preflight = preflightAmendmentExport(input.data, amendment, reviewReasons);
      if (!preflight.ok) {
        const sanitize = amendmentSanitizer([args.input, preflight.gate.input, preflight.gate.baseline], [...pathLabels, dir.dir]);
        return toolResult(
          buildAmendmentBlockedPayload(preflight, (items) => attachBlockerFieldPaths(sanitizeDiagnostics(items, sanitize)), "packet"),
          true,
        );
      }
      const g = preflight.gate;
      const preview = calculateAmendment(input.data, amendment, (c) => (c === input.data ? g.after : g.before), frozen.values);
      const missingStates = preview.states
        .filter((s) => s.changed && s.settlement !== null && !Object.hasOwn(parsedAmendment.data.statePayments ?? {}, s.code))
        .filter((s) => preview.warnings.some((w) => w.startsWith(`Missing amendment.statePayments.${s.code}:`)))
        .map((s) => s.code);
      if (missingStates.length > 0) {
        const needed = missingStates.map((st) => `amendment.statePayments.${st} = { paidCents, overpaymentCents }`).join("; ");
        const message = `Packet 1040-X export blocked: missing prior state payment history for changed state(s) ${missingStates.join(", ")}. Provide ${needed} (even if both are 0).`;
        return toolResult({ error: "missing_state_payments", missingStates, message }, true);
      }
      const scopedTemplateLoader = createScopedTemplateLoader(input.data.taxYear, options?.templatesDir, options?.packageRoot);
      const packet = "f1040x-packet.pdf";
      const runPacket = options?.generatePacket ?? generateAmendmentPacket;
      const { pdf, report, forms, removedForms, warnings, manualSteps, pageCount, statePackets } = await runPacket(
        input.data,
        amendment,
        scopedTemplateLoader,
        frozen.values,
      );
      await saveDraft(dir.dir, packet, pdf, written);
      const writtenStates = [];
      for (const statePacket of statePackets) {
        await saveDraft(dir.dir, statePacket.filename, statePacket.pdf, written);
        writtenStates.push({
          code: statePacket.code,
          packet: statePacket.filename,
          path: join(dir.dir, statePacket.filename),
          tier: statePacket.tier,
          filingMode: statePacket.filingMode,
          formName: statePacket.formName,
          templateKeys: statePacket.templateKeys,
          fallback: statePacket.fallback,
          ...(statePacket.fallbackReason ? { fallbackReason: statePacket.fallbackReason } : {}),
          pageCount: statePacket.pageCount,
          checklist: statePacket.checklist,
          warnings: statePacket.warnings,
        });
      }
      return toolResult({
        packet,
        path: join(dir.dir, packet),
        report,
        forms,
        removedForms,
        warnings,
        manualSteps,
        pageCount,
        ...(writtenStates.length ? { statePackets: writtenStates } : {}),
        notice: "Draft only. Review the checklist, complete all missing details and attach supporting documents. Nothing filed.",
      });
    }
    if (hasUnresolvedW2Owners(rawInput)) markUnresolvedW2Owners(input.data);
    const draft = "f1040x-draft.pdf";
    let dirPath: string | undefined;
    if (args.outputDir !== undefined) {
      const dir = validateOutputDir(args.outputDir);
      if (!dir.ok) return toolResult({ error: dir.error }, true);
      dirPath = dir.dir;
      const preflight = preflightAmendmentExport(input.data, amendment, reviewReasons);
      if (!preflight.ok) {
        const sanitize = amendmentSanitizer([args.input, preflight.gate.input, preflight.gate.baseline], [...pathLabels, dir.dir]);
        return toolResult(
          buildAmendmentBlockedPayload(preflight, (items) => attachBlockerFieldPaths(sanitizeDiagnostics(items, sanitize)), "draft"),
          true,
        );
      }
    }
    const report = calculateAmendment(input.data, amendment, calculateReturn, frozen.values);
    if (dirPath !== undefined) {
      const scopedTemplateLoader = createScopedTemplateLoader(input.data.taxYear, options?.templatesDir, options?.packageRoot);
      const template = await scopedTemplateLoader("f1040x");
      if (!template) return toolResult({ error: "Official IRS template f1040x.pdf is missing locally. Run make fetch-forms." }, true);
      const bytes = await fill1040XDraft(template, report);
      await saveDraft(dirPath, draft, bytes, written);
    }
    return toolResult({
      report,
      ...(written.length && dirPath !== undefined ? { draft, path: join(dirPath, draft) } : {}),
      notice: "Draft only. Complete and verify the form and attach the corrected return and supporting schedules. Nothing filed.",
    });
  } catch (error) {
    cleanupWrittenFiles(written);
    if (error instanceof LocalTemplateError) return toolResult({ error: error.message }, true);
    if (isTemplateFailureError(error)) {
      return toolResult({ error: templateErrorMessage("Required official IRS PDF template is missing or invalid locally.") }, true);
    }
    const code = errorCode(error);
    if (code === "EEXIST") return toolResult({ error: "Output file already exists in outputDir; refusing to overwrite." }, true);
    if (code === "ELOOP") return toolResult({ error: "Symlink rejected while writing amendment output." }, true);
    if (code === "EACCES" || code === "EPERM") return toolResult({ error: "Permission denied writing amendment output." }, true);
    if (error instanceof z.ZodError) {
      return toolResult(
        {
          error: "Invalid amendment input.",
          issues: sanitizeIssues(
            error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message })),
            callerLabels,
          ),
        },
        true,
      );
    }
    const sanitize = amendmentSanitizer([args.input, args.amendment], pathLabels);
    const mapped = mapAmendmentExportError(error, sanitize);
    if (mapped) return toolResult(mapped.payload, true);
    if (args.packet === true)
      return toolResult(
        { error: "Packet blocked. Check filing readiness, amendment history, pinned templates and unused output destination." },
        true,
      );
    return toolResult(
      {
        error:
          "Unable to prepare amendment. Verify the matching tax-year baseline, payment history, confirmed details and unused output destination.",
      },
      true,
    );
  }
}
