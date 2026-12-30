import { describe, expect, it } from "vitest";
import {
  type CopySupersessionOptions,
  mergeLineageAncestors,
  mergeSameDocDisjointStates,
  type StateLocalSnapshot,
  supersedeSameDocCopies,
} from "../../src/pipeline/copy-supersession.js";
import type {
  RecordAccountIds,
  RecordDocIdSets,
  RecordDocIds,
  RecordLifecycleLike,
  RecordMergeLineage,
  RecordOwners,
  RecordSummaryFlags,
} from "../../src/pipeline/types.js";
import { runProperty } from "../helpers/property-harness.js";

type OracleRow = readonly [state: string, withheld: number, income: number];

interface OracleRecord {
  id: string;
  fedKey: string;
  owner: string;
  state: string;
  stateWages: number;
  stateWithheld: number;
  additionalStates: Array<{ state: string; withheldCents: number; incomeCents?: number }>;
  locals: number[];
  locality: string;
  isSummary?: boolean;
  accountLast4?: string;
  sourceDocId?: string;
}

const STATES = ["", "CA", "NY", "NJ", "CT", "TX", "FL", "WA", "OR", "MA", "PA", "IL", "OH"];
const NON_EMPTY_STATES = STATES.slice(1);
const ACCOUNTS = ["", "", "", "1001", "2002", "3003"];
const DOC_POOLS = [[], ["doc:0"], ["doc:1"], ["doc:0", "doc:1"], ["doc:1", "doc:2"]];
const LIFECYCLES: Array<string | undefined> = [undefined, "", "normal", "corrected", "superseded_original"];
const RECIPIENTS = ["", "", "alice", "bob"];

function oracleNormState(s: string): string {
  return s.trim().toUpperCase();
}

function oracleSortedAdd(rows: ReadonlyArray<{ state: string; withheldCents: number; incomeCents?: number }>): OracleRow[] {
  return rows
    .map((r): OracleRow => [oracleNormState(r.state), r.withheldCents, r.incomeCents ?? 0])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1] || a[2] - b[2]));
}

function oracleWeight(r: OracleRecord): number {
  const rows = oracleSortedAdd(r.additionalStates);
  const amounts = [r.stateWages, r.stateWithheld, ...r.locals, ...rows.flatMap((row) => [row[1], row[2]])];
  const labels = [oracleNormState(r.state), r.locality.trim()];
  return rows.length + amounts.filter((v) => v !== 0).length + labels.filter((v) => v !== "").length;
}

function oracleAppendStates(primary: OracleRecord, secondary: OracleRecord): OracleRecord["additionalStates"] {
  const promoted =
    secondary.state.trim() === ""
      ? []
      : [{ state: secondary.state, withheldCents: secondary.stateWithheld, incomeCents: secondary.stateWages }];
  return [...primary.additionalStates, ...promoted, ...secondary.additionalStates].sort(
    (a, b) =>
      oracleNormState(a.state).localeCompare(oracleNormState(b.state)) ||
      a.withheldCents - b.withheldCents ||
      (a.incomeCents ?? 0) - (b.incomeCents ?? 0),
  );
}

function oracleCoversAdd(rich: readonly OracleRow[], sub: readonly OracleRow[]): boolean {
  if (sub.length === 0) return true;
  if (sub.length > rich.length) return false;
  const used = new Array<boolean>(rich.length).fill(false);
  const dfs = (idx: number): boolean => {
    if (idx === sub.length) return true;
    const t = sub[idx];
    if (!t) return true;
    for (let i = 0; i < rich.length; i++) {
      if (used[i]) continue;
      const c = rich[i];
      if (!c) continue;
      if (c[0] === t[0] && (t[1] === 0 || t[1] === c[1]) && (t[2] === 0 || t[2] === c[2])) {
        used[i] = true;
        if (dfs(idx + 1)) return true;
        used[i] = false;
      }
    }
    return false;
  };
  return dfs(0);
}

