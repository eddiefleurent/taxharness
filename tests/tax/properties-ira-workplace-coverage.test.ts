import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { isBlockingWarningCode, warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);

function w2(id: string, owner: "primary" | "spouse", wagesCents: number, retirementPlan?: boolean) {
  return {
    id,
    owner,
    employer: "Employer Inc",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    ...(retirementPlan === undefined ? {} : { box13: { retirementPlan } }),
  };
}

function irs2025WorksheetLimitCents(magiCents: number, age50OrOlder: boolean, range: readonly [number, number] | null): number {
  const statutory = age50OrOlder ? d(8_000) : d(7_000);
  if (!range) return statutory;
  const [start, end] = range;
  if (magiCents <= start) return statutory;
  if (magiCents >= end) return 0;
  const span = BigInt(end - start);
  const remaining = BigInt(end - magiCents);
  const tenDollars = 1_000n;
  const denom = span * tenDollars;
  const units = (BigInt(statutory) * remaining + denom - 1n) / denom;
  return Math.min(statutory, Math.max(d(200), Number(units * tenDollars)));
}

const SINGLE_COVERED_2025 = [d(79_000), d(89_000)] as const;
const MFS_TOGETHER_2025 = [d(0), d(10_000)] as const;
const MFJ_COVERED_2025 = [d(126_000), d(146_000)] as const;
const MFJ_SPOUSE_COVERED_ONLY_2025 = [d(236_000), d(246_000)] as const;

