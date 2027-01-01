import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { PageAuditRecord, RecordSources } from "../../src/pipeline/ingest.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import {
  confirmW2Owner,
  normalizeBox15State,
  reconcileCaseAudit,
  resolveUnreadPage,
  updateRowField,
} from "../../src/ui/review/review-edits.js";
import { buildReviewQueue, type ReviewQueueItem } from "../../src/ui/review/review-queue.js";
import { TransferSheetTable } from "../../src/ui/review/TransferSheetTable.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";
import {
  buildRecordAnchorIndex,
  COMBAT_PAY_ANCHOR,
  lookupRecordAnchor,
  MAX_INDEXED_RECORD_ENTRIES,
  recordAnchorForSource,
  recordAnchorId,
  UNREAD_PAGES_ANCHOR,
  unreadPageSource,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";
import { makeRandomReturn, runProperty } from "../helpers/property-harness.js";

const CODES = ["NC", "VA", "CA", "TX", "DC", "PR", "NY", "WA"];
const w2Base = SAMPLE_2025_INPUT.w2s![0]!;
const sources: RecordSources = {
  w2s: { 0: { uploadIndex: 1, physicalPage: 2 } },
  form1099Ints: {},
  form1099Divs: {},
  capitalLots: { 3: { uploadIndex: 4, physicalPage: 5 } },
};
function withW2(overrides: Record<string, unknown>): TaxReturnInputDraft {
  return { ...SAMPLE_2025_INPUT, state: "NC", w2s: [{ ...w2Base, state: "", box17StateWithheldCents: 250_000, ...overrides }] };
}

function codesOf(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  return {
    result,
    readiness: filingReadiness(input, result).reasons.map((reason) => reason.code),
    warnings: result.warnings.map((warning) => warning.code),
  };
}

describe("W-2 Box 15 editing", () => {
  it("Property 159: Box 15 text normalizes to a trimmed uppercase jurisdiction, blank clears, anything else is rejected", () => {
    runProperty({
      name: "box 15 normalize",
      runs: 40,
      baseSeed: 0x1590_0001,
      generate: (rng) => {
        const code = rng.pick(CODES);
        const pad = (n: number) => " ".repeat(n);
        const cased = rng.bool() ? code.toLowerCase() : code;
        return {
          code,
          text: `${pad(rng.int(0, 2))}${cased}${pad(rng.int(0, 2))}`,
          blank: pad(rng.int(0, 3)),
          junk: rng.pick(["N", "XX", "NCC", "1A", "N C", "ZZ"]),
        };
      },
      check: ({ code, text, blank, junk }) => {
        expect(normalizeBox15State(text)).toBe(code);
        expect(normalizeBox15State(blank)).toBe("");
        expect(normalizeBox15State(junk)).toBeNull();
      },
    });
  });

  it("Property 160: setting Box 15 credits state withholding and clears the warning; clearing it restores both", () => {
    runProperty({
      name: "box 15 recompute",
      runs: 30,
      baseSeed: 0x1600_0001,
      generate: (rng) => ({ withheld: rng.int(1, 900_000), text: ` ${rng.bool() ? "nc" : "NC"} ` }),
      check: ({ withheld, text }) => {
        const missing = withW2({ box17StateWithheldCents: withheld });
        const before = codesOf(missing);
        expect(before.readiness).toContain("W2_STATE_MISSING");
        expect(before.warnings).toContain("W2_STATE_WITHHOLDING_WITHOUT_STATE");
        expect(before.result.state.withholdingCents).toBe(0);

        const fixed = updateRowField(missing, "w2s", 0, "state", normalizeBox15State(text));
        const after = codesOf(fixed);
        expect(after.readiness).not.toContain("W2_STATE_MISSING");
        expect(after.warnings).not.toContain("W2_STATE_WITHHOLDING_WITHOUT_STATE");
        expect(after.result.state.withholdingCents).toBe(withheld);
        expect(reviewFindingsForW2s(fixed.w2s, []).some((finding) => finding.key.endsWith("-state"))).toBe(false);

        const cleared = codesOf(updateRowField(fixed, "w2s", 0, "state", normalizeBox15State("  ")));
        expect(cleared.readiness).toContain("W2_STATE_MISSING");
        expect(cleared.result.state.withholdingCents).toBe(0);

        const zeroed = codesOf(updateRowField(missing, "w2s", 0, "box17StateWithheldCents", 0));
        expect(zeroed.readiness).not.toContain("W2_STATE_MISSING");
      },
    });
  });
});

describe("Flagged pages link to records", () => {
  const audit = (source: { uploadIndex: number; physicalPage?: number }): PageAuditRecord =>
    ({
      filename: "scan.pdf",
      pageIndex: 0,
      triage: { formType: "w2" },
      skippedAsNoise: false,
      recordsExtracted: 1,
      needsHumanReview: true,
      source,
    }) as unknown as PageAuditRecord;

  it("Property: dependent special-situation anchors never misroute to combat pay (including spouse business income with code Q)", () => {
    runProperty({
      name: "dependent special situations anchor",
      runs: 60,
      baseSeed: 0x1620_0001,
      generate: (rng) => ({
        filingStatus: rng.pick(["single", "mfj", "mfs", "hoh"] as const),
        owner: rng.pick(["primary", "spouse"] as const),
        hasQ: rng.bool(),
        election: rng.pick([undefined, true, false] as const),
        nestedElection: rng.pick([undefined, true, false] as const),
        spouseBusiness: rng.bool(),
      }),
      check: ({ filingStatus, owner, hasQ, election, nestedElection, spouseBusiness }) => {
        const input: TaxReturnInputDraft = {
          ...SAMPLE_2025_INPUT,
          filingStatus,
          w2s: [{ ...w2Base, owner, box12: hasQ ? [{ code: "Q", amountCents: 100_00 }] : [] }],
          includeCombatPayInEarnedIncome: election,
          ...(nestedElection === undefined
            ? {}
            : { earnedIncomeCredit: { qualifyingChildrenCount: 1, electNontaxableCombatPay: nestedElection } }),
          ...(spouseBusiness
            ? {
                scheduleCOwner: "spouse" as const,
                form1099Necs: [{ id: "n1", payer: "Client", owner: "primary" as const, box1NonemployeeCompensationCents: 500_000 }],
                federalDependentCredits: {
                  dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
                  primaryTin: "work_ssn" as const,
                  spouseTin: "work_ssn" as const,
                  specialSituations: false,
                },
              }
            : {}),
        };
        const anchor = warningAnchor("DEPENDENT_CREDIT_SPECIAL_SITUATIONS", input);
        expect(anchor).toBe("review-section-dependents");
        expect(anchor).not.toBe(COMBAT_PAY_ANCHOR);
      },
    });
    const spouseBizInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ ...w2Base, owner: "primary", box1WagesCents: 100_000, box2FedWithheldCents: 0, box12: [{ code: "Q", amountCents: 50_000 }] }],
      scheduleCOwner: "spouse",
      form1099Necs: [{ id: "n1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 500_000 }],
      federalDependentCredits: {
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        primaryTin: "work_ssn",
        specialSituations: false,
      },
    };
    const result = calculateReturn(spouseBizInput);
    const readiness = filingReadiness(spouseBizInput, result);
    const reason = readiness.reasons.find((r) => r.code === "DEPENDENT_CREDIT_SPECIAL_SITUATIONS");
    expect(reason?.message).toMatch(/spouse business income/i);
    const queue = buildReviewQueue({ input: spouseBizInput, result, readiness, openFindings: [], audit: [], importWarnings: [] });
    const item = queue.items.find((entry) => entry.code === "DEPENDENT_CREDIT_SPECIAL_SITUATIONS");
    expect(item?.anchor).toBe("review-section-dependents");
    expect(item?.anchor).not.toBe(COMBAT_PAY_ANCHOR);
  });

  it("Property 161: every finding anchor resolves to the record the finding is about", () => {
    runProperty({
      name: "finding anchors",
      runs: 30,
      baseSeed: 0x1610_0001,
      generate: (rng) => ({ input: { ...makeRandomReturn(rng), taxYear: 2025 as const }, owner: rng.int(0, 2), count: rng.int(1, 3) }),
      check: ({ input, count }) => {
        const w2s = Array.from({ length: count }, (_, i) => ({
          ...w2Base,
          id: `w2-${i}`,
          state: i === count - 1 ? "" : "NC",
          box17StateWithheldCents: 100,
          ownerUncertain: i === 0,
        }));
        const next = { ...input, state: "NC" as const, w2s };
        const findings = reviewFindingsForW2s(next.w2s, []);
        const ownerFinding = findings.find((finding) => finding.key === "w2-0-owner");
        expect(ownerFinding?.anchor).toBe(recordAnchorId("w2s", 0));
        const stateFinding = findings.find((finding) => finding.key === `w2-${count - 1}-state`);
        expect(stateFinding?.anchor).toBe(recordAnchorId("w2s", count - 1));
        expect(warningAnchor("W2_STATE_MISSING", next)).toBe(recordAnchorId("w2s", count - 1));
        expect(warningAnchor("W2_OWNER_UNCONFIRMED", next)).toBe(recordAnchorId("w2s", 0));
      },
    });
  });

  it("links a flagged page to the record extracted from the same upload page, and to nothing when no record matches", () => {
    const [match] = reviewFindingsForW2s(SAMPLE_2025_INPUT.w2s, [audit({ uploadIndex: 1, physicalPage: 2 })], sources);
    expect(match?.anchor).toBe(recordAnchorId("w2s", 0));
    const [lot] = reviewFindingsForW2s(SAMPLE_2025_INPUT.w2s, [audit({ uploadIndex: 4 })], sources);
    expect(lot?.anchor).toBe(recordAnchorId("capitalLots", 3));
    const [none] = reviewFindingsForW2s(SAMPLE_2025_INPUT.w2s, [audit({ uploadIndex: 9, physicalPage: 1 })], sources);
    expect(none?.anchor).toBeUndefined();
    expect(recordAnchorForSource(undefined, { uploadIndex: 1 })).toBeUndefined();
    expect(recordAnchorForSource(sources, { uploadIndex: 1, physicalPage: 3 })).toBeUndefined();
  });

  it("bounds the anchor index for oversized cases while still resolving records past the cap in document order", () => {
    const w2s: Record<number, { uploadIndex: number; physicalPage: number }> = {};
    for (let index = 0; index < MAX_INDEXED_RECORD_ENTRIES; index++) w2s[index] = { uploadIndex: 1, physicalPage: index + 1 };
    const oversized: RecordSources = { w2s, form1099Ints: {}, form1099Divs: {}, capitalLots: { 2: { uploadIndex: 2, physicalPage: 9 } } };
    const indexView = buildRecordAnchorIndex(oversized);
    expect(indexView.truncated).toBe(true);
    expect(indexView.byUploadAndPage.size).toBeLessThanOrEqual(MAX_INDEXED_RECORD_ENTRIES);
    expect(indexView.byUpload.size).toBeLessThanOrEqual(MAX_INDEXED_RECORD_ENTRIES);

    expect(lookupRecordAnchor(indexView, { uploadIndex: 1, physicalPage: 1 })).toBe(recordAnchorId("w2s", 0));
    expect(lookupRecordAnchor(indexView, { uploadIndex: 1, physicalPage: MAX_INDEXED_RECORD_ENTRIES })).toBe(
      recordAnchorId("w2s", MAX_INDEXED_RECORD_ENTRIES - 1),
    );
    expect(lookupRecordAnchor(indexView, { uploadIndex: 2, physicalPage: 9 })).toBe(recordAnchorId("capitalLots", 2));
    expect(lookupRecordAnchor(indexView, { uploadIndex: 2 })).toBe(recordAnchorId("capitalLots", 2));
    expect(recordAnchorForSource(oversized, { uploadIndex: 2, physicalPage: 9 })).toBe(recordAnchorId("capitalLots", 2));
    expect(lookupRecordAnchor(indexView, { uploadIndex: 2, physicalPage: 10 })).toBeUndefined();
  });

  it("renders ReviewQueueRail Fix field jump button only when an item defines an anchor", () => {
    const noop = () => undefined;
    const renderRail = (items: readonly ReviewQueueItem[]) =>
      renderToStaticMarkup(
        createElement(ReviewQueueRail, {
          items,
          activeIndex: 0,
          onSelect: noop,
          onPrevious: noop,
          onNext: noop,
          onConfirmFinding: noop,
          onConfirmW2Owner: noop,
        }),
      );

    const input = withW2({ ownerUncertain: true });
    const { items } = buildReviewQueue({
      input,
      result: calculateReturn(input),
      readiness: null,
      openFindings: reviewFindingsForW2s(input.w2s, []),
      audit: [],
      importWarnings: [],
    });
    expect(items.some((item) => item.anchor !== undefined)).toBe(true);
    expect(renderRail(items)).toContain("Fix field");

    const unanchored = items.map(({ anchor: _omitted, ...rest }) => rest);
    expect(renderRail(unanchored)).not.toContain("Fix field");
  });

  it("maps unread pages to upload sources and routes EXTRACTION_FAILED to the unread-pages anchor until every page is resolved", () => {
    const input = {
      ...SAMPLE_2025_INPUT,
      unreadPages: [
        { document: 2, page: 3, reason: "invalid_json" as const },
        { document: 7, page: 1, reason: "invalid_json" as const },
      ],
    };
    expect(unreadPageSource({ document: 2, page: 3 })).toEqual({ uploadIndex: 1, physicalPage: 3 });
    expect(unreadPageSource({ document: 1, page: 2 })).toEqual({ uploadIndex: 0, physicalPage: 2 });
    expect(unreadPageSource({ document: 0, page: 2 })).toEqual({ uploadIndex: 0, physicalPage: 2 });
    expect(warningAnchor("EXTRACTION_FAILED", input)).toBe(UNREAD_PAGES_ANCHOR);
    expect(warningAnchor("EXTRACTION_FAILED", resolveUnreadPage(resolveUnreadPage(input, 0), 0))).toBeUndefined();
  });
});

