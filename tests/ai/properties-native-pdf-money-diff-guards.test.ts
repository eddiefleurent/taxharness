import { describe, expect, it } from "vitest";
import { crossfootSales, partialAmountsOverlap, printedInterval } from "../../src/ai/native-pdf/native-pdf-crossfoot.js";
import { diffNativePages, partitionAgreedRows, pickAgreedNativeRead } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { lostDisputedRecords, survivorLoss } from "../../src/ai/native-pdf/native-pdf-guards.js";
import { contradictsZero, moneySignature } from "../../src/ai/native-pdf/native-pdf-money.js";
import { promoteRecordPageKind } from "../../src/ai/native-pdf/native-pdf-page-kind.js";
import { page } from "../helpers/native-pdf-run.js";
import { runProperty } from "../helpers/property-harness.js";

describe("pickAgreedNativeRead uncertainty symmetry", () => {
  it("preserves and symmetrically merges uncertainFields across A/B swaps", () => {
    runProperty({
      name: "pick-agreed-uncertain-fields-union-symmetry",
      runs: 25,
      baseSeed: 0xa101_0001,
      generate: (rng) => ({
        leftFields: rng.bool(0.5) ? [] : ["form1099Ints[0].box1Interest"],
        rightFields: rng.bool(0.5) ? [] : ["w2s[0].box2FedWithheld", "form1099Ints[0].box1Interest"],
      }),
      check: ({ leftFields, rightFields }) => {
        const base = page({ form1099Ints: [{ payerOrEmployerName: "Bank", box1Interest: "100.00" }] });
        const a = leftFields.length > 0 ? { ...base, uncertainFields: leftFields } : { ...base };
        const b = rightFields.length > 0 ? { ...base, uncertainFields: rightFields } : { ...base };
        const expected = [...new Set([...leftFields, ...rightFields])].sort();
        const ab = pickAgreedNativeRead(a, b).page.uncertainFields ?? [];
        const ba = pickAgreedNativeRead(b, a).page.uncertainFields ?? [];
        expect(ab).toEqual(expected);
        expect(ba).toEqual(expected);
      },
    });
  });

  it("treats empty uncertainFields array identically to undefined", () => {
    const base = page({ form1099Ints: [{ payerOrEmployerName: "Bank", box1Interest: "100.00" }] });
    expect(pickAgreedNativeRead({ ...base, uncertainFields: [] }, base).page.uncertainFields).toBeUndefined();
    expect(pickAgreedNativeRead(base, { ...base, uncertainFields: [] }).page.uncertainFields).toBeUndefined();
  });
});

describe("native PDF money signature and zero contradiction properties", () => {
  it("detects box12 zero contradictions only for matching codes", () => {
    expect(contradictsZero({ box12: [{ code: "D", amountCents: 0 }] }, { box12: [{ code: "D", amountCents: 500 }] })).toBe(true);
    expect(contradictsZero({ box12: [{ code: "D", amountCents: 0 }] }, { box12: [{ code: "W", amountCents: 500 }] })).toBe(false);
  });

  it("distinguishes explicit zero from omitted for required zero-sensitive money fields", () => {
    const keys = [
      "box9PrivateActivityBondInterestCents",
      "box10DependentCareCents",
      "box7SocialSecurityTipsCents",
      "totalTaxCents",
      "adjustedGrossIncomeCents",
      "box4FmvOnDateOfDeathCents",
    ] as const;
    for (const key of keys) {
      expect(moneySignature({ [key]: 0 })).not.toBe(moneySignature({}));
    }
  });
});

describe("native PDF crossfoot interval and overlap properties", () => {
  it("clamps rounded non-negative wash sale intervals at zero", () => {
    expect(printedInterval(0, true, true)).toEqual([0, 49]);
    expect(
      crossfootSales({ proceedsCents: 10_000, basisCents: 10_000, washSaleCents: 0, wholeDollar: true }, [
        { proceedsCents: 10_000, basisCents: 10_000, washSaleCents: -49 },
      ]).issues,
    ).toEqual(["washSale"]);
  });

  it("rejects partial amount overlap when only washSaleCents is shared", () => {
    expect(partialAmountsOverlap({ proceedsCents: 10_000, washSaleCents: 500 }, { basisCents: 9_000, washSaleCents: 500 })).toBe(false);
    expect(partialAmountsOverlap({ proceedsCents: 10_000, washSaleCents: 500 }, { proceedsCents: 10_000, washSaleCents: 500 })).toBe(true);
  });
});

describe("native PDF diff, guards, and page-kind promotion properties", () => {
  it("disputes taxYear mismatch with records, illegible reads, and corrected/voided/summary identity flips", () => {
    const intRow = { payerOrEmployerName: "Bank", box1Interest: "25.00" };
    expect(diffNativePages(page({ taxYear: 2024, form1099Ints: [intRow] }), page({ taxYear: 2025, form1099Ints: [intRow] }))).toContain(
      "taxYear",
    );
    expect(diffNativePages(page({ legibility: "clear" }), page({ legibility: "illegible" }))).toContain("legibility");
    expect(
      diffNativePages(page({ form1099Ints: [intRow] }), page({ form1099Ints: [{ ...intRow, corrected: true }] })).length,
    ).toBeGreaterThan(0);
    expect(diffNativePages(page({ form1099Ints: [intRow] }), page({ form1099Ints: [{ ...intRow, voided: true }] })).length).toBeGreaterThan(
      0,
    );
    expect(
      diffNativePages(page({ form1099Ints: [intRow] }), page({ form1099Ints: [{ ...intRow, isSummary: true }] })).length,
    ).toBeGreaterThan(0);
  });

  it("detects lost non-summary one-sided 1099s and survivor rows flipped to voided", () => {
    const normalRow = { payerOrEmployerName: "Bank", box1Interest: "25.00" };
    const summaryRow = { ...normalRow, isSummary: true };
    const nonSummaryPart = { form1099Ints: partitionAgreedRows("form1099Ints", page({ form1099Ints: [normalRow] }), page({})) };
    const summaryPart = { form1099Ints: partitionAgreedRows("form1099Ints", page({ form1099Ints: [summaryRow] }), page({})) };
    expect(lostDisputedRecords(page({}), nonSummaryPart, [])).toBe(true);
    expect(lostDisputedRecords(page({}), summaryPart, [])).toBe(false);

    const survivor = page({ form1099Ints: [normalRow] });
    const voidedJudged = page({ form1099Ints: [{ ...normalRow, voided: true }] });
    expect(survivorLoss(voidedJudged, survivor)).toBe(true);
  });

  it("promotes blank pages containing priorYearForm1040 data to prior_year_return", () => {
    const promoted = promoteRecordPageKind(page({ pageKind: "blank", taxYear: 2024, priorYearForm1040: { adjustedGrossIncome: "50000" } }));
    expect(promoted.pageKind).toBe("prior_year_return");
  });
});
