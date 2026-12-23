import type { DecisionsClientConfig } from "../decisions.js";
import { type ExtractorConfig, rethrowGatewayRedirect } from "../gateway.js";
import type { NativePdfModels } from "../model-routing.js";
import type { CallStage, CallTelemetry } from "../telemetry.js";
import {
  anonymizeDisputeKeys,
  diffNativePages,
  isRecordArrayKey,
  partitionAgreedRows,
  patchKeyOfDispute,
  pickAgreedNativeRead,
} from "./native-pdf-diff.js";
import {
  agreedOnly,
  lostDisputedRecords,
  type Partitions,
  reattachAgreedRows,
  reviewLegibility,
  survivorLoss,
} from "./native-pdf-guards.js";
import { worstLegibility } from "./native-pdf-lock.js";
import { type NormalizedPage, normalizePageToCents } from "./native-pdf-money.js";
import { promoteRecordPageKind } from "./native-pdf-page-kind.js";
import { applyNativePatch, parseNativePatch } from "./native-pdf-patch.js";
import * as prompts from "./native-pdf-prompts.js";
import { NativePageExtractionSchema } from "./native-pdf-schema.js";
import { nativeReturnBudget, retryCorrectionPrompt, transcribe as sendTranscription } from "./native-pdf-transport.js";
import { type NativeDetailGate, type NativePageProfile, type NativeTriageRoute, triageNativePdf } from "./native-pdf-triage.js";
import { lockPassingLots, pureBrokerDetail, verifyLotRowChecksums } from "./native-pdf-verifier.js";

export { type NativeModelEnv, type NativePdfModels, resolveNativePdfModels } from "../model-routing.js";

export function buildNativeExtractorRequestBody(pdfUrl: string, prompt: string, model: string, patch = false): Record<string, unknown> {
  return {
    model,
    temperature: 0,
    max_tokens: 8192,
    messages: [
      { role: "system", content: patch ? prompts.NATIVE_PDF_PATCH_SYSTEM_PROMPT : prompts.NATIVE_PDF_EXTRACT_SYSTEM_PROMPT },
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          { type: "file", file: { filename: "page.pdf", file_data: pdfUrl } },
        ],
      },
    ],
    response_format: { type: "json_object" },
    plugins: [{ id: "file-parser", pdf: { engine: "native" } }],
    provider: { zdr: true },
  };
}

export function parseNativeTranscription(text: string) {
  const wire = NativePageExtractionSchema.parse(JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "")));
  const normalized = normalizePageToCents(wire);
  const issues = normalized.issues.map((issue) => ({ path: issue.path, code: issue.reason }));
  if (issues.length > 0) throw Object.assign(new Error("Invalid printed amount"), { name: "ZodError", issues });
  return { wire, page: normalized.page };
}

function transcribe<T>(
  pdfUrl: string,
  prompt: string,
  model: string,
  stage: CallStage,
  config: ExtractorConfig,
  parse: (text: string) => T,
  patch = false,
) {
  return sendTranscription(buildNativeExtractorRequestBody(pdfUrl, prompt, model, patch), model, stage, config, parse);
}
export interface NativePdfRead {
  pageProfile?: NativePageProfile;
  detailGate?: NativeDetailGate;
  page?: NormalizedPage;
  route: NativeTriageRoute;
  triageConfidence: number;
  telemetry: CallTelemetry[];
  disputes: string[];
  disputeKeys?: string[];
  modelUsed?: string;
}

const RETRYABLE_CANDIDATE_ERRORS: ReadonlySet<string> = new Set(["schema_validation", "invalid_json"]);

export { nativeReturnBudget } from "./native-pdf-transport.js";

type Budget = ReturnType<typeof nativeReturnBudget>;

type Parsed = ReturnType<typeof parseNativeTranscription>;
type Transcription = Awaited<ReturnType<typeof transcribe<Parsed>>>;

