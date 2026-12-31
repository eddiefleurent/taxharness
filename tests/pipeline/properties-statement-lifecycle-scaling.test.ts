import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CapitalLotLimitError } from "../../src/pipeline/capital-lot-limit.js";
import { reconcileCrossBatchKind } from "../../src/pipeline/draft-lifecycle-merge.js";
import { pairSameAmountCorrections } from "../../src/pipeline/draft-same-amount-match.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { type RecordLifecycleMeta, type RecordLifecycles, reconcileStatementLifecycle } from "../../src/pipeline/statement-lifecycle.js";
import { type CapitalLot, CapitalLotSchema, MAX_CAPITAL_LOTS } from "../../src/tax/core/schemas.js";

const ORACLE_ALIASES: Record<string, string> = {
  fidelity: "fidelity",
  "fidelity investments": "fidelity",
  "fidelity brokerage": "fidelity",
  schwab: "schwab",
  "charles schwab": "schwab",
  vanguard: "vanguard",
  "vanguard group": "vanguard",
  robinhood: "robinhood",
  "robinhood securities": "robinhood",
};

function oracleNormalizeParty(text: string): string {
  const lower = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  return ORACLE_ALIASES[lower] ?? lower;
}

const ORACLE_PII_RE = /^<[a-z][a-z0-9_]*_[a-f0-9]{8}>$/;
const ORACLE_TOKEN_KIND_RE = /^<([a-z][a-z0-9_]*)_[a-f0-9]{8}>$/;

function oracleIsMaskedOrLast4(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  return digits.length === 4 || (digits.length >= 4 && /[x*]/i.test(value));
}

function oracleAccountsCompatible(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return true;
  if (a.toLowerCase() === b.toLowerCase()) return true;
  if (ORACLE_PII_RE.test(a.toLowerCase()) || ORACLE_PII_RE.test(b.toLowerCase())) return false;
  const da = a.replace(/\D/g, "");
  const db = b.replace(/\D/g, "");
  if (da.length >= 4 && db.length >= 4 && (oracleIsMaskedOrLast4(a) || oracleIsMaskedOrLast4(b))) {
    return da.slice(-4) === db.slice(-4);
  }
  return false;
}

function oracleRecipientsCompatible(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return true;
  const ka = ORACLE_TOKEN_KIND_RE.exec(a)?.[1] ?? null;
  const kb = ORACLE_TOKEN_KIND_RE.exec(b)?.[1] ?? null;
  if (ka !== null && kb !== null && ka !== kb) return true;
  return a === b;
}

function oracleOwnerHintsCompatible(a: string | null | undefined, b: string | null | undefined): boolean {
  return !a || !b || a === b;
}

interface OracleScope {
  party: string;
  owner?: string;
  ownerHint?: string | null;
  account: string | null;
  recipient: string | null;
  statementKey?: string;
}

function oracleScopesCompatible(a: OracleScope, b: OracleScope): boolean {
  if (a.statementKey !== undefined && b.statementKey !== undefined && a.statementKey === b.statementKey) return false;
  if (!a.party || !b.party || a.party !== b.party) return false;
  if (a.owner !== undefined && b.owner !== undefined && a.owner !== b.owner) return false;
  return (
    oracleAccountsCompatible(a.account, b.account) &&
    oracleRecipientsCompatible(a.recipient, b.recipient) &&
    oracleOwnerHintsCompatible(a.ownerHint, b.ownerHint)
  );
}

function oracleScopesStronglyMatch(a: OracleScope, b: OracleScope): boolean {
  if (!oracleScopesCompatible(a, b)) return false;
  const byAccount = a.account !== null && b.account !== null && oracleAccountsCompatible(a.account, b.account);
  const byRecipient =
    a.recipient !== null && b.recipient !== null && a.recipient === b.recipient && a.account === null && b.account === null;
  return byAccount || byRecipient;
}

function oracleCanUnambiguouslySupersede(orig: OracleScope, corr: OracleScope): boolean {
  return oracleScopesCompatible(orig, corr) && (orig.account !== null || corr.account === null);
}

