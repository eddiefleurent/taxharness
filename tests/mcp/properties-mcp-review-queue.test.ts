import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { syntheticHouseholds } from "../../scripts/dev/replay-parity.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { workspaceDocumentReadiness } from "../../src/ui/draft/return-state.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { startHeadless } from "../helpers/mcp-headless-client.js";
import { makeRandomReturn, runProperty } from "../helpers/property-harness.js";

const PageSchema = z.object({ document: z.number(), page: z.number(), reason: z.string() });
const GapsSchema = z.object({
  filingReadiness: z.string(),
  blockingReasons: z.array(z.object({ code: z.string() })),
  manualSteps: z.array(z.object({ code: z.string(), message: z.string() })),
  confirmedWarnings: z.array(z.object({ code: z.string(), message: z.string() })),
  reviewQueue: z.array(
    z.object({
      category: z.enum(["blocking", "unread_page", "notice", "manual"]),
      code: z.string(),
      message: z.string(),
      confirmable: z.boolean().optional(),
      fieldPath: z.string().optional(),
      relatedMessages: z.array(z.string()).optional(),
      pages: z.array(PageSchema).optional(),
    }),
  ),
});
type Gaps = z.infer<typeof GapsSchema>;

function checkGaps(input: unknown): Gaps {
  const result = dispatchReasoningTool("taxharness_check_gaps", { input });
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return GapsSchema.parse(JSON.parse(result.content[0]?.text ?? "null"));
}

function browserQueue(input: TaxReturnInput) {
  const result = calculateReturn(input);
  const { readiness } = workspaceDocumentReadiness(input, result, input.state);
  return buildReviewQueue({ input, result, readiness, openFindings: [], audit: [], importWarnings: [] });
}

const codesIn = (items: readonly { category: string; code?: string | undefined }[], ...categories: string[]): string[] =>
  [...new Set(items.flatMap((item) => (item.code && categories.includes(item.category) ? [item.code] : [])))].sort();

function expectParity(raw: unknown) {
  const input = TaxReturnInputSchema.parse(raw);
  const mcp = checkGaps(input);
  const ui = browserQueue(input);
  const codes = mcp.reviewQueue.map((item) => item.code);
  expect(new Set(codes).size).toBe(codes.length);
  expect(codesIn(mcp.reviewQueue, "blocking")).toEqual(codesIn(ui.items, "blocking"));
  expect(codesIn(mcp.reviewQueue, "manual")).toEqual(codesIn(ui.items, "manual"));
  expect(codesIn(mcp.reviewQueue, "notice", "manual")).toEqual(codesIn(ui.items, "notice", "manual"));
  expect(mcp.confirmedWarnings.map((item) => item.code).sort()).toEqual(ui.confirmedWarnings.map((item) => item.code).sort());
  expect(codesIn(mcp.reviewQueue, "blocking")).toEqual([...new Set(mcp.blockingReasons.map((item) => item.code))].sort());
}

const QUEUE_RETURN = {
  taxYear: 2025,
  filingStatus: "mfj",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [
    {
      id: "w2-uncertain",
      owner: "primary",
      ownerUncertain: true,
      employer: "Zebulon Quartz Works",
      box1WagesCents: 6_000_000,
      box2FedWithheldCents: 900_000,
    },
  ],
  form1099SAs: [{ id: "sa-1", payerName: "Zebulon Trust", owner: "primary", box1GrossDistributionCents: 90_000 }],
  adjustmentsToIncomeCents: 20_000,
  scheduleCNetProfitCents: 1_500_000,
  obbbDeductions: { qualifiedAutoLoanInterestCents: 50_000 },
  unreadPages: [
    { document: 3, page: 7, reason: "unverified_read" },
    { document: 1, page: 2, reason: "timeout" },
  ],
};

