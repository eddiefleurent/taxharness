import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { mergeSubmittedLots } from "../../src/mcp/submit/capital.js";
import {
  capitalLotSupersessionScope,
  collectSupersedingCorrectedLotScopes,
  demotePriorCorrectedLifecycles,
  hasCompatibleCorrectedScope,
} from "../../src/pipeline/corrected-supersession.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import { type CapitalLot, CapitalLotSchema } from "../../src/tax/core/schemas.js";
import { draftOf } from "./helpers-corrected-supersession.js";

interface Statement {
  broker?: string;
  source?: "1099-b" | "crypto";
  owner?: "primary" | "spouse" | "joint";
  ownerHint?: string;
  account?: string | null;
  recipient?: string | null;
  granted?: string;
  exercised?: string;
  lifecycle?: "corrected" | "normal";
}

type EventRecord = Pick<Statement, "broker" | "source" | "owner" | "granted" | "exercised">;

const eventDates = (record: EventRecord) => ({ dateGranted: record.granted, dateExercised: record.exercised });

function entryOf(statement: Statement, pageIndex: number) {
  const { account = null, recipient = null, ownerHint, lifecycle = "corrected", ...rest } = statement;
  const data: EventRecord = { broker: "Fidelity", ...rest };
  return { data, meta: { lifecycle, account, recipient, ownerHint, documentIndex: 1, pageIndex } };
}

function demotedFlags(prior: readonly Statement[], incoming: readonly Statement[], byDate = false): boolean[] {
  const existing = prior.map(entryOf);
  demotePriorCorrectedLifecycles(existing, incoming.map(entryOf), "", byDate ? eventDates : undefined);
  return existing.map((entry, index) => (prior[index]?.lifecycle ?? "corrected") === "corrected" && entry.meta.lifecycle === "normal");
}

const FIXTURES: readonly [string, Statement, Statement, boolean][] = [
  ["same account", { account: "ACCT-10001234" }, { account: "ACCT-10001234" }, true],
  ["account letter case", { account: "ACCT-10001234" }, { account: "acct-10001234" }, true],
  ["distinct full accounts", { account: "ACCT-10001234" }, { account: "ACCT-10005678" }, false],
  ["distinct full accounts sharing last four", { account: "ACCT-10001234" }, { account: "ACCT-20001234" }, false],
  ["prior masked account", { account: "xxxx1234" }, { account: "ACCT-10001234" }, true],
  ["incoming last four only", { account: "ACCT-10001234" }, { account: "1234" }, true],
  ["masked account with other last four", { account: "****5678" }, { account: "ACCT-10001234" }, false],
  ["same tokenized account", { account: "<account_1a2b3c4d>" }, { account: "<account_1a2b3c4d>" }, true],
  ["distinct tokenized accounts", { account: "<account_1a2b3c4d>" }, { account: "<account_9f8e7d6c>" }, false],
  ["tokenized against last four", { account: "<account_1a2b1234>" }, { account: "1234" }, false],
  ["accountless prior", {}, { account: "ACCT-10001234" }, true],
  ["accountless incoming", { account: "ACCT-10001234" }, {}, true],
  ["accountless on both sides", {}, {}, true],
  ["broker alias", { broker: "Fidelity Investments" }, { broker: "Fidelity" }, true],
  ["other broker", { broker: "Schwab" }, { broker: "Fidelity" }, false],
  ["blank broker", { broker: "" }, { broker: "" }, false],
  ["crypto against securities", { source: "crypto" }, { source: "1099-b" }, false],
  ["same owner", { owner: "spouse" }, { owner: "spouse" }, true],
  ["cross owner", { owner: "primary", account: "1234" }, { owner: "spouse", account: "1234" }, false],
  ["owner missing on one side", { owner: "primary" }, {}, true],
  ["conflicting owner hints", { ownerHint: "primary" }, { ownerHint: "spouse" }, false],
  ["owner hint missing on one side", { ownerHint: "primary" }, {}, true],
  ["conflicting recipients", { recipient: "pat" }, { recipient: "sam" }, false],
  ["recipient missing on one side", { recipient: "pat" }, {}, true],
  ["same token kind, other person", { recipient: "<name_11111111>" }, { recipient: "<name_22222222>" }, false],
  ["different token kinds", { recipient: "<name_11111111>" }, { recipient: "<ssn_22222222>" }, true],
  ["prior is not corrected", { lifecycle: "normal" }, {}, false],
  ["incoming is not corrected", {}, { lifecycle: "normal" }, false],
];

