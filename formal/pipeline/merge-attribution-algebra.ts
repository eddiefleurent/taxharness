import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { mergeReconciledWithDraft } from "../../src/mcp/submit/assembly.js";
import { attributeEngineRow } from "../../src/mcp/submit/owner.js";
import { createNativeRecordSinks, pushNativeRecords } from "../../src/pipeline/ingest-records.js";
import { reconcileNativeBrokerSales } from "../../src/pipeline/native-pdf/native-1099-b.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { assemblePostExtractionRecords, createNativeAssemblyMeta, registerNativeBatchMeta } from "../../src/pipeline/post-extract-assembly.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import type { W2OwnerHints } from "../../src/pipeline/types.js";
import {
  type CapitalLot, CapitalLotSchema, type FilingStatus, type Form1099Div, Form1099DivSchema,
  type Form1099Int, Form1099IntSchema, type TaxReturnInput, TaxReturnInputSchema, type W2, W2Schema,
} from "../../src/tax/core/schemas.js";

const STATUSES = ["single", "mfj", "mfs"] as const satisfies readonly FilingStatus[];
const HINTS: W2OwnerHints = { primaryNames: ["Alice Smith"], spouseNames: ["Bob Smith"] };
const NAMES = [undefined, "Alice Smith", "Bob Smith", "Chris Unmatched"] as const;
const ALL_HINTS = [undefined, "primary", "spouse", "joint", "unknown"] as const;
const INDIV_HINTS = [undefined, "primary", "spouse", "unknown"] as const;

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function perms<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((x, i) => perms(items.filter((_, j) => j !== i)).map((r) => [x, ...r]));
}

const baseDraft = (filingStatus: FilingStatus): TaxReturnInput =>
  TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus, roundingMode: "cents", state: "none" });

const emptyReconciled = (patch: Partial<ReturnType<typeof assemblePostExtractionRecords>["reconciled"]>) => ({
  ...assemblePostExtractionRecords({
    sinks: createNativeRecordSinks(),
    capitalLots: [],
    educationHealth: [],
    specialForms: [],
    scheduleCOwner: "primary",
    meta: createNativeAssemblyMeta(),
  }).reconciled,
  ...patch,
});

