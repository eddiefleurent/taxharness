import { describe, expect, it } from "vitest";
import { dropPartialNativeDivs, dropPartialNativeInts } from "../../src/pipeline/partial-reads.js";
import type { RecordLifecycleLike } from "../../src/pipeline/types.js";
import { type Form1099Div, Form1099DivSchema, type Form1099Int, Form1099IntSchema } from "../../src/tax/core/schemas.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const PLACEHOLDERS = new Set(["unknown", "n/a", "na", "none", "redacted", "missing", "unassigned", "-"]);

interface OracleStateRow {
  state: string;
  withheldCents: number;
  incomeCents?: number;
}

interface OracleContext {
  native: WeakSet<object>;
  accounts: WeakMap<object, string>;
  identities: WeakMap<object, string>;
  docIds: WeakMap<object, string>;
  owners: WeakMap<object, string>;
  docIdSets: WeakMap<object, Set<string>>;
  lifecycles: RecordLifecycleLike;
}

function oracleNormText(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase().replace(/\.$/, "");
}

function oracleNormAccount(raw: string | undefined): string {
  const s = raw?.trim().toLowerCase() ?? "";
  return PLACEHOLDERS.has(s) ? "" : s;
}

function oracleDocs(record: object, ctx: OracleContext): Set<string> {
  const set = ctx.docIdSets.get(record);
  if (set && set.size > 0) return new Set([...set].map((d) => d.trim().toLowerCase()).filter((d) => d !== ""));
  const single = ctx.docIds.get(record)?.trim().toLowerCase() ?? "";
  return single ? new Set([single]) : new Set();
}

function oracleOwner(record: object, ctx: OracleContext): string {
  const fromMap = ctx.owners.get(record)?.trim().toLowerCase() ?? "";
  if (fromMap === "primary" || fromMap === "spouse") return fromMap;
  if ("owner" in record && typeof record.owner === "string") {
    const o = record.owner.trim().toLowerCase();
    if (o === "primary" || o === "spouse") return o;
  }
  return "";
}

function oracleRecipient(record: object, ctx: OracleContext): string {
  const meta = ctx.lifecycles.get(record)?.recipient;
  if (typeof meta === "string" && meta.trim() !== "") return meta.replace(/\s+/g, " ").trim().toLowerCase();
  return "";
}

function oracleProvenance(identity: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(identity);
  } catch {
    return identity;
  }
  if (!Array.isArray(parsed)) return identity;
  if (parsed.length === 2 && typeof parsed[0] === "string") {
    try {
      const inner: unknown = JSON.parse(parsed[0]);
      if (Array.isArray(inner)) return JSON.stringify([[inner[0]], parsed[1]]);
    } catch {
      return identity;
    }
  }
  return JSON.stringify([parsed[0]]);
}

function oracleStateTuple(rows: readonly OracleStateRow[] | undefined): Array<readonly [string, number, number]> {
  return (rows ?? [])
    .map((r): readonly [string, number, number] => [r.state.trim().toUpperCase(), r.withheldCents, r.incomeCents ?? 0])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1] || a[2] - b[2]));
}