function oracleReconcileCapitalLots(
  records: readonly CapitalLot[],
  lifecycles: RecordLifecycles,
): { kept: CapitalLot[]; supersededCount: number; warnings: Array<{ filename: string; message: string }> } {
  const warnings: Array<{ filename: string; message: string }> = [];
  const warnedPages = new Set<string>();
  let supersededCount = 0;
  const runSubset = (subset: readonly CapitalLot[], label: string): CapitalLot[] => {
    const correctedScopes: OracleScope[] = [];
    const originalScopes: OracleScope[] = [];
    const identified = new Set<OracleScope>();
    const normalStmts = new Map<string, Map<string, string | null>>();
    const scopeOf = (lot: CapitalLot, meta: RecordLifecycleMeta): OracleScope => ({
      party: oracleNormalizeParty(lot.broker),
      ...(lot.owner !== undefined ? { owner: lot.owner } : {}),
      ...(meta.ownerHint ? { ownerHint: meta.ownerHint } : {}),
      account: meta.account,
      recipient: meta.recipient,
      ...(meta.statementKey !== undefined ? { statementKey: meta.statementKey } : {}),
    });
    for (const lot of subset) {
      const meta = lifecycles.get(lot);
      if (!meta) continue;
      const scope = scopeOf(lot, meta);
      if (meta.lifecycle === "corrected") {
        correctedScopes.push(scope);
        if (meta.matched) identified.add(scope);
      } else if (meta.lifecycle === "superseded_original") {
        originalScopes.push(scope);
      } else if (meta.lifecycle === "normal" && scope.party) {
        originalScopes.push(scope);
        const key = `${scope.party}\u0000${scope.owner ?? ""}`;
        const stmts = normalStmts.get(key) ?? new Map<string, string | null>();
        normalStmts.set(key, stmts);
        const stmtKey = meta.statementKey ?? `${meta.documentIndex}:${meta.pageIndex}`;
        stmts.set(stmtKey, stmts.get(stmtKey) ?? meta.ownerHint ?? null);
      }
    }
    const unidentified = correctedScopes.filter(
      (corr) => !identified.has(corr) && !originalScopes.some((orig) => oracleScopesStronglyMatch(orig, corr)),
    );
    const pushWarn = (kindKey: string, meta: RecordLifecycleMeta, message: string) => {
      const pageKey = `${kindKey}:${label}:${meta.documentIndex}:${meta.pageIndex}`;
      if (warnedPages.has(pageKey)) return;
      warnedPages.add(pageKey);
      warnings.push({ filename: `Document ${meta.documentIndex}`, message });
    };
    const pageLoc = (meta: RecordLifecycleMeta) => `page ${meta.pageIndex + 1} of document ${meta.documentIndex}`;
    const kept: CapitalLot[] = [];
    for (const lot of subset) {
      const meta = lifecycles.get(lot);
      if (meta?.lifecycle === "corrected") {
        const scope = scopeOf(lot, meta);
        if (!originalScopes.some((orig) => oracleScopesCompatible(orig, scope))) {
          pushWarn(
            "unmatched",
            meta,
            `Corrected ${label} on ${pageLoc(meta)} does not match any original statement from the same payer. It may be a double count, or the original may be missing. Review before filing.`,
          );
        }
      }
      if (!meta || meta.lifecycle === "corrected") {
        kept.push(lot);
        continue;
      }
      const scope = scopeOf(lot, meta);
      const strong = correctedScopes.some((corr) => oracleScopesStronglyMatch(scope, corr));
      const candidates = correctedScopes.filter((corr) => oracleScopesCompatible(scope, corr));
      const stmts = normalStmts.get(`${scope.party}\u0000${scope.owner ?? ""}`);
      const countFor = (corr: OracleScope) =>
        [...(stmts?.values() ?? [])].filter((hint) => oracleOwnerHintsCompatible(hint, corr.ownerHint)).length;
      const unambiguous = !strong && unidentified.some((corr) => countFor(corr) === 1 && oracleCanUnambiguouslySupersede(scope, corr));
      if (meta.lifecycle === "superseded_original" || strong || unambiguous) {
        supersededCount += 1;
        const message =
          meta.matched || strong || unambiguous
            ? `Superseded original ${label} on ${pageLoc(meta)} was replaced by a corrected statement. Review before filing.`
            : `Superseded original ${label} on ${pageLoc(meta)} was excluded because it is marked superseded by a corrected statement. Confirm the corrected statement is included before filing.`;
        pushWarn("superseded", meta, message);
        continue;
      }
      if (candidates.length > 0) {
        const accountScoped = stmts?.size === 1 && scope.account === null && candidates.some((corr) => corr.account !== null);
        const message = accountScoped
          ? `Original ${label} on ${pageLoc(meta)} has no account number and was not superseded by an account-scoped corrected statement. Both statements were kept for review before filing.`
          : `Multiple original ${label} statements match the same payer as a corrected statement on ${pageLoc(meta)} without a matching account or recipient. Both statements were kept for review before filing.`;
        pushWarn("ambiguous", meta, message);
      }
      kept.push(lot);
    }
    return kept;
  };
  const keptSet = new Set<CapitalLot>([
    ...runSubset(
      records.filter((r) => r.source !== "crypto"),
      "Form 1099-B",
    ),
    ...runSubset(
      records.filter((r) => r.source === "crypto"),
      "Form 1099-DA",
    ),
  ]);
  return { kept: records.filter((r) => keptSet.has(r)), supersededCount, warnings };
}

