import { describe, expect, it } from "vitest";
import {
  type FilingJurisdiction,
  type FilingProgress,
  type FilingRevisionMap,
  filingStages,
  type Stage,
  transitionFilingStage,
} from "../../src/pipeline/filing-progress.js";
import { runProperty } from "../helpers/property-harness.js";

describe("filing progress transition guard", () => {
  it("keeps accepted immutable against stale pending/rejected callbacks unless explicitly confirmed and isolates jurisdictions", () => {
    const jurisdictions: readonly FilingJurisdiction[] = ["federal", "NC", "CA", "NY"];
    runProperty({
      name: "accepted stability and jurisdiction isolation",
      runs: 120,
      baseSeed: 0xf11e_0006,
      generate: (rng) => ({
        primary: rng.pick(jurisdictions),
        other: rng.pick(jurisdictions.filter((j) => j !== "federal")),
        staleNext: rng.pick(["unknown", "pending", "rejected"] as const),
        otherNext: rng.pick(filingStages),
        rev: rng.int(1, 5),
      }),
      check: ({ primary, other, staleNext, otherNext, rev }) => {
        const start = transitionFilingStage({ progress: {}, revisions: {} }, { jurisdiction: primary, next: "accepted", revision: rev });
        expect(start.ok).toBe(true);
        if (!start.ok) return;

        const stale = transitionFilingStage(start, { jurisdiction: primary, next: staleNext, revision: rev + 1 });
        expect(stale.ok).toBe(false);
        expect(stale.progress[primary]).toBe("accepted");
        if (!stale.ok) {
          expect(stale.requiresConfirmation).toBe(true);
          expect(stale.reason).toBe(staleNext === "pending" ? "duplicate_submission" : "accepted_regression");
        }

        const older = transitionFilingStage(start, { jurisdiction: primary, next: "accepted", revision: rev });
        expect(older.ok).toBe(false);
        if (!older.ok) expect(older.reason).toBe("stale_revision");

        if (other !== primary) {
          const sibling = transitionFilingStage(start, { jurisdiction: other, next: otherNext, revision: 1 });
          expect(sibling.ok).toBe(true);
          expect(sibling.progress[primary]).toBe("accepted");
          expect(sibling.progress[other]).toBe(otherNext === "unknown" ? undefined : otherNext);
        }

        const confirmed = transitionFilingStage(start, { jurisdiction: primary, next: staleNext, revision: rev + 2, confirmed: true });
        expect(confirmed.ok).toBe(true);
        expect(confirmed.progress[primary]).toBe(staleNext);
      },
    });
  });

  it("blocks duplicate submission on pending and allows resubmission after rejection", () => {
    let progress: FilingProgress = {};
    let revisions: FilingRevisionMap = {};
    const step = (jurisdiction: FilingJurisdiction, next: Stage, revision?: number) =>
      transitionFilingStage({ progress, revisions }, { jurisdiction, next, ...(revision !== undefined ? { revision } : {}) });

    const s1 = step("NC", "pending", 1);
    expect(s1.ok).toBe(true);
    if (!s1.ok) return;
    progress = s1.progress;
    revisions = s1.revisions;

    const dup = step("NC", "pending", 2);
    expect(dup.ok).toBe(false);
    if (!dup.ok) {
      expect(dup.reason).toBe("duplicate_submission");
      expect(dup.message).toContain("Do not submit again");
    }

    const rej = step("NC", "rejected", 2);
    expect(rej.ok).toBe(true);
    if (!rej.ok) return;
    progress = rej.progress;
    revisions = rej.revisions;

    const resub = step("NC", "pending", 3);
    expect(resub.ok).toBe(true);
    if (!resub.ok) return;
    expect(resub.progress.NC).toBe("pending");
  });
});