describe("Case audit acknowledgement", () => {
  it("Property 162: confirming owners and resolving pages clears readiness reasons, and reconciling with the server audit is idempotent", () => {
    runProperty({
      name: "audit reconcile",
      runs: 30,
      baseSeed: 0x1620_0001,
      generate: (rng) => ({ owner: rng.pick(["primary", "spouse"] as const), page: rng.int(1, 9) }),
      check: ({ owner, page }) => {
        const unread = { document: 0, page, reason: "invalid_json" as const };
        const input = { ...withW2({ state: "NC", ownerUncertain: true }), unreadPages: [unread] };
        const blocked = filingReadiness(input, calculateReturn(input)).reasons.map((reason) => reason.code);
        expect(blocked).toEqual(expect.arrayContaining(["W2_OWNER_UNCONFIRMED", "EXTRACTION_FAILED"]));

        const done = resolveUnreadPage(confirmW2Owner(input, 0, owner), 0);
        expect(done.w2s?.[0]).toMatchObject({ owner, ownerUncertain: false });
        const cleared = filingReadiness(done, calculateReturn(done)).reasons.map((reason) => reason.code);
        expect(cleared).not.toContain("W2_OWNER_UNCONFIRMED");
        expect(cleared).not.toContain("EXTRACTION_FAILED");
        expect(confirmW2Owner(done, 9, owner)).toBe(done);

        expect(reconcileCaseAudit(done, { unreadPages: [], ownerUnconfirmedW2Ids: [] })).toBe(done);
        const restored = reconcileCaseAudit(done, { unreadPages: [unread], ownerUnconfirmedW2Ids: [done.w2s![0]!.id] });
        expect(restored.unreadPages).toEqual([unread]);
        expect(restored.w2s?.[0]?.ownerUncertain).toBe(true);
        expect(reconcileCaseAudit(restored, { unreadPages: [unread], ownerUnconfirmedW2Ids: [done.w2s![0]!.id] })).toBe(restored);
      },
    });
  });
});

describe("Free transfer sheet and free IRS PDFs", () => {
  const bar = (exportMode: "ready" | "summary") =>
    renderToStaticMarkup(
      createElement(ReturnBar, {
        taxYear: exportMode === "summary" ? 2024 : 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "NC",
        loading: false,
        hasReturn: true,
        exportMode,
        busy: null,
        onOptionsChange: () => undefined,
        onExport: () => undefined,
        onExport8949: () => undefined,
      }),
    );

  it("neither the filled IRS PDFs nor the transfer sheet carry a price", () => {
    const ready = bar("ready");
    expect(ready).toContain("Export Filing PDF");
    expect(ready).not.toMatch(/\$\d|unlock/i);
    expect(bar("summary")).not.toMatch(/\$\d|unlock/i);
    const sheet = renderToStaticMarkup(createElement(TransferSheetTable, { lines: [] }));
    expect(sheet).toContain("The transfer sheet is free");
    expect(sheet).not.toContain("$39");
  });
});
