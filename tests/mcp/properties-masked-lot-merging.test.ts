import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { mergeSubmittedLots } from "../../src/mcp/submit/capital.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { CapitalLot } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-masked-lots-")));
  roots.push(root);
  return root;
}

const PROV_A = "aaaaaaaaaaaaaaaa";
const PROV_B = "bbbbbbbbbbbbbbbb";

const baseLot = {
  broker: "Synthetic Broker",
  source: "1099-b" as const,
  term: "long" as const,
  covered: true,
  description: "100 sh VTI",
  symbol: "VTI",
  quantity: 100,
  dateAcquired: "2023-02-15",
  dateSold: "2025-07-10",
  proceedsCents: 1_500_000,
  costBasisCents: 1_000_000,
  washSaleDisallowedCents: 0,
};

function makeLot(id: string, accountId: string, extra?: Partial<CapitalLot>): CapitalLot {
  return { ...baseLot, id, accountId, ...extra };
}

async function submit(args: Record<string, unknown>) {
  const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "single", state: "TX", ...args });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}");
}

function scheduleDLongTermGainCents(draft: Record<string, unknown>): number {
  const calc = calculateReturn(draft as Parameters<typeof calculateReturn>[0]);
  return calc.federal.scheduleD.netLongTermGainLossCents;
}

const MASKED_FORMS = [
  (tail: string) => `****${tail}`,
  (tail: string) => `XXX-${tail}`,
  (tail: string) => `•••• ${tail}`,
  (tail: string) => `Account ending in ${tail}`,
] as const;

const digits = (length: number) => fc.stringMatching(new RegExp(`^[1-9][0-9]{${length - 1}}$`));

