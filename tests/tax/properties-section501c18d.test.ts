import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { formatUsd, runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;

function singleTax2025Oracle(taxableIncomeCents: number): number {
  const halfUpDiv = (num: bigint, den: bigint): number => Number((2n * num + den) / (2n * den));
  const bounds = [
    { width: d(11_925), rateNum: 10n },
    { width: d(36_550), rateNum: 12n },
    { width: d(54_875), rateNum: 22n },
    { width: d(93_300), rateNum: 24n },
    { width: d(53_250), rateNum: 32n },
    { width: d(38_200), rateNum: 35n },
  ];
  let remaining = Math.max(0, taxableIncomeCents);
  let tax = 0;
  for (const bracket of bounds) {
    const slice = Math.min(remaining, bracket.width);
    tax += halfUpDiv(BigInt(slice) * bracket.rateNum, 100n);
    remaining -= slice;
    if (remaining <= 0) return tax;
  }
  return tax + halfUpDiv(BigInt(remaining) * 37n, 100n);
}

function w2(owner: "primary" | "spouse", wagesCents: number, codeH?: number) {
  return {
    id: `w-${owner}`,
    owner,
    employer: `Employer-${owner}`,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    ...(codeH !== undefined && codeH > 0 ? { box12: [{ code: "H", amountCents: codeH }] } : {}),
  };
}

describe("W-2 Box 12 Code H section 501(c)(18)(D) deduction", () => {
  it("deducts only compensation-limited Code H amounts, includes spouse W-2s only when joint, and leaves Box 1 wages untouched", () => {
    runProperty({
      name: "section-501c18d-box12-h-line24f",
      runs: 160,
      baseSeed: 0x501c_18d1,
      generate: (rng) => ({
        filingStatus: rng.pick(["single", "mfj", "mfs", "hoh"] as const),
        primaryWagesCents: d(rng.int(4_000, 140_000)),
        primaryH: rng.bool(0.65) ? d(rng.int(1, 15_000)) : 0,
        spousePresent: rng.bool(0.6),
        spouseWagesCents: d(rng.int(1_000, 90_000)),
        spouseH: rng.bool(0.55) ? d(rng.int(1, 15_000)) : 0,
      }),
      check: (g) => {
        const w2s: TaxReturnInputDraft["w2s"] = [
          w2("primary", g.primaryWagesCents, g.primaryH),
          ...(g.spousePresent ? [w2("spouse", g.spouseWagesCents, g.spouseH)] : []),
        ];
        const draft: TaxReturnInputDraft = { taxYear: 2025, filingStatus: g.filingStatus, roundingMode: "cents", state: "none", w2s };
        const result = calculateReturn(draft);
        const includesSpouse = g.filingStatus === "mfj";
        const cap = (wagesCents: number, codeH: number): number => (codeH <= 0 ? 0 : Math.min(codeH, d(7_000), wagesCents / 4));
        const expectedPrimary = cap(g.primaryWagesCents, g.primaryH);
        const expectedSpouse = includesSpouse && g.spousePresent ? cap(g.spouseWagesCents, g.spouseH) : 0;
        const expected = expectedPrimary + expectedSpouse;
        const rawContributions = g.primaryH + (includesSpouse && g.spousePresent ? g.spouseH : 0);
        const includedWages = g.primaryWagesCents + (includesSpouse && g.spousePresent ? g.spouseWagesCents : 0);
        const federal = result.federal;
        expect(result.invariants).toEqual([]);
        expect(federal.section501c18dCents).toBe(expected);
        expect(federal.schedule1Line24fCents).toBe(expected);
        expect(federal.section501c18d?.deductionCents ?? 0).toBe(expected);
        expect(federal.section501c18d?.contributionsCents ?? 0).toBe(rawContributions);
        expect(federal.wagesCents).toBe(includedWages);
        expect(federal.adjustmentsCents).toBe(expected);
        expect(federal.agiCents).toBe(includedWages - expected);
        expect(federal.taxableIncomeCents).toBe(Math.max(0, federal.agiCents - federal.deductionCents));
      },
    });
  });

  it("reduces AGI and 2025 single income tax by the capped deduction against an independent bracket oracle", () => {
    runProperty({
      name: "section-501c18d-agi-tax-reduction",
      runs: 80,
      baseSeed: 0x501c_18d2,
      generate: (rng) => ({ wagesCents: d(rng.int(40_000, 150_000)), codeH: d(rng.int(100, 12_000)) }),
      check: ({ wagesCents, codeH }) => {
        const base = { taxYear: 2025 as const, filingStatus: "single" as const, roundingMode: "cents" as const, state: "none" as const };
        const baseline = calculateReturn({ ...base, w2s: [w2("primary", wagesCents)] });
        const withH = calculateReturn({ ...base, w2s: [w2("primary", wagesCents, codeH)] });
        const expectedDeduction = Math.min(codeH, d(7_000), wagesCents / 4);
        const expectedAgi = wagesCents - expectedDeduction;
        const standardDeduction = d(15_750);
        const baseTaxable = Math.max(0, wagesCents - standardDeduction);
        const expectedTaxable = Math.max(0, expectedAgi - standardDeduction);
        expect(withH.invariants).toEqual([]);
        expect(withH.federal.adjustmentsCents).toBe(expectedDeduction);
        expect(withH.federal.agiCents).toBe(expectedAgi);
        expect(withH.federal.taxableIncomeCents).toBe(expectedTaxable);
        expect(withH.federal.incomeTaxCents).toBe(singleTax2025Oracle(expectedTaxable));
        expect(baseline.federal.incomeTaxCents - withH.federal.incomeTaxCents).toBe(
          singleTax2025Oracle(baseTaxable) - singleTax2025Oracle(expectedTaxable),
        );
      },
    });
  });

  it("excludes spouse W-2 Code H amounts on non-joint returns and from qualifying surviving spouse returns", () => {
    const w2s = [w2("primary", d(60_000), d(47)), w2("spouse", d(55_000), d(47))];
    const single = calculateReturn({ taxYear: 2025, filingStatus: "single", state: "none", w2s });
    expect(single.federal.section501c18dCents).toBe(d(47));
    expect(single.federal.wagesCents).toBe(d(60_000));
    const mfs = calculateReturn({ taxYear: 2025, filingStatus: "mfs", state: "none", w2s });
    expect(mfs.federal.section501c18dCents).toBe(d(47));
    const joint = calculateReturn({ taxYear: 2025, filingStatus: "mfj", state: "none", w2s });
    expect(joint.federal.section501c18dCents).toBe(d(94));
    expect(joint.federal.section501c18d?.contributionsCents).toBe(d(94));
    const qss = calculateReturn({ taxYear: 2025, filingStatus: "mfj", qualifyingSurvivingSpouse: true, state: "none", w2s });
    expect(qss.federal.section501c18dCents).toBe(d(47));
    expect(qss.federal.wagesCents).toBe(d(60_000));
  });

  it("combines split W-2s from the contributing employer and excludes unrelated wages", () => {
    runProperty({
      name: "code-h-employer-compensation",
      runs: 30,
      baseSeed: 50118,
      generate: (rng) => rng.int(30000, 120000),
      check: (otherWages) => {
        const draft = {
          taxYear: 2025 as const,
          filingStatus: "single" as const,
          state: "none" as const,
          w2s: [
            w2("primary", d(8000), d(6000)),
            { ...w2("primary", d(4000)), id: "split" },
            { ...w2("primary", d(otherWages)), employer: "Other", id: "other" },
          ],
        };
        expect(calculateReturn(draft).federal.schedule1Line24fCents).toBe(d(3000));
        draft.w2s[2] = { ...w2("primary", d(otherWages), d(6000)), employer: "Other", id: "other" };
        expect(calculateReturn(draft).federal.schedule1Line24fCents).toBe(d(7000));
      },
    });
  });

  it("caps Code H at $7,000 and at 25 percent of compensation per owner", () => {
    const high = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [w2("primary", d(100_000), d(9_000))],
    });
    expect(calculateReturn(high).federal.section501c18dCents).toBe(d(7_000));
    const low = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [w2("primary", d(12_000), d(7_000))],
    });
    expect(calculateReturn(low).federal.section501c18dCents).toBe(d(3_000));
  });

  it("does not emit a cap warning when whole-dollar rounding alone reduces an uncapped Code H deduction", () => {
    const check = (wagesCents: number, codeHCents: number) => {
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        w2s: [w2("primary", wagesCents, codeHCents)],
      };
      const result = calculateReturn(draft);
      const rawDeduction = Math.min(codeHCents, d(7_000), wagesCents / 4);
      const roundedDeduction = Math.floor((rawDeduction + 50) / 100) * 100;
      expect(result.invariants).toEqual([]);
      expect(result.federal.section501c18d?.deductionCents).toBe(roundedDeduction);
      expect(result.warnings.map((warning) => warning.code)).not.toContain("SECTION_501C18D_DEDUCTION_CAPPED");
    };
    check(d(80_000), 4_740);
    runProperty({
      name: "section-501c18d-whole-dollar-uncapped-no-warning",
      runs: 80,
      baseSeed: 0x501c_18d3,
      generate: (rng) => {
        const wagesCents = d(rng.int(25_000, 140_000));
        const maxUncappedCents = Math.floor(Math.min(d(7_000), wagesCents / 4));
        return { wagesCents, codeHCents: rng.int(1, maxUncappedCents) };
      },
      check: ({ wagesCents, codeHCents }) => check(wagesCents, codeHCents),
    });
  });
});

