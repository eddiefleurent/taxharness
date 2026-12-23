import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import {
  dedupeExtractedRecords,
  type RecordAccountIds,
  type RecordDocIds,
  type RecordIdentities,
  type RecordOwners,
  type RecordSummaryFlags,
} from "../../src/pipeline/ingest.js";
import { nativeIdentityKey, pageRecordKeys } from "../../src/pipeline/ingest-records.js";
import { nativePageRecords, nativeRecordIdentity, nativeRecordIsSummary } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { type RecordLifecycles, reconcileStatementLifecycle } from "../../src/pipeline/statement-lifecycle.js";
import { type Form1099Div, type Form1099Int, Form1099IntSchema } from "../../src/tax/core/schemas.js";

type NativeRowInput = Record<string, unknown>;

function runNativePages(pages: readonly { doc: number; page: number; ints?: NativeRowInput[]; divs?: NativeRowInput[] }[]) {
  const accounts: RecordAccountIds = new WeakMap();
  const docs: RecordDocIds = new WeakMap();
  const owners: RecordOwners = new WeakMap();
  const ids: RecordIdentities = new WeakMap();
  const summaries: RecordSummaryFlags = new WeakMap();
  const lifecycles: RecordLifecycles = new WeakMap();
  const nativeRecords = new Map<object, { documentIndex: number; pageIndex: number; kind: string }>();
  const ints: Form1099Int[] = [];
  const divs: Form1099Div[] = [];
  for (const spec of pages) {
    const parsed = NativePageExtractionSchema.parse({
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      ...(spec.ints ? { form1099Ints: spec.ints } : {}),
      ...(spec.divs ? { form1099Divs: spec.divs } : {}),
    });
    const { page } = normalizePageToCents(parsed);
    for (const batch of nativePageRecords(page, `native-${spec.doc}-${spec.page}`)) {
      for (const { record, key: valueKey } of pageRecordKeys(batch)) {
        nativeRecords.set(record, { documentIndex: spec.doc, pageIndex: spec.page, kind: batch.kind });
        docs.set(record, `doc:${spec.doc}`);
        const ownerHint = nativeRecordIdentity(record)?.ownerHint;
        if (ownerHint) owners.set(record, ownerHint.trim().toLowerCase());
        if (nativeRecordIsSummary(record)) summaries.set(record, true);
        const identityKey = nativeIdentityKey(
          record,
          valueKey,
          "native-pdf",
          accounts,
          lifecycles,
          { documentIndex: spec.doc, pageIndex: spec.page },
          batch.kind,
        );
        ids.set(record, JSON.stringify([identityKey, 0]));
        if (batch.kind === "1099_int") ints.push(record as Form1099Int);
        if (batch.kind === "1099_div") divs.push(record as Form1099Div);
      }
    }
  }
  return dedupeExtractedRecords({ w2s: [], form1099Ints: ints, form1099Divs: divs }, ids, accounts, nativeRecords, docs, owners, summaries);
}

const intRow = (cents: number, extra: NativeRowInput = {}): NativeRowInput => ({
  payerOrEmployerName: "Bank",
  box1Interest: (cents / 100).toFixed(2),
  ...extra,
});
const divRow = (cents: number, extra: NativeRowInput = {}): NativeRowInput => ({
  payerOrEmployerName: "Broker",
  box1aOrdinaryDividends: (cents / 100).toFixed(2),
  ...extra,
});

