import { type Context, Hono } from "hono";
import { matchedRoutes } from "hono/route";
import type { AmendmentStateTemplateKey, ExtractionReview, OfficialIrsFormKey, OfficialStateTemplateKey } from "../export/index.js";
import { evaluateExportReadiness, extractionReviewReadiness } from "../export/index.js";
import { mcpRoutes } from "../mcp/core/http.js";
import {
  bodyLimit,
  capRequestBody,
  genericErrorHandler,
  INGEST_MAX_FILE_BYTES,
  ingestLimitsFor,
  localApiGuard,
  parseJsonBody,
  securityHeaders,
} from "../security/index.js";
import { TaxReturnInputSchema } from "../tax/core/schemas.js";
import { handleExportPdf, renderFilingPacketPdf } from "./export-pdf.js";
import { exportReviewGate } from "./hub-review-gate.js";
import {
  type HubEnv,
  handleHubCreate,
  handleHubDelete,
  handleHubDiff,
  handleHubEvents,
  handleHubHouseholdRename,
  handleHubList,
  handleHubPatch,
  handleHubRead,
  handleHubRollForward,
  handleHubWorkpaper,
  handleWorkpaperVerify,
} from "./hub-routes.js";
import { respondToIngest } from "./ingest/index.js";

export interface Env extends HubEnv {
  LOAD_OFFICIAL_IRS_TEMPLATE?: (key: OfficialIrsFormKey, taxYear?: number) => Promise<Uint8Array | undefined>;
  LOAD_OFFICIAL_STATE_TEMPLATE?: (
    key: OfficialStateTemplateKey | AmendmentStateTemplateKey,
    taxYear?: number,
  ) => Promise<Uint8Array | undefined>;
}

type AppContext = Context<{ Bindings: Env }>;

export function createApp() {
  const limits = ingestLimitsFor();
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    const url = new URL(c.req.url);
    if (/^\/mcp\/+$/.test(url.pathname)) {
      url.pathname = "/mcp";
      return app.fetch(new Request(url, c.req.raw), c.env);
    }
    await next();
    return;
  });
  app.use("*", securityHeaders);
  app.onError(genericErrorHandler);
  app.use("*", async (c, next) => {
    const site = c.req.header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin" && site !== "none") return c.json({ error: "forbidden" }, 403);
    await next();
    return;
  });
  app.use("/api/*", async (c, next) => {
    const blocked = c.req.raw.headers.get("host") === null ? null : localApiGuard(c.req.raw);
    if (blocked) return blocked;
    const host = c.req.header("host");
    const origin = c.req.header("origin");
    if (origin !== undefined && origin !== new URL(host ? `http://${host}` : c.req.url).origin) {
      return c.json({ error: "local_origin_forbidden" }, 403);
    }
    if ((c.req.method === "POST" || c.req.method === "PATCH") && matchedRoutes(c).some((route) => route.method === c.req.method)) {
      const expected =
        c.req.path === "/api/ingest"
          ? "multipart/form-data"
          : c.req.path === "/api/hub/workpaper/verify"
            ? "application/zip"
            : "application/json";
      if (c.req.header("content-type")?.split(";")[0]?.trim().toLowerCase() !== expected) {
        return c.json({ error: "unsupported_media_type" }, 415);
      }
    }
    await next();
    return;
  });
  const computeGuard = bodyLimit(limits.maxJsonBodyBytes);
  app.use("/api/calculate", computeGuard);
  app.use("/api/export/*", computeGuard);
  app.use("/api/filed-packet/*", bodyLimit(INGEST_MAX_FILE_BYTES));
  app.use("/api/hub/*", computeGuard);
  app.route("/mcp", mcpRoutes);
  app.get("/health", handleHealth);
  app.post("/api/calculate", handleCalculate);
  app.post("/api/export/sheet", handleExportSheet);
  app.post("/api/export/txf", handleExportTxf);
  app.post("/api/export/pdf", handleExportPdf);
  app.post("/api/ingest", (c) => handleIngest(c, limits));
  app.get("/api/hub/workspaces", handleHubList);
  app.post("/api/hub/workspaces", handleHubCreate);
  app.get("/api/hub/workspaces/:id", handleHubRead);
  app.get("/api/hub/workspaces/:id/diff", handleHubDiff);
  app.get("/api/hub/workspaces/:id/events", handleHubEvents);
  app.patch("/api/hub/workspaces/:id", handleHubPatch);
  app.delete("/api/hub/workspaces/:id", handleHubDelete);
  app.patch("/api/hub/households/:id", handleHubHouseholdRename);
  app.post("/api/hub/workspaces/:id/roll-forward", handleHubRollForward);
  app.post("/api/hub/workspaces/:id/workpaper", (c) =>
    handleHubWorkpaper(c, (inner, input, extractionReviews) => loadFilingPacket(inner.req.url, inner.env, input, extractionReviews)),
  );
  app.post("/api/hub/workpaper/verify", handleWorkpaperVerify);
  return app;
}

