import { describe, expect, it, vi } from "vitest";
import type { PageAuditRecord, RecordSources } from "../../src/pipeline/ingest.js";
import { INGEST_STREAM_TYPE } from "../../src/pipeline/types.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  createInitialReturnDocument,
  INITIAL_RETURN_DOCUMENT,
  type ReturnDocumentAction,
  type ReturnDocumentState,
  reduceReturnDocument,
  returnDocumentView,
} from "../../src/ui/draft/return-state.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { requestPdfExport } from "../../src/ui/shared/api.js";
import { isAbortError } from "../../src/ui/shared/async-guard.js";
import { buildIngestForm, IngestRequestError, requestIngest } from "../../src/ui/upload/ingest-request.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

describe("Async UI request resilience & CaseAuditQueue isolation", () => {
  it("Property UI-8: requestIngest and requestPdfExport handle 5xx HTML/malformed bodies and AbortSignal cleanly", async () => {
    await runAsyncProperty({
      name: "http 5xx malformed body resilience",
      runs: 20,
      baseSeed: 0x3100_0008,
      generate: (rng) => ({
        status: rng.pick([402, 429, 500, 502, 503, 504] as const),
        body: rng.pick([
          "<html>Bad Gateway</html>",
          "",
          "not-json",
          JSON.stringify({ error: "invalid_document" }),
          JSON.stringify({ error: "zip_unsafe" }),
        ]),
      }),
      check: async ({ status, body }) => {
        vi.stubGlobal(
          "fetch",
          vi.fn(async () => new Response(body, { status, headers: { "Content-Type": "text/html" } })),
        );
        const form = buildIngestForm({ taxYear: 2025, filingStatus: "mfj", state: "NC" }, { primary: "", spouse: "" }, [
          new File(["a"], "w2.pdf"),
        ]);
        const code = body.includes("invalid_document") ? "invalid_document" : body.includes("zip_unsafe") ? "zip_unsafe" : null;
        const rejected = await requestIngest(form, () => undefined).then(
          () => null,
          (error: unknown) => error,
        );
        expect(rejected).toBeInstanceOf(IngestRequestError);
        expect((rejected as IngestRequestError).code).toBe(code);
        expect((rejected as IngestRequestError).message).toSatisfy((m: string) => m.length > 10 && !m.includes("HTTP"));

        const pdf = await requestPdfExport(SAMPLE_2025_INPUT, false);
        expect(pdf.ok).toBe(false);
        if (!pdf.ok) expect(pdf.error).toSatisfy((e: string) => e.length > 0 && !e.includes("undefined"));
      },
    });

    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      expect(init?.signal).toBe(controller.signal);
      throw new DOMException("aborted", "AbortError");
    });
    vi.stubGlobal("fetch", fetchMock);
    controller.abort();
    const form = new FormData();
    await expect(requestIngest(form, () => undefined, controller.signal)).rejects.toSatisfy(isAbortError);

    const sampleResult = calculateReturn(SAMPLE_2025_INPUT);
    const trailingStream = `\n{"type":"heartbeat"}\n\n{"type":"result","status":200,"data":${JSON.stringify({ taxInput: SAMPLE_2025_INPUT, result: sampleResult })}}`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(trailingStream, { headers: { "Content-Type": `${INGEST_STREAM_TYPE}; charset=utf-8` } })),
    );
    const parsed = await requestIngest(form, () => undefined, undefined);
    expect(parsed.taxInput.taxYear).toBe(2025);
  });

  it("Property UI-9: ReturnDocumentState enforces atomic replace/clear resets, reviewVersion monotonicity, and conservation", () => {
    const sampleResult = calculateReturn(SAMPLE_2025_INPUT);
    const altInput = { ...SAMPLE_2025_INPUT, filingStatus: "single" as const };
    const altResult = calculateReturn(altInput);
    const sampleFile = new File(["pdf"], "w2.pdf", { type: "application/pdf" });
    const sampleAudit = [{ filename: "w2.pdf", pageIndex: 0 }] as unknown as PageAuditRecord[];
    const sampleRecords: RecordSources = {
      w2s: { 0: { uploadIndex: 0, physicalPage: 1 } },
      form1099Ints: {},
      form1099Divs: {},
      capitalLots: {},
    };
    const altRecords: RecordSources = {
      w2s: { 0: { uploadIndex: 0, physicalPage: 2 } },
      form1099Ints: {},
      form1099Divs: {},
      capitalLots: {},
    };

    runProperty({
      name: "return document reducer invariants",
      runs: 120,
      baseSeed: 0x3100_0009,
      generate: (rng) => ({
        startLoaded: rng.bool(),
        steps: Array.from({ length: rng.int(12, 36) }, () => ({
          kind: rng.pick([
            "replace",
            "clear",
            "undo",
            "redo",
            "set_result",
            "apply_calculation",
            "confirm_finding",
            "update_record_sources",
          ] as const),
          withResult: rng.bool(),
          withSources: rng.bool(),
          withAudit: rng.bool(),
          withWarnings: rng.bool(),
          costUsd: rng.pick([0, 0.02, 0.15] as const),
          alt: rng.bool(),
          key: rng.pick(["w2-0-owner", "w2-0-state", "page-0-1"] as const),
          context: rng.pick(["ctx-a", "ctx-b"] as const),
        })),
      }),
      check: ({ startLoaded, steps }) => {
        let state: ReturnDocumentState = startLoaded
          ? createInitialReturnDocument({ taxInput: SAMPLE_2025_INPUT, result: sampleResult, confirmations: { "w2-0-owner": "ctx-a" } })
          : INITIAL_RETURN_DOCUMENT;

        for (const step of steps) {
          const prev = state;
          const prevConfirmSnapshot = prev.kind === "loaded" ? { ...prev.confirmations } : null;
          let action: ReturnDocumentAction;
          if (step.kind === "replace") {
            action = {
              type: "replace",
              taxInput: step.alt ? altInput : SAMPLE_2025_INPUT,
              result: step.withResult ? (step.alt ? altResult : sampleResult) : null,
              ...(step.withAudit ? { audit: sampleAudit } : {}),
              ...(step.withSources ? { importSources: { files: [sampleFile], records: sampleRecords } } : {}),
              ...(step.withWarnings ? { importWarnings: [{ filename: "w2.pdf", message: "Truncated" }] } : {}),
              totalCostUsd: step.costUsd,
            };
          } else if (step.kind === "clear" || step.kind === "undo" || step.kind === "redo") action = { type: step.kind };
          else if (step.kind === "set_result") action = { type: "set_result", result: step.alt ? altResult : sampleResult };
          else if (step.kind === "apply_calculation")
            action = {
              type: "apply_calculation",
              taxInput: step.alt ? altInput : SAMPLE_2025_INPUT,
              result: step.alt ? altResult : sampleResult,
            };
          else if (step.kind === "confirm_finding") action = { type: "confirm_finding", key: step.key, context: step.context };
          else action = { type: "update_record_sources", records: step.alt ? altRecords : sampleRecords };

          state = reduceReturnDocument(prev, action);
          expect(state.reviewVersion).toBeGreaterThanOrEqual(prev.reviewVersion);
          if (prev.kind === "loaded") expect(prev.confirmations).toEqual(prevConfirmSnapshot);

          if (action.type === "replace") {
            expect(state).toEqual({
              kind: "loaded",
              reviewVersion: prev.reviewVersion + 1,
              taxInput: action.taxInput,
              result: action.result,
              past: [],
              future: [],
              previousResult: null,
              previousInput: undefined,
              audit: action.audit ?? [],
              ...(action.importSources ? { importSources: action.importSources } : {}),
              confirmations: {},
              importWarnings: action.importWarnings ?? [],
              totalCostUsd: action.totalCostUsd ?? 0,
              isSample: false,
            });
          } else if (action.type === "clear") {
            expect(state.kind).toBe("empty");
            expect(state.reviewVersion).toBe(prev.kind === "loaded" ? prev.reviewVersion + 1 : prev.reviewVersion);
            if (prev.kind === "empty") expect(state).toBe(prev);
            expect(returnDocumentView(state)).toMatchObject({
              taxInput: null,
              result: null,
              previousResult: null,
              previousInput: undefined,
              audit: [],
              importSources: undefined,
              confirmations: {},
              importWarnings: [],
              totalCostUsd: null,
            });
          } else if (prev.kind === "empty") {
            expect(state).toBe(prev);
          } else if (action.type === "undo" || action.type === "redo") {
            expect(state.reviewVersion).toBe(prev.reviewVersion);
            const src = action.type === "undo" ? prev.past : prev.future;
            if (src.length === 0) expect(state).toBe(prev);
            else {
              expect(state).toMatchObject({ taxInput: src.at(-1), result: null, confirmations: {} });
              if (state.kind !== "loaded") throw new Error("History navigation must preserve the loaded document");
              const expectedSnapshot = prev.result ? [prev.taxInput, prev.result] : [prev.previousInput, prev.previousResult];
              expect([state.previousInput, state.previousResult]).toEqual(expectedSnapshot);
            }
          } else if (action.type === "set_result") {
            expect(state).toEqual({ ...prev, result: action.result });
          } else if (action.type === "apply_calculation") {
            const changed = action.taxInput !== prev.taxInput && JSON.stringify(action.taxInput) !== JSON.stringify(prev.taxInput);
            const supersedesCalculation = prev.result !== null && prev.result !== action.result;
            expect(state).toEqual({
              ...prev,
              taxInput: action.taxInput,
              result: action.result,
              confirmations: {},
              past: changed ? [...prev.past, prev.taxInput].slice(-50) : prev.past,
              future: changed ? [] : prev.future,
              previousResult: supersedesCalculation ? prev.result : prev.previousResult,
              previousInput: supersedesCalculation ? prev.taxInput : prev.previousInput,
            });
          } else if (action.type === "confirm_finding") {
            expect(state).toEqual({ ...prev, confirmations: { ...prev.confirmations, [action.key]: action.context } });
            expect(reduceReturnDocument(state, action)).toBe(state);
          } else if (action.type === "update_record_sources") {
            if (!prev.importSources) expect(state).toBe(prev);
            else expect(state).toEqual({ ...prev, importSources: { ...prev.importSources, records: action.records } });
          }
        }
      },
    });
  });
});
