import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction, documentIdDigestFor } from "../../src/mcp/submit/extraction.js";
import type { CapitalLot, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { dollars } from "../helpers/native-pdf-run.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

function docProv(documentId: string): string {
  const digest = documentIdDigestFor(documentId);
  if (!digest) throw new Error(`Missing digest for ${documentId}`);
  return digest.slice(0, 16);
}

function legacyCryptoLot(
  documentId: string,
  index: number,
  options: {
    broker: string;
    accountId?: string;
    description?: string;
    term: "short" | "long";
    proceedsCents: number;
    costBasisCents: number;
    dateAcquired?: string;
    dateSold?: string;
    box4FedWithheldCents?: number;
    state?: string;
    box16StateWithholdingCents?: number;
    corrected?: boolean;
  },
): CapitalLot {
  return {
    id: `doc:${docProv(documentId)}:native-sale-0-0-${index}`,
    source: "crypto",
    broker: options.broker,
    description: options.description ?? "1099-B statement summary",
    ...(options.accountId ? { accountId: options.accountId } : {}),
    term: options.term,
    covered: true,
    ...(options.dateAcquired ? { dateAcquired: options.dateAcquired } : {}),
    ...(options.dateSold ? { dateSold: options.dateSold } : {}),
    proceedsCents: options.proceedsCents,
    costBasisCents: options.costBasisCents,
    washSaleDisallowedCents: 0,
    ...(options.box4FedWithheldCents !== undefined ? { box4FedWithheldCents: options.box4FedWithheldCents } : {}),
    ...(options.state ? { state: options.state } : {}),
    ...(options.box16StateWithholdingCents !== undefined ? { box16StateWithholdingCents: options.box16StateWithholdingCents } : {}),
    ...(options.corrected ? { corrected: true } : {}),
  };
}

function baseDraft(capitalLots: CapitalLot[]): TaxReturnInputDraft {
  return { taxYear: 2025, filingStatus: "single", state: "TX", capitalLots };
}

async function submit(args: Record<string, unknown>) {
  const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "single", state: "TX", ...args });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}");
}

function scheduleDGainCents(draft: Record<string, unknown>, term: "short" | "long"): number {
  const calc = calculateReturn(draft as Parameters<typeof calculateReturn>[0]);
  return term === "short" ? calc.federal.scheduleD.netShortTermGainLossCents : calc.federal.scheduleD.netLongTermGainLossCents;
}

