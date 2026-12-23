import { describe, expect, it } from "vitest";
import type { PageAuditRecord, RecordSources } from "../../src/pipeline/ingest.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { buildReviewQueue, type ReviewQueueItem } from "../../src/ui/review/review-queue.js";
import { engineNotices, legibilityPrompts } from "../../src/ui/shared/filing-notices.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";
import { makeRandomReturn, SeededRng } from "../helpers/property-harness.js";

function engineItems(items: readonly ReviewQueueItem[]): ReviewQueueItem[] {
  return items.filter((item) => item.category === "blocking" || item.category === "notice");
}

function countMatching(items: readonly ReviewQueueItem[], code: string, message: string): number {
  return items.filter((item) => item.code === code && item.message === message).length;
}

function requiresHumanReviewPage(): PageAuditRecord {
  return {
    filename: "scan.pdf",
    pageIndex: 0,
    triage: { formType: "w2" },
    skippedAsNoise: false,
    recordsExtracted: 0,
    needsHumanReview: true,
    legibilityReview: true,
    source: { uploadIndex: 1, physicalPage: 1 },
  } as unknown as PageAuditRecord;
}

function richInput(rng: SeededRng): TaxReturnInputDraft {
  const base = makeRandomReturn(rng);
  const w2 = {
    ...SAMPLE_2025_INPUT.w2s![0]!,
    id: "w2-probe",
    state: "",
    box17StateWithheldCents: rng.cents(1, 9_000),
    ownerUncertain: rng.bool(),
    box2FedWithheldCents: SAMPLE_2025_INPUT.w2s![0]!.box1WagesCents + rng.cents(1, 500),
  };
  const div = {
    ...SAMPLE_2025_INPUT.form1099Divs![0]!,
    id: "div-probe",
    box1aOrdinaryDividendsCents: rng.cents(1, 9_000),
    box1bQualifiedDividendsCents: rng.cents(1, 20_000),
    usTreasuryDividendCents: rng.cents(0, 20_000),
    section199aDividendsCents: rng.cents(0, 20_000),
    box7ForeignTaxPaidCents: rng.bool() ? rng.cents(1, 20_000) : 0,
  };
  const lot = {
    ...SAMPLE_2025_INPUT.capitalLots![0]!,
    id: "lot-probe",
    dateAcquired: "not-a-date",
    dateSold: "2025-01-01",
    washSaleDisallowedCents: rng.cents(1, 50_000),
    costBasisCents: 0,
  };
  return {
    ...base,
    taxYear: 2025,
    state: "NC",
    w2s: [...(base.w2s ?? []), w2],
    form1099Divs: [...(base.form1099Divs ?? []), div],
    capitalLots: [...(base.capitalLots ?? []), lot],
    unreadPages: rng.bool(0.5) ? [{ document: 1, page: 2, reason: "invalid_json" }] : undefined,
  };
}

