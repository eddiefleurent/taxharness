import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapToPolicyEngine, mapToPolicyEngineRich } from "../../scripts/oracles/mapper.js";
import { mapToPolicyEnginePassThrough } from "../../scripts/oracles/pass-through-mapper.js";
import { generatePassThroughVectors, type PassThroughProfile } from "../../scripts/oracles/pass-through-profiles.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type K1 = NonNullable<TaxReturnInputDraft["scheduleK1s"]>[number];

function k1(id: string, form: K1["form"], ordinaryBusinessCents: number, extra: Partial<K1> = {}): K1 {
  return {
    id,
    entityName: "Synthetic",
    form,
    limitedPartner: form === "1065",
    materialParticipation: true,
    ordinaryBusinessCents,
    qbiIncomeCents: ordinaryBusinessCents,
    ...extra,
  };
}

function draftWith(scheduleK1s: K1[], extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { taxYear: 2026, state: "none", filingStatus: "mfj", scheduleK1s, ...extra };
}

function mapped(draft: TaxReturnInputDraft) {
  const result = mapToPolicyEnginePassThrough(draft, 7);
  if ("scopeGap" in result) throw new Error(result.scopeGap);
  return result.input;
}

function gap(draft: TaxReturnInputDraft) {
  const result = mapToPolicyEnginePassThrough(draft, 7);
  return "scopeGap" in result ? result.scopeGap : undefined;
}

describe("PolicyEngine pass-through mapping", () => {
  it("maps 1065 and 1120-S K-1s with their QBI attributes to the owning person", () => {
    const input = mapped(
      draftWith([
        k1("p", "1065", 8_000_012, {
          limitedPartner: false,
          selfEmploymentEarningsCents: 8_000_012,
          qbiW2WagesCents: 3_000_000,
          qbiUbiaCents: 40_000_000,
        }),
        k1("s", "1120S", 2_500_000, { owner: "spouse", qbiIsSstb: true, qbiW2WagesCents: 900_000 }),
      ]),
    );
    expect(input).toMatchObject({ taxsimid: 7, year: 2026, state: 0 });
    expect(input.situation.people.primary).toMatchObject({
      partnership_income: { 2026: 80_000.12 },
      partnership_self_employment_net_earnings: { 2026: 80_000.12 },
      w2_wages_from_qualified_business: { 2026: 30_000 },
      unadjusted_basis_qualified_property: { 2026: 400_000 },
      business_is_sstb: { 2026: false },
    });
    expect(input.situation.people.spouse).toMatchObject({
      s_corp_income: { 2026: 25_000 },
      partnership_self_employment_net_earnings: { 2026: 0 },
      w2_wages_from_qualified_business: { 2026: 9_000 },
      business_is_sstb: { 2026: true },
    });
    expect(input.situation.people.primary).not.toHaveProperty("s_corp_income");
  });

  it("maps return-level W-2 wages, UBIA and SSTB to a Schedule C business", () => {
    const input = mapped({
      taxYear: 2025,
      state: "none",
      filingStatus: "single",
      scheduleCNetProfitCents: 15_000_000,
      qbiW2WagesCents: 5_000_000,
      qbiUbiaCents: 10_000_000,
      qbiIsSstb: true,
    });
    expect(input.situation.people.primary).toMatchObject({
      self_employment_income: { 2025: 150_000 },
      w2_wages_from_qualified_business: { 2025: 50_000 },
      unadjusted_basis_qualified_property: { 2025: 100_000 },
      business_is_sstb: { 2025: true },
    });
  });

  it("conserves K-1 ordinary business income by entity type", () => {
    const amounts = fc.array(fc.record({ form: fc.constantFrom("1065" as const, "1120S" as const), cents: fc.nat(100_000_000) }), {
      minLength: 1,
      maxLength: 5,
    });
    fc.assert(
      fc.property(amounts, (entries) => {
        const person = mapped(draftWith(entries.map((entry, index) => k1(`k${index}`, entry.form, entry.cents)))).situation.people.primary;
        for (const [form, variable] of [
          ["1065", "partnership_income"],
          ["1120S", "s_corp_income"],
        ] as const) {
          const owned = entries.filter((entry) => entry.form === form);
          const cents = owned.reduce((total, entry) => total + entry.cents, 0);
          expect(person?.[variable]).toEqual(owned.length ? { 2026: cents / 100 } : undefined);
        }
      }),
      { seed: 703 },
    );
  });

  it.each<[string, TaxReturnInputDraft, RegExp]>([
    ["an estate K-1", draftWith([k1("t", "1041", 100)]), /Estate and trust/],
    ["a passive K-1", draftWith([k1("p", "1065", 100, { materialParticipation: false })]), /Passive/],
    ["a general partner SE loss", draftWith([k1("p", "1065", 100, { limitedPartner: false, selfEmploymentEarningsCents: -1 })]), /losses/],
    ["a K-1 loss", draftWith([k1("p", "1065", -100)]), /losses/],
    ["QBI that differs from business income", draftWith([k1("p", "1065", 100, { qbiIncomeCents: 50 })]), /must equal/],
    ["S corporation SE earnings", draftWith([k1("s", "1120S", 100, { selfEmploymentEarningsCents: 100 })]), /general partner/],
    ["an unmapped K-1 box", draftWith([k1("p", "1065", 100, { interestCents: 1 })]), /interestCents/],
    ["an unmapped return field", draftWith([], { priorQbiLossCarryforwardCents: 1 }), /priorQbiLossCarryforwardCents/],
    ["a state return", draftWith([], { state: "NC" }), /state none/],
    ["a spouse business off a joint return", draftWith([k1("s", "1120S", 100, { owner: "spouse" })], { filingStatus: "mfs" }), /joint/],
    ["mixed SSTB under one owner", draftWith([k1("a", "1065", 100), k1("b", "1120S", 100, { qbiIsSstb: true })]), /SSTB flag/],
    ["two wage-limited businesses", draftWith([k1("a", "1065", 100, { qbiW2WagesCents: 1 }), k1("b", "1120S", 100)]), /pools/],
  ])("reports a scope gap for %s", (_label, draft, reason) => {
    expect(gap(draft)).toMatch(reason);
  });

  it("keeps the other bridges from dropping K-1 or QBI detail", () => {
    for (const draft of [
      draftWith([k1("p", "1065", 100)], { taxYear: 2024 }),
      { taxYear: 2024, qbiIsSstb: true } as const,
      { taxYear: 2026, scheduleCNetProfitCents: 500_000, priorQbiLossCarryforwardCents: 400_000 } as const,
      { taxYear: 2026, priorQbiSstbLossCarryforwardCents: 1 } as const,
      { taxYear: 2026, qbiMaterialParticipation: false } as const,
    ]) {
      expect(mapToPolicyEngine(draft, 1)).toHaveProperty("scopeGap", expect.stringContaining("pass-through"));
      expect(mapToPolicyEngineRich(draft, 1)).toHaveProperty("scopeGap", expect.stringContaining("pass-through"));
    }
  });
});