describe("legacy 1099-DA omitted-coverage same-document replay", () => {
  it("preserves covered: false on fresh imports and replays legacy covered: true lots one occurrence at a time", async () => {
    await runAsyncProperty({
      name: "legacy-1099da-same-doc-replay-occurrence-counts",
      runs: 40,
      baseSeed: 0x932_101,
      generate: (rng) => {
        const term = rng.pick(["short", "long"] as const);
        const kind = rng.pick(["detail", "summary"] as const);
        const legacyCount = rng.int(1, 3);
        const incomingCount = kind === "summary" ? 1 : rng.int(1, 3);
        const proceedsCents = rng.int(50_000, 1_500_000);
        const costBasisCents = rng.int(10_000, proceedsCents - 1_000);
        const last4 = String(rng.int(1000, 9999));
        const hasAccount = rng.bool();
        const broker = rng.pick(["Synthetic Exchange", "Digital Custody LLC", "Coin Ledger Demo"]);
        const description = kind === "detail" ? "0.5 BTC" : "1099-B statement summary";
        const dateAcquired = kind === "detail" ? (term === "short" ? "2025-02-01" : "2022-02-01") : undefined;
        const dateSold = kind === "detail" ? "2025-08-15" : undefined;
        return {
          term,
          kind,
          legacyCount,
          incomingCount,
          proceedsCents,
          costBasisCents,
          last4,
          hasAccount,
          broker,
          description,
          dateAcquired,
          dateSold,
        };
      },
      check: async (sample) => {
        const docId = `legacy-1099da-${sample.kind}-${sample.last4}-${sample.legacyCount}-${sample.incomingCount}`;
        const nativeRow = {
          payerOrEmployerName: sample.broker,
          source: "crypto" as const,
          term: sample.term,
          ...(sample.hasAccount ? { accountLast4: sample.last4 } : {}),
          ...(sample.kind === "detail"
            ? { description: sample.description, dateAcquired: sample.dateAcquired, dateSold: sample.dateSold }
            : {}),
          proceeds: dollars(sample.proceedsCents),
          basis: dollars(sample.costBasisCents),
        };
        const doc =
          sample.kind === "detail"
            ? { documentId: docId, capitalLots: Array.from({ length: sample.incomingCount }, () => ({ ...nativeRow })) }
            : { documentId: docId, form1099BSummaries: Array.from({ length: sample.incomingCount }, () => ({ ...nativeRow })) };

        const fresh = await submit({ documents: [doc] });
        expect(fresh.draft.capitalLots).toHaveLength(sample.incomingCount);
        for (const lot of fresh.draft.capitalLots as CapitalLot[]) {
          expect(lot.covered).toBe(false);
          expect(lot.source).toBe("crypto");
        }
        const freshReplay = await submit({ draft: fresh.draft, documents: [doc] });
        expect(freshReplay.draft.capitalLots).toHaveLength(sample.incomingCount);
        expect(freshReplay.deduplicatedCount).toBe(sample.incomingCount);
        expect(freshReplay.appliedCount).toBe(0);

        const existingLots = Array.from({ length: sample.legacyCount }, (_, index) =>
          legacyCryptoLot(docId, index, {
            broker: sample.broker,
            accountId: sample.hasAccount ? `****${sample.last4}` : undefined,
            description: sample.description,
            term: sample.term,
            proceedsCents: sample.proceedsCents,
            costBasisCents: sample.costBasisCents,
            dateAcquired: sample.dateAcquired,
            dateSold: sample.dateSold,
          }),
        );
        const replayed = await submit({ draft: baseDraft(existingLots), documents: [doc] });
        const expectedTotal = Math.max(sample.legacyCount, sample.incomingCount);
        const expectedDedup = Math.min(sample.legacyCount, sample.incomingCount);
        const expectedAdded = Math.max(0, sample.incomingCount - sample.legacyCount);
        const expectedGain = expectedTotal * (sample.proceedsCents - sample.costBasisCents);

        expect(replayed.draft.capitalLots).toHaveLength(expectedTotal);
        expect(replayed.deduplicatedCount).toBe(expectedDedup);
        expect(replayed.appliedCount).toBe(expectedAdded);
        const coveredLots = (replayed.draft.capitalLots as CapitalLot[]).filter((lot) => lot.covered);
        const noncoveredLots = (replayed.draft.capitalLots as CapitalLot[]).filter((lot) => !lot.covered);
        expect(coveredLots).toHaveLength(sample.legacyCount);
        expect(noncoveredLots).toHaveLength(expectedAdded);
        expect(scheduleDGainCents(replayed.draft, sample.term)).toBe(expectedGain);
        if (expectedAdded === 0) {
          expect(replayed.documents.map((item: { status: string }) => item.status)).toEqual(["needs_review"]);
        }
      },
    });
  });

  it("matches exact covered: true rows before legacy fallback within the same document", async () => {
    const docId = "mixed-explicit-and-omitted-1099da";
    const existing = [
      legacyCryptoLot(docId, 0, {
        broker: "Synthetic Exchange",
        accountId: "****4321",
        description: "1 ETH",
        term: "short",
        proceedsCents: 300_000,
        costBasisCents: 200_000,
        dateAcquired: "2025-01-10",
        dateSold: "2025-06-10",
      }),
    ];
    const baseRow = {
      payerOrEmployerName: "Synthetic Exchange",
      source: "crypto" as const,
      accountLast4: "4321",
      description: "1 ETH",
      dateAcquired: "2025-01-10",
      dateSold: "2025-06-10",
      term: "short" as const,
      proceeds: dollars(300_000),
      basis: dollars(200_000),
    };
    const res = await submit({
      draft: baseDraft(existing),
      documents: [{ documentId: docId, capitalLots: [{ ...baseRow }, { ...baseRow, form8949Box: "G" }] }],
    });
    expect(res.draft.capitalLots).toHaveLength(2);
    expect(res.deduplicatedCount).toBe(1);
    expect(res.appliedCount).toBe(1);
    expect((res.draft.capitalLots as CapitalLot[]).map((lot) => lot.covered).sort()).toEqual([false, true]);
    expect(scheduleDGainCents(res.draft, "short")).toBe(200_000);
  });

  it("does not conflate cross-document replays or explicit coverage/box evidence with legacy covered: true lots", async () => {
    await runAsyncProperty({
      name: "legacy-1099da-no-cross-doc-or-explicit-conflation",
      runs: 40,
      baseSeed: 0x932_102,
      generate: (rng) => {
        const term = rng.pick(["short", "long"] as const);
        const proceedsCents = rng.int(50_000, 1_200_000);
        const costBasisCents = rng.int(10_000, proceedsCents - 1_000);
        const mode = rng.pick([
          "other_doc_omitted",
          "same_doc_explicit_false",
          "same_doc_box_noncovered",
          "same_doc_unreported",
          "same_doc_summary_box",
        ] as const);
        const last4 = String(rng.int(1000, 9999));
        return { term, proceedsCents, costBasisCents, mode, last4 };
      },
      check: async ({ term, proceedsCents, costBasisCents, mode, last4 }) => {
        const docA = `legacy-doc-a-${last4}-${mode}`;
        const docB = `legacy-doc-b-${last4}-${mode}`;
        const existing = [
          legacyCryptoLot(docA, 0, {
            broker: "Synthetic Exchange",
            accountId: `****${last4}`,
            description: "2 SOL",
            term,
            proceedsCents,
            costBasisCents,
            dateAcquired: term === "short" ? "2025-01-15" : "2022-01-15",
            dateSold: "2025-07-15",
          }),
        ];
        const detail = {
          payerOrEmployerName: "Synthetic Exchange",
          source: "crypto" as const,
          accountLast4: last4,
          description: "2 SOL",
          dateAcquired: term === "short" ? "2025-01-15" : "2022-01-15",
          dateSold: "2025-07-15",
          term,
          proceeds: dollars(proceedsCents),
          basis: dollars(costBasisCents),
        };
        const noncoveredBox = term === "short" ? "H" : "K";
        const documents =
          mode === "other_doc_omitted"
            ? [{ documentId: docB, capitalLots: [detail] }]
            : mode === "same_doc_explicit_false"
              ? [{ documentId: docA, capitalLots: [{ ...detail, covered: false }] }]
              : mode === "same_doc_box_noncovered"
                ? [{ documentId: docA, capitalLots: [{ ...detail, form8949Box: noncoveredBox }] }]
                : mode === "same_doc_unreported"
                  ? [{ documentId: docA, capitalLots: [{ ...detail, reportedOn1099B: false }] }]
                  : [
                      {
                        documentId: docA,
                        capitalLots: [detail],
                        form1099BSummaries: [
                          {
                            payerOrEmployerName: "Synthetic Exchange",
                            source: "crypto" as const,
                            accountLast4: last4,
                            term,
                            form8949Box: noncoveredBox,
                            proceeds: dollars(proceedsCents),
                            basis: dollars(costBasisCents),
                          },
                        ],
                      },
                    ];

        const res = await submit({ draft: baseDraft(existing), documents });
        expect(res.draft.capitalLots).toHaveLength(2);
        expect(res.appliedCount).toBe(1);
        expect(res.deduplicatedCount).toBe(0);
        expect(scheduleDGainCents(res.draft, term)).toBe(2 * (proceedsCents - costBasisCents));
      },
    });
  });

  it("carries withholding onto the matched legacy lot and keeps masked/unmasked replay safety", async () => {
    const docId = "legacy-withholding-and-masking";
    const existing = [
      legacyCryptoLot(docId, 0, {
        broker: "Synthetic Exchange",
        accountId: "ACCT-1234-6789",
        description: "0.25 BTC",
        term: "long",
        proceedsCents: 800_000,
        costBasisCents: 500_000,
        dateAcquired: "2022-03-01",
        dateSold: "2025-09-01",
      }),
    ];
    const replayed = await submit({
      draft: baseDraft(existing),
      documents: [
        {
          documentId: docId,
          capitalLots: [
            {
              payerOrEmployerName: "Synthetic Exchange",
              source: "crypto",
              accountLast4: "6789",
              description: "0.25 BTC",
              dateAcquired: "2022-03-01",
              dateSold: "2025-09-01",
              term: "long",
              proceeds: dollars(800_000),
              basis: dollars(500_000),
              fedWithheld: dollars(24_000),
              states: [{ state: "CA", stateTaxWithheld: dollars(10_000) }],
            },
          ],
        },
      ],
    });
    expect(replayed.draft.capitalLots).toHaveLength(1);
    expect(replayed.deduplicatedCount).toBe(1);
    expect(replayed.draft.capitalLots[0]).toMatchObject({
      covered: true,
      box4FedWithheldCents: 24_000,
      state: "CA",
      box16StateWithholdingCents: 10_000,
    });
    expect(scheduleDGainCents(replayed.draft, "long")).toBe(300_000);

    const ambiguousDocId = "legacy-ambiguous-unmasked";
    const ambiguousExisting = [
      legacyCryptoLot(ambiguousDocId, 0, {
        broker: "Synthetic Exchange",
        accountId: "ACCT-1111-6789",
        description: "0.25 BTC",
        term: "long",
        proceedsCents: 800_000,
        costBasisCents: 500_000,
        dateAcquired: "2022-03-01",
        dateSold: "2025-09-01",
      }),
      legacyCryptoLot(ambiguousDocId, 1, {
        broker: "Synthetic Exchange",
        accountId: "ACCT-2222-6789",
        description: "0.25 BTC",
        term: "long",
        proceedsCents: 800_000,
        costBasisCents: 500_000,
        dateAcquired: "2022-03-01",
        dateSold: "2025-09-01",
      }),
    ];
    const ambiguousReplay = await submit({
      draft: baseDraft(ambiguousExisting),
      documents: [
        {
          documentId: ambiguousDocId,
          capitalLots: [
            {
              payerOrEmployerName: "Synthetic Exchange",
              source: "crypto",
              accountLast4: "6789",
              description: "0.25 BTC",
              dateAcquired: "2022-03-01",
              dateSold: "2025-09-01",
              term: "long",
              proceeds: dollars(800_000),
              basis: dollars(500_000),
            },
          ],
        },
      ],
    });
    expect(ambiguousReplay.draft.capitalLots).toHaveLength(3);
    expect(ambiguousReplay.appliedCount).toBe(1);
    expect(ambiguousReplay.deduplicatedCount).toBe(0);
    expect(scheduleDGainCents(ambiguousReplay.draft, "long")).toBe(900_000);
  });

  it("matches legacy corrected omitted-coverage 1099-DA lots without matching normal lots", async () => {
    const docId = "legacy-corrected-1099da";
    const existing = [
      legacyCryptoLot(docId, 0, {
        broker: "Synthetic Exchange",
        accountId: "****9876",
        description: "100 USDC",
        term: "short",
        proceedsCents: 250_000,
        costBasisCents: 200_000,
        dateAcquired: "2025-02-01",
        dateSold: "2025-08-01",
        corrected: true,
      }),
    ];
    const res = await submit({
      draft: baseDraft(existing),
      documents: [
        {
          documentId: docId,
          capitalLots: [
            {
              payerOrEmployerName: "Synthetic Exchange",
              source: "crypto",
              accountLast4: "9876",
              description: "100 USDC",
              dateAcquired: "2025-02-01",
              dateSold: "2025-08-01",
              term: "short",
              proceeds: dollars(250_000),
              basis: dollars(200_000),
              corrected: true,
            },
          ],
        },
      ],
    });
    expect(res.draft.capitalLots).toHaveLength(1);
    expect(res.deduplicatedCount).toBe(1);
    expect(res.appliedCount).toBe(0);
    expect(scheduleDGainCents(res.draft, "short")).toBe(50_000);
  });
});