const DATE_FIXTURES: readonly [string, Statement, Statement, boolean][] = [
  ["same event", { granted: "2020-01-02", exercised: "2025-03-04" }, { granted: "2020-01-02", exercised: "2025-03-04" }, true],
  ["date formats", { granted: "01/02/2020" }, { granted: "2020/1/2" }, true],
  ["other grant", { granted: "2020-01-02", exercised: "2025-03-04" }, { granted: "2021-01-02", exercised: "2025-03-04" }, false],
  ["other exercise", { granted: "2020-01-02", exercised: "2025-03-04" }, { granted: "2020-01-02", exercised: "2025-04-04" }, false],
  ["prior grant missing", { exercised: "2025-03-04" }, { granted: "2020-01-02", exercised: "2025-03-04" }, true],
  ["incoming exercise missing", { granted: "2020-01-02", exercised: "2025-03-04" }, { granted: "2020-01-02" }, true],
  ["complementary dates", { granted: "2020-01-02" }, { exercised: "2025-03-04" }, true],
  ["missing grant, other exercise", { exercised: "2025-03-04" }, { granted: "2020-01-02", exercised: "2025-04-04" }, false],
  ["no dates on prior", {}, { granted: "2020-01-02", exercised: "2025-03-04" }, true],
  ["unreadable date text", { granted: "any" }, { granted: "2020-01-02" }, false],
  ["same event, other account", { granted: "2020-01-02", account: "1234" }, { granted: "2020-01-02", account: "5678" }, false],
];

const dateArb = fc.constantFrom(undefined, "", "2020-01-02", "01/02/2020", "2021-05-06", "any", "missing");
const statementArb: fc.Arbitrary<Statement> = fc.record({
  broker: fc.constantFrom("Fidelity", "Fidelity Investments", "Schwab", "..."),
  source: fc.constantFrom("1099-b" as const, "crypto" as const),
  owner: fc.constantFrom(undefined, "primary" as const, "spouse" as const),
  ownerHint: fc.constantFrom(undefined, "primary", "spouse"),
  account: fc.constantFrom(null, "1234", "xxxx1234", "ACCT-10001234", "ACCT-20001234", "5678", "<account_1a2b3c4d>"),
  recipient: fc.constantFrom(null, "pat", "sam", "<name_11111111>", "<name_22222222>", "<ssn_33333333>"),
  granted: dateArb,
  exercised: dateArb,
  lifecycle: fc.constantFrom("corrected" as const, "corrected" as const, "normal" as const),
});
const batchArb = fc.array(statementArb, { minLength: 1, maxLength: 12 });

function lot(id: string, accountId: string | undefined, proceedsCents: number): CapitalLot {
  return CapitalLotSchema.parse({
    id,
    source: "1099-b",
    broker: "Fidelity",
    description: "ACME",
    dateAcquired: "2024-01-10",
    dateSold: "2025-03-15",
    proceedsCents,
    costBasisCents: 8_000,
    washSaleDisallowedCents: 0,
    term: "long",
    covered: true,
    reportedOn1099B: true,
    corrected: true,
    ...(accountId ? { accountId } : {}),
  });
}

function mergeOnEverySurface(prior: CapitalLot[], incoming: CapitalLot[]): Record<string, number[]> {
  const proceeds = (lots: readonly { proceedsCents: number }[] | undefined) =>
    (lots ?? []).map((entry) => entry.proceedsCents).sort((a, b) => a - b);
  const draft = mergeDraftBatch(
    { taxInput: draftOf({ capitalLots: prior }), audit: [], fileKeys: ["first.csv"], importWarnings: [], totalCostUsd: 0 },
    { taxInput: draftOf({ capitalLots: incoming }), fileKeys: ["second.csv"] },
  );
  const submitted = mergeSubmittedLots(prior, incoming, [
    { pathDigest: "doc-2", pageNumber: 1, counts: { capitalLots: incoming.length }, extracted: incoming, findings: [] },
  ]);
  const sink = createStructuredIngestSink({
    taxYear: 2025,
    importWarnings: [],
    sources: new WeakMap(),
    pdfSources: new WeakMap(),
    lifecycles: new WeakMap(),
    accountIds: new WeakMap(),
  });
  sink.capitalLots.push(...incoming);
  const ingested = mergeStructuredIngest({ capitalLots: prior }, sink, [], { taxYear: 2025, filingStatus: "mfj", state: "none" });
  return {
    draft: proceeds(draft.taxInput.capitalLots),
    submitted: proceeds(submitted.lots),
    ingested: proceeds(draftOf({ capitalLots: ingested.merged.capitalLots as CapitalLot[] }).capitalLots),
  };
}

