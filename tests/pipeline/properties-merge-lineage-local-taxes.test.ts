import { describe, expect, it } from "vitest";
import { dedupeExtractedRecords } from "../../src/pipeline/dedupe.js";
import { buildRecordSources, createNativeRecordSinks, pushNativeRecords, resolveRecordSource } from "../../src/pipeline/ingest-records.js";
import {
  assemblePostExtractionRecords,
  createNativeAssemblyMeta,
  registerNativeBatchMeta,
} from "../../src/pipeline/post-extract-assembly.js";
import type { PdfSource } from "../../src/pipeline/types.js";
import {
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  Form1099MiscSchema,
  Form1099NecSchema,
  Form1099RSchema,
  FormW2GSchema,
  TaxReturnInputSchema,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { form1099StateWithholdingCents, w2StateAmounts } from "../../src/tax/states/state-withholding.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

const makeW2Wire = (opts: {
  state: string;
  wagesCents: number;
  fedWithheldCents: number;
  stateWithheldCents: number;
  nycWithheldCents?: number;
  corrected?: boolean;
  locality?: string;
}) => ({
  pageKind: "tax_form",
  taxYear: 2025,
  legibility: "clear",
  formTypes: ["W-2"],
  w2s: [
    {
      payerOrEmployerName: "Acme Corp",
      employeeName: "Synthetic Employee",
      box1Wages: dollars(opts.wagesCents),
      box2FedWithheld: dollars(opts.fedWithheldCents),
      states: [{ box15State: opts.state, box16StateWages: dollars(opts.wagesCents), box17StateWithheld: dollars(opts.stateWithheldCents) }],
      ...(opts.nycWithheldCents !== undefined
        ? { locals: [{ box19LocalWithheld: dollars(opts.nycWithheldCents), box20LocalityName: opts.locality ?? "NYC" }] }
        : {}),
      ...(opts.corrected ? { corrected: true } : {}),
    },
  ],
});

describe("end-to-end native PDF ingest merge lineage and equal repeated local taxes", () => {
  it("keeps equal payments to distinct cities once each across continuation replays", async () => {
    const page = (state: string, locality: string) => ({
      a: makeW2Wire({ state, locality, wagesCents: 5000000, fedWithheldCents: 100000, stateWithheldCents: 50000, nycWithheldCents: 12345 }),
    });
    for (const pages of [
      [page("OH", "Columbus"), page("PA", "Pittsburgh")],
      [page("PA", "Pittsburgh"), page("OH", "Columbus")],
    ]) {
      const { result } = await runPdf([...pages, page("OH", "Columbus")]);
      expect(result.taxInput.w2s).toHaveLength(1);
      expect(result.taxInput.w2s[0]?.box19LocalWithheldCents).toBe(24690);
      expect(result.taxInput.w2s[0]?.localWithholdingRows?.map((row) => row.locality).sort()).toEqual(["columbus", "pittsburgh"]);
    }
  });

  it("merges a standalone 2-state native PDF W-2 with valid recordSources and zero false duplicate warnings", async () => {
    const { result } = await runPdf([
      { a: makeW2Wire({ state: "NY", wagesCents: 15_000_000, fedWithheldCents: 2_500_000, stateWithheldCents: 800_000 }) },
      { a: makeW2Wire({ state: "NJ", wagesCents: 15_000_000, fedWithheldCents: 2_500_000, stateWithheldCents: 400_000 }) },
    ]);
    expect(result.taxInput.w2s).toHaveLength(1);
    expect(result.taxInput.w2s[0]?.box1WagesCents).toBe(15_000_000);
    expect(result.recordSources.w2s[0]).toEqual({ uploadIndex: 0, physicalPage: 1 });
    const dupWarnings = result.importWarnings.filter((w) => w.message.includes("collapsed as an identical duplicate"));
    expect(dupWarnings).toHaveLength(0);
    expect(w2StateAmounts(result.taxInput, "NY")).toEqual([800_000]);
    expect(w2StateAmounts(result.taxInput, "NJ")).toEqual([400_000]);
  });

  it("merges a 3-state same-PDF W-2 (NY, NJ, CT) with single wages, valid recordSources, and zero false duplicate warnings", async () => {
    const { result } = await runPdf([
      { a: makeW2Wire({ state: "NY", wagesCents: 20_000_000, fedWithheldCents: 3_500_000, stateWithheldCents: 900_000 }) },
      { a: makeW2Wire({ state: "NJ", wagesCents: 20_000_000, fedWithheldCents: 3_500_000, stateWithheldCents: 500_000 }) },
      { a: makeW2Wire({ state: "CT", wagesCents: 20_000_000, fedWithheldCents: 3_500_000, stateWithheldCents: 300_000 }) },
    ]);
    expect(result.taxInput.w2s).toHaveLength(1);
    expect(result.taxInput.w2s[0]?.box1WagesCents).toBe(20_000_000);
    expect(result.recordSources.w2s[0]).toEqual({ uploadIndex: 0, physicalPage: 1 });
    const dupWarnings = result.importWarnings.filter((w) => w.message.includes("collapsed as an identical duplicate"));
    expect(dupWarnings).toHaveLength(0);
    expect(w2StateAmounts(result.taxInput, "NY")).toEqual([900_000]);
    expect(w2StateAmounts(result.taxInput, "NJ")).toEqual([500_000]);
    expect(w2StateAmounts(result.taxInput, "CT")).toEqual([300_000]);
  });

  it("merges a 2-state W-2 with repeated box19NycWithheldCents = 400000 and rejects conflicting non-zero local taxes", async () => {
    const equalRun = await runPdf([
      {
        a: makeW2Wire({
          state: "NY",
          wagesCents: 15_000_000,
          fedWithheldCents: 2_500_000,
          stateWithheldCents: 800_000,
          nycWithheldCents: 400_000,
        }),
      },
      {
        a: makeW2Wire({
          state: "NJ",
          wagesCents: 15_000_000,
          fedWithheldCents: 2_500_000,
          stateWithheldCents: 400_000,
          nycWithheldCents: 400_000,
        }),
      },
    ]);
    expect(equalRun.result.taxInput.w2s).toHaveLength(1);
    expect(equalRun.result.taxInput.w2s[0]?.box1WagesCents).toBe(15_000_000);
    expect(equalRun.result.taxInput.w2s[0]?.box19NycWithheldCents).toBe(400_000);
    expect(equalRun.result.recordSources.w2s[0]).toEqual({ uploadIndex: 0, physicalPage: 1 });
    expect(equalRun.result.importWarnings.filter((w) => w.message.includes("collapsed as an identical duplicate"))).toHaveLength(0);

    const conflictRun = await runPdf([
      {
        a: makeW2Wire({
          state: "NY",
          wagesCents: 15_000_000,
          fedWithheldCents: 2_500_000,
          stateWithheldCents: 800_000,
          nycWithheldCents: 400_000,
        }),
      },
      {
        a: makeW2Wire({
          state: "NJ",
          wagesCents: 15_000_000,
          fedWithheldCents: 2_500_000,
          stateWithheldCents: 400_000,
          nycWithheldCents: 250_000,
        }),
      },
    ]);
    expect(conflictRun.result.taxInput.w2s).toHaveLength(2);
  });

  it("supersedes a 2-state original W-2 with a corrected W-2c with zero false duplicate warnings", async () => {
    const { result } = await runPdf([
      { a: makeW2Wire({ state: "NY", wagesCents: 15_000_000, fedWithheldCents: 2_500_000, stateWithheldCents: 800_000 }) },
      { a: makeW2Wire({ state: "NJ", wagesCents: 15_000_000, fedWithheldCents: 2_500_000, stateWithheldCents: 400_000 }) },
      { a: makeW2Wire({ state: "NY", wagesCents: 16_000_000, fedWithheldCents: 2_700_000, stateWithheldCents: 850_000, corrected: true }) },
    ]);
    expect(result.taxInput.w2s).toHaveLength(1);
    expect(result.taxInput.w2s[0]?.box1WagesCents).toBe(16_000_000);
    expect(result.recordSources.w2s[0]).toEqual({ uploadIndex: 0, physicalPage: 3 });
    const dupWarnings = result.importWarnings.filter((w) => w.message.includes("collapsed as an identical duplicate"));
    expect(dupWarnings).toHaveLength(0);
    const supersededWarnings = result.importWarnings.filter((w) => /superseded/i.test(w.message));
    expect(supersededWarnings).toHaveLength(1);
  });
});

describe("property: transitive merge lineage, provenance, and equal repeated local taxes", () => {
  it("preserves single wages, valid recordSources, and zero false duplicate warnings across 3-state W-2 permutations while warning on genuine duplicates", () => {
    runProperty({
      name: "w2-three-state-merge-lineage",
      runs: 30,
      baseSeed: 0x5732_3001,
      generate: (rng) => ({
        wages: rng.int(60_000, 300_000) * 100,
        fedWithheld: rng.int(8_000, 60_000) * 100,
        nyWithheld: rng.int(1_000, 12_000) * 100,
        njWithheld: rng.int(1_000, 10_000) * 100,
        ctWithheld: rng.int(500, 8_000) * 100,
        nycWithheld: rng.int(1_000, 6_000) * 100,
      }),
      check: (c) => {
        const base = W2Schema.parse({
          id: "w2-ny",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: c.wages,
          box2FedWithheldCents: c.fedWithheld,
          state: "NY",
          box16StateWagesCents: c.wages,
          box17StateWithheldCents: c.nyWithheld,
          box19NycWithheldCents: c.nycWithheld,
        });
        const w2Nj = W2Schema.parse({
          ...base,
          id: "w2-nj",
          state: "NJ",
          box17StateWithheldCents: c.njWithheld,
          box19NycWithheldCents: c.nycWithheld,
        });
        const w2Ct = W2Schema.parse({
          ...base,
          id: "w2-ct",
          state: "CT",
          box17StateWithheldCents: c.ctWithheld,
          box19NycWithheldCents: c.nycWithheld,
        });
        const pages = [base, w2Nj, w2Ct];

        for (const order of [
          [0, 1, 2],
          [2, 1, 0],
          [1, 0, 2],
        ] as const) {
          const sinks = createNativeRecordSinks();
          const meta = createNativeAssemblyMeta();
          const pdfSources = new WeakMap<object, PdfSource>();
          for (const [pageIndex, idx] of order.entries()) {
            const record = pages[idx];
            if (!record) throw new Error("expected W-2 page");
            const source: PdfSource = { uploadIndex: 0, physicalPage: pageIndex + 1 };
            pdfSources.set(record, source);
            const batch = { kind: "w2" as const, records: [record] };
            registerNativeBatchMeta(meta, batch, {
              documentIndex: 0,
              pageIndex,
              pageIdentity: "native-pdf",
              source,
              trackNativeSource: true,
              isPdf: true,
              isNative: true,
            });
            pushNativeRecords(batch, sinks);
          }

          const assembled = assemblePostExtractionRecords({ sinks, capitalLots: [], meta });
          expect(assembled.reconciled.w2s).toHaveLength(1);
          expect(assembled.duplicateWarnings).toHaveLength(0);
          const merged = assembled.reconciled.w2s[0];
          expect(merged?.box1WagesCents).toBe(c.wages);
          expect(merged?.box19NycWithheldCents).toBe(c.nycWithheld);

          const recordSources = buildRecordSources(
            pdfSources,
            {
              w2s: assembled.reconciled.w2s,
              form1099Ints: [],
              form1099Divs: [],
              form1099Rs: [],
              form1099Necs: [],
              form1099Miscs: [],
              capitalLots: [],
            },
            meta.mergeLineage,
          );
          expect(recordSources.w2s[0]).toEqual({ uploadIndex: 0, physicalPage: 1 });

          const parsed = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NY", w2s: assembled.reconciled.w2s });
          expect(w2StateAmounts(parsed, "NY")).toEqual([c.nyWithheld]);
          expect(w2StateAmounts(parsed, "NJ")).toEqual([c.njWithheld]);
          expect(w2StateAmounts(parsed, "CT")).toEqual([c.ctWithheld]);
        }

        const dupSinks = createNativeRecordSinks();
        const dupMeta = createNativeAssemblyMeta();
        const exactCopy = W2Schema.parse({ ...base, id: "w2-ny-exact-dup" });
        for (const [pageIndex, record] of [base, w2Nj, exactCopy].entries()) {
          const batch = { kind: "w2" as const, records: [record] };
          registerNativeBatchMeta(dupMeta, batch, {
            documentIndex: 0,
            pageIndex,
            pageIdentity: "native-pdf",
            source: { uploadIndex: 0, physicalPage: pageIndex + 1 },
            trackNativeSource: true,
            isPdf: true,
            isNative: true,
          });
          pushNativeRecords(batch, dupSinks);
        }
        const dupAssembled = assemblePostExtractionRecords({ sinks: dupSinks, capitalLots: [], meta: dupMeta });
        expect(dupAssembled.reconciled.w2s).toHaveLength(1);
        expect(dupAssembled.duplicateWarnings).toHaveLength(1);
        expect(dupAssembled.duplicateWarnings[0]?.message).toContain("Page 3");
      },
    });
  });

  it("supersedes a merged 2-state W-2 with a corrected W-2c with supersededCount === 1 and zero false duplicate warnings", () => {
    const sinks = createNativeRecordSinks();
    const meta = createNativeAssemblyMeta();
    const w2Ny = W2Schema.parse({
      id: "w2-ny",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 12_000_000,
      box2FedWithheldCents: 2_000_000,
      state: "NY",
      box16StateWagesCents: 12_000_000,
      box17StateWithheldCents: 600_000,
    });
    const w2Nj = W2Schema.parse({ ...w2Ny, id: "w2-nj", state: "NJ", box17StateWithheldCents: 300_000 });
    const w2c = W2Schema.parse({
      ...w2Ny,
      id: "w2-c",
      box1WagesCents: 12_500_000,
      box2FedWithheldCents: 2_100_000,
      box16StateWagesCents: 12_500_000,
      box17StateWithheldCents: 625_000,
    });
    const entries = [
      { record: w2Ny, lifecycle: "normal" as const, pageIndex: 0 },
      { record: w2Nj, lifecycle: "normal" as const, pageIndex: 1 },
      { record: w2c, lifecycle: "corrected" as const, pageIndex: 2 },
    ];
    for (const entry of entries) {
      const batch = { kind: "w2" as const, records: [entry.record] };
      registerNativeBatchMeta(meta, batch, {
        documentIndex: 0,
        pageIndex: entry.pageIndex,
        pageIdentity: "native-pdf",
        source: { uploadIndex: 0, physicalPage: entry.pageIndex + 1 },
        statementMeta: {
          lifecycle: entry.lifecycle,
          account: null,
          uniqueAccount: null,
          recipient: null,
          ownerHint: null,
          continuation: false,
        },
        trackNativeSource: true,
        isPdf: true,
        isNative: true,
      });
      pushNativeRecords(batch, sinks);
    }

    const assembled = assemblePostExtractionRecords({ sinks, capitalLots: [], meta });
    expect(assembled.reconciled.w2s).toHaveLength(1);
    expect(assembled.reconciled.w2s[0]?.id).toBe("w2-c");
    expect(assembled.reconciled.supersededCount).toBe(1);
    expect(assembled.lifecycleWarnings).toHaveLength(1);
    expect(assembled.duplicateWarnings).toHaveLength(0);
  });

  it("allows equal repeated local withholdings across all local fields and rejects unequal non-zero local taxes", () => {
    runProperty({
      name: "w2-equal-vs-conflicting-locals",
      runs: 30,
      baseSeed: 0x10ca_0001,
      generate: (rng) => ({
        wages: rng.int(50_000, 250_000) * 100,
        nyc: rng.int(100, 5_000) * 100,
        yonkers: rng.int(100, 2_000) * 100,
        local: rng.int(100, 3_000) * 100,
        unallocated: rng.int(100, 1_500) * 100,
        delta: rng.int(1, 500) * 100,
      }),
      check: (c) => {
        const ny = W2Schema.parse({
          id: "ny",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: c.wages,
          box2FedWithheldCents: 1_000_000,
          state: "NY",
          box16StateWagesCents: c.wages,
          box17StateWithheldCents: 500_000,
          box19NycWithheldCents: c.nyc,
          box19YonkersWithheldCents: c.yonkers,
          box19LocalWithheldCents: c.local,
          unallocatedLocalWithheldCents: c.unallocated,
        });
        const njEqual = W2Schema.parse({ ...ny, id: "nj-equal", state: "NJ", box17StateWithheldCents: 300_000 });
        const docsEqual = new WeakMap<object, string>([
          [ny, "doc:0"],
          [njEqual, "doc:0"],
        ]);
        const equalOut = dedupeExtractedRecords(
          { w2s: [ny, njEqual], form1099Ints: [], form1099Divs: [] },
          undefined,
          undefined,
          undefined,
          docsEqual,
        );
        expect(equalOut.w2s).toHaveLength(1);
        expect(equalOut.w2s[0]?.box1WagesCents).toBe(c.wages);
        expect(equalOut.w2s[0]?.box19NycWithheldCents).toBe(c.nyc);
        expect(equalOut.w2s[0]?.box19YonkersWithheldCents).toBe(c.yonkers);
        expect(equalOut.w2s[0]?.box19LocalWithheldCents).toBe(c.local);
        expect(equalOut.w2s[0]?.unallocatedLocalWithheldCents).toBe(c.unallocated);

        const conflicts = [
          W2Schema.parse({ ...njEqual, id: "nj-nyc", box19NycWithheldCents: c.nyc + c.delta }),
          W2Schema.parse({ ...njEqual, id: "nj-yonkers", box19YonkersWithheldCents: c.yonkers + c.delta }),
          W2Schema.parse({ ...njEqual, id: "nj-local", box19LocalWithheldCents: c.local + c.delta }),
          W2Schema.parse({ ...njEqual, id: "nj-unalloc", unallocatedLocalWithheldCents: c.unallocated + c.delta }),
        ];
        for (const conflict of conflicts) {
          const docsConflict = new WeakMap<object, string>([
            [ny, "doc:0"],
            [conflict, "doc:0"],
          ]);
          const conflictOut = dedupeExtractedRecords(
            { w2s: [ny, conflict], form1099Ints: [], form1099Divs: [] },
            undefined,
            undefined,
            undefined,
            docsConflict,
          );
          expect(conflictOut.w2s).toHaveLength(2);
        }
      },
    });
  });

  it("retains recordSources provenance, pdfLabel resolution, and zero false duplicate warnings for all 8 multi-state information-return forms", () => {
    const sinks = createNativeRecordSinks();
    const meta = createNativeAssemblyMeta();
    const pdfSources = new WeakMap<object, PdfSource>();

    const intNy = Form1099IntSchema.parse({
      id: "int-ny",
      payer: "Bank",
      box1InterestCents: 50_000,
      state: "NY",
      box17StateWithholdingCents: 1_000,
    });
    const intNj = Form1099IntSchema.parse({ ...intNy, id: "int-nj", state: "NJ", box17StateWithholdingCents: 400 });

    const divCa = Form1099DivSchema.parse({
      id: "div-ca",
      payer: "Broker",
      box1aOrdinaryDividendsCents: 80_000,
      state: "CA",
      box16StateWithholdingCents: 2_000,
    });
    const divOr = Form1099DivSchema.parse({ ...divCa, id: "div-or", state: "OR", box16StateWithholdingCents: 600 });

    const rNy = Form1099RSchema.parse({
      id: "r-ny",
      payer: "Fidelity",
      box1GrossDistributionCents: 200_000,
      box7DistributionCode: "7",
      state: "NY",
      stateWithheldCents: 5_000,
    });
    const rCt = Form1099RSchema.parse({ ...rNy, id: "r-ct", state: "CT", stateWithheldCents: 1_000 });

    const necCa = Form1099NecSchema.parse({
      id: "nec-ca",
      payer: "Client",
      box1NonemployeeCompensationCents: 150_000,
      state: "CA",
      stateWithheldCents: 3_000,
    });
    const necAz = Form1099NecSchema.parse({ ...necCa, id: "nec-az", state: "AZ", stateWithheldCents: 700 });

    const miscNy = Form1099MiscSchema.parse({
      id: "misc-ny",
      payer: "Studio",
      box3OtherIncomeCents: 90_000,
      state: "NY",
      stateWithheldCents: 1_800,
    });
    const miscNj = Form1099MiscSchema.parse({ ...miscNy, id: "misc-nj", state: "NJ", stateWithheldCents: 500 });

    const gNy = Form1099GSchema.parse({
      id: "g-ny",
      payerName: "State DOL",
      box1UnemploymentCents: 300_000,
      state: "NY",
      box11StateWithholdingCents: 9_000,
    });
    const gNj = Form1099GSchema.parse({ ...gNy, id: "g-nj", state: "NJ", box11StateWithholdingCents: 1_200 });

    const kMa = Form1099KSchema.parse({
      id: "k-ma",
      payerName: "Stripe",
      box1aGrossAmountCents: 400_000,
      state: "MA",
      box8StateWithholdingCents: 8_000,
    });
    const kVt = Form1099KSchema.parse({ ...kMa, id: "k-vt", state: "VT", box8StateWithholdingCents: 900 });

    const w2gNj = FormW2GSchema.parse({
      id: "w2g-nj",
      payerName: "Casino",
      box1GrossWinningsCents: 500_000,
      state: "NJ",
      box15StateWithholdingCents: 15_000,
    });
    const w2gPa = FormW2GSchema.parse({ ...w2gNj, id: "w2g-pa", state: "PA", box15StateWithholdingCents: 2_500 });

    const batches = [
      { kind: "1099_int" as const, records: [intNy] },
      { kind: "1099_int" as const, records: [intNj] },
      { kind: "1099_div" as const, records: [divCa] },
      { kind: "1099_div" as const, records: [divOr] },
      { kind: "1099_r" as const, records: [rNy] },
      { kind: "1099_r" as const, records: [rCt] },
      { kind: "1099_nec" as const, records: [necCa] },
      { kind: "1099_nec" as const, records: [necAz] },
      { kind: "1099_misc" as const, records: [miscNy] },
      { kind: "1099_misc" as const, records: [miscNj] },
      { kind: "1099_g" as const, records: [gNy] },
      { kind: "1099_g" as const, records: [gNj] },
      { kind: "1099_k" as const, records: [kMa] },
      { kind: "1099_k" as const, records: [kVt] },
      { kind: "w2_g" as const, records: [w2gNj] },
      { kind: "w2_g" as const, records: [w2gPa] },
    ];

    for (const [pageIndex, batch] of batches.entries()) {
      const source: PdfSource = { uploadIndex: 0, physicalPage: pageIndex + 1 };
      for (const record of batch.records) pdfSources.set(record, source);
      registerNativeBatchMeta(meta, batch, {
        documentIndex: 0,
        pageIndex,
        pageIdentity: "native-pdf",
        source,
        trackNativeSource: true,
        isPdf: true,
        isNative: true,
      });
      pushNativeRecords(batch, sinks);
    }

    const assembled = assemblePostExtractionRecords({ sinks, capitalLots: [], meta });
    expect(assembled.duplicateWarnings).toHaveLength(0);
    expect(assembled.reconciled.form1099Ints).toHaveLength(1);
    expect(assembled.reconciled.form1099Divs).toHaveLength(1);
    expect(assembled.reconciled.form1099Rs).toHaveLength(1);
    expect(assembled.reconciled.form1099Necs).toHaveLength(1);
    expect(assembled.reconciled.form1099Miscs).toHaveLength(1);
    expect(assembled.reconciled.form1099Gs).toHaveLength(1);
    expect(assembled.reconciled.form1099Ks).toHaveLength(1);
    expect(assembled.reconciled.formW2Gs).toHaveLength(1);

    const recordSources = buildRecordSources(
      pdfSources,
      {
        w2s: [],
        form1099Ints: assembled.reconciled.form1099Ints,
        form1099Divs: assembled.reconciled.form1099Divs,
        form1099Rs: assembled.reconciled.form1099Rs,
        form1099Necs: assembled.reconciled.form1099Necs,
        form1099Miscs: assembled.reconciled.form1099Miscs,
        capitalLots: [],
        form1099Gs: assembled.reconciled.form1099Gs,
        form1099Ks: assembled.reconciled.form1099Ks,
        formW2Gs: assembled.reconciled.formW2Gs,
      },
      meta.mergeLineage,
    );

    expect(recordSources.form1099Ints[0]).toEqual({ uploadIndex: 0, physicalPage: 1 });
    expect(recordSources.form1099Divs[0]).toEqual({ uploadIndex: 0, physicalPage: 3 });
    expect(recordSources.form1099Rs?.[0]).toEqual({ uploadIndex: 0, physicalPage: 5 });
    expect(recordSources.form1099Necs?.[0]).toEqual({ uploadIndex: 0, physicalPage: 7 });
    expect(recordSources.form1099Miscs?.[0]).toEqual({ uploadIndex: 0, physicalPage: 9 });
    expect(recordSources.form1099Gs?.[0]).toEqual({ uploadIndex: 0, physicalPage: 11 });
    expect(recordSources.form1099Ks?.[0]).toEqual({ uploadIndex: 0, physicalPage: 13 });
    expect(recordSources.formW2Gs?.[0]).toEqual({ uploadIndex: 0, physicalPage: 15 });

    const mergedInt = assembled.reconciled.form1099Ints[0];
    const mergedDiv = assembled.reconciled.form1099Divs[0];
    if (!mergedInt || !mergedDiv) throw new Error("expected merged 1099-INT and 1099-DIV");
    expect(resolveRecordSource(pdfSources, mergedInt, meta.mergeLineage)).toEqual({ uploadIndex: 0, physicalPage: 1 });
    expect(resolveRecordSource(pdfSources, mergedDiv, meta.mergeLineage)).toEqual({ uploadIndex: 0, physicalPage: 3 });

    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "NJ",
      form1099Ints: assembled.reconciled.form1099Ints,
      form1099Divs: assembled.reconciled.form1099Divs,
      form1099Rs: assembled.reconciled.form1099Rs,
      form1099Necs: assembled.reconciled.form1099Necs,
      form1099Miscs: assembled.reconciled.form1099Miscs,
      form1099Gs: assembled.reconciled.form1099Gs,
      form1099Ks: assembled.reconciled.form1099Ks,
      formW2Gs: assembled.reconciled.formW2Gs,
    });
    expect(form1099StateWithholdingCents(parsed, "NJ")).toBe(400 + 500 + 1_200 + 15_000);
  });
});
