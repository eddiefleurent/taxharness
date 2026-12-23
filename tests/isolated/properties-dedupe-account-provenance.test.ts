import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dedupeExtractedRecords,
  ingestDocuments,
  type RecordAccountIds,
  type RecordDocIds,
  type RecordIdentities,
  type RecordOwners,
  type RecordSummaryFlags,
} from "../../src/pipeline/ingest.js";
import * as streamStage from "../../src/pipeline/stream-stage.js";
import type { PageStageResult } from "../../src/pipeline/types.js";
import { type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../../src/tax/core/schemas.js";
import { makeAccounts, makeDocIds, sumBoxes, summaryFlagsFor } from "../helpers/multi-account-summary.js";

type IntRow = readonly [string, number, string | undefined, string, (string | undefined)?, (string | undefined)?, (boolean | undefined)?];

function runIntDedupe(rows: readonly IntRow[]) {
  const accounts: RecordAccountIds = new WeakMap();
  const docs: RecordDocIds = new WeakMap();
  const owners: RecordOwners = new WeakMap();
  const ids: RecordIdentities = new WeakMap();
  const summaries: RecordSummaryFlags = new WeakMap();
  const records = rows.map(([id, cents, account, doc, owner, identity, summary]) => {
    const record = Form1099IntSchema.parse({ id, payer: "Bank", box1InterestCents: cents });
    if (account) accounts.set(record, account);
    docs.set(record, doc);
    if (owner) owners.set(record, owner);
    if (identity) ids.set(record, identity);
    if (summary) summaries.set(record, true);
    return record;
  });
  return dedupeExtractedRecords({ w2s: [], form1099Ints: records, form1099Divs: [] }, ids, accounts, undefined, docs, owners, summaries);
}

describe("multi-account Total summary deduplication (1099-INT / 1099-DIV)", () => {
  it("negative: a Total row carrying its own accountLast4 is never dropped by this rule", () => {
    const out = runIntDedupe([
      ["a", 10_000, "****4001", "doc-A"],
      ["b", 20_000, "****4002", "doc-A"],
      ["total", 30_000, "****4003", "doc-A", undefined, undefined, true],
    ]);
    expect(out.form1099Ints.map((r) => r.id)).toEqual(["a", "b", "total"]);
    expect(out.duplicatesDropped).toBe(0);
  });

  it("negative: only one numbered account keeps the un-numbered row (isolated from exact dedupe via identities)", () => {
    for (const kind of ["int", "div"] as const) {
      const accountIds: RecordAccountIds = new WeakMap();
      const identities = new WeakMap<object, string>();
      const only =
        kind === "int"
          ? Form1099IntSchema.parse({ id: "only", payer: "Bank", box1InterestCents: 10_000 })
          : Form1099DivSchema.parse({ id: "only", payer: "Broker", box1aOrdinaryDividendsCents: 10_000 });
      const total =
        kind === "int"
          ? Form1099IntSchema.parse({ id: "total", payer: "Bank", box1InterestCents: 10_000 })
          : Form1099DivSchema.parse({ id: "total", payer: "Broker", box1aOrdinaryDividendsCents: 10_000 });
      makeAccounts([only], accountIds, 5001);
      identities.set(only, "page-1");
      identities.set(total, "page-3");
      const out = dedupeExtractedRecords(
        kind === "int"
          ? { w2s: [], form1099Ints: [only as Form1099Int, total as Form1099Int], form1099Divs: [] }
          : { w2s: [], form1099Ints: [], form1099Divs: [only as Form1099Div, total as Form1099Div] },
        identities,
        accountIds,
        undefined,
        makeDocIds([only, total]),
        undefined,
        summaryFlagsFor(total),
      );
      expect(out.duplicatesDropped).toBe(0);
      expect([...out.form1099Ints, ...out.form1099Divs].map((r) => r.id)).toEqual(["only", "total"]);
    }
  });

  it("negative: different payer keeps the un-numbered row even when amounts sum exactly", () => {
    const accountIds: RecordAccountIds = new WeakMap();
    const a = Form1099DivSchema.parse({ id: "a", payer: "Broker One", box1aOrdinaryDividendsCents: 10_000 });
    const b = Form1099DivSchema.parse({ id: "b", payer: "Broker One", box1aOrdinaryDividendsCents: 20_000 });
    const total = Form1099DivSchema.parse({ id: "total", payer: "Broker Two", box1aOrdinaryDividendsCents: 30_000 });
    makeAccounts([a, b], accountIds, 6001);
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
  });

  it("negative: zero-amount Total, conflicting ownerHint, and unmatched stateCode are kept", () => {
    {
      const out = runIntDedupe([
        ["a", 0, "****7001", "doc-A"],
        ["b", 0, "****7002", "doc-A"],
        ["total", 0, undefined, "doc-A", undefined, undefined, true],
      ]);
      expect(out.form1099Ints.map((r) => r.id)).toEqual(["a", "b", "total"]);
    }
    {
      const accountIds: RecordAccountIds = new WeakMap();
      const a = Object.assign(Form1099IntSchema.parse({ id: "a", payer: "Bank", box1InterestCents: 10_000 }), { ownerHint: "primary" });
      const b = Object.assign(Form1099IntSchema.parse({ id: "b", payer: "Bank", box1InterestCents: 20_000 }), { ownerHint: "primary" });
      const total = Object.assign(Form1099IntSchema.parse({ id: "total", payer: "Bank", box1InterestCents: 30_000 }), {
        ownerHint: "spouse",
      });
      makeAccounts([a, b], accountIds, 8001);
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
    }
    {
      const accountIds: RecordAccountIds = new WeakMap();
      const a = Object.assign(Form1099IntSchema.parse({ id: "a", payer: "Bank", box1InterestCents: 10_000 }), { ownerHint: "primary" });
      const b = Object.assign(Form1099IntSchema.parse({ id: "b", payer: "Bank", box1InterestCents: 20_000 }), { ownerHint: "joint" });
      const total = Form1099IntSchema.parse({ id: "total", payer: "Bank", box1InterestCents: 30_000 });
      makeAccounts([a, b], accountIds, 8101);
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
    }
    {
      const accountIds: RecordAccountIds = new WeakMap();
      const a = Form1099IntSchema.parse({ id: "a", payer: "Bank", box1InterestCents: 10_000 });
      const b = Form1099IntSchema.parse({ id: "b", payer: "Bank", box1InterestCents: 20_000 });
      const total = Object.assign(Form1099IntSchema.parse({ id: "total", payer: "Bank", box1InterestCents: 30_000 }), { stateCode: "CA" });
      makeAccounts([a, b], accountIds, 9001);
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
    }
  });

  it("P1-1: cross-document provenance never drops — $100+$200 in doc-A keeps unnumbered $300 in doc-B (INT and DIV)", () => {
    for (const kind of ["int", "div"] as const) {
      const accountIds: RecordAccountIds = new WeakMap();
      const docIds: RecordDocIds = new WeakMap();
      const mkInt = (id: string, cents: number) => Form1099IntSchema.parse({ id, payer: "Bank", box1InterestCents: cents });
      const mkDiv = (id: string, cents: number) => Form1099DivSchema.parse({ id, payer: "Broker", box1aOrdinaryDividendsCents: cents });
      const mk = kind === "int" ? mkInt : mkDiv;
      const a = mk("a", 10_000);
      const b = mk("b", 20_000);
      const otherDoc = mk("spouse-other-doc", 30_000);
      makeAccounts([a, b], accountIds, 1101);
      makeDocIds([a, b], docIds, "doc-A");
      makeDocIds([otherDoc], docIds, "doc-B");
      const input =
        kind === "int"
          ? { w2s: [], form1099Ints: [a as Form1099Int, b as Form1099Int, otherDoc as Form1099Int], form1099Divs: [] }
          : { w2s: [], form1099Ints: [], form1099Divs: [a as Form1099Div, b as Form1099Div, otherDoc as Form1099Div] };
      const out = dedupeExtractedRecords(input, undefined, accountIds, undefined, docIds, undefined, summaryFlagsFor(otherDoc));
      expect([...out.form1099Ints, ...out.form1099Divs].map((r) => r.id)).toEqual(["a", "b", "spouse-other-doc"]);
      expect(out.duplicatesDropped).toBe(0);
    }
  });

  it("P1-1: unknown/absent document provenance never drops, even with an exact same-payer sum", () => {
    const accountIds: RecordAccountIds = new WeakMap();
    const a = Form1099IntSchema.parse({ id: "a", payer: "Bank", box1InterestCents: 10_000 });
    const b = Form1099IntSchema.parse({ id: "b", payer: "Bank", box1InterestCents: 20_000 });
    const total = Form1099IntSchema.parse({ id: "total", payer: "Bank", box1InterestCents: 30_000 });
    makeAccounts([a, b], accountIds, 1201);
    const summaries = summaryFlagsFor(total);
    const noMap = dedupeExtractedRecords(
      { w2s: [], form1099Ints: [a, b, total], form1099Divs: [] },
      undefined,
      accountIds,
      undefined,
      undefined,
      undefined,
      summaries,
    );
    expect(noMap.form1099Ints.map((r) => r.id)).toEqual(["a", "b", "total"]);
    const partial = makeDocIds([a, b]);
    const partialOut = dedupeExtractedRecords(
      { w2s: [], form1099Ints: [a, b, total], form1099Divs: [] },
      undefined,
      accountIds,
      undefined,
      partial,
      undefined,
      summaries,
    );
    expect(partialOut.form1099Ints.map((r) => r.id)).toEqual(["a", "b", "total"]);
    const nativeSources = new Map<object, { documentIndex: number; pageIndex: number; kind: string }>([
      [a, { documentIndex: 0, pageIndex: 0, kind: "1099_int" }],
      [b, { documentIndex: 0, pageIndex: 1, kind: "1099_int" }],
      [total, { documentIndex: 1, pageIndex: 0, kind: "1099_int" }],
    ]);
    const viaMap = dedupeExtractedRecords(
      { w2s: [], form1099Ints: [a, b, total], form1099Divs: [] },
      undefined,
      accountIds,
      nativeSources,
      undefined,
      undefined,
      summaries,
    );
    expect(viaMap.form1099Ints.map((r) => r.id)).toEqual(["a", "b", "total"]);
  });

  it("P1-1: conflicting owner metadata from the owners WeakMap never drops", () => {
    const out = runIntDedupe([
      ["a", 10_000, "****1301", "doc-A", "primary"],
      ["b", 20_000, "****1302", "doc-A", "primary"],
      ["total", 30_000, undefined, "doc-A", "spouse", undefined, true],
    ]);
    expect(out.form1099Ints.map((r) => r.id)).toEqual(["a", "b", "total"]);
  });

  it("P1-2: two unnumbered rows matching the exact sum in the same doc are ambiguous — neither is dropped", () => {
    const out = runIntDedupe([
      ["a", 10_000, "****1401", "doc-A"],
      ["b", 20_000, "****1402", "doc-A"],
      ["total-1", 30_000, undefined, "doc-A", undefined, "page-total-1", true],
      ["total-2", 30_000, undefined, "doc-A", undefined, "page-total-2", true],
    ]);
    expect(out.form1099Ints.map((r) => r.id)).toEqual(["a", "b", "total-1", "total-2"]);
    expect(out.duplicatesDropped).toBe(0);
  });

  it("P1-2: a repeated accountLast4 among numbered rows aborts the drop for that group", () => {
    const out = runIntDedupe([
      ["a", 10_000, "****1001", "doc-A"],
      ["b", 20_000, "****1001", "doc-A"],
      ["c", 40_000, "****1003", "doc-A"],
      ["total", 70_000, undefined, "doc-A", undefined, undefined, true],
    ]);
    expect(out.form1099Ints.map((r) => r.id)).toEqual(["a", "b", "c", "total"]);
    expect(out.duplicatesDropped).toBe(0);
  });

  it("P2 #3: cross-page identical non-native INT copies with the same verified account collapse despite distinct identities", () => {
    const accountIds: RecordAccountIds = new WeakMap();
    const identities: RecordIdentities = new WeakMap();
    const boxes = { box1InterestCents: 12_345, box2EarlyWithdrawalPenaltyCents: 100, box3UsTreasuryInterestCents: 200 };
    const first = Form1099IntSchema.parse({ id: "int-first", payer: "Bank", ...boxes });
    const second = Form1099IntSchema.parse({ id: "int-second", payer: "Bank", ...boxes });
    accountIds.set(first, "****3001");
    accountIds.set(second, "****3001");
    identities.set(first, "page-1");
    identities.set(second, "page-2");
    const out = dedupeExtractedRecords({ w2s: [], form1099Ints: [first, second], form1099Divs: [] }, identities, accountIds);
    expect(out.form1099Ints.map((r) => r.id)).toEqual(["int-first"]);
    expect(out.duplicatesDropped).toBe(1);
  });
  it("P2 #4: two identical explicitly-flagged unnumbered $300 rows (no artificial distinct identities) are both dropped as summary copies — no double count", () => {
    for (const kind of ["int", "div"] as const) {
      const accountIds: RecordAccountIds = new WeakMap();
      const mkInt = (id: string, cents: number) => Form1099IntSchema.parse({ id, payer: "Bank", box1InterestCents: cents });
      const mkDiv = (id: string, cents: number) => Form1099DivSchema.parse({ id, payer: "Broker", box1aOrdinaryDividendsCents: cents });
      const mk = kind === "int" ? mkInt : mkDiv;
      const a = mk("a", 10_000);
      const b = mk("b", 20_000);
      const total1 = mk("total-1", 30_000);
      const total2 = mk("total-2", 30_000);
      makeAccounts([a, b], accountIds, 5001);
      const docIds = makeDocIds([a, b, total1, total2]);
      const input =
        kind === "int"
          ? { w2s: [], form1099Ints: [a as Form1099Int, b as Form1099Int, total1 as Form1099Int, total2 as Form1099Int], form1099Divs: [] }
          : { w2s: [], form1099Ints: [], form1099Divs: [a as Form1099Div, b as Form1099Div, total1 as Form1099Div, total2 as Form1099Div] };
      const out = dedupeExtractedRecords(input, undefined, accountIds, undefined, docIds, undefined, summaryFlagsFor(total1, total2));
      expect([...out.form1099Ints, ...out.form1099Divs].map((r) => r.id)).toEqual(["a", "b"]);
      expect(out.duplicatesDropped).toBe(2);
    }
  });
  it("P1 #2: an owner conflict hidden by exact dedupe of a numbered duplicate still makes the group ambiguous", () => {
    const out = runIntDedupe([
      ["a-primary", 10_000, "****6001", "doc-A", "primary"],
      ["a-spouse", 10_000, "****6001", "doc-A", "spouse"],
      ["b", 20_000, "****6002", "doc-A", "primary"],
      ["total", 30_000, undefined, "doc-A", "primary", undefined, true],
    ]);
    expect(out.form1099Ints.map((r) => r.id)).toEqual(["a-primary", "a-spouse", "b", "total"]);
  });
  it("P2 #4: placeholder payer names are excluded from multi-account summary inference", () => {
    for (const kind of ["int", "div"] as const) {
      for (const placeholder of ["Unknown payer", "unknown", "N/A", "None", " "]) {
        const accountIds: RecordAccountIds = new WeakMap();
        const mkInt = (id: string, cents: number) => Form1099IntSchema.parse({ id, payer: placeholder, box1InterestCents: cents });
        const mkDiv = (id: string, cents: number) =>
          Form1099DivSchema.parse({ id, payer: placeholder, box1aOrdinaryDividendsCents: cents });
        const mk = kind === "int" ? mkInt : mkDiv;
        const a = mk("a", 10_000);
        const b = mk("b", 20_000);
        const total = mk("total", 30_000);
        makeAccounts([a, b], accountIds, 7001);
        const docIds = makeDocIds([a, b, total]);
        const input =
          kind === "int"
            ? { w2s: [], form1099Ints: [a as Form1099Int, b as Form1099Int, total as Form1099Int], form1099Divs: [] }
            : { w2s: [], form1099Ints: [], form1099Divs: [a as Form1099Div, b as Form1099Div, total as Form1099Div] };
        const out = dedupeExtractedRecords(input, undefined, accountIds, undefined, docIds, undefined, summaryFlagsFor(total));
        expect([...out.form1099Ints, ...out.form1099Divs].map((r) => r.id)).toEqual(["a", "b", "total"]);
        expect(out.duplicatesDropped).toBe(0);
      }
    }
  });

  it("P1 #1/#2: Doc B's $300 total drops before cross-document dedupe removes its duplicate 1111 copy", () => {
    const out = runIntDedupe([
      ["docA-1111", 10_000, "****1111", "doc-A"],
      ["docB-1111", 10_000, "****1111", "doc-B"],
      ["docB-2222", 20_000, "****2222", "doc-B"],
      ["docB-total", 30_000, undefined, "doc-B", undefined, undefined, true],
    ]);
    expect(out.form1099Ints.map((r) => r.id)).toEqual(["docA-1111", "docB-2222"]);
    expect(sumBoxes(out.form1099Ints, "box1InterestCents")).toBe(30_000);
  });

  it("P2 #4: an explicitly-flagged $300 total plus a separate unflagged $300 account stays ambiguous — none dropped as summary", () => {
    const out = runIntDedupe([
      ["a", 10_000, "****1501", "doc-A"],
      ["b", 20_000, "****1502", "doc-A"],
      ["legit", 30_000, undefined, "doc-A", undefined, "page-legit"],
      ["total", 30_000, undefined, "doc-A", undefined, "page-total", true],
    ]);
    expect(out.form1099Ints.map((r) => r.id)).toEqual(["a", "b", "legit", "total"]);
    expect(out.duplicatesDropped).toBe(0);
  });

  it("P1 #2: unknown-owner duplicate does not hide a primary owner conflicting with spouse $300", () => {
    const out = runIntDedupe([
      ["unknown-1111", 10_000, "****1111", "doc-A"],
      ["primary-1111", 10_000, "****1111", "doc-A", "primary"],
      ["unknown-2222", 20_000, "****2222", "doc-A"],
      ["spouse-total", 30_000, undefined, "doc-A", "spouse", undefined, true],
    ]);
    expect(out.form1099Ints.map((r) => r.id)).toEqual(["primary-1111", "unknown-2222", "spouse-total"]);
  });

  it("keeps two distinct Form 1099-DIV accounts with matching payer and amounts separate", () => {
    const accountIds: RecordAccountIds = new WeakMap();
    const identities: RecordIdentities = new WeakMap();
    const boxes = { box1aOrdinaryDividendsCents: 150_000, box1bQualifiedDividendsCents: 100_000 };
    const acctA = Form1099DivSchema.parse({ id: "div-1001", payer: "Broker", ...boxes });
    const acctB = Form1099DivSchema.parse({ id: "div-2002", payer: "Broker", ...boxes });
    accountIds.set(acctA, "****1001");
    accountIds.set(acctB, "****2002");
    identities.set(acctA, "same-page");
    identities.set(acctB, "same-page");
    const out = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [acctA, acctB] }, identities, accountIds);
    expect(out.form1099Divs.map((r) => r.id)).toEqual(["div-1001", "div-2002"]);
    expect(sumBoxes(out.form1099Divs, "box1aOrdinaryDividendsCents")).toBe(300_000);
    expect(out.duplicatesDropped).toBe(0);
  });

  it("collapses duplicate Form 1099-DIV copies with the same accountLast4 across distinct PDF pages", () => {
    const accountIds: RecordAccountIds = new WeakMap();
    const identities: RecordIdentities = new WeakMap();
    const boxes = { box1aOrdinaryDividendsCents: 250_000, box1bQualifiedDividendsCents: 200_000 };
    const first = Form1099DivSchema.parse({ id: "div-page-1", payer: "Broker", ...boxes });
    const second = Form1099DivSchema.parse({ id: "div-page-2", payer: "Broker", ...boxes });
    accountIds.set(first, "****3001");
    accountIds.set(second, "  ****3001  ");
    identities.set(first, "page-1");
    identities.set(second, "page-2");
    const out = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [first, second] }, identities, accountIds);
    expect(out.form1099Divs.map((r) => r.id)).toEqual(["div-page-1"]);
    expect(sumBoxes(out.form1099Divs, "box1aOrdinaryDividendsCents")).toBe(250_000);
    expect(out.duplicatesDropped).toBe(1);
  });

  it("falls back to identityKey for Form 1099-DIV when accountIds is absent or whitespace-only", () => {
    const accountIds: RecordAccountIds = new WeakMap();
    const identities: RecordIdentities = new WeakMap();
    const first = Form1099DivSchema.parse({ id: "div-ws-1", payer: "Broker", box1aOrdinaryDividendsCents: 120_000 });
    const second = Form1099DivSchema.parse({ id: "div-ws-2", payer: "Broker", box1aOrdinaryDividendsCents: 120_000 });
    accountIds.set(first, "   ");
    identities.set(first, "page-1");
    identities.set(second, "page-2");
    const out = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [first, second] }, identities, accountIds);
    expect(out.form1099Divs.map((r) => r.id)).toEqual(["div-ws-1", "div-ws-2"]);
    expect(out.duplicatesDropped).toBe(0);
  });
});

