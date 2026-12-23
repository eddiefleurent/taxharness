import { describe, expect, it } from "vitest";
import { dedupeExtractedRecords, type RecordDocIds } from "../../src/pipeline/dedupe.js";
import {
  type Form1099Div,
  Form1099DivSchema,
  type Form1099G,
  Form1099GSchema,
  type Form1099Int,
  Form1099IntSchema,
  type Form1099K,
  Form1099KSchema,
  type Form1099Misc,
  Form1099MiscSchema,
  type Form1099Nec,
  Form1099NecSchema,
  type Form1099R,
  Form1099RSchema,
  type FormW2G,
  FormW2GSchema,
  TaxReturnInputSchema,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1099StateWithholdingCents } from "../../src/tax/states/state-withholding.js";
import { runProperty } from "../helpers/property-harness.js";

type FormPairs = ReturnType<typeof buildForms>;

interface FormLists {
  form1099Ints: readonly Form1099Int[];
  form1099Divs: readonly Form1099Div[];
  form1099Rs: readonly Form1099R[];
  form1099Necs: readonly Form1099Nec[];
  form1099Miscs: readonly Form1099Misc[];
  form1099Gs: readonly Form1099G[];
  form1099Ks: readonly Form1099K[];
  formW2Gs: readonly FormW2G[];
}

const docMap = (pairs: ReadonlyArray<readonly [object, string]>): RecordDocIds => {
  const map: RecordDocIds = new WeakMap();
  for (const [record, docId] of pairs) map.set(record, docId);
  return map;
};

const allFormsOf = (forms: FormLists) => ({
  form1099Ints: forms.form1099Ints,
  form1099Divs: forms.form1099Divs,
  form1099Rs: forms.form1099Rs,
  form1099Necs: forms.form1099Necs,
  form1099Miscs: forms.form1099Miscs,
  form1099Gs: forms.form1099Gs,
  form1099Ks: forms.form1099Ks,
  formW2Gs: forms.formW2Gs,
});

const allDocsOf = (forms: FormPairs, docA: string, docB: string): RecordDocIds => {
  const pairs: Array<readonly [object, string]> = [];
  for (const pair of Object.values(allFormsOf(forms))) {
    const first = pair.at(0);
    const second = pair.at(1);
    if (first === undefined || second === undefined) throw new Error("expected two form copies");
    pairs.push([first, docA], [second, docB]);
  }
  return docMap(pairs);
};

const docsForAll = (lists: ReadonlyArray<readonly object[]>, docId: string): RecordDocIds => {
  const map: RecordDocIds = new WeakMap();
  for (const list of lists) {
    for (const record of list) map.set(record, docId);
  }
  return map;
};

function buildForms(c: {
  int: number;
  div: number;
  r: number;
  nec: number;
  misc: number;
  g: number;
  k: number;
  w2g: number;
  fedWh: number;
  stateWhA: number;
  stateWhB: number;
}) {
  const intA = Form1099IntSchema.parse({
    id: "int-a",
    payer: "Bank",
    box1InterestCents: c.int,
    box4FedWithheldCents: c.fedWh,
    state: "NY",
    box17StateWithholdingCents: c.stateWhA,
  });
  const intB = Form1099IntSchema.parse({ ...intA, id: "int-b", state: "NJ", box17StateWithholdingCents: c.stateWhB });

  const divA = Form1099DivSchema.parse({
    id: "div-a",
    payer: "Broker",
    box1aOrdinaryDividendsCents: c.div,
    box4FedWithheldCents: c.fedWh,
    state: "CA",
    box16StateWithholdingCents: c.stateWhA,
  });
  const divB = Form1099DivSchema.parse({ ...divA, id: "div-b", state: "OR", box16StateWithholdingCents: c.stateWhB });

  const rA = Form1099RSchema.parse({
    id: "r-a",
    payer: "Pension",
    box1GrossDistributionCents: c.r,
    box4FedWithheldCents: c.fedWh,
    box7DistributionCode: "7",
    state: "MA",
    stateWithheldCents: c.stateWhA,
  });
  const rB = Form1099RSchema.parse({ ...rA, id: "r-b", state: "VT", stateWithheldCents: c.stateWhB });

  const necA = Form1099NecSchema.parse({
    id: "nec-a",
    payer: "Client",
    owner: "primary",
    box1NonemployeeCompensationCents: c.nec,
    box4FedWithheldCents: c.fedWh,
    state: "IL",
    stateWithheldCents: c.stateWhA,
  });
  const necB = Form1099NecSchema.parse({ ...necA, id: "nec-b", state: "CO", stateWithheldCents: c.stateWhB });

  const miscA = Form1099MiscSchema.parse({
    id: "misc-a",
    payer: "Studio",
    owner: "primary",
    box3OtherIncomeCents: c.misc,
    box4FedWithheldCents: c.fedWh,
    state: "GA",
    stateWithheldCents: c.stateWhA,
  });
  const miscB = Form1099MiscSchema.parse({ ...miscA, id: "misc-b", state: "VA", stateWithheldCents: c.stateWhB });

  const gA = Form1099GSchema.parse({
    id: "g-a",
    payerName: "State DOL",
    owner: "primary",
    box1UnemploymentCents: c.g,
    box4FederalWithholdingCents: c.fedWh,
    state: "NC",
    box11StateWithholdingCents: c.stateWhA,
  });
  const gB = Form1099GSchema.parse({ ...gA, id: "g-b", state: "SC", box11StateWithholdingCents: c.stateWhB });

  const kA = Form1099KSchema.parse({
    id: "k-a",
    payerName: "Stripe",
    owner: "primary",
    box1aGrossAmountCents: c.k,
    box4FederalWithholdingCents: c.fedWh,
    isPersonalOrNonBusiness: true,
    state: "OH",
    box8StateWithholdingCents: c.stateWhA,
  });
  const kB = Form1099KSchema.parse({ ...kA, id: "k-b", state: "MI", box8StateWithholdingCents: c.stateWhB });

  const w2gA = FormW2GSchema.parse({
    id: "w2g-a",
    payerName: "Casino",
    owner: "primary",
    box1GrossWinningsCents: c.w2g,
    box4FederalWithholdingCents: c.fedWh,
    state: "MN",
    box15StateWithholdingCents: c.stateWhA,
  });
  const w2gB = FormW2GSchema.parse({ ...w2gA, id: "w2g-b", state: "WI", box15StateWithholdingCents: c.stateWhB });

  return {
    form1099Ints: [intA, intB] as const,
    form1099Divs: [divA, divB] as const,
    form1099Rs: [rA, rB] as const,
    form1099Necs: [necA, necB] as const,
    form1099Miscs: [miscA, miscB] as const,
    form1099Gs: [gA, gB] as const,
    form1099Ks: [kA, kB] as const,
    formW2Gs: [w2gA, w2gB] as const,
  };
}

