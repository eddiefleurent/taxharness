import { describe, expect, it } from "vitest";
import type { PageAuditRecord } from "../../src/pipeline/ingest.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { extractedPageCount } from "../../src/ui/review/AuditTable.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";

describe("review findings preserve evidence and reopen on edits", () => {
  it("counts only pages that produced records", () => {
    for (let unresolved = 0; unresolved < 4; unresolved++) {
      const audit = [{ recordsExtracted: 2 }, ...Array.from({ length: unresolved }, () => ({ recordsExtracted: 0 }))] as PageAuditRecord[];
      expect(extractedPageCount(audit)).toBe(1);
    }
  });

  it("finds state withholding without a state and removes the finding when corrected", () => {
    const base = SAMPLE_2025_INPUT.w2s![0]!;
    for (const amount of [1, 100, 10000]) {
      const input = { ...SAMPLE_2025_INPUT, w2s: [{ ...base, state: "", box17StateWithheldCents: amount }] };
      expect(reviewFindingsForW2s(input.w2s, []).some((finding) => finding.key.endsWith("-state"))).toBe(true);
      expect(
        reviewFindingsForW2s({ ...input, w2s: [{ ...input.w2s[0]!, state: "NC" }] }.w2s, []).some((finding) =>
          finding.key.endsWith("-state"),
        ),
      ).toBe(false);
    }
  });
  it("binds a count confirmation to the W-2 values", () => {
    const page = {
      filename: "synthetic.pdf",
      pageIndex: 0,
      triage: { formType: "w2" },
      skippedAsNoise: false,
      recordsExtracted: 1,
      needsHumanReview: true,
      receipts: { hardFail: false },
      judge: { checks: [{ id: "record_count_correct", passed: false }] },
    } as unknown as PageAuditRecord;
    const first = reviewFindingsForW2s(SAMPLE_2025_INPUT.w2s, [page]).find((finding) => finding.confirmable)!;
    expect(first.confirmable).toBe(true);
    const row = SAMPLE_2025_INPUT.w2s![0]!;
    const edited = { ...SAMPLE_2025_INPUT, w2s: [{ ...row, box1WagesCents: row.box1WagesCents + 1 }] };
    const second = reviewFindingsForW2s(edited.w2s, [page]).find((finding) => finding.confirmable)!;
    expect(second.key).toBe(first.key);
    expect(second.context).not.toBe(first.context);
  });

  it("keeps the historical Box 17 finding after the current state is corrected", () => {
    const row = SAMPLE_2025_INPUT.w2s![0]!;
    const page = {
      filename: "synthetic.pdf",
      pageIndex: 0,
      triage: { formType: "w2" },
      recordsExtracted: 1,
      needsHumanReview: true,
    } as PageAuditRecord;
    for (const amount of [1, 100, 10000]) {
      const input = { ...SAMPLE_2025_INPUT, w2s: [{ ...row, state: "NC", box17StateWithheldCents: amount }] };
      const findings = reviewFindingsForW2s(input.w2s, [page]);
      expect(findings.some((finding) => finding.key.endsWith("-state"))).toBe(false);
      expect(findings.some((finding) => finding.key.endsWith("-unresolved"))).toBe(true);
    }
  });
});