function oracleCovers(rich: OracleRecord, sub: OracleRecord): boolean {
  const rs = oracleNormState(rich.state);
  const ss = oracleNormState(sub.state);
  if (ss !== "" && ss !== rs) return false;
  if (sub.stateWages !== 0 && sub.stateWages !== rich.stateWages) return false;
  if (sub.stateWithheld !== 0 && sub.stateWithheld !== rich.stateWithheld) return false;
  if (!oracleCoversAdd(oracleSortedAdd(rich.additionalStates), oracleSortedAdd(sub.additionalStates))) return false;
  if (!sub.locals.every((v, i) => v === 0 || v === (rich.locals[i] ?? 0))) return false;
  const rl = rich.locality.trim().toUpperCase();
  const sl = sub.locality.trim().toUpperCase();
  return sl === "" || sl === rl;
}

function oracleMeta<T extends object>(record: T, opts: CopySupersessionOptions<T>) {
  const mergedSet = opts.docIdSets?.get(record);
  const docs =
    mergedSet && mergedSet.size > 0
      ? new Set([...mergedSet].map((d) => d.trim().toLowerCase()).filter(Boolean))
      : (() => {
          const single =
            opts.docIds?.get(record)?.trim().toLowerCase() ||
            ("sourceDocId" in record && typeof record.sourceDocId === "string" ? record.sourceDocId.trim().toLowerCase() : "");
          return single ? new Set([single]) : new Set<string>();
        })();
  const account =
    opts.accountIds?.get(record)?.trim().toLowerCase() ||
    ("accountLast4" in record && typeof record.accountLast4 === "string" ? record.accountLast4.trim().toLowerCase() : "");
  const rawMetaOwner = (opts.recordOwners?.get(record) ?? ("owner" in record && typeof record.owner === "string" ? record.owner : ""))
    .trim()
    .toLowerCase();
  const metaOwner = rawMetaOwner === "primary" || rawMetaOwner === "spouse" || rawMetaOwner === "joint" ? rawMetaOwner : "";
  const owner = opts.ownerOf ? opts.ownerOf(record) : metaOwner;
  const life = opts.lifecycles?.get(record)?.lifecycle;
  const recipient = (opts.lifecycles?.get(record)?.recipient ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const isSummary =
    "isSummary" in record && record.isSummary === false
      ? false
      : ("isSummary" in record && record.isSummary === true) || opts.summaryFlags?.get(record) === true;
  return { docs, account, owner, metaOwner, life, recipient, isSummary };
}

function oracleSharesDoc(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const d of a) if (b.has(d)) return true;
  return false;
}

function oracleLifeCompat(a: string | undefined, b: string | undefined): boolean {
  return (a === "corrected") === (b === "corrected") && (!a || !b || a === b);
}

function oracleTextCompat(a: string, b: string): boolean {
  return a === "" || b === "" || a === b;
}

function oraclePredicates(metas: ReadonlyArray<{ r: OracleRecord } & ReturnType<typeof oracleMeta>>) {
  type M = (typeof metas)[number];
  const peers = (a: M, b: M) =>
    oracleSharesDoc(a.docs, b.docs) &&
    oracleLifeCompat(a.life, b.life) &&
    a.owner === b.owner &&
    a.metaOwner === b.metaOwner &&
    oracleTextCompat(a.recipient, b.recipient) &&
    oracleTextCompat(a.account, b.account) &&
    a.r.fedKey === b.r.fedKey;
  const ambiguous = (e: M) => {
    if (e.account !== "") return false;
    const seen = new Set<string>();
    for (const c of metas) {
      if (c === e || c.account === "") continue;
      if (c.r.fedKey !== e.r.fedKey || !oracleSharesDoc(c.docs, e.docs)) continue;
      if (c.owner !== e.owner || c.metaOwner !== e.metaOwner) continue;
      if (!oracleLifeCompat(c.life, e.life) || !oracleTextCompat(c.recipient, e.recipient)) continue;
      seen.add(c.account);
      if (seen.size >= 2) return true;
    }
    return false;
  };
  return { peers, ambiguous };
}

