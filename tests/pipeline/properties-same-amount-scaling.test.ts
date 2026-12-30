import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { reconcileCrossBatchKind } from "../../src/pipeline/draft-lifecycle-merge.js";
import { pairSameAmountCorrections } from "../../src/pipeline/draft-same-amount-match.js";
import type { RecordLifecycleMeta } from "../../src/pipeline/statement-lifecycle.js";
import { type CapitalLot, CapitalLotSchema } from "../../src/tax/core/schemas.js";

const TOKEN_KIND_RE = /^<([a-z][a-z0-9_]*)_[a-f0-9]{8}>$/;
const PII_ACCOUNT_RE = /^<[a-z][a-z0-9_]*_[a-f0-9]{8}>$/;

interface RefEntry {
  data: { id: string; broker: string; owner?: string; source?: string };
  signature: string;
  meta: RecordLifecycleMeta;
}

interface RefScope {
  party: string;
  owner?: string;
  ownerHint?: string | null;
  account: string | null;
  recipient: string | null;
}

function refNormalizeParty(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function refIsTokenized(account: string | null | undefined): boolean {
  return account !== null && account !== undefined && /^<[a-z0-9_]+_[0-9a-f]+>$/.test(account.trim().toLowerCase());
}

function refIsMaskedOrLast4(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return digits.length === 4 || (digits.length >= 4 && /[x*]/i.test(value));
}

function refAccountsCompatible(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return true;
  if (a.toLowerCase() === b.toLowerCase()) return true;
  if (PII_ACCOUNT_RE.test(a.toLowerCase()) || PII_ACCOUNT_RE.test(b.toLowerCase())) return false;
  const da = a.replace(/\D/g, "");
  const db = b.replace(/\D/g, "");
  return da.length >= 4 && db.length >= 4 && (refIsMaskedOrLast4(a) || refIsMaskedOrLast4(b)) && da.slice(-4) === db.slice(-4);
}

function refRecipientsCompatible(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return true;
  const ka = TOKEN_KIND_RE.exec(a)?.[1] ?? null;
  const kb = TOKEN_KIND_RE.exec(b)?.[1] ?? null;
  if (ka !== null && kb !== null && ka !== kb) return true;
  return a === b;
}

function refScopesCompatible(a: RefScope, b: RefScope): boolean {
  if (!a.party || !b.party || a.party !== b.party) return false;
  if (a.owner !== undefined && b.owner !== undefined && a.owner !== b.owner) return false;
  return (
    refAccountsCompatible(a.account, b.account) &&
    refRecipientsCompatible(a.recipient, b.recipient) &&
    (!a.ownerHint || !b.ownerHint || a.ownerHint === b.ownerHint)
  );
}

function refScopesStrong(a: RefScope, b: RefScope): boolean {
  if (!refScopesCompatible(a, b)) return false;
  const byAccount = a.account !== null && b.account !== null && refAccountsCompatible(a.account, b.account);
  const byRecipient =
    a.recipient !== null && b.recipient !== null && a.recipient === b.recipient && a.account === null && b.account === null;
  return byAccount || byRecipient;
}

function bruteForcePairSameAmount(entries: readonly RefEntry[]): {
  pairedIds: string[];
  states: Array<{ id: string; lifecycle: string; matched: boolean }>;
} {
  const clones = entries.map((e) => ({ data: e.data, signature: e.signature, meta: { ...e.meta } }));
  const originals = clones.filter((e) => e.meta.lifecycle === "normal");
  const corrections = clones.filter((e) => e.meta.lifecycle === "corrected");
  const pairScopes = (o: RecordLifecycleMeta, c: RecordLifecycleMeta): [RefScope, RefScope] => {
    const mixed = refIsTokenized(o.account) !== refIsTokenized(c.account);
    const toScope = (m: RecordLifecycleMeta): RefScope => ({
      party: "same-signature",
      ownerHint: m.ownerHint ?? null,
      recipient: m.recipient,
      account: mixed && refIsTokenized(m.account) ? null : m.account,
    });
    return [toScope(o), toScope(c)];
  };
  const stmtScope = (e: RefEntry): RefScope => {
    const party = refNormalizeParty(e.data.broker);
    const form = e.data.source === "crypto" ? "crypto" : "";
    return {
      party: party ? `${form}:${party}` : "",
      ...(e.data.owner ? { owner: e.data.owner } : {}),
      ownerHint: e.meta.ownerHint ?? null,
      recipient: e.meta.recipient,
      account: e.meta.account,
    };
  };
  const strong = (o: RefEntry, c: RefEntry) =>
    o.signature === c.signature ? refScopesStrong(...pairScopes(o.meta, c.meta)) : refScopesStrong(stmtScope(o), stmtScope(c));
  const compat = (o: RefEntry, c: RefEntry) => o.signature === c.signature && refScopesCompatible(...pairScopes(o.meta, c.meta));
  const claims = (o: RefEntry, c: RefEntry) => o.signature === c.signature && strong(o, c);
  const claimed = originals.filter((o) => corrections.some((c) => claims(o, c)));
  const claimants = corrections.filter((c) => claimed.some((o) => claims(o, c)));
  const unclaimed = originals.filter((o) => !claimed.includes(o));
  const rank = (e: RefEntry) => (e.meta.account ? 4 : 0) + (e.meta.recipient ? 2 : 0) + (e.meta.ownerHint ? 1 : 0);
  const open = corrections.filter((c) => !claimants.includes(c) && !unclaimed.some((o) => strong(o, c))).sort((a, b) => rank(b) - rank(a));
  const matching = new Map<RefEntry, RefEntry>();
  const assign = (c: RefEntry, seen: Set<RefEntry>): boolean => {
    for (const o of unclaimed) {
      if (seen.has(o) || !compat(o, c)) continue;
      seen.add(o);
      const holder = matching.get(o);
      if (holder === undefined || assign(holder, seen)) {
        matching.set(o, c);
        return true;
      }
    }
    return false;
  };
  for (const c of open) assign(c, new Set());
  const interchangeable = new Set(unclaimed.filter((o) => !matching.has(o)));
  for (const spare of interchangeable) {
    for (const [o, c] of matching) {
      if (compat(spare, c)) interchangeable.add(o);
    }
  }
  const paired = new Set<string>();
  for (const o of unclaimed.filter((u) => !interchangeable.has(u))) {
    const c = matching.get(o);
    if (!c) continue;
    o.meta.lifecycle = "superseded_original";
    paired.add(c.data.id);
    paired.add(o.data.id);
  }
  for (const e of [...claimants, ...claimed]) e.meta.matched = true;
  for (const o of claimed) o.meta.lifecycle = "superseded_original";
  return {
    pairedIds: [...paired].sort(),
    states: clones.map((e) => ({ id: e.data.id, lifecycle: e.meta.lifecycle, matched: Boolean(e.meta.matched) })),
  };
}

function makeEntry(
  id: string,
  lifecycle: "normal" | "corrected",
  account: string | null,
  recipient: string | null,
  ownerHint?: string,
): RefEntry {
  return {
    data: { id, broker: "Fidelity", source: "1099-b" },
    signature: "sig-same",
    meta: {
      lifecycle,
      account,
      recipient,
      ...(ownerHint ? { ownerHint } : {}),
      documentIndex: lifecycle === "normal" ? 1 : 2,
      pageIndex: 0,
    },
  };
}

function measurePairing(entries: readonly RefEntry[]) {
  let scopeReads = 0;
  const observed = entries.map((entry) => ({
    data: entry.data,
    signature: entry.signature,
    get meta() {
      scopeReads++;
      return entry.meta;
    },
  }));
  const work = { edgeInspections: 0 };
  const paired = pairSameAmountCorrections(observed, "", work);
  const expectLinearWork = () => {
    expect(scopeReads).toBeGreaterThan(0);
    expect(scopeReads).toBeLessThanOrEqual(32 * entries.length);
    expect(work.edgeInspections).toBeGreaterThan(0);
    expect(work.edgeInspections).toBeLessThanOrEqual(32 * entries.length);
  };
  return { paired, expectLinearWork };
}

function makeSameAmountLot(index: number, overrides: Partial<CapitalLot> = {}): CapitalLot {
  return CapitalLotSchema.parse({
    id: `lot-${index}`,
    source: "1099-b",
    broker: "Fidelity",
    description: "10 sh VTI",
    dateAcquired: "2024-01-10",
    dateSold: "2025-03-15",
    proceedsCents: 100_000,
    costBasisCents: 80_000,
    washSaleDisallowedCents: 0,
    term: "long",
    covered: true,
    reportedOn1099B: true,
    ...overrides,
  });
}

describe("scope-class capacitated flow matching parity and scaling", () => {
  it("property: matches independent brute-force bipartite oracle across randomized scopes, PII token kinds, and specificity orders", async () => {
    const specArb = fc.record({
      broker: fc.constantFrom("Fidelity", "Schwab", "Vanguard"),
      source: fc.constantFrom("1099-b", "crypto"),
      owner: fc.constantFrom(undefined, "primary", "spouse"),
      signature: fc.constantFrom("sig-a", "sig-b"),
      lifecycle: fc.constantFrom("normal" as const, "corrected" as const),
      account: fc.constantFrom(null, "1111", "xxxx1111", "ACCT-00001111", "2222", "3333", "<account_11111111>", "<account_22222222>"),
      recipient: fc.constantFrom(
        null,
        "pat",
        "sam",
        "<name_11111111>",
        "<name_22222222>",
        "<ssn_33333333>",
        "<tin_44444444>",
        "<ein_55555555>",
      ),
      ownerHint: fc.constantFrom(undefined, "primary", "spouse", "joint"),
    });

    await fc.assert(
      fc.property(fc.array(specArb, { minLength: 1, maxLength: 24 }), (specs) => {
        const entries: RefEntry[] = specs.map((spec, i) => ({
          data: { id: `r-${i}`, broker: spec.broker, source: spec.source, ...(spec.owner !== undefined ? { owner: spec.owner } : {}) },
          signature: spec.signature,
          meta: {
            lifecycle: spec.lifecycle,
            account: spec.account,
            recipient: spec.recipient,
            ...(spec.ownerHint ? { ownerHint: spec.ownerHint } : {}),
            documentIndex: spec.lifecycle === "normal" ? 1 : 2,
            pageIndex: i,
          },
        }));

        const expected = bruteForcePairSameAmount(entries);
        const actualEntries = entries.map((e) => ({ data: e.data, signature: e.signature, meta: { ...e.meta } }));
        const actualPaired = pairSameAmountCorrections(actualEntries);
        const actualPairedIds = actualEntries
          .filter((e) => actualPaired.has(e.data))
          .map((e) => e.data.id)
          .sort();
        const actualStates = actualEntries.map((e) => ({ id: e.data.id, lifecycle: e.meta.lifecycle, matched: Boolean(e.meta.matched) }));

        expect(actualPairedIds).toEqual(expected.pairedIds);
        expect(actualStates).toEqual(expected.states);
      }),
      { numRuns: 150 },
    );
  });

  it("matches 4,000 identical-scope originals and 6,000 corrections with bounded work", () => {
    const originals = Array.from({ length: 4_000 }, (_, i) => makeEntry(`o-${i}`, "normal", null, null));
    const corrections = Array.from({ length: 6_000 }, (_, i) => makeEntry(`c-${i}`, "corrected", null, null));
    const entries = [...originals, ...corrections];

    const { paired, expectLinearWork } = measurePairing(entries);
    expect(originals.every((e) => e.meta.lifecycle === "superseded_original")).toBe(true);
    expect(paired.size).toBe(8_000);
    expectLinearWork();
  });

  it("handles 5,000 distinct accounts and 5,000 distinct recipients with bounded work", () => {
    const accountOriginals = Array.from({ length: 4_000 }, (_, i) =>
      makeEntry(`oa-${i}`, "normal", `ACCT-${String(i).padStart(8, "0")}`, null),
    );
    const accountCorrections = Array.from({ length: 6_000 }, (_, i) =>
      makeEntry(`ca-${i}`, "corrected", i < 5_000 ? `<account_${i.toString(16).padStart(8, "0")}>` : null, null),
    );
    const accounts = measurePairing([...accountOriginals, ...accountCorrections]);
    expect(accountOriginals.every((e) => e.meta.lifecycle === "superseded_original")).toBe(true);
    expect(accounts.paired.size).toBe(8_000);
    accounts.expectLinearWork();

    const recOriginals = Array.from({ length: 4_000 }, (_, i) =>
      makeEntry(`or-${i}`, "normal", i % 2 === 0 ? `ACCT-${String(i).padStart(8, "0")}` : null, `recipient-${i}`),
    );
    const recCorrections = Array.from({ length: 6_000 }, (_, i) => {
      const rec = i < 4_000 ? `recipient-${i}` : i < 5_000 ? `<name_${i.toString(16).padStart(8, "0")}>` : null;
      return makeEntry(`cr-${i}`, "corrected", i % 2 === 0 ? `<account_${i.toString(16).padStart(8, "0")}>` : null, rec);
    });
    const recipients = measurePairing([...recOriginals, ...recCorrections]);
    expect(recOriginals.every((e) => e.meta.lifecycle === "superseded_original")).toBe(true);
    expect(recipients.paired.size).toBe(4_000);
    recipients.expectLinearWork();
  });

  it("property: preserves earlier correction priority across and beyond 33 distinct runs and >256 graph nodes", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(0, 1, 30, 31, 32, 33, 64, 140),
        fc.integer({ min: 1, max: 3 }),
        fc.boolean(),
        (fillerCount, origCount, earlyIsSsn) => {
          const originals = Array.from({ length: origCount }, (_, i) =>
            makeEntry(`o-${i}`, "normal", null, `<name_${(i + 1).toString(16).padStart(8, "0")}>`),
          );
          const earlyRec = (i: number) =>
            earlyIsSsn ? `<ssn_${(i + 1).toString(16).padStart(8, "0")}>` : `<name_${(i + 1).toString(16).padStart(8, "0")}>`;
          const lateRec = (i: number) =>
            earlyIsSsn ? `<name_${(i + 1).toString(16).padStart(8, "0")}>` : `<ssn_${(i + 1).toString(16).padStart(8, "0")}>`;
          const early = Array.from({ length: origCount }, (_, i) =>
            makeEntry(`c-early-${i}`, "corrected", `ACCT-${String(1000 + i)}`, earlyRec(i)),
          );
          const fillers = Array.from({ length: fillerCount }, (_, i) =>
            makeEntry(`c-fill-${i}`, "corrected", `ACCT-${String(2000 + i)}`, `unrelated-${i}`),
          );
          const late = Array.from({ length: origCount }, (_, i) =>
            makeEntry(`c-late-${i}`, "corrected", `ACCT-${String(9000 + i)}`, lateRec(i)),
          );
          const entries = [...originals, ...early, ...fillers, ...late];

          const expected = bruteForcePairSameAmount(entries);
          const actualEntries = entries.map((e) => ({ data: e.data, signature: e.signature, meta: { ...e.meta } }));
          const actualPaired = pairSameAmountCorrections(actualEntries);
          const actualPairedIds = actualEntries
            .filter((e) => actualPaired.has(e.data))
            .map((e) => e.data.id)
            .sort();
          const actualStates = actualEntries.map((e) => ({ id: e.data.id, lifecycle: e.meta.lifecycle, matched: Boolean(e.meta.matched) }));

          expect(actualPairedIds).toEqual(expected.pairedIds);
          expect(actualStates).toEqual(expected.states);
          for (let i = 0; i < origCount; i++) {
            expect(actualPairedIds).toContain(`c-early-${i}`);
            expect(actualPairedIds).not.toContain(`c-late-${i}`);
          }
        },
      ),
      { numRuns: 48 },
    );
  });

  it("property: matches brute-force priority with >32 distinct runs in one tier, multi-tier re-routing, and interleaved classes", async () => {
    const origArb = fc.record({
      account: fc.constantFrom(null, "<account_11111111>"),
      recipient: fc.constantFrom(null, "<name_11111111>", "<name_22222222>", "<ssn_33333333>", "<tin_44444444>"),
      ownerHint: fc.constantFrom(undefined, "primary", "spouse"),
    });
    const tierSixRecArb = fc.constantFrom("<name_11111111>", "<name_22222222>", "<ssn_33333333>", "<tin_44444444>", "<ein_55555555>");
    const tierSevenArb = fc.record({ recipient: tierSixRecArb, ownerHint: fc.constantFrom("primary", "spouse") });

    await fc.assert(
      fc.property(
        fc.array(origArb, { minLength: 2, maxLength: 8 }),
        fc.array(tierSevenArb, { minLength: 0, maxLength: 4 }),
        fc.array(
          fc.oneof(
            tierSixRecArb,
            fc.integer({ min: 0, max: 40 }).map((n) => `other-${n}`),
          ),
          { minLength: 33, maxLength: 48 },
        ),
        (origSpecs, tierSevenSpecs, tierSixRecs) => {
          const originals = origSpecs.map((spec, i) => makeEntry(`o-${i}`, "normal", spec.account, spec.recipient, spec.ownerHint));
          const tierSeven = tierSevenSpecs.map((spec, i) => makeEntry(`c7-${i}`, "corrected", "1111", spec.recipient, spec.ownerHint));
          const tierSix = tierSixRecs.map((rec, i) =>
            makeEntry(`c6-${i}`, "corrected", "2222", i < 33 && rec.startsWith("other-") ? `other-u-${i}` : rec),
          );
          const entries = [...originals, ...tierSeven, ...tierSix];

          const expected = bruteForcePairSameAmount(entries);
          const actualEntries = entries.map((e) => ({ data: e.data, signature: e.signature, meta: { ...e.meta } }));
          const actualPaired = pairSameAmountCorrections(actualEntries);
          const actualPairedIds = actualEntries
            .filter((e) => actualPaired.has(e.data))
            .map((e) => e.data.id)
            .sort();
          const actualStates = actualEntries.map((e) => ({ id: e.data.id, lifecycle: e.meta.lifecycle, matched: Boolean(e.meta.matched) }));

          expect(actualPairedIds).toEqual(expected.pairedIds);
          expect(actualStates).toEqual(expected.states);
        },
      ),
      { numRuns: 80 },
    );
  });

  it("preserves priority with bounded edge inspections for 4,000 contending corrections with shorter-path later matches", () => {
    const count = 2_000;
    const originals = Array.from({ length: count }, (_, i) =>
      makeEntry(`os-${i}`, "normal", null, `<name_${(i + 1).toString(16).padStart(8, "0")}>`),
    );
    const interleaved: RefEntry[] = [];
    for (let i = 0; i < count; i++) {
      interleaved.push(
        makeEntry(`cs-early-${i}`, "corrected", `ACCT-${String(10_000 + i)}`, `<ssn_${(i + 1).toString(16).padStart(8, "0")}>`),
      );
      interleaved.push(
        makeEntry(`cs-late-${i}`, "corrected", `ACCT-${String(20_000 + i)}`, `<name_${(i + 1).toString(16).padStart(8, "0")}>`),
      );
    }

    const { paired, expectLinearWork } = measurePairing([...originals, ...interleaved]);

    expect(originals.every((e) => e.meta.lifecycle === "superseded_original")).toBe(true);
    const expectedWinners = interleaved.slice(0, count);
    const expectedLosers = interleaved.slice(count);
    expect(expectedWinners.every((e) => paired.has(e.data))).toBe(true);
    expect(expectedLosers.every((e) => !paired.has(e.data))).toBe(true);
    expect(paired.size).toBe(count * 2);
    expectLinearWork();
  });

  it("reconciles 4,000 identical-amount capital lots across batches with bounded work", () => {
    const originals = Array.from({ length: 4_000 }, (_, i) => makeSameAmountLot(i));
    const corrections = Array.from({ length: 4_000 }, (_, i) => makeSameAmountLot(4_000 + i, { corrected: true }));

    const work = { edgeInspections: 0 };
    const result = reconcileCrossBatchKind({
      kind: "capitalLots",
      merged: [...originals, ...corrections],
      existingCount: originals.length,
      keptIncoming: corrections,
      work,
    });

    expect(work.edgeInspections).toBeGreaterThan(0);
    expect(work.edgeInspections).toBeLessThanOrEqual(32 * (originals.length + corrections.length));
    expect(result.records).toHaveLength(4_000);
    expect(result.supersededExisting).toHaveLength(4_000);
  });
});
