import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { createNativeRecordSinks, pushNativeRecords } from "../../src/pipeline/ingest-records.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import {
  assemblePostExtractionRecords,
  createNativeAssemblyMeta,
  registerNativeBatchMeta,
} from "../../src/pipeline/post-extract-assembly.js";
import { type RecordLifecycles, reconcileStatementLifecycle } from "../../src/pipeline/statement-lifecycle.js";
import type { W2OwnerHints } from "../../src/pipeline/types.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { Form1099DivSchema, Form1099IntSchema } from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

type Form = "int" | "div";
type Owner = "primary" | "spouse";
type Upload = { owner: Owner; cents: number; corrected?: boolean; doc: number; viaName?: boolean; account?: string };

const HINTS: W2OwnerHints = { primaryNames: ["Alex Rivera"], spouseNames: ["Sam Rivera"] };
const NAMES: Record<Owner, string> = { primary: "Alex Rivera", spouse: "Sam Rivera" };

function row(form: Form, upload: Upload): Record<string, unknown> {
  const amount = (upload.cents / 100).toFixed(2);
  return {
    payerOrEmployerName: "Shared Bank",
    ...(form === "int" ? { box1Interest: amount } : { box1aOrdinaryDividends: amount }),
    ...(upload.corrected ? { corrected: true } : {}),
    ...(upload.account ? { accountLast4: upload.account } : {}),
    ...(upload.viaName ? { recipientName: NAMES[upload.owner] } : { ownerHint: upload.owner }),
  };
}

function assemble(form: Form, uploads: readonly Upload[]) {
  const sinks = createNativeRecordSinks();
  const meta = createNativeAssemblyMeta();
  for (const [index, upload] of uploads.entries()) {
    const parsed = NativePageExtractionSchema.parse({
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      [form === "int" ? "form1099Ints" : "form1099Divs"]: [row(form, upload)],
    });
    const { page } = normalizePageToCents(parsed);
    for (const batch of nativePageRecords(page, `n-${index}`, upload.viaName ? HINTS : undefined, "mfj")) {
      registerNativeBatchMeta(meta, batch, {
        documentIndex: upload.doc,
        pageIndex: 0,
        pageIdentity: "native-pdf",
        scheduleCOwner: "primary",
        trackNativeSource: true,
        occurrences: new Map<string, number>(),
        isPdf: true,
        isNative: true,
      });
      pushNativeRecords(batch, sinks);
    }
  }
  const assembled = assemblePostExtractionRecords({ sinks, capitalLots: [], educationHealth: [], scheduleCOwner: "primary", meta });
  const kept = form === "int" ? assembled.reconciled.form1099Ints : assembled.reconciled.form1099Divs;
  const amounts =
    form === "int"
      ? assembled.reconciled.form1099Ints.map((r) => r.box1InterestCents)
      : assembled.reconciled.form1099Divs.map((r) => r.box1aOrdinaryDividendsCents);
  return { kept, amounts, total: sumSafeCents(amounts), superseded: assembled.reconciled.supersededCount };
}

const generate = (rng: { cents(a: number, b: number): number; bool(): boolean }) => ({
  primaryOrig: rng.cents(100, 50_000),
  spouseOrig: rng.cents(100, 50_000) + 50_001,
  primaryCorr: rng.cents(100, 50_000) + 100_003,
  viaName: rng.bool(),
});

