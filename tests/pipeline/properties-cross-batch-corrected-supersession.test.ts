import { describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { mergeReconciledWithDraft } from "../../src/mcp/submit/assembly.js";
import { mergeSubmittedLots } from "../../src/mcp/submit/crossfoot.js";
import { applyForm1098ScheduleAAssembly } from "../../src/mcp/submit/form1098-assembly.js";
import type { PostExtractionAssemblyResult } from "../../src/pipeline/post-extract-assembly.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import {
  CapitalLotSchema,
  Form1098Schema,
  Form1099DivSchema,
  Form1099IntSchema,
  Form3921ExerciseSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { ScheduleK1DetailSchema } from "../../src/tax/core/schemas-k1.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runProperty } from "../helpers/property-harness.js";
import { ALL_TWENTY_FAMILIES, draftOf } from "./helpers-corrected-supersession.js";

function mergeTwoCorrected(first: Partial<TaxReturnInputDraft>, second: Partial<TaxReturnInputDraft>) {
  const base = { taxInput: draftOf(first), audit: [], fileKeys: ["batch-c1.pdf:1"], importWarnings: [], totalCostUsd: 0 };
  return mergeDraftBatch(base, { taxInput: draftOf(second), fileKeys: ["batch-c2.pdf:2"] });
}

describe("Cross-batch corrected-to-corrected supersession across all 20 form families", () => {
  it("supersedes prior corrected records across all 20 families via mergeDraftBatch and mergeIngestBatch", () => {
    for (const family of ALL_TWENTY_FAMILIES) {
      const firstAmt = 400_000;
      const secondAmt = 520_000;
      const merged = mergeTwoCorrected(family.make(firstAmt, `${family.name}-c1`), family.make(secondAmt, `${family.name}-c2`));
      expect(family.count(merged.taxInput), `${family.name} mergeDraftBatch count`).toBe(1);
      expect(family.readAmount(merged.taxInput), `${family.name} mergeDraftBatch amount`).toBe(secondAmt);
      expect(family.allCorrected(merged.taxInput), `${family.name} mergeDraftBatch corrected`).toBe(true);

      const uiEmpty = { taxInput: draftOf(), audit: [], importWarnings: [], totalCostUsd: 0 };
      const ui1 = mergeIngestBatch(uiEmpty, {
        taxInput: draftOf(family.make(firstAmt, `${family.name}-u1`)),
        audit: [],
        files: [new File(["c1"], `${family.name}-c1.pdf`, { lastModified: 1_700_000_000_001 })],
        importWarnings: [],
        totalCostUsd: 0,
      });
      const ui2 = mergeIngestBatch(ui1, {
        taxInput: draftOf(family.make(secondAmt, `${family.name}-u2`)),
        audit: [],
        files: [new File(["c2"], `${family.name}-c2.pdf`, { lastModified: 1_700_000_000_002 })],
        importWarnings: [],
        totalCostUsd: 0,
      });
      expect(family.count(ui2.taxInput), `${family.name} mergeIngestBatch count`).toBe(1);
      expect(family.readAmount(ui2.taxInput), `${family.name} mergeIngestBatch amount`).toBe(secondAmt);
      expect(family.allCorrected(ui2.taxInput), `${family.name} mergeIngestBatch corrected`).toBe(true);
    }
  });

  it("matches single-batch tax oracle (AGI, federal tax, Form 6251 AMT) on sequential multi-form corrected merges", () => {
    runProperty({
      name: "multi-form sequential corrected merge matches single-batch oracle",
      runs: 25,
      baseSeed: 2025_77,
      generate: (rng) => ({
        wages1: rng.int(8_000_000, 14_000_000),
        wages2: rng.int(8_500_000, 15_000_000),
        div1: rng.int(100_000, 500_000),
        div2: rng.int(150_000, 600_000),
        int1: rng.int(50_000, 300_000),
        int2: rng.int(75_000, 350_000),
        k1Amt1: rng.int(100_000, 800_000),
        k1Amt2: rng.int(150_000, 900_000),
        isoShares1: rng.int(500, 1_500),
        isoShares2: rng.int(600, 1_800),
        mort1: rng.int(600_000, 1_200_000),
        mort2: rng.int(700_000, 1_400_000),
      }),
      check: ({ wages1, wages2, div1, div2, int1, int2, k1Amt1, k1Amt2, isoShares1, isoShares2, mort1, mort2 }) => {
        const buildBatch = (tag: string, wages: number, div: number, intr: number, k1: number, isoShares: number, mort: number) =>
          draftOf({
            w2s: [
              W2Schema.parse({
                id: `w2-${tag}`,
                owner: "primary",
                employer: "Acme Corp",
                box1WagesCents: wages,
                box2FedWithheldCents: Math.trunc(wages / 5),
                corrected: true,
                accountLast4: "4401",
              }),
            ],
            form1099Divs: [
              Form1099DivSchema.parse({
                id: `div-${tag}`,
                payer: "Vanguard",
                box1aOrdinaryDividendsCents: div,
                corrected: true,
                accountLast4: "4402",
              }),
            ],
            form1099Ints: [
              Form1099IntSchema.parse({
                id: `int-${tag}`,
                payer: "Ally Bank",
                box1InterestCents: intr,
                corrected: true,
                accountLast4: "4403",
              }),
            ],
            scheduleK1s: [
              ScheduleK1DetailSchema.parse({
                id: `k1-${tag}`,
                form: "1065",
                entityName: "Oak LP",
                ein: "12-3454404",
                owner: "primary",
                ordinaryBusinessCents: k1,
                corrected: true,
                accountLast4: "4404",
              }),
            ],
            isoBargainElementCents: isoShares * 4_000,
            isoExercises: [
              Form3921ExerciseSchema.parse({
                id: `iso-${tag}`,
                corporation: "Acme Corp",
                dateGranted: "2022-01-15",
                dateExercised: "2025-03-10",
                exercisePricePerShareMicros: 10_000_000,
                fmvPerShareAtExerciseMicros: 50_000_000,
                sharesTransferred: isoShares,
                bargainElementCents: isoShares * 4_000,
                corrected: true,
                accountLast4: "4405",
              }),
            ],
            form1098s: [
              Form1098Schema.parse({
                id: `m-${tag}`,
                lender: "Chase",
                box1MortgageInterestCents: mort,
                box6PointsPaidCents: 0,
                box10PropertyTaxesCents: 0,
                corrected: true,
                accountLast4: "4406",
              }),
            ],
            scheduleA: {
              mortgageInterestCents: mort,
              realEstateTaxesCents: 0,
              stateAndLocalTaxesCents: 0,
              charitableCashCents: 0,
              charitableNonCashCents: 0,
              medicalExpensesCents: 0,
              otherItemizedCents: 0,
            },
          });

        const c1 = buildBatch("c1", wages1, div1, int1, k1Amt1, isoShares1, mort1);
        const c2 = buildBatch("c2", wages2, div2, int2, k1Amt2, isoShares2, mort2);
        const merged = mergeDraftBatch(
          { taxInput: c1, audit: [], fileKeys: ["c1.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: c2, fileKeys: ["c2.pdf:2"] },
        );
        const actual = calculateReturn(TaxReturnInputSchema.parse(merged.taxInput)).federal;
        const oracle = calculateReturn(TaxReturnInputSchema.parse(c2)).federal;
        expect(actual.agiCents).toBe(oracle.agiCents);
        expect(actual.totalTaxCents).toBe(oracle.totalTaxCents);
        expect(actual.amtCents).toBe(oracle.amtCents);
      },
    });
  });

  it("keeps unrelated corrected accounts intact and preserves ambiguity warnings without mutating corrected flags", () => {
    const partial = mergeTwoCorrected(
      {
        form1099Divs: [
          Form1099DivSchema.parse({
            id: "d-a1",
            payer: "Vanguard",
            box1aOrdinaryDividendsCents: 100_000,
            corrected: true,
            accountLast4: "1111",
          }),
          Form1099DivSchema.parse({
            id: "d-a2",
            payer: "Vanguard",
            box1aOrdinaryDividendsCents: 200_000,
            corrected: true,
            accountLast4: "2222",
          }),
        ],
      },
      {
        form1099Divs: [
          Form1099DivSchema.parse({
            id: "d-a1-v2",
            payer: "Vanguard",
            box1aOrdinaryDividendsCents: 150_000,
            corrected: true,
            accountLast4: "1111",
          }),
        ],
      },
    );
    expect(partial.taxInput.form1099Divs).toHaveLength(2);
    expect(partial.taxInput.form1099Divs?.find((r) => r.accountLast4 === "1111")?.box1aOrdinaryDividendsCents).toBe(150_000);
    expect(partial.taxInput.form1099Divs?.find((r) => r.accountLast4 === "2222")?.box1aOrdinaryDividendsCents).toBe(200_000);
    expect(partial.taxInput.form1099Divs?.every((r) => r.corrected === true)).toBe(true);

    const ambiguous = mergeTwoCorrected(
      {
        w2s: [
          W2Schema.parse({
            id: "w-1",
            owner: "primary",
            employer: "Acme Corp",
            box1WagesCents: 5_000_000,
            box2FedWithheldCents: 0,
            corrected: true,
          }),
          W2Schema.parse({
            id: "w-2",
            owner: "primary",
            employer: "Acme Corp",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            corrected: true,
          }),
        ],
      },
      {
        w2s: [
          W2Schema.parse({
            id: "w-3",
            owner: "primary",
            employer: "Acme Corp",
            box1WagesCents: 5_500_000,
            box2FedWithheldCents: 0,
            corrected: true,
          }),
        ],
      },
    );
    expect(ambiguous.taxInput.w2s).toHaveLength(3);
    expect(ambiguous.taxInput.w2s?.every((r) => r.corrected === true)).toBe(true);
    expect(ambiguous.importWarnings.some((w) => /Multiple original Form W-2/.test(w.message))).toBe(true);
  });

  it("retains unchanged lots in multi-lot corrected Form 1099-B without dropping them and isolates 1099-DA", () => {
    const lotChanged1 = CapitalLotSchema.parse({
      id: "lot-1",
      broker: "Schwab",
      accountId: "12345678",
      accountLast4: "5678",
      description: "10 sh AAPL",
      dateAcquired: "2023-01-10",
      dateSold: "2025-04-10",
      proceedsCents: 100_000,
      costBasisCents: 80_000,
      term: "long",
      source: "1099-b",
      corrected: true,
    });
    const lotUnchanged = CapitalLotSchema.parse({
      id: "lot-2",
      broker: "Schwab",
      accountId: "12345678",
      accountLast4: "5678",
      description: "20 sh MSFT",
      dateAcquired: "2023-02-10",
      dateSold: "2025-05-10",
      proceedsCents: 200_000,
      costBasisCents: 150_000,
      term: "long",
      source: "1099-b",
      corrected: true,
    });
    const lotCrypto = CapitalLotSchema.parse({
      id: "lot-crypto",
      broker: "Schwab",
      accountId: "12345678",
      accountLast4: "5678",
      description: "1 BTC",
      dateAcquired: "2023-03-10",
      dateSold: "2025-06-10",
      proceedsCents: 300_000,
      costBasisCents: 250_000,
      term: "long",
      source: "crypto",
      corrected: true,
    });
    const merged = mergeTwoCorrected(
      { capitalLots: [lotChanged1, lotUnchanged, lotCrypto] },
      {
        capitalLots: [
          { ...lotChanged1, id: "lot-1-v2", proceedsCents: 125_000 },
          { ...lotUnchanged, id: "lot-2-v2" },
        ],
      },
    );
    expect(merged.taxInput.capitalLots).toHaveLength(3);
    const nonCrypto = (merged.taxInput.capitalLots ?? []).filter((l) => l.source !== "crypto");
    const crypto = (merged.taxInput.capitalLots ?? []).filter((l) => l.source === "crypto");
    expect(nonCrypto.map((l) => l.proceedsCents).sort((a, b) => a - b)).toEqual([125_000, 200_000]);
    expect(crypto.map((l) => l.proceedsCents)).toEqual([300_000]);
    expect(merged.taxInput.capitalLots?.every((l) => l.corrected === true)).toBe(true);
    expect(merged.importWarnings.some((w) => /duplicate lots from an earlier upload/.test(w.message))).toBe(false);
  });

  it("respects Form 3921 event-date compatibility and keeps identical re-uploads idempotent", () => {
    const ex1 = Form3921ExerciseSchema.parse({
      id: "iso-1",
      corporation: "Startup Inc",
      dateGranted: "2022-01-15",
      dateExercised: "2025-03-10",
      exercisePricePerShareMicros: 10_000_000,
      fmvPerShareAtExerciseMicros: 50_000_000,
      sharesTransferred: 100,
      bargainElementCents: 400_000,
      corrected: true,
      accountLast4: "7701",
    });
    const exDifferentDate = Form3921ExerciseSchema.parse({
      ...ex1,
      id: "iso-2",
      dateExercised: "2025-06-15",
      sharesTransferred: 150,
      bargainElementCents: 600_000,
    });
    const keptBoth = mergeTwoCorrected(
      { isoBargainElementCents: 400_000, isoExercises: [ex1] },
      { isoBargainElementCents: 600_000, isoExercises: [exDifferentDate] },
    );
    expect(keptBoth.taxInput.isoExercises).toHaveLength(2);
    expect(keptBoth.taxInput.isoBargainElementCents).toBe(1_000_000);

    const w2Batch = draftOf({
      w2s: [
        W2Schema.parse({
          id: "w2-idemp",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: 9_000_000,
          box2FedWithheldCents: 0,
          corrected: true,
          accountLast4: "8801",
        }),
      ],
    });
    const reupload = mergeDraftBatch(
      { taxInput: w2Batch, audit: [], fileKeys: ["w2-corr.pdf:1"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: w2Batch, fileKeys: ["w2-corr.pdf:1"] },
    );
    expect(reupload.stats.recordsAdded).toBe(0);
    expect(reupload.taxInput.w2s).toHaveLength(1);
    expect(reupload.taxInput.w2s?.[0]?.corrected).toBe(true);
  });

  it("supersedes sequential corrected records in MCP structured ingest and MCP submit entrypoints", () => {
    const meta = { taxYear: 2025, filingStatus: "mfj", state: "none" };
    const makeSink = (amount: number, id: string) => {
      const sink = createStructuredIngestSink({
        taxYear: 2025,
        importWarnings: [],
        sources: new WeakMap(),
        pdfSources: new WeakMap(),
        lifecycles: new WeakMap(),
        accountIds: new WeakMap(),
      });
      sink.structured1099Divs.push(
        Form1099DivSchema.parse({ id, payer: "Vanguard", box1aOrdinaryDividendsCents: amount, corrected: true, accountLast4: "9001" }),
      );
      return sink;
    };
    const first = mergeStructuredIngest({ taxYear: 2025, filingStatus: "mfj", state: "none" }, makeSink(100_000, "sd-1"), [], meta);
    const second = mergeStructuredIngest(first.merged, makeSink(175_000, "sd-2"), [], meta);
    const parsedMcp = TaxReturnInputSchema.parse(second.merged);
    expect(parsedMcp.form1099Divs).toHaveLength(1);
    expect(parsedMcp.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(175_000);
    expect(parsedMcp.form1099Divs[0]?.corrected).toBe(true);

    const baseDraft = TaxReturnInputSchema.parse(
      draftOf({
        w2s: [
          W2Schema.parse({
            id: "sw-1",
            owner: "primary",
            employer: "Acme Corp",
            box1WagesCents: 8_000_000,
            box2FedWithheldCents: 0,
            corrected: true,
            accountLast4: "9101",
          }),
        ],
        capitalLots: [
          CapitalLotSchema.parse({
            id: "sl-1",
            broker: "Schwab",
            description: "10 sh VTI",
            dateAcquired: "2023-01-10",
            dateSold: "2025-05-01",
            proceedsCents: 200_000,
            costBasisCents: 100_000,
            term: "long",
            source: "1099-b",
            corrected: true,
            accountLast4: "9102",
          }),
        ],
        form1098s: [
          Form1098Schema.parse({
            id: "sm-1",
            lender: "Chase",
            box1MortgageInterestCents: 900_000,
            box6PointsPaidCents: 0,
            box10PropertyTaxesCents: 0,
            corrected: true,
            accountLast4: "9103",
          }),
        ],
        scheduleA: {
          mortgageInterestCents: 900_000,
          realEstateTaxesCents: 0,
          stateAndLocalTaxesCents: 0,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    );
    const incomingW2 = W2Schema.parse({
      id: "sw-2",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 9_200_000,
      box2FedWithheldCents: 0,
      corrected: true,
      accountLast4: "9101",
    });
    const reconciled = {
      w2s: [incomingW2],
      form1099Ints: [],
      form1099Divs: [],
      form1099Rs: [],
      form1099Necs: [],
      form1099Miscs: [],
      form1099Gs: [],
      form1099Ks: [],
      formW2Gs: [],
      form1098Es: [],
      form1099Qs: [],
      form1099SAs: [],
      ssa1099s: [],
      form1098s: [],
      form3921s: [],
      form3922s: [],
      form1095As: [],
      form1098Ts: [],
      form1099Ltcs: [],
      form1099Cs: [],
      scheduleK1s: [],
      capitalLots: [],
      supersededCount: 0,
      warnings: [],
    } satisfies PostExtractionAssemblyResult["reconciled"];
    const submitMerged = mergeReconciledWithDraft(baseDraft, reconciled, "primary");
    expect(submitMerged.records.w2s).toHaveLength(1);
    expect(submitMerged.records.w2s[0]?.box1WagesCents).toBe(9_200_000);

    const incomingLot = CapitalLotSchema.parse({
      id: "sl-2",
      broker: "Schwab",
      description: "10 sh VTI",
      dateAcquired: "2023-01-10",
      dateSold: "2025-05-01",
      proceedsCents: 240_000,
      costBasisCents: 100_000,
      term: "long",
      source: "1099-b",
      corrected: true,
      accountLast4: "9102",
    });
    const lotRes = mergeSubmittedLots(
      baseDraft.capitalLots,
      [incomingLot],
      [{ pathDigest: "doc-2", pageNumber: 1, counts: { capitalLots: 1 }, extracted: [incomingLot], findings: [] }],
    );
    expect(lotRes.lots).toHaveLength(1);
    expect(lotRes.lots[0]?.proceedsCents).toBe(240_000);

    const incoming1098 = Form1098Schema.parse({
      id: "sm-2",
      lender: "Chase",
      box1MortgageInterestCents: 1_050_000,
      box6PointsPaidCents: 0,
      box10PropertyTaxesCents: 0,
      corrected: true,
      accountLast4: "9103",
    });
    const f1098Res = applyForm1098ScheduleAAssembly({
      draft: baseDraft,
      filingStatus: "mfj",
      scheduleCOwner: "primary",
      mergedRecords: { ...submitMerged.records, capitalLots: lotRes.lots },
      activeForm1098s: [incoming1098],
      scheduleAPopulated: true,
      hasWorkspace: true,
      docStates: [{ pathDigest: "doc-1098-2", pageNumber: 1, counts: { form1098s: 1 }, extracted: [incoming1098], findings: [] }],
      form1098StatusByDoc: ["new"],
      excluded: new Set(),
      warningsList: [],
      pushDocFinding: () => undefined,
    });
    expect(f1098Res.form1098s).toHaveLength(1);
    expect(f1098Res.form1098s?.[0]?.box1MortgageInterestCents).toBe(1_050_000);
    expect(f1098Res.scheduleA?.mortgageInterestCents).toBe(1_050_000);
  });
});