describe("taxharness_check_gaps review queue", () => {
  it("property: lists each code once under the same category the browser queue gives it", () => {
    for (const household of syntheticHouseholds()) expectParity(household.input);
    runProperty({
      name: "mcp and browser review queues agree",
      baseSeed: 0x5e510b3,
      runs: 40,
      generate: (rng) => ({
        ...makeRandomReturn(rng),
        ...(rng.bool(0.4)
          ? {
              unreadPages: Array.from({ length: rng.int(1, 4) }, (_, page) => ({
                document: rng.int(1, 9),
                page: page + 1,
                reason: "timeout",
              })),
            }
          : {}),
      }),
      check: expectParity,
    });
  });

  it("names every unread page's document and page once and keeps the page list machine-readable", () => {
    const { reviewQueue } = checkGaps(QUEUE_RETURN);
    const unread = reviewQueue.filter((item) => item.category === "unread_page");
    expect(unread).toEqual([
      {
        category: "unread_page",
        code: "UNREAD_PAGE",
        message: "2 unread pages need manual review: document 3 page 7, document 1 page 2.",
        pages: QUEUE_RETURN.unreadPages,
      },
    ]);
    const many = Array.from({ length: 12 }, (_, index) => ({ document: 2, page: index + 1, reason: "timeout" }));
    const [capped] = checkGaps({ ...QUEUE_RETURN, unreadPages: many }).reviewQueue.filter((item) => item.category === "unread_page");
    expect(capped?.pages).toEqual(many);
    expect(capped?.message).toContain("7 more in pages");
  });

  it("keeps blocking over the same-code notice without dropping the notice's detail", () => {
    const { reviewQueue } = checkGaps(QUEUE_RETURN);
    const extraction = reviewQueue.filter((item) => item.code === "EXTRACTION_FAILED");
    expect(extraction.map((item) => item.category)).toEqual(["blocking"]);
    const text = [extraction[0]?.message, ...(extraction[0]?.relatedMessages ?? [])].join(" ");
    expect(text).toContain("Page 7 of document 3");
    expect(text).toContain("Page 2 of document 1");
  });

  it("adds manual steps with their readiness text and leaves the existing fields in place", () => {
    const gaps = checkGaps(QUEUE_RETURN);
    const blocking = new Set(gaps.blockingReasons.map((item) => item.code));
    const steps = gaps.manualSteps.filter((step) => !blocking.has(step.code));
    expect(steps.length).toBeGreaterThan(0);
    for (const step of steps) expect(gaps.reviewQueue).toContainEqual(expect.objectContaining({ category: "manual", ...step }));
  });

  it("redacts names in every queue message", () => {
    const raw = dispatchReasoningTool("taxharness_check_gaps", { input: QUEUE_RETURN }).content[0]?.text ?? "";
    expect(raw).not.toContain("Zebulon");
  });
});

describe("guided review without a browser", () => {
  it("clears unread pages, W-2 owner and confirmable warnings from the queue one call at a time", async () => {
    const dir = await mkdtemp(join(tmpdir(), "taxharness-review-queue-"));
    const calls: string[] = [];
    try {
      const client = await startHeadless(dir, calls);
      try {
        expect(client.advertisedBridgeTools).toEqual([]);
        const workspace = "guided-review";
        await client.call("taxharness_workspace_open", { workspace, input: QUEUE_RETURN });
        const queue = async () => GapsSchema.parse(await client.call("taxharness_check_gaps", { workspace }));
        const start = await queue();
        expect(start.filingReadiness).toBe("draft");
        const blockers = codesIn(start.reviewQueue, "blocking");
        expect(blockers).toEqual(
          expect.arrayContaining(["EXTRACTION_FAILED", "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED", "W2_OWNER_UNCONFIRMED"]),
        );

        const pages = start.reviewQueue.find((item) => item.category === "unread_page")?.pages;
        await client.call("taxharness_workspace_confirm", { workspace, resolveUnreadPages: pages });
        const afterPages = await queue();
        expect(codesIn(afterPages.reviewQueue, "unread_page")).toEqual([]);
        expect(codesIn(afterPages.reviewQueue, "blocking")).toEqual(blockers.filter((code) => code !== "EXTRACTION_FAILED"));

        await client.call("taxharness_workspace_confirm", { workspace, confirmW2Owners: [{ index: 0, owner: "spouse" }] });
        const afterOwner = await queue();
        expect(codesIn(afterOwner.reviewQueue, "blocking")).not.toContain("W2_OWNER_UNCONFIRMED");

        const confirmable = afterOwner.reviewQueue
          .filter((item) => item.category === "blocking" && item.confirmable)
          .map((item) => item.code);
        expect(confirmable).toContain("FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");
        await client.call("taxharness_workspace_confirm", { workspace, confirmWarnings: confirmable });
        const done = await queue();
        expect(codesIn(done.reviewQueue, "blocking")).toEqual([]);
        expect(done.filingReadiness).toBe("ready");
        expect(done.confirmedWarnings.map((item) => item.code).sort()).toEqual([...confirmable].sort());
        expect(done.reviewQueue.some((item) => confirmable.includes(item.code))).toBe(false);
        expect(codesIn(done.reviewQueue, "manual").length).toBeGreaterThan(0);
        const validated = await client.call("taxharness_validate", { workspace });
        expect(validated.filingReadiness).toBe("ready");
        expect(calls.some((name) => name.startsWith("taxharness_ui_bridge_"))).toBe(false);
      } finally {
        await client.stop();
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