describe("MFJ corrected 1099-INT/DIV owner scoping", () => {
  for (const form of ["int", "div"] as const) {
    it(`${form}: corrected primary supersedes only the primary original, in either upload order`, () => {
      runProperty({
        name: `mfj corrected ${form} keeps spouse`,
        runs: 25,
        baseSeed: form === "int" ? 0x1099_a001 : 0x1099_a002,
        generate,
        check: ({ primaryOrig, spouseOrig, primaryCorr, viaName }) => {
          const p = { owner: "primary", doc: 0, viaName } as const;
          const s = { owner: "spouse", doc: 1, viaName } as const;
          const c = { owner: "primary", doc: 2, corrected: true, viaName } as const;
          const inOrder = assemble(form, [
            { ...p, cents: primaryOrig },
            { ...s, cents: spouseOrig },
            { ...c, cents: primaryCorr },
          ]);
          expect(inOrder.total).toBe(sumSafeCents([spouseOrig, primaryCorr]));
          expect(inOrder.kept).toHaveLength(2);
          expect(inOrder.superseded).toBe(1);
          const outOfOrder = assemble(form, [
            { ...c, cents: primaryCorr },
            { ...s, cents: spouseOrig },
            { ...p, cents: primaryOrig },
          ]);
          expect(outOfOrder.total).toBe(sumSafeCents([spouseOrig, primaryCorr]));
          expect(outOfOrder.superseded).toBe(1);
        },
      });
    });

    it(`${form}: corrected spouse never drops the primary original, with or without an account suffix`, () => {
      runProperty({
        name: `mfj corrected spouse ${form} keeps primary`,
        runs: 25,
        baseSeed: form === "int" ? 0x1099_a003 : 0x1099_a004,
        generate,
        check: ({ primaryOrig, primaryCorr, viaName }) => {
          for (const account of [undefined, "4321"]) {
            const out = assemble(form, [
              { owner: "primary", doc: 0, cents: primaryOrig, viaName, ...(account ? { account } : {}) },
              { owner: "spouse", doc: 1, cents: primaryCorr, corrected: true, viaName, ...(account ? { account } : {}) },
            ]);
            expect(out.kept).toHaveLength(2);
            expect(out.superseded).toBe(0);
            expect(out.total).toBe(sumSafeCents([primaryOrig, primaryCorr]));
          }
        },
      });
    });

    it(`${form}: same-owner original and corrected collapse to the corrected amount without double counting`, () => {
      runProperty({
        name: `same-owner corrected ${form}`,
        runs: 25,
        baseSeed: form === "int" ? 0x1099_a005 : 0x1099_a006,
        generate,
        check: ({ primaryOrig, spouseOrig, viaName }) => {
          for (const owner of ["primary", "spouse"] as const) {
            const orig = { owner, doc: 0, cents: primaryOrig, viaName } as const;
            const corr = { owner, doc: 1, cents: spouseOrig, corrected: true, viaName } as const;
            for (const uploads of [
              [orig, corr],
              [corr, orig],
            ]) {
              const out = assemble(form, uploads);
              expect(out.kept).toHaveLength(1);
              expect(out.total).toBe(spouseOrig);
              expect(out.superseded).toBe(1);
            }
          }
        },
      });
    });
  }

  it("records carrying only an explicit owner stay scoped when the page has no account, recipient or ownerHint", () => {
    runProperty({
      name: "owner-only scoping for int and div",
      runs: 25,
      baseSeed: 0x1099_a007,
      generate,
      check: ({ primaryOrig, spouseOrig, primaryCorr }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const at = (record: object, lifecycle: "normal" | "corrected", documentIndex: number) =>
          lifecycles.set(record, { lifecycle, account: null, recipient: null, documentIndex, pageIndex: 0 });
        const i1 = Form1099IntSchema.parse({ id: "i1", payer: "Shared Bank", owner: "primary", box1InterestCents: primaryOrig });
        const i2 = Form1099IntSchema.parse({ id: "i2", payer: "Shared Bank", owner: "spouse", box1InterestCents: spouseOrig });
        const i3 = Form1099IntSchema.parse({ id: "i3", payer: "Shared Bank", owner: "primary", box1InterestCents: primaryCorr });
        const d1 = Form1099DivSchema.parse({ id: "d1", payer: "Shared Bank", owner: "primary", box1aOrdinaryDividendsCents: primaryOrig });
        const d2 = Form1099DivSchema.parse({ id: "d2", payer: "Shared Bank", owner: "spouse", box1aOrdinaryDividendsCents: spouseOrig });
        const d3 = Form1099DivSchema.parse({ id: "d3", payer: "Shared Bank", owner: "primary", box1aOrdinaryDividendsCents: primaryCorr });
        for (const [origP, origS, corrP] of [
          [i1, i2, i3],
          [d1, d2, d3],
        ] as const) {
          at(origP, "normal", 0);
          at(origS, "normal", 1);
          at(corrP, "corrected", 2);
        }
        const out = reconcileStatementLifecycle(
          { w2s: [], capitalLots: [], form1099Ints: [i1, i2, i3], form1099Divs: [d1, d2, d3] },
          lifecycles,
        );
        expect(out.form1099Ints.map((r) => r.id)).toEqual(["i2", "i3"]);
        expect(out.form1099Divs.map((r) => r.id)).toEqual(["d2", "d3"]);
        expect(sumSafeCents(out.form1099Ints.map((r) => r.box1InterestCents))).toBe(sumSafeCents([spouseOrig, primaryCorr]));
        expect(sumSafeCents(out.form1099Divs.map((r) => r.box1aOrdinaryDividendsCents))).toBe(sumSafeCents([spouseOrig, primaryCorr]));
      },
    });
  });
});
