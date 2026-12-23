import { describe, it } from "vitest";
import { assertPinnedTemplatesAudit } from "../helpers/pdf-visual-integrity-audit.js";

describe("real pinned state templates (batch 1/2)", () => {
  it("audits pinned state PDFs in shard 1/2 on disk with zero fatal visual defects", async (ctx) => {
    await assertPinnedTemplatesAudit(ctx, { scope: "state", shard: { index: 1, count: 2 } });
  }, 120_000);
});
