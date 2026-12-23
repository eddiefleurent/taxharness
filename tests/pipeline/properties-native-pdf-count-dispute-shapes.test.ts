import { describe, expect, it } from "vitest";
import { parseNativeTranscription } from "../../src/ai/native-pdf/native-pdf.js";
import { anonymizeDisputeKeys, diffNativePages } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { COUNT_DISPUTE_SHAPES, sanitizeDisputeKeys } from "../../src/ai/native-pdf/native-pdf-dispute-shape.js";
import { runProperty } from "../helpers/property-harness.js";

const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };
const page = (wire: object, extra: object = {}) => parseNativeTranscription(JSON.stringify({ ...envelope, ...extra, ...wire })).page;
const dollars = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
const summary = (cents: number, i: number) => ({
  term: "long",
  covered: true,
  form8949Box: "D",
  label: `Row ${i}`,
  proceeds: dollars(cents),
  basis: dollars(cents),
});
const zeroSummary = { term: "short", covered: true, form8949Box: "A", gainLoss: "0.00" };

describe("uncontested all-zero placeholder rows", () => {
  it("never open a count dispute on 1099-B summaries, however many aligned rows exist", () => {
    runProperty({
      name: "zero 1099-B summary stripped",
      runs: 40,
      baseSeed: 0x7a10,
      generate: (rng) => ({ cents: Array.from({ length: rng.int(1, 12) }, () => rng.int(1, 9_999_999)) }),
      check: ({ cents }) => {
        const rows = cents.map(summary);
        const base = page({ form1099BSummaries: rows });
        const padded = page({ form1099BSummaries: [...rows, zeroSummary] });
        expect(diffNativePages(base, padded)).toEqual([]);
        expect(diffNativePages(padded, base)).toEqual([]);
      },
    });
  });

  it("keeps an all-zero summary hiding behind non-zero lots in the same category", () => {
    const longLot = {
      source: "1099-b",
      term: "long",
      covered: true,
      description: "Synthetic lot",
      proceeds: "500.00",
      basis: "400.00",
      gainLoss: "100.00",
    };
    const boxA = { term: "short", covered: true, form8949Box: "A", proceeds: "1000.00", basis: "800.00" };
    const zeroBoxD = { term: "long", covered: true, form8949Box: "D", proceeds: "0.00", basis: "0.00" };
    const withLot = page({ form1099BSummaries: [boxA, zeroBoxD], capitalLots: [longLot] });
    const withoutZero = page({ form1099BSummaries: [boxA], capitalLots: [longLot] });
    expect(diffNativePages(withLot, withoutZero)).toContain("form1099BSummaries (record count)");
    expect(diffNativePages(withoutZero, withLot)).toContain("form1099BSummaries (record count)");
    const fromOtherCandidate = page({ form1099BSummaries: [boxA], capitalLots: [longLot] });
    const contestedPeer = page({ form1099BSummaries: [boxA, zeroBoxD] });
    expect(diffNativePages(contestedPeer, fromOtherCandidate)).toContain("form1099BSummaries (record count)");
    expect(diffNativePages(page({ form1099BSummaries: [boxA, zeroBoxD] }), page({ form1099BSummaries: [boxA] }))).toEqual([]);
    const shortLot = { ...longLot, term: "short", covered: true };
    expect(
      diffNativePages(
        page({ form1099BSummaries: [boxA, zeroBoxD], capitalLots: [shortLot] }),
        page({ form1099BSummaries: [boxA], capitalLots: [shortLot] }),
      ),
    ).toEqual([]);
    const zeroLot = { ...longLot, proceeds: "0.00", basis: "0.00", gainLoss: "0.00" };
    expect(
      diffNativePages(
        page({ form1099BSummaries: [boxA, zeroBoxD], capitalLots: [zeroLot] }),
        page({ form1099BSummaries: [boxA], capitalLots: [zeroLot] }),
      ),
    ).toEqual([]);
    const voidedLot = { ...longLot, voided: true };
    expect(
      diffNativePages(
        page({ form1099BSummaries: [boxA, zeroBoxD], capitalLots: [voidedLot] }),
        page({ form1099BSummaries: [boxA], capitalLots: [voidedLot] }),
      ),
    ).toEqual([]);
  });

  it("also strips zero 1099-INT and 1099-DIV placeholders", () => {
    const ints = [{ payerOrEmployerName: "Synthetic Bank", box1Interest: "10.00" }];
    const divs = [{ payerOrEmployerName: "Synthetic Fund", box1aOrdinaryDividends: "10.00" }];
    expect(
      diffNativePages(page({ form1099Ints: ints }), page({ form1099Ints: [...ints, { isSummary: true, box4FedWithheld: "0.00" }] })),
    ).toEqual([]);
    expect(diffNativePages(page({ form1099Divs: divs }), page({ form1099Divs: [...divs, { box1bQualifiedDividends: "0.00" }] }))).toEqual(
      [],
    );
  });

  it("keeps the row when an explicit zero contradicts a peer no other row accounts for", () => {
    const left = page({ form1099BSummaries: [summary(5_000, 1)] });
    const right = page({ form1099BSummaries: [summary(5_000, 1), { ...summary(5_000, 2), proceeds: "0.00" }] });
    expect(diffNativePages(left, right)).not.toEqual([]);
    const contested = page({ form1099BSummaries: [{ term: "long", covered: true, form8949Box: "D", proceeds: "0.00" }] });
    const nonZero = page({ form1099BSummaries: [summary(7_000, 1)] });
    expect(diffNativePages(contested, nonZero)).not.toEqual([]);
  });

  it("keeps voided, corrected and state-bearing zero rows as count disputes", () => {
    const rows = [summary(1_000, 1), summary(2_000, 2)];
    const base = page({ form1099BSummaries: rows });
    for (const flag of [{ voided: true }, { corrected: true }]) {
      const padded = page({ form1099BSummaries: [...rows, { ...zeroSummary, ...flag }] });
      expect(diffNativePages(base, padded)).toContain("form1099BSummaries (record count)");
    }
    const ints = [{ payerOrEmployerName: "Synthetic Bank", box1Interest: "10.00" }];
    const withState = { box4FedWithheld: "0.00", states: [{ state: "CA", stateIncome: "1.00" }] };
    expect(diffNativePages(page({ form1099Ints: ints }), page({ form1099Ints: [...ints, withState] }))).toContain(
      "form1099Ints (record count)",
    );
  });

  it("keeps a non-zero extra row as a count dispute", () => {
    const rows = [summary(1_000, 1)];
    expect(diffNativePages(page({ form1099BSummaries: rows }), page({ form1099BSummaries: [...rows, summary(3_000, 2)] }))).toContain(
      "form1099BSummaries (record count)",
    );
  });
});

