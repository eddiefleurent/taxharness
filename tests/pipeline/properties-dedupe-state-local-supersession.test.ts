import { describe, expect, it } from "vitest";
import { dedupeExtractedRecords, type RecordAccountIds, type RecordDocIds } from "../../src/pipeline/dedupe.js";
import { dropPartialNativeDivs, dropPartialNativeInts } from "../../src/pipeline/partial-reads.js";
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
import { stateWithholdingCentsForScheduleA } from "../../src/tax/index.js";
import { form1099StateWithholdingCents, w2StateAmounts } from "../../src/tax/states/state-withholding.js";
import { runProperty } from "../helpers/property-harness.js";

const docMap = (pairs: ReadonlyArray<readonly [object, string]>): RecordDocIds => {
  const map: RecordDocIds = new WeakMap();
  for (const [record, docId] of pairs) map.set(record, docId);
  return map;
};

const emptyRecords = { w2s: [], form1099Ints: [], form1099Divs: [] };

describe("partial native read suppression preserves additionalStates regardless of page order", () => {
  it("dropPartialNativeInts and dropPartialNativeDivs retain the state-enriched copy in either page order and preserve conflicting state rows", () => {
    const intFed = Form1099IntSchema.parse({ id: "int-fed", payer: "Fidelity", box1InterestCents: 120_000, box4FedWithheldCents: 10_000 });
    const intState = Form1099IntSchema.parse({
      id: "int-state",
      payer: "Fidelity",
      box1InterestCents: 120_000,
      box4FedWithheldCents: 10_000,
      state: "NY",
      box17StateWithholdingCents: 4_000,
      additionalStates: [{ state: "NJ", withheldCents: 1_500 }],
    });
    const intConflict = Form1099IntSchema.parse({
      ...intState,
      id: "int-conflict",
      additionalStates: [{ state: "NJ", withheldCents: 2_500 }],
    });
    const nativeInts = new Set<object>([intFed, intState, intConflict]);
    const intDocs = docMap([
      [intFed, "doc:0"],
      [intState, "doc:0"],
      [intConflict, "doc:0"],
    ]);

    for (const order of [
      [intFed, intState],
      [intState, intFed],
    ]) {
      const kept = dropPartialNativeInts(order, nativeInts, undefined, undefined, intDocs);
      expect(kept.map((r) => r.id)).toEqual(["int-state"]);
    }
    expect(dropPartialNativeInts([intState, intConflict], nativeInts, undefined, undefined, intDocs)).toHaveLength(2);

    const divFed = Form1099DivSchema.parse({
      id: "div-fed",
      payer: "Vanguard",
      box1aOrdinaryDividendsCents: 250_000,
      box1bQualifiedDividendsCents: 200_000,
    });
    const divState = Form1099DivSchema.parse({
      id: "div-state",
      payer: "Vanguard",
      box1aOrdinaryDividendsCents: 250_000,
      box1bQualifiedDividendsCents: 200_000,
      state: "CA",
      box16StateWithholdingCents: 6_000,
      additionalStates: [{ state: "OR", withheldCents: 2_000 }],
    });
    const divConflict = Form1099DivSchema.parse({
      ...divState,
      id: "div-conflict",
      additionalStates: [{ state: "WA", withheldCents: 2_000 }],
    });
    const nativeDivs = new Set<object>([divFed, divState, divConflict]);
    const divDocs = docMap([
      [divFed, "doc:0"],
      [divState, "doc:0"],
      [divConflict, "doc:0"],
    ]);

    for (const order of [
      [divFed, divState],
      [divState, divFed],
    ]) {
      const kept = dropPartialNativeDivs(order, nativeDivs, undefined, undefined, divDocs);
      expect(kept.map((r) => r.id)).toEqual(["div-state"]);
    }
    expect(dropPartialNativeDivs([divState, divConflict], nativeDivs, undefined, undefined, divDocs)).toHaveLength(2);
  });
});

