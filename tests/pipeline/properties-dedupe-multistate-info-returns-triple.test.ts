import { describe, expect, it } from "vitest";
import { dedupeExtractedRecords } from "../../src/pipeline/dedupe.js";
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
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1099StateWithholdingCents } from "../../src/tax/states/state-withholding.js";
import { runProperty } from "../helpers/property-harness.js";

const pickThree = <T>(list: readonly T[], order: readonly [number, number, number]): T[] =>
  order.map((index) => {
    const record = list[index];
    if (record === undefined) throw new Error("expected three form copies");
    return record;
  });

function buildTriples(c: {
  int: number;
  div: number;
  r: number;
  nec: number;
  misc: number;
  g: number;
  k: number;
  w2g: number;
  fedWh: number;
  whCa: number;
  whNy: number;
  whTx: number;
}) {
  const intBase = Form1099IntSchema.parse({
    id: "int-ca",
    payer: "Bank",
    box1InterestCents: c.int,
    box4FedWithheldCents: c.fedWh,
    state: "CA",
    box17StateWithholdingCents: c.whCa,
  });
  const ints = [
    intBase,
    Form1099IntSchema.parse({ ...intBase, id: "int-ny", state: "NY", box17StateWithholdingCents: c.whNy }),
    Form1099IntSchema.parse({ ...intBase, id: "int-tx", state: "TX", box17StateWithholdingCents: c.whTx }),
  ];

  const divBase = Form1099DivSchema.parse({
    id: "div-ca",
    payer: "Broker",
    box1aOrdinaryDividendsCents: c.div,
    box4FedWithheldCents: c.fedWh,
    state: "CA",
    box16StateWithholdingCents: c.whCa,
  });
  const divs = [
    divBase,
    Form1099DivSchema.parse({ ...divBase, id: "div-ny", state: "NY", box16StateWithholdingCents: c.whNy }),
    Form1099DivSchema.parse({ ...divBase, id: "div-tx", state: "TX", box16StateWithholdingCents: c.whTx }),
  ];

  const rBase = Form1099RSchema.parse({
    id: "r-ca",
    payer: "Pension",
    box1GrossDistributionCents: c.r,
    box4FedWithheldCents: c.fedWh,
    box7DistributionCode: "7",
    state: "CA",
    stateWithheldCents: c.whCa,
  });
  const rs = [
    rBase,
    Form1099RSchema.parse({ ...rBase, id: "r-ny", state: "NY", stateWithheldCents: c.whNy }),
    Form1099RSchema.parse({ ...rBase, id: "r-tx", state: "TX", stateWithheldCents: c.whTx }),
  ];

  const necBase = Form1099NecSchema.parse({
    id: "nec-ca",
    payer: "Client",
    owner: "primary",
    box1NonemployeeCompensationCents: c.nec,
    box4FedWithheldCents: c.fedWh,
    state: "CA",
    stateWithheldCents: c.whCa,
  });
  const necs = [
    necBase,
    Form1099NecSchema.parse({ ...necBase, id: "nec-ny", state: "NY", stateWithheldCents: c.whNy }),
    Form1099NecSchema.parse({ ...necBase, id: "nec-tx", state: "TX", stateWithheldCents: c.whTx }),
  ];

  const miscBase = Form1099MiscSchema.parse({
    id: "misc-ca",
    payer: "Studio",
    owner: "primary",
    box3OtherIncomeCents: c.misc,
    box4FedWithheldCents: c.fedWh,
    state: "CA",
    stateWithheldCents: c.whCa,
  });
  const miscs = [
    miscBase,
    Form1099MiscSchema.parse({ ...miscBase, id: "misc-ny", state: "NY", stateWithheldCents: c.whNy }),
    Form1099MiscSchema.parse({ ...miscBase, id: "misc-tx", state: "TX", stateWithheldCents: c.whTx }),
  ];

  const gBase = Form1099GSchema.parse({
    id: "g-ca",
    payerName: "State DOL",
    owner: "primary",
    box1UnemploymentCents: c.g,
    box4FederalWithholdingCents: c.fedWh,
    state: "CA",
    box11StateWithholdingCents: c.whCa,
  });
  const gs = [
    gBase,
    Form1099GSchema.parse({ ...gBase, id: "g-ny", state: "NY", box11StateWithholdingCents: c.whNy }),
    Form1099GSchema.parse({ ...gBase, id: "g-tx", state: "TX", box11StateWithholdingCents: c.whTx }),
  ];

  const kBase = Form1099KSchema.parse({
    id: "k-ca",
    payerName: "Stripe",
    owner: "primary",
    box1aGrossAmountCents: c.k,
    box4FederalWithholdingCents: c.fedWh,
    isPersonalOrNonBusiness: true,
    state: "CA",
    box8StateWithholdingCents: c.whCa,
  });
  const ks = [
    kBase,
    Form1099KSchema.parse({ ...kBase, id: "k-ny", state: "NY", box8StateWithholdingCents: c.whNy }),
    Form1099KSchema.parse({ ...kBase, id: "k-tx", state: "TX", box8StateWithholdingCents: c.whTx }),
  ];

  const w2gBase = FormW2GSchema.parse({
    id: "w2g-ca",
    payerName: "Casino",
    owner: "primary",
    box1GrossWinningsCents: c.w2g,
    box4FederalWithholdingCents: c.fedWh,
    state: "CA",
    box15StateWithholdingCents: c.whCa,
  });
  const w2gs = [
    w2gBase,
    FormW2GSchema.parse({ ...w2gBase, id: "w2g-ny", state: "NY", box15StateWithholdingCents: c.whNy }),
    FormW2GSchema.parse({ ...w2gBase, id: "w2g-tx", state: "TX", box15StateWithholdingCents: c.whTx }),
  ];

  return {
    form1099Ints: ints,
    form1099Divs: divs,
    form1099Rs: rs,
    form1099Necs: necs,
    form1099Miscs: miscs,
    form1099Gs: gs,
    form1099Ks: ks,
    formW2Gs: w2gs,
  };
}