async function transcribeCandidate(
  pdfUrl: string,
  prompt: string,
  model: string,
  stage: "extract_a" | "extract_b",
  extractor: ExtractorConfig,
  telemetry: CallTelemetry[],
  budget: Budget,
  retry: { available: boolean },
): Promise<Transcription> {
  let attempt = await transcribe(pdfUrl, prompt, model, stage, extractor, parseNativeTranscription);
  telemetry.push(attempt.telemetry);
  budget.charge(attempt.telemetry);
  extractor.signal?.throwIfAborted();
  if (retry.available && budget.available() && !attempt.result && RETRYABLE_CANDIDATE_ERRORS.has(attempt.telemetry.error ?? "")) {
    retry.available = false;
    attempt = await transcribe(pdfUrl, retryCorrectionPrompt(prompt, attempt.telemetry), model, stage, extractor, parseNativeTranscription);
    telemetry.push(attempt.telemetry);
    budget.charge(attempt.telemetry);
  }
  return attempt;
}

interface ReadInput {
  budget?: Budget;
  maxReturnCostUsd?: number;
  deferDetail?: (resume: () => Promise<NativePdfRead>) => void;
  deferSupplemental?: (resume: () => Promise<NativePdfRead>) => void;
  pdfUrl: string;
  image: string | null;
  context: prompts.ExtractUserPromptContext;
  models: NativePdfModels;
  extractor: ExtractorConfig;
  decisions: DecisionsClientConfig;
  telemetry: CallTelemetry[];
}
export async function readNativePdf(input: ReadInput): Promise<NativePdfRead> {
  const { extractor, decisions, telemetry, models, context, pdfUrl } = input;
  const budget = input.budget ?? nativeReturnBudget(input.maxReturnCostUsd);
  const stopped: NativePdfRead = { route: "extract", triageConfidence: 0, telemetry, disputes: ["return cost limit"] };
  if (!budget.available()) return stopped;
  const triage = await triageNativePdf(input.image, decisions, models.triage);
  if (triage.telemetry) {
    telemetry.push(triage.telemetry);
    budget.charge(triage.telemetry);
  }
  const base: Omit<NativePdfRead, "disputes"> = {
    pageProfile: triage.pageProfile ?? ("other" as const),
    detailGate: "dual_default",
    route: triage.route,
    triageConfidence: triage.confidence,
    telemetry,
  };
  if (triage.route === "skip") return { ...base, disputes: [] };

  const prompt = prompts.buildExtractUserPrompt(context);
  if (!budget.available()) return stopped;
  const detail = triage.route === "extract" && triage.pageProfile === "brokerage_detail";
  const retry = { available: !detail };
  const candidate = async (side: "a" | "b") => {
    const result = await transcribeCandidate(
      pdfUrl,
      prompt,
      side === "a" ? models.extractorA : models.extractorB,
      side === "a" ? "extract_a" : "extract_b",
      extractor,
      telemetry,
      budget,
      retry,
    );
    extractor.signal?.throwIfAborted();
    if (result.telemetry.error === "gateway_redirect") rethrowGatewayRedirect({ code: "UnexpectedRedirect" }, extractor.redirectFence);
    return result;
  };
  const dual = async () => {
    const settled = await Promise.allSettled([candidate("a"), candidate("b")]);
    const [a, b] = settled;
    if (a.status === "rejected") throw a.reason;
    if (b.status === "rejected") throw b.reason;
    return reconcile(a.value, b.value);
  };
  if (triage.route === "extract" && triage.pageProfile === "supplemental_detail" && input.deferSupplemental) {
    input.deferSupplemental(async () => ({
      ...(budget.available() ? await dual() : stopped),
      pageProfile: base.pageProfile,
      detailGate: "supplemental_extracted",
    }));
    return { ...base, detailGate: "supplemental_skipped", disputes: [] };
  }
  if (!detail) return dual();
  const first = await candidate("a");
  const original = first.result?.page;
  const eligible = original && pureBrokerDetail(original);
  base.detailGate = eligible ? "dual_default" : "not_pure";
  let resumed = false;
  const resume = async () => {
    if (resumed) throw new Error("Detail repair already attempted");
    resumed = true;
    if (!budget.available()) return stopped;
    const second = await candidate("b");
    const result = await reconcile(first, second);
    if (eligible && result.page) result.page = lockPassingLots(original, result.page);
    return result;
  };
  if (eligible) {
    const checks = verifyLotRowChecksums(original.capitalLots ?? []);
    if (!checks.failingIndices.length && input.deferDetail) {
      base.detailGate = "no_statement_match";
      input.deferDetail(async () => {
        const result = await resume();
        return { ...result, pageProfile: base.pageProfile, detailGate: result.page ? "deferred_repaired" : "no_statement_match" };
      });
      return { ...base, page: original, disputes: [], modelUsed: models.extractorA };
    }
    if (checks.failingIndices.length) base.detailGate = "row_checksum_fail";
  }
  return resume();

  async function reconcile(a: Transcription, b: Transcription): Promise<NativePdfRead> {
    const disputes = a.result && b.result ? diffNativePages(a.result.page, b.result.page) : ["candidate parse or schema failure"];
    if (triage.route === "illegible_scan" && !disputes.includes("legibility")) disputes.push("legibility");
    const disputeKeys = anonymizeDisputeKeys(disputes, a.result?.page, b.result?.page);
    b.telemetry.shadowDisagreements = disputes.length;
    if (disputes.length > 0) b.telemetry.disputeKeys = disputeKeys;
    const legibilityDisputed = disputes.includes("legibility");
    const dataDisputes = disputes.filter((path) => path !== "legibility");
    const reviewed = (page: NormalizedPage | undefined) => {
      if (!page || !legibilityDisputed) return page;
      return a.result && b.result ? reviewLegibility(page, a.result.page, b.result.page) : { ...page, legibility: "illegible" as const };
    };
    if (a.result && b.result && dataDisputes.length === 0) {
      const { page, source } = pickAgreedNativeRead(a.result.page, b.result.page);
      return {
        ...base,
        page: reviewed(page),
        disputes,
        ...(disputes.length > 0 ? { disputeKeys } : {}),
        modelUsed: source === "a" ? models.extractorA : models.extractorB,
      };
    }

    if (!budget.available()) return stopped;
    const patch = a.result && b.result ? await judgePatch(a.result, b.result, dataDisputes, disputeKeys, input) : undefined;
    const lastTelemetry = telemetry.at(-1);
    if (patch && lastTelemetry) budget.charge(lastTelemetry);
    if (patch && !patch.page)
      return {
        ...base,
        disputes,
        disputeKeys,
        page: agreedOnly(patch.agreed, patch.partitions, patch.flaggedKeys),
        modelUsed: models.escalation,
      };
    if (patch?.page) {
      const page =
        patch.httpFailure || lostDisputedRecords(patch.page, patch.partitions, patch.flaggedKeys)
          ? { ...patch.page, legibility: "illegible" as const }
          : reviewed(patch.page);
      return { ...base, disputes, disputeKeys, page, modelUsed: models.escalation };
    }

    const tie = await transcribe(
      pdfUrl,
      prompts.buildJudgePrompt({
        ...context,
        candidateA: a.result ? JSON.stringify(a.result.wire) : "",
        candidateB: b.result ? JSON.stringify(b.result.wire) : "",
        diffFields: disputes,
      }),
      models.escalation,
      "escalation",
      extractor,
      parseNativeTranscription,
    );
    tie.telemetry.disputeKeys = disputeKeys;
    telemetry.push(tie.telemetry);
    extractor.signal?.throwIfAborted();
    if (tie.telemetry.error === "gateway_redirect") rethrowGatewayRedirect({ code: "UnexpectedRedirect" }, extractor.redirectFence);
    let page: NormalizedPage | undefined = tie.result?.page;
    budget.charge(tie.telemetry);
    if (page) {
      const survivor = a.result?.page ?? b.result?.page;
      page = reviewed(page) ?? page;
      if (survivor && survivorLoss(page, survivor)) page = { ...page, legibility: "illegible" };
      else if (!survivor || diffNativePages(survivor, page).length || (survivor.taxYear !== null && page.taxYear === null))
        page = { ...page, legibility: worstLegibility(page.legibility, "degraded") };
      else page = { ...page, legibility: worstLegibility(page.legibility, survivor.legibility) };
    }
    return { ...base, disputes, disputeKeys, page: page && promoteRecordPageKind(page), modelUsed: page ? models.escalation : undefined };
  }
}
type Candidate = NonNullable<Transcription["result"]>;