function oracleSupersede(records: readonly OracleRecord[], opts: CopySupersessionOptions<OracleRecord>): OracleRecord[] {
  const metas = records.map((r) => ({ r, ...oracleMeta(r, opts) }));
  const { peers, ambiguous } = oraclePredicates(metas);
  return metas
    .filter(
      (e) =>
        !metas.some(
          (o) =>
            o !== e &&
            peers(o, e) &&
            !(o.isSummary && !e.isSummary) &&
            !ambiguous(e) &&
            !ambiguous(o) &&
            oracleCovers(o.r, e.r) &&
            !oracleCovers(e.r, o.r),
        ),
    )
    .map((e) => e.r);
}

function oracleStatesOf(r: OracleRecord): string[] {
  return [oracleNormState(r.state), ...r.additionalStates.map((a) => oracleNormState(a.state))].filter((s) => s !== "");
}

function oracleDisjoint(a: OracleRecord, b: OracleRecord): boolean {
  const ls = oracleStatesOf(a);
  const rs = new Set(oracleStatesOf(b));
  return ls.length > 0 && rs.size > 0 && ls.length + rs.size <= 5 && ls.every((s) => !rs.has(s));
}

function oracleLocalsCompat(a: readonly number[], b: readonly number[]): boolean {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const lv = a[i] ?? 0;
    const rv = b[i] ?? 0;
    if (lv !== 0 && rv !== 0 && lv !== rv) return false;
  }
  return true;
}

function oracleMergeRecords(first: OracleRecord, second: OracleRecord): OracleRecord {
  const [primary, secondary] = oracleWeight(second) > oracleWeight(first) ? [second, first] : [first, second];
  const locals = primary.locals.map((v, i) => (v !== 0 ? v : (secondary.locals[i] ?? 0)));
  return { ...primary, additionalStates: oracleAppendStates(primary, secondary), locals };
}

function oracleTransfer(target: OracleRecord, sources: readonly OracleRecord[], opts: CopySupersessionOptions<OracleRecord>): void {
  const copy = <V>(map: WeakMap<object, V> | undefined) => {
    if (!map || map.has(target)) return;
    for (const s of sources) {
      const v = map.get(s);
      if (v !== undefined) {
        map.set(target, v);
        return;
      }
    }
  };
  copy(opts.identities);
  copy(opts.docIds);
  copy(opts.accountIds);
  copy(opts.recordOwners);
  copy(opts.lifecycles);
  copy(opts.summaryFlags);
  if (opts.docIdSets && !opts.docIdSets.has(target)) {
    const merged = new Set<string>();
    for (const s of sources) for (const d of opts.docIdSets.get(s) ?? []) merged.add(d);
    if (merged.size > 0) opts.docIdSets.set(target, merged);
  }
}

function oracleMergeLoop(records: readonly OracleRecord[], opts: CopySupersessionOptions<OracleRecord>): OracleRecord[] {
  let cur = [...records];
  for (;;) {
    if (cur.length < 2) return cur;
    const metas = cur.map((r) => ({ r, ...oracleMeta(r, opts) }));
    const { peers, ambiguous } = oraclePredicates(metas);
    let pair: readonly [number, number] | undefined;
    for (let i = 0; i < metas.length && !pair; i++) {
      for (let j = i + 1; j < metas.length && !pair; j++) {
        const l = metas[i];
        const r = metas[j];
        if (!l || !r || !peers(l, r) || l.isSummary || r.isSummary) continue;
        if (ambiguous(l) || ambiguous(r)) continue;
        if (!oracleDisjoint(l.r, r.r) || !oracleLocalsCompat(l.r.locals, r.r.locals)) continue;
        pair = [i, j];
      }
    }
    if (!pair) return cur;
    const [i, j] = pair;
    const left = cur[i];
    const right = cur[j];
    if (!left || !right) return cur;
    const merged = oracleMergeRecords(left, right);
    if (opts.mergeLineage && merged !== left && merged !== right) opts.mergeLineage.set(merged, [left, right]);
    oracleTransfer(merged, [left, right], opts);
    cur = cur.flatMap((rec, idx) => (idx === i ? [merged] : idx === j ? [] : [rec]));
  }
}