function caseFoldingCalls(run: () => void): number {
  const original = String.prototype.toLowerCase;
  let calls = 0;
  const replace = (value: () => string) =>
    Object.defineProperty(String.prototype, "toLowerCase", { value, configurable: true, writable: true });
  replace(function (this: string) {
    calls += 1;
    return original.call(this);
  });
  try {
    run();
  } finally {
    replace(original);
  }
  return calls;
}

function expectLinearWork(workOf: (count: number) => number): void {
  const small = workOf(250);
  const large = workOf(2_000);
  expect(small).toBeGreaterThan(0);
  expect(large / small).toBeLessThan(9);
}

describe("corrected supersession scope index", () => {
  it.each(FIXTURES)("demotes by scope in both directions: %s", (_name, prior, incoming, expected) => {
    expect(demotedFlags([prior], [incoming])).toEqual([expected]);
    expect(demotedFlags([incoming], [prior])).toEqual([expected]);
  });

  it.each(DATE_FIXTURES)("demotes by event date in both directions: %s", (_name, prior, incoming, expected) => {
    expect(demotedFlags([prior], [incoming], true)).toEqual([expected]);
    expect(demotedFlags([incoming], [prior], true)).toEqual([expected]);
  });

  it("property: a batch demotes exactly the union of what each incoming record demotes alone", () => {
    fc.assert(
      fc.property(batchArb, batchArb, fc.boolean(), (prior, incoming, byDate) => {
        const alone = incoming.map((entry) => demotedFlags(prior, [entry], byDate));
        const union = prior.map((_, index) => alone.some((flags) => flags[index]));
        expect(demotedFlags(prior, incoming, byDate)).toEqual(union);
        expect(demotedFlags(prior, [...incoming].reverse(), byDate)).toEqual(union);
      }),
      { numRuns: 300 },
    );
  });

  it("property: pairwise supersession between corrected records is symmetric", () => {
    fc.assert(
      fc.property(statementArb, statementArb, fc.boolean(), (left, right, byDate) => {
        expect(demotedFlags([left], [right], byDate)).toEqual(demotedFlags([right], [left], byDate));
      }),
      { numRuns: 500 },
    );
  });

  it("replaces only the re-corrected account on every merge surface", () => {
    const x = "ACCT-10001234";
    const y = "ACCT-10005678";
    const prior = [lot("x1", x, 10_000), lot("x2", x, 20_000), lot("y1", y, 40_000)];
    const incoming = [lot("n1", x, 10_000), lot("n2", x, 30_000), lot("n3", y, 40_000)];
    const expected = [10_000, 30_000, 40_000];
    expect(mergeOnEverySurface(prior, incoming)).toEqual({ draft: expected, submitted: expected, ingested: expected });
  });

  it("does linear work demoting thousands of accounts under one broker", () => {
    expectLinearWork((count) => {
      const prior = Array.from({ length: count }, (_, i) => ({ account: `ACCT-${10_000_000 + i}` }));
      const incoming = Array.from({ length: count }, (_, i) => ({ account: `ACCT-${10_000_000 + count / 2 + i}` }));
      let demoted = 0;
      const work = caseFoldingCalls(() => {
        demoted = demotedFlags(prior, incoming).filter(Boolean).length;
      });
      expect(demoted).toBe(count / 2);
      return work;
    });
  });

  it("does linear work demoting thousands of dated events for one corporation", () => {
    expectLinearWork((count) => {
      const events = (offset: number) =>
        Array.from({ length: count }, (_, i) => ({ account: `ACCT-${10_000_000 + offset + i}`, granted: "2020-01-02" }));
      let demoted = 0;
      const work = caseFoldingCalls(() => {
        demoted = demotedFlags(events(0), events(count / 2), true).filter(Boolean).length;
      });
      expect(demoted).toBe(count / 2);
      return work;
    });
  });

  it("does linear work matching thousands of lots against superseding scopes", () => {
    expectLinearWork((count) => {
      const lots = Array.from({ length: count }, (_, i) => ({ broker: "Fidelity", accountId: `ACCT-${10_000_000 + i}` }));
      let matched = 0;
      const work = caseFoldingCalls(() => {
        const scopes = collectSupersedingCorrectedLotScopes({
          existingCountByKey: new Map(),
          incoming: lots.slice(count / 2),
          keyOf: (entry) => entry.accountId,
          parsedOf: (entry) => entry,
          isCorrected: () => true,
        });
        matched = lots.filter((entry) => hasCompatibleCorrectedScope(capitalLotSupersessionScope(entry), scopes)).length;
      });
      expect(matched).toBe(count / 2);
      return work;
    });
  });
});