interface PatchOutcome {
  httpFailure?: boolean;
  page?: NormalizedPage;
  agreed: NormalizedPage;
  flaggedKeys: string[];
  partitions: Partitions;
  priors?: { a: NormalizedPage; b: NormalizedPage };
}

async function judgePatch(
  a: Candidate,
  b: Candidate,
  disputes: string[],
  disputeKeys: string[],
  input: Parameters<typeof readNativePdf>[0],
): Promise<PatchOutcome | undefined> {
  const mapped = disputes.map(patchKeyOfDispute);
  if (disputes.length === 0 || !mapped.every((key) => key !== undefined)) return undefined;
  const flaggedKeys = [...new Set(mapped)];
  const { extractor, telemetry, models, context, pdfUrl } = input;
  const partitions: Partitions = {};
  for (const key of flaggedKeys) {
    if (!isRecordArrayKey(key)) continue;
    partitions[key] = partitionAgreedRows(key, a.page, b.page);
  }
  const priors =
    flaggedKeys.includes("priorYearForm1040") && a.page.priorYearForm1040 && b.page.priorYearForm1040
      ? { a: a.page, b: b.page }
      : undefined;
  const pick = (wire: Record<string, unknown>, side: "disputedA" | "disputedB") =>
    JSON.stringify(
      Object.fromEntries(
        flaggedKeys.map((key) => {
          const value = wire[key] ?? null;
          const partition = isRecordArrayKey(key) ? partitions[key] : undefined;
          return [key, partition && Array.isArray(value) ? partition[side].map((index) => value[index]) : value];
        }),
      ),
    );
  const call = await transcribe(
    pdfUrl,
    prompts.buildPatchJudgePrompt({
      ...context,
      candidateA: pick(a.wire, "disputedA"),
      candidateB: pick(b.wire, "disputedB"),
      flaggedKeys,
      diffFields: disputes,
    }),
    models.escalation,
    "escalation",
    extractor,
    (text) => parseNativePatch(text, flaggedKeys),
    true,
  );
  call.telemetry.disputeKeys = disputeKeys;
  telemetry.push(call.telemetry);
  extractor.signal?.throwIfAborted();
  if (call.telemetry.error === "gateway_redirect") rethrowGatewayRedirect({ code: "UnexpectedRedirect" }, extractor.redirectFence);
  const agreed = pickAgreedNativeRead(a.page, b.page).page;
  if (call.telemetry.error?.startsWith("http_")) {
    return { httpFailure: true, page: agreedOnly(agreed, partitions, flaggedKeys), agreed, flaggedKeys, partitions, priors };
  }
  if (!call.result) return { agreed, flaggedKeys, partitions, priors };
  try {
    const guarded = reattachAgreedRows(call.result, partitions, priors);
    if (!guarded) throw new SyntaxError("Patch breaks the agreed-record locks");
    const page = promoteRecordPageKind(applyNativePatch(agreed, guarded, flaggedKeys));
    return { page, agreed, flaggedKeys, partitions, priors };
  } catch {
    call.telemetry.ok = false;
    call.telemetry.error = "schema_validation";
    return { agreed, flaggedKeys, partitions, priors };
  }
}