function base2025(overrides: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return { taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none", ...overrides };
}

describe("property: W-2 box 13 retirement plan drives traditional IRA phase-out (26 U.S.C. 219(g))", () => {
  it("phases out single filer with W-2 box 13 checked over $79,000-$89,000 and allows full deduction without it", () => {
    const at79k = calculateReturn(
      base2025({
        w2s: [w2("w1", "primary", d(50_000), false), w2("w2", "primary", d(29_000), true)],
        iraDeduction: { primary: { traditionalContributionCents: d(7_000) } },
      }),
    );
    expect(at79k.invariants).toEqual([]);
    expect(at79k.federal.individualBreaks?.iraDeduction?.primary.coveredByWorkplacePlan).toBe(true);
    expect(at79k.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(d(7_000));
    expect(at79k.warnings.some((w) => w.code === "IRA_WORKPLACE_PLAN_CONFLICT")).toBe(false);

    const at84k = calculateReturn(
      base2025({ w2s: [w2("w1", "primary", d(84_000), true)], iraDeduction: { primary: { traditionalContributionCents: d(7_000) } } }),
    );
    expect(at84k.invariants).toEqual([]);
    expect(at84k.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(d(3_500));
    expect(at84k.federal.individualBreaks?.iraDeduction?.nondeductibleContributionCents).toBe(d(3_500));
    expect(at84k.federal.individualBreaks?.iraDeduction?.excessContributionCents).toBe(0);
    expect(at84k.warnings.some((w) => w.code === "IRA_NONDEDUCTIBLE_FORM_8606_REQUIRED")).toBe(true);

    const at89k = calculateReturn(
      base2025({ w2s: [w2("w1", "primary", d(89_000), true)], iraDeduction: { primary: { traditionalContributionCents: d(7_000) } } }),
    );
    expect(at89k.invariants).toEqual([]);
    expect(at89k.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(0);
    expect(at89k.federal.individualBreaks?.iraDeduction?.nondeductibleContributionCents).toBe(d(7_000));

    const uncovered = calculateReturn(
      base2025({ w2s: [w2("w1", "primary", d(150_000), false)], iraDeduction: { primary: { traditionalContributionCents: d(7_000) } } }),
    );
    expect(uncovered.invariants).toEqual([]);
    expect(uncovered.federal.individualBreaks?.iraDeduction?.primary.coveredByWorkplacePlan).toBe(false);
    expect(uncovered.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(d(7_000));
  });

  it("applies $0-$10,000 phase-out for MFS living together and $79,000-$89,000 for MFS living apart all year", () => {
    const togetherMid = calculateReturn(
      base2025({
        filingStatus: "mfs",
        mfsLivedApartAllYear: false,
        w2s: [w2("w1", "primary", d(5_000), true)],
        iraDeduction: { primary: { traditionalContributionCents: d(5_000) } },
      }),
    );
    expect(togetherMid.invariants).toEqual([]);
    expect(togetherMid.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(d(3_500));

    const togetherOver = calculateReturn(
      base2025({
        filingStatus: "mfs",
        mfsLivedApartAllYear: false,
        w2s: [w2("w1", "primary", d(15_000), true)],
        iraDeduction: { primary: { traditionalContributionCents: d(7_000) } },
      }),
    );
    expect(togetherOver.invariants).toEqual([]);
    expect(togetherOver.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(0);

    const apartBelow = calculateReturn(
      base2025({
        filingStatus: "mfs",
        mfsLivedApartAllYear: true,
        w2s: [w2("w1", "primary", d(79_000), true)],
        iraDeduction: { primary: { traditionalContributionCents: d(7_000) } },
      }),
    );
    expect(apartBelow.invariants).toEqual([]);
    expect(apartBelow.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(d(7_000));

    const apartMid = calculateReturn(
      base2025({
        filingStatus: "mfs",
        mfsLivedApartAllYear: true,
        w2s: [w2("w1", "primary", d(84_000), true)],
        iraDeduction: { primary: { traditionalContributionCents: d(7_000) } },
      }),
    );
    expect(apartMid.invariants).toEqual([]);
    expect(apartMid.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(d(3_500));

    const apartOver = calculateReturn(
      base2025({
        filingStatus: "mfs",
        mfsLivedApartAllYear: true,
        w2s: [w2("w1", "primary", d(89_000), true)],
        iraDeduction: { primary: { traditionalContributionCents: d(7_000) } },
      }),
    );
    expect(apartOver.invariants).toEqual([]);
    expect(apartOver.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(0);

    const apartSpouseOnly = calculateReturn(
      base2025({
        filingStatus: "mfs",
        mfsLivedApartAllYear: true,
        w2s: [w2("w1", "primary", d(150_000), false)],
        iraDeduction: { primary: { traditionalContributionCents: d(7_000) }, spouseCoveredByWorkplacePlan: true },
      }),
    );
    expect(apartSpouseOnly.invariants).toEqual([]);
    expect(apartSpouseOnly.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(d(7_000));
  });

  it("tracks MFJ coverage per person so the non-covered spouse keeps the $236,000-$246,000 range", () => {
    const at136k = calculateReturn(
      base2025({
        filingStatus: "mfj",
        w2s: [w2("w1", "primary", d(80_000), true), w2("w2", "spouse", d(56_000), false)],
        iraDeduction: { primary: { traditionalContributionCents: d(7_000) }, spouse: { traditionalContributionCents: d(7_000) } },
      }),
    );
    expect(at136k.invariants).toEqual([]);
    const ira136 = at136k.federal.individualBreaks!.iraDeduction!;
    expect(ira136.primary.coveredByWorkplacePlan).toBe(true);
    expect(ira136.spouse!.coveredByWorkplacePlan).toBe(false);
    expect(ira136.primary.deductionCents).toBe(d(3_500));
    expect(ira136.spouse!.deductionCents).toBe(d(7_000));

    const at241kPrimaryCovered = calculateReturn(
      base2025({
        filingStatus: "mfj",
        w2s: [w2("w1", "primary", d(200_000), true), w2("w2", "spouse", d(41_000), false)],
        iraDeduction: { primary: { traditionalContributionCents: d(7_000) }, spouse: { traditionalContributionCents: d(7_000) } },
      }),
    );
    expect(at241kPrimaryCovered.invariants).toEqual([]);
    const ira241 = at241kPrimaryCovered.federal.individualBreaks!.iraDeduction!;
    expect(ira241.primary.deductionCents).toBe(0);
    expect(ira241.spouse!.deductionCents).toBe(d(3_500));

    const at241kSpouseCoveredOnly = calculateReturn(
      base2025({
        filingStatus: "mfj",
        w2s: [w2("w1", "primary", d(100_000), false), w2("w2", "spouse", d(141_000), true)],
        iraDeduction: { primary: { traditionalContributionCents: d(7_000) } },
      }),
    );
    expect(at241kSpouseCoveredOnly.invariants).toEqual([]);
    const iraSpouseCov = at241kSpouseCoveredOnly.federal.individualBreaks!.iraDeduction!;
    expect(iraSpouseCov.primary.coveredByWorkplacePlan).toBe(false);
    expect(iraSpouseCov.primary.deductionCents).toBe(d(3_500));
  });

  it("distinguishes explicit coveredByWorkplacePlan: false from absent and emits a confirmable warning on conflict", () => {
    const parsedOmitted = TaxReturnInputSchema.parse(
      base2025({ w2s: [w2("w1", "primary", d(100_000), true)], iraDeduction: { primary: { traditionalContributionCents: d(7_000) } } }),
    );
    expect(parsedOmitted.iraDeduction?.primary?.coveredByWorkplacePlan).toBeUndefined();

    const parsedFalse = TaxReturnInputSchema.parse(
      base2025({
        w2s: [w2("w1", "primary", d(100_000), true)],
        iraDeduction: { primary: { traditionalContributionCents: d(7_000), coveredByWorkplacePlan: false } },
      }),
    );
    expect(parsedFalse.iraDeduction?.primary?.coveredByWorkplacePlan).toBe(false);

    const conflict = calculateReturn(parsedFalse);
    expect(conflict.invariants).toEqual([]);
    expect(conflict.federal.individualBreaks?.iraDeduction?.primary.coveredByWorkplacePlan).toBe(true);
    expect(conflict.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(0);
    const conflictWarn = conflict.warnings.find((w) => w.code === "IRA_WORKPLACE_PLAN_CONFLICT");
    expect(conflictWarn?.code).toBe("IRA_WORKPLACE_PLAN_CONFLICT");
    expect(isBlockingWarningCode("IRA_WORKPLACE_PLAN_CONFLICT")).toBe(false);
    expect(warningReadinessPolicy("IRA_WORKPLACE_PLAN_CONFLICT")?.disposition).toBe("confirmable");
    expect(filingReadiness(parsedFalse, conflict).reasons.map((r) => r.code)).toContain("IRA_WORKPLACE_PLAN_CONFLICT");
    expect(
      filingReadiness({ ...parsedFalse, reviewedWarnings: ["IRA_WORKPLACE_PLAN_CONFLICT"] }, conflict).reasons.map((r) => r.code),
    ).not.toContain("IRA_WORKPLACE_PLAN_CONFLICT");

    const noConflict = calculateReturn(parsedOmitted);
    expect(noConflict.invariants).toEqual([]);
    expect(noConflict.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(0);
    expect(noConflict.warnings.some((w) => w.code === "IRA_WORKPLACE_PLAN_CONFLICT")).toBe(false);

    const spouseConflict = calculateReturn(
      base2025({
        filingStatus: "mfj",
        w2s: [w2("w1", "primary", d(100_000), false), w2("w2", "spouse", d(141_000), true)],
        iraDeduction: {
          primary: { traditionalContributionCents: d(7_000) },
          spouse: { traditionalContributionCents: d(7_000), coveredByWorkplacePlan: false },
        },
      }),
    );
    expect(spouseConflict.invariants).toEqual([]);
    expect(spouseConflict.federal.individualBreaks?.iraDeduction?.spouse?.coveredByWorkplacePlan).toBe(true);
    expect(spouseConflict.federal.individualBreaks?.iraDeduction?.spouse?.deductionCents).toBe(0);
    expect(spouseConflict.federal.individualBreaks?.iraDeduction?.primary.deductionCents).toBe(d(3_500));
    expect(spouseConflict.warnings.some((w) => w.code === "IRA_WORKPLACE_PLAN_CONFLICT")).toBe(true);
  });

  it("matches the 2025 IRS IRA Deduction Worksheet across Single, MFS, and MFJ one-covered-spouse inputs", () => {
    runProperty({
      name: "ira-w2-box13-2025-worksheet-oracle",
      runs: 80,
      baseSeed: 0x2190_2025,
      generate: (rng) => {
        const scenario = rng.pick(["single", "mfs_together", "mfs_apart", "mfj_primary_covered", "mfj_spouse_covered"] as const);
        const age50 = rng.bool();
        const spouseAge50 = rng.bool();
        const magiDollars =
          scenario === "mfs_together"
            ? rng.int(1_000, 20_000)
            : scenario === "single" || scenario === "mfs_apart"
              ? rng.int(70_000, 100_000)
              : rng.int(115_000, 260_000);
        const contribDollars = rng.int(1_000, age50 ? 8_000 : 7_000);
        const spouseContribDollars = rng.int(1_000, spouseAge50 ? 8_000 : 7_000);
        return { scenario, age50, spouseAge50, magiDollars, contribDollars, spouseContribDollars };
      },
      check: (c) => {
        const magi = d(c.magiDollars);
        const pContrib = d(c.contribDollars);
        const sContrib = d(c.spouseContribDollars);
        if (c.scenario === "single" || c.scenario === "mfs_together" || c.scenario === "mfs_apart") {
          const isMfs = c.scenario !== "single";
          const apart = c.scenario === "mfs_apart";
          const res = calculateReturn(
            base2025({
              filingStatus: isMfs ? "mfs" : "single",
              ...(isMfs ? { mfsLivedApartAllYear: apart } : {}),
              primaryAge: c.age50 ? 55 : 35,
              w2s: [w2("w1", "primary", magi, true)],
              iraDeduction: { primary: { traditionalContributionCents: pContrib } },
            }),
          );
          expect(res.invariants).toEqual([]);
          const range = c.scenario === "mfs_together" ? MFS_TOGETHER_2025 : SINGLE_COVERED_2025;
          const cap = Math.min(pContrib, magi, c.age50 ? d(8_000) : d(7_000));
          const expected = Math.min(cap, irs2025WorksheetLimitCents(magi, c.age50, range));
          expect(res.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(expected);
          return;
        }
        const primaryCov = c.scenario === "mfj_primary_covered";
        const pWages = Math.floor(c.magiDollars / 2) * 100;
        const sWages = magi - pWages;
        const res = calculateReturn(
          base2025({
            filingStatus: "mfj",
            primaryAge: c.age50 ? 55 : 35,
            spouseAge: c.spouseAge50 ? 55 : 35,
            w2s: [w2("w1", "primary", pWages, primaryCov), w2("w2", "spouse", sWages, !primaryCov)],
            iraDeduction: { primary: { traditionalContributionCents: pContrib }, spouse: { traditionalContributionCents: sContrib } },
          }),
        );
        expect(res.invariants).toEqual([]);
        const pRange = primaryCov ? MFJ_COVERED_2025 : MFJ_SPOUSE_COVERED_ONLY_2025;
        const sRange = primaryCov ? MFJ_SPOUSE_COVERED_ONLY_2025 : MFJ_COVERED_2025;
        const expectedPrimary = Math.min(pContrib, irs2025WorksheetLimitCents(magi, c.age50, pRange));
        const expectedSpouse = Math.min(sContrib, irs2025WorksheetLimitCents(magi, c.spouseAge50, sRange));
        const ira = res.federal.individualBreaks!.iraDeduction!;
        expect(ira.primary.deductionCents).toBe(expectedPrimary);
        expect(ira.spouse!.deductionCents).toBe(expectedSpouse);
        expect(ira.deductionCents).toBe(expectedPrimary + expectedSpouse);
      },
    });
  });

  it("does not alter Roth IRA phase-out when W-2 box 13 is checked", () => {
    const withBox13 = calculateReturn(
      base2025({ w2s: [w2("w1", "primary", d(120_000), true)], iraDeduction: { primary: { rothContributionCents: d(7_000) } } }),
    );
    const withoutBox13 = calculateReturn(
      base2025({ w2s: [w2("w1", "primary", d(120_000), false)], iraDeduction: { primary: { rothContributionCents: d(7_000) } } }),
    );
    expect(withBox13.federal.individualBreaks?.iraDeduction?.primary.rothContributionLimitCents).toBe(d(7_000));
    expect(withBox13.federal.individualBreaks?.iraDeduction?.primary.rothContributionLimitCents).toBe(
      withoutBox13.federal.individualBreaks?.iraDeduction?.primary.rothContributionLimitCents,
    );
    expect(withBox13.federal.individualBreaks?.iraDeduction?.excessContributionCents).toBe(0);
  });
});