describe("three disjoint-state same-document information-return copies", () => {
  it("collapses all three copies into one record, preserves every state row, and keeps WeakMap metadata", () => {
    runProperty({
      name: "multistate-info-return-triple-merge",
      runs: 24,
      baseSeed: 0x1099_2027,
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
        whCa: rng.int(1, 1_500) * 100,
        whNy: rng.int(1, 1_500) * 100,
        whTx: rng.int(1, 1_500) * 100,
      }),
      check: (c) => {
        const forms = buildTriples(c);
        const identity = JSON.stringify(["native-identity", 0]);
        const docs = new WeakMap<object, string>();
        const identities = new WeakMap<object, string>();
        const accounts = new WeakMap<object, string>();
        const owners = new WeakMap<object, string>();
        const summaries = new WeakMap<object, boolean>();
        const lifecycles = new WeakMap<object, { lifecycle: string }>();
        for (const list of Object.values(forms)) {
          for (const record of list) {
            docs.set(record, "doc:0");
            identities.set(record, identity);
            accounts.set(record, "****1234");
            owners.set(record, "primary");
            summaries.set(record, false);
            lifecycles.set(record, { lifecycle: "normal" });
          }
        }

        for (const order of [
          [0, 1, 2],
          [2, 1, 0],
          [1, 0, 2],
        ] as const) {
          const input = {
            w2s: [],
            form1099Ints: pickThree(forms.form1099Ints, order),
            form1099Divs: pickThree(forms.form1099Divs, order),
            form1099Rs: pickThree(forms.form1099Rs, order),
            form1099Necs: pickThree(forms.form1099Necs, order),
            form1099Miscs: pickThree(forms.form1099Miscs, order),
            form1099Gs: pickThree(forms.form1099Gs, order),
            form1099Ks: pickThree(forms.form1099Ks, order),
            formW2Gs: pickThree(forms.formW2Gs, order),
          };
          const out = dedupeExtractedRecords(input, identities, accounts, undefined, docs, owners, summaries, lifecycles);
          const mergedLists = [
            out.form1099Ints,
            out.form1099Divs,
            out.form1099Rs,
            out.form1099Necs,
            out.form1099Miscs,
            out.form1099Gs,
            out.form1099Ks,
            out.formW2Gs,
          ];
          for (const list of mergedLists) {
            expect(list).toHaveLength(1);
            const record = list[0];
            if (record === undefined) throw new Error("expected merged record");
            expect(docs.get(record)).toBe("doc:0");
            expect(identities.get(record)).toBe(identity);
            expect(accounts.get(record)).toBe("****1234");
            expect(owners.get(record)).toBe("primary");
            expect(summaries.get(record)).toBe(false);
            expect(lifecycles.get(record)).toEqual({ lifecycle: "normal" });
          }
          expect(out.duplicatesDropped).toBe(16);

          const parsed = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "CA",
            form1099Ints: out.form1099Ints,
            form1099Divs: out.form1099Divs,
            form1099Rs: out.form1099Rs,
            form1099Necs: out.form1099Necs,
            form1099Miscs: out.form1099Miscs,
            form1099Gs: out.form1099Gs,
            form1099Ks: out.form1099Ks,
            formW2Gs: out.formW2Gs,
          });
          expect(form1099StateWithholdingCents(parsed, "CA")).toBe(c.whCa * 8);
          expect(form1099StateWithholdingCents(parsed, "NY")).toBe(c.whNy * 8);
          expect(form1099StateWithholdingCents(parsed, "TX")).toBe(c.whTx * 8);

          const controlForms = buildTriples(c);
          const control = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "CA",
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
});