describe("Code H within the IRC 402(g) elective deferral limit", () => {
  it("counts Code H toward the 402(g) total without adding Code H deferrals back to Form 1040 line 1h", () => {
    runProperty({
      name: "section-402g-box12-h-limit",
      runs: 120,
      baseSeed: 0x402a_0ae1,
      generate: (rng) => ({
        age: rng.pick([30, 45, 52] as const),
        codeD: rng.int(0, 120) === 0 ? 0 : d(rng.int(5_000, 29_000)),
        codeH: rng.int(0, 100) === 0 ? 0 : d(rng.int(100, 8_000)),
        wagesCents: d(rng.int(40_000, 120_000)),
      }),
      check: ({ age, codeD, codeH, wagesCents }) => {
        if (codeD === 0 && codeH === 0) return;
        const box12 = [
          ...(codeD > 0 ? [{ code: "D", amountCents: codeD }] : []),
          ...(codeH > 0 ? [{ code: "H", amountCents: codeH }] : []),
        ];
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          primaryAge: age,
          w2s: [{ ...w2("primary", wagesCents), box12 }],
        };
        const result = calculateReturn(draft);
        const baseline = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          primaryAge: age,
          w2s: [w2("primary", wagesCents)],
        });
        const limit = d(23_500) + (age >= 50 ? d(7_500) : 0);
        const total = codeD + codeH;
        const excess = Math.max(0, total - limit);
        const section501c18dExcess = Math.min(excess, codeH);
        const addBack = Math.min(Math.max(0, excess - section501c18dExcess), codeD);
        const section501c18dDeduction = Math.min(Math.max(0, codeH - section501c18dExcess), d(7_000), wagesCents / 4);
        const elective = result.federal.electiveDeferrals;
        expect(result.invariants).toEqual([]);
        expect(elective?.totalDeferralsCents).toBe(total);
        expect(elective?.totalSection501c18dDeferralsCents).toBe(codeH);
        expect(elective?.totalExcessCents).toBe(excess);
        expect(elective?.primary?.section501c18dExcessCents).toBe(section501c18dExcess);
        expect(elective?.totalTaxableExcessAddBackCents).toBe(addBack);
        expect(result.federal.section501c18dCents).toBe(section501c18dDeduction);
        expect(result.federal.wagesCents).toBe(baseline.federal.wagesCents + addBack);
        expect(result.federal.agiCents).toBe(baseline.federal.agiCents + addBack - section501c18dDeduction);
      },
    });
  });

  it("describes the combined 402(g) excess allocated to Code H instead of blaming Code H alone", () => {
    runProperty({
      name: "section-402g-code-h-first-warning-wording",
      runs: 80,
      baseSeed: 0x402a_0ae2,
      generate: (rng) => ({ codeD: d(rng.int(18_000, 23_000)), codeH: d(rng.int(1_000, 7_000)), wagesCents: d(rng.int(40_000, 120_000)) }),
      check: ({ codeD, codeH, wagesCents }) => {
        const total = codeD + codeH;
        if (total <= d(23_500)) return;
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "none",
          primaryAge: 40,
          w2s: [
            {
              ...w2("primary", wagesCents),
              box12: [
                { code: "D", amountCents: codeD },
                { code: "H", amountCents: codeH },
              ],
            },
          ],
        };
        const result = calculateReturn(draft);
        const excess = total - d(23_500);
        const warning = result.warnings.find((entry) => entry.code === "EXCESS_402G_SECTION501C18D_ONLY");
        if (!warning) throw new Error("expected EXCESS_402G_SECTION501C18D_ONLY warning");
        expect(warning.code).toBe("EXCESS_402G_SECTION501C18D_ONLY");
        expect(warning.message).toContain(`combined W-2 Box 12 §402(g) elective deferrals (${formatUsd(total)})`);
        expect(warning.message).toContain(`exceed the 2025 IRC §402(g) limit (${formatUsd(d(23_500))}) by ${formatUsd(excess)}`);
        expect(warning.message).toContain(
          `${formatUsd(excess)} of section 501(c)(18)(D) deferrals (${formatUsd(codeH)}) is treated as excess`,
        );
        expect(warning.message).not.toContain(`section 501(c)(18)(D) elective deferrals (${formatUsd(codeH)}) exceed`);
      },
    });
  });
});
