import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { reconcileSubmittedPages } from "../../src/mcp/submit/crossfoot.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import type { StructuredImportSink } from "../../src/pipeline/structured-import.js";
import {
  type CapitalLot,
  CapitalLotSchema,
  type Form1099Int,
  Form1099IntSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../../src/tax/core/schemas.js";

function draftOf(overrides: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "NC", ...overrides });
}

function interest(id: string, cents: number, account?: string, corrected = false, extra: object = {}): Form1099Int {
  return Form1099IntSchema.parse({
    id,
    payer: "Ally Bank",
    box1InterestCents: cents,
    ...(account ? { accountLast4: account } : {}),
    ...(corrected ? { corrected } : {}),
    ...extra,
  });
}

function mergeBatch(existing: Partial<TaxReturnInputDraft>, incoming: Partial<TaxReturnInputDraft>) {
  return mergeDraftBatch({ taxInput: draftOf(existing), audit: [], importWarnings: [], totalCostUsd: 0 }, { taxInput: draftOf(incoming) });
}

function mergeInterest(existing: Form1099Int[], incoming: Form1099Int[]) {
  const out = mergeBatch({ form1099Ints: existing }, { form1099Ints: incoming });
  return { ids: (out.taxInput.form1099Ints ?? []).map((row) => row.id).sort(), warnings: out.importWarnings };
}

function structuredInterestIds(existing: Form1099Int[], incoming: Form1099Int): string[] {
  const sink: StructuredImportSink = {
    capitalLots: [],
    structured1099Ints: [incoming],
    structured1099Divs: [],
    txfRecordCounts: new Map(),
    duplicatesDropped: 0,
    importWarnings: [],
    tabularIncomeIdentities: new WeakMap(),
    sources: new WeakMap(),
    sourceFormats: new WeakMap(),
    carryforwardTaxInput: {},
  };
  const options = { taxYear: 2025, filingStatus: "mfj", state: "NC" } as const;
  const { merged } = mergeStructuredIngest(draftOf({ form1099Ints: existing }), sink, [], options);
  return TaxReturnInputSchema.parse(merged)
    .form1099Ints.map((row) => row.id)
    .sort();
}

function submittedLot(accountLast4: string): CapitalLot {
  const page = {
    pageKind: "tax_form",
    taxYear: 2025,
    legibility: "clear",
    capitalLots: [
      {
        payerOrEmployerName: "Schwab",
        accountLast4,
        source: "1099-b",
        description: "5 sh VTI",
        dateAcquired: "2023-01-10",
        dateSold: "2025-04-01",
        term: "long",
        covered: true,
        reportedOn1099B: true,
        proceedsCents: 120_000,
        basisCents: 100_000,
        washSaleCents: 0,
      },
    ],
    form1099BSummaries: [],
  };
  const state = { pathDigest: null, extracted: [], counts: {}, findings: [], page, pageNumber: 1 };
  const lots: CapitalLot[] = [];
  reconcileSubmittedPages([state as never], lots, 2025, [], new WeakMap());
  const [lot] = lots;
  if (lot === undefined) throw new Error("expected one submitted lot");
  return lot;
}