describe("symmetric masked capital lot matching in mergeSubmittedLots", () => {
  it("detects all 5 reproduced masked and unmasked lot pairs symmetrically", () => {
    const crossDocPairs: Array<[string, string, string]> = [
      ["unmasked existing + **** masked incoming", "ACCT-1234-6789", "****6789"],
      ["XXX masked existing + unmasked incoming", "XXX-6789", "ACCT-1234-6789"],
      ["XXX masked existing + **** masked incoming", "XXX-6789", "****6789"],
    ];

    for (const [, existingAccount, incomingAccount] of crossDocPairs) {
      const existing = [makeLot(`doc:${PROV_A}:local-1`, existingAccount)];
      const incomingLot = makeLot(`doc:${PROV_B}:local-1`, incomingAccount);
      const warnings: Array<{ code: string; message: string }> = [];
      const merged = mergeSubmittedLots(
        existing,
        [incomingLot],
        [{ pathDigest: `${PROV_B}0000`, pageNumber: 1, extracted: [incomingLot] }],
        warnings,
      );
      expect(merged.lots).toHaveLength(2);
      expect(warnings.map((w) => w.code)).toEqual(["ambiguous_duplicate_lot"]);
      expect(merged.warnedExisting.has(incomingLot)).toBe(true);
    }

    for (const [firstAccount, secondAccount] of [
      ["ACCT-1234-6789", "****6789"],
      ["XXX-6789", "ACCT-1234-6789"],
    ] as const) {
      const lotA = makeLot(`doc:${PROV_A}:local-1`, firstAccount);
      const lotB = makeLot(`doc:${PROV_B}:local-1`, secondAccount);
      const warnings: Array<{ code: string; message: string }> = [];
      const merged = mergeSubmittedLots(
        [],
        [lotA, lotB],
        [
          { pathDigest: `${PROV_A}0000`, pageNumber: 1, extracted: [lotA] },
          { pathDigest: `${PROV_B}0000`, pageNumber: 2, extracted: [lotB] },
        ],
        warnings,
      );
      expect(merged.lots).toHaveLength(2);
      expect(warnings.map((w) => w.code)).toEqual(["ambiguous_duplicate_lot"]);
    }

    for (const [existingAccount, incomingAccount] of [
      ["ACCT-1234-6789", "****6789"],
      ["XXX-6789", "ACCT-1234-6789"],
      ["XXX-6789", "****6789"],
      ["•••• 6789", "Account ending in 6789"],
    ] as const) {
      const existing = [makeLot(`doc:${PROV_A}:local-1`, existingAccount)];
      const replayLot = makeLot(`doc:${PROV_A}:local-1`, incomingAccount);
      const warnings: Array<{ code: string; message: string }> = [];
      const merged = mergeSubmittedLots(
        existing,
        [replayLot],
        [{ pathDigest: `${PROV_A}0000`, pageNumber: 1, extracted: [replayLot] }],
        warnings,
      );
      expect(merged.lots).toHaveLength(1);
      expect(warnings).toEqual([]);
    }
  });

  it("deduplicates masked same-document replays end-to-end without doubling Schedule D gains", async () => {
    for (const [firstAccount, replayAccount] of [
      ["ACCT-1234-6789", "****6789"],
      ["XXX-6789", "ACCT-1234-6789"],
      ["•••• 6789", "Account ending in 6789"],
    ] as const) {
      const first = await submit({
        documents: [{ sourcePath: "/tmp/broker-stmt.pdf", capitalLots: [{ ...baseLot, accountId: firstAccount }] }],
      });
      expect(first.draft.capitalLots).toHaveLength(1);
      expect(scheduleDLongTermGainCents(first.draft)).toBe(500_000);

      const replay = await submit({
        draft: first.draft,
        documents: [{ sourcePath: "/tmp/broker-stmt.pdf", capitalLots: [{ ...baseLot, accountId: replayAccount }] }],
      });
      expect(replay.deduplicatedCount).toBe(1);
      expect(replay.warnings).toEqual([]);
      expect(replay.draft.capitalLots).toHaveLength(1);
      expect(scheduleDLongTermGainCents(replay.draft)).toBe(500_000);
    }
  });

  it("retains same-batch multi-document masked pairs and persists ambiguous_duplicate_lot to warnings and workspace needs_review", async () => {
    for (const [index, [firstAccount, secondAccount]] of (
      [
        ["ACCT-1234-6789", "****6789"],
        ["XXX-6789", "ACCT-1234-6789"],
        ["XXX-6789", "•••• 6789"],
      ] as const
    ).entries()) {
      const root = tempRoot();
      const workspace = `masked-batch-${index}`;
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace, taxYear: 2025, filingStatus: "single", state: "TX" }, { root });
      const reply = await dispatchLocalSubmitExtraction(
        {
          workspace,
          includeInput: true,
          documents: [
            { sourcePath: "/tmp/broker-a.pdf", capitalLots: [{ ...baseLot, accountId: firstAccount }] },
            { sourcePath: "/tmp/broker-b.pdf", capitalLots: [{ ...baseLot, accountId: secondAccount }] },
          ],
        },
        { root },
      );
      expect(reply.isError).toBeUndefined();
      const res = JSON.parse(reply.content[0]?.text ?? "{}");
      expect(res.warnings.map((w: { code: string }) => w.code)).toEqual(["ambiguous_duplicate_lot"]);
      const statusReply = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace, includeInput: true }, { root });
      expect(statusReply.isError).toBeUndefined();
      const status = JSON.parse(statusReply.content[0]?.text ?? "{}");
      expect(status.input.capitalLots).toHaveLength(2);
      expect(JSON.stringify(status)).toContain("ambiguous_duplicate_lot");
    }
  });

  it("suppresses redundant cross_format_duplicate warnings on cross-call masked pairs", async () => {
    const first = await submit({ documents: [{ sourcePath: "/tmp/broker-a.pdf", capitalLots: [{ ...baseLot, accountId: "XXX-6789" }] }] });
    const second = await submit({
      draft: first.draft,
      documents: [{ sourcePath: "/tmp/broker-b.pdf", capitalLots: [{ ...baseLot, accountId: "ACCT-1234-6789" }] }],
    });
    expect(second.draft.capitalLots).toHaveLength(2);
    expect(second.warnings.map((w: { code: string }) => w.code)).toEqual(["ambiguous_duplicate_lot"]);
  });

  it("keeps two distinct unmasked accounts sharing the same last four digits without false warnings", async () => {
    const batch = await submit({
      documents: [
        { sourcePath: "/tmp/broker-a.pdf", capitalLots: [{ ...baseLot, accountId: "ACCT-1111-6789" }] },
        { sourcePath: "/tmp/broker-b.pdf", capitalLots: [{ ...baseLot, accountId: "ACCT-2222-6789" }] },
      ],
    });
    expect(batch.draft.capitalLots).toHaveLength(2);
    expect(batch.warnings).toEqual([]);

    const first = await submit({
      documents: [{ sourcePath: "/tmp/broker-a.pdf", capitalLots: [{ ...baseLot, accountId: "ACCT-1111-6789" }] }],
    });
    const unmaskedDraft = {
      ...first.draft,
      capitalLots: first.draft.capitalLots.map((row: Record<string, unknown>) => ({ ...row, accountId: "ACCT-1111-6789" })),
    };
    const second = await submit({
      draft: unmaskedDraft,
      documents: [{ sourcePath: "/tmp/broker-b.pdf", capitalLots: [{ ...baseLot, accountId: "ACCT-2222-6789" }] }],
    });
    expect(second.draft.capitalLots).toHaveLength(2);
    expect(second.warnings.map((w: { code: string }) => w.code)).not.toContain("ambiguous_duplicate_lot");
  });

  it("does not emit false ambiguous_duplicate_lot when a second unmasked document has higher multiplicity with no masked lots", () => {
    const existing = [makeLot(`doc:${PROV_A}:local-1`, "ACCT-1234-6789")];
    const incomingA = makeLot(`doc:${PROV_B}:local-1`, "ACCT-1234-6789");
    const incomingB = makeLot(`doc:${PROV_B}:local-2`, "ACCT-1234-6789");
    const warnings: Array<{ code: string; message: string }> = [];
    const merged = mergeSubmittedLots(
      existing,
      [incomingA, incomingB],
      [{ pathDigest: `${PROV_B}0000`, pageNumber: 1, extracted: [incomingA, incomingB] }],
      warnings,
    );
    expect(merged.lots).toHaveLength(2);
    expect(warnings.map((w) => w.code)).toEqual(["duplicate_lot"]);
  });

  it("carries state tax withholding from dropped same-document masked replays in both directions", () => {
    for (const [existingAccount, replayAccount] of [
      ["ACCT-1234-6789", "****6789"],
      ["XXX-6789", "ACCT-1234-6789"],
      ["•••• 6789", "Account ending in 6789"],
    ] as const) {
      const existing = [makeLot(`doc:${PROV_A}:local-1`, existingAccount)];
      const replayLot = makeLot(`doc:${PROV_A}:local-1`, replayAccount, { state: "CA", box16StateWithholdingCents: 25_000 });
      const warnings: Array<{ code: string; message: string }> = [];
      const merged = mergeSubmittedLots(
        existing,
        [replayLot],
        [{ pathDigest: `${PROV_A}0000`, pageNumber: 1, extracted: [replayLot] }],
        warnings,
      );
      expect(merged.lots).toHaveLength(1);
      expect(warnings).toEqual([]);
      expect(merged.lots[0]?.state).toBe("CA");
      expect(merged.lots[0]?.box16StateWithholdingCents).toBe(25_000);
    }
  });

  it("satisfies symmetric masked matching and non-collision properties across generated account identifiers", async () => {
    await fc.assert(
      fc.property(
        digits(4),
        digits(4),
        digits(4),
        fc.integer({ min: 0, max: MASKED_FORMS.length - 1 }),
        fc.integer({ min: 0, max: MASKED_FORMS.length - 1 }),
        fc.boolean(),
        (headA, headB, tail, maskIdxA, maskIdxB, flipOrder) => {
          fc.pre(headA !== headB);
          const unmaskedA = `ACCT-${headA}-${tail}`;
          const unmaskedB = `ACCT-${headB}-${tail}`;
          const maskedA = MASKED_FORMS[maskIdxA]!(tail);
          const maskedB = MASKED_FORMS[maskIdxB]!(tail);

          const [replayFirst, replaySecond] = flipOrder ? [maskedA, unmaskedA] : [unmaskedA, maskedA];
          const replayWarnings: Array<{ code: string; message: string }> = [];
          const replayIncoming = makeLot(`doc:${PROV_A}:local-1`, replaySecond, { state: "CA", box16StateWithholdingCents: 12_345 });
          const replayMerged = mergeSubmittedLots(
            [makeLot(`doc:${PROV_A}:local-1`, replayFirst)],
            [replayIncoming],
            [{ pathDigest: `${PROV_A}0000`, pageNumber: 1, extracted: [replayIncoming] }],
            replayWarnings,
          );
          expect(replayMerged.lots).toHaveLength(1);
          expect(replayWarnings).toEqual([]);
          expect(replayMerged.lots[0]?.box16StateWithholdingCents).toBe(12_345);

          const [crossFirst, crossSecond] = flipOrder ? [maskedA, unmaskedA] : [maskedA, maskedB];
          const crossWarnings: Array<{ code: string; message: string }> = [];
          const crossIncoming = makeLot(`doc:${PROV_B}:local-1`, crossSecond);
          const crossMerged = mergeSubmittedLots(
            [makeLot(`doc:${PROV_A}:local-1`, crossFirst)],
            [crossIncoming],
            [{ pathDigest: `${PROV_B}0000`, pageNumber: 1, extracted: [crossIncoming] }],
            crossWarnings,
          );
          expect(crossMerged.lots).toHaveLength(2);
          expect(crossWarnings.map((w) => w.code)).toEqual(["ambiguous_duplicate_lot"]);
          expect(crossMerged.warnedExisting.has(crossIncoming)).toBe(true);

          const distinctWarnings: Array<{ code: string; message: string }> = [];
          const distinctIncoming = makeLot(`doc:${PROV_B}:local-1`, unmaskedB);
          const distinctMerged = mergeSubmittedLots(
            [makeLot(`doc:${PROV_A}:local-1`, unmaskedA)],
            [distinctIncoming],
            [{ pathDigest: `${PROV_B}0000`, pageNumber: 1, extracted: [distinctIncoming] }],
            distinctWarnings,
          );
          expect(distinctMerged.lots).toHaveLength(2);
          expect(distinctWarnings).toEqual([]);
        },
      ),
      { numRuns: 50 },
    );
  });
  it("flags a masked sale against two full accounts sharing its suffix without merging any of them", async () => {
    await fc.assert(
      fc.property(
        digits(4),
        digits(4),
        digits(4),
        fc.integer({ min: 0, max: MASKED_FORMS.length - 1 }),
        fc.boolean(),
        (headA, headB, tail, maskIdx, maskedFirst) => {
          fc.pre(headA !== headB);
          const masked = MASKED_FORMS[maskIdx]!(tail);
          const full = [`ACCT-${headA}-${tail}`, `ACCT-${headB}-${tail}`];
          const [draftAccounts, laterAccounts] = maskedFirst ? [[masked], full] : [full, [masked]];
          const existing = draftAccounts.map((account, index) => makeLot(`doc:${PROV_A}:local-${index}`, account));
          const incoming = laterAccounts.map((account, index) => makeLot(`doc:${PROV_B}:local-${index}`, account));
          const warnings: Array<{ code: string; message: string }> = [];
          const merged = mergeSubmittedLots(
            existing,
            incoming,
            [{ pathDigest: `${PROV_B}0000`, pageNumber: 1, extracted: incoming }],
            warnings,
          );
          expect(merged.lots.map((lot) => lot.accountId).sort()).toEqual([masked, ...full].sort());
          expect(warnings.map((w) => w.code)).toEqual(["ambiguous_duplicate_lot"]);
          expect(warnings[0]?.message.startsWith(`${incoming.length} lot(s)`)).toBe(true);
          expect(incoming.every((lot) => merged.warnedExisting.has(lot))).toBe(true);

          const batch = [...existing, ...incoming];
          const batchWarnings: Array<{ code: string; message: string }> = [];
          const batchMerged = mergeSubmittedLots(
            [],
            batch,
            [
              { pathDigest: `${PROV_A}0000`, pageNumber: 1, extracted: existing },
              { pathDigest: `${PROV_B}0000`, pageNumber: 2, extracted: incoming },
            ],
            batchWarnings,
          );
          expect(batchMerged.lots).toHaveLength(3);
          expect(batchWarnings.map((w) => w.code)).toEqual(["ambiguous_duplicate_lot"]);
        },
      ),
      { numRuns: 50 },
    );
  });
});
