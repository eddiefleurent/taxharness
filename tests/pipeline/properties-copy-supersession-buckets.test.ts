import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  type CopySupersessionOptions,
  type CopySupersessionWork,
  mergeSameDocDisjointStates,
  normState,
  type StateLocalSnapshot,
  sortedAdditionalStates,
  supersedeSameDocCopies,
} from "../../src/pipeline/copy-supersession.js";
import type { RecordAccountIds, RecordDocIdSets, RecordDocIds, RecordLifecycleLike, RecordSummaryFlags } from "../../src/pipeline/types.js";

interface Rec {
  id: string;
  state: string;
  stateWages: number;
  stateWithheld: number;
  additionalStates: Array<{ state: string; withheldCents: number; incomeCents?: number }>;
  locals: number[];
  locality: string;
  isSummary: boolean;
}

const snap = (r: Rec): StateLocalSnapshot => ({
  state: normState(r.state),
  stateWages: r.stateWages,
  stateWithheld: r.stateWithheld,
  additionalStates: sortedAdditionalStates(r.additionalStates),
  locals: r.locals,
  locality: r.locality.trim().toUpperCase(),
});

const weight = (r: Rec): number => {
  const add = sortedAdditionalStates(r.additionalStates);
  return (
    add.length +
    [r.stateWages, r.stateWithheld, ...r.locals, ...add.flatMap((x) => [x[1], x[2]])].filter((v) => v !== 0).length +
    [normState(r.state), r.locality.trim()].filter((s) => s !== "").length
  );
};

const mergeRec = (a: Rec, b: Rec): Rec => {
  const [p, s] = weight(b) > weight(a) ? [b, a] : [a, b];
  const promoted = s.state ? [{ state: s.state, withheldCents: s.stateWithheld, incomeCents: s.stateWages }] : [];
  const additionalStates = [...p.additionalStates, ...promoted, ...s.additionalStates].sort(
    (x, y) => x.state.localeCompare(y.state) || x.withheldCents - y.withheldCents || (x.incomeCents ?? 0) - (y.incomeCents ?? 0),
  );
  return { ...p, additionalStates, locals: p.locals.map((v, i) => (v !== 0 ? v : (s.locals[i] ?? 0))) };
};

const coversAdd = (rich: Rec["additionalStates"], sub: Rec["additionalStates"]): boolean => {
  if (sub.length === 0) return true;
  if (sub.length > rich.length) return false;
  const used = new Array<boolean>(rich.length).fill(false);
  const dfs = (k: number): boolean => {
    if (k === sub.length) return true;
    const t = sub[k];
    if (!t) return true;
    for (let i = 0; i < rich.length; i++) {
      const c = rich[i];
      if (!c || used[i] || c.state !== t.state) continue;
      if (t.withheldCents !== 0 && t.withheldCents !== c.withheldCents) continue;
      if ((t.incomeCents ?? 0) !== 0 && (t.incomeCents ?? 0) !== (c.incomeCents ?? 0)) continue;
      used[i] = true;
      if (dfs(k + 1)) return true;
      used[i] = false;
    }
    return false;
  };
  return dfs(0);
};

const covers = (r: Rec, s: Rec): boolean =>
  (s.state === "" || s.state === r.state) &&
  (s.stateWages === 0 || s.stateWages === r.stateWages) &&
  (s.stateWithheld === 0 || s.stateWithheld === r.stateWithheld) &&
  (s.locality === "" || s.locality === r.locality) &&
  s.locals.every((v, i) => v === 0 || v === (r.locals[i] ?? 0)) &&
  coversAdd(r.additionalStates, s.additionalStates);

function emptyWork(): CopySupersessionWork {
  return { entriesIndexed: 0, coveringChecks: 0, disjointBucketChecks: 0, disjointPeerChecks: 0, ambiguityChecks: 0 };
}

function totalWork(work: CopySupersessionWork): number {
  return work.entriesIndexed + work.coveringChecks + work.disjointBucketChecks + work.disjointPeerChecks + (work.ambiguityChecks ?? 0);
}

const GROWTH = 8;
const MAX_GROWTH_RATIO = (GROWTH * GROWTH) / 2;

function measureGrowth(small: number, run: (count: number, work: CopySupersessionWork) => void): number {
  const smallWork = emptyWork();
  run(small, smallWork);
  const largeWork = emptyWork();
  run(small * GROWTH, largeWork);
  expect(totalWork(smallWork)).toBeGreaterThan(0);
  expect(totalWork(largeWork)).toBeGreaterThan(0);
  return totalWork(largeWork) / totalWork(smallWork);
}

