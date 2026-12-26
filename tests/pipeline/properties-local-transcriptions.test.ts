import { expect, it } from "vitest";
import {
  FILED_CARRYOVER_KINDS,
  type FiledReturnWire,
  type FiledReturnWireCarryover,
  type FiledReturnWireLine,
  parseFiledReturnJudge,
  parseFiledReturnWire,
} from "../../src/ai/filed-return-schema.js";
import {
  type ExtractedPagePayload,
  lockPassingLots,
  parseNativeTranscription,
  pureBrokerDetail,
  toEngineRecords,
} from "../../src/ai/index.js";
import { partitionAgreedRows } from "../../src/ai/native-pdf/native-pdf-diff.js";
import {
  agreedOnly,
  type Partitions,
  reattachAgreedRows,
  reviewLegibility,
  survivorLoss,
} from "../../src/ai/native-pdf/native-pdf-guards.js";
import { parseNativePatch } from "../../src/ai/native-pdf/native-pdf-patch.js";
import { bank, page } from "../helpers/native-pdf-run.js";
import { runProperty } from "../helpers/property-harness.js";

it("preserves missing amounts in a local filed-return transcription", () => {
  const evidence = { page: 1, printedLabel: "Total tax", legibility: "clear" as const };
  const line: FiledReturnWireLine = { ...evidence, form: "Form 1040", line: "24" };
  const carry: FiledReturnWireCarryover = { ...evidence, kind: FILED_CARRYOVER_KINDS[0] };
  const wire: FiledReturnWire = { lines: [line], carryovers: [carry], needs_escalation: false };
  expect(parseFiledReturnWire(JSON.stringify(wire))).toEqual(wire);
  expect(parseFiledReturnJudge(JSON.stringify({ readings: [{ key: "24", legibility: "illegible" }] })).readings[0]).not.toHaveProperty(
    "printedAmount",
  );
  const payload: ExtractedPagePayload = { kind: "1099_int", records: [] };
  expect(toEngineRecords(payload)).toEqual(payload);
});

it("keeps agreed interest and flags missing records for local review", () => {
  runProperty({
    name: "preserve printed interest",
    runs: 30,
    baseSeed: 741,
    generate: (rng) => rng.int(1, 9000),
    check: (amount) => {
      const a = page({ form1099Ints: [{ ...bank, box1Interest: String(amount) }] });
      const parts: Partitions = { form1099Ints: partitionAgreedRows("form1099Ints", a, a) };
      const kept = agreedOnly(a, parts);
      expect(kept.form1099Ints?.[0]?.box1InterestCents).toBe(amount * 100);
      expect(survivorLoss(page({}), a)).toBe(true);
      expect(reattachAgreedRows({}, parts)?.form1099Ints).toEqual(a.form1099Ints);
      expect(reviewLegibility(a, a, kept).legibility).toBe("degraded");
    },
  });
});

it("retains verified lot values and rejects unrelated patch fields", () => {
  const detail = page({
    capitalLots: [{ term: "short", source: "1099-b", description: "Example", proceeds: "100", basis: "80", gainLoss: "20" }],
  });
  expect(pureBrokerDetail(detail)).toBe(true);
  expect(lockPassingLots(detail, detail)).toEqual(detail);
  expect(() => parseNativePatch('{"w2s":[]}', ["capitalLots"])).toThrow();
  expect(() => parseNativeTranscription('{"pageKind":"unknown"}')).toThrow();
});
