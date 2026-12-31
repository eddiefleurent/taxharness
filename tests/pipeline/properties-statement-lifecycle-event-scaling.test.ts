import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Form3921Record } from "../../src/ai/index.js";
import { type RecordLifecycleMeta, type RecordLifecycles, reconcileStatementLifecycle } from "../../src/pipeline/statement-lifecycle.js";
import { type CapitalLot, CapitalLotSchema } from "../../src/tax/core/schemas.js";

const ORACLE_ALIASES: Record<string, string> = {
  fidelity: "fidelity",
  "fidelity investments": "fidelity",
  schwab: "schwab",
  "charles schwab": "schwab",
  vanguard: "vanguard",
  "vanguard group": "vanguard",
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
    (!a.ownerHint || !b.ownerHint || a.ownerHint === b.ownerHint)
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

function oracleCanonDate(value: string | undefined): string | undefined {
  const s = value?.trim();
  if (!s) return undefined;
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(s);
  return m ? `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}` : s;
}

function oracleDatesCompat(
  a: { dateGranted?: string; dateExercised?: string },
  b: { dateGranted?: string; dateExercised?: string },
): boolean {
  const ok = (x: string | undefined, y: string | undefined) => x === undefined || y === undefined || x === y;
  return (
    ok(oracleCanonDate(a.dateGranted), oracleCanonDate(b.dateGranted)) &&
    ok(oracleCanonDate(a.dateExercised), oracleCanonDate(b.dateExercised))
  );
}

function oracleReconcileForm3921(records: readonly Form3921Record[], lifecycles: RecordLifecycles) {
  const warnings: Array<{ filename: string; message: string }> = [];
  const warnedPages = new Set<string>();
  const scopeOf = (r: Form3921Record, m: RecordLifecycleMeta): OracleScope => ({
    party: oracleNormalizeParty(r.corporation),
    ...(m.ownerHint ? { ownerHint: m.ownerHint } : {}),
    account: m.account,
    recipient: m.recipient,
    ...(m.statementKey !== undefined ? { statementKey: m.statementKey } : {}),
  });
  type Cand = { rec: Form3921Record; scope: OracleScope; matched: boolean };
  const normals: Cand[] = [];
  const originals: Cand[] = [];
  const corrected: Cand[] = [];
  for (const rec of records) {
    const m = lifecycles.get(rec);
    if (!m) continue;
    const c = { rec, scope: scopeOf(rec, m), matched: Boolean(m.matched) };
    if (m.lifecycle === "corrected") corrected.push(c);
    else if (m.lifecycle === "superseded_original") originals.push(c);
    else if (m.lifecycle === "normal" && c.scope.party) {
      normals.push(c);
      originals.push(c);
    }
  }
  const sup = new Set<Form3921Record>();
  const acctAmb = new Set<Form3921Record>();
  const multiAmb = new Set<Form3921Record>();
  const flag = (o: Cand, c: Cand) => (o.scope.account === null && c.scope.account !== null ? acctAmb : multiAmb).add(o.rec);
  for (const c of corrected) {
    const compat = normals.filter((o) => oracleScopesCompatible(o.scope, c.scope) && oracleDatesCompat(o.rec, c.rec));
    if (compat.length === 0) continue;
    if (c.matched) {
      for (const o of compat) flag(o, c);
      continue;
    }
    const strong = compat.filter((o) => oracleScopesStronglyMatch(o.scope, c.scope));
    const pool = strong.length > 0 ? strong : compat;
    for (const o of compat) if (!pool.includes(o)) flag(o, c);
    if (pool.length === 1 && pool[0]) {
      if (oracleScopesStronglyMatch(pool[0].scope, c.scope) || oracleCanUnambiguouslySupersede(pool[0].scope, c.scope))
        sup.add(pool[0].rec);
      else acctAmb.add(pool[0].rec);
    } else {
      for (const o of pool) multiAmb.add(o.rec);
    }
  }
  for (const r of sup) {
    acctAmb.delete(r);
    multiAmb.delete(r);
  }
  const pushWarn = (k: string, m: RecordLifecycleMeta, message: string) => {
    const key = `${k}:Form 3921:${m.documentIndex}:${m.pageIndex}`;
    if (warnedPages.has(key)) return;
    warnedPages.add(key);
    warnings.push({ filename: `Document ${m.documentIndex}`, message });
  };
  const kept: Form3921Record[] = [];
  let supersededCount = 0;
  for (const rec of records) {
    const m = lifecycles.get(rec);
    if (!m) {
      kept.push(rec);
      continue;
    }
    const sc = scopeOf(rec, m);
    const loc = `page ${m.pageIndex + 1} of document ${m.documentIndex}`;
    if (m.lifecycle === "corrected") {
      if (!originals.some((o) => oracleScopesCompatible(o.scope, sc) && oracleDatesCompat(o.rec, rec))) {
        pushWarn(
          "unmatched",
          m,
          `Corrected Form 3921 on ${loc} does not match any original statement from the same payer. It may be a double count, or the original may be missing. Review before filing.`,
        );
      }
      kept.push(rec);
      continue;
    }
    if (m.lifecycle === "superseded_original" || sup.has(rec)) {
      supersededCount += 1;
      pushWarn(
        "superseded",
        m,
        m.matched || sup.has(rec)
          ? `Superseded original Form 3921 on ${loc} was replaced by a corrected statement. Review before filing.`
          : `Superseded original Form 3921 on ${loc} was excluded because it is marked superseded by a corrected statement. Confirm the corrected statement is included before filing.`,
      );
      continue;
    }
    if (acctAmb.has(rec) || multiAmb.has(rec)) {
      pushWarn(
        "ambiguous",
        m,
        acctAmb.has(rec)
          ? `Original Form 3921 on ${loc} has no account number and was not superseded by an account-scoped corrected statement. Both statements were kept for review before filing.`
          : `Multiple original Form 3921 statements match the same payer as a corrected statement on ${loc} without a matching account or recipient. Both statements were kept for review before filing.`,
      );
    }
    kept.push(rec);
  }
  return { kept, supersededCount, warnings };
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

function makeForm3921(index: number, overrides: Partial<Form3921Record> = {}): Form3921Record {
  return {
    id: `f3921-${index}`,
    corporation: "Fidelity",
    dateGranted: "2021-01-15",
    dateExercised: "2025-02-20",
    exercisePricePerShareMicros: 10_000_000,
    fmvPerShareAtExerciseMicros: 25_000_000,
    sharesTransferred: 100 + index,
    bargainElementCents: (100 + index) * 1_500,
    ...overrides,
  };
}

describe("statement lifecycle shared-last4 and Form 3921 event-scoped scaling", () => {
  it("property: Form 3921 reconcileStatementLifecycle matches brute-force event-scoped oracle", async () => {
    const specArb = fc.record({
      corp: fc.constantFrom("Fidelity", "Charles Schwab", "Schwab", "Vanguard"),
      dateGranted: fc.constantFrom(undefined, "2021-01-15", "2021/1/15", "2022-06-01"),
      dateExercised: fc.constantFrom(undefined, "2025-02-20", "2025/2/20", "2025-09-10"),
      lifecycle: fc.constantFrom("normal" as const, "corrected" as const, "superseded_original" as const),
      account: fc.constantFrom(null, "1234", "xxxx1234", "ACCT-00001234", "ACCT-00005678", "****5678", "<account_1a2b3c4d>"),
      recipient: fc.constantFrom(null, "pat", "sam", "<name_11111111>", "<name_22222222>", "<ssn_33333333>"),
      ownerHint: fc.constantFrom(undefined, "primary", "spouse"),
      matched: fc.boolean(),
      docIndex: fc.integer({ min: 1, max: 3 }),
      pageIndex: fc.integer({ min: 0, max: 3 }),
      sharedStmt: fc.constantFrom(undefined, "stmt-1", "stmt-2"),
    });

    await fc.assert(
      fc.property(fc.array(specArb, { minLength: 1, maxLength: 24 }), (specs) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const forms = specs.map((s, i) => {
          const form = makeForm3921(i, { corporation: s.corp, dateGranted: s.dateGranted, dateExercised: s.dateExercised });
          lifecycles.set(form, {
            lifecycle: s.lifecycle,
            account: s.account,
            recipient: s.recipient,
            ...(s.ownerHint ? { ownerHint: s.ownerHint } : {}),
            documentIndex: s.docIndex,
            pageIndex: s.pageIndex,
            statementKey: s.sharedStmt ?? `f3921:${i}`,
            matched: s.matched,
          });
          return form;
        });

        const actual = reconcileStatementLifecycle(
          { w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [], form3921s: forms },
          lifecycles,
        );
        const expected = oracleReconcileForm3921(forms, lifecycles);

        expect(actual.form3921s).toEqual(expected.kept);
        expect(actual.supersededCount).toBe(expected.supersededCount);
        expect(actual.warnings).toEqual(expected.warnings);
      }),
      { numRuns: 80 },
    );
  });

  it("does deterministic linear work for 2,000 lots sharing broker + masked last-4 and 2,000 Form 3921 exercises", () => {
    const caseFoldingCalls = (run: () => void): number => {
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
    };

    const expectLinearWork = (workOf: (count: number) => number): void => {
      const small = workOf(250);
      const large = workOf(2_000);
      expect(small).toBeGreaterThan(0);
      expect(large / small).toBeLessThan(10);
    };

    expectLinearWork((count) => {
      const lifecycles: RecordLifecycles = new WeakMap();
      const lots: CapitalLot[] = [];
      for (let i = 0; i < count; i += 1) {
        const orig = makeLot(i, { owner: "primary" });
        lifecycles.set(orig, {
          lifecycle: "normal",
          account: `ACCT-${String(i).padStart(6, "0")}1234`,
          recipient: `rec-${i}`,
          documentIndex: 1,
          pageIndex: 0,
          statementKey: `o:${i}`,
        });
        lots.push(orig);
        const corr = makeLot(count + i, { owner: "spouse", proceedsCents: 20_000 + i });
        lifecycles.set(corr, {
          lifecycle: "corrected",
          account: "xxxx1234",
          recipient: `rec-${i}`,
          documentIndex: 2,
          pageIndex: 0,
          statementKey: `c:${i}`,
        });
        lots.push(corr);
      }
      let keptCount = 0;
      let supersededCount = 0;
      const work = caseFoldingCalls(() => {
        const res = reconcileStatementLifecycle({ w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: lots }, lifecycles);
        keptCount = res.capitalLots.length;
        supersededCount = res.supersededCount;
      });
      expect(keptCount).toBe(count * 2);
      expect(supersededCount).toBe(0);
      return work;
    });

    expectLinearWork((count) => {
      const lifecycles: RecordLifecycles = new WeakMap();
      const forms: Form3921Record[] = [];
      for (let i = 0; i < count; i += 1) {
        const dateGranted = `2020-01-${String((i % 28) + 1).padStart(2, "0")}`;
        const dateExercised = `2025-${String((Math.floor(i / 28) % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`;
        const orig = makeForm3921(i, { dateGranted, dateExercised });
        lifecycles.set(orig, {
          lifecycle: "normal",
          account: `ACCT-${String(i).padStart(6, "0")}1234`,
          recipient: null,
          documentIndex: 1,
          pageIndex: 0,
          statementKey: `o:${i}`,
        });
        forms.push(orig);
        const corr = makeForm3921(count + i, { dateGranted, dateExercised });
        lifecycles.set(corr, {
          lifecycle: "corrected",
          account: `ACCT-${String(i).padStart(6, "0")}1234`,
          recipient: null,
          documentIndex: 2,
          pageIndex: 0,
          statementKey: `c:${i}`,
        });
        forms.push(corr);
      }
      let keptCount = 0;
      let supersededCount = 0;
      const work = caseFoldingCalls(() => {
        const res = reconcileStatementLifecycle(
          { w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [], form3921s: forms },
          lifecycles,
        );
        keptCount = res.form3921s.length;
        supersededCount = res.supersededCount;
      });
      expect(keptCount).toBe(count);
      expect(supersededCount).toBe(count);
      return work;
    });
  });
});
