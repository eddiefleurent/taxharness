import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import {
  type CopySupersessionWork,
  mergeLineageAncestors,
  normState,
  reconcileSameDocCopies,
  sortedAdditionalStates,
} from "../../src/pipeline/copy-supersession.js";
import { dedupeExtractedRecords } from "../../src/pipeline/dedupe.js";
import { dedupeW2Records } from "../../src/pipeline/dedupe-w2.js";
import type { RecordDocIds, RecordMergeLineage } from "../../src/pipeline/types.js";
import {
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  Form1099MiscSchema,
  Form1099NecSchema,
  Form1099RSchema,
  FormW2GSchema,
  type W2,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

function buildBenchmarkW2s(count: number, docId = "doc:0"): { w2s: W2[]; docs: RecordDocIds } {
  const w2s: W2[] = [];
  const docs: RecordDocIds = new WeakMap();
  for (let i = 0; i < count; i++) {
    const isFiveState = i % 3 !== 0;
    const record = W2Schema.parse({
      id: `w2-${i}`,
      owner: "primary",
      employer: "Benchmark Payroll LLC",
      box1WagesCents: 12_000_000,
      box2FedWithheldCents: 2_200_000,
      state: isFiveState ? "CA" : "NY",
      box16StateWagesCents: 12_000_000,
      box17StateWithheldCents: 400_000 + i * 100,
      additionalStates: isFiveState
        ? [
            { state: "NY", withheldCents: 100_000 + i },
            { state: "NJ", withheldCents: 80_000 + i },
            { state: "CT", withheldCents: 60_000 + i },
            { state: "MA", withheldCents: 40_000 + i },
          ]
        : [{ state: "NJ", withheldCents: 50_000 + i }],
    });
    w2s.push(record);
    docs.set(record, docId);
  }
  return { w2s, docs };
}

const GROWTH = 8;
const MAX_GROWTH_RATIO = (GROWTH * GROWTH) / 2;

function emptyWork(): CopySupersessionWork {
  return { entriesIndexed: 0, coveringChecks: 0, disjointBucketChecks: 0, disjointPeerChecks: 0 };
}

function totalWork(work: CopySupersessionWork): number {
  return work.entriesIndexed + work.coveringChecks + work.disjointBucketChecks + work.disjointPeerChecks;
}

async function growthRatio(small: number, run: (count: number, work: CopySupersessionWork) => unknown | Promise<unknown>): Promise<number> {
  const smallWork = emptyWork();
  await run(small, smallWork);
  const largeWork = emptyWork();
  await run(small * GROWTH, largeWork);
  const smallTotal = totalWork(smallWork);
  expect(smallTotal).toBeGreaterThan(0);
  expect(totalWork(largeWork)).toBeGreaterThan(0);
  return totalWork(largeWork) / smallTotal;
}

function buildBenchmarkInts(count: number) {
  const docs: RecordDocIds = new WeakMap();
  const ints = Array.from({ length: count }, (_, i) => {
    const isFiveState = i % 2 === 0;
    const rec = Form1099IntSchema.parse({
      id: `int-${i}`,
      payer: "Brokerage Mega",
      box1InterestCents: 500_000,
      box4FedWithheldCents: 50_000,
      state: isFiveState ? "CA" : "NY",
      box17StateWithholdingCents: 10_000 + i,
      additionalStates: isFiveState
        ? [
            { state: "NY", withheldCents: 1_000 + i },
            { state: "NJ", withheldCents: 2_000 + i },
            { state: "CT", withheldCents: 3_000 + i },
            { state: "MA", withheldCents: 4_000 + i },
          ]
        : [{ state: "NJ", withheldCents: 5_000 + i }],
    });
    docs.set(rec, "doc:0");
    return rec;
  });
  return { ints, docs };
}

describe("performance: sub-quadratic scaling for copy supersession and disjoint-state merging", () => {
  it("scales sub-quadratically on single-document W-2 and 1099 batches", async () => {
    const w2Batches = new Map([90, 90 * GROWTH].map((count) => [count, buildBenchmarkW2s(count)]));
    const w2Ratio = await growthRatio(90, (count, work) => {
      const bench = w2Batches.get(count);
      expect(dedupeW2Records(bench?.w2s ?? [], undefined, { docIds: bench?.docs, work })).toHaveLength(count);
    });
    expect(w2Ratio).toBeLessThan(MAX_GROWTH_RATIO);

    const intBatches = new Map([100, 100 * GROWTH].map((count) => [count, buildBenchmarkInts(count)]));
    const intRatio = await growthRatio(100, (count, work) => {
      const bench = intBatches.get(count);
      const out = dedupeExtractedRecords(
        { w2s: [], form1099Ints: bench?.ints ?? [], form1099Divs: [] },
        undefined,
        undefined,
        undefined,
        bench?.docs,
        undefined,
        undefined,
        undefined,
        undefined,
        work,
      );
      expect(out.form1099Ints).toHaveLength(count);
    });
    expect(intRatio).toBeLessThan(MAX_GROWTH_RATIO);
  });

  it("scales sub-quadratically on single-document dispatchLocalSubmitExtraction", async () => {
    const makeW2 = (i: number) => ({
      employer: `Scale Payroll ${i % 50}`,
      owner: "primary" as const,
      box1WagesCents: 9_000_000 + (i % 50) * 1_000,
      box2FedWithheldCents: 1_500_000,
      state: i % 2 === 0 ? "CA" : "NY",
      box16StateWagesCents: 9_000_000 + (i % 50) * 1_000,
      box17StateWithheldCents: 200_000 + (i % 2) * 500,
    });

    const ratio = await growthRatio(125, async (count, work) => {
      const result = await dispatchLocalSubmitExtraction(
        {
          taxYear: 2025,
          documents: [{ documentId: "bulk-doc-1", pageNumber: 1, w2s: Array.from({ length: count }, (_, i) => makeW2(i)) }],
        },
        { work },
      );
      expect(result.isError).toBeUndefined();
      expect(JSON.parse(result.content[0]?.text ?? "{}").draft.w2s).toHaveLength(50);
    });
    expect(ratio).toBeLessThan(MAX_GROWTH_RATIO);
  });

  it("preserves exact parity across W-2 and all 1099/W-2G form families via dedupeExtractedRecords and reconcileSameDocCopies", () => {
    runProperty({
      name: "copy-supersession-all-form-families-parity",
      runs: 25,
      baseSeed: 0x1099_7777,
      generate: (rng) => ({
        wages: rng.int(40_000, 150_000) * 100,
        fedWh: rng.int(4_000, 25_000) * 100,
        s1: rng.pick(["CA", "NY", "MA"]),
        s2: rng.pick(["NJ", "CT", "OR"]),
        s3: rng.pick(["PA", "IL", "OH"]),
        wh1: rng.int(500, 4_000) * 100,
        wh2: rng.int(500, 4_000) * 100,
        wh3: rng.int(500, 4_000) * 100,
      }),
      check: (c) => {
        const w2Base = W2Schema.parse({
          id: "w2-1",
          owner: "primary",
          employer: "MultiState Corp",
          box1WagesCents: c.wages,
          box2FedWithheldCents: c.fedWh,
          state: c.s1,
          box16StateWagesCents: c.wages,
          box17StateWithheldCents: c.wh1,
        });
        const w2FedOnly = W2Schema.parse({ ...w2Base, id: "w2-fed", state: "", box16StateWagesCents: 0, box17StateWithheldCents: 0 });
        const w2Second = W2Schema.parse({ ...w2Base, id: "w2-2", state: c.s2, box17StateWithheldCents: c.wh2 });
        const w2Third = W2Schema.parse({ ...w2Base, id: "w2-3", state: c.s3, box17StateWithheldCents: c.wh3 });

        const intA = Form1099IntSchema.parse({
          id: "int-1",
          payer: "Bank",
          box1InterestCents: c.wages,
          box4FedWithheldCents: c.fedWh,
          state: c.s1,
          box17StateWithholdingCents: c.wh1,
        });
        const intB = Form1099IntSchema.parse({ ...intA, id: "int-2", state: c.s2, box17StateWithholdingCents: c.wh2 });
        const divA = Form1099DivSchema.parse({
          id: "div-1",
          payer: "Broker",
          box1aOrdinaryDividendsCents: c.wages,
          box4FedWithheldCents: c.fedWh,
          state: c.s1,
          box16StateWithholdingCents: c.wh1,
        });
        const divB = Form1099DivSchema.parse({ ...divA, id: "div-2", state: c.s2, box16StateWithholdingCents: c.wh2 });
        const rA = Form1099RSchema.parse({
          id: "r-1",
          payer: "Fund",
          box1GrossDistributionCents: c.wages,
          box4FedWithheldCents: c.fedWh,
          box7DistributionCode: "7",
          state: c.s1,
          stateWithheldCents: c.wh1,
        });
        const rB = Form1099RSchema.parse({ ...rA, id: "r-2", state: c.s2, stateWithheldCents: c.wh2 });
        const necA = Form1099NecSchema.parse({
          id: "nec-1",
          payer: "Client",
          owner: "primary",
          box1NonemployeeCompensationCents: c.wages,
          box4FedWithheldCents: c.fedWh,
          state: c.s1,
          stateWithheldCents: c.wh1,
        });
        const necB = Form1099NecSchema.parse({ ...necA, id: "nec-2", state: c.s2, stateWithheldCents: c.wh2 });
        const miscA = Form1099MiscSchema.parse({
          id: "misc-1",
          payer: "Studio",
          owner: "primary",
          box3OtherIncomeCents: c.wages,
          box4FedWithheldCents: c.fedWh,
          state: c.s1,
          stateWithheldCents: c.wh1,
        });
        const miscB = Form1099MiscSchema.parse({ ...miscA, id: "misc-2", state: c.s2, stateWithheldCents: c.wh2 });
        const gA = Form1099GSchema.parse({
          id: "g-1",
          payerName: "DOL",
          owner: "primary",
          box1UnemploymentCents: c.wages,
          box4FederalWithholdingCents: c.fedWh,
          state: c.s1,
          box11StateWithholdingCents: c.wh1,
        });
        const gB = Form1099GSchema.parse({ ...gA, id: "g-2", state: c.s2, box11StateWithholdingCents: c.wh2 });
        const kA = Form1099KSchema.parse({
          id: "k-1",
          payerName: "Processor",
          owner: "primary",
          box1aGrossAmountCents: c.wages,
          box4FederalWithholdingCents: c.fedWh,
          isPersonalOrNonBusiness: true,
          state: c.s1,
          box8StateWithholdingCents: c.wh1,
        });
        const kB = Form1099KSchema.parse({ ...kA, id: "k-2", state: c.s2, box8StateWithholdingCents: c.wh2 });
        const w2gA = FormW2GSchema.parse({
          id: "w2g-1",
          payerName: "Casino",
          owner: "primary",
          box1GrossWinningsCents: c.wages,
          box4FederalWithholdingCents: c.fedWh,
          state: c.s1,
          box15StateWithholdingCents: c.wh1,
        });
        const w2gB = FormW2GSchema.parse({ ...w2gA, id: "w2g-2", state: c.s2, box15StateWithholdingCents: c.wh2 });

        const all = [
          w2FedOnly,
          w2Base,
          w2Second,
          w2Third,
          intA,
          intB,
          divA,
          divB,
          rA,
          rB,
          necA,
          necB,
          miscA,
          miscB,
          gA,
          gB,
          kA,
          kB,
          w2gA,
          w2gB,
        ];
        const docs: RecordDocIds = new WeakMap();
        for (const rec of all) docs.set(rec, "doc:0");
        const lineage: RecordMergeLineage = new WeakMap();

        const out = dedupeExtractedRecords(
          {
            w2s: [w2FedOnly, w2Base, w2Second, w2Third],
            form1099Ints: [intA, intB],
            form1099Divs: [divA, divB],
            form1099Rs: [rA, rB],
            form1099Necs: [necA, necB],
            form1099Miscs: [miscA, miscB],
            form1099Gs: [gA, gB],
            form1099Ks: [kA, kB],
            formW2Gs: [w2gA, w2gB],
          },
          undefined,
          undefined,
          undefined,
          docs,
          undefined,
          undefined,
          undefined,
          lineage,
        );

        expect(out.w2s).toHaveLength(1);
        expect(out.w2s[0]?.additionalStates?.map((s) => s.state).sort()).toEqual([c.s2, c.s3].sort());
        expect(mergeLineageAncestors(out.w2s[0] as object, lineage)).toHaveLength(3);
        expect(out.form1099Ints).toHaveLength(1);
        expect(out.form1099Divs).toHaveLength(1);
        expect(out.form1099Rs).toHaveLength(1);
        expect(out.form1099Necs).toHaveLength(1);
        expect(out.form1099Miscs).toHaveLength(1);
        expect(out.form1099Gs).toHaveLength(1);
        expect(out.form1099Ks).toHaveLength(1);
        expect(out.formW2Gs).toHaveLength(1);

        const directReconciled = reconcileSameDocCopies(
          [intA, intB],
          (f) => f.payer,
          (f) => ({
            state: normState(f.state),
            stateWithheld: f.box17StateWithholdingCents ?? 0,
            additionalStates: sortedAdditionalStates(f.additionalStates),
          }),
          (f) => ({ state: f.state ?? "", withheldCents: f.box17StateWithholdingCents ?? 0, additionalStates: f.additionalStates }),
          { docIds: docs },
        );
        expect(directReconciled).toHaveLength(1);
      },
    });
  });
});
