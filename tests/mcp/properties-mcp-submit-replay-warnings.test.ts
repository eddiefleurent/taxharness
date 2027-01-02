import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

const NOW = () => "2026-05-01T00:00:00.000Z";
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-replay-warn-")));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

interface SubmitPayload {
  draft: Record<string, unknown>;
  appliedCount: number;
  deduplicatedCount: number;
  warnings: Array<{ code: string; message: string; pageNumber?: number }>;
  documents: Array<{ status: string; pageNumber?: number }>;
}

function parseSubmit(res: McpToolCallResult): SubmitPayload {
  expect(res.isError, res.content[0]?.text).toBeUndefined();
  return JSON.parse(res.content[0]?.text ?? "{}") as SubmitPayload;
}

describe("idempotent replay warning suppression and cross-batch pageNumber preservation", () => {
  it("emits no false unmatched-statement warnings when replaying corrected statements against a workspace", async () => {
    const root = makeTempDir();
    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "replay-ws", input: { taxYear: 2025, filingStatus: "mfj", state: "none" } },
      { root, now: NOW },
    );
    expect(opened.isError).toBeUndefined();

    const submit = (documents: unknown[]) =>
      dispatchLocalSubmitExtraction({ workspace: "replay-ws", includeInput: true, documents }, { root, now: NOW }).then(parseSubmit);

    const orig = await submit([
      {
        sourcePath: "/docs/marcus-orig.pdf",
        pageNumber: 2,
        form1099Ints: [{ payer: "Marcus Bank", accountLast4: "****9012", owner: "primary", box1InterestCents: 30_000 }],
      },
    ]);
    expect(orig.appliedCount).toBe(1);

    const corrDoc = {
      sourcePath: "/docs/marcus-corr.pdf",
      pageNumber: 4,
      form1099Ints: [{ payer: "Marcus Bank", accountLast4: "9012", owner: "joint", corrected: true, box1InterestCents: 32_000 }],
    };
    const superseded = await submit([corrDoc]);
    expect(TaxReturnInputSchema.parse(superseded.draft).form1099Ints).toHaveLength(1);
    expect(superseded.warnings.some((w) => w.message.includes("Superseded original Form 1099-INT"))).toBe(true);
    expect(superseded.warnings.some((w) => w.message.includes("does not match any original statement"))).toBe(false);

    const replayed = await submit([corrDoc]);
    expect(replayed.appliedCount).toBe(0);
    expect(replayed.deduplicatedCount).toBe(1);
    expect(replayed.documents[0]?.status).toBe("duplicate");
    expect(replayed.warnings.some((w) => w.message.includes("does not match any original statement"))).toBe(false);
    expect(TaxReturnInputSchema.parse(replayed.draft).form1099Ints).toHaveLength(1);
    expect(TaxReturnInputSchema.parse(replayed.draft).form1099Ints[0]?.box1InterestCents).toBe(32_000);
  });

  it("suppresses false replay warnings across core forms, Form 1098, Form 3921, and capital lots while warning once on initial unmatched submit", async () => {
    const cases: ReadonlyArray<{ label: string; doc: Record<string, unknown> }> = [
      {
        label: "Form 1099-INT",
        doc: {
          sourcePath: "/docs/int-corr.pdf",
          pageNumber: 5,
          form1099Ints: [{ payer: "Solo Bank", accountLast4: "1234", corrected: true, box1InterestCents: 12_000 }],
        },
      },
      {
        label: "Form 1099-DIV",
        doc: {
          sourcePath: "/docs/div-corr.pdf",
          pageNumber: 6,
          form1099Divs: [{ payer: "Solo Fund", accountLast4: "5678", corrected: true, box1aOrdinaryDividendsCents: 25_000 }],
        },
      },
      {
        label: "Form W-2",
        doc: {
          sourcePath: "/docs/w2-corr.pdf",
          pageNumber: 3,
          w2s: [{ employer: "Solo Corp", owner: "primary", corrected: true, box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
        },
      },
      {
        label: "Form 1098",
        doc: {
          sourcePath: "/docs/1098-corr.pdf",
          pageNumber: 7,
          form1098s: [{ payerOrEmployerName: "Solo Mortgage", accountLast4: "4321", corrected: true, box1MortgageInterest: "8000.00" }],
        },
      },
      {
        label: "Form 3921",
        doc: {
          sourcePath: "/docs/3921-corr.pdf",
          pageNumber: 8,
          form3921s: [
            {
              payerOrEmployerName: "Solo ISO Corp",
              accountLast4: "7788",
              corrected: true,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: "10.00",
              fmvPerShareAtExercise: "50.00",
              sharesTransferred: "100",
            },
          ],
        },
      },
      {
        label: "Form 1099-B",
        doc: {
          sourcePath: "/docs/1099b-corr.pdf",
          pageNumber: 9,
          capitalLots: [
            {
              source: "1099-b",
              broker: "Solo Broker",
              accountId: "ACC-9999",
              description: "AAPL",
              term: "long",
              covered: true,
              dateAcquired: "2023-01-01",
              dateSold: "2025-06-01",
              proceedsCents: 150_000,
              costBasisCents: 100_000,
              washSaleDisallowedCents: 0,
              corrected: true,
            },
          ],
        },
      },
    ];

    for (const entry of cases) {
      const root = makeTempDir();
      const wsName = `ws-${entry.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        { workspace: wsName, input: { taxYear: 2025, filingStatus: "single", state: "none" } },
        { root, now: NOW },
      );
      const first = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: wsName, includeInput: true, documents: [entry.doc] }, { root, now: NOW }),
      );
      const firstUnmatched = first.warnings.filter(
        (w) => w.code === "statement_lifecycle" && w.message.includes("does not match any original statement"),
      );
      expect(firstUnmatched.length, `${entry.label} initial submit should warn once`).toBe(1);

      const replay = parseSubmit(
        await dispatchLocalSubmitExtraction({ workspace: wsName, includeInput: true, documents: [entry.doc] }, { root, now: NOW }),
      );
      expect(replay.appliedCount, `${entry.label} replay appliedCount`).toBe(0);
      expect(replay.documents[0]?.status, `${entry.label} replay status`).toBe("duplicate");
      const replayUnmatched = replay.warnings.filter((w) => w.message.includes("does not match any original statement"));
      expect(replayUnmatched, `${entry.label} replay must not emit unmatched warnings`).toEqual([]);
    }
  });

  it("preserves original pageNumber in cross-batch warnings and suppresses only deduplicated/matched pages in mixed batches", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 12 }),
        fc.integer({ min: 13, max: 25 }),
        fc.integer({ min: 2_000, max: 40_000 }),
        async (matchedPage, unmatchedPage, amountCents) => {
          const baseOrig = parseSubmit(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus: "mfj",
              state: "none",
              documents: [
                {
                  sourcePath: "/docs/chase.pdf",
                  pageNumber: 1,
                  form1099Ints: [{ payer: "Chase Bank", accountLast4: "1111", box1InterestCents: amountCents }],
                },
              ],
            }),
          );

          const mixedSupersede = parseSubmit(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus: "mfj",
              state: "none",
              draft: baseOrig.draft,
              documents: [
                {
                  sourcePath: "/docs/chase-corr.pdf",
                  pageNumber: matchedPage,
                  form1099Ints: [{ payer: "Chase Bank", accountLast4: "1111", corrected: true, box1InterestCents: amountCents + 5_000 }],
                },
                {
                  sourcePath: "/docs/fidelity-corr.pdf",
                  pageNumber: unmatchedPage,
                  form1099Ints: [{ payer: "Fidelity Bank", accountLast4: "8888", corrected: true, box1InterestCents: amountCents + 9_000 }],
                },
              ],
            }),
          );

          const unmatchedWarnings = mixedSupersede.warnings.filter(
            (w) => w.code === "statement_lifecycle" && w.message.includes("does not match any original statement"),
          );
          expect(unmatchedWarnings).toHaveLength(1);
          expect(unmatchedWarnings[0]?.message).toContain(`page ${unmatchedPage}`);
          expect(unmatchedWarnings[0]?.pageNumber).toBe(unmatchedPage);
          expect(mixedSupersede.warnings.some((w) => w.message.includes("Superseded original Form 1099-INT"))).toBe(true);

          const mixedReplay = parseSubmit(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus: "mfj",
              state: "none",
              draft: mixedSupersede.draft,
              documents: [
                {
                  sourcePath: "/docs/chase-corr.pdf",
                  pageNumber: matchedPage,
                  form1099Ints: [{ payer: "Chase Bank", accountLast4: "1111", corrected: true, box1InterestCents: amountCents + 5_000 }],
                },
                {
                  sourcePath: "/docs/ally-corr.pdf",
                  pageNumber: unmatchedPage,
                  form1099Ints: [{ payer: "Ally Bank", accountLast4: "7777", corrected: true, box1InterestCents: amountCents + 11_000 }],
                },
              ],
            }),
          );

          const replayMixedUnmatched = mixedReplay.warnings.filter(
            (w) => w.code === "statement_lifecycle" && w.message.includes("does not match any original statement"),
          );
          expect(replayMixedUnmatched).toHaveLength(1);
          expect(replayMixedUnmatched[0]?.message).toContain(`page ${unmatchedPage}`);
          expect(replayMixedUnmatched[0]?.pageNumber).toBe(unmatchedPage);

          const corrFirst = parseSubmit(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus: "mfj",
              state: "none",
              documents: [
                {
                  sourcePath: "/docs/rev-corr.pdf",
                  pageNumber: 1,
                  form1099Ints: [{ payer: "Reverse Bank", accountLast4: "4444", corrected: true, box1InterestCents: amountCents + 3_000 }],
                },
              ],
            }),
          );
          const origSecond = parseSubmit(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus: "mfj",
              state: "none",
              draft: corrFirst.draft,
              documents: [
                {
                  sourcePath: "/docs/rev-orig.pdf",
                  pageNumber: unmatchedPage,
                  form1099Ints: [{ payer: "Reverse Bank", accountLast4: "4444", box1InterestCents: amountCents }],
                },
              ],
            }),
          );
          const supersededIncoming = origSecond.warnings.filter(
            (w) => w.code === "statement_lifecycle" && w.message.includes("Superseded original Form 1099-INT"),
          );
          expect(supersededIncoming).toHaveLength(1);
          expect(supersededIncoming[0]?.message).toContain(`page ${unmatchedPage}`);
          expect(supersededIncoming[0]?.pageNumber).toBe(unmatchedPage);
        },
      ),
      { numRuns: 10 },
    );
  });
});