export const app = createApp();

async function loadFilingPacket(
  url: string,
  env: Env,
  input: Record<string, unknown>,
  extractionReviews?: readonly ExtractionReview[],
): Promise<{ ok: true; pdf: Uint8Array } | { ok: false; error: string }> {
  const checked = TaxReturnInputSchema.safeParse(input);
  if (!checked.success) return { ok: false, error: "invalid_input" };
  const reviewReadiness = extractionReviews?.length ? extractionReviewReadiness(extractionReviews) : undefined;
  const rendered = await renderFilingPacketPdf(checked.data, {
    env,
    requestUrl: url,
    additionalReasons: reviewReadiness?.reasons,
    manualSteps: reviewReadiness?.manualSteps,
  });
  if (!rendered.ok) return { ok: false, error: rendered.error };
  return { ok: true, pdf: rendered.pdf };
}

function handleHealth(c: AppContext): Response {
  return c.json({ ok: true, service: "taxharness" });
}

async function handleCalculate(c: AppContext): Promise<Response> {
  const parsed = await parseJsonBody(c, TaxReturnInputSchema);
  if (!parsed.ok) return parsed.response;
  const { calculateReturn } = await import("../tax/engine.js");
  return c.json(calculateReturn(parsed.data));
}

async function handleExportSheet(c: AppContext): Promise<Response> {
  const parsed = await parseJsonBody(c, TaxReturnInputSchema);
  if (!parsed.ok) return parsed.response;
  const input = parsed.data;
  const gated = await exportReviewGate(c, input);
  if (!gated.ok) return gated.response;
  const [{ calculateReturn }, { buildFilingTransferSheet }, { ExportReconciliationError, reconcileTransferSheet }] = await Promise.all([
    import("../tax/engine.js"),
    import("../export/transfer-sheet.js"),
    import("../export/index.js"),
  ]);
  const result = calculateReturn(input);
  const gate = evaluateExportReadiness(input, result, {
    mode: "transfer-sheet",
    parsedInput: input,
    additionalReasons: gated.review.reasons,
    manualSteps: gated.review.manualSteps,
  });
  if (!gate.ok) return gate.response;
  const lines = buildFilingTransferSheet(result);
  try {
    reconcileTransferSheet(result, lines);
  } catch (error) {
    if (error instanceof ExportReconciliationError) {
      return c.json({ error: "export_reconciliation_failed", code: error.code, details: error.issues }, 422);
    }
    throw error;
  }
  return c.json({ lines, result, readiness: gate.readiness }, 200, gate.headers);
}

async function handleExportTxf(c: AppContext): Promise<Response> {
  const parsed = await parseJsonBody(c, TaxReturnInputSchema);
  if (!parsed.ok) return parsed.response;
  const input = parsed.data;
  const gated = await exportReviewGate(c, input);
  if (!gated.ok) return gated.response;
  const [{ exportTxf, ExportReconciliationError }, { calculateReturn }] = await Promise.all([
    import("../export/index.js"),
    import("../tax/engine.js"),
  ]);
  const result = calculateReturn(input);
  const gate = evaluateExportReadiness(input, result, {
    mode: "transfer-sheet",
    parsedInput: input,
    additionalReasons: gated.review.reasons,
    manualSteps: gated.review.manualSteps,
  });
  if (!gate.ok) return gate.response;
  let body: string;
  try {
    body = exportTxf(input, result);
  } catch (error) {
    if (error instanceof ExportReconciliationError) {
      return c.json({ error: "export_reconciliation_failed", code: error.code, details: error.issues }, 422);
    }
    throw error;
  }
  return new Response(body, {
    headers: {
      ...gate.headers,
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Disposition": `attachment; filename="taxharness-${parsed.data.taxYear}.txf"`,
    },
  });
}

async function handleIngest(c: AppContext, limits: ReturnType<typeof ingestLimitsFor> = ingestLimitsFor()): Promise<Response> {
  const tooLarge = await capRequestBody(c, limits.maxBodyBytes);
  if (tooLarge) return tooLarge;
  const { finishIngest, ingestErrorResponse, parseIngestForm } = await import("./ingest/index.js");
  const form = await c.req.formData().catch(() => null);
  if (form === null) return c.json({ error: "invalid_form" }, 400);
  const parsed = await parseIngestForm(form, limits);
  if (parsed instanceof Response) return parsed;
  const { docs, options, caseId } = parsed;

  return respondToIngest(c, async (onProgress, signal) => {
    const { ingestDocuments } = await import("../pipeline/index.js");
    let ingested: Awaited<ReturnType<typeof ingestDocuments>>;
    try {
      ingested = await ingestDocuments(docs, caseId, options.taxYear, { ...options, ...limits, onProgress, signal });
    } catch (error) {
      const mapped = ingestErrorResponse(error);
      if (mapped) return mapped;
      throw error;
    }

    return finishIngest(caseId, ingested, signal);
  });
}
