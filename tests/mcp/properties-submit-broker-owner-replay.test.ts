import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const PRIMARY_NAME = "Jordan Primary";
const SPOUSE_NAME = "Alex Spouse";
const DOC_A = `taxharness-pdf-v1:1:${"b".repeat(64)}`;
const DOC_B = `taxharness-pdf-v1:1:${"c".repeat(64)}`;

function parsePayload(result: { content: Array<{ text: string }> }): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

describe("submit extraction broker ownerHint joint precedence and ownerless replay", () => {
  it("keeps ownerHint joint over spouse recipientName on transaction and summary rows and includes joint gain on MFS", async () => {
    const submitted = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfs",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
      documents: [
        {
          documentId: DOC_A,
          pageNumber: 1,
          w2s: [{ payerOrEmployerName: "Primary Corp", employeeName: PRIMARY_NAME, box1Wages: "100000.00" }],
          capitalLots: [
            {
              source: "1099-b",
              payerOrEmployerName: "Joint Detail Broker",
              description: "10 SH ACME",
              term: "long",
              covered: true,
              proceeds: "12000.00",
              basis: "10000.00",
              ownerHint: "joint",
              recipientName: SPOUSE_NAME,
            },
          ],
          form1099BSummaries: [
            {
              payerOrEmployerName: "Joint Summary Broker",
              term: "short",
              covered: true,
              proceeds: "8000.00",
              basis: "5000.00",
              ownerHint: "joint",
              recipientName: SPOUSE_NAME,
            },
          ],
        },
      ],
    });
    expect(submitted.isError).toBeUndefined();
    const draft = TaxReturnInputSchema.parse(parsePayload(submitted).draft);
    expect(draft.capitalLots).toHaveLength(2);
    expect(draft.capitalLots.every((lot) => lot.owner === "joint")).toBe(true);

    const oracle = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfs",
        w2s: [{ id: "w2-1", employer: "Primary Corp", owner: "primary", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
        capitalLots: [
          {
            id: "lot-1",
            owner: "joint",
            source: "1099-b",
            broker: "Joint Detail Broker",
            description: "10 SH ACME",
            term: "long",
            covered: true,
            proceedsCents: 1_200_000,
            costBasisCents: 1_000_000,
          },
          {
            id: "lot-2",
            owner: "joint",
            source: "1099-b",
            broker: "Joint Summary Broker",
            description: "1099-B statement summary",
            term: "short",
            covered: true,
            proceedsCents: 800_000,
            costBasisCents: 500_000,
          },
        ],
      }),
    );
    const calc = calculateReturn(draft);
    expect(calc.federal.agiCents).toBe(oracle.federal.agiCents);
    expect(calc.federal.totalTaxCents).toBe(oracle.federal.totalTaxCents);
  });

  it("updates ownerless same-document lot to spouse on replay without duplicating lots or losing id and withholding", async () => {
    const statement = {
      documentId: DOC_A,
      pageNumber: 1,
      capitalLots: [
        {
          source: "1099-b",
          payerOrEmployerName: "Spouse Equity Broker",
          accountLast4: "4321",
          description: "25 SH BETA",
          dateAcquired: "2023-01-10",
          dateSold: "2025-06-15",
          term: "long",
          covered: true,
          proceeds: "15000.00",
          basis: "10000.00",
          fedWithheld: "500.00",
          recipientName: SPOUSE_NAME,
        },
      ],
    };

    const first = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "mfj", documents: [statement] });
    expect(first.isError).toBeUndefined();
    const firstDraft = TaxReturnInputSchema.parse(parsePayload(first).draft);
    expect(firstDraft.capitalLots).toHaveLength(1);
    expect(firstDraft.capitalLots[0]?.owner).toBeUndefined();
    const originalId = firstDraft.capitalLots[0]?.id;
    expect(firstDraft.capitalLots[0]?.box4FedWithheldCents).toBe(50_000);

    const replayMfj = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
      draft: firstDraft,
      documents: [statement],
    });
    expect(replayMfj.isError).toBeUndefined();
    const replayPayload = parsePayload(replayMfj);
    const replayDraft = TaxReturnInputSchema.parse(replayPayload.draft);
    expect(replayDraft.capitalLots).toHaveLength(1);
    expect(replayDraft.capitalLots[0]?.id).toBe(originalId);
    expect(replayDraft.capitalLots[0]?.owner).toBe("spouse");
    expect(replayDraft.capitalLots[0]?.box4FedWithheldCents).toBe(50_000);

    const mfjCalc = calculateReturn(replayDraft);
    expect(mfjCalc.federal.agiCents).toBe(500_000);

    const mfsCalc = calculateReturn({ ...replayDraft, filingStatus: "mfs" });
    expect(mfsCalc.federal.agiCents).toBe(0);
  });

  it("matches duplicate identical ownerless lots one-to-one on same-document replay without cross-document or explicit-owner overwrite", async () => {
    const pairStatement = {
      documentId: DOC_A,
      pageNumber: 1,
      capitalLots: [
        {
          source: "1099-b",
          payerOrEmployerName: "Twin Broker",
          description: "5 SH GAMMA",
          dateAcquired: "2024-02-01",
          dateSold: "2025-07-01",
          term: "long",
          covered: true,
          proceeds: "3000.00",
          basis: "2000.00",
          recipientName: SPOUSE_NAME,
        },
        {
          source: "1099-b",
          payerOrEmployerName: "Twin Broker",
          description: "5 SH GAMMA",
          dateAcquired: "2024-02-01",
          dateSold: "2025-07-01",
          term: "long",
          covered: true,
          proceeds: "3000.00",
          basis: "2000.00",
          recipientName: SPOUSE_NAME,
        },
      ],
    };
    const firstPair = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "mfj", documents: [pairStatement] });
    const firstPairDraft = TaxReturnInputSchema.parse(parsePayload(firstPair).draft);
    expect(firstPairDraft.capitalLots).toHaveLength(2);
    const pairIds = firstPairDraft.capitalLots.map((lot) => lot.id);

    const replayedPair = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
      draft: firstPairDraft,
      documents: [pairStatement],
    });
    const replayedPairDraft = TaxReturnInputSchema.parse(parsePayload(replayedPair).draft);
    expect(replayedPairDraft.capitalLots).toHaveLength(2);
    expect(replayedPairDraft.capitalLots.map((lot) => lot.id)).toEqual(pairIds);
    expect(replayedPairDraft.capitalLots.every((lot) => lot.owner === "spouse")).toBe(true);

    const singleStatement = {
      documentId: DOC_A,
      pageNumber: 1,
      capitalLots: [
        {
          source: "1099-b",
          payerOrEmployerName: "Cross Doc Broker",
          description: "10 SH DELTA",
          dateAcquired: "2024-03-01",
          dateSold: "2025-08-01",
          term: "long",
          covered: true,
          proceeds: "6000.00",
          basis: "4000.00",
          recipientName: SPOUSE_NAME,
        },
      ],
    };
    const firstSingle = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "mfj", documents: [singleStatement] });
    const firstSingleDraft = TaxReturnInputSchema.parse(parsePayload(firstSingle).draft);

    const differentDoc = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
      draft: firstSingleDraft,
      documents: [{ ...singleStatement, documentId: DOC_B }],
    });
    const differentDocDraft = TaxReturnInputSchema.parse(parsePayload(differentDoc).draft);
    expect(differentDocDraft.capitalLots).toHaveLength(2);
    expect(differentDocDraft.capitalLots[0]?.owner).toBeUndefined();
    expect(differentDocDraft.capitalLots[1]?.owner).toBe("spouse");

    const explicitPrimaryDraft = TaxReturnInputSchema.parse({
      ...firstSingleDraft,
      capitalLots: firstSingleDraft.capitalLots.map((lot) => ({ ...lot, owner: "primary" as const })),
    });
    const sameDocExplicit = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
      draft: explicitPrimaryDraft,
      documents: [singleStatement],
    });
    const sameDocExplicitDraft = TaxReturnInputSchema.parse(parsePayload(sameDocExplicit).draft);
    expect(sameDocExplicitDraft.capitalLots).toHaveLength(2);
    expect(sameDocExplicitDraft.capitalLots[0]?.owner).toBe("primary");
    expect(sameDocExplicitDraft.capitalLots[1]?.owner).toBe("spouse");

    const mixedReplay = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
      draft: firstSingleDraft,
      documents: [
        {
          documentId: DOC_A,
          pageNumber: 1,
          capitalLots: [
            {
              source: "1099-b",
              payerOrEmployerName: "Cross Doc Broker",
              description: "10 SH DELTA",
              dateAcquired: "2024-03-01",
              dateSold: "2025-08-01",
              term: "long",
              covered: true,
              proceeds: "6000.00",
              basis: "4000.00",
            },
            {
              source: "1099-b",
              payerOrEmployerName: "Cross Doc Broker",
              description: "10 SH DELTA",
              dateAcquired: "2024-03-01",
              dateSold: "2025-08-01",
              term: "long",
              covered: true,
              proceeds: "6000.00",
              basis: "4000.00",
              recipientName: SPOUSE_NAME,
            },
          ],
        },
      ],
    });
    const mixedDraft = TaxReturnInputSchema.parse(parsePayload(mixedReplay).draft);
    expect(mixedDraft.capitalLots).toHaveLength(2);
    expect(mixedDraft.capitalLots[0]?.owner).toBeUndefined();
    expect(mixedDraft.capitalLots[1]?.owner).toBe("spouse");
  });

  it("updates ownerless 1099-DA and 1099-B summary lots to spouse on same-document replay without duplicating", async () => {
    const doc = {
      documentId: DOC_A,
      pageNumber: 1,
      capitalLots: [
        {
          source: "crypto",
          payerOrEmployerName: "Spouse Crypto Exchange",
          term: "short",
          covered: true,
          proceeds: "9000.00",
          basis: "6000.00",
          recipientName: SPOUSE_NAME,
        },
      ],
      form1099BSummaries: [
        {
          payerOrEmployerName: "Spouse Summary Broker",
          term: "long",
          covered: true,
          proceeds: "14000.00",
          basis: "10000.00",
          recipientName: SPOUSE_NAME,
        },
      ],
    };
    const first = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "mfj", documents: [doc] });
    const firstDraft = TaxReturnInputSchema.parse(parsePayload(first).draft);
    expect(firstDraft.capitalLots).toHaveLength(2);
    const originalIds = firstDraft.capitalLots.map((lot) => lot.id);

    const replay = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus: "mfj",
      primaryNames: [PRIMARY_NAME],
      spouseNames: [SPOUSE_NAME],
      draft: firstDraft,
      documents: [doc],
    });
    const replayDraft = TaxReturnInputSchema.parse(parsePayload(replay).draft);
    expect(replayDraft.capitalLots).toHaveLength(2);
    expect(replayDraft.capitalLots.map((lot) => lot.id)).toEqual(originalIds);
    expect(replayDraft.capitalLots.every((lot) => lot.owner === "spouse")).toBe(true);
    expect(calculateReturn(replayDraft).federal.agiCents).toBe(700_000);
    expect(calculateReturn({ ...replayDraft, filingStatus: "mfs" }).federal.agiCents).toBe(0);
  });

  it("satisfies independent MFJ/MFS oracles for joint precedence and spouse replay across random gains and withholding", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1_000, max: 50_000 }),
        fc.integer({ min: 100, max: 25_000 }),
        fc.integer({ min: 0, max: 5_000 }),
        async (basisDollars, gainDollars, withheldDollars) => {
          const proceedsDollars = basisDollars + gainDollars;
          const jointSubmit = await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "mfs",
            primaryNames: [PRIMARY_NAME],
            spouseNames: [SPOUSE_NAME],
            documents: [
              {
                documentId: DOC_A,
                pageNumber: 1,
                capitalLots: [
                  {
                    source: "1099-b",
                    payerOrEmployerName: "Joint Prop Broker",
                    term: "long",
                    covered: true,
                    proceeds: `${proceedsDollars}.00`,
                    basis: `${basisDollars}.00`,
                    ownerHint: "joint",
                    recipientName: SPOUSE_NAME,
                  },
                ],
              },
            ],
          });
          const jointDraft = TaxReturnInputSchema.parse(parsePayload(jointSubmit).draft);
          expect(jointDraft.capitalLots[0]?.owner).toBe("joint");
          const jointCalc = calculateReturn(jointDraft);
          expect(jointCalc.federal.agiCents).toBe(gainDollars * 100);

          const spouseDoc = {
            documentId: DOC_B,
            pageNumber: 1,
            capitalLots: [
              {
                source: "1099-b",
                payerOrEmployerName: "Spouse Prop Broker",
                term: "short",
                covered: true,
                proceeds: `${proceedsDollars}.00`,
                basis: `${basisDollars}.00`,
                ...(withheldDollars > 0 ? { fedWithheld: `${withheldDollars}.00` } : {}),
                recipientName: SPOUSE_NAME,
              },
            ],
          };
          const initial = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "mfj", documents: [spouseDoc] });
          const initialDraft = TaxReturnInputSchema.parse(parsePayload(initial).draft);
          const initialId = initialDraft.capitalLots[0]?.id;

          const replayed = await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "mfj",
            primaryNames: [PRIMARY_NAME],
            spouseNames: [SPOUSE_NAME],
            draft: initialDraft,
            documents: [spouseDoc],
          });
          const replayedDraft = TaxReturnInputSchema.parse(parsePayload(replayed).draft);
          expect(replayedDraft.capitalLots).toHaveLength(1);
          expect(replayedDraft.capitalLots[0]?.id).toBe(initialId);
          expect(replayedDraft.capitalLots[0]?.owner).toBe("spouse");
          expect(replayedDraft.capitalLots[0]?.box4FedWithheldCents ?? 0).toBe(withheldDollars * 100);
          expect(calculateReturn(replayedDraft).federal.agiCents).toBe(gainDollars * 100);
          expect(calculateReturn({ ...replayedDraft, filingStatus: "mfs" }).federal.agiCents).toBe(0);
        },
      ),
      { numRuns: 20 },
    );
  });
});