describe("anonymized count-dispute shapes", () => {
  const ints = [{ payerOrEmployerName: "Synthetic Bank Alpha", accountLast4: "9876", box1Interest: "10.00" }];
  const shapes = (a: ReturnType<typeof page>, b: ReturnType<typeof page>) => {
    const keys = anonymizeDisputeKeys(diffNativePages(a, b), a, b);
    return keys.filter((key) => key.includes("count_"));
  };

  it("names each extra-row shape from a static allowlist", () => {
    const base = page({ form1099Ints: ints });
    const extra = (row: object, kind = "tax_form") => page({ form1099Ints: [...ints, row] }, { pageKind: kind });
    expect(shapes(base, extra({ box1Interest: "5.00", isSummary: true }))).toEqual(["form1099Ints.count_flagged_summary_extra"]);
    expect(shapes(base, extra({ box1Interest: "5.00" }, "continuation"))).toEqual(["form1099Ints.count_continuation_extra"]);
    expect(shapes(base, extra({ box1Interest: "5.00" }))).toEqual(["form1099Ints.count_distinct_nonzero_extra"]);
    expect(shapes(extra({ box1Interest: "5.00", isSummary: true }), base)).toEqual(["form1099Ints.count_flagged_summary_extra"]);
    const sums = [summary(100, 1)];
    const totalRow = { ...summary(900, 2), label: "Page Total" };
    expect(shapes(page({ form1099BSummaries: sums }), page({ form1099BSummaries: [...sums, totalRow] }))).toEqual([
      "form1099BSummaries.count_total_label_extra",
    ]);
    const voidedZero = { ...zeroSummary, voided: true };
    expect(shapes(page({ form1099BSummaries: sums }), page({ form1099BSummaries: [...sums, voidedZero] }))).toEqual([
      "form1099BSummaries.count_distinct_nonzero_extra",
    ]);
  });

  it("reports an all-zero extra row only when its explicit zero contradicts an unaccounted peer", () => {
    const contradicting = { term: "long", covered: true, form8949Box: "D", proceeds: "0.00" };
    const left = page({ form1099BSummaries: [summary(5_000, 1), contradicting] });
    const right = page({ form1099BSummaries: [summary(7_000, 1)] });
    expect(shapes(left, right)).toContain("form1099BSummaries.count_all_zero_extra");
    expect(
      shapes(page({ form1099BSummaries: [summary(5_000, 1)] }), page({ form1099BSummaries: [summary(5_000, 1), zeroSummary] })),
    ).toEqual([]);
  });

  it("never leaks raw strings, amounts, names or filenames into dispute keys", () => {
    runProperty({
      name: "dispute keys stay inside the allowlist",
      runs: 40,
      baseSeed: 0x7a11,
      generate: (rng) => ({ cents: rng.int(1, 9_999_999), name: `Leak${rng.int(1000, 9999)}Corp` }),
      check: ({ cents, name }) => {
        const a = page({ form1099Ints: ints });
        const b = page({
          form1099Ints: [...ints, { payerOrEmployerName: name, accountLast4: "1234", box1Interest: dollars(cents), isSummary: true }],
        });
        const keys = anonymizeDisputeKeys(diffNativePages(a, b), a, b);
        expect(keys).toEqual(sanitizeDisputeKeys(keys));
        const joined = keys.join("|");
        expect(joined).not.toContain(name);
        expect(joined).not.toContain(String(cents));
        expect(joined).not.toContain("1234");
        expect(joined).not.toContain("Synthetic");
        for (const key of keys.filter((k) => k.includes("count_"))) {
          expect(COUNT_DISPUTE_SHAPES.some((shape) => key.endsWith(`.${shape}`))).toBe(true);
        }
      },
    });
  });

  it("drops any key outside the static allowlist", () => {
    const ok = ["form1099Ints.count", "form1099Divs.count_continuation_extra", "candidate_parse_failure", "other"];
    expect(sanitizeDisputeKeys([...ok, "form1099Ints.count_Alice_extra", "Jane Doe", "form1099Ints.12345.67", "report.pdf"])).toEqual(ok);
    expect(sanitizeDisputeKeys(["JaneDoe.count"])).toEqual([]);
    expect(sanitizeDisputeKeys(["priorYearForm1040.count"])).toEqual(["priorYearForm1040.count"]);
  });
});
