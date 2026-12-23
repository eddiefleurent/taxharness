import { describe, expect, it } from "vitest";
import { dedupeExtractedRecords } from "../../src/pipeline/ingest.js";
import { type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema, type W2, W2Schema } from "../../src/tax/core/schemas.js";
import { calculateReturn, sumSafeCents } from "../../src/tax/engine.js";
import { hex8, runProperty } from "../helpers/tax-property-harness.js";

describe("Ingestion Counterexample Property Tests (CE-12)", () => {
  it("CE-12: dedup drops exact re-extractions (fresh ids, case, whitespace) and keeps distinct records", () => {
    runProperty({
      name: "CE-12 ingest dedup",
      runs: 200,
      baseSeed: 0xce12_0001,
      generate: (rng) => {
        const w2s: W2[] = Array.from({ length: rng.int(0, 4) }, (_, i) =>
          W2Schema.parse({
            id: `w${i}`,
            owner: rng.pick(["primary", "spouse"] as const),
            employer: `<NAME_${hex8(rng)}> Corp ${i % 2}`,
            box1WagesCents: 1_000_000 * (i + 1) + rng.int(0, 999_999),
            box2FedWithheldCents: rng.int(0, 500_000),
            box5MedicareWagesCents: rng.bool(0.3) ? undefined : rng.int(0, 20_000_000),
            box6MedicareWithheldCents: rng.int(0, 300_000),
            box17StateWithheldCents: rng.int(0, 400_000),
          }),
        );
        const ints: Form1099Int[] = Array.from({ length: rng.int(0, 4) }, (_, i) =>
          Form1099IntSchema.parse({
            id: `i${i}`,
            payer: `Bank <NAME_${hex8(rng)}>`,
            box1InterestCents: 10_000 * (i + 1) + rng.int(0, 9_999),
            box3UsTreasuryInterestCents: rng.int(0, 5_000),
          }),
        );
        const divs: Form1099Div[] = Array.from({ length: rng.int(0, 4) }, (_, i) =>
          Form1099DivSchema.parse({
            id: `d${i}`,
            payer: `Broker ${i % 2}`,
            box1aOrdinaryDividendsCents: 10_000 * (i + 1) + rng.int(0, 9_999),
            box1bQualifiedDividendsCents: rng.int(0, 9_999),
          }),
        );
        const copy = <T extends { id: string }>(r: T, field: keyof T): T => ({
          ...r,
          id: `${r.id}-copy-${hex8(rng)}`,
          [field]: `  ${String(r[field]).toUpperCase()}  `,
        });
        const dupW2 = w2s.flatMap((w) => (rng.bool(0.6) ? [copy(w, "employer"), w] : [w]));
        const dupInt = ints.flatMap((f) => (rng.bool(0.6) ? [f, copy(f, "payer")] : [f]));
        const dupDiv = divs.flatMap((f) => (rng.bool(0.6) ? [f, copy(f, "payer"), copy(f, "payer")] : [f]));
        const near = w2s.length > 0 ? [{ ...w2s[0]!, id: "near", box2FedWithheldCents: w2s[0]!.box2FedWithheldCents + 1 }] : [];
        return { w2s, ints, divs, dupW2: [...dupW2, ...near], dupInt, dupDiv, near: near.length };
      },
      check: ({ w2s, ints, divs, dupW2, dupInt, dupDiv, near }) => {
        const out = dedupeExtractedRecords({ w2s: dupW2, form1099Ints: dupInt, form1099Divs: dupDiv });
        expect(out.w2s.length).toBe(w2s.length + near);
        expect(out.form1099Ints.length).toBe(ints.length);
        expect(out.form1099Divs.length).toBe(divs.length);
        expect(out.duplicatesDropped).toBe(
          dupW2.length + dupInt.length + dupDiv.length - out.w2s.length - out.form1099Ints.length - out.form1099Divs.length,
        );
        const again = dedupeExtractedRecords(out);
        expect(again.duplicatesDropped).toBe(0);
        const deduped = calculateReturn({
          taxYear: 2025,
          w2s: out.w2s.filter((w) => w.id !== "near"),
          form1099Ints: out.form1099Ints,
          form1099Divs: out.form1099Divs,
        });
        const original = calculateReturn({ taxYear: 2025, w2s, form1099Ints: ints, form1099Divs: divs });
        expect(deduped.federal).toEqual(original.federal);
        expect(deduped.state).toEqual(original.state);
      },
    });
  });

  it("CE-C1: distinct tokenized payer suffixes survive dedup and conserve the source total", () => {
    runProperty({
      name: "CE-C1 distinct payer suffixes",
      runs: 200,
      baseSeed: 0xcec1_0001,
      generate: (rng) => {
        const count = rng.int(2, 6);
        const suffixes: string[] = [];
        const seen = new Set<string>();
        while (suffixes.length < count) {
          const suffix = hex8(rng);
          if (seen.has(suffix)) continue;
          seen.add(suffix);
          suffixes.push(suffix);
        }
        const amount = rng.int(1, 900_000);
        const prefix = rng.pick(["", "Bank ", "Acme "]);
        const tokenKind = rng.pick(["NAME", "ADDRESS"] as const);
        const party = (suffix: string) => `${prefix}<${tokenKind}_${suffix}>`;
        const w2s = suffixes.map((suffix, i) =>
          W2Schema.parse({
            id: `w${i}`,
            owner: "primary",
            employer: party(suffix),
            box1WagesCents: amount,
            box2FedWithheldCents: 0,
            box3SsWagesCents: amount,
            box17StateWithheldCents: 0,
          }),
        );
        const ints = suffixes.map((suffix, i) => Form1099IntSchema.parse({ id: `i${i}`, payer: party(suffix), box1InterestCents: amount }));
        const divs = suffixes.map((suffix, i) =>
          Form1099DivSchema.parse({ id: `d${i}`, payer: party(suffix), box1aOrdinaryDividendsCents: amount }),
        );
        const duplicate = <T extends { id: string }>(record: T): T => ({ ...record, id: `${record.id}-dup` });
        return {
          count,
          amount,
          w2s,
          ints,
          divs,
          copies: { w2s: w2s.map(duplicate), ints: ints.map(duplicate), divs: divs.map(duplicate) },
        };
      },
      check: ({ count, amount, w2s, ints, divs, copies }) => {
        const out = dedupeExtractedRecords({
          w2s: [...copies.w2s, ...w2s],
          form1099Ints: [...copies.ints, ...ints],
          form1099Divs: [...copies.divs, ...divs],
        });
        expect(out.w2s).toHaveLength(count);
        expect(out.form1099Ints).toHaveLength(count);
        expect(out.form1099Divs).toHaveLength(count);
        expect(out.duplicatesDropped).toBe(count * 3);
        expect(new Set(out.w2s.map((record) => record.employer)).size).toBe(count);
        expect(new Set(out.form1099Ints.map((record) => record.payer)).size).toBe(count);
        expect(new Set(out.form1099Divs.map((record) => record.payer)).size).toBe(count);
        expect(sumSafeCents(out.w2s.map((record) => record.box1WagesCents))).toBe(amount * count);
        expect(sumSafeCents(out.form1099Ints.map((record) => record.box1InterestCents))).toBe(amount * count);
        expect(sumSafeCents(out.form1099Divs.map((record) => record.box1aOrdinaryDividendsCents))).toBe(amount * count);
        expect(dedupeExtractedRecords(out).duplicatesDropped).toBe(0);
      },
    });
  });
});