describe("multi-state same-document information-return copies", () => {
  it("merges all 8 forms into one record, counting federal boxes once and preserving every disjoint state row", () => {
    runProperty({
      name: "multistate-info-return-merge",
      runs: 32,
      baseSeed: 0x1099_2025,
      generate: (rng) => ({
        int: rng.int(100, 20_000) * 100,
        div: rng.int(100, 20_000) * 100,
        r: rng.int(100, 30_000) * 100,
        nec: rng.int(100, 25_000) * 100,
        misc: rng.int(100, 15_000) * 100,
        g: rng.int(100, 12_000) * 100,
        k: rng.int(100, 18_000) * 100,
        w2g: rng.int(100, 9_000) * 100,
        fedWh: rng.int(1, 4_000) * 100,
        stateWhA: rng.int(1, 1_500) * 100,
        stateWhB: rng.int(1, 1_500) * 100,
      }),
      check: (c) => {
        const forms = buildForms(c);
        const linked = allDocsOf(forms, "doc:0", "doc:0");
        const expectedStateTotals = [
          ["NY", c.stateWhA],
          ["NJ", c.stateWhB],
          ["CA", c.stateWhA],
          ["OR", c.stateWhB],
          ["MA", c.stateWhA],
          ["VT", c.stateWhB],
          ["IL", c.stateWhA],
          ["CO", c.stateWhB],
          ["GA", c.stateWhA],
          ["VA", c.stateWhB],
          ["NC", c.stateWhA],
          ["SC", c.stateWhB],
          ["OH", c.stateWhA],
          ["MI", c.stateWhB],
          ["MN", c.stateWhA],
          ["WI", c.stateWhB],
        ] as const;

        for (const flip of [false, true]) {
          const ordered = flip ? ([1, 0] as const) : ([0, 1] as const);
          const inputForms = {
            form1099Ints: ordered.map((index) => forms.form1099Ints[index]),
            form1099Divs: ordered.map((index) => forms.form1099Divs[index]),
            form1099Rs: ordered.map((index) => forms.form1099Rs[index]),
            form1099Necs: ordered.map((index) => forms.form1099Necs[index]),
            form1099Miscs: ordered.map((index) => forms.form1099Miscs[index]),
            form1099Gs: ordered.map((index) => forms.form1099Gs[index]),
            form1099Ks: ordered.map((index) => forms.form1099Ks[index]),
            formW2Gs: ordered.map((index) => forms.formW2Gs[index]),
          };
          const out = dedupeExtractedRecords({ w2s: [], ...inputForms }, undefined, undefined, undefined, linked);
          expect(out.form1099Ints).toHaveLength(1);
          expect(out.form1099Divs).toHaveLength(1);
          expect(out.form1099Rs).toHaveLength(1);
          expect(out.form1099Necs).toHaveLength(1);
          expect(out.form1099Miscs).toHaveLength(1);
          expect(out.form1099Gs).toHaveLength(1);
          expect(out.form1099Ks).toHaveLength(1);
          expect(out.formW2Gs).toHaveLength(1);
          expect(out.duplicatesDropped).toBe(8);

          const mergedInt = out.form1099Ints[0];
          const mergedDiv = out.form1099Divs[0];
          const mergedR = out.form1099Rs[0];
          const mergedNec = out.form1099Necs[0];
          const mergedMisc = out.form1099Miscs[0];
          const mergedG = out.form1099Gs[0];
          const mergedK = out.form1099Ks[0];
          const mergedW2g = out.formW2Gs[0];
          if (
            mergedInt === undefined ||
            mergedDiv === undefined ||
            mergedR === undefined ||
            mergedNec === undefined ||
            mergedMisc === undefined ||
            mergedG === undefined ||
            mergedK === undefined ||
            mergedW2g === undefined
          ) {
            throw new Error("expected one merged record per form");
          }
          expect(mergedInt.box1InterestCents).toBe(c.int);
          expect(mergedInt.box4FedWithheldCents).toBe(c.fedWh);
          expect(mergedDiv.box1aOrdinaryDividendsCents).toBe(c.div);
          expect(mergedDiv.box4FedWithheldCents).toBe(c.fedWh);
          expect(mergedR.box1GrossDistributionCents).toBe(c.r);
          expect(mergedR.box4FedWithheldCents).toBe(c.fedWh);
          expect(mergedNec.box1NonemployeeCompensationCents).toBe(c.nec);
          expect(mergedNec.box4FedWithheldCents).toBe(c.fedWh);
          expect(mergedMisc.box3OtherIncomeCents).toBe(c.misc);
          expect(mergedMisc.box4FedWithheldCents).toBe(c.fedWh);
          expect(mergedG.box1UnemploymentCents).toBe(c.g);
          expect(mergedG.box4FederalWithholdingCents).toBe(c.fedWh);
          expect(mergedK.box1aGrossAmountCents).toBe(c.k);
          expect(mergedK.box4FederalWithholdingCents).toBe(c.fedWh);
          expect(mergedW2g.box1GrossWinningsCents).toBe(c.w2g);
          expect(mergedW2g.box4FederalWithholdingCents).toBe(c.fedWh);

          const parsed = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NY", ...allFormsOf(out) });
          for (const [state, expected] of expectedStateTotals) {
            expect(form1099StateWithholdingCents(parsed, state)).toBe(expected);
          }

          const controlForms = buildForms(c);
          const control = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "NY",
            form1099Ints: [controlForms.form1099Ints[0]],
            form1099Divs: [controlForms.form1099Divs[0]],
            form1099Rs: [controlForms.form1099Rs[0]],
            form1099Necs: [controlForms.form1099Necs[0]],
            form1099Miscs: [controlForms.form1099Miscs[0]],
            form1099Gs: [controlForms.form1099Gs[0]],
            form1099Ks: [controlForms.form1099Ks[0]],
            formW2Gs: [controlForms.formW2Gs[0]],
          });
          const result = calculateReturn(parsed);
          const controlResult = calculateReturn(control);
          expect(result.federal.totalWithheldCents).toBe(c.fedWh * 8);
          expect(result.federal.agiCents).toBe(controlResult.federal.agiCents);
          expect(result.federal.totalWithheldCents).toBe(controlResult.federal.totalWithheldCents);
          expect(result.federal.taxableIncomeCents).toBe(controlResult.federal.taxableIncomeCents);
          expect(result.federal.totalTaxCents).toBe(controlResult.federal.totalTaxCents);
        }
      },
    });
  });

  it("keeps distinct-document, no-provenance, different-payer, and different-federal-amount copies separate for all 8 forms", () => {
    runProperty({
      name: "multistate-info-return-distinct-preserved",
      runs: 16,
      baseSeed: 0x1099_2026,
      generate: (rng) => ({
        int: rng.int(100, 20_000) * 100,
        div: rng.int(100, 20_000) * 100,
        r: rng.int(100, 30_000) * 100,
        nec: rng.int(100, 25_000) * 100,
        misc: rng.int(100, 15_000) * 100,
        g: rng.int(100, 12_000) * 100,
        k: rng.int(100, 18_000) * 100,
        w2g: rng.int(100, 9_000) * 100,
        fedWh: rng.int(1, 4_000) * 100,
        stateWhA: rng.int(1, 1_500) * 100,
        stateWhB: rng.int(1, 1_500) * 100,
      }),
      check: (c) => {
        const forms = buildForms(c);
        const all = allFormsOf(forms);

        const crossDoc = dedupeExtractedRecords({ w2s: [], ...all }, undefined, undefined, undefined, allDocsOf(forms, "doc:0", "doc:1"));
        const noProvenance = dedupeExtractedRecords({ w2s: [], ...all });
        for (const out of [crossDoc, noProvenance]) {
          expect(out.form1099Ints).toHaveLength(2);
          expect(out.form1099Divs).toHaveLength(2);
          expect(out.form1099Rs).toHaveLength(2);
          expect(out.form1099Necs).toHaveLength(2);
          expect(out.form1099Miscs).toHaveLength(2);
          expect(out.form1099Gs).toHaveLength(2);
          expect(out.form1099Ks).toHaveLength(2);
          expect(out.formW2Gs).toHaveLength(2);
          expect(out.duplicatesDropped).toBe(0);
        }

        const repriced = buildForms({
          ...c,
          int: c.int + 100,
          div: c.div + 100,
          r: c.r + 100,
          nec: c.nec + 100,
          misc: c.misc + 100,
          g: c.g + 100,
          k: c.k + 100,
          w2g: c.w2g + 100,
        });
        const differentAmountsInput = {
          form1099Ints: [forms.form1099Ints[0], repriced.form1099Ints[1]],
          form1099Divs: [forms.form1099Divs[0], repriced.form1099Divs[1]],
          form1099Rs: [forms.form1099Rs[0], repriced.form1099Rs[1]],
          form1099Necs: [forms.form1099Necs[0], repriced.form1099Necs[1]],
          form1099Miscs: [forms.form1099Miscs[0], repriced.form1099Miscs[1]],
          form1099Gs: [forms.form1099Gs[0], repriced.form1099Gs[1]],
          form1099Ks: [forms.form1099Ks[0], repriced.form1099Ks[1]],
          formW2Gs: [forms.formW2Gs[0], repriced.formW2Gs[1]],
        };
        const differentAmounts = dedupeExtractedRecords(
          { w2s: [], ...differentAmountsInput },
          undefined,
          undefined,
          undefined,
          docsForAll(Object.values(differentAmountsInput), "doc:0"),
        );
        expect(differentAmounts.form1099Ints).toHaveLength(2);
        expect(differentAmounts.form1099Divs).toHaveLength(2);
        expect(differentAmounts.form1099Rs).toHaveLength(2);
        expect(differentAmounts.form1099Necs).toHaveLength(2);
        expect(differentAmounts.form1099Miscs).toHaveLength(2);
        expect(differentAmounts.form1099Gs).toHaveLength(2);
        expect(differentAmounts.form1099Ks).toHaveLength(2);
        expect(differentAmounts.formW2Gs).toHaveLength(2);

        const differentPayersInput = {
          form1099Ints: [forms.form1099Ints[0], Form1099IntSchema.parse({ ...forms.form1099Ints[1], payer: "Other Bank" })],
          form1099Divs: [forms.form1099Divs[0], Form1099DivSchema.parse({ ...forms.form1099Divs[1], payer: "Other Broker" })],
          form1099Rs: [forms.form1099Rs[0], Form1099RSchema.parse({ ...forms.form1099Rs[1], payer: "Other Pension" })],
          form1099Necs: [forms.form1099Necs[0], Form1099NecSchema.parse({ ...forms.form1099Necs[1], payer: "Other Client" })],
          form1099Miscs: [forms.form1099Miscs[0], Form1099MiscSchema.parse({ ...forms.form1099Miscs[1], payer: "Other Studio" })],
          form1099Gs: [forms.form1099Gs[0], Form1099GSchema.parse({ ...forms.form1099Gs[1], payerName: "Other DOL" })],
          form1099Ks: [forms.form1099Ks[0], Form1099KSchema.parse({ ...forms.form1099Ks[1], payerName: "Other Stripe" })],
          formW2Gs: [forms.formW2Gs[0], FormW2GSchema.parse({ ...forms.formW2Gs[1], payerName: "Other Casino" })],
        };
        const differentPayers = dedupeExtractedRecords(
          { w2s: [], ...differentPayersInput },
          undefined,
          undefined,
          undefined,
          docsForAll(Object.values(differentPayersInput), "doc:0"),
        );
        expect(differentPayers.form1099Ints).toHaveLength(2);
        expect(differentPayers.form1099Divs).toHaveLength(2);
        expect(differentPayers.form1099Rs).toHaveLength(2);
        expect(differentPayers.form1099Necs).toHaveLength(2);
        expect(differentPayers.form1099Miscs).toHaveLength(2);
        expect(differentPayers.form1099Gs).toHaveLength(2);
        expect(differentPayers.form1099Ks).toHaveLength(2);
        expect(differentPayers.formW2Gs).toHaveLength(2);
      },
    });
  });
});
