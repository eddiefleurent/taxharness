import { describe, expect, it } from "vitest";
import { dedupeExtractedRecords, type RecordAccountIds } from "../../src/pipeline/ingest.js";
import { type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../../src/tax/core/schemas.js";
import { aggregateStateWithholding, makeAccounts, makeDocIds, sumBoxes, summaryFlagsFor } from "../helpers/multi-account-summary.js";
import { runProperty } from "../helpers/tax-property-harness.js";

const INT_BOXES = [
  "box1InterestCents",
  "box2EarlyWithdrawalPenaltyCents",
  "box3UsTreasuryInterestCents",
  "box4FedWithheldCents",
  "box8TaxExemptInterestCents",
  "box9PrivateActivityBondInterestCents",
] as const;
const DIV_BOXES = [
  "box1aOrdinaryDividendsCents",
  "box1bQualifiedDividendsCents",
  "box2aCapitalGainDistCents",
  "box4FedWithheldCents",
  "section199aDividendsCents",
  "box7ForeignTaxPaidCents",
  "exemptInterestDividendsCents",
  "box13SpecifiedPrivateActivityBondInterestCents",
  "usTreasuryDividendCents",
  "foreignPassiveIncomeCents",
  "foreignQualifiedDividendsAndLtcgCents",
] as const;

type IntBoxes = Record<(typeof INT_BOXES)[number], number>;
type DivBoxes = Record<(typeof DIV_BOXES)[number], number>;

describe("multi-account Total summary deduplication (1099-INT / 1099-DIV)", () => {
  it("INT: un-numbered Total equal to exact sum of 2-4 numbered accounts is dropped, accounts preserved", () => {
    runProperty({
      name: "INT multi-account summary drop",
      runs: 200,
      baseSeed: 0xa11ce_0001,
      generate: (rng) => {
        const count = rng.int(2, 4);
        const accounts: IntBoxes[] = Array.from({ length: count }, (_, i) => ({
          box1InterestCents: 1_000_000 * (i + 1) + rng.int(1, 999_999),
          box2EarlyWithdrawalPenaltyCents: rng.int(0, 50_000),
          box3UsTreasuryInterestCents: rng.int(0, 50_000),
          box4FedWithheldCents: rng.int(0, 50_000),
          box8TaxExemptInterestCents: rng.int(0, 50_000),
          box9PrivateActivityBondInterestCents: rng.int(0, 50_000),
        }));
        const total = Object.fromEntries(INT_BOXES.map((b) => [b, sumBoxes(accounts, b)]));
        return { count, accounts, total, payer: rng.bool(0.5) ? "  SYNTHETIC   BANK " : "Unknown payer" };
      },
      check: ({ count, accounts, total, payer }) => {
        const accountIds: RecordAccountIds = new WeakMap();
        const intAccounts = accounts.map((boxes, i) => Form1099IntSchema.parse({ id: `int-${i}`, payer: "Synthetic Bank", ...boxes }));
        makeAccounts(intAccounts, accountIds);
        const totalRec = Form1099IntSchema.parse({ id: "int-total", payer, ...total });
        const docIds = makeDocIds([totalRec, ...intAccounts]);
        const summaries = summaryFlagsFor(totalRec);
        const out = dedupeExtractedRecords(
          { w2s: [], form1099Ints: [totalRec, ...intAccounts], form1099Divs: [] },
          undefined,
          accountIds,
          undefined,
          docIds,
          undefined,
          summaries,
        );
        expect(out.form1099Ints.map((r) => r.id)).toEqual(intAccounts.map((r) => r.id));
        expect(out.duplicatesDropped).toBe(1);
        for (const box of INT_BOXES) expect(sumBoxes(out.form1099Ints, box)).toBe(sumBoxes(accounts, box));
        expect(
          dedupeExtractedRecords(
            { w2s: [], form1099Ints: out.form1099Ints, form1099Divs: [] },
            undefined,
            accountIds,
            undefined,
            docIds,
            undefined,
            summaries,
          ).duplicatesDropped,
        ).toBe(0);
        expect(count).toBeGreaterThanOrEqual(2);
      },
    });
  });

  it("DIV: un-numbered Total equal to exact sum of 2-4 numbered accounts is dropped, accounts preserved", () => {
    runProperty({
      name: "DIV multi-account summary drop",
      runs: 200,
      baseSeed: 0xd171_0001,
      generate: (rng) => {
        const count = rng.int(2, 4);
        const accounts: DivBoxes[] = Array.from({ length: count }, (_, i) => ({
          box1aOrdinaryDividendsCents: 1_000_000 * (i + 1) + rng.int(1, 999_999),
          box1bQualifiedDividendsCents: rng.int(0, 900_000),
          box2aCapitalGainDistCents: rng.int(0, 900_000),
          box4FedWithheldCents: rng.int(0, 50_000),
          section199aDividendsCents: rng.int(0, 900_000),
          box7ForeignTaxPaidCents: rng.int(0, 50_000),
          exemptInterestDividendsCents: rng.int(0, 50_000),
          box13SpecifiedPrivateActivityBondInterestCents: rng.int(0, 50_000),
          usTreasuryDividendCents: rng.int(0, 50_000),
          foreignPassiveIncomeCents: rng.int(0, 50_000),
          foreignQualifiedDividendsAndLtcgCents: rng.int(0, 50_000),
        }));
        const total = Object.fromEntries(DIV_BOXES.map((b) => [b, sumBoxes(accounts, b)]));
        return { accounts, total, payer: rng.bool(0.5) ? "Synthetic Broker" : "Unknown payer" };
      },
      check: ({ accounts, total, payer }) => {
        const accountIds: RecordAccountIds = new WeakMap();
        const divAccounts = accounts.map((boxes, i) => Form1099DivSchema.parse({ id: `div-${i}`, payer: "Synthetic Broker", ...boxes }));
        makeAccounts(divAccounts, accountIds, 2001);
        const totalRec = Form1099DivSchema.parse({ id: "div-total", payer, ...total });
        const docIds = makeDocIds([...divAccounts, totalRec]);
        const summaries = summaryFlagsFor(totalRec);
        const out = dedupeExtractedRecords(
          { w2s: [], form1099Ints: [], form1099Divs: [...divAccounts, totalRec] },
          undefined,
          accountIds,
          undefined,
          docIds,
          undefined,
          summaries,
        );
        expect(out.form1099Divs.map((r) => r.id)).toEqual(divAccounts.map((r) => r.id));
        expect(out.duplicatesDropped).toBe(1);
        for (const box of DIV_BOXES) expect(sumBoxes(out.form1099Divs, box)).toBe(sumBoxes(accounts, box));
        expect(
          dedupeExtractedRecords(
            { w2s: [], form1099Ints: [], form1099Divs: out.form1099Divs },
            undefined,
            accountIds,
            undefined,
            docIds,
            undefined,
            summaries,
          ).duplicatesDropped,
        ).toBe(0);
      },
    });
  });

  it("negative: Total differing by 1 cent on any box is kept (INT and DIV)", () => {
    for (const box of INT_BOXES) {
      const accountIds: RecordAccountIds = new WeakMap();
      const a = Form1099IntSchema.parse({
        id: "a",
        payer: "Bank",
        box1InterestCents: 10_000,
        box2EarlyWithdrawalPenaltyCents: 100,
        box3UsTreasuryInterestCents: 200,
        box4FedWithheldCents: 300,
        box8TaxExemptInterestCents: 400,
        box9PrivateActivityBondInterestCents: 500,
      });
      const b = Form1099IntSchema.parse({
        id: "b",
        payer: "Bank",
        box1InterestCents: 20_000,
        box2EarlyWithdrawalPenaltyCents: 100,
        box3UsTreasuryInterestCents: 200,
        box4FedWithheldCents: 300,
        box8TaxExemptInterestCents: 400,
        box9PrivateActivityBondInterestCents: 500,
      });
      makeAccounts([a, b], accountIds);
      const totalBoxes: IntBoxes = {
        box1InterestCents: 30_000,
        box2EarlyWithdrawalPenaltyCents: 200,
        box3UsTreasuryInterestCents: 400,
        box4FedWithheldCents: 600,
        box8TaxExemptInterestCents: 800,
        box9PrivateActivityBondInterestCents: 1000,
      };
      const total = Form1099IntSchema.parse({ id: "total", payer: "Bank", ...totalBoxes, [box]: totalBoxes[box] + 1 });
      const docIds = makeDocIds([a, b, total]);
      const out = dedupeExtractedRecords(
        { w2s: [], form1099Ints: [a, b, total], form1099Divs: [] },
        undefined,
        accountIds,
        undefined,
        docIds,
        undefined,
        summaryFlagsFor(total),
      );
      expect(out.form1099Ints.map((r) => r.id)).toEqual(["a", "b", "total"]);
      expect(out.duplicatesDropped).toBe(0);
    }
    for (const box of DIV_BOXES) {
      const accountIds: RecordAccountIds = new WeakMap();
      const mk = (id: string, base: number): Form1099Div =>
        Form1099DivSchema.parse({
          id,
          payer: "Broker",
          box1aOrdinaryDividendsCents: base,
          box1bQualifiedDividendsCents: 100,
          box2aCapitalGainDistCents: 200,
          box4FedWithheldCents: 300,
          section199aDividendsCents: 400,
          box7ForeignTaxPaidCents: 500,
          exemptInterestDividendsCents: 600,
          box13SpecifiedPrivateActivityBondInterestCents: 700,
          usTreasuryDividendCents: 800,
          foreignPassiveIncomeCents: 900,
          foreignQualifiedDividendsAndLtcgCents: 1000,
        });
      const a = mk("a", 10_000);
      const b = mk("b", 20_000);
      makeAccounts([a, b], accountIds, 3001);
      const totalBoxes: DivBoxes = {
        box1aOrdinaryDividendsCents: 30_000,
        box1bQualifiedDividendsCents: 200,
        box2aCapitalGainDistCents: 400,
        box4FedWithheldCents: 600,
        section199aDividendsCents: 800,
        box7ForeignTaxPaidCents: 1000,
        exemptInterestDividendsCents: 1200,
        box13SpecifiedPrivateActivityBondInterestCents: 1400,
        usTreasuryDividendCents: 1600,
        foreignPassiveIncomeCents: 1800,
        foreignQualifiedDividendsAndLtcgCents: 2000,
      };
      const total = Form1099DivSchema.parse({ id: "total", payer: "Broker", ...totalBoxes, [box]: totalBoxes[box] + 1 });
      const docIds = makeDocIds([a, b, total]);
      const out = dedupeExtractedRecords(
        { w2s: [], form1099Ints: [], form1099Divs: [a, b, total] },
        undefined,
        accountIds,
        undefined,
        docIds,
        undefined,
        summaryFlagsFor(total),
      );
      expect(out.form1099Divs.map((r) => r.id)).toEqual(["a", "b", "total"]);
      expect(out.duplicatesDropped).toBe(0);
    }
  });
});

function permutations<T>(rows: T[]): T[][] {
  if (!rows.length) return [[]];
  return rows.flatMap((row, i) => permutations(rows.filter((_, j) => j !== i)).map((rest) => [row, ...rest]));
}

describe("explicit totals without a printed payer", () => {
  const row = (id: string, payer: string, cents: number, withheld: number) =>
    Form1099IntSchema.parse({ id, payer, box1InterestCents: cents, box4FedWithheldCents: withheld });
  const a = row("a", "Bank", 100, 10);
  const b = row("b", " BANK. ", 200, 20);
  const total = { ...row("total", "Unknown payer", 300, 30), isSummary: true };
  const named = { ...total, payer: "Bank" };
  const partial = { ...total, id: "partial", box4FedWithheldCents: 0 };

  type TestRow = typeof a & { isSummary?: boolean; copyLabel?: string; ownerHint?: string; stateCode?: string };
  function check(rows: TestRow[], dropped: string[], numbered = [a, b], divs: Form1099Div[] = []) {
    const accounts = new WeakMap<object, string>();
    makeAccounts(numbered, accounts);
    const docs = makeDocIds([...rows, ...divs]);
    for (const order of permutations(rows)) {
      const out = dedupeExtractedRecords({ w2s: [], form1099Ints: order, form1099Divs: divs }, undefined, accounts, undefined, docs);
      expect(out.form1099Ints.map((r) => r.id)).toEqual(order.filter((r) => !dropped.includes(r.id)).map((r) => r.id));
      expect(out.duplicatesDropped).toBe(dropped.length);
    }
  }

  it("requires an exact anchor and handles named and unnamed partial copies in either direction", () => {
    check([a, b, total], ["total"]);
    const labeled = { ...row("label", "N/A", 300, 30), copyLabel: "*** Total" };
    check([a, b, labeled], ["label"]);
    check([a, b, partial], []);
    check([a, b, total, { ...partial, payer: "Bank" }], ["total", "partial"]);
    check([a, b, named, partial], ["total", "partial"]);
    check([a, b, total, { ...named, id: "copy" }], ["total", "copy"]);
  });

  it("preserves ambiguous, conflicting, unflagged and off-by-one rows in every order", () => {
    check([a, b, { ...total, isSummary: false, copyLabel: "*** Total" }], []);
    check([a, b, { ...total, box4FedWithheldCents: 29 }], []);
    check([a, b, total, row("other", "Bank", 300, 30)], []);
    check([a, b, named, row("other", "Unknown payer", 300, 30)], []);
    const primary = { ...a, ownerHint: "primary" as const };
    const spouse = { ...b, ownerHint: "spouse" as const };
    check([primary, spouse, total], [], [primary, spouse]);
    check([primary, b, { ...total, ownerHint: "spouse" as const }], [], [primary, b]);
    check([a, b, { ...total, stateCode: "NC" }], []);
  });

  it("rejects other payers even on unnumbered rows or a different form and rejects unidentified accounts", () => {
    const other = row("other", "Second Bank", 400, 0);
    check([a, b, total, other], [], [a, b, other]);
    check([a, b, total, other], []);
    const unknown = { ...other, payer: "Unknown payer" };
    check([a, b, total, unknown], [], [a, b, unknown]);
    check([a, b, total], [], [a, b], [Form1099DivSchema.parse({ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: 500 })]);
  });

  it("accepts DIV summary metadata only within its own document", () => {
    const div = (id: string, payer: string, cents: number) => Form1099DivSchema.parse({ id, payer, box1aOrdinaryDividendsCents: cents });
    const x = div("x", "Broker", 100),
      y = div("y", "Broker", 200),
      z = div("z", "Unknown payer", 300);
    const accounts = new WeakMap<object, string>();
    makeAccounts([x, y], accounts);
    for (const order of permutations([x, y, z])) {
      for (const sameDoc of [true, false]) {
        const docs = makeDocIds(order);
        if (!sameDoc) docs.set(z, "doc-B");
        const out = dedupeExtractedRecords(
          { w2s: [], form1099Ints: [], form1099Divs: order },
          undefined,
          accounts,
          undefined,
          docs,
          undefined,
          summaryFlagsFor(z),
        );
        expect(out.form1099Divs).toEqual(order.filter((r) => !sameDoc || r !== z));
      }
    }
  });
});

describe("multi-account summary state withholding reconciliation properties", () => {
  it("property: primary, excess, additionalStates, and blank primary state deltas are preserved with zero federal double-count and idempotency", () => {
    runProperty({
      name: "multi-account summary state withholding reconciliation",
      runs: 150,
      baseSeed: 0x57a7e_001,
      generate: (rng) => {
        const isDiv = rng.bool(0.5);
        const count = rng.int(2, 3);
        const states = ["CA", "NY", "MA", ""] as const;
        const primaryState = states[rng.int(0, states.length - 1)] ?? "CA";
        const extraState = primaryState === "NY" ? "MA" : "NY";
        const accounts = Array.from({ length: count }, (_, i) => ({
          federal: 100_000 * (i + 1) + rng.int(1, 50_000),
          fedWithheld: rng.int(0, 10_000),
          primaryWithheld: rng.bool(0.6) ? rng.int(0, 10_000) : 0,
        }));
        const poolPrimary = accounts.reduce((sum, a) => sum + a.primaryWithheld, 0);
        const primaryDelta = rng.bool(0.7) ? rng.int(1, 25_000) : 0;
        const extraDelta = rng.bool(0.6) ? rng.int(1, 25_000) : 0;
        return { isDiv, primaryState, extraState, accounts, summaryPrimary: poolPrimary + primaryDelta, extraDelta };
      },
      check: ({ isDiv, primaryState, extraState, accounts, summaryPrimary, extraDelta }) => {
        const accountIds: RecordAccountIds = new WeakMap();
        const totalFed = accounts.reduce((sum, a) => sum + a.federal, 0);
        const totalFedWithheld = accounts.reduce((sum, a) => sum + a.fedWithheld, 0);
        const additionalStates = extraDelta > 0 ? [{ state: extraState, withheldCents: extraDelta }] : undefined;
        const expectedStates: Record<string, number> = {};
        if (summaryPrimary > 0) expectedStates[primaryState] = summaryPrimary;
        if (extraDelta > 0) expectedStates[extraState] = (expectedStates[extraState] ?? 0) + extraDelta;
        const stateFields = (cents: number, key: "box16StateWithholdingCents" | "box17StateWithholdingCents") => ({
          ...(primaryState ? { state: primaryState } : {}),
          ...(cents > 0 ? { [key]: cents } : {}),
        });
        const verify = <T extends Form1099Int | Form1099Div>(
          acctRows: T[],
          total: T,
          runOnce: (rows: readonly T[]) => { kept: T[]; duplicatesDropped: number; events: number },
          fedBox: string,
          parse: (r: unknown) => unknown,
        ) => {
          makeAccounts(acctRows, accountIds, isDiv ? 4001 : 5001);
          const out = runOnce([...acctRows, total]);
          for (const rec of out.kept) parse(rec);
          expect(sumBoxes(out.kept, fedBox)).toBe(totalFed);
          expect(sumBoxes(out.kept, "box4FedWithheldCents")).toBe(totalFedWithheld);
          expect(aggregateStateWithholding(out.kept)).toEqual(expectedStates);
          const second = runOnce(out.kept);
          expect(second.duplicatesDropped).toBe(0);
          expect(second.events).toBe(0);
          expect(second.kept.map((r) => r.id)).toEqual(out.kept.map((r) => r.id));
        };
        if (isDiv) {
          const mk = (id: string, fed: number, fw: number, sw: number, extra?: typeof additionalStates) =>
            Form1099DivSchema.parse({
              id,
              payer: "Synthetic Broker",
              box1aOrdinaryDividendsCents: fed,
              box4FedWithheldCents: fw,
              ...stateFields(sw, "box16StateWithholdingCents"),
              ...(extra ? { additionalStates: extra } : {}),
            });
          const acctRows = accounts.map((a, i) => mk(`div-${i}`, a.federal, a.fedWithheld, a.primaryWithheld));
          const total = mk("div-total", totalFed, totalFedWithheld, summaryPrimary, additionalStates);
          const docIds = makeDocIds([...acctRows, total]);
          const summaries = summaryFlagsFor(total);
          verify(
            acctRows,
            total,
            (rows) => {
              const res = dedupeExtractedRecords(
                { w2s: [], form1099Ints: [], form1099Divs: rows },
                undefined,
                accountIds,
                undefined,
                docIds,
                undefined,
                summaries,
              );
              return { kept: res.form1099Divs, duplicatesDropped: res.duplicatesDropped, events: res.summaryStateWithholdingEvents.length };
            },
            "box1aOrdinaryDividendsCents",
            (r) => Form1099DivSchema.parse(r),
          );
        } else {
          const mk = (id: string, fed: number, fw: number, sw: number, extra?: typeof additionalStates) =>
            Form1099IntSchema.parse({
              id,
              payer: "Synthetic Bank",
              box1InterestCents: fed,
              box4FedWithheldCents: fw,
              ...stateFields(sw, "box17StateWithholdingCents"),
              ...(extra ? { additionalStates: extra } : {}),
            });
          const acctRows = accounts.map((a, i) => mk(`int-${i}`, a.federal, a.fedWithheld, a.primaryWithheld));
          const total = mk("int-total", totalFed, totalFedWithheld, summaryPrimary, additionalStates);
          const docIds = makeDocIds([...acctRows, total]);
          const summaries = summaryFlagsFor(total);
          verify(
            acctRows,
            total,
            (rows) => {
              const res = dedupeExtractedRecords(
                { w2s: [], form1099Ints: rows, form1099Divs: [] },
                undefined,
                accountIds,
                undefined,
                docIds,
                undefined,
                summaries,
              );
              return { kept: res.form1099Ints, duplicatesDropped: res.duplicatesDropped, events: res.summaryStateWithholdingEvents.length };
            },
            "box1InterestCents",
            (r) => Form1099IntSchema.parse(r),
          );
        }
      },
    });
  });

  it("keeps only account income and warns when any non-zero summary state total is lower than account sum", () => {
    const mk = (id: string, box1InterestCents: number, box17StateWithholdingCents: number) =>
      Form1099IntSchema.parse({ id, payer: "Bank", box1InterestCents, state: "CA", box17StateWithholdingCents });
    const [a, b, total] = [mk("a", 10_000, 6_000), mk("b", 20_000, 4_000), mk("total", 30_000, 7_500)];
    const accounts: RecordAccountIds = new WeakMap();
    makeAccounts([a, b], accounts);
    const docs = makeDocIds([a, b, total]);
    const summaries = summaryFlagsFor(total);
    for (const order of permutations([a, b, total])) {
      const out = dedupeExtractedRecords(
        { w2s: [], form1099Ints: order, form1099Divs: [] },
        undefined,
        accounts,
        undefined,
        docs,
        undefined,
        summaries,
      );
      expect(sumBoxes(out.form1099Ints, "box1InterestCents")).toBe(30_000);
      expect(aggregateStateWithholding(out.form1099Ints)).toEqual({ CA: 10_000 });
      expect(out.summaryStateWithholdingEvents.map((e) => e.kind)).toEqual(["conflict"]);
    }
  });

  it("preserves partial summaries with unique state withholding, drops covered partials, and respects distinctByLabel state coverage across permutations", () => {
    const mk = (id: string, box1InterestCents: number, box4FedWithheldCents: number, state: string, box17StateWithholdingCents: number) =>
      Form1099IntSchema.parse({ id, payer: "Bank", box1InterestCents, box4FedWithheldCents, state, box17StateWithholdingCents });
    const [a, b, total] = [mk("a", 10_000, 1_000, "CA", 500), mk("b", 20_000, 2_000, "CA", 500), mk("total", 30_000, 3_000, "CA", 1_000)];
    const [uniquePartial, coveredPartial] = [mk("partial-ny", 30_000, 0, "NY", 4_000), mk("partial-ca", 30_000, 0, "CA", 1_000)];
    const accounts: RecordAccountIds = new WeakMap();
    makeAccounts([a, b], accounts);
    const docs = makeDocIds([a, b, total, uniquePartial, coveredPartial]);
    const summaries = summaryFlagsFor(total, uniquePartial, coveredPartial);
    const runInts = (rows: Form1099Int[], accts = accounts, docMap = docs) =>
      dedupeExtractedRecords({ w2s: [], form1099Ints: rows, form1099Divs: [] }, undefined, accts, undefined, docMap, undefined, summaries);
    for (const order of permutations([a, b, total, uniquePartial])) {
      const rows = runInts(order).form1099Ints;
      expect(sumBoxes(rows, "box1InterestCents")).toBe(30_000);
      expect(aggregateStateWithholding(rows)).toEqual({ CA: 1_000, NY: 4_000 });
    }
    for (const order of permutations([a, b, total, coveredPartial])) {
      expect(runInts(order).form1099Ints.map((r) => r.id)).toEqual(order.filter((r) => r.id === "a" || r.id === "b").map((r) => r.id));
    }
    const [aPoor, aConflict] = [mk("a-poor", 10_000, 1_000, "CA", 0), mk("a-conflict", 10_000, 1_000, "CA", 700)];
    const richAccounts: RecordAccountIds = new WeakMap([
      [a, "****1001"],
      [aPoor, "****1001"],
      [aConflict, "****1001"],
      [b, "****1002"],
    ]);
    const richDocs = makeDocIds([a, aPoor, aConflict, b, total]);
    for (const order of permutations([a, aPoor, b, total])) {
      const out = runInts(order, richAccounts, richDocs);
      expect(out.form1099Ints.some((r) => r.id === "total")).toBe(false);
      expect(aggregateStateWithholding(out.form1099Ints)).toEqual({ CA: 1_000 });
    }
    for (const order of permutations([a, aConflict, b, total])) {
      expect(runInts(order, richAccounts, richDocs).form1099Ints.some((r) => r.id === "total")).toBe(true);
    }
  });
});
