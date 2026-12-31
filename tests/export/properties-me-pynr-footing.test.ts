import { describe, expect, it } from "vitest";
import { ME_1040ME_FIELDS } from "../../src/export/states/me-mo-field-maps.js";
import { ME_1040ME_NR_FIELDS } from "../../src/export/states/pynr-me-vt-nd-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function intField(text: Record<string, string>, field: string): number {
  return Number.parseInt(text[field] ?? "NaN", 10);
}

function mapMe(draft: TaxReturnInputDraft) {
  const result = calculateReturn(draft);
  const plan = planStatePdfExports(draft, result).find((p) => p.code === "ME");
  const [mainSpec, nrSpec] = plan?.specs ?? [];
  if (!plan || !mainSpec || !nrSpec) throw new Error("missing ME specs");
  const main = mainSpec.mapFields(draft, plan.stateReturn, result, plan.residency);
  const nr = nrSpec.mapFields(draft, plan.stateReturn, result, plan.residency);
  reconcileStateReadback(mainSpec, main, draft, plan.stateReturn, result, plan.residency);
  reconcileStateReadback(nrSpec, nr, draft, plan.stateReturn, result, plan.residency);
  return { plan, m: (field: string) => intField(main.text, field), n: (field: string) => intField(nr.text, field), nrText: nr.text };
}

function meDraft(
  filingStatus: "single" | "mfj",
  residency: "part_year" | "nonresident",
  wagesCents: number,
  treasuryCents: number,
  meSourceCents: number,
  charityCents: number,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    state: "ME",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: wagesCents, box2FedWithheldCents: 0, state: "ME" }],
    form1099Ints: [{ id: "i", owner: "primary", payer: "US", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }],
    ...(charityCents > 0 && { scheduleA: { charitableCashCents: charityCents } }),
    partYearStates: [{ state: "ME", residency, stateSourceIncomeCents: meSourceCents }],
  };
}

describe("ME PY/NR printed lines foot exactly", () => {
  it("prints the itemized deduction on line 17 when the engine uses it", () => {
    const { m } = mapMe(meDraft("single", "nonresident", 12_000_000, 0, 6_000_000, 4_000_000));
    expect(m(ME_1040ME_FIELDS.maineAgi)).toBe(120_000);
    expect(m(ME_1040ME_FIELDS.deduction)).toBe(26_620);
    expect(m(ME_1040ME_FIELDS.maineAgi) - m(ME_1040ME_FIELDS.deduction) - m(ME_1040ME_FIELDS.exemption)).toBe(
      m(ME_1040ME_FIELDS.taxableIncome),
    );
  });

  it("foots Schedule NR when fractional cents would round apart", () => {
    const { n } = mapMe(meDraft("single", "nonresident", 4_500_010, 500_040, 2_500_000, 0));
    expect(n(ME_1040ME_NR_FIELDS.nonMaineFedAgi4) + n(ME_1040ME_NR_FIELDS.nonMaineModsTotal5c)).toBe(n(ME_1040ME_NR_FIELDS.nonMaineAgi6));
  });

  it("Property: ME PY/NR Form 1040ME and Schedule NR foot with cents, itemizing, and phaseouts", () => {
    const [F, N] = [ME_1040ME_FIELDS, ME_1040ME_NR_FIELDS];
    const phase = (base: number, agi: number, start: number, width: number) => base * (1 - Math.min(1, Math.max(0, (agi - start) / width)));
    runProperty({
      name: "ME PY/NR footing, statutory phaseout, and Schedule NR ratio invariants",
      baseSeed: 0x0e_1040,
      runs: 80,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj"] as const),
        residency: rng.pick(["part_year", "nonresident"] as const),
        wages: rng.pick([0, rng.int(1_000_000, 48_000_000)]),
        treasury: rng.int(0, 3_500_000),
        meSource: rng.int(0, 25_000_000),
        charity: rng.pick([0, rng.int(100_000, 8_000_000)]),
      }),
      check: ({ status, residency, wages, treasury, meSource, charity }) => {
        const { plan, m, n, nrText } = mapMe(meDraft(status, residency, wages, treasury, meSource, charity));
        const j = status === "mfj";
        const l16 = m(F.maineAgi);
        const worldwide = plan.stateReturn.lines.find((l) => l.line === "Worldwide")?.amountCents ?? 0;
        expect(l16).toBe(Math.round(worldwide / 100));
        expect(m(F.federalAgi) + m(F.additions) - m(F.subtractions)).toBe(l16);
        expect(Math.max(0, l16 - m(F.deduction) - m(F.exemption))).toBe(m(F.taxableIncome));

        const standard = j ? 30_000 : 15_000;
        const itemized = Math.min(36_300, charity / 100, ((wages + treasury) / 100) * 0.6);
        const deduction = phase(Math.max(standard, itemized), l16, j ? 200_050 : 100_000, j ? 150_000 : 75_000);
        expect(Math.abs(m(F.deduction) - deduction)).toBeLessThanOrEqual(1);
        expect(Math.abs(m(F.exemption) - phase(j ? 10_300 : 5_150, l16, j ? 400_100 : 333_450, 125_000))).toBeLessThanOrEqual(1);

        expect(n(N.federalIncome1a) - n(N.maineIncome1b)).toBeLessThanOrEqual(n(N.nonMaineIncome1c));
        expect(n(N.nonMaineIncome1c)).toBe(Math.max(0, n(N.federalIncome1a) - n(N.maineIncome1b)));
        expect(n(N.nonMaineFedAgi4)).toBe(n(N.nonMaineIncome1c));
        expect(n(N.nonMaineAgi6)).toBe(Math.max(0, l16 - n(N.maineIncome1b)));
        expect(n(N.nonMaineFedAgi4) + n(N.nonMaineModsTotal5c)).toBe(n(N.nonMaineAgi6));
        const r2 = n(N.federalIncome1a) > 0 ? n(N.nonMaineIncome1c) / n(N.federalIncome1a) : 0;
        expect(nrText[N.incomeRatio2]).toBe(Math.min(1, r2).toFixed(4));
        if (l16 > 0) expect(Math.abs(Number(nrText[N.maineAgiRatio7]) - n(N.nonMaineAgi6) / l16)).toBeLessThanOrEqual(0.0002);
      },
    });
  });
});