const normAcct = (v: string | undefined) => v?.replace(/^\*+/, "") ?? "";
const sortedJson = (rows: readonly unknown[]) => JSON.stringify([...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
const viewInts = (rows: readonly Form1099Int[]) =>
  sortedJson(rows.map((r) => [r.payer, r.owner ?? "primary", r.box1InterestCents, normAcct(r.accountLast4), r.corrected === true]));
const viewDivs = (rows: readonly Form1099Div[]) =>
  sortedJson(rows.map((r) => [r.payer, r.owner ?? "primary", r.box1aOrdinaryDividendsCents, normAcct(r.accountLast4), r.corrected === true]));
const viewW2s = (rows: readonly W2[]) =>
  sortedJson(rows.map((w) => [w.employer, w.owner, w.ownerUncertain === true, w.box1WagesCents, normAcct(w.accountLast4), w.corrected === true]));

const mkInt = (
  id: string,
  amt: number,
  o?: { acct?: string; owner?: "primary" | "spouse" | "joint"; corr?: boolean; recip?: string; hint?: "primary" | "spouse" | "joint" },
): Form1099Int =>
  Form1099IntSchema.parse({
    id,
    payer: "Chase Bank",
    box1InterestCents: amt,
    ...(o?.acct ? { accountLast4: o.acct } : {}),
    ...(o?.owner ? { owner: o.owner } : {}),
    ...(o?.corr ? { corrected: true } : {}),
    ...(o?.recip ? { recipientName: o.recip } : {}),
    ...(o?.hint ? { ownerHint: o.hint } : {}),
  });

const mkDiv = (id: string, amt: number, o?: { acct?: string; owner?: "primary" | "spouse" | "joint"; corr?: boolean }): Form1099Div =>
  Form1099DivSchema.parse({
    id,
    payer: "Vanguard",
    box1aOrdinaryDividendsCents: amt,
    ...(o?.acct ? { accountLast4: o.acct } : {}),
    ...(o?.owner ? { owner: o.owner } : {}),
    ...(o?.corr ? { corrected: true } : {}),
  });

const mkW2 = (
  id: string,
  wages: number,
  o?: {
    owner?: "primary" | "spouse";
    acct?: string;
    corr?: boolean;
    fallback?: boolean;
    hint?: "primary" | "spouse" | "unknown";
    recip?: string;
  },
): W2 =>
  W2Schema.parse({
    id,
    employer: "Acme Corp",
    owner: o?.owner ?? "primary",
    box1WagesCents: wages,
    box2FedWithheldCents: Math.trunc(wages / 10),
    ...(o?.acct ? { accountLast4: o.acct } : {}),
    ...(o?.corr ? { corrected: true } : {}),
    ...(o?.fallback ? { ownerFallback: true as const } : {}),
    ...(o?.hint ? { ownerHint: o.hint } : {}),
    ...(o?.recip ? { recipientName: o.recip } : {}),
  });

const mkLot = (id: string, proceedsCents: number, o?: { accountId?: string; accountLast4?: string; corr?: boolean }): CapitalLot =>
  CapitalLotSchema.parse({
    id, source: "1099-b", broker: "Schwab", description: "AAPL", term: "long", covered: true,
    dateAcquired: "2024-01-01", dateSold: "2025-06-01", proceedsCents, costBasisCents: 100_000, washSaleDisallowedCents: 0,
    ...(o?.accountId ? { accountId: o.accountId } : {}),
    ...(o?.accountLast4 ? { accountLast4: o.accountLast4 } : {}),
    ...(o?.corr ? { corrected: true } : {}),
  });

const emptySink = () =>
  createStructuredIngestSink({
    taxYear: 2025,
    importWarnings: [],
    sources: new WeakMap(),
    pdfSources: new WeakMap(),
    lifecycles: new WeakMap(),
    accountIds: new WeakMap(),
  });

function runDraftSeq(filingStatus: FilingStatus, batches: readonly Partial<Pick<TaxReturnInput, "form1099Ints" | "w2s">>[]) {
  const emptyKeys: string[] = [];
  let state = { taxInput: baseDraft(filingStatus), audit: [], fileKeys: emptyKeys, importWarnings: [], totalCostUsd: 0 };
  batches.forEach((patch, i) => {
    const out = mergeDraftBatch(state, { taxInput: { taxYear: 2025, filingStatus, ...patch }, fileKeys: [`b-${i}.pdf:1`] });
    state = { taxInput: TaxReturnInputSchema.parse(out.taxInput), audit: [], fileKeys: out.fileKeys, importWarnings: [], totalCostUsd: 0 };
  });
  return state.taxInput;
}

function runSubmitInts(filingStatus: FilingStatus, batches: readonly (readonly Form1099Int[])[]) {
  let draft = baseDraft(filingStatus);
  for (const batch of batches) {
    const merged = mergeReconciledWithDraft(draft, emptyReconciled({ form1099Ints: [...batch] }), "primary");
    draft = TaxReturnInputSchema.parse({ ...draft, ...merged.records });
  }
  return draft;
}

function runSubmitW2s(filingStatus: FilingStatus, batches: readonly (readonly W2[])[]) {
  let draft = baseDraft(filingStatus);
  for (const batch of batches) {
    const merged = mergeReconciledWithDraft(draft, emptyReconciled({ w2s: [...batch] }), "primary");
    draft = TaxReturnInputSchema.parse({ ...draft, ...merged.records });
  }
  return draft;
}

function verifyDraftAndSubmitPermutations(): number {
  let cases = 0;
  const iEmpty = mkInt("e", 10_000);
  const i1111 = mkInt("1", 10_000, { acct: "1111" });
  const iMask = mkInt("m", 10_000, { acct: "****1111" });
  const i2222 = mkInt("2", 10_000, { acct: "2222" });
  const i1111c = mkInt("1c", 15_000, { acct: "1111", corr: true });
  const iEmptyC = mkInt("ec", 15_000, { corr: true });
  const iJoint = mkInt("j", 10_000, { acct: "3333", owner: "joint" });
  const iSpouse = mkInt("s", 10_000, { acct: "3333", owner: "spouse" });
  const iPrimary = mkInt("p", 10_000, { acct: "3333", owner: "primary" });

  for (const fs of STATUSES) {
    for (const batch of [[iEmpty], [i1111], [iMask], [i1111, i2222], [i1111c], [iJoint, iSpouse, iPrimary]]) {
      const emptyKeys: string[] = [];
      const base = { taxInput: baseDraft(fs), audit: [], fileKeys: emptyKeys, importWarnings: [], totalCostUsd: 0 };
      const once = mergeDraftBatch(base, { taxInput: { taxYear: 2025, filingStatus: fs, form1099Ints: batch }, fileKeys: ["idem.pdf:1"] });
      const twice = mergeDraftBatch(
        { taxInput: once.taxInput, audit: once.audit, fileKeys: once.fileKeys, importWarnings: once.importWarnings, totalCostUsd: 0 },
        { taxInput: { taxYear: 2025, filingStatus: fs, form1099Ints: batch }, fileKeys: ["idem.pdf:1"] },
      );
      assert(twice.stats.changed === false && twice.taxInput === once.taxInput, `draft idempotence failed (${fs})`);
      const s1 = runSubmitInts(fs, [batch]);
      const s2 = runSubmitInts(fs, [batch, batch]);
      assert(viewInts(s1.form1099Ints) === viewInts(s2.form1099Ints), `submit idempotence failed (${fs})`);
      cases += 2;
    }

    const suites: ReadonlyArray<{ label: string; batches: readonly (readonly Form1099Int[])[]; count: number; total: number }> = [
      { label: "2b-distinct", batches: [[i1111], [i2222]], count: 2, total: 20_000 },
      { label: "2b-empty-1111", batches: [[iEmpty], [i1111]], count: 1, total: 10_000 },
      { label: "2b-masked-plain", batches: [[iMask], [i1111]], count: 1, total: 10_000 },
      { label: "2b-orig-corr", batches: [[i1111], [i1111c]], count: 1, total: 15_000 },
      { label: "2b-masked-corr", batches: [[iMask], [i1111c]], count: 1, total: 15_000 },
      { label: "2b-empty-corr", batches: [[iEmpty], [iEmptyC]], count: 1, total: 15_000 },
      { label: "2b-distinct-corr", batches: [[i2222], [i1111c]], count: 2, total: 25_000 },
      { label: "2b-joint-spouse", batches: [[iJoint], [iSpouse]], count: 2, total: 20_000 },
      { label: "3b-empty-1111-2222", batches: [[iEmpty], [i1111], [i2222]], count: 2, total: 20_000 },
      { label: "3b-mask-1111-2222", batches: [[iMask], [i1111], [i2222]], count: 2, total: 20_000 },
      { label: "3b-orig-corr-2222", batches: [[i1111], [i1111c], [i2222]], count: 2, total: 25_000 },
      { label: "3b-orig-corr-odup", batches: [[i1111], [i1111c], [mkInt("1d", 10_000, { acct: "1111" })]], count: 1, total: 15_000 },
      { label: "3b-orig-corr-cdup", batches: [[i1111], [i1111c], [mkInt("1cd", 15_000, { acct: "1111", corr: true })]], count: 1, total: 15_000 },
      { label: "3b-joint-sp-pr", batches: [[iJoint], [iSpouse], [iPrimary]], count: 3, total: 30_000 },
    ];
    for (const suite of suites) {
      const orders = perms(suite.batches);
      let dBase: string | undefined;
      let sBase: string | undefined;
      for (const order of orders) {
        const d = runDraftSeq(fs, order.map((form1099Ints) => ({ form1099Ints: [...form1099Ints] })));
        const s = runSubmitInts(fs, order);
        for (const out of [d, s]) {
          const sum = out.form1099Ints.reduce((acc, r) => acc + r.box1InterestCents, 0);
          assert(out.form1099Ints.length === suite.count && sum === suite.total, `${suite.label} (${fs}): count=${out.form1099Ints.length} sum=${sum}`);
          cases += 1;
        }
        const dv = viewInts(d.form1099Ints);
        const sv = viewInts(s.form1099Ints);
        dBase ??= dv;
        sBase ??= sv;
        assert(dv === dBase && sv === sBase, `commutativity failed for ${suite.label} (${fs})`);
      }
    }

    const dPrinted = runDraftSeq(fs, [{ form1099Ints: [i1111] }, { form1099Ints: [iEmpty] }, { form1099Ints: [i1111c] }]);
    const sPrinted = runSubmitInts(fs, [[i1111], [iEmpty], [i1111c]]);
    assert(dPrinted.form1099Ints.length === 1 && dPrinted.form1099Ints[0]?.box1InterestCents === 15_000, `printed supersession draft failed (${fs})`);
    assert(sPrinted.form1099Ints.length === 1 && sPrinted.form1099Ints[0]?.box1InterestCents === 15_000, `printed supersession submit failed (${fs})`);
    const dInferred = runDraftSeq(fs, [{ form1099Ints: [iEmpty] }, { form1099Ints: [i1111] }, { form1099Ints: [i1111c] }]);
    const sInferred = runSubmitInts(fs, [[iEmpty], [i1111], [i1111c]]);
    assert(dInferred.form1099Ints.length === 2 && dInferred.form1099Ints.reduce((a, r) => a + r.box1InterestCents, 0) === 25_000, `inferred account must not erase original in draft (${fs})`);
    assert(sInferred.form1099Ints.length === 2 && sInferred.form1099Ints.reduce((a, r) => a + r.box1InterestCents, 0) === 25_000, `inferred account must not erase original in submit (${fs})`);
    cases += 4;

    const i1111Alice = mkInt("1a", 10_000, { acct: "1111", recip: "Alice Smith" });
    const i1111CommaCorr = mkInt("1ac", 15_000, { acct: "1111", recip: "Smith, Alice", corr: true });
    const i1111BobCorr = mkInt("1bc", 15_000, { acct: "1111", recip: "Bob Smith", corr: true });
    const dRecip = runDraftSeq(fs, [{ form1099Ints: [i1111] }, { form1099Ints: [i1111Alice] }, { form1099Ints: [i1111CommaCorr] }]);
    const sRecip = runSubmitInts(fs, [[i1111], [i1111Alice], [i1111CommaCorr]]);
    assert(dRecip.form1099Ints.length === 1 && dRecip.form1099Ints[0]?.box1InterestCents === 15_000, `equivalent recipient supersession draft failed (${fs})`);
    assert(sRecip.form1099Ints.length === 1 && sRecip.form1099Ints[0]?.box1InterestCents === 15_000, `equivalent recipient supersession submit failed (${fs})`);
    const dDiffRecip = runDraftSeq(fs, [{ form1099Ints: [i1111] }, { form1099Ints: [i1111Alice] }, { form1099Ints: [i1111BobCorr] }]);
    assert(dDiffRecip.form1099Ints.length === 2 && dDiffRecip.form1099Ints.reduce((a, r) => a + r.box1InterestCents, 0) === 25_000, `distinct recipient veto failed (${fs})`);
    cases += 3;

    const iBobOwnerless = mkInt("bo", 10_000, { acct: "1111", recip: "Bob Smith" });
    const iBobSpouse = mkInt("bs", 10_000, { acct: "1111", recip: "Bob Smith", owner: "spouse" });
    for (const order of perms([[iBobOwnerless], [iBobSpouse]])) {
      const d = runDraftSeq(fs, order.map((form1099Ints) => ({ form1099Ints: [...form1099Ints] })));
      const s = runSubmitInts(fs, order);
      assert(d.form1099Ints.length === 1 && d.form1099Ints[0]?.owner === "spouse", `ownerless->spouse draft failed (${fs})`);
      assert(s.form1099Ints.length === 1 && s.form1099Ints[0]?.owner === "spouse", `ownerless->spouse submit failed (${fs})`);
      cases += 2;
    }

    const conflictMerge = mergeReconciledWithDraft(
      TaxReturnInputSchema.parse({ ...baseDraft(fs), form1099Ints: [iSpouse] }),
      emptyReconciled({ form1099Ints: [iJoint] }),
      "primary",
    );
    assert(conflictMerge.records.form1099Ints.length === 2 && conflictMerge.ownerConflicts.length === 1, `conflicting owner warning missing (${fs})`);
    cases += 1;

    const iBobJointCorr = mkInt("bjc", 15_000, { acct: "1111", recip: "Bob Smith", owner: "joint", hint: "joint", corr: true });
    for (const order of perms([[iBobSpouse], [iBobJointCorr]])) {
      const d = runDraftSeq(fs, order.map((form1099Ints) => ({ form1099Ints: [...form1099Ints] })));
      const s = runSubmitInts(fs, order);
      assert(d.form1099Ints.length === 1 && d.form1099Ints[0]?.box1InterestCents === 15_000 && d.form1099Ints[0]?.owner === "joint", `joint upgrade draft failed (${fs})`);
      assert(s.form1099Ints.length === 1 && s.form1099Ints[0]?.box1InterestCents === 15_000 && s.form1099Ints[0]?.owner === "joint", `joint upgrade submit failed (${fs})`);
      cases += 2;
    }
    const iBobSpouseHinted = mkInt("bsh", 10_000, { acct: "1111", recip: "Bob Smith", owner: "spouse", hint: "spouse" });
    const dHintGuard = runDraftSeq(fs, [{ form1099Ints: [iBobSpouseHinted] }, { form1099Ints: [iBobJointCorr] }]);
    assert(dHintGuard.form1099Ints.length === 2, `explicit spouse hint guard failed (${fs})`);
    const iJointNoRecipCorr = mkInt("jc", 15_000, { acct: "3333", owner: "joint", hint: "joint", corr: true });
    for (const orig of [iPrimary, iSpouse, mkInt("pm", 10_000, { acct: "****3333", owner: "primary" })]) {
      for (const order of perms([[orig], [iJointNoRecipCorr]])) {
        const d = runDraftSeq(fs, order.map((form1099Ints) => ({ form1099Ints: [...form1099Ints] })));
        const s = runSubmitInts(fs, order);
        assert(
          d.form1099Ints.length === 1 && d.form1099Ints[0]?.box1InterestCents === 15_000 && d.form1099Ints[0]?.owner === "joint",
          `nameless joint upgrade draft failed (${fs})`,
        );
        assert(
          s.form1099Ints.length === 1 && s.form1099Ints[0]?.box1InterestCents === 15_000 && s.form1099Ints[0]?.owner === "joint",
          `nameless joint upgrade submit failed (${fs})`,
        );
        cases += 2;
      }
    }
    const iPrimaryNoAcct = mkInt("pna", 10_000, { owner: "primary" });
    const dNoAcctGuard = runDraftSeq(fs, [{ form1099Ints: [iPrimaryNoAcct] }, { form1099Ints: [iJointNoRecipCorr] }]);
    assert(dNoAcctGuard.form1099Ints.length === 2, `missing account joint guard failed (${fs})`);
    const iAliceJointCorr = mkInt("ajc", 15_000, { acct: "1111", recip: "Alice Smith", owner: "joint", hint: "joint", corr: true });
    const dDiffRecipJointGuard = runDraftSeq(fs, [{ form1099Ints: [iBobSpouse] }, { form1099Ints: [iAliceJointCorr] }]);
    assert(dDiffRecipJointGuard.form1099Ints.length === 2, `distinct recipient joint guard failed (${fs})`);
    cases += 3;

    const w2Triple = [
      { w2s: [mkW2("wp", 8_000_000, { owner: "primary", acct: "1111" })] },
      { w2s: [mkW2("wpc", 8_500_000, { owner: "primary", acct: "1111", corr: true })] },
      { w2s: [mkW2("ws", 6_000_000, { owner: "spouse", acct: "2222" })] },
    ];
    let wBase: string | undefined;
    for (const order of perms(w2Triple)) {
      const out = runDraftSeq(fs, order);
      const v = viewW2s(out.w2s);
      wBase ??= v;
      assert(v === wBase && out.w2s.length === 2 && out.w2s.reduce((a, w) => a + w.box1WagesCents, 0) === 14_500_000, `3b W-2 failed (${fs})`);
      cases += 1;
    }

    if (fs !== "mfj") {
      for (const resolvedOwner of ["primary", "spouse"] as const) {
        const u1 = mkW2("wu1", 7_000_000, { owner: "primary", fallback: true, hint: "unknown" });
        const res = mkW2("wr", 7_000_000, { owner: resolvedOwner, hint: resolvedOwner });
        const u2 = mkW2("wu2", 7_000_000, { owner: "primary", fallback: true, hint: "unknown" });
        for (const order of perms([[u1], [res], [u2]])) {
          const d = runDraftSeq(fs, order.map((w2s) => ({ w2s: [...w2s] })));
          const s = runSubmitW2s(fs, order);
          for (const out of [d, s]) {
            assert(
              out.w2s.length === 1 && out.w2s[0]?.owner === resolvedOwner && out.w2s[0]?.ownerFallback === undefined,
              `cross-batch W-2 fallback (${fs}/${resolvedOwner})`,
            );
            cases += 1;
          }
        }
      }
      const fbAcctless = mkW2("wfa", 7_000_000, { owner: "primary", fallback: true });
      const spAcct = mkW2("wsa", 7_000_000, { owner: "spouse", acct: "1111", hint: "spouse" });
      const spCorr = mkW2("wsc", 7_500_000, { owner: "spouse", acct: "1111", hint: "spouse", corr: true });
      const wInferred = runSubmitW2s(fs, [[fbAcctless], [spAcct], [spCorr]]);
      assert(wInferred.w2s.length === 2, `W-2 donor-inferred account must not erase accountless original (${fs})`);
      cases += 1;
    }

    const bobNoAcct = mkInt("bna", 10_000, { recip: "Bob Smith" });
    const bob1111 = mkInt("b11", 10_000, { acct: "1111", recip: "Bob Smith" });
    const bob2222Spouse = mkInt("b22s", 10_000, { acct: "2222", recip: "Bob Smith", owner: "spouse", hint: "spouse" });
    const keptSeparate = runSubmitInts(fs, [[bobNoAcct], [bob1111], [bob2222Spouse]]);
    assert(keptSeparate.form1099Ints.length === 2, `inferred 1111 must not allow ownerless matcher to drop spouse 2222 (${fs})`);
    cases += 1;

    const primNameless = mkInt("pn", 10_000, { acct: "1111", owner: "primary" });
    const primAlice = mkInt("pa", 10_000, { acct: "1111", owner: "primary", recip: "Alice Smith" });
    const spouseBob = mkInt("sb", 10_000, { acct: "1111", owner: "spouse", recip: "Bob Smith" });
    for (const pair of [[primAlice, spouseBob], [spouseBob, primAlice]]) {
      const m = mergeReconciledWithDraft(
        TaxReturnInputSchema.parse({ ...baseDraft(fs), form1099Ints: [primNameless] }),
        emptyReconciled({ form1099Ints: pair }),
        "primary",
      );
      assert(m.records.form1099Ints.length === 2 && m.ownerConflicts.length === 0, `stale nameless conflict index failed (${fs})`);
      cases += 1;
    }
  }
  return cases;
}

function verifyStructuredIngestAlgebra(): number {
  let cases = 0;
  const lotMask = mkLot("lm", 150_000, { accountId: "****1111" });
  const lotFull = mkLot("lf", 150_000, { accountId: "ACC-1111" });
  const lotDist = mkLot("ld", 150_000, { accountId: "ACC-2222" });
  const lotCorr = mkLot("lc", 180_000, { accountId: "ACC-1111", corr: true });
  const iEmpty = mkInt("se", 10_000);
  const i1111 = mkInt("s1", 10_000, { acct: "1111" });
  const i2222 = mkInt("s2", 10_000, { acct: "2222" });
  const d1111 = mkDiv("d1", 30_000, { acct: "1111" });
  const d1111c = mkDiv("d1c", 45_000, { acct: "1111", corr: true });
  const d2222 = mkDiv("d2", 30_000, { acct: "2222" });

  for (const fs of STATUSES) {
    const meta = { taxYear: 2025, filingStatus: fs, state: "none" };
    const runStruct = (steps: ReadonlyArray<{ lots?: CapitalLot[]; ints?: Form1099Int[]; divs?: Form1099Div[] }>) => {
      let cur: Record<string, unknown> = { taxYear: 2025, filingStatus: fs, state: "none" };
      for (const step of steps) {
        const sink = emptySink();
        if (step.lots) sink.capitalLots.push(...step.lots);
        if (step.ints) sink.structured1099Ints.push(...step.ints);
        if (step.divs) sink.structured1099Divs.push(...step.divs);
        cur = mergeStructuredIngest(cur, sink, [], meta).merged;
      }
      return TaxReturnInputSchema.parse(cur);
    };
    for (const perm of perms([lotMask, lotFull, lotDist])) {
      const out = runStruct(perm.map((l) => ({ lots: [l] })));
      assert(out.capitalLots.length === 2 && out.capitalLots.reduce((s, r) => s + r.proceedsCents, 0) === 300_000, `struct lots mask/full/dist (${fs})`);
      const firstLot = perm[0];
      assert(firstLot !== undefined, "expected first lot");
      const replay = runStruct([...perm.map((l) => ({ lots: [l] })), { lots: [firstLot] }]);
      assert(replay.capitalLots.length === 2, `struct lots idempotence (${fs})`);
      cases += 2;
    }
    for (const perm of perms([lotFull, lotCorr, lotDist])) {
      const out = runStruct(perm.map((l) => ({ lots: [l] })));
      assert(out.capitalLots.length === 2 && out.capitalLots.reduce((s, r) => s + r.proceedsCents, 0) === 330_000, `struct lots corr/dist (${fs})`);
      cases += 1;
    }
    const shortOrig = mkLot("ls-orig", 150_000, { accountLast4: "123" });
    const shortDist = mkLot("ls-dist", 160_000, { accountLast4: "456" });
    for (const maskedAcct of ["X123", "****X123"]) {
      const shortCorr = mkLot("ls-corr", 185_000, { accountLast4: maskedAcct, corr: true });
      const out = runStruct([{ lots: [shortOrig, shortDist] }, { lots: [shortCorr] }]);
      assert(
        out.capitalLots.length === 2 && out.capitalLots.reduce((s, r) => s + r.proceedsCents, 0) === 345_000,
        `legacy short lot ${maskedAcct} supersession (${fs})`,
      );
      cases += 1;
    }
    let intBase: string | undefined;
    for (const perm of perms([iEmpty, i1111, i2222])) {
      const out = runStruct(perm.map((r) => ({ ints: [r] })));
      const v = viewInts(out.form1099Ints);
      intBase ??= v;
      assert(v === intBase && out.form1099Ints.length === 2 && out.form1099Ints.reduce((s, r) => s + r.box1InterestCents, 0) === 20_000, `struct int empty/1111/2222 (${fs})`);
      cases += 1;
    }
    let divBase: string | undefined;
    for (const perm of perms([d1111, d1111c, d2222])) {
      const out = runStruct(perm.map((r) => ({ divs: [r] })));
      const v = viewDivs(out.form1099Divs);
      divBase ??= v;
      assert(v === divBase && out.form1099Divs.length === 2 && out.form1099Divs.reduce((s, r) => s + r.box1aOrdinaryDividendsCents, 0) === 75_000, `struct div corr/dist (${fs})`);
      cases += 1;
    }
  }
  return cases;
}

function expectedJointOwner(name: (typeof NAMES)[number], hint: (typeof ALL_HINTS)[number]): "primary" | "spouse" | "joint" | undefined {
  if (hint === "joint") return "joint";
  if (name === "Alice Smith") return "primary";
  if (name === "Bob Smith") return "spouse";
  return hint === "spouse" ? "spouse" : undefined;
}

function verifyOwnerAttributionLattice(): number {
  let cases = 0;
  for (const fs of STATUSES) {
    for (const name of NAMES) {
      for (const hint of ALL_HINTS) {
        const want = expectedJointOwner(name, hint);
        const page = normalizePageToCents(
          NativePageExtractionSchema.parse({
            pageKind: "tax_form",
            taxYear: 2025,
            legibility: "clear",
            form1099Ints: [{ payerOrEmployerName: "Chase", box1Interest: "100.00", ...(name ? { recipientName: name } : {}), ...(hint ? { ownerHint: hint } : {}) }],
            form1099Divs: [{ payerOrEmployerName: "Vanguard", box1aOrdinaryDividends: "200.00", ...(name ? { recipientName: name } : {}), ...(hint ? { ownerHint: hint } : {}) }],
            capitalLots: [{
              payerOrEmployerName: "Schwab", description: "AAPL", term: "long", source: "1099-b",
              dateAcquired: "2024-01-01", dateSold: "2025-06-01", proceeds: "1500.00", basis: "1000.00", form8949Box: "D",
              ...(name ? { recipientName: name } : {}), ...(hint ? { ownerHint: hint } : {}),
            }],
          }),
        ).page;
        const batches = nativePageRecords(page, "lat", HINTS, fs);
        const intBatch = batches.find((b) => b.kind === "1099_int");
        const divBatch = batches.find((b) => b.kind === "1099_div");
        const intRec = intBatch?.kind === "1099_int" ? intBatch.records[0] : undefined;
        const divRec = divBatch?.kind === "1099_div" ? divBatch.records[0] : undefined;
        const lotRec = reconcileNativeBrokerSales([{ pageIndex: 0, page }], 1, true, HINTS).kept[0]?.lot;
        const wantLot = want ?? (hint === "primary" ? "primary" : undefined);
        assert(intRec?.owner === want, `native 1099-INT lattice (${fs}, ${name}, ${hint}): got ${intRec?.owner}, want ${want}`);
        assert(divRec?.owner === want, `native 1099-DIV lattice (${fs}, ${name}, ${hint}): got ${divRec?.owner}, want ${want}`);
        assert(lotRec?.owner === wantLot, `native 1099-B lattice (${fs}, ${name}, ${hint}): got ${lotRec?.owner}, want ${wantLot}`);
        const engInt = attributeEngineRow("form1099Ints", { payer: "Chase", box1InterestCents: 10_000, ...(name ? { recipientName: name } : {}), ...(hint ? { ownerHint: hint } : {}) }, 0, HINTS, fs);
        const engDiv = attributeEngineRow("form1099Divs", { payer: "Vanguard", box1aOrdinaryDividendsCents: 20_000, ...(name ? { recipientName: name } : {}), ...(hint ? { ownerHint: hint } : {}) }, 0, HINTS, fs);
        const expJoint = attributeEngineRow("form1099Ints", { payer: "Chase", box1InterestCents: 10_000, owner: "joint", ...(name ? { recipientName: name } : {}) }, 0, HINTS, fs);
        assert(engInt.row.owner === want && engDiv.row.owner === want && expJoint.row.owner === "joint", `engine joint lattice (${fs}, ${name}, ${hint})`);
        if (hint === "joint" || name === "Bob Smith") {
          const conflictRes = attributeEngineRow("form1099Ints", { payer: "Chase", box1InterestCents: 10_000, owner: "primary", ...(name ? { recipientName: name } : {}), ...(hint ? { ownerHint: hint } : {}) }, 0, HINTS, fs);
          assert(conflictRes.conflict !== undefined && conflictRes.row.owner === "primary", `engine 1099-INT conflict missing (${fs}, ${name}, ${hint})`);
        }
        cases += 6;
      }
      for (const hint of INDIV_HINTS) {
        const wantOwner = name === "Alice Smith" ? "primary" : name === "Bob Smith" ? "spouse" : hint === "spouse" ? "spouse" : "primary";
        const resolved = name === "Alice Smith" || name === "Bob Smith" || hint === "primary" || hint === "spouse";
        const eng = attributeEngineRow("w2s", { employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000, ...(name ? { recipientName: name } : {}), ...(hint ? { ownerHint: hint } : {}) }, 0, HINTS, fs);
        assert(eng.row.owner === wantOwner && Boolean(eng.row.ownerUncertain) === (fs === "mfj" && !resolved) && Boolean(eng.ownerFallback) === (fs !== "mfj" && !resolved), `engine W-2 lattice (${fs}, ${name}, ${hint})`);
        cases += 1;
      }
    }

    const assemble = (rows: readonly Record<string, unknown>[], key: "w2s" | "form1099Ints") => {
      const sinks = createNativeRecordSinks();
      const meta = createNativeAssemblyMeta();
      rows.forEach((row, pageIndex) => {
        const { page } = normalizePageToCents(NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", [key]: [row] }));
        for (const batch of nativePageRecords(page, `t-${pageIndex}`, HINTS, fs)) {
          pushNativeRecords(batch, sinks);
          registerNativeBatchMeta(meta, batch, { documentIndex: 0, pageIndex, pageIdentity: "native-pdf" });
        }
      });
      return assemblePostExtractionRecords({ sinks, capitalLots: [], meta }).reconciled;
    };

    const w2 = { payerOrEmployerName: "Acme", box1Wages: "50000.00", box2FedWithheld: "5000.00" };
    for (const pair of [
      { label: "fb+spName", rows: [w2, { ...w2, employeeName: "Bob Smith" }], owner: "spouse", checkCertain: true },
      { label: "fb+spHint", rows: [w2, { ...w2, ownerHint: "spouse" }], owner: "spouse", checkCertain: fs !== "mfj" },
      { label: "unk+spName", rows: [{ ...w2, ownerHint: "unknown" }, { ...w2, employeeName: "Bob Smith" }], owner: "spouse", checkCertain: true },
      { label: "fb+prName", rows: [w2, { ...w2, employeeName: "Alice Smith" }], owner: "primary", checkCertain: true },
      { label: "fb+conflict", rows: [w2, { ...w2, employeeName: "Alice Smith", ownerHint: "spouse" }], owner: "primary", checkCertain: true },
    ]) {
      for (const order of perms(pair.rows)) {
        const out = assemble(order, "w2s");
        assert(out.w2s.length === 1 && out.w2s[0]?.owner === pair.owner && (!pair.checkCertain || out.w2s[0]?.ownerUncertain !== true), `twin ${pair.label} (${fs})`);
        cases += 1;
      }
    }
    for (const order of perms([w2, { ...w2, employeeName: "Alice Smith" }, { ...w2, employeeName: "Bob Smith" }])) {
      const out = assemble(order, "w2s");
      assert(out.w2s.length === 2 && out.w2s.map((r) => r.owner).sort().join(",") === "primary,spouse", `3-copy W-2 fallback (${fs})`);
      cases += 1;
    }

    const int0 = { payerOrEmployerName: "Chase", box1Interest: "100.00" };
    for (const order of perms([int0, { ...int0, ownerHint: "joint", recipientName: "Bob Smith" }])) {
      const out = assemble(order, "form1099Ints");
      assert(out.form1099Ints.length === 1 && out.form1099Ints[0]?.owner === "joint", `joint+ownerless INT (${fs})`);
      cases += 1;
    }
    for (const order of perms([int0, { ...int0, ownerHint: "primary" }, { ...int0, ownerHint: "joint", recipientName: "Bob Smith" }])) {
      const out = assemble(order, "form1099Ints");
      assert(out.form1099Ints.map((r) => r.owner ?? "primary").sort().join(",") === "joint,primary", `3-copy joint+primary+ownerless (${fs})`);
      cases += 1;
    }
  }
  return cases;
}

export function verifyMergeAttributionAlgebra(): number {
  return verifyDraftAndSubmitPermutations() + verifyStructuredIngestAlgebra() + verifyOwnerAttributionLattice();
}