describe("native identity dedupe (production nativeIdentityKey)", () => {
  it("identical native DIV copies share the production identity and collapse to one", () => {
    const row = divRow(12_345, {
      accountLast4: "2001",
      box1bQualifiedDividends: "60.00",
      box2aCapitalGainDistributions: "1.00",
      box4FedWithheld: "2.00",
      box5Section199aDividends: "3.00",
      box7ForeignTaxPaid: "4.00",
      box12ExemptInterestDividends: "5.00",
      box13SpecifiedPrivateActivityBondInterest: "6.00",
      usTreasuryDividend: "7.00",
    });
    const out = runNativePages([
      { doc: 0, page: 0, divs: [row] },
      { doc: 0, page: 1, divs: [row] },
    ]);
    expect(out.form1099Divs).toHaveLength(1);
    expect(out.duplicatesDropped).toBe(1);
  });
  it("two identical native DIV copies on different pages collapse under the production identity", () => {
    const row = divRow(9_876, { accountLast4: "4001", box1bQualifiedDividends: "50.00", box2aCapitalGainDistributions: "1.00" });
    const out = runNativePages([
      { doc: 0, page: 0, divs: [row] },
      { doc: 0, page: 1, divs: [row] },
    ]);
    expect(out.form1099Divs).toHaveLength(1);
    expect(out.duplicatesDropped).toBe(1);
  });
  it("same-document Chase copies with and without a readable account suffix collapse to the richer copy (INT and DIV)", () => {
    const intWithSuffix = () => intRow(10_000, { payerOrEmployerName: "Chase", accountLast4: "1234", box4FedWithheld: "10.00" });
    const intWithoutSuffix = () => intRow(10_000, { payerOrEmployerName: "Chase" });
    for (const ints of [
      [intWithSuffix(), intWithoutSuffix()],
      [intWithoutSuffix(), intWithSuffix()],
    ]) {
      const out = runNativePages([
        { doc: 0, page: 0, ints: ints.slice(0, 1) },
        { doc: 0, page: 1, ints: ints.slice(1) },
      ]);
      expect(out.form1099Ints.map((r) => [r.box1InterestCents, r.box4FedWithheldCents])).toEqual([[10_000, 1_000]]);
    }
    const divWithSuffix = () => divRow(10_000, { payerOrEmployerName: "Chase", accountLast4: "1234", box4FedWithheld: "10.00" });
    const divWithoutSuffix = () => divRow(10_000, { payerOrEmployerName: "Chase" });
    for (const divs of [
      [divWithSuffix(), divWithoutSuffix()],
      [divWithoutSuffix(), divWithSuffix()],
    ]) {
      const out = runNativePages([
        { doc: 0, page: 0, divs: divs.slice(0, 1) },
        { doc: 0, page: 1, divs: divs.slice(1) },
      ]);
      expect(out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box4FedWithheldCents])).toEqual([[10_000, 1_000]]);
    }
  });

  it("two separate documents with the production identity, same broker/suffix and $100 ordinary each (one with $40 qualified) collapse cleanly to one record", () => {
    const out = runNativePages([
      { doc: 0, page: 0, divs: [divRow(10_000, { accountLast4: "7777" })] },
      { doc: 1, page: 0, divs: [divRow(10_000, { accountLast4: "7777", box1bQualifiedDividends: "40.00" })] },
    ]);
    expect(out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents])).toEqual([[10_000, 4_000]]);
    expect(out.duplicatesDropped).toBe(1);
  });

  it("two unnumbered $100 DIVs in different documents ($100 and $100+$40) both survive partial-reads", () => {
    const out = runNativePages([
      { doc: 0, page: 0, divs: [divRow(10_000)] },
      { doc: 1, page: 0, divs: [divRow(10_000, { box1bQualifiedDividends: "40.00" })] },
    ]);
    expect(out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents])).toEqual([
      [10_000, 0],
      [10_000, 4_000],
    ]);
    expect(out.duplicatesDropped).toBe(0);
  });

  it("a legitimate unnumbered 3rd account is kept without summary evidence and dropped with isSummary: true", () => {
    const accounts = [intRow(10_000, { accountLast4: "1001" }), intRow(20_000, { accountLast4: "1002" })];
    const kept = runNativePages([{ doc: 0, page: 0, ints: [...accounts, intRow(30_000)] }]);
    expect(kept.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000, 30_000]);
    expect(kept.duplicatesDropped).toBe(0);

    const dropped = runNativePages([{ doc: 0, page: 0, ints: [...accounts, intRow(30_000, { isSummary: true })] }]);
    expect(dropped.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000]);
    expect(dropped.duplicatesDropped).toBe(1);

    const labeled = runNativePages([{ doc: 0, page: 0, ints: [...accounts, intRow(30_000, { copyLabel: "*** Total" })] }]);
    expect(labeled.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000]);
  });

  it("DIV summary evidence gates the drop the same way (isSummary absent keeps, present drops)", () => {
    const accounts = [divRow(10_000, { accountLast4: "1001" }), divRow(20_000, { accountLast4: "1002" })];
    const kept = runNativePages([{ doc: 0, page: 0, divs: [...accounts, divRow(30_000)] }]);
    expect(kept.form1099Divs.map((r) => r.box1aOrdinaryDividendsCents)).toEqual([10_000, 20_000, 30_000]);
    const dropped = runNativePages([{ doc: 0, page: 0, divs: [...accounts, divRow(30_000, { isSummary: true })] }]);
    expect(dropped.form1099Divs.map((r) => r.box1aOrdinaryDividendsCents)).toEqual([10_000, 20_000]);
  });

  it("primary and spouse accounts with the same bank, suffix and identical amounts both survive exact and partial dedupe", () => {
    const ints = runNativePages([
      { doc: 0, page: 0, ints: [intRow(10_000, { accountLast4: "1001", ownerHint: "primary" })] },
      { doc: 0, page: 1, ints: [intRow(10_000, { accountLast4: "1001", ownerHint: "spouse" })] },
    ]);
    expect(ints.form1099Ints).toHaveLength(2);
    expect(ints.duplicatesDropped).toBe(0);

    const divs = runNativePages([
      { doc: 0, page: 0, divs: [divRow(10_000, { accountLast4: "1001", ownerHint: "primary", box1bQualifiedDividends: "40.00" })] },
      { doc: 0, page: 1, divs: [divRow(10_000, { accountLast4: "1001", ownerHint: "spouse", box1bQualifiedDividends: "40.00" })] },
    ]);
    expect(divs.form1099Divs).toHaveLength(2);
    expect(divs.duplicatesDropped).toBe(0);
  });

  const permutationsOf = <T>(items: readonly T[]): T[][] =>
    items.length <= 1
      ? [[...items]]
      : items.flatMap((item, i) => permutationsOf(items.filter((_, j) => j !== i)).map((rest) => [item, ...rest]));

  it("all permutations of [unknown, primary, spouse] $100 records keep exactly primary+spouse (INT and DIV)", () => {
    const owners = ["unknown", "primary", "spouse"] as const;
    for (const perm of permutationsOf(owners)) {
      const rowFor = (owner: (typeof owners)[number], kind: "int" | "div") => {
        const extra: NativeRowInput = owner === "unknown" ? {} : { ownerHint: owner };
        return kind === "int" ? intRow(10_000, extra) : divRow(10_000, extra);
      };
      const ints = runNativePages([{ doc: 0, page: 0, ints: perm.map((o) => rowFor(o, "int")) }]);
      expect(ints.form1099Ints).toHaveLength(2);
      expect(ints.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 10_000]);
      const expectedIntIds = perm.flatMap((owner, i) => (owner === "unknown" ? [] : [`native-0-0-int-${i}`]));
      expect([...ints.form1099Ints.map((r) => r.id)].sort()).toEqual([...expectedIntIds].sort());
      const divs = runNativePages([{ doc: 0, page: 0, divs: perm.map((o) => rowFor(o, "div")) }]);
      expect(divs.form1099Divs).toHaveLength(2);
      const expectedDivIds = perm.flatMap((owner, i) => (owner === "unknown" ? [] : [`native-0-0-div-${i}`]));
      expect([...divs.form1099Divs.map((r) => r.id)].sort()).toEqual([...expectedDivIds].sort());
    }
  });

  it("same-doc unknown-owner $100/$40 DIV does not erase primary+spouse $100 across permutations", () => {
    type Owner = "unknown" | "primary" | "spouse";
    const specs: Record<Owner, NativeRowInput> = {
      unknown: divRow(10_000, { box1bQualifiedDividends: "40.00" }),
      primary: divRow(10_000, { ownerHint: "primary" }),
      spouse: divRow(10_000, { ownerHint: "spouse" }),
    };
    for (const perm of permutationsOf(["unknown", "primary", "spouse"] as const)) {
      const out = runNativePages([{ doc: 0, page: 0, divs: perm.map((o) => ({ ...specs[o as Owner] })) }]);
      expect(out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents]).sort()).toEqual([
        [10_000, 0],
        [10_000, 0],
        [10_000, 4_000],
      ]);
      expect(out.form1099Divs).toHaveLength(3);
    }
  });

  it("Doc A $100 ordinary + Doc B $100 ordinary&$100/$40 is order-independent ($100/$40 only)", () => {
    const ordinary = () => divRow(10_000, { accountLast4: "7777" });
    const rich = () => divRow(10_000, { accountLast4: "7777", box1bQualifiedDividends: "40.00" });
    const ab = runNativePages([
      { doc: 0, page: 0, divs: [ordinary()] },
      { doc: 1, page: 0, divs: [ordinary(), rich()] },
    ]);
    const ba = runNativePages([
      { doc: 1, page: 0, divs: [ordinary(), rich()] },
      { doc: 0, page: 0, divs: [ordinary()] },
    ]);
    const amounts = (rows: typeof ab.form1099Divs) =>
      rows.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents]).sort();
    expect(amounts(ab.form1099Divs)).toEqual([[10_000, 4_000]]);
    expect(amounts(ba.form1099Divs)).toEqual(amounts(ab.form1099Divs));
  });

  it("'Combined 1099' is not summary evidence (undefined or false), '*** Total'/isSummary drops the $300", () => {
    const accounts = [intRow(10_000, { accountLast4: "1001" }), intRow(20_000, { accountLast4: "1002" })];
    const keptUndefined = runNativePages([{ doc: 0, page: 0, ints: [...accounts, intRow(30_000, { copyLabel: "Combined 1099" })] }]);
    expect(keptUndefined.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000, 30_000]);
    const keptFalse = runNativePages([
      { doc: 0, page: 0, ints: [...accounts, intRow(30_000, { copyLabel: "Combined 1099", isSummary: false })] },
    ]);
    expect(keptFalse.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000, 30_000]);
    const keptFalseTotal = runNativePages([
      { doc: 0, page: 0, ints: [...accounts, intRow(30_000, { copyLabel: "*** Total", isSummary: false })] },
    ]);
    expect(keptFalseTotal.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000, 30_000]);
    const droppedTotal = runNativePages([{ doc: 0, page: 0, ints: [...accounts, intRow(30_000, { copyLabel: "*** Total" })] }]);
    expect(droppedTotal.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000]);
    const droppedCombinedTotal = runNativePages([
      { doc: 0, page: 0, ints: [...accounts, intRow(30_000, { copyLabel: "Combined Total" })] },
    ]);
    expect(droppedCombinedTotal.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000]);
    const droppedFlag = runNativePages([{ doc: 0, page: 0, ints: [...accounts, intRow(30_000, { isSummary: true })] }]);
    expect(droppedFlag.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000]);
  });

  it("'Account Summary' and 'Individual Account Summary' copyLabels are never summary evidence (isSummary absent)", () => {
    const accounts = [intRow(10_000, { accountLast4: "1001" }), intRow(20_000, { accountLast4: "1002" })];
    for (const copyLabel of ["Account Summary", "Individual Account Summary", "Subtotal", "Sub Total"]) {
      const kept = runNativePages([{ doc: 0, page: 0, ints: [...accounts, intRow(30_000, { copyLabel })] }]);
      expect(kept.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000, 30_000]);
    }
    for (const copyLabel of ["Total", "Total Summary", "Combined Total", "Combined Summary"]) {
      const dropped = runNativePages([{ doc: 0, page: 0, ints: [...accounts, intRow(30_000, { copyLabel })] }]);
      expect(dropped.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000]);
    }
  });

  it("all 6 permutations of [Unknown payer $100, Bank A $100, Bank B $100] keep both named banks (INT and DIV)", () => {
    const specs = [
      {
        key: "unknown",
        row: (kind: "int" | "div") =>
          kind === "int"
            ? intRow(10_000, { payerOrEmployerName: "Unknown payer" })
            : divRow(10_000, { payerOrEmployerName: "Unknown payer" }),
      },
      {
        key: "bank-a",
        row: (kind: "int" | "div") =>
          kind === "int" ? intRow(10_000, { payerOrEmployerName: "Bank A" }) : divRow(10_000, { payerOrEmployerName: "Bank A" }),
      },
      {
        key: "bank-b",
        row: (kind: "int" | "div") =>
          kind === "int" ? intRow(10_000, { payerOrEmployerName: "Bank B" }) : divRow(10_000, { payerOrEmployerName: "Bank B" }),
      },
    ] as const;
    for (const perm of permutationsOf(specs)) {
      const ints = runNativePages([{ doc: 0, page: 0, ints: perm.map((s) => s.row("int")) }]);
      expect(ints.form1099Ints.map((r) => r.payer).sort()).toEqual(["Bank A", "Bank B"]);
      const divs = runNativePages([{ doc: 0, page: 0, divs: perm.map((s) => s.row("div")) }]);
      expect(divs.form1099Divs.map((r) => r.payer).sort()).toEqual(["Bank A", "Bank B"]);
    }
  });

  it("a strictly richer Unknown payer compatible with >=2 named payers erases neither bank, across permutations", () => {
    const specs = [
      { key: "unknown", row: () => divRow(10_000, { payerOrEmployerName: "Unknown payer", box1bQualifiedDividends: "40.00" }) },
      { key: "bank-a", row: () => divRow(10_000, { payerOrEmployerName: "Bank A" }) },
      { key: "bank-b", row: () => divRow(10_000, { payerOrEmployerName: "Bank B" }) },
    ] as const;
    for (const perm of permutationsOf(specs)) {
      const out = runNativePages([{ doc: 0, page: 0, divs: perm.map((s) => s.row()) }]);
      expect(out.form1099Divs.map((r) => r.payer)).toContain("Bank A");
      expect(out.form1099Divs.map((r) => r.payer)).toContain("Bank B");
      expect(out.form1099Divs).toHaveLength(3);
    }
  });

  it("a strictly richer Unknown payer compatible with only one named payer still covers that one copy", () => {
    const out = runNativePages([
      {
        doc: 0,
        page: 0,
        divs: [
          divRow(10_000, { payerOrEmployerName: "Unknown payer", box1bQualifiedDividends: "40.00" }),
          divRow(10_000, { payerOrEmployerName: "Bank A" }),
        ],
      },
    ]);
    expect(out.form1099Divs.map((r) => r.payer)).toEqual(["Unknown payer"]);
  });

  it("uniquely compatible partial 1111 copies reconcile before the summary sum — $300/$40 total drops (DIV)", () => {
    const out = runNativePages([
      { doc: 0, page: 0, divs: [divRow(10_000, { accountLast4: "1111" })] },
      {
        doc: 0,
        page: 1,
        divs: [divRow(10_000, { accountLast4: "1111", box1bQualifiedDividends: "40.00" }), divRow(20_000, { accountLast4: "2222" })],
      },
      { doc: 0, page: 2, divs: [divRow(30_000, { box1bQualifiedDividends: "40.00", isSummary: true })] },
    ]);
    expect(out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents]).sort()).toEqual([
      [10_000, 4_000],
      [20_000, 0],
    ]);
  });

  it("contradicting 1111 copies still abort the summary drop (DIV)", () => {
    const out = runNativePages([
      { doc: 0, page: 0, divs: [divRow(10_000, { accountLast4: "1111" })] },
      {
        doc: 0,
        page: 1,
        divs: [divRow(12_000, { accountLast4: "1111", box1bQualifiedDividends: "40.00" }), divRow(20_000, { accountLast4: "2222" })],
      },
      { doc: 0, page: 2, divs: [divRow(30_000, { box1bQualifiedDividends: "40.00", isSummary: true })] },
    ]);
    expect(out.form1099Divs.map((r) => r.box1aOrdinaryDividendsCents)).toContain(30_000);
  });

  it("poorer explicitly-flagged partial summary drops alongside the complete summary (DIV)", () => {
    const out = runNativePages([
      {
        doc: 0,
        page: 0,
        divs: [
          divRow(10_000, { accountLast4: "1111", box1bQualifiedDividends: "40.00" }),
          divRow(20_000, { accountLast4: "2222" }),
          divRow(30_000, { box1bQualifiedDividends: "40.00", isSummary: true }),
          divRow(30_000, { isSummary: true }),
        ],
      },
    ]);
    expect(out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents]).sort()).toEqual([
      [10_000, 4_000],
      [20_000, 0],
    ]);
    expect(out.form1099Divs.reduce((sum, r) => sum + r.box1aOrdinaryDividendsCents, 0)).toBe(30_000);
    expect(out.form1099Divs.reduce((sum, r) => sum + r.box1bQualifiedDividendsCents, 0)).toBe(4_000);
  });

  it("unnumbered/unknown-payer richer copy compatible with 1111 and 2222 erases neither account", () => {
    for (const extra of [{}, { payerOrEmployerName: "Unknown payer" }] as const) {
      const out = runNativePages([
        {
          doc: 0,
          page: 0,
          ints: [
            intRow(10_000, { accountLast4: "1111" }),
            intRow(10_000, { accountLast4: "2222" }),
            intRow(10_000, { box4FedWithheld: "10.00", ...extra }),
          ],
        },
      ]);
      expect(out.form1099Ints.map((r) => r.box1InterestCents)).toEqual(expect.arrayContaining([10_000, 10_000]));
      expect(out.form1099Ints).toHaveLength(3);
      expect(out.form1099Ints.filter((r) => r.box4FedWithheldCents === 1_000)).toHaveLength(1);
    }
  });

  it("'Account Total' with isSummary absent does not drop a 3rd unnumbered account", () => {
    const accounts = [intRow(10_000, { accountLast4: "1001" }), intRow(20_000, { accountLast4: "1002" })];
    const out = runNativePages([{ doc: 0, page: 0, ints: [...accounts, intRow(30_000, { copyLabel: "Account Total" })] }]);
    expect(out.form1099Ints.map((r) => r.box1InterestCents)).toEqual([10_000, 20_000, 30_000]);
  });

  it("spouse partial summary is kept when the matched complete summary is primary (DIV)", () => {
    const out = runNativePages([
      {
        doc: 0,
        page: 0,
        divs: [
          divRow(10_000, { accountLast4: "1111", box1bQualifiedDividends: "40.00" }),
          divRow(20_000, { accountLast4: "2222" }),
          divRow(30_000, { box1bQualifiedDividends: "40.00", isSummary: true, ownerHint: "primary" }),
          divRow(30_000, { isSummary: true, ownerHint: "spouse" }),
        ],
      },
    ]);
    expect(out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents]).sort()).toEqual([
      [10_000, 4_000],
      [20_000, 0],
      [30_000, 0],
    ]);
  });

  it("all 6 permutations of [absent, 1111, 2222] Unknown payer $100 INT retain $300", () => {
    const specs = [
      { key: "absent", row: () => intRow(10_000, { payerOrEmployerName: "Unknown payer" }) },
      { key: "1111", row: () => intRow(10_000, { payerOrEmployerName: "Unknown payer", accountLast4: "1111" }) },
      { key: "2222", row: () => intRow(10_000, { payerOrEmployerName: "Unknown payer", accountLast4: "2222" }) },
    ] as const;
    for (const perm of permutationsOf(specs)) {
      const out = runNativePages([{ doc: 0, page: 0, ints: perm.map((s) => s.row()) }]);
      expect(out.form1099Ints).toHaveLength(3);
      expect(out.form1099Ints.reduce((sum, r) => sum + r.box1InterestCents, 0)).toBe(30_000);
    }
  });

  it("1111 copies with different ordinary anchors abort the $300/$40 summary drop (DIV)", () => {
    const out = runNativePages([
      { doc: 0, page: 0, divs: [divRow(10_000, { accountLast4: "1111", box1bQualifiedDividends: "40.00" })] },
      {
        doc: 0,
        page: 1,
        divs: [divRow(0, { accountLast4: "1111", box1bQualifiedDividends: "40.00" }), divRow(20_000, { accountLast4: "2222" })],
      },
      { doc: 0, page: 2, divs: [divRow(30_000, { box1bQualifiedDividends: "40.00", isSummary: true })] },
    ]);
    expect(out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents])).toContainEqual([30_000, 4_000]);
  });

  it("unknown-owner $300/$40 complete summary drops but primary+spouse $300/$0 partials are both kept (DIV)", () => {
    const out = runNativePages([
      {
        doc: 0,
        page: 0,
        divs: [
          divRow(10_000, { accountLast4: "1111", box1bQualifiedDividends: "40.00" }),
          divRow(20_000, { accountLast4: "2222" }),
          divRow(30_000, { box1bQualifiedDividends: "40.00", isSummary: true }),
          divRow(30_000, { isSummary: true, ownerHint: "primary" }),
          divRow(30_000, { isSummary: true, ownerHint: "spouse" }),
        ],
      },
    ]);
    const amounts = out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents]);
    expect(amounts).toHaveLength(4);
    expect(amounts.filter((a) => a[0] === 30_000 && a[1] === 0)).toHaveLength(2);
    expect(amounts).not.toContainEqual([30_000, 4_000]);
  });

  it("1111 $100/$10w and 2222 $100/$20w both cover unnumbered $100-only record, so none are erased (INT)", () => {
    for (const extra of [{}, { payerOrEmployerName: "Unknown payer" }] as const) {
      const out = runNativePages([
        {
          doc: 0,
          page: 0,
          ints: [
            intRow(10_000, { accountLast4: "1111", box4FedWithheld: "10.00", ...extra }),
            intRow(10_000, { accountLast4: "2222", box4FedWithheld: "20.00", ...extra }),
            intRow(10_000, { ...extra }),
          ],
        },
      ]);
      expect(out.form1099Ints).toHaveLength(3);
      expect(out.form1099Ints.map((r) => r.box4FedWithheldCents).sort()).toEqual([0, 1_000, 2_000]);
    }
  });

  it("'Bank  Name' and 'Bank Name' copies on 1111 reconcile, $300/$40 summary drops leaving exact $300/$40 (DIV)", () => {
    const out = runNativePages([
      { doc: 0, page: 0, divs: [divRow(10_000, { payerOrEmployerName: "Bank  Name", accountLast4: "1111" })] },
      {
        doc: 0,
        page: 1,
        divs: [
          divRow(10_000, { payerOrEmployerName: "Bank Name", accountLast4: "1111", box1bQualifiedDividends: "40.00" }),
          divRow(20_000, { payerOrEmployerName: "Bank Name", accountLast4: "2222" }),
        ],
      },
      { doc: 0, page: 2, divs: [divRow(30_000, { payerOrEmployerName: "Bank Name", box1bQualifiedDividends: "40.00", isSummary: true })] },
    ]);
    expect(out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents]).sort()).toEqual([
      [10_000, 4_000],
      [20_000, 0],
    ]);
    expect(out.form1099Divs.reduce((s, r) => s + r.box1aOrdinaryDividendsCents, 0)).toBe(30_000);
    expect(out.form1099Divs.reduce((s, r) => s + r.box1bQualifiedDividendsCents, 0)).toBe(4_000);
  });

  it("ownerHint 'joint' and 'primary' survive dedupe; ownerless collapses into 'joint' (INT and DIV)", () => {
    const e = (o?: string) => ({ payerOrEmployerName: "Fidelity", ...(o ? { ownerHint: o } : {}) });
    const ownersOf = (list: readonly { owner?: string }[]) => list.map((r) => r.owner ?? "primary");
    const run = (owners: readonly (string | undefined)[]) =>
      runNativePages(owners.map((o, page) => ({ doc: 0, page, ints: [intRow(50_000, e(o))], divs: [divRow(120_000, e(o))] })));
    for (const pair of permutationsOf(["joint", "primary"] as const)) {
      const out = run(pair);
      expect([ownersOf(out.form1099Ints), ownersOf(out.form1099Divs), out.duplicatesDropped]).toEqual([pair, pair, 0]);
    }
    for (const pair of permutationsOf(["joint", undefined] as const)) {
      const out = run(pair);
      expect([out.form1099Ints.map((r) => r.owner), out.form1099Divs.map((r) => r.owner)]).toEqual([["joint"], ["joint"]]);
      expect(out.duplicatesDropped).toBe(2);
    }
    for (const perm of permutationsOf([undefined, "primary", "joint"] as const)) {
      const out = run(perm);
      expect(ownersOf(out.form1099Ints).sort()).toEqual(["joint", "primary"]);
      expect(ownersOf(out.form1099Divs).sort()).toEqual(["joint", "primary"]);
    }
  });

  it("'Fidelity Investments.' and 'Fidelity Investments' copies group together, $300/$40 summary drops (DIV)", () => {
    const out = runNativePages([
      { doc: 0, page: 0, divs: [divRow(10_000, { payerOrEmployerName: "Fidelity Investments.", accountLast4: "1111" })] },
      {
        doc: 0,
        page: 1,
        divs: [
          divRow(10_000, { payerOrEmployerName: "Fidelity Investments", accountLast4: "1111", box1bQualifiedDividends: "40.00" }),
          divRow(20_000, { payerOrEmployerName: "Fidelity Investments", accountLast4: "2222" }),
        ],
      },
      {
        doc: 0,
        page: 2,
        divs: [divRow(30_000, { payerOrEmployerName: "Fidelity Investments", box1bQualifiedDividends: "40.00", isSummary: true })],
      },
    ]);
    expect(out.form1099Divs.map((r) => [r.box1aOrdinaryDividendsCents, r.box1bQualifiedDividendsCents]).sort()).toEqual([
      [10_000, 4_000],
      [20_000, 0],
    ]);
    expect(out.form1099Divs.reduce((s, r) => s + r.box1aOrdinaryDividendsCents, 0)).toBe(30_000);
  });

  const dedupeIntPair = (specs: readonly (readonly [string, number, "normal" | "corrected", number])[]) => {
    const lifecycles: RecordLifecycles = new WeakMap();
    const accounts: RecordAccountIds = new WeakMap(),
      docs: RecordDocIds = new WeakMap();
    const records = specs.map(([id, box4, lifecycle, doc], pageIndex) => {
      const record = Form1099IntSchema.parse({ id, payer: "Bank", box1InterestCents: 50_000, box4FedWithheldCents: box4 });
      lifecycles.set(record, { lifecycle, account: null, recipient: null, documentIndex: doc, pageIndex });
      accounts.set(record, "1234");
      docs.set(record, `doc:${doc}`);
      return record;
    });
    const input = { w2s: [], form1099Ints: records, form1099Divs: [] };
    const deduped = dedupeExtractedRecords(input, undefined, accounts, new Set<object>(records), docs, undefined, undefined, lifecycles);
    return { deduped, lifecycles };
  };
  it("corrected 1099-INT is never dropped as a partial read of its original; lifecycle reconciliation supersedes the original", () => {
    const { deduped, lifecycles } = dedupeIntPair([
      ["orig", 5_000, "normal", 0],
      ["corr", 0, "corrected", 1],
    ]);
    expect(deduped.form1099Ints.map((r) => r.id)).toEqual(["orig", "corr"]);
    const ints = deduped.form1099Ints;
    const reconciled = reconcileStatementLifecycle({ w2s: [], form1099Ints: ints, form1099Divs: [], capitalLots: [] }, lifecycles);
    expect(reconciled.form1099Ints.map((r) => [r.id, r.box1InterestCents, r.box4FedWithheldCents])).toEqual([["corr", 50_000, 0]]);
    expect(reconciled.supersededCount).toBe(1);
  });
  it("corrected full and corrected partial reads of the same doc/account collapse to the full record", () => {
    const { deduped } = dedupeIntPair([
      ["corr-full", 5_000, "corrected", 0],
      ["corr-partial", 0, "corrected", 0],
    ]);
    expect(deduped.form1099Ints.map((r) => [r.id, r.box1InterestCents, r.box4FedWithheldCents])).toEqual([["corr-full", 50_000, 5_000]]);
    expect(deduped.duplicatesDropped).toBe(1);
  });
});