describe("ingestDocuments statementMeta.uniqueAccount registration for Form 1099-DIV", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeDivPageResult(
    pageIndex: number,
    pageIdentity: string,
    records: Form1099Div[],
    uniqueAccount: string | null,
    lifecycle: "normal" | "corrected" | "superseded_original" = "normal",
  ): PageStageResult {
    return {
      audit: {
        filename: "statement.pdf",
        pageIndex,
        triage: { formType: "1099_div", formTypeConfidence: 1, route: "primary", model: "stub", costUsd: 0 },
        skippedAsNoise: false,
        outcome: "records_extracted",
        modelUsed: "stub",
        escalated: false,
        recordsExtracted: records.length,
        totalCostUsd: 0,
        telemetry: [],
      },
      telemetry: [],
      disagreements: [],
      importWarnings: [],
      unsupportedForms: [],
      records: { kind: "1099_div", records },
      pageIdentity,
      statementMeta: { lifecycle, account: null, uniqueAccount, recipient: null, ownerHint: null, continuation: false },
      pagesNeedingReview: 0,
      costUsd: 0,
      extractedPage: null,
    };
  }

  async function ingestPreparedDivPages(pages: readonly PageStageResult[]) {
    vi.spyOn(streamStage, "prepareAndRunPages").mockResolvedValueOnce({
      work: pages.map((_, pageIndex) => ({ filename: "statement.pdf", documentIndex: 0, pageIndex, page: "", isPdf: true })),
      results: [...pages],
      pdfFilenames: new Map([[0, "statement.pdf"]]),
      priorReturnWarnings: [],
      priorReturnAudit: [],
    });
    return ingestDocuments([], "div-unique-account", 2025, {
      decisionsConfig: { apiKey: "" },
      extractorConfig: { apiKey: "" },
      filingStatus: "single",
      state: "none",
    });
  }

  it("attaches statementMeta.uniqueAccount for single-record 1099-DIV batches so same accounts collapse and distinct accounts stay separate", async () => {
    const sameA = Form1099DivSchema.parse({ id: "same-1", payer: "Broker", box1aOrdinaryDividendsCents: 250_000 });
    const sameB = Form1099DivSchema.parse({ id: "same-2", payer: "Broker", box1aOrdinaryDividendsCents: 250_000 });
    const collapsed = await ingestPreparedDivPages([
      makeDivPageResult(0, "page-1", [sameA], "****4401"),
      makeDivPageResult(1, "page-2", [sameB], "****4401"),
    ]);
    expect(collapsed.taxInput.form1099Divs.map((r) => r.id)).toEqual(["same-1"]);
    expect(collapsed.duplicatesDropped).toBe(1);

    const distinctA = Form1099DivSchema.parse({ id: "distinct-1", payer: "Broker", box1aOrdinaryDividendsCents: 150_000 });
    const distinctB = Form1099DivSchema.parse({ id: "distinct-2", payer: "Broker", box1aOrdinaryDividendsCents: 150_000 });
    const keptSeparate = await ingestPreparedDivPages([
      makeDivPageResult(0, "same-page", [distinctA], "****4401"),
      makeDivPageResult(1, "same-page", [distinctB], "****4402"),
    ]);
    expect(keptSeparate.taxInput.form1099Divs.map((r) => r.id)).toEqual(["distinct-1", "distinct-2"]);
    expect(sumBoxes(keptSeparate.taxInput.form1099Divs, "box1aOrdinaryDividendsCents")).toBe(300_000);
    expect(keptSeparate.duplicatesDropped).toBe(0);
  });

  it("does not assign statementMeta.uniqueAccount to multi-record 1099-DIV batches or superseded_original pages", async () => {
    const multiA = Form1099DivSchema.parse({ id: "multi-1", payer: "Broker", box1aOrdinaryDividendsCents: 100_000 });
    const multiB = Form1099DivSchema.parse({ id: "multi-2", payer: "Broker", box1aOrdinaryDividendsCents: 100_000 });
    const multiOut = await ingestPreparedDivPages([makeDivPageResult(0, "page-multi", [multiA, multiB], "****5501")]);
    expect(multiOut.taxInput.form1099Divs.map((r) => r.id)).toEqual(["multi-1", "multi-2"]);
    expect(multiOut.duplicatesDropped).toBe(0);

    const superseded = Form1099DivSchema.parse({ id: "sup-1", payer: "Broker", box1aOrdinaryDividendsCents: 100_000 });
    const active = Form1099DivSchema.parse({ id: "active-2", payer: "Broker", box1aOrdinaryDividendsCents: 100_000 });
    const supOut = await ingestPreparedDivPages([
      makeDivPageResult(0, "page-sup-1", [superseded], "****5501", "superseded_original"),
      makeDivPageResult(1, "page-active-2", [active], "****5501", "normal"),
    ]);
    expect(supOut.taxInput.form1099Divs.map((r) => r.id)).toEqual(["active-2"]);
    expect(supOut.duplicatesDropped).toBe(0);
  });
});