interface OracleSameAmountEntry {
  data: { id: string; broker: string; owner?: string; source?: string };
  signature: string;
  meta: RecordLifecycleMeta;
}

function oracleIsTokenized(account: string | null | undefined): boolean {
  return account !== null && account !== undefined && /^<[a-z0-9_]+_[0-9a-f]+>$/.test(account.trim().toLowerCase());
}

function oraclePairSameAmount(entries: readonly OracleSameAmountEntry[]): {
  pairedIds: string[];
  states: Array<{ id: string; lifecycle: string; matched: boolean }>;
} {
  const clones = entries.map((e) => ({ data: e.data, signature: e.signature, meta: { ...e.meta } }));
  const originals = clones.filter((e) => e.meta.lifecycle === "normal");
  const corrections = clones.filter((e) => e.meta.lifecycle === "corrected");
  const pairScopes = (o: RecordLifecycleMeta, c: RecordLifecycleMeta): [OracleScope, OracleScope] => {
    const mixed = oracleIsTokenized(o.account) !== oracleIsTokenized(c.account);
    const mk = (m: RecordLifecycleMeta): OracleScope => ({
      party: "same-signature",
      ownerHint: m.ownerHint ?? null,
      recipient: m.recipient,
      account: mixed && oracleIsTokenized(m.account) ? null : m.account,
    });
    return [mk(o), mk(c)];
  };
  const stmtScope = (e: OracleSameAmountEntry): OracleScope => {
    const party = oracleNormalizeParty(e.data.broker);
    const form = e.data.source === "crypto" ? "crypto" : "";
    return {
      party: party ? `${form}:${party}` : "",
      ...(e.data.owner ? { owner: e.data.owner } : {}),
      ownerHint: e.meta.ownerHint ?? null,
      recipient: e.meta.recipient,
      account: e.meta.account,
    };
  };
  const strongly = (o: OracleSameAmountEntry, c: OracleSameAmountEntry) =>
    o.signature === c.signature
      ? oracleScopesStronglyMatch(...pairScopes(o.meta, c.meta))
      : oracleScopesStronglyMatch(stmtScope(o), stmtScope(c));
  const compatible = (o: OracleSameAmountEntry, c: OracleSameAmountEntry) =>
    o.signature === c.signature && oracleScopesCompatible(...pairScopes(o.meta, c.meta));
  const claims = (o: OracleSameAmountEntry, c: OracleSameAmountEntry) => o.signature === c.signature && strongly(o, c);
  const claimed = originals.filter((o) => corrections.some((c) => claims(o, c)));
  const claimants = corrections.filter((c) => claimed.some((o) => claims(o, c)));
  const unclaimed = originals.filter((o) => !claimed.includes(o));
  const rank = (e: OracleSameAmountEntry) => (e.meta.account ? 4 : 0) + (e.meta.recipient ? 2 : 0) + (e.meta.ownerHint ? 1 : 0);
  const open = corrections
    .filter((c) => !claimants.includes(c) && !unclaimed.some((o) => strongly(o, c)))
    .sort((a, b) => rank(b) - rank(a));
  const matching = new Map<OracleSameAmountEntry, OracleSameAmountEntry>();
  const assign = (c: OracleSameAmountEntry, visited: Set<OracleSameAmountEntry>): boolean => {
    for (const o of unclaimed) {
      if (visited.has(o) || !compatible(o, c)) continue;
      visited.add(o);
      const holder = matching.get(o);
      if (holder === undefined || assign(holder, visited)) {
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
      if (compatible(spare, c)) interchangeable.add(o);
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

function makeLot(index: number, overrides: Partial<CapitalLot> = {}): CapitalLot {
  return CapitalLotSchema.parse({
    id: `lot-${index}`,
    source: "1099-b",
    broker: "Fidelity",
    description: `ASSET-${index}`,
    dateAcquired: "2024-01-10",
    dateSold: "2025-03-15",
    proceedsCents: 10_000 + index,
    costBasisCents: 8_000,
    washSaleDisallowedCents: 0,
    term: "long",
    covered: true,
    reportedOn1099B: true,
    ...overrides,
  });
}

describe("indexed statement lifecycle reconciliation and lot cap guard", () => {
  it("property: reconcileStatementLifecycle matches brute-force oracle across randomized brokers, accounts, owners, and recipients", async () => {
    const brokerArb = fc.constantFrom("Fidelity", "Fidelity Investments", "Schwab", "Charles Schwab", "Vanguard", "Robinhood", "...");
    const accountArb = fc.constantFrom(
      null,
      "1234",
      "xxxx1234",
      "ACCT-00001234",
      "ACCT-00005678",
      "****5678",
      "5678",
      "<account_1a2b3c4d>",
      "<account_9f8e7d6c>",
    );
    const recipientArb = fc.constantFrom(null, "pat", "sam", "<name_11111111>", "<name_22222222>", "<ssn_33333333>");
    const ownerArb = fc.constantFrom(undefined, "primary" as const, "spouse" as const, "joint" as const);
    const ownerHintArb = fc.constantFrom(undefined, "primary", "spouse", "joint");
    const lifecycleArb = fc.constantFrom("normal" as const, "corrected" as const, "superseded_original" as const);

    const recordSpecArb = fc.record({
      broker: brokerArb,
      source: fc.constantFrom("1099-b" as const, "crypto" as const),
      owner: ownerArb,
      lifecycle: lifecycleArb,
      account: accountArb,
      recipient: recipientArb,
      ownerHint: ownerHintArb,
      matched: fc.boolean(),
      docIndex: fc.integer({ min: 1, max: 3 }),
      pageIndex: fc.integer({ min: 0, max: 4 }),
      sharedStmtBucket: fc.constantFrom(undefined, "stmt-a", "stmt-b"),
    });

    await fc.assert(
      fc.property(fc.array(recordSpecArb, { minLength: 1, maxLength: 24 }), (specs) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const lots = specs.map((spec, i) => {
          const lot = makeLot(i, { broker: spec.broker, source: spec.source, ...(spec.owner !== undefined ? { owner: spec.owner } : {}) });
          lifecycles.set(lot, {
            lifecycle: spec.lifecycle,
            account: spec.account,
            recipient: spec.recipient,
            ...(spec.ownerHint ? { ownerHint: spec.ownerHint } : {}),
            documentIndex: spec.docIndex,
            pageIndex: spec.pageIndex,
            statementKey: spec.sharedStmtBucket ?? `lot:${i}`,
            matched: spec.matched,
          });
          return lot;
        });

        const actual = reconcileStatementLifecycle({ w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: lots }, lifecycles);
        const expected = oracleReconcileCapitalLots(lots, lifecycles);

        expect(actual.capitalLots).toEqual(expected.kept);
        expect(actual.supersededCount).toBe(expected.supersededCount);
        expect(actual.warnings).toEqual(expected.warnings);
      }),
      { numRuns: 60 },
    );
  });

  it("property: pairSameAmountCorrections matches brute-force oracle across randomized signatures, tokenized accounts, and scopes", async () => {
    const entrySpecArb = fc.record({
      broker: fc.constantFrom("Fidelity", "Schwab", "Vanguard"),
      source: fc.constantFrom("1099-b", "crypto"),
      owner: fc.constantFrom(undefined, "primary", "spouse"),
      signature: fc.constantFrom("sig-1", "sig-2", "sig-3", "sig-4"),
      lifecycle: fc.constantFrom("normal" as const, "corrected" as const),
      account: fc.constantFrom(null, "1234", "xxxx1234", "ACCT-00001234", "5678", "<account_1a2b3c4d>", "<account_9f8e7d6c>"),
      recipient: fc.constantFrom(null, "pat", "sam", "<name_11111111>", "<ssn_22222222>"),
      ownerHint: fc.constantFrom(undefined, "primary", "spouse"),
    });

    await fc.assert(
      fc.property(fc.array(entrySpecArb, { minLength: 1, maxLength: 20 }), (specs) => {
        const entries: OracleSameAmountEntry[] = specs.map((spec, i) => ({
          data: { id: `e-${i}`, broker: spec.broker, source: spec.source, ...(spec.owner !== undefined ? { owner: spec.owner } : {}) },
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

        const expected = oraclePairSameAmount(entries);
        const actualEntries = entries.map((e) => ({ data: e.data, signature: e.signature, meta: { ...e.meta } }));
        const actualPaired = pairSameAmountCorrections(actualEntries);
        const actualPairedIds = [...actualPaired].map((obj) => (obj as { id: string }).id).sort();
        const actualStates = actualEntries.map((e) => ({ id: e.data.id, lifecycle: e.meta.lifecycle, matched: Boolean(e.meta.matched) }));

        expect(actualPairedIds).toEqual(expected.pairedIds);
        expect(actualStates).toEqual(expected.states);
      }),
      { numRuns: 60 },
    );
  });

  it("reconciles accountless capital lots with near-linear scaling", () => {
    const buildBatch = (count: number) => {
      const originals = Array.from({ length: count }, (_, i) => makeLot(i, { proceedsCents: 10_000 + i }));
      const corrected = Array.from({ length: count }, (_, i) => makeLot(count + i, { proceedsCents: 20_000 + i, corrected: true }));
      return { merged: [...originals, ...corrected], existingCount: count, keptIncoming: corrected };
    };
    const fastestRunMs = (count: number) => {
      let fastest = Number.POSITIVE_INFINITY;
      for (let run = 0; run < 5; run += 1) {
        const batch = buildBatch(count);
        const start = performance.now();
        const result = reconcileCrossBatchKind({ kind: "capitalLots", ...batch });
        fastest = Math.min(fastest, performance.now() - start);
        expect(result.records).toHaveLength(2 * count);
        expect(result.supersededExisting).toHaveLength(0);
        expect(result.warnings.some((w) => w.message.includes("Multiple original Form 1099-B statements"))).toBe(true);
      }
      return fastest;
    };

    const small = 250;
    const growth = 8;
    fastestRunMs(small);
    const ratio = fastestRunMs(small * growth) / fastestRunMs(small);
    expect(ratio).toBeLessThan((growth * growth) / 2);
  });

  it("allows full-statement replacement near MAX_CAPITAL_LOTS and rejects impossible oversized batches immediately", () => {
    const baseInput = { taxYear: 2025 as const, filingStatus: "single" as const, state: "NC" as const };
    const orig3000 = Array.from({ length: 3_000 }, (_, i) => makeLot(i, { accountId: "ACCT-99887766", proceedsCents: 10_000 + i }));
    const corr3000 = Array.from({ length: 3_000 }, (_, i) =>
      makeLot(3_000 + i, { accountId: "ACCT-99887766", proceedsCents: 30_000 + i, corrected: true }),
    );

    const replaced = mergeDraftBatch(
      { taxInput: { ...baseInput, capitalLots: orig3000 }, audit: [], fileKeys: ["orig.csv"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: { ...baseInput, capitalLots: corr3000 }, fileKeys: ["corr.csv"] },
    );
    expect(replaced.taxInput.capitalLots).toHaveLength(3_000);
    expect(replaced.taxInput.capitalLots?.every((lot) => lot.corrected === true)).toBe(true);

    const overCorrected = Array.from({ length: MAX_CAPITAL_LOTS + 1 }, (_, i) =>
      makeLot(i, { proceedsCents: 10_000 + i, corrected: true }),
    );
    expect(() =>
      mergeDraftBatch(
        { taxInput: { ...baseInput, capitalLots: [] }, audit: [], fileKeys: [], importWarnings: [], totalCostUsd: 0 },
        { taxInput: { ...baseInput, capitalLots: overCorrected }, fileKeys: ["over-corr.csv"] },
      ),
    ).toThrow(CapitalLotLimitError);

    const orig5000 = Array.from({ length: MAX_CAPITAL_LOTS }, (_, i) =>
      makeLot(i, { accountId: "ACCT-99887766", proceedsCents: 10_000 + i }),
    );
    const incoming5001Mixed = [
      makeLot(5_000, { accountId: "ACCT-11112222", proceedsCents: 50_000 }),
      ...Array.from({ length: MAX_CAPITAL_LOTS }, (_, i) =>
        makeLot(5_001 + i, { accountId: "ACCT-99887766", proceedsCents: 60_000 + i, corrected: true }),
      ),
    ];
    expect(() =>
      mergeDraftBatch(
        { taxInput: { ...baseInput, capitalLots: orig5000 }, audit: [], fileKeys: ["orig-5k.csv"], importWarnings: [], totalCostUsd: 0 },
        { taxInput: { ...baseInput, capitalLots: incoming5001Mixed }, fileKeys: ["incoming-5001.csv"] },
      ),
    ).toThrow(CapitalLotLimitError);
  });
});