const snapOfOracle = (r: OracleRecord): StateLocalSnapshot => ({
  state: oracleNormState(r.state),
  stateWages: r.stateWages,
  stateWithheld: r.stateWithheld,
  additionalStates: oracleSortedAdd(r.additionalStates),
  locals: r.locals,
  locality: r.locality.trim().toUpperCase(),
});

describe("property: copy supersession and disjoint-state merge oracle equivalence", () => {
  it("matches independent reference oracle on kept records, additionalStates, mergeLineage, and docIdSets across randomized complex inputs", () => {
    runProperty({
      name: "copy-supersession-independent-oracle",
      runs: 80,
      baseSeed: 0xc097_2026,
      generate: (rng) => {
        const count = rng.int(4, 22);
        const items = Array.from({ length: count }, (_, idx) => {
          const addCount = rng.int(0, 4);
          const additionalStates = Array.from({ length: addCount }, () => ({
            state: rng.pick(NON_EMPTY_STATES),
            withheldCents: rng.pick([0, 100, 200, 500]),
            incomeCents: rng.pick([0, 1000, 2000]),
          }));
          const docList = rng.pick(DOC_POOLS);
          const life = rng.pick(LIFECYCLES);
          const recipient = rng.pick(RECIPIENTS);
          const account = rng.pick(ACCOUNTS);
          return {
            record: {
              id: `rec-${idx}`,
              fedKey: rng.pick(["fed-0", "fed-1"]),
              owner: rng.pick(["primary", "spouse"]),
              state: rng.pick(STATES),
              stateWages: rng.pick([0, 10_000, 20_000]),
              stateWithheld: rng.pick([0, 300, 600]),
              additionalStates,
              locals: [rng.pick([0, 50, 75]), rng.pick([0, 25])],
              locality: rng.pick(["", "NYC", "PHL"]),
              ...(rng.int(0, 6) === 0 ? { isSummary: true } : {}),
              ...(account !== "" && rng.int(0, 1) === 0 ? { accountLast4: account } : {}),
              ...(docList.length === 1 && rng.int(0, 1) === 0 ? { sourceDocId: docList[0] } : {}),
            } as OracleRecord,
            docList,
            account,
            life,
            recipient,
            useDocSet: docList.length > 1 || (docList.length === 1 && rng.int(0, 1) === 0),
            useSummaryMap: rng.int(0, 7) === 0,
            metaOwner: rng.pick(["", "primary", "spouse"]),
          };
        });
        return items;
      },
      check: (items) => {
        const makeOpts = (): {
          records: OracleRecord[];
          opts: CopySupersessionOptions<OracleRecord>;
          lineage: RecordMergeLineage;
          docIdSets: RecordDocIdSets;
        } => {
          const records = items.map((it) => ({
            ...it.record,
            additionalStates: it.record.additionalStates.map((a) => ({ ...a })),
            locals: [...it.record.locals],
          }));
          const docIds: RecordDocIds = new WeakMap();
          const docIdSets: RecordDocIdSets = new WeakMap();
          const accountIds: RecordAccountIds = new WeakMap();
          const recordOwners: RecordOwners = new WeakMap();
          const lifecycles: RecordLifecycleLike = new WeakMap();
          const summaryFlags: RecordSummaryFlags = new WeakMap();
          const lineage: RecordMergeLineage = new WeakMap();
          records.forEach((rec, i) => {
            const item = items[i];
            if (!item) return;
            if (item.docList.length > 0) {
              if (item.useDocSet) docIdSets.set(rec, new Set(item.docList));
              else if (item.docList[0]) docIds.set(rec, item.docList[0]);
            }
            if (item.account !== "" && !rec.accountLast4) accountIds.set(rec, item.account);
            if (item.metaOwner !== "") recordOwners.set(rec, item.metaOwner);
            if (item.life !== undefined || item.recipient !== "") {
              lifecycles.set(rec, { lifecycle: item.life ?? "", recipient: item.recipient || null });
            }
            if (item.useSummaryMap) summaryFlags.set(rec, true);
          });
          return {
            records,
            lineage,
            docIdSets,
            opts: { docIds, docIdSets, accountIds, recordOwners, lifecycles, summaryFlags, mergeLineage: lineage, ownerOf: (r) => r.owner },
          };
        };

        const prod = makeOpts();
        const ref = makeOpts();

        const prodSup = supersedeSameDocCopies(prod.records, (r) => r.fedKey, snapOfOracle, prod.opts);
        const refSup = oracleSupersede(ref.records, ref.opts);
        expect(prodSup.map((r) => r.id)).toEqual(refSup.map((r) => r.id));

        const prodMerged = mergeSameDocDisjointStates(prodSup, (r) => r.fedKey, snapOfOracle, oracleMergeRecords, prod.opts);
        const refMerged = oracleMergeLoop(refSup, ref.opts);

        expect(prodMerged.map((r) => r.id)).toEqual(refMerged.map((r) => r.id));
        expect(prodMerged.map((r) => r.additionalStates)).toEqual(refMerged.map((r) => r.additionalStates));
        expect(prodMerged.map((r) => r.locals)).toEqual(refMerged.map((r) => r.locals));

        const prodAncestors = prodMerged.map((r) =>
          mergeLineageAncestors(r, prod.lineage).map((a) => ("id" in a && typeof a.id === "string" ? a.id : "")),
        );
        const refAncestors = refMerged.map((r) =>
          mergeLineageAncestors(r, ref.lineage).map((a) => ("id" in a && typeof a.id === "string" ? a.id : "")),
        );
        expect(prodAncestors).toEqual(refAncestors);

        const prodDocs = prodMerged.map((r) => [...(prod.docIdSets.get(r) ?? [])].sort());
        const refDocs = refMerged.map((r) => [...(ref.docIdSets.get(r) ?? [])].sort());
        expect(prodDocs).toEqual(refDocs);
      },
    });
  });

  it("matches oracle on non-transitive multi-doc supersession chains and duplicate state codes", () => {
    const base = (id: string, state: string, stateWithheld: number, additionalStates: OracleRecord["additionalStates"]): OracleRecord => ({
      id,
      fedKey: "fed-0",
      owner: "primary",
      state,
      stateWages: 0,
      stateWithheld,
      additionalStates,
      locals: [0],
      locality: "",
    });
    const rA = base("a", "NY", 500, [{ state: "NJ", withheldCents: 200 }]);
    const rB = base("b", "NY", 500, []);
    const rC = base("c", "", 0, []);
    const docIdSets: RecordDocIdSets = new WeakMap([
      [rA, new Set(["doc:0"])],
      [rB, new Set(["doc:0", "doc:1"])],
      [rC, new Set(["doc:1"])],
    ]);
    const opts: CopySupersessionOptions<OracleRecord> = { docIdSets, ownerOf: (r) => r.owner };
    const prod = supersedeSameDocCopies([rA, rB, rC], (r) => r.fedKey, snapOfOracle, opts);
    const ref = oracleSupersede([rA, rB, rC], opts);
    expect(prod.map((r) => r.id)).toEqual(["a"]);
    expect(prod.map((r) => r.id)).toEqual(ref.map((r) => r.id));

    const dupLeft = base("dup-left", "NY", 100, [
      { state: "NY", withheldCents: 100 },
      { state: "NJ", withheldCents: 100 },
      { state: "CT", withheldCents: 100 },
      { state: "MA", withheldCents: 100 },
    ]);
    const singleRight = base("single-right", "CA", 100, []);
    const docIds: RecordDocIds = new WeakMap([
      [dupLeft, "doc:0"],
      [singleRight, "doc:0"],
    ]);
    const dupOpts: CopySupersessionOptions<OracleRecord> = { docIds, ownerOf: (r) => r.owner };
    const prodOrder1 = mergeSameDocDisjointStates([dupLeft, singleRight], (r) => r.fedKey, snapOfOracle, oracleMergeRecords, dupOpts);
    const refOrder1 = oracleMergeLoop([dupLeft, singleRight], dupOpts);
    expect(prodOrder1.map((r) => r.id)).toEqual(refOrder1.map((r) => r.id));

    const prodOrder2 = mergeSameDocDisjointStates([singleRight, dupLeft], (r) => r.fedKey, snapOfOracle, oracleMergeRecords, dupOpts);
    const refOrder2 = oracleMergeLoop([singleRight, dupLeft], dupOpts);
    expect(prodOrder2.map((r) => r.id)).toEqual(refOrder2.map((r) => r.id));
  });

  const single = (id: string, state: string, account: string, recipient: string, life: string) => ({
    record: {
      id,
      fedKey: "fed-0",
      owner: "primary",
      state,
      stateWages: 0,
      stateWithheld: 100,
      additionalStates: [],
      locals: [0],
      locality: "",
    } as OracleRecord,
    account,
    recipient,
    life,
  });

  const mergeBoth = (items: ReadonlyArray<ReturnType<typeof single>>) => {
    const run = (merge: (records: OracleRecord[], opts: CopySupersessionOptions<OracleRecord>) => OracleRecord[]) => {
      const records = items.map((item) => ({ ...item.record }));
      const docIds: RecordDocIds = new WeakMap();
      const accountIds: RecordAccountIds = new WeakMap();
      const lifecycles: RecordLifecycleLike = new WeakMap();
      records.forEach((record, i) => {
        const item = items[i];
        if (!item) return;
        docIds.set(record, "doc:0");
        if (item.account !== "") accountIds.set(record, item.account);
        lifecycles.set(record, { lifecycle: item.life, recipient: item.recipient || null });
      });
      return merge(records, { docIds, accountIds, lifecycles }).map((r) => [r.id, ...oracleStatesOf(r).sort()]);
    };
    return {
      prod: run((records, opts) => mergeSameDocDisjointStates(records, (r) => r.fedKey, snapOfOracle, oracleMergeRecords, opts)),
      ref: run((records, opts) => oracleMergeLoop(records, opts)),
    };
  };

  it("revisits an earlier record when a later merge clears a five-record ambiguity", () => {
    const { prod, ref } = mergeBoth([
      single("0", "NY", "2", "", "normal"),
      single("1", "NJ", "1", "b", ""),
      single("2", "CT", "1", "", ""),
      single("3", "CT", "", "b", ""),
      single("4", "CT", "", "a", "normal"),
    ]);
    expect(prod).toEqual([
      ["0", "CT", "NY"],
      ["1", "CT", "NJ"],
      ["3", "CT"],
    ]);
    expect(ref).toEqual(prod);
  });

  it("matches the oracle merge order on small batches where merges change account ambiguity", () => {
    runProperty({
      name: "copy-supersession-ambiguity-revisit-oracle",
      runs: 1_500,
      baseSeed: 0x527_0005,
      generate: (rng) =>
        Array.from({ length: rng.int(5, 9) }, (_, i) =>
          single(
            String(i),
            rng.pick(["CA", "NY", "NJ", "CT"]),
            rng.pick(["", "", "1", "2"]),
            rng.pick(["", "", "a", "b"]),
            rng.pick(["", "", "", "normal", "superseded_original"]),
          ),
        ),
      check: (items) => {
        const { prod, ref } = mergeBoth(items);
        expect(prod).toEqual(ref);
      },
    });
  });
});