describe("property: indexed copy-supersession bucket equivalence and non-quadratic scaling", () => {
  it("matches an independent oracle across distinct accounts, recipients, local keys, ambiguity transitions, and multi-doc merges", () => {
    const specArb = fc.array(
      fc.record({
        state: fc.constantFrom("", "CA", "NY", "NJ", "CT", "MA"),
        stateWages: fc.constantFrom(0, 1000, 2000),
        stateWithheld: fc.constantFrom(0, 100, 200),
        addState: fc.constantFrom("", "CA", "NY", "NJ", "PA"),
        addWh: fc.constantFrom(0, 50, 150),
        locals: fc.tuple(fc.constantFrom(0, 10, 20), fc.constantFrom(0, 30, 40), fc.constantFrom(0, 50, 60)),
        locality: fc.constantFrom("", "NYC", "PHL"),
        isSummary: fc.boolean(),
        docs: fc.constantFrom(["doc:0"], ["doc:1"], ["doc:0", "doc:1"], ["doc:1", "doc:2"]),
        account: fc.constantFrom("", "", "acc-1", "acc-2", "acc-3"),
        recipient: fc.constantFrom("", "", "alice", "bob"),
        life: fc.constantFrom("", "normal", "corrected", "superseded_original"),
      }),
      { minLength: 4, maxLength: 14 },
    );

    fc.assert(
      fc.property(specArb, (rows) => {
        const specs = rows.map((row, idx) => ({
          rec: {
            id: `r-${idx}`,
            state: row.state,
            stateWages: row.stateWages,
            stateWithheld: row.stateWithheld,
            additionalStates: row.addState ? [{ state: row.addState, withheldCents: row.addWh, incomeCents: 0 }] : [],
            locals: [...row.locals],
            locality: row.locality,
            isSummary: row.isSummary,
          } satisfies Rec,
          docs: row.docs,
          account: row.account,
          recipient: row.recipient,
          life: row.life,
        }));

        const buildOpts = () => {
          const recs = specs.map((s) => ({
            ...s.rec,
            additionalStates: s.rec.additionalStates.map((a) => ({ ...a })),
            locals: [...s.rec.locals],
          }));
          const docIdSets: RecordDocIdSets = new WeakMap();
          const accountIds: RecordAccountIds = new WeakMap();
          const lifecycles: RecordLifecycleLike = new WeakMap();
          const summaryFlags: RecordSummaryFlags = new WeakMap();
          recs.forEach((rec, i) => {
            const s = specs[i];
            if (!s) return;
            docIdSets.set(rec, new Set(s.docs));
            if (s.account) accountIds.set(rec, s.account);
            if (s.life || s.recipient) lifecycles.set(rec, { lifecycle: s.life, recipient: s.recipient || null });
            if (s.rec.isSummary) summaryFlags.set(rec, true);
          });
          const opts: CopySupersessionOptions<Rec> = { docIdSets, accountIds, lifecycles, summaryFlags };
          return { recs, opts, docIdSets, accountIds, lifecycles, summaryFlags };
        };

        const prod = buildOpts();
        const prodSup = supersedeSameDocCopies(prod.recs, () => "fed", snap, prod.opts);
        const prodMerged = mergeSameDocDisjointStates(prodSup, () => "fed", snap, mergeRec, prod.opts);

        const ref = buildOpts();
        const meta = (r: Rec) => ({
          docs: ref.docIdSets.get(r) ?? new Set<string>(),
          acc: ref.accountIds.get(r) ?? "",
          life: ref.lifecycles.get(r)?.lifecycle ?? "",
          rec: ref.lifecycles.get(r)?.recipient ?? "",
          sum: ref.summaryFlags.get(r) === true,
        });
        const lifeOk = (a: string, b: string) => (a === "corrected") === (b === "corrected") && (!a || !b || a === b);
        const textOk = (a: string, b: string) => a === "" || b === "" || a === b;
        const shareDoc = (a: Set<string>, b: Set<string>) => [...a].some((d) => b.has(d));
        const isAmb = (pool: Rec[], target: Rec): boolean => {
          const mt = meta(target);
          if (mt.acc !== "") return false;
          const seen = new Set<string>();
          for (const c of pool) {
            const mc = meta(c);
            if (c === target || mc.acc === "" || !shareDoc(mc.docs, mt.docs)) continue;
            if (!lifeOk(mc.life, mt.life) || !textOk(mc.rec, mt.rec)) continue;
            seen.add(mc.acc);
            if (seen.size >= 2) return true;
          }
          return false;
        };
        const refSup = ref.recs.filter((e) => {
          const me = meta(e);
          if (isAmb(ref.recs, e)) return true;
          return !ref.recs.some((o) => {
            if (o === e) return false;
            const mo = meta(o);
            return (
              shareDoc(mo.docs, me.docs) &&
              !(mo.sum && !me.sum) &&
              lifeOk(mo.life, me.life) &&
              textOk(mo.rec, me.rec) &&
              textOk(mo.acc, me.acc) &&
              !isAmb(ref.recs, o) &&
              covers(o, e) &&
              !covers(e, o)
            );
          });
        });
        let cur: Rec[] = [...refSup];
        for (;;) {
          let pair: [number, number] | undefined;
          for (let i = 0; i < cur.length && !pair; i++) {
            const l = cur[i];
            if (!l) continue;
            const ml = meta(l);
            if (ml.sum || isAmb(cur, l)) continue;
            const lStates = [l.state, ...l.additionalStates.map((a) => a.state)].filter(Boolean);
            if (lStates.length === 0 || lStates.length >= 5) continue;
            for (let j = i + 1; j < cur.length && !pair; j++) {
              const r = cur[j];
              if (!r) continue;
              const mr = meta(r);
              if (mr.sum || isAmb(cur, r)) continue;
              if (!shareDoc(ml.docs, mr.docs) || !lifeOk(ml.life, mr.life) || !textOk(ml.rec, mr.rec) || !textOk(ml.acc, mr.acc)) continue;
              const rSet = new Set([r.state, ...r.additionalStates.map((a) => a.state)].filter(Boolean));
              if (rSet.size === 0 || lStates.length + rSet.size > 5 || lStates.some((s) => rSet.has(s))) continue;
              if (!l.locals.every((v, k) => v === 0 || (r.locals[k] ?? 0) === 0 || v === r.locals[k])) continue;
              pair = [i, j];
            }
          }
          if (!pair) break;
          const [i, j] = pair;
          const left = cur[i];
          const right = cur[j];
          if (!left || !right) break;
          const merged = mergeRec(left, right);
          const mergedDocs = new Set([...(ref.docIdSets.get(left) ?? []), ...(ref.docIdSets.get(right) ?? [])]);
          ref.docIdSets.set(merged, mergedDocs);
          const acc = ref.accountIds.get(left) ?? ref.accountIds.get(right);
          if (acc) ref.accountIds.set(merged, acc);
          const lf = ref.lifecycles.get(left) ?? ref.lifecycles.get(right);
          if (lf) ref.lifecycles.set(merged, lf);
          cur = cur.flatMap((x, idx) => (idx === i ? [merged] : idx === j ? [] : [x]));
        }

        expect(prodSup.map((r) => r.id)).toEqual(refSup.map((r) => r.id));
        expect(prodMerged.map((r) => r.id)).toEqual(cur.map((r) => r.id));
        expect(prodMerged.map((r) => r.additionalStates)).toEqual(cur.map((r) => r.additionalStates));
        expect(prodMerged.map((r) => r.locals)).toEqual(cur.map((r) => r.locals));
      }),
      { numRuns: 150, seed: 0x5c41_e001 },
    );
  });

  it("scales non-quadratically at 4,000 entries across distinct accounts, recipients, local keys, and named+empty ambiguity", () => {
    const mergeSimple = (a: Rec, b: Rec): Rec => ({
      ...a,
      additionalStates: [...a.additionalStates, { state: b.state, withheldCents: b.stateWithheld }],
    });

    const supRatio = measureGrowth(500, (count, work) => {
      const recs: Rec[] = [];
      const docIds: RecordDocIds = new WeakMap();
      const accountIds: RecordAccountIds = new WeakMap();
      const lifecycles: RecordLifecycleLike = new WeakMap();
      for (let i = 0; i < count; i++) {
        const high = i < count / 2;
        const r: Rec = {
          id: `s-${i}`,
          state: "NY",
          stateWages: 0,
          stateWithheld: 1000,
          locals: [100 + i, 0],
          locality: high ? "NYC" : "",
          additionalStates: [],
          isSummary: false,
        };
        recs.push(r);
        docIds.set(r, "doc:0");
        accountIds.set(r, `acc-${i}`);
        lifecycles.set(r, { lifecycle: "normal", recipient: `rec-${i}` });
      }
      const out = supersedeSameDocCopies(recs, () => "fed", snap, { docIds, accountIds, lifecycles, work });
      expect(out).toHaveLength(count);
      expect(work.coveringChecks).toBeLessThanOrEqual(count);
    });
    expect(supRatio).toBeLessThan(MAX_GROWTH_RATIO);

    const disjointRatio = measureGrowth(500, (count, work) => {
      const recs: Rec[] = [];
      const docIds: RecordDocIds = new WeakMap();
      const accountIds: RecordAccountIds = new WeakMap();
      const lifecycles: RecordLifecycleLike = new WeakMap();
      for (let i = 0; i < count; i++) {
        const r: Rec = {
          id: `d-${i}`,
          state: i % 2 === 0 ? "CA" : "NY",
          stateWages: 0,
          stateWithheld: 500,
          locals: [1000 + i, 2000 + (i % 5)],
          locality: "",
          additionalStates: [],
          isSummary: false,
        };
        recs.push(r);
        docIds.set(r, "doc:0");
        accountIds.set(r, "acc-shared");
        lifecycles.set(r, { lifecycle: "normal", recipient: `rec-${i % 100}` });
      }
      const out = mergeSameDocDisjointStates(recs, () => "fed", snap, mergeSimple, { docIds, accountIds, lifecycles, work });
      expect(out).toHaveLength(count);
      expect(work.disjointPeerChecks).toBeLessThanOrEqual(count * 4);
    });
    expect(disjointRatio).toBeLessThan(MAX_GROWTH_RATIO);

    const ambRatio = measureGrowth(500, (count, work) => {
      const recs: Rec[] = [];
      const docIds: RecordDocIds = new WeakMap();
      const accountIds: RecordAccountIds = new WeakMap();
      const half = Math.floor(count / 2);
      for (let i = 0; i < half; i++) {
        const r: Rec = {
          id: `named-${i}`,
          state: i % 2 === 0 ? "CA" : "NY",
          stateWages: 0,
          stateWithheld: 500,
          locals: [0],
          locality: "",
          additionalStates: [],
          isSummary: false,
        };
        recs.push(r);
        docIds.set(r, "doc:0");
        accountIds.set(r, i % 4 < 2 ? "acc-1" : "acc-2");
      }
      for (let i = 0; i < count - half; i++) {
        const r: Rec = {
          id: `empty-${i}`,
          state: i % 2 === 0 ? "NJ" : "CT",
          stateWages: 0,
          stateWithheld: 500,
          locals: [0],
          locality: "",
          additionalStates: [],
          isSummary: false,
        };
        recs.push(r);
        docIds.set(r, "doc:0");
      }
      const out = mergeSameDocDisjointStates(recs, () => "fed", snap, mergeSimple, { docIds, accountIds, work });
      expect(out).toHaveLength(count - Math.floor(half / 2));
      expect(work.ambiguityChecks ?? 0).toBe(0);
    });
    expect(ambRatio).toBeLessThan(MAX_GROWTH_RATIO);
  });

  it("enforces deterministic linear work bounds across randomized 2,000-3,000 record multi-account batches", () => {
    fc.assert(
      fc.property(
        fc.record({
          namedPairs: fc.integer({ min: 500, max: 800 }),
          emptyCount: fc.integer({ min: 1000, max: 1400 }),
          accountBuckets: fc.integer({ min: 2, max: 6 }),
        }),
        ({ namedPairs, emptyCount, accountBuckets }) => {
          const recs: Rec[] = [];
          const docIds: RecordDocIds = new WeakMap();
          const accountIds: RecordAccountIds = new WeakMap();
          const lifecycles: RecordLifecycleLike = new WeakMap();
          for (let i = 0; i < namedPairs; i++) {
            const acc = `acc-${i % accountBuckets}`;
            const recName = `rec-${i % 8}`;
            for (const st of ["CA", "NY"]) {
              const r: Rec = {
                id: `n-${i}-${st}`,
                state: st,
                stateWages: 0,
                stateWithheld: 400,
                locals: [100 + (i % 17), 0],
                locality: "",
                additionalStates: [],
                isSummary: false,
              };
              recs.push(r);
              docIds.set(r, "doc:0");
              accountIds.set(r, acc);
              lifecycles.set(r, { lifecycle: "normal", recipient: recName });
            }
          }
          for (let i = 0; i < emptyCount; i++) {
            const r: Rec = {
              id: `e-${i}`,
              state: i % 2 === 0 ? "NJ" : "CT",
              stateWages: 0,
              stateWithheld: 400,
              locals: [500 + i, 0],
              locality: "",
              additionalStates: [],
              isSummary: false,
            };
            recs.push(r);
            docIds.set(r, "doc:0");
          }
          const work = emptyWork();
          const sup = supersedeSameDocCopies(recs, () => "fed", snap, { docIds, accountIds, lifecycles, work });
          const merged = mergeSameDocDisjointStates(sup, () => "fed", snap, mergeRec, { docIds, accountIds, lifecycles, work });
          expect(merged.length).toBeGreaterThanOrEqual(emptyCount);
          expect(work.ambiguityChecks ?? 0).toBeLessThanOrEqual(emptyCount * 2);
          expect(totalWork(work)).toBeLessThanOrEqual(recs.length * 40);
        },
      ),
      { numRuns: 10, seed: 0x5c41_e002 },
    );
  });
});