describe("property: same-document copy supersession and cross-document / conflict preservation", () => {
  it("collapses same-document W-2 Copy B into state/local-enriched Copy 2 in either order and preserves Schedule A & state totals", () => {
    runProperty({
      name: "w2-same-doc-copy-supersession",
      runs: 40,
      baseSeed: 0x5732_0002,
      generate: (rng) => ({
        wages: rng.int(50_000, 200_000) * 100,
        fedWithheld: rng.int(5_000, 35_000) * 100,
        nyWithheld: rng.int(1_000, 12_000) * 100,
        njWithheld: rng.int(500, 6_000) * 100,
        unallocatedLocal: rng.int(100, 2_500) * 100,
      }),
      check: (c) => {
        const copyB = W2Schema.parse({
          id: "w2-copy-b",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: c.wages,
          box2FedWithheldCents: c.fedWithheld,
          state: "",
          box16StateWagesCents: 0,
          box17StateWithheldCents: 0,
        });
        const copy2 = W2Schema.parse({
          ...copyB,
          id: "w2-copy-2",
          state: "NY",
          box16StateWagesCents: c.wages,
          box17StateWithheldCents: c.nyWithheld,
          additionalStates: [{ state: "NJ", withheldCents: c.njWithheld }],
          unallocatedLocalWithheldCents: c.unallocatedLocal,
        });
        const docs = docMap([
          [copyB, "doc:0"],
          [copy2, "doc:0"],
        ]);

        for (const order of [
          [copyB, copy2],
          [copy2, copyB],
        ]) {
          const out = dedupeExtractedRecords({ ...emptyRecords, w2s: order }, undefined, undefined, undefined, docs);
          expect(out.w2s).toHaveLength(1);
          expect(out.duplicatesDropped).toBe(1);
          expect(out.w2s[0]?.id).toBe("w2-copy-2");
          expect(out.w2s[0]?.box1WagesCents).toBe(c.wages);
          expect(
            stateWithholdingCentsForScheduleA(
              {
                w2s: out.w2s,
                form1099Rs: [],
                form1099Necs: [],
                form1099Miscs: [],
                form1099Ints: [],
                form1099Divs: [],
                form1099Gs: [],
                form1099Ks: [],
                formW2Gs: [],
                capitalLots: [],
              },
              "single",
            ),
          ).toBe(c.nyWithheld + c.njWithheld + c.unallocatedLocal);

          const parsedInput = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NY", w2s: out.w2s });
          expect(w2StateAmounts(parsedInput, "NY")).toEqual([c.nyWithheld]);
          expect(w2StateAmounts(parsedInput, "NJ")).toEqual([c.njWithheld]);
        }
      },
    });
  });

  it("collapses same-document federal-only copy into state-enriched copy for all 8 information-return forms", () => {
    const intFed = Form1099IntSchema.parse({ id: "int-f", payer: "Bank", box1InterestCents: 50_000 });
    const intRich = Form1099IntSchema.parse({
      ...intFed,
      id: "int-r",
      state: "NY",
      box17StateWithholdingCents: 1_000,
      additionalStates: [{ state: "NJ", withheldCents: 400 }],
    });

    const divFed = Form1099DivSchema.parse({ id: "div-f", payer: "Broker", box1aOrdinaryDividendsCents: 80_000 });
    const divRich = Form1099DivSchema.parse({
      ...divFed,
      id: "div-r",
      state: "CA",
      box16StateWithholdingCents: 2_000,
      additionalStates: [{ state: "OR", withheldCents: 600 }],
    });

    const rFed = Form1099RSchema.parse({ id: "r-f", payer: "Fidelity", box1GrossDistributionCents: 200_000, box7DistributionCode: "7" });
    const rRich = Form1099RSchema.parse({
      ...rFed,
      id: "r-r",
      state: "NY",
      stateWithheldCents: 5_000,
      additionalStates: [{ state: "CT", withheldCents: 1_000 }],
    });

    const necFed = Form1099NecSchema.parse({ id: "nec-f", payer: "Client", box1NonemployeeCompensationCents: 150_000 });
    const necRich = Form1099NecSchema.parse({
      ...necFed,
      id: "nec-r",
      state: "CA",
      stateWithheldCents: 3_000,
      additionalStates: [{ state: "AZ", withheldCents: 700 }],
    });

    const miscFed = Form1099MiscSchema.parse({ id: "misc-f", payer: "Studio", box3OtherIncomeCents: 90_000 });
    const miscRich = Form1099MiscSchema.parse({
      ...miscFed,
      id: "misc-r",
      state: "NY",
      stateWithheldCents: 1_800,
      additionalStates: [{ state: "NJ", withheldCents: 500 }],
    });

    const gFed = Form1099GSchema.parse({ id: "g-f", payerName: "State DOL", box1UnemploymentCents: 300_000 });
    const gRich = Form1099GSchema.parse({
      ...gFed,
      id: "g-r",
      state: "NY",
      box11StateWithholdingCents: 9_000,
      additionalStates: [{ state: "NJ", withheldCents: 1_200 }],
    });

    const kFed = Form1099KSchema.parse({ id: "k-f", payerName: "Stripe", box1aGrossAmountCents: 400_000 });
    const kRich = Form1099KSchema.parse({
      ...kFed,
      id: "k-r",
      state: "MA",
      box8StateWithholdingCents: 8_000,
      additionalStates: [{ state: "VT", withheldCents: 900 }],
    });

    const w2gFed = FormW2GSchema.parse({ id: "w2g-f", payerName: "Casino", box1GrossWinningsCents: 500_000 });
    const w2gRich = FormW2GSchema.parse({
      ...w2gFed,
      id: "w2g-r",
      state: "NJ",
      box15StateWithholdingCents: 15_000,
      additionalStates: [{ state: "PA", withheldCents: 2_500 }],
    });

    const docs = docMap([
      [intFed, "doc:0"],
      [intRich, "doc:0"],
      [divFed, "doc:0"],
      [divRich, "doc:0"],
      [rFed, "doc:0"],
      [rRich, "doc:0"],
      [necFed, "doc:0"],
      [necRich, "doc:0"],
      [miscFed, "doc:0"],
      [miscRich, "doc:0"],
      [gFed, "doc:0"],
      [gRich, "doc:0"],
      [kFed, "doc:0"],
      [kRich, "doc:0"],
      [w2gFed, "doc:0"],
      [w2gRich, "doc:0"],
    ]);

    for (const flip of [false, true]) {
      const pair = <T>(a: T, b: T): [T, T] => (flip ? [b, a] : [a, b]);
      const out = dedupeExtractedRecords(
        {
          w2s: [],
          form1099Ints: pair(intFed, intRich),
          form1099Divs: pair(divFed, divRich),
          form1099Rs: pair(rFed, rRich),
          form1099Necs: pair(necFed, necRich),
          form1099Miscs: pair(miscFed, miscRich),
          form1099Gs: pair(gFed, gRich),
          form1099Ks: pair(kFed, kRich),
          formW2Gs: pair(w2gFed, w2gRich),
        },
        undefined,
        undefined,
        undefined,
        docs,
      );
      expect(out.form1099Ints.map((r) => r.id)).toEqual(["int-r"]);
      expect(out.form1099Divs.map((r) => r.id)).toEqual(["div-r"]);
      expect(out.form1099Rs.map((r) => r.id)).toEqual(["r-r"]);
      expect(out.form1099Necs.map((r) => r.id)).toEqual(["nec-r"]);
      expect(out.form1099Miscs.map((r) => r.id)).toEqual(["misc-r"]);
      expect(out.form1099Gs.map((r) => r.id)).toEqual(["g-r"]);
      expect(out.form1099Ks.map((r) => r.id)).toEqual(["k-r"]);
      expect(out.formW2Gs.map((r) => r.id)).toEqual(["w2g-r"]);
      expect(out.duplicatesDropped).toBe(8);

      const parsedInput = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "NJ",
        form1099Ints: out.form1099Ints,
        form1099Divs: out.form1099Divs,
        form1099Rs: out.form1099Rs,
        form1099Necs: out.form1099Necs,
        form1099Miscs: out.form1099Miscs,
        form1099Gs: out.form1099Gs,
        form1099Ks: out.form1099Ks,
        formW2Gs: out.formW2Gs,
      });
      expect(form1099StateWithholdingCents(parsedInput, "NJ")).toBe(400 + 500 + 1_200 + 15_000);
    }
  });

  it("preserves both records across different documents, without provenance, on conflicting state/local amounts, or across lifecycles/accounts", () => {
    const w2Fed = W2Schema.parse({
      id: "w2-a",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 10_000_000,
      box2FedWithheldCents: 1_500_000,
      state: "",
      box16StateWagesCents: 0,
      box17StateWithheldCents: 0,
    });
    const w2Ny = W2Schema.parse({
      ...w2Fed,
      id: "w2-ny",
      state: "NY",
      box16StateWagesCents: 10_000_000,
      box17StateWithheldCents: 500_000,
      box19LocalWithheldCents: 50_000,
    });
    const w2NjConflict = W2Schema.parse({
      ...w2Fed,
      id: "w2-nj",
      state: "NJ",
      box16StateWagesCents: 10_000_000,
      box17StateWithheldCents: 400_000,
    });
    const w2LocalConflict = W2Schema.parse({ ...w2Ny, id: "w2-local-conflict", box19LocalWithheldCents: 60_000 });

    const crossDocOut = dedupeExtractedRecords(
      { ...emptyRecords, w2s: [w2Fed, w2Ny] },
      undefined,
      undefined,
      undefined,
      docMap([
        [w2Fed, "doc:0"],
        [w2Ny, "doc:1"],
      ]),
    );
    expect(crossDocOut.w2s).toHaveLength(2);
    expect(crossDocOut.duplicatesDropped).toBe(0);

    const noProvenanceOut = dedupeExtractedRecords({ ...emptyRecords, w2s: [w2Fed, w2Ny] });
    expect(noProvenanceOut.w2s).toHaveLength(2);
    expect(noProvenanceOut.duplicatesDropped).toBe(0);

    const sameDocStateConflict = dedupeExtractedRecords(
      { ...emptyRecords, w2s: [w2Ny, w2NjConflict] },
      undefined,
      undefined,
      undefined,
      docMap([
        [w2Ny, "doc:0"],
        [w2NjConflict, "doc:0"],
      ]),
    );
    expect(sameDocStateConflict.w2s).toHaveLength(1);
    expect(sameDocStateConflict.duplicatesDropped).toBe(1);
    const merged = W2Schema.parse(sameDocStateConflict.w2s[0]);
    expect(merged.box1WagesCents).toBe(10_000_000);
    expect(merged.box2FedWithheldCents).toBe(1_500_000);
    expect(merged.box19LocalWithheldCents).toBe(50_000);
    const mergedInput = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NY", w2s: [merged] });
    expect(w2StateAmounts(mergedInput, "NY").reduce((a, b) => a + b, 0)).toBe(500_000);
    expect(w2StateAmounts(mergedInput, "NJ").reduce((a, b) => a + b, 0)).toBe(400_000);

    const sameDocLocalConflict = dedupeExtractedRecords(
      { ...emptyRecords, w2s: [w2Ny, w2LocalConflict] },
      undefined,
      undefined,
      undefined,
      docMap([
        [w2Ny, "doc:0"],
        [w2LocalConflict, "doc:0"],
      ]),
    );
    expect(sameDocLocalConflict.w2s).toHaveLength(2);

    const lifecycles = new WeakMap<object, { lifecycle: string }>([
      [w2Fed, { lifecycle: "normal" }],
      [w2Ny, { lifecycle: "corrected" }],
    ]);
    const lifecycleOut = dedupeExtractedRecords(
      { ...emptyRecords, w2s: [w2Fed, w2Ny] },
      undefined,
      undefined,
      undefined,
      docMap([
        [w2Fed, "doc:0"],
        [w2Ny, "doc:0"],
      ]),
      undefined,
      undefined,
      lifecycles,
    );
    expect(lifecycleOut.w2s).toHaveLength(2);

    const accounts: RecordAccountIds = new WeakMap([
      [w2Fed, "****1001"],
      [w2Ny, "****1002"],
    ]);
    const accountOut = dedupeExtractedRecords(
      { ...emptyRecords, w2s: [w2Fed, w2Ny] },
      undefined,
      accounts,
      undefined,
      docMap([
        [w2Fed, "doc:0"],
        [w2Ny, "doc:0"],
      ]),
    );
    expect(accountOut.w2s).toHaveLength(2);
  });
});
