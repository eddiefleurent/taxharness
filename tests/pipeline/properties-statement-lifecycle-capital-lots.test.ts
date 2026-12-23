import { describe, expect, it } from "vitest";
import { type RecordLifecycles, reconcileStatementLifecycle } from "../../src/pipeline/statement-lifecycle.js";
import { CapitalLotSchema } from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

const makeOwnedLot = (
  id: string,
  source: "1099-b" | "crypto",
  broker: string,
  proceedsCents: number,
  costBasisCents: number,
  owner?: "primary" | "spouse" | "joint",
) =>
  CapitalLotSchema.parse({
    id,
    source,
    broker,
    description: id,
    term: "long",
    proceedsCents,
    costBasisCents,
    ...(owner !== undefined ? { owner } : {}),
  });

describe("Capital-lot statement lifecycle source and owner partitioning", () => {
  it("Property SL-CL-1: isolates primary, spouse, and joint 1099-B and 1099-DA lots sharing the same broker without account tokens", () => {
    runProperty({
      name: "MFJ capital-lot owner isolation across 1099-B and 1099-DA",
      runs: 40,
      baseSeed: 0x5100_0101,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        correctedOwner: rng.pick(["primary", "spouse", "joint"] as const),
        includeCorrectedOwnerOriginal: rng.bool(),
        reverseOrder: rng.bool(),
        primaryProceeds: rng.cents(500, 40_000),
        spouseProceeds: rng.cents(500, 40_000),
        jointProceeds: rng.cents(500, 40_000),
        correctedProceeds: rng.cents(500, 40_000),
      }),
      check: ({
        source,
        correctedOwner,
        includeCorrectedOwnerOriginal,
        reverseOrder,
        primaryProceeds,
        spouseProceeds,
        jointProceeds,
        correctedProceeds,
      }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const primaryLot = makeOwnedLot("lot-primary", source, "Fidelity Brokerage Services LLC", primaryProceeds, 300, "primary");
        const spouseLot = makeOwnedLot("lot-spouse", source, "Fidelity Investments", spouseProceeds, 300, "spouse");
        const jointLot = makeOwnedLot("lot-joint", source, "Fidelity", jointProceeds, 300, "joint");
        const correctedLot = makeOwnedLot("lot-corrected", source, "Fidelity", correctedProceeds, 300, correctedOwner);

        const originals = [primaryLot, spouseLot, jointLot].filter((lot) => includeCorrectedOwnerOriginal || lot.owner !== correctedOwner);
        for (const [idx, lot] of originals.entries()) {
          lifecycles.set(lot, { lifecycle: "normal", account: null, recipient: null, documentIndex: idx, pageIndex: 0 });
        }
        lifecycles.set(correctedLot, {
          lifecycle: "corrected",
          account: null,
          recipient: null,
          documentIndex: originals.length,
          pageIndex: 0,
        });

        const inputLots = reverseOrder ? [correctedLot, ...[...originals].reverse()] : [...originals, correctedLot];
        const expectedKept = inputLots.filter((lot) => lot === correctedLot || lot.owner !== correctedOwner);

        const res = reconcileStatementLifecycle({ w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: inputLots }, lifecycles);

        expect(res.capitalLots).toEqual(expectedKept);
        expect(res.supersededCount).toBe(includeCorrectedOwnerOriginal ? 1 : 0);
        if (includeCorrectedOwnerOriginal) {
          expect(res.warnings.some((w) => w.message.includes("was replaced by a corrected statement"))).toBe(true);
        } else {
          expect(res.warnings.some((w) => w.message.includes("does not match any original statement"))).toBe(true);
        }
      },
    });
  });

  it("Property SL-CL-2: keeps 1099-B and 1099-DA lots isolated under a shared normalized broker alias while preserving input order", () => {
    runProperty({
      name: "same-broker 1099-B vs 1099-DA isolation and order preservation",
      runs: 40,
      baseSeed: 0x5100_0102,
      generate: (rng) => ({
        correctedSource: rng.pick(["1099-b", "crypto"] as const),
        owner: rng.pick(["primary", "spouse", undefined] as const),
        includeSameSourceOriginal: rng.bool(),
        bOrigProceeds: rng.cents(500, 40_000),
        daOrigProceeds: rng.cents(500, 40_000),
        corrProceeds: rng.cents(500, 40_000),
      }),
      check: ({ correctedSource, owner, includeSameSourceOriginal, bOrigProceeds, daOrigProceeds, corrProceeds }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const bOrig = makeOwnedLot("rh-b-orig", "1099-b", "Robinhood Securities LLC", bOrigProceeds, 200, owner);
        const daOrig = makeOwnedLot("rh-da-orig", "crypto", "Robinhood Crypto LLC", daOrigProceeds, 200, owner);
        const corrBroker = correctedSource === "crypto" ? "Robinhood Crypto" : "Robinhood Securities";
        const corrLot = makeOwnedLot("rh-corr", correctedSource, corrBroker, corrProceeds, 200, owner);

        lifecycles.set(bOrig, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 0 });
        lifecycles.set(daOrig, { lifecycle: "normal", account: null, recipient: null, documentIndex: 1, pageIndex: 0 });
        lifecycles.set(corrLot, { lifecycle: "corrected", account: null, recipient: null, documentIndex: 2, pageIndex: 0 });

        const inputLots = includeSameSourceOriginal
          ? [bOrig, daOrig, corrLot]
          : correctedSource === "crypto"
            ? [bOrig, corrLot]
            : [daOrig, corrLot];
        const expectedKept = includeSameSourceOriginal ? [correctedSource === "crypto" ? bOrig : daOrig, corrLot] : inputLots;

        const res = reconcileStatementLifecycle({ w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: inputLots }, lifecycles);

        expect(res.capitalLots).toEqual(expectedKept);
        expect(res.supersededCount).toBe(includeSameSourceOriginal ? 1 : 0);
      },
    });
  });

  it("Property SL-CL-3: permits supersession when either lot omits optional owner within the same source and broker", () => {
    runProperty({
      name: "omitted capital-lot owner compatibility",
      runs: 40,
      baseSeed: 0x5100_0103,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        pair: rng.pick([
          [undefined, undefined],
          [undefined, "primary"],
          [undefined, "spouse"],
          ["primary", undefined],
          ["spouse", undefined],
        ] as const),
        origProceeds: rng.cents(500, 40_000),
        corrProceeds: rng.cents(500, 40_000),
      }),
      check: ({ source, pair, origProceeds, corrProceeds }) => {
        const [origOwner, corrOwner] = pair;
        const lifecycles: RecordLifecycles = new WeakMap();
        const origLot = makeOwnedLot("lot-orig", source, "Charles Schwab & Co.", origProceeds, 250, origOwner);
        const corrLot = makeOwnedLot("lot-corr", source, "Schwab", corrProceeds, 250, corrOwner);

        lifecycles.set(origLot, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 0 });
        lifecycles.set(corrLot, { lifecycle: "corrected", account: null, recipient: null, documentIndex: 1, pageIndex: 0 });

        const res = reconcileStatementLifecycle(
          { w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [origLot, corrLot] },
          lifecycles,
        );

        expect(res.capitalLots).toEqual([corrLot]);
        expect(res.supersededCount).toBe(1);
        expect(res.warnings.some((w) => w.message.includes("was replaced by a corrected statement"))).toBe(true);
      },
    });
  });
});
