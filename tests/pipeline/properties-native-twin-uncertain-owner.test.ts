import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { createNativeRecordSinks } from "../../src/pipeline/ingest-records.js";
import { adoptNativeAttribution, type RecordTwinGroups } from "../../src/pipeline/native-attribution.js";
import type { RecordLifecycles } from "../../src/pipeline/statement-lifecycle.js";
import type { RecordIdentities, RecordOwners } from "../../src/pipeline/types.js";
import { W2Schema } from "../../src/tax/core/schemas.js";

describe("uncertain native twin owner adoption", () => {
  it("ignores a mapped owner on an uncertain W-2 when adopting a spouse donor twin", () => {
    const donor = W2Schema.parse({
      id: "w2-spouse",
      employer: "Acme Corp",
      owner: "spouse",
      ownerUncertain: false,
      box1WagesCents: 12_000_000,
      box2FedWithheldCents: 1_800_000,
    });
    const uncertain = W2Schema.parse({
      id: "w2-uncertain",
      employer: "Acme Corp",
      owner: "primary",
      ownerUncertain: true,
      box1WagesCents: 12_000_000,
      box2FedWithheldCents: 1_800_000,
    });
    const groups: RecordTwinGroups = new Map([["twin-w2", [uncertain, donor]]]);
    const identities: RecordIdentities = new WeakMap([
      [donor, "id-spouse"],
      [uncertain, "id-uncertain"],
    ]);
    const lifecycles: RecordLifecycles = new WeakMap([
      [donor, { lifecycle: "normal", account: null, recipient: "bob smith", documentIndex: 0, pageIndex: 0 }],
      [uncertain, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 1 }],
    ]);
    const recordOwners: RecordOwners = new WeakMap([[uncertain, "primary"]]);
    const sinks = createNativeRecordSinks();
    sinks.w2s.push(uncertain, donor);

    adoptNativeAttribution(groups, identities, lifecycles, sinks, recordOwners);

    expect(uncertain.owner).toBe("spouse");
    expect(uncertain.ownerUncertain).toBe(false);
    expect(recordOwners.get(uncertain)).toBe("spouse");
    expect(identities.get(uncertain)).toBe("id-spouse");
    expect(lifecycles.get(uncertain)?.recipient).toBe("bob smith");
    expect(sinks.w2s).toHaveLength(2);
    expect(sinks.w2s[0]).toBe(donor);
    expect(sinks.w2s[1]).toBe(uncertain);
  });

  it("counts a spouse W-2 once when an identical MCP copy is marked primary and ownerUncertain", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 50_000_000 }), fc.boolean(), async (wagesCents, uncertainFirst) => {
        const base = { employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: Math.floor(wagesCents / 10) };
        const spouse = { id: "w2-spouse", ...base, owner: "spouse", ownerUncertain: false };
        const uncertain = { id: "w2-copy", ...base, owner: "primary", ownerUncertain: true };
        const result = await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "NC",
          documents: [{ sourcePath: "/tmp/twin-uncertain.pdf", w2s: uncertainFirst ? [uncertain, spouse] : [spouse, uncertain] }],
        });
        expect(result.isError).toBeUndefined();
        const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
          draft: { w2s: Array<{ owner: string; ownerUncertain?: boolean; box1WagesCents: number }> };
        };
        expect(payload.draft.w2s).toHaveLength(1);
        expect(payload.draft.w2s[0]?.owner).toBe("spouse");
        expect(payload.draft.w2s[0]?.ownerUncertain).not.toBe(true);
        expect(payload.draft.w2s[0]?.box1WagesCents).toBe(wagesCents);
      }),
    );
  });

  it("counts two identical spouse W-2 copies once when only one carries a matching ownerHint", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 50_000_000 }), fc.boolean(), async (wagesCents, hintedFirst) => {
        const base = { employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: Math.floor(wagesCents / 10) };
        const plain = { id: "w2-plain", ...base, owner: "spouse" };
        const hinted = { id: "w2-hinted", ...base, owner: "spouse", ownerHint: "spouse" };
        const result = await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "NC",
          documents: [{ sourcePath: "/tmp/twin-spouse-hint.pdf", w2s: hintedFirst ? [hinted, plain] : [plain, hinted] }],
        });
        expect(result.isError).toBeUndefined();
        const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
          draft: { w2s: Array<{ id: string; owner: string; ownerUncertain?: boolean; box1WagesCents: number }> };
        };
        expect(payload.draft.w2s).toHaveLength(1);
        expect(payload.draft.w2s[0]?.id).toBe("w2-hinted");
        expect(payload.draft.w2s[0]?.owner).toBe("spouse");
        expect(payload.draft.w2s[0]?.ownerUncertain).not.toBe(true);
        expect(payload.draft.w2s[0]?.box1WagesCents).toBe(wagesCents);
      }),
    );
  });

  it("counts a hinted uncertain W-2 and an explicit-owner copy once in either order", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 100, max: 50_000_000 }),
        fc.constantFrom<"primary" | "spouse">("primary", "spouse"),
        fc.boolean(),
        async (wagesCents, hintedOwner, hintedFirst) => {
          const base = { employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: Math.floor(wagesCents / 10) };
          const hinted = { id: "w2-hinted", ...base, owner: hintedOwner, ownerUncertain: true, ownerHint: "spouse" };
          const explicit = { id: "w2-explicit", ...base, owner: "spouse" };
          const result = await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "NC",
            documents: [{ sourcePath: "/tmp/twin-hinted.pdf", w2s: hintedFirst ? [hinted, explicit] : [explicit, hinted] }],
          });
          expect(result.isError).toBeUndefined();
          const payload = JSON.parse(result.content[0]?.text ?? "{}") as {
            draft: { w2s: Array<{ owner: string; ownerUncertain?: boolean; box1WagesCents: number }> };
          };
          expect(payload.draft.w2s).toHaveLength(1);
          expect(payload.draft.w2s[0]?.owner).toBe("spouse");
          expect(payload.draft.w2s[0]?.ownerUncertain).not.toBe(true);
          expect(payload.draft.w2s[0]?.box1WagesCents).toBe(wagesCents);
        },
      ),
    );
  });
});
