import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { mapNativeScheduleK1s, scheduleK1Details } from "../../src/pipeline/native-pdf/native-schedule-k1.js";
import { mapNativeSpecialForms } from "../../src/pipeline/native-pdf/native-special-forms.js";
import { mergeScheduleK1Lists } from "../../src/pipeline/schedule-k1-merge.js";
import { type ScheduleK1Detail, ScheduleK1DetailSchema } from "../../src/tax/core/schemas-k1.js";

const SubmittedK1s = z.object({ draft: z.object({ scheduleK1s: z.array(ScheduleK1DetailSchema) }) });
const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };
const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

function pageOf(rows: readonly Record<string, unknown>[]) {
  return normalizePageToCents(NativePageExtractionSchema.parse({ ...envelope, scheduleK1s: rows })).page;
}

function copy(amount: number, recipientName: string | undefined, ownerHint: "primary" | "spouse" | undefined) {
  return {
    k1Form: "1065",
    payerOrEmployerName: "Copy Partners LP",
    ein: "00-0000000",
    k1OrdinaryBusiness: dollars(amount),
    ...(recipientName ? { recipientName } : {}),
    ...(ownerHint ? { ownerHint } : {}),
  };
}

async function submit(documents: readonly object[], draft?: { scheduleK1s: ScheduleK1Detail[] }) {
  const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "mfj", documents, ...(draft ? { draft } : {}) });
  expect(result.isError).toBeUndefined();
  return SubmittedK1s.parse(result.structuredContent).draft.scheduleK1s;
}

describe("native Schedule K-1 ownership and identity", () => {
  it("preserves spouse K-1 ownership from ownerHint in direct and special-form mapping", () => {
    fc.assert(
      fc.property(fc.constantFrom("primary", "spouse"), fc.integer({ min: 1, max: 9_000_000 }), (ownerHint, amount) => {
        const page = pageOf([
          {
            k1Form: "1065",
            payerOrEmployerName: "Ownership Partners LP",
            recipientName: ownerHint === "spouse" ? "Alex Spouse" : "Jordan Primary",
            ownerHint,
            k1OrdinaryBusiness: dollars(amount),
          },
        ]);
        const native = mapNativeScheduleK1s(page);
        expect(native[0]?.owner).toBe(ownerHint);
        const detail = scheduleK1Details(native).scheduleK1s[0];
        expect(detail?.owner).toBe(ownerHint);
        const special = mapNativeSpecialForms(page, { documentIndex: 1, pageIndex: 0 });
        expect(special.scheduleK1s?.[0]?.owner).toBe(ownerHint);
      }),
      { numRuns: 40 },
    );
  });

  it("uses W-2 owner hints to assign a spouse K-1 when the row ownerHint is absent", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 9_000_000 }), (amount) => {
        const page = pageOf([
          { k1Form: "1065", payerOrEmployerName: "Hint Partners LP", recipientName: "Alex Spouse", k1Interest: dollars(amount) },
        ]);
        const hints = { primaryNames: ["Jordan Primary"], spouseNames: ["Alex Spouse"] };
        expect(mapNativeScheduleK1s(page, undefined, hints)[0]?.owner).toBe("spouse");
        expect(scheduleK1Details(mapNativeScheduleK1s(page, undefined, hints)).scheduleK1s[0]?.owner).toBe("spouse");
        expect(mapNativeSpecialForms(page, undefined, hints).scheduleK1s?.[0]?.owner).toBe("spouse");
      }),
      { numRuns: 25 },
    );
  });

  it("imports one K-1 once when only some of its copies carry an owner hint", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.boolean(), { minLength: 2, maxLength: 4 }).filter((hinted) => hinted.includes(true)),
        fc.integer({ min: 1, max: 9_000_000 }),
        fc.boolean(),
        async (hinted, amount, samePdf) => {
          const documents = hinted.map((hasHint, index) => ({
            ...(samePdf ? { documentId: "k1-copies", pageNumber: index + 1 } : {}),
            scheduleK1s: [copy(amount, "Alex Sample", hasHint ? "spouse" : undefined)],
          }));
          const first = await submit(documents);
          expect(first.map((k1) => [k1.owner, k1.ordinaryBusinessCents])).toEqual([["spouse", amount]]);
          const again = await submit([{ scheduleK1s: [copy(amount, "Alex Sample", undefined)] }], { scheduleK1s: first });
          expect(again).toEqual(first);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("keeps two unnamed K-1s when each one states a different owner", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 9_000_000 }), async (amount) => {
        const k1s = await submit([
          { scheduleK1s: [copy(amount, undefined, "primary")] },
          { scheduleK1s: [copy(amount, undefined, "spouse")] },
        ]);
        expect(k1s.map((k1) => k1.owner).sort()).toEqual(["primary", "spouse"]);
      }),
      { numRuns: 10 },
    );
  });

  it("merges K-1s whose entityName differs only by case or whitespace", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("Example Partners LP", " example   partners lp ", "EXAMPLE PARTNERS LP"),
        fc.constantFrom("Example Partners LP", " example   partners lp ", "EXAMPLE PARTNERS LP"),
        fc.integer({ min: 1, max: 9_000_000 }),
        (leftName, rightName, amount) => {
          const base = { form: "1065" as const, owner: "primary" as const, ordinaryBusinessCents: amount };
          const merged = mergeScheduleK1Lists(
            [{ id: "k1-left", entityName: leftName, ...base }],
            [{ id: "k1-right", entityName: rightName, ...base }],
          );
          expect(merged).toHaveLength(1);
        },
      ),
      { numRuns: 30 },
    );
  });
});
