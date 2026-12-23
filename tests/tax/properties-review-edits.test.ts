import { describe, expect, it } from "vitest";
import { form8949Box, mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import type { PdfSource, RecordSources } from "../../src/pipeline/ingest.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { addRow, deleteRow, deleteRowSources, type RowGroup, resolveUnreadPage, updateRowField } from "../../src/ui/review/review-edits.js";
import { makeRandomReturn, runProperty, type SeededRng } from "../helpers/property-harness.js";

const GROUPS: RowGroup[] = ["w2s", "form1099Ints", "form1099Divs", "capitalLots"];

function withUnread(input: TaxReturnInputDraft, rng: SeededRng): TaxReturnInputDraft {
  const count = rng.int(1, 4);
  return {
    ...input,
    unreadPages: Array.from({ length: count }, (_, i) => ({ document: i, page: rng.int(1, 9), reason: "schema_validation" as const })),
  };
}

describe("Review row edits", () => {
  it("Property 153: adding a blank row keeps the return valid, ids unique, and totals unchanged", () => {
    runProperty({
      name: "add row",
      runs: 40,
      baseSeed: 0x1530_0001,
      generate: (rng) => ({ input: makeRandomReturn(rng), group: rng.pick(GROUPS) }),
      check: ({ input, group }) => {
        const next = addRow(input, group);
        expect(next[group]).toHaveLength((input[group] ?? []).length + 1);
        expect(TaxReturnInputSchema.safeParse(next).success).toBe(true);
        const ids = (next[group] ?? []).map((row) => row.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(calculateReturn(next).federal.totalIncomeCents).toBe(calculateReturn(input).federal.totalIncomeCents);
        expect(addRow(addRow(input, group), group)[group]?.map((row) => row.id)).toHaveLength(
          new Set(addRow(addRow(input, group), group)[group]?.map((row) => row.id)).size,
        );
      },
    });
  });

  it("Property 154: deleting a row removes exactly that record and leaves every other row intact", () => {
    runProperty({
      name: "delete row",
      runs: 40,
      baseSeed: 0x1540_0001,
      generate: (rng) => {
        const input = makeRandomReturn(rng);
        const group = rng.pick(GROUPS);
        const filled = addRow(addRow(input, group), group);
        return { input: filled, group, index: rng.int(0, (filled[group] ?? []).length - 1) };
      },
      check: ({ input, group, index }) => {
        const before = input[group] ?? [];
        const next = deleteRow(input, group, index);
        expect(next[group]).toEqual(before.filter((_, position) => position !== index));
        for (const other of GROUPS.filter((g) => g !== group)) expect(next[other]).toEqual(input[other]);
        const result = calculateReturn(next);
        if (calculateReturn(input).invariants.length === 0) expect(result.invariants).toEqual([]);
        expect(Number.isSafeInteger(result.federal.agiCents)).toBe(true);
        expect(Number.isSafeInteger(result.federal.totalTaxCents)).toBe(true);
        expect(Number.isSafeInteger(result.state.totalTaxCents)).toBe(true);
      },
    });
  });

  it("Property 155: resolving every unread page clears EXTRACTION_FAILED so the return can leave draft", () => {
    runProperty({
      name: "resolve unread pages",
      runs: 30,
      baseSeed: 0x1550_0001,
      generate: (rng) =>
        withUnread({ ...makeRandomReturn(rng), taxYear: 2025, w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [] }, rng),
      check: (input) => {
        const blocked = filingReadiness(input, calculateReturn(input));
        expect(blocked.reasons.some((reason) => reason.code === "EXTRACTION_FAILED")).toBe(true);
        let next = input;
        for (let i = (input.unreadPages ?? []).length; i > 0; i--) {
          expect(next.unreadPages?.length ?? 0).toBe(i);
          next = resolveUnreadPage(next, 0);
        }
        expect(next.unreadPages).toBeUndefined();
        const cleared = filingReadiness(next, calculateReturn(next));
        expect(cleared.reasons.some((reason) => reason.code === "EXTRACTION_FAILED")).toBe(false);
      },
    });
  });

  it("Property 156: manually added capital lots set to long-term noncovered route to Form 8949 Part II Box E", () => {
    runProperty({
      name: "manual long-term noncovered capital lot",
      runs: 40,
      baseSeed: 0x1560_0001,
      generate: (rng) => ({
        input: { ...makeRandomReturn(rng), roundingMode: "cents" as const },
        proceedsCents: rng.int(100_00, 50_000_00),
        costBasisCents: rng.int(50_00, 40_000_00),
      }),
      check: ({ input, proceedsCents, costBasisCents }) => {
        const before = calculateReturn(input);
        const index = (input.capitalLots ?? []).length;
        let next = addRow(input, "capitalLots");
        next = updateRowField(next, "capitalLots", index, "term", "long");
        next = updateRowField(next, "capitalLots", index, "covered", false);
        next = updateRowField(next, "capitalLots", index, "proceedsCents", proceedsCents);
        next = updateRowField(next, "capitalLots", index, "costBasisCents", costBasisCents);

        const parsed = TaxReturnInputSchema.parse(next);
        const addedLot = parsed.capitalLots[index]!;
        expect(form8949Box(addedLot)).toBe("E");
        const after = calculateReturn(parsed);
        const mapped = mapForm8949Sheets(parsed, after);
        expect(mapped.sheets.some((sheet) => sheet.part2?.box === "E")).toBe(true);
        expect(after.federal.scheduleD.netShortTermGainLossCents).toBe(before.federal.scheduleD.netShortTermGainLossCents);
        expect(after.federal.scheduleD.netLongTermGainLossCents).toBe(
          before.federal.scheduleD.netLongTermGainLossCents + (proceedsCents - costBasisCents),
        );
      },
    });
  });

  it("Property 157: editing row labels and capital lot source updates TaxInput cleanly", () => {
    runProperty({
      name: "edit row labels and lot source",
      runs: 40,
      baseSeed: 0x1570_0001,
      generate: (rng) => ({
        input: makeRandomReturn(rng),
        employer: `Employer ${rng.int(100, 999)}`,
        intPayer: `Bank ${rng.int(100, 999)}`,
        divPayer: `Fund ${rng.int(100, 999)}`,
        description: `${rng.int(1, 50)} shares`,
        broker: `Broker ${rng.int(100, 999)}`,
        source: rng.pick(["1099-b", "crypto"] as const),
      }),
      check: ({ input, employer, intPayer, divPayer, description, broker, source }) => {
        let next = addRow(addRow(addRow(addRow(input, "w2s"), "form1099Ints"), "form1099Divs"), "capitalLots");
        const w2Idx = (next.w2s?.length ?? 1) - 1;
        const intIdx = (next.form1099Ints?.length ?? 1) - 1;
        const divIdx = (next.form1099Divs?.length ?? 1) - 1;
        const lotIdx = (next.capitalLots?.length ?? 1) - 1;

        next = updateRowField(next, "w2s", w2Idx, "employer", employer);
        next = updateRowField(next, "form1099Ints", intIdx, "payer", intPayer);
        next = updateRowField(next, "form1099Divs", divIdx, "payer", divPayer);
        next = updateRowField(next, "capitalLots", lotIdx, "description", description);
        next = updateRowField(next, "capitalLots", lotIdx, "broker", broker);
        next = updateRowField(next, "capitalLots", lotIdx, "source", source);

        const parsed = TaxReturnInputSchema.parse(next);
        expect(parsed.w2s[w2Idx]!.employer).toBe(employer);
        expect(parsed.form1099Ints[intIdx]!.payer).toBe(intPayer);
        expect(parsed.form1099Divs[divIdx]!.payer).toBe(divPayer);
        expect(parsed.capitalLots[lotIdx]!.description).toBe(description);
        expect(parsed.capitalLots[lotIdx]!.broker).toBe(broker);
        expect(parsed.capitalLots[lotIdx]!.source).toBe(source);
        if (source === "crypto") {
          expect(form8949Box(parsed.capitalLots[lotIdx]!)).toBe("G");
        }
      },
    });
  });

  it("Property 158: deleting a row preserves exact PDF source links for all remaining rows", () => {
    runProperty({
      name: "delete row preserves pdf sources",
      runs: 50,
      baseSeed: 0x1580_0001,
      generate: (rng) => {
        let input = makeRandomReturn(rng);
        const group = rng.pick(GROUPS);
        input = addRow(addRow(addRow(input, group), group), group);
        const rows = input[group] ?? [];
        const sources: RecordSources = { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} };
        for (const g of GROUPS) {
          for (let i = 0; i < (input[g] ?? []).length; i++) {
            if (rng.bool(0.75)) {
              sources[g][i] = { uploadIndex: rng.int(0, 3), physicalPage: rng.int(1, 20) };
            }
          }
        }
        return { input, group, sources, deleteIndex: rng.int(0, rows.length - 1) };
      },
      check: ({ input, group, sources, deleteIndex }) => {
        const taggedBefore = (input[group] ?? []).map((row, i) => ({ id: row.id, source: sources[group][i] as PdfSource | undefined }));
        const nextInput = deleteRow(input, group, deleteIndex);
        const nextSources = deleteRowSources(sources, group, deleteIndex);

        const expected = taggedBefore.filter((_, i) => i !== deleteIndex);
        const actual = (nextInput[group] ?? []).map((row, i) => ({ id: row.id, source: nextSources[group][i] }));
        expect(actual).toEqual(expected);
        for (const other of GROUPS.filter((g) => g !== group)) {
          expect(nextSources[other]).toEqual(sources[other]);
        }
      },
    });
  });
});
