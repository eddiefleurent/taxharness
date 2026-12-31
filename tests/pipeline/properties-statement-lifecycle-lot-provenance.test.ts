import { describe, expect, it } from "vitest";
import { reconcileIngestRecords } from "../../src/pipeline/broker-pdf-lifecycle.js";
import { reconcileCrossBatchKind } from "../../src/pipeline/draft-lifecycle-merge.js";
import type { RecordLifecycles } from "../../src/pipeline/statement-lifecycle.js";
import { CapitalLotSchema } from "../../src/tax/core/schemas.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const lot = (id: string, source: "1099-b" | "crypto", proceedsCents: number) =>
  CapitalLotSchema.parse({ id, source, broker: "Fidelity", description: id, term: "long", proceedsCents, costBasisCents: 200 });

describe("Capital-lot statement lifecycle document provenance", () => {
  it("Property SL-CL-10: keeps accountless originals from separate documents when an accountless correction cannot pick one", async () => {
    await runAsyncProperty({
      name: "separate accountless original documents stay ambiguous",
      runs: 30,
      baseSeed: 0x5100_0110,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        provenance: rng.pick(["upload", "doc", "import"] as const),
        first: rng.int(1, 3),
        second: rng.int(1, 3),
        cents: Array.from({ length: 7 }, () => rng.cents(500, 30_000)),
      }),
      check: async ({ source, provenance, first, second, cents }) => {
        const documentOf = (i: number) => (i < first ? 0 : 1);
        const originals = cents.slice(0, first + second).map((p, i) => {
          const prefix = { upload: "lot-", doc: `doc:${String(documentOf(i)).repeat(16)}:`, import: `import-${documentOf(i)}-` }[
            provenance
          ];
          return lot(`${prefix}${i}`, source, p);
        });
        const corrected = CapitalLotSchema.parse({ ...lot("corr", source, cents[6] ?? 0), corrected: true });
        const ambiguous = /Multiple original .* statements match/i;

        const cross = reconcileCrossBatchKind({
          kind: "capitalLots",
          existingCount: originals.length,
          merged: [...originals, corrected],
          ...(provenance === "upload" ? { sources: Object.fromEntries(originals.map((_, i) => [i, { uploadIndex: documentOf(i) }])) } : {}),
        });
        expect(cross.records).toEqual([...originals, corrected]);
        expect(cross.supersededExisting).toHaveLength(0);
        expect(cross.warnings.some((w) => ambiguous.test(w.message))).toBe(true);

        const lifecycles: RecordLifecycles = new WeakMap();
        lifecycles.set(corrected, {
          lifecycle: "corrected",
          account: null,
          recipient: null,
          documentIndex: 3,
          pageIndex: 0,
          statementKey: "3:0",
        });
        const res = await reconcileIngestRecords({
          deduped: { w2s: [], form1099Ints: [], form1099Divs: [] },
          extractedLots: [corrected],
          structured: {
            structured1099Ints: [],
            structured1099Divs: [],
            capitalLots: originals,
            pdfIncomeIdentities: new WeakMap(),
            tabularIncomeIdentities: new WeakMap(),
            sources: new WeakMap(originals.map((original, i) => [original, { documentIndex: documentOf(i) }])),
          },
          lifecycles,
        });
        expect(res.tabularLots).toEqual(originals);
        expect(res.reconciled.warnings.some((w) => ambiguous.test(w.message))).toBe(true);
      },
    });
  });
});