describe("pass-through oracle corpus", () => {
  const vectors = generatePassThroughVectors();
  const qbiCents = (profile: PassThroughProfile) =>
    vectors
      .filter((vector) => vector.stratum.profile === profile)
      .map((vector) => ({ ...vector.stratum, qbi: calculateReturn(vector.draft).federal.qbiDeductionCents ?? 0 }));

  it("maps every year, filing status and profile", () => {
    expect(vectors).toHaveLength(180);
    expect(new Set(vectors.map((v) => `${v.stratum.taxYear}:${v.stratum.filingStatus}:${v.stratum.profile}`)).size).toBe(180);
    expect(vectors.filter((v) => gap(v.draft) !== undefined)).toEqual([]);
  });

  it.each<[PassThroughProfile, (year: number) => number]>([
    ["partnership_below", () => 1_200_000],
    ["s_corp_below", () => 1_200_000],
    ["partnership_and_s_corp", () => 1_200_000],
    ["ubia_limit_above", () => 1_750_000],
    ["no_wages_above", (year) => (year >= 2026 ? 40_000 : 0)],
    ["sstb_eliminated", () => 0],
  ])("drives %s into its statutory regime", (profile, expected) => {
    for (const row of qbiCents(profile)) expect(row.qbi, `${row.taxYear} ${row.filingStatus}`).toBe(expected(row.taxYear));
  });

  it.each<[PassThroughProfile, number, number]>([
    ["wage_limit_phase_in", 1_500_000, 3_000_000],
    ["sstb_phase_in", 0, 3_000_000],
  ])("leaves %s strictly between its limits", (profile, floor, ceiling) => {
    for (const row of qbiCents(profile)) {
      expect(row.qbi).toBeGreaterThan(floor);
      expect(row.qbi).toBeLessThan(ceiling);
    }
  });

  it("makes each Schedule C limit reduce the deduction without eliminating it", () => {
    for (const { draft, stratum } of vectors) {
      if (stratum.profile !== "schedule_c_wage_limit" && stratum.profile !== "schedule_c_sstb") continue;
      const relaxed = stratum.profile === "schedule_c_sstb" ? { qbiIsSstb: false } : { qbiW2WagesCents: 10_000_000 };
      const actual = calculateReturn(draft).federal.qbiDeductionCents ?? 0;
      expect(actual).toBeGreaterThan(40_000);
      expect(actual).toBeLessThan(calculateReturn({ ...draft, ...relaxed }).federal.qbiDeductionCents ?? 0);
    }
  });

  it("writes the PolicyEngine input without Python", () => {
    const out = mkdtempSync(join(tmpdir(), "oracle-pass-through-"));
    try {
      const run = spawnSync("bun", ["scripts/oracles/oracle-external.ts", "--pass-through", "--dry-run", "--out", out], {
        encoding: "utf8",
      });
      expect(run.status, run.stderr).toBe(0);
      expect(JSON.parse(readFileSync(join(out, "policyengine-input.json"), "utf8"))).toHaveLength(180);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