describe("same-amount corrections across statements", () => {
  it("replaces only the corrected account when any number of accounts report equal interest", async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1000, max: 9999 }), { minLength: 2, maxLength: 6 }),
        fc.integer({ min: 1, max: 10_000_000 }),
        fc.nat(),
        (accounts, cents, pick) => {
          const target = pick % accounts.length;
          const originals = accounts.map((account) => interest(`o-${account}`, cents, String(account)));
          const correction = interest("fixed", cents, String(accounts[target]), true);
          const expected = [...accounts.filter((_, index) => index !== target).map((account) => `o-${account}`), "fixed"].sort();
          expect(mergeInterest(originals, [correction]).ids).toEqual(expected);
          expect(structuredInterestIds(originals, correction)).toEqual(expected);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("keeps an original whose account, recipient or owner conflicts with the correction", () => {
    const conflicts: [Form1099Int, Form1099Int][] = [
      [interest("o", 50_000, "4321"), interest("c", 50_000, "9999", true)],
      [interest("o", 50_000, undefined, false, { recipientName: "Pat" }), interest("c", 50_000, undefined, true, { recipientName: "Sam" })],
      [interest("o", 50_000, undefined, false, { ownerHint: "primary" }), interest("c", 50_000, undefined, true, { ownerHint: "spouse" })],
    ];
    for (const [original, correction] of conflicts) {
      const out = mergeInterest([original], [correction]);
      expect(out.ids).toEqual(["c", "o"]);
      expect(out.warnings.some((warning) => /review/i.test(warning.message))).toBe(true);
    }
  });

  it("keeps every account when an accountless correction cannot identify one", () => {
    const out = mergeInterest([interest("a", 50_000, "1111"), interest("b", 50_000, "2222")], [interest("c", 50_000, undefined, true)]);
    expect(out.ids).toEqual(["a", "b", "c"]);
    expect(out.warnings.some((warning) => /review/i.test(warning.message))).toBe(true);
  });

  it("uses an accountless correction once, leaving an account with a different amount", () => {
    const out = mergeInterest([interest("a", 50_000, "1111"), interest("b", 70_000, "2222")], [interest("c", 50_000, undefined, true)]);
    expect(out.ids).toEqual(["b", "c"]);
  });

  it("lets a second equal correction replace the remaining original", () => {
    const out = mergeInterest(
      [interest("a", 50_000), interest("b", 70_000)],
      [interest("c1", 50_000, undefined, true), interest("c2", 50_000, "2222", true)],
    );
    expect(out.ids).toContain("c1");
    expect(out.ids).toContain("c2");
    expect(out.ids).not.toContain("a");
  });

  it("matches the corrected account before an equal accountless original", () => {
    const out = mergeInterest([interest("a", 70_000, "1111"), interest("b", 50_000)], [interest("c", 50_000, "1111", true)]);
    expect(out.ids).toEqual(["b", "c"]);
  });

  it("replaces a suffixless original even when another bank shares the correction suffix", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1000, max: 9999 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (suffix, cents, otherCents) => {
          const account = String(suffix);
          const original = interest("a", cents);
          const otherBank = interest("b", otherCents, account, false, { payer: "Harbor Credit Union" });
          const correction = interest("c", cents, account, true);
          expect(mergeInterest([original, otherBank], [correction]).ids).toEqual(["b", "c"]);
          expect(mergeInterest([otherBank, original], [correction]).ids).toEqual(["b", "c"]);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("replaces every original with a possible one-to-one correction in any import order", async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1000, max: 9999 }), { minLength: 2, maxLength: 2 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        fc.boolean(),
        fc.boolean(),
        ([kept, added], cents, swapOriginals, swapCorrections) => {
          const originals = [interest("o1", cents, String(kept)), interest("o2", cents)];
          const corrections = [interest("c1", cents, String(added), true), interest("c2", cents, undefined, true)];
          const out = mergeInterest(
            swapOriginals ? [...originals].reverse() : originals,
            swapCorrections ? [...corrections].reverse() : corrections,
          );
          expect(out.ids).toEqual(["c1", "c2"]);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("gives the same result in any order when corrections outnumber equal originals", () => {
    const originals = [interest("a", 50_000), interest("b", 70_000)];
    const corrections = [interest("c1", 50_000, undefined, true), interest("c2", 50_000, "2222", true)];
    expect(mergeInterest(originals, corrections).ids).toEqual(["c1", "c2"]);
    expect(mergeInterest(originals, [...corrections].reverse()).ids).toEqual(["c1", "c2"]);
  });

  it("replaces the recipient's own original instead of an unrelated equal amount", async () => {
    await fc.assert(
      fc.property(
        fc.uniqueArray(fc.integer({ min: 1, max: 1_000_000 }), { minLength: 2, maxLength: 2 }),
        fc.boolean(),
        ([before, after], swap) => {
          const own = interest("pat", before ?? 1, undefined, false, { recipientName: "Pat" });
          const separate = interest("other", after ?? 1, "2222");
          const correction = interest("fixed", after ?? 1, undefined, true, { recipientName: "Pat" });
          expect(mergeInterest(swap ? [separate, own] : [own, separate], [correction]).ids).toEqual(["fixed", "other"]);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("keeps every unrelated original when a correction names its own equal original", async () => {
    const identities = [{ recipientName: "Pat" }, { recipientName: "Pat", ownerHint: "primary" }, { accountLast4: "1111" }];
    const strangers = [{ accountLast4: "2222" }, {}, { accountLast4: "2222", recipientName: "Pat" }];
    await fc.assert(
      fc.property(
        fc.constantFrom(...identities),
        fc.constantFrom(...strangers),
        fc.uniqueArray(fc.integer({ min: 1, max: 1_000_000 }), { minLength: 2, maxLength: 2 }),
        fc.boolean(),
        fc.boolean(),
        (identity, stranger, [cents = 1, otherCents = 2], swap, sameBatch) => {
          const own = interest("own", cents, undefined, false, identity);
          const other = interest("other", otherCents, undefined, false, stranger);
          const correction = interest("fixed", cents, undefined, true, identity);
          const originals = swap ? [other, own] : [own, other];
          const out = sameBatch ? mergeInterest([own], [other, correction]) : mergeInterest(originals, [correction]);
          expect(out.ids).toEqual(["fixed", "other"]);
          expect(out.warnings.filter((warning) => /was replaced by/.test(warning.message))).toHaveLength(1);
          expect(structuredInterestIds(originals, correction)).toEqual(["fixed", "other"]);
        },
      ),
      { numRuns: 80 },
    );
  });

  it("lets each of two corrections replace its own equal original in any order", () => {
    const pat = { recipientName: "Pat" };
    const originals = [interest("a", 50_000, undefined, false, pat), interest("b", 30_000, "2222")];
    const corrections = [interest("c1", 50_000, undefined, true, pat), interest("c2", 30_000, undefined, true, pat)];
    expect(mergeInterest(originals, corrections).ids).toEqual(["c1", "c2"]);
    expect(mergeInterest([...originals].reverse(), [...corrections].reverse()).ids).toEqual(["c1", "c2"]);
  });
});

describe("redacted brokerage accounts", () => {
  it("keeps an unrelated sale when a correction names a redacted equal sale", () => {
    const base = { ...submittedLot("5678"), accountId: undefined, accountLast4: undefined };
    const own = CapitalLotSchema.parse({ ...base, id: "own", accountId: "<account_1a2b3c4d>", recipientName: "Pat" });
    const other = CapitalLotSchema.parse({ ...base, id: "other", accountLast4: "2222", proceedsCents: 340_000 });
    const correction = CapitalLotSchema.parse({ ...base, id: "fixed", recipientName: "Pat", corrected: true });
    for (const capitalLots of [
      [own, other],
      [other, own],
    ]) {
      const out = mergeBatch({ capitalLots }, { capitalLots: [correction] });
      expect(out.taxInput.capitalLots?.map((lot) => lot.id).sort()).toEqual(["fixed", "other"]);
      expect(out.importWarnings.filter((warning) => /was replaced by/.test(warning.message))).toHaveLength(1);
    }
  });

  it("never derives an account ending from a redaction token", async () => {
    await fc.assert(
      fc.property(fc.stringMatching(/^[0-9a-f]{8}$/), fc.constantFrom("account", "ACCOUNT"), (digest, label) => {
        expect(submittedLot(`<${label}_${digest}>`).accountLast4).toBeUndefined();
      }),
      { numRuns: 60 },
    );
    expect(submittedLot("[PII:account 1234]").accountLast4).toBeUndefined();
    expect(submittedLot("5678").accountLast4).toBe("5678");
  });

  it("replaces a redacted sale with its equal correction that prints the real account", () => {
    const original = CapitalLotSchema.parse(submittedLot("<account_1a2b3c4d>"));
    const correction = CapitalLotSchema.parse({ ...submittedLot("5678"), id: "fixed", corrected: true });
    const out = mergeBatch({ capitalLots: [original] }, { capitalLots: [correction] });
    expect(out.taxInput.capitalLots?.map((lot) => lot.id)).toEqual(["fixed"]);
  });
});
