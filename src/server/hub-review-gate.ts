import type { Context } from "hono";
import { extractionReviewReadiness } from "../export/index.js";
import { readHubReturnInput } from "../workspace/hub.js";
import { pendingHubExtractionReviews } from "../workspace/hub-service.js";
import { WORKSPACE_ID_PATTERN } from "../workspace/store.js";
import { guarded } from "./hub-routes.js";

type ExportReview = ReturnType<typeof extractionReviewReadiness>;
type ExportReviewResult = { ok: true; review: ExportReview } | { ok: false; response: Response };

export async function exportReviewGate(c: Context, submitted: { reviewedWarnings?: unknown }): Promise<ExportReviewResult> {
  const id = c.req.query("workspace");
  if (id === undefined) return { ok: true, review: extractionReviewReadiness([]) };
  const outcome = await guarded<ExportReview>(c, (root) => {
    const read = WORKSPACE_ID_PATTERN.test(id) ? readHubReturnInput(root, id) : null;
    if (!read?.ok) return c.json({ error: "not_found" }, 404);
    if (read.value.sidecarError) return c.json({ error: "sidecar_corrupt" }, 422);
    return extractionReviewReadiness(pendingHubExtractionReviews(read.value, submitted));
  });
  return outcome instanceof Response ? { ok: false, response: outcome } : { ok: true, review: outcome };
}
