import { describe, expect, it } from "vitest";
import { diffNativePages, pickAgreedNativeRead } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { PAGE_KINDS } from "../../src/ai/native-pdf/native-pdf-schema.js";
import { page } from "../helpers/native-pdf-run.js";
import { runProperty } from "../helpers/property-harness.js";

const bankNoAcct = { payerOrEmployerName: "Synthetic Bank" };

describe("property: row-order invariance in empty-row stripping", () => {
  it("agrees for [r1, r2, r3] and [r2, r1, r3] when wildcard and account-tagged rows match peer", () => {
    const r1 = { ...bankNoAcct, box1Interest: "10.00" };
    const r2 = { ...bankNoAcct, accountLast4: "1111", box1Interest: "10.00" };
    const r3 = { ...bankNoAcct, box1Interest: "0.00" };
    const peer = page({
      form1099Ints: [
        { ...bankNoAcct, accountLast4: "1111", box1Interest: "10.00" },
        { ...bankNoAcct, accountLast4: "2222", box1Interest: "10.00" },
      ],
    });
    expect(diffNativePages(page({ form1099Ints: [r1, r2, r3] }), peer)).toEqual([]);
    expect(diffNativePages(page({ form1099Ints: [r2, r1, r3] }), peer)).toEqual([]);
  });

  it("produces the same diff for both peer orderings in the contested wildcard-match counterexample", () => {
    const s = { ...bankNoAcct, box1Interest: "10.00" };
    const zTagged = { ...bankNoAcct, accountLast4: "2222", box1Interest: "0.00" };
    const zPlain = { ...bankNoAcct, box1Interest: "0.00" };
    const p1 = { ...bankNoAcct, accountLast4: "1111", box1Interest: "10.00" };
    const p0 = { ...bankNoAcct, box1Interest: "10.00" };
    const rowsPage = page({ form1099Ints: [s, zTagged, zPlain] });
    const forward = page({ form1099Ints: [p1, p0] });
    const reversed = page({ form1099Ints: [p0, p1] });
    expect(diffNativePages(rowsPage, forward)).toEqual(diffNativePages(rowsPage, reversed));
  });

  it("is invariant under all permutations of substantive and placeholder rows", () => {
    const permutations = <T>(items: readonly T[]): T[][] => {
      if (items.length <= 1) return [[...items]];
      return items.flatMap((item, idx) => permutations([...items.slice(0, idx), ...items.slice(idx + 1)]).map((rest) => [item, ...rest]));
    };
    runProperty({
      name: "empty-row-stripping-permutation-invariance",
      runs: 25,
      baseSeed: 0x0e00_0009,
      generate: (rng) => ({ amount: `${rng.int(1, 500)}.00`, acctA: String(rng.int(1000, 4999)), acctB: String(rng.int(5000, 9999)) }),
      check: ({ amount, acctA, acctB }) => {
        const rows = [
          { ...bankNoAcct, box1Interest: amount },
          { ...bankNoAcct, accountLast4: acctA, box1Interest: amount },
          { ...bankNoAcct, box1Interest: "0.00" },
        ];
        const peerRows = [
          { ...bankNoAcct, accountLast4: acctA, box1Interest: amount },
          { ...bankNoAcct, accountLast4: acctB, box1Interest: amount },
        ];
        for (const order of permutations(rows)) {
          for (const peerOrder of permutations(peerRows)) {
            expect(diffNativePages(page({ form1099Ints: order }), page({ form1099Ints: peerOrder }))).toEqual([]);
          }
        }
      },
    });
  });
});

const TAX = new Set(["tax_form", "continuation", "summary"]);
const RECORDLESS = new Set(["blank", "instructions", "unsupported", "prior_year_return"]);

describe("property: pickAgreedNativeRead deterministic tie-break", () => {
  it("returns unsupported for instructions vs unsupported in both orders", () => {
    const a = page({ pageKind: "instructions" });
    const b = page({ pageKind: "unsupported" });
    expect(pickAgreedNativeRead(a, b).page.pageKind).toBe("unsupported");
    expect(pickAgreedNativeRead(b, a).page.pageKind).toBe("unsupported");
  });

  it("returns instructions for blank vs instructions in both orders", () => {
    const a = page({ pageKind: "blank" });
    const b = page({ pageKind: "instructions" });
    expect(pickAgreedNativeRead(a, b).page.pageKind).toBe("instructions");
    expect(pickAgreedNativeRead(b, a).page.pageKind).toBe("instructions");
  });

  it("returns the same pageKind for every ordered pair of PAGE_KINDS on agreed empty reads", () => {
    for (const kindA of PAGE_KINDS) {
      for (const kindB of PAGE_KINDS) {
        const a = page({ pageKind: kindA });
        const b = page({ pageKind: kindB });
        const conflict = (RECORDLESS.has(kindA) && TAX.has(kindB)) || (RECORDLESS.has(kindB) && TAX.has(kindA));
        expect(diffNativePages(a, b)).toEqual(conflict ? ["pageKind (tax vs recordless)"] : []);
        expect(pickAgreedNativeRead(b, a).page.pageKind).toBe(pickAgreedNativeRead(a, b).page.pageKind);
      }
    }
  });
});

describe("property: pickAgreedNativeRead A/B symmetry", () => {
  it("returns recordless pageKind regardless of A/B order when one model has a zero-only placeholder row", () => {
    const a = page({ pageKind: "instructions", form1099Ints: [{ ...bankNoAcct, box1Interest: "0.00" }] });
    const b = page({ pageKind: "tax_form" });
    expect(diffNativePages(a, b)).toEqual([]);
    expect(pickAgreedNativeRead(a, b).page.pageKind).toBe("instructions");
    expect(pickAgreedNativeRead(b, a).page.pageKind).toBe("instructions");
  });

  it("produces identical pageKind under swapping A and B across recordless and record page kinds", () => {
    runProperty({
      name: "pick-agreed-native-page-ab-symmetry",
      runs: 40,
      baseSeed: 0xab00_0010,
      generate: (rng) => ({
        recordlessKind: rng.pick(["instructions", "blank", "unsupported"] as const),
        recordKind: rng.pick(["tax_form", "summary"] as const),
        hasPlaceholder: rng.bool(),
        hasSubstantive: rng.bool(),
      }),
      check: ({ recordlessKind, recordKind, hasPlaceholder, hasSubstantive }) => {
        const rowsA = hasSubstantive
          ? [{ ...bankNoAcct, box1Interest: "25.00" }]
          : hasPlaceholder
            ? [{ ...bankNoAcct, box1Interest: "0.00" }]
            : undefined;
        const rowsB = hasSubstantive ? [{ ...bankNoAcct, box1Interest: "25.00" }] : undefined;
        const a = page({ pageKind: recordlessKind, ...(rowsA ? { form1099Ints: rowsA } : {}) });
        const b = page({ pageKind: recordKind, ...(rowsB ? { form1099Ints: rowsB } : {}) });
        const conflict = !rowsA && !rowsB;
        expect(diffNativePages(a, b)).toEqual(conflict ? ["pageKind (tax vs recordless)"] : []);
        expect(pickAgreedNativeRead(a, b).page.pageKind).toBe(pickAgreedNativeRead(b, a).page.pageKind);
      },
    });
  });
});
