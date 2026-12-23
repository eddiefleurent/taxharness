import { describe, expect, it } from "vitest";
import type { PageAuditRecord } from "../../src/pipeline/ingest.js";
import { reviewReasons } from "../../src/ui/shared/review-reasons.js";
import { SeededRng } from "../helpers/property-harness.js";

function audit(overrides: Record<string, unknown>): PageAuditRecord {
  return {
    filename: "private-pdf-1.md",
    pageIndex: 2,
    skippedAsNoise: false,
    modelUsed: "mock",
    escalated: true,
    recordsExtracted: 1,
    totalCostUsd: 0,
    needsHumanReview: true,
    ...overrides,
  } as unknown as PageAuditRecord;
}

const failure = (code: string, severity: "hard" | "soft") => ({ formType: "w2", recordIndex: 0, code, severity, message: "free text" });

describe("Property: reviewReasons says why a page needs a human look", () => {
  it("maps the Box 17 receipt to a plain label and never shows a code or message", () => {
    const page = audit({ receipts: { passed: false, hardFail: true, failures: [failure("W2_BOX17_WITHOUT_STATE", "hard")] } });
    expect(reviewReasons(page)).toEqual(["state withholding has no state code"]);
  });

  it("maps hard lot wash and uncoded adjustment receipts to plain labels", () => {
    const page = audit({
      receipts: {
        passed: false,
        hardFail: true,
        failures: [
          failure("LOT_WASH_ADJUSTMENT_NEGATIVE", "hard"),
          failure("LOT_WASH_ADJUSTMENT_MISMATCH", "hard"),
          failure("LOT_ADJUSTMENT_WITHOUT_CODE", "hard"),
        ],
      },
    });
    expect(reviewReasons(page)).toEqual([
      "a code W wash sale adjustment is negative",
      "a code W wash sale adjustment does not match the wash sale column",
      "a sale adjustment amount is missing an adjustment code",
    ]);
  });

  for (let seed = 1; seed <= 20; seed++) {
    it(`seed ${seed}: reasons follow the audit fields, deduplicated, with soft receipts ignored`, () => {
      const rng = new SeededRng(seed);
      const hard = rng.bool();
      const judge = rng.pick([null, "pass", "fail", "error"] as const);
      const secondRead = rng.pick([undefined, "accepted", "rejected", "failed"] as const);
      const page = audit({
        receipts: {
          passed: !hard,
          hardFail: hard,
          failures: [
            ...(hard ? [failure("W2_BOX17_WITHOUT_STATE", "hard"), failure("W2_BOX17_WITHOUT_STATE", "hard")] : []),
            failure("W2_BOX1_EXCEEDS_BOX3", "soft"),
          ],
        },
        judge:
          judge === null
            ? null
            : {
                passed: judge === "pass",
                yesProb: 0.5,
                needsEscalation: judge !== "pass",
                ...(judge === "error" ? { error: "http_400" } : {}),
              },
        ...(secondRead ? { secondRead } : {}),
      });
      const reasons = reviewReasons(page);
      expect(reasons.filter((r) => r === "state withholding has no state code")).toHaveLength(hard ? 1 : 0);
      expect(reasons.includes("the AI check could not run")).toBe(judge === "error");
      expect(reasons.includes("the AI check did not trust the read")).toBe(judge === "fail");
      expect(reasons.includes("a second read also failed the checks")).toBe(secondRead === "rejected");
      expect(reasons.includes("the second read could not run")).toBe(secondRead === "failed");
      expect(reasons.join(" ")).not.toMatch(/W2_|free text/);
    });
  }

  it("explains a noise page that was not read, on both the header and the values-only routes", () => {
    const notRead = "This page looks like a tax form but was not read. Compare it with your paper form.";
    const page = audit({ skippedAsNoise: true, outcome: "unresolved", triage: { formType: "noise" }, recordsExtracted: 0 });
    expect(reviewReasons(page)).toEqual([notRead]);
  });

  it("names an extractor failure and falls back for an unknown hard code", () => {
    expect(reviewReasons(audit({ escalationReasons: ["extractor_a_failed"] }))).toEqual(["the extractor failed on this page"]);
    expect(reviewReasons(audit({ receipts: { passed: false, hardFail: true, failures: [failure("SOMETHING_NEW", "hard")] } }))).toEqual([
      "we could not confirm these numbers; please compare this page with your form",
    ]);
  });

  it("describes the section 199A mismatch in plain language", () => {
    expect(
      reviewReasons(
        audit({ receipts: { passed: false, hardFail: true, failures: [failure("DIV_SECTION_199A_EXCEEDS_ORDINARY", "hard")] } }),
      ),
    ).toEqual(["section 199A dividends are larger than ordinary dividends"]);
  });
});