describe("Unified review queue target invariant", () => {
  it("lists every engine warning and invariant exactly once with a non-empty review target", () => {
    for (let trial = 0; trial < 25; trial++) {
      const seed = (0x6800_0001 + trial) >>> 0;
      const input = richInput(new SeededRng(seed));
      const result = calculateReturn(input);
      const readiness = filingReadiness(input, result);
      const queue = buildReviewQueue({ input, result, readiness, openFindings: [], audit: [], importWarnings: [] });
      const notices = engineItems(queue.items);
      const invariantCodes = new Set(result.invariants.map((item) => item.code));
      const blockingCodes = new Set([...invariantCodes, ...readiness.reasons.map((reason) => reason.code)]);

      for (const warning of result.warnings) {
        if (blockingCodes.has(warning.code)) {
          expect(
            queue.items.filter((item) => item.code === warning.code && item.category === "blocking"),
            `blocking ${warning.code}`,
          ).toHaveLength(1);
        } else {
          expect(countMatching(notices, warning.code, warning.message), `warning ${warning.code}`).toBe(1);
        }
      }
      for (const invariant of result.invariants) {
        expect(countMatching(notices, invariant.code, invariant.message), `invariant ${invariant.code}`).toBe(1);
      }
      const uniqueReasonCodes = [...new Set(readiness.reasons.map((reason) => reason.code))];
      for (const reason of readiness.reasons) {
        expect(
          queue.items.filter((item) => item.code === reason.code && item.category === "blocking"),
          `readiness ${reason.code}`,
        ).toHaveLength(1);
      }
      expect(queue.summary.blocking).toBe(result.invariants.length + uniqueReasonCodes.filter((code) => !invariantCodes.has(code)).length);
      const ids = queue.items.map((item) => item.id);
      expect(new Set(ids).size).toBe(ids.length);

      for (const item of notices) {
        expect(typeof item.anchor, `${item.code} has no anchor`).toBe("string");
        expect(item.anchor, `${item.code} has an empty anchor`).not.toBe("");
        expect(typeof item.scope, `${item.code} lost its form/state scope`).toBe("string");
        expect(item.scope, `${item.code} has an empty scope`).not.toBe("");
      }
    }
  });

  it("keeps one item for every non-engine issue source (findings, legibility, imports, manual steps)", () => {
    const input: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      w2s: [{ ...SAMPLE_2025_INPUT.w2s![0]!, state: "", box17StateWithheldCents: 420_000, ownerUncertain: true }],
      unreadPages: [{ document: 1, page: 1, reason: "invalid_json" }],
    };
    const result = calculateReturn(input);
    const readiness = filingReadiness(input, result);
    const audit = [requiresHumanReviewPage()];
    const records: RecordSources = { w2s: { 0: { uploadIndex: 1, physicalPage: 1 } }, form1099Ints: {}, form1099Divs: {}, capitalLots: {} };
    const findings = reviewFindingsForW2s(input.w2s, audit, records);
    const importWarnings = [{ filename: "w2.pdf", message: "Two W-2s were merged.", sources: [{ uploadIndex: 1, physicalPage: 1 }] }];
    const queue = buildReviewQueue({ input, result, readiness, openFindings: findings, audit, importWarnings, records });
    const notices = engineNotices(result);

    const invariantCodes = new Set(result.invariants.map((item) => item.code));
    const blockingCodes = new Set([...invariantCodes, ...readiness.reasons.map((reason) => reason.code)]);
    const uniqueReasonCodes = [...new Set(readiness.reasons.map((reason) => reason.code))];
    const readinessBlocking = uniqueReasonCodes.filter((code) => !invariantCodes.has(code));
    const advisoryItems = notices.advisory.filter((notice) => !blockingCodes.has(notice.code));
    const manualItems = readiness.manualSteps.filter((step) => !blockingCodes.has(step.code));
    expect(queue.items.filter((item) => item.category === "blocking")).toHaveLength(result.invariants.length + readinessBlocking.length);
    expect(queue.items.filter((item) => item.category === "notice")).toHaveLength(advisoryItems.length);
    expect(queue.items.filter((item) => item.category === "finding")).toHaveLength(findings.length);
    expect(queue.items.filter((item) => item.category === "legibility")).toHaveLength(1);
    expect(queue.items.filter((item) => item.category === "import")).toHaveLength(importWarnings.length);
    expect(queue.items.filter((item) => item.category === "manual")).toHaveLength(manualItems.length);
    expect(queue.summary.total).toBe(queue.items.length);
    expect(queue.summary.total).toBe(
      result.invariants.length +
        readinessBlocking.length +
        advisoryItems.length +
        findings.length +
        1 +
        importWarnings.length +
        manualItems.length,
    );
    for (const item of queue.items) {
      expect(typeof item.anchor, `${item.id} lost its target`).toBe("string");
      expect(item.anchor, `${item.id} has an empty target`).not.toBe("");
    }
  });
});

describe("Review queue differential against the pre-unification surfaces", () => {
  it("lists every item the old banners listed exactly once, with the same text", () => {
    const input: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      w2s: [
        {
          ...SAMPLE_2025_INPUT.w2s![0]!,
          state: "",
          box17StateWithheldCents: 420_000,
          ownerUncertain: true,
          box2FedWithheldCents: SAMPLE_2025_INPUT.w2s![0]!.box1WagesCents + 100,
        },
      ],
      unreadPages: [{ document: 1, page: 2, reason: "invalid_json" }],
    };
    const result = calculateReturn(input);
    const readiness = filingReadiness(input, result);
    const audit = [requiresHumanReviewPage()];
    const records: RecordSources = { w2s: { 0: { uploadIndex: 1, physicalPage: 1 } }, form1099Ints: {}, form1099Divs: {}, capitalLots: {} };
    const findings = reviewFindingsForW2s(input.w2s, audit, records);
    const importWarnings = [{ filename: "w2.pdf", message: "Two W-2s were merged.", sources: [{ uploadIndex: 1, physicalPage: 1 }] }];
    const queue = buildReviewQueue({ input, result, readiness, openFindings: findings, audit, importWarnings, records });
    const notices = engineNotices(result);

    const invariantCodes = new Set(result.invariants.map((invariant) => invariant.code));
    const blockingCodes = new Set([...invariantCodes, ...readiness.reasons.map((reason) => reason.code)]);
    const seenReasonCodes = new Set(invariantCodes);
    const readinessMessages: string[] = [];
    for (const reason of readiness.reasons) {
      if (seenReasonCodes.has(reason.code)) continue;
      seenReasonCodes.add(reason.code);
      readinessMessages.push(reason.message);
    }
    const oldMessages = [
      ...notices.blocking.map((notice) => notice.message),
      ...readinessMessages,
      ...notices.advisory.filter((notice) => !blockingCodes.has(notice.code)).map((notice) => notice.message),
      ...importWarnings.map(({ filename, message }) => `${filename} · ${message}`),
      ...legibilityPrompts(audit).map((prompt) => `${prompt.filename} · ${prompt.pageLabel} · ${prompt.message}`),
      ...findings.map((finding) => finding.message),
      ...readiness.manualSteps.filter((step) => !blockingCodes.has(step.code)).map((step) => step.message),
    ].sort();
    const newMessages = queue.items.map((item) => item.message).sort();

    expect(oldMessages.length).toBeGreaterThan(0);
    expect(newMessages).toEqual(oldMessages);
  });
});