function oracleCoversAdditional(
  rich: ReadonlyArray<readonly [string, number, number]>,
  sub: ReadonlyArray<readonly [string, number, number]>,
): boolean {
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

function oracleDropPartial<T extends object>(
  records: readonly T[],
  ctx: OracleContext,
  payerOf: (r: T) => string,
  anchorOf: (r: T) => number,
  amountsOf: (r: T) => readonly number[],
  stateOf: (r: T) => { state: string; withheld: number; additional: ReadonlyArray<readonly [string, number, number]> },
  formLabel: string,
): { kept: T[]; warnings: Array<{ filename: string; message: string }> } {
  const stateWeight = (r: T): number => {
    const s = stateOf(r);
    let score = (s.state !== "" ? 1 : 0) + (s.withheld !== 0 ? 1 : 0);
    for (const row of s.additional) {
      score += 1 + (row[1] !== 0 ? 1 : 0) + (row[2] !== 0 ? 1 : 0);
    }
    return score;
  };
  const covers = (rich: T, partial: T): boolean => {
    if (rich === partial || !ctx.native.has(rich) || !ctx.native.has(partial)) return false;
    const lifeA = ctx.lifecycles.get(rich)?.lifecycle;
    const lifeB = ctx.lifecycles.get(partial)?.lifecycle;
    if ((lifeA === "corrected") !== (lifeB === "corrected") || (lifeA && lifeB && lifeA !== lifeB)) return false;
    const rRec = oracleRecipient(rich, ctx);
    const pRec = oracleRecipient(partial, ctx);
    if (rRec !== "" && pRec !== "" && rRec !== pRec) return false;
    const rDocs = oracleDocs(rich, ctx);
    const pDocs = oracleDocs(partial, ctx);
    const accA = oracleNormAccount(ctx.accounts.get(rich));
    const accB = oracleNormAccount(ctx.accounts.get(partial));
    if ((!accA || !accB) && rDocs.size > 0 && pDocs.size > 0 && ![...rDocs].some((d) => pDocs.has(d))) return false;
    const rOwn = oracleOwner(rich, ctx);
    const pOwn = oracleOwner(partial, ctx);
    if (rOwn !== "" && pOwn !== "" && rOwn !== pOwn) return false;
    if (anchorOf(rich) !== anchorOf(partial)) return false;
    const pA = oracleNormText(payerOf(rich));
    const pB = oracleNormText(payerOf(partial));
    if (pA !== pB && pA !== "unknown payer" && pB !== "unknown payer") return false;
    if (accA !== "" && accB !== "" && accA !== accB) return false;
    const rAmt = amountsOf(rich);
    const pAmt = amountsOf(partial);
    if (!pAmt.every((v, i) => v === 0 || v === rAmt[i])) return false;
    const rState = stateOf(rich);
    const pState = stateOf(partial);
    if (pState.state !== "" && pState.state !== rState.state) return false;
    if (pState.withheld !== 0 && pState.withheld !== rState.withheld) return false;
    if (!oracleCoversAdditional(rState.additional, pState.additional)) return false;
    return anchorOf(partial) !== 0 || pAmt.some((v, i) => v !== 0 && v === rAmt[i]) || stateWeight(partial) > 0;
  };
  const weight = (r: T) => amountsOf(r).filter((v) => v !== 0).length + stateWeight(r);
  const provMismatch = (a: T, b: T): boolean => {
    const idA = ctx.identities.get(a)?.trim();
    const idB = ctx.identities.get(b)?.trim();
    const pA = oracleNormText(payerOf(a));
    const pB = oracleNormText(payerOf(b));
    return (
      pB !== "unknown payer" && pB !== "" && pA === pB && Boolean(idA) && Boolean(idB) && oracleProvenance(idA!) !== oracleProvenance(idB!)
    );
  };
  const hasAmbigAccounts = (u: T): boolean => {
    const accs = new Set<string>();
    for (const c of records) {
      if (c === u) continue;
      const ca = oracleNormAccount(ctx.accounts.get(c));
      if (ca === "" || (!covers(u, c) && !covers(c, u))) continue;
      if (provMismatch(u, c)) continue;
      accs.add(ca);
      if (accs.size >= 2) return true;
    }
    return false;
  };
  const coversMulti = (other: T, attrOf: (r: T) => string): boolean => {
    const seen = new Set<string>();
    for (const c of records) {
      const v = attrOf(c);
      if (c === other || v === "" || !covers(other, c)) continue;
      if (provMismatch(other, c)) continue;
      seen.add(v);
      if (seen.size >= 2) return true;
    }
    return false;
  };
  const pending: Array<{ record: T; other: T; target: T; reason: string }> = [];
  const kept = records.filter(
    (record, index) =>
      !records.some((other, otherIndex) => {
        if (!covers(other, record)) return false;
        if (provMismatch(other, record)) return false;
        const oOwn = oracleOwner(other, ctx);
        const rOwn = oracleOwner(record, ctx);
        if (oOwn === "" && rOwn !== "" && coversMulti(other, (r) => oracleOwner(r, ctx))) {
          pending.push({ record, other, target: other, reason: "owner" });
          return false;
        }
        const oRec = oracleRecipient(other, ctx);
        const rRec = oracleRecipient(record, ctx);
        if (oRec === "" && rRec !== "" && coversMulti(other, (r) => oracleRecipient(r, ctx))) {
          pending.push({ record, other, target: other, reason: "recipient" });
          return false;
        }
        const oPay = oracleNormText(payerOf(other));
        const rPay = oracleNormText(payerOf(record));
        const oUnk = oPay === "unknown payer";
        const rUnk = rPay === "unknown payer";
        const oNamed = !oUnk && oPay !== "";
        const rNamed = !rUnk && rPay !== "";
        if (oUnk && rNamed) {
          const named = new Set<string>();
          for (const c of records) {
            if (c === other) continue;
            const cp = oracleNormText(payerOf(c));
            if (cp === "" || cp === "unknown payer" || !covers(other, c)) continue;
            named.add(cp);
            if (named.size >= 2) break;
          }
          if (named.size >= 2) {
            pending.push({ record, other, target: other, reason: "payer" });
            return false;
          }
        }
        if (!oracleNormAccount(ctx.accounts.get(other)) && hasAmbigAccounts(other)) {
          pending.push({ record, other, target: other, reason: "account" });
          return false;
        }
        if (!oracleNormAccount(ctx.accounts.get(record)) && hasAmbigAccounts(record)) {
          pending.push({ record, other, target: record, reason: "account" });
          return false;
        }
        if (weight(other) > weight(record)) return true;
        if (!covers(record, other)) return true;
        if (oUnk && rNamed) return false;
        if (oNamed && rUnk) return true;
        if (oOwn === "" && rOwn !== "") return false;
        if (oOwn !== "" && rOwn === "") return true;
        if (oRec === "" && rRec !== "") return false;
        if (oRec !== "" && rRec === "") return true;
        return otherIndex < index;
      }),
  );
  const keptSet = new Set(kept);
  const seenMsg = new Set<string>();
  const warnings: Array<{ filename: string; message: string }> = [];
  for (const { record, other, target, reason } of pending) {
    if (!keptSet.has(record) || !keptSet.has(other)) continue;
    const filename = [...oracleDocs(target, ctx)][0] ?? formLabel;
    const label = payerOf(target).trim() || "Unknown payer";
    const message = `${formLabel} for ${label} has ambiguous ${reason} attribution across matching records. TaxHarness kept the matching records; review for possible duplicates before filing.`;
    const key = JSON.stringify([filename, message]);
    if (seenMsg.has(key)) continue;
    seenMsg.add(key);
    warnings.push({ filename, message });
  }
  return { kept, warnings };
}

const PAYERS = ["Bank Alpha", "Bank Alpha.", "Bank Beta", "Unknown payer", "UNKNOWN PAYER"];
const ACCOUNTS = ["", "", "1001", "2002", "n/a", "redacted"];
const DOCS = ["", "doc-a.pdf", "doc-b.pdf"];
const OWNERS = ["", "", "primary", "spouse"];
const RECIPIENTS = ["", "", "Alice Smith", "Bob Smith"];
const LIFECYCLES: Array<string | undefined> = [undefined, "normal", "corrected", "superseded_original"];
const IDENTITIES = ["", '["prov-1","a"]', '["prov-2","b"]', JSON.stringify([JSON.stringify(["nested-1", "x"]), "p"])];
const STATES = ["", "CA", "NY"];

function attachMeta(record: object, rng: SeededRng, ctx: OracleContext): void {
  if (rng.bool(0.85)) ctx.native.add(record);
  const acc = rng.pick(ACCOUNTS);
  if (acc !== "") ctx.accounts.set(record, acc);
  const id = rng.pick(IDENTITIES);
  if (id !== "") ctx.identities.set(record, id);
  const doc = rng.pick(DOCS);
  if (doc !== "") ctx.docIds.set(record, doc);
  if (rng.bool(0.25)) {
    const s = new Set<string>();
    if (rng.bool(0.7)) s.add(rng.pick(DOCS.slice(1)));
    if (rng.bool(0.4)) s.add(rng.pick(DOCS.slice(1)));
    if (s.size > 0) ctx.docIdSets.set(record, s);
  }
  const owner = rng.pick(OWNERS);
  if (owner !== "") ctx.owners.set(record, owner);
  const lc = rng.pick(LIFECYCLES);
  const rec = rng.pick(RECIPIENTS);
  if (lc !== undefined || rec !== "") {
    ctx.lifecycles.set(record, { lifecycle: lc ?? "normal", ...(rec !== "" ? { recipient: rec } : {}) });
  }
}

function generateIntCase(rng: SeededRng): { records: Form1099Int[]; ctx: OracleContext } {
  const ctx: OracleContext = {
    native: new WeakSet(),
    accounts: new WeakMap(),
    identities: new WeakMap(),
    docIds: new WeakMap(),
    owners: new WeakMap(),
    docIdSets: new WeakMap(),
    lifecycles: new WeakMap(),
  };
  const count = rng.int(1, 14);
  const records: Form1099Int[] = [];
  for (let i = 0; i < count; i++) {
    const state = rng.pick(STATES);
    const rec = Form1099IntSchema.parse({
      id: `int-${i}`,
      payer: rng.pick(PAYERS),
      box1InterestCents: rng.pick([0, 10_000, 25_000]),
      box2EarlyWithdrawalPenaltyCents: rng.pick([0, 500]),
      box3UsTreasuryInterestCents: rng.pick([0, 1_000]),
      box4FedWithheldCents: rng.pick([0, 2_000]),
      box6ForeignTaxPaidCents: rng.pick([0, 300]),
      box8TaxExemptInterestCents: rng.pick([0, 400]),
      box9PrivateActivityBondInterestCents: rng.pick([0, 200]),
      ...(state !== "" ? { state } : {}),
      box17StateWithholdingCents: rng.pick([0, 700]),
      ...(rng.bool(0.25) ? { additionalStates: [{ state: rng.pick(["CA", "NY"]), withheldCents: rng.pick([0, 100]) }] } : {}),
    });
    attachMeta(rec, rng, ctx);
    records.push(rec);
  }
  return { records, ctx };
}

function generateDivCase(rng: SeededRng): { records: Form1099Div[]; ctx: OracleContext } {
  const ctx: OracleContext = {
    native: new WeakSet(),
    accounts: new WeakMap(),
    identities: new WeakMap(),
    docIds: new WeakMap(),
    owners: new WeakMap(),
    docIdSets: new WeakMap(),
    lifecycles: new WeakMap(),
  };
  const count = rng.int(1, 14);
  const records: Form1099Div[] = [];
  for (let i = 0; i < count; i++) {
    const state = rng.pick(STATES);
    const rec = Form1099DivSchema.parse({
      id: `div-${i}`,
      payer: rng.pick(PAYERS),
      box1aOrdinaryDividendsCents: rng.pick([0, 50_000, 80_000]),
      box1bQualifiedDividendsCents: rng.pick([0, 20_000]),
      box2aCapitalGainDistCents: rng.pick([0, 5_000]),
      box4FedWithheldCents: rng.pick([0, 3_000]),
      section199aDividendsCents: rng.pick([0, 1_500]),
      box7ForeignTaxPaidCents: rng.pick([0, 600]),
      exemptInterestDividendsCents: rng.pick([0, 400]),
      usTreasuryDividendCents: rng.pick([0, 900]),
      ...(state !== "" ? { state } : {}),
      box16StateWithholdingCents: rng.pick([0, 800]),
      ...(rng.bool(0.25) ? { additionalStates: [{ state: rng.pick(["CA", "NY"]), withheldCents: rng.pick([0, 150]) }] } : {}),
    });
    attachMeta(rec, rng, ctx);
    records.push(rec);
  }
  return { records, ctx };
}

describe("partial native read pre-indexing and MCP pre-dedupe form row caps", () => {
  it("matches the independent brute-force oracle on randomized Form1099Int batches", () => {
    runProperty({
      name: "dropPartialNativeInts oracle parity",
      baseSeed: 20260401,
      runs: 150,
      generate: generateIntCase,
      check: ({ records, ctx }) => {
        const actualWarnings: Array<{ filename: string; message: string }> = [];
        const actualKept = dropPartialNativeInts(
          records,
          ctx.native,
          ctx.accounts,
          ctx.identities,
          ctx.docIds,
          ctx.owners,
          ctx.docIdSets,
          ctx.lifecycles,
          actualWarnings,
        );
        const expected = oracleDropPartial(
          records,
          ctx,
          (r) => r.payer,
          (r) => r.box1InterestCents,
          (r) => [
            r.box2EarlyWithdrawalPenaltyCents ?? 0,
            r.box3UsTreasuryInterestCents,
            r.box4FedWithheldCents,
            r.box6ForeignTaxPaidCents ?? 0,
            r.box8TaxExemptInterestCents,
            r.box9PrivateActivityBondInterestCents ?? 0,
          ],
          (r) => ({
            state: (r.state ?? "").trim().toUpperCase(),
            withheld: r.box17StateWithholdingCents ?? 0,
            additional: oracleStateTuple(r.additionalStates),
          }),
          "Form 1099-INT",
        );
        expect(actualKept).toEqual(expected.kept);
        expect(actualWarnings).toEqual(expected.warnings);
      },
    });
  });

  it("matches the independent brute-force oracle on randomized Form1099Div batches", () => {
    runProperty({
      name: "dropPartialNativeDivs oracle parity",
      baseSeed: 20260402,
      runs: 150,
      generate: generateDivCase,
      check: ({ records, ctx }) => {
        const actualWarnings: Array<{ filename: string; message: string }> = [];
        const actualKept = dropPartialNativeDivs(
          records,
          ctx.native,
          ctx.accounts,
          ctx.identities,
          ctx.docIds,
          ctx.owners,
          ctx.docIdSets,
          ctx.lifecycles,
          actualWarnings,
        );
        const expected = oracleDropPartial(
          records,
          ctx,
          (r) => r.payer,
          (r) => r.box1aOrdinaryDividendsCents,
          (r) => [
            r.box1bQualifiedDividendsCents,
            r.box2aCapitalGainDistCents,
            r.box2bUnrecap1250GainCents ?? 0,
            r.box2dCollectiblesGainCents ?? 0,
            r.box3NondividendDistributionsCents ?? 0,
            r.box4FedWithheldCents,
            r.section199aDividendsCents,
            r.box7ForeignTaxPaidCents,
            r.exemptInterestDividendsCents,
            r.usTreasuryDividendCents,
            r.foreignPassiveIncomeCents ?? 0,
            r.foreignQualifiedDividendsAndLtcgCents ?? 0,
            r.box13SpecifiedPrivateActivityBondInterestCents ?? 0,
          ],
          (r) => ({
            state: (r.state ?? "").trim().toUpperCase(),
            withheld: r.box16StateWithholdingCents ?? 0,
            additional: oracleStateTuple(r.additionalStates),
          }),
          "Form 1099-DIV",
        );
        expect(actualKept).toEqual(expected.kept);
        expect(actualWarnings).toEqual(expected.warnings);
      },
    });
  });

  it("preserves non-native order and matches Unknown payer against named payers", () => {
    const nonNativeFirst = Form1099IntSchema.parse({ id: "nn-0", payer: "Alpha Bank", box1InterestCents: 10_000 });
    const unknownRich = Form1099IntSchema.parse({
      id: "unk-1",
      payer: "Unknown payer",
      box1InterestCents: 10_000,
      box4FedWithheldCents: 1_000,
    });
    const namedPartialA = Form1099IntSchema.parse({ id: "named-a", payer: "Alpha Bank", box1InterestCents: 10_000 });
    const namedPartialB = Form1099IntSchema.parse({ id: "named-b", payer: "Beta Bank", box1InterestCents: 10_000 });
    const nonNativeLast = Form1099IntSchema.parse({ id: "nn-1", payer: "Beta Bank", box1InterestCents: 10_000 });
    const native = new WeakSet<object>([unknownRich, namedPartialA, namedPartialB]);
    const docs = new WeakMap<object, string>([
      [unknownRich, "doc-1.pdf"],
      [namedPartialA, "doc-1.pdf"],
      [namedPartialB, "doc-1.pdf"],
    ]);
    const warnings: Array<{ filename: string; message: string }> = [];
    const kept = dropPartialNativeInts(
      [nonNativeFirst, unknownRich, namedPartialA, namedPartialB, nonNativeLast],
      native,
      undefined,
      undefined,
      docs,
      undefined,
      undefined,
      undefined,
      warnings,
    );
    expect(kept.map((r) => r.id)).toEqual(["nn-0", "unk-1", "named-a", "named-b", "nn-1"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("ambiguous payer attribution");
  });

  it("handles 800-record shared-anchor native batches with deduplicated ambiguity warnings", () => {
    const native = new WeakSet<object>();
    const accounts = new WeakMap<object, string>();
    const docs = new WeakMap<object, string>();
    const records: Form1099Int[] = [];
    const accountless = Form1099IntSchema.parse({
      id: "int-shared-0",
      payer: "Shared Anchor Bank",
      box1InterestCents: 123_456,
      box4FedWithheldCents: 12_345,
    });
    native.add(accountless);
    docs.set(accountless, "shared.pdf");
    records.push(accountless);
    for (let i = 1; i < 800; i++) {
      const rec = Form1099IntSchema.parse({ id: `int-shared-${i}`, payer: "Shared Anchor Bank", box1InterestCents: 123_456 });
      native.add(rec);
      accounts.set(rec, String(1000 + i));
      docs.set(rec, "shared.pdf");
      records.push(rec);
    }
    const warnings: Array<{ filename: string; message: string }> = [];
    const kept = dropPartialNativeInts(records, native, accounts, undefined, docs, undefined, undefined, undefined, warnings);
    expect(kept).toHaveLength(800);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("ambiguous account attribution");
  });
});
