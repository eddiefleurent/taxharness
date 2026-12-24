import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import {
  type FederalDependent,
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  type StateCode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const TARGET_STATES = ["IL", "MI", "IN", "OH", "VT", "ME", "RI", "DE"] as const;

const APPORTIONED_TARGET_STATES = ["IL", "MI", "IN", "OH"] as const;

const IL_EXEMPTION: Record<TaxYear, number> = { 2022: d(2_425), 2023: d(2_425), 2024: d(2_775), 2025: d(2_850), 2026: d(2_925) };

const MI_EXEMPTION: Record<TaxYear, number> = { 2022: d(5_000), 2023: d(5_400), 2024: d(5_600), 2025: d(5_800), 2026: d(5_900) };

const MI_RATE_PPM: Record<TaxYear, number> = { 2022: 42_500, 2023: 40_500, 2024: 42_500, 2025: 42_500, 2026: 42_500 };

const IN_RATE_PPM: Record<TaxYear, number> = { 2022: 32_300, 2023: 31_500, 2024: 30_500, 2025: 30_000, 2026: 29_500 };

const VT_EXEMPTION: Record<TaxYear, number> = { 2022: d(4_500), 2023: d(4_850), 2024: d(5_100), 2025: d(5_300), 2026: d(5_400) };

const RI_EXEMPTION: Record<TaxYear, number> = { 2022: d(4_350), 2023: d(4_700), 2024: d(4_950), 2025: d(5_100), 2026: d(5_250) };

const ME_DEP_CREDIT_BASE: Record<TaxYear, number> = { 2022: d(300), 2023: d(300), 2024: d(300), 2025: d(305), 2026: d(315) };

const ME_DEP_CREDIT_PHASE_START: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(200_000), hoh: d(200_000), mfs: d(200_000), mfj: d(400_000) },
  2023: { single: d(200_000), hoh: d(200_000), mfs: d(200_000), mfj: d(400_000) },
  2024: { single: d(200_000), hoh: d(200_000), mfs: d(200_000), mfj: d(400_000) },
  2025: { single: d(100_000), hoh: d(125_000), mfs: d(75_000), mfj: d(150_000) },
  2026: { single: d(102_350), hoh: d(127_950), mfs: d(76_750), mfj: d(153_500) },
};

function expectedMeDepCredit(taxYear: TaxYear, filingStatus: FilingStatus, agiCents: number): number {
  const base = ME_DEP_CREDIT_BASE[taxYear];
  const start = ME_DEP_CREDIT_PHASE_START[taxYear][filingStatus];
  if (agiCents <= start) return base;
  const excess = agiCents - start;
  const stepWidth = taxYear >= 2025 ? d(500) : d(1_000);
  const stepReduction = taxYear >= 2025 ? d(20) : 750;
  const steps = Math.ceil(excess / stepWidth);
  return Math.max(0, base - steps * stepReduction);
}

function makeDependents(count: number, qualifyingChildUnder17: boolean): FederalDependent[] {
  return Array.from({ length: count }, () => ({ qualifyingChildUnder17, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }));
}

function makeReturn(
  state: StateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  dependents: FederalDependent[],
  roundingMode: RoundingMode = "cents",
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode,
    federalDependentCredits: {
      primaryTin: "work_ssn",
      ...(filingStatus === "mfj" ? { spouseTin: "work_ssn" as const } : {}),
      specialSituations: false,
      dependents,
    },
    w2s: [
      {
        id: "w2",
        owner: "primary",
        employer: "Employer",
        state,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
  };
}

function approxRateTaxCents(amountCents: number, ratePpm: number, roundingMode: RoundingMode): number {
  const raw = Math.round((amountCents * ratePpm) / 1_000_000);
  return roundingMode === "wholeDollar" ? Math.round(raw / 100) * 100 : raw;
}

describe("State dependent exemptions (IL, MI, IN, OH, VT, ME, RI, DE)", () => {
  it("SDE-1: adding a dependent never increases state tax or taxable income across all 8 states", () => {
    for (const state of TARGET_STATES) {
      runProperty({
        name: `SDE-1 ${state} Dependent Monotonicity`,
        runs: 30,
        baseSeed: 0x53_4445 + state.charCodeAt(0) * 131 + state.charCodeAt(1),
        generate: (rng: SeededRng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          wagesCents: rng.int(0, 90_000_000),
          baseDeps: rng.int(0, 4),
          addedDeps: rng.int(1, 3),
          qualifyingChild: rng.bool(),
        }),
        check: ({ taxYear, filingStatus, roundingMode, wagesCents, baseDeps, addedDeps, qualifyingChild }) => {
          const before = calculateReturn(
            makeReturn(state, taxYear, filingStatus, wagesCents, makeDependents(baseDeps, qualifyingChild), roundingMode),
          ).state;
          const after = calculateReturn(
            makeReturn(state, taxYear, filingStatus, wagesCents, makeDependents(baseDeps + addedDeps, qualifyingChild), roundingMode),
          ).state;
          expect(after.totalTaxCents).toBeLessThanOrEqual(before.totalTaxCents);
          expect(after.taxableIncomeCents).toBeLessThanOrEqual(before.taxableIncomeCents);
        },
      });
    }
  });

  it("SDE-2: IL, MI, and IN grant exact statutory dependent exemptions and respect IL phaseout", () => {
    runProperty({
      name: "SDE-2 Flat State Dependent Exemptions",
      runs: 40,
      baseSeed: 0x53_4446,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        wagesCents: rng.int(4_000_000, 20_000_000),
        qualifyingChild: rng.bool(),
      }),
      check: ({ taxYear, filingStatus, roundingMode, wagesCents, qualifyingChild }) => {
        const oneDep = makeDependents(1, qualifyingChild);

        const il0 = calculateReturn(makeReturn("IL", taxYear, filingStatus, wagesCents, [], roundingMode)).state;
        const il1 = calculateReturn(makeReturn("IL", taxYear, filingStatus, wagesCents, oneDep, roundingMode)).state;
        expect(il0.taxableIncomeCents - il1.taxableIncomeCents).toBe(IL_EXEMPTION[taxYear]);
        expect(
          Math.abs(il0.totalTaxCents - il1.totalTaxCents - approxRateTaxCents(IL_EXEMPTION[taxYear], 49_500, roundingMode)),
        ).toBeLessThanOrEqual(100);

        const ilHigh0 = calculateReturn(makeReturn("IL", taxYear, filingStatus, d(550_000), [], roundingMode)).state;
        const ilHigh1 = calculateReturn(makeReturn("IL", taxYear, filingStatus, d(550_000), oneDep, roundingMode)).state;
        expect(ilHigh1.totalTaxCents).toBe(ilHigh0.totalTaxCents);

        const mi0 = calculateReturn(makeReturn("MI", taxYear, filingStatus, wagesCents, [], roundingMode)).state;
        const mi1 = calculateReturn(makeReturn("MI", taxYear, filingStatus, wagesCents, oneDep, roundingMode)).state;
        expect(mi0.taxableIncomeCents - mi1.taxableIncomeCents).toBe(MI_EXEMPTION[taxYear]);
        expect(
          Math.abs(mi0.totalTaxCents - mi1.totalTaxCents - approxRateTaxCents(MI_EXEMPTION[taxYear], MI_RATE_PPM[taxYear], roundingMode)),
        ).toBeLessThanOrEqual(100);

        const in0 = calculateReturn(makeReturn("IN", taxYear, filingStatus, wagesCents, [], roundingMode)).state;
        const in1 = calculateReturn(makeReturn("IN", taxYear, filingStatus, wagesCents, oneDep, roundingMode)).state;
        const expectedInExemption = d(2_500);
        expect(in0.taxableIncomeCents - in1.taxableIncomeCents).toBe(expectedInExemption);
        expect(
          Math.abs(in0.totalTaxCents - in1.totalTaxCents - approxRateTaxCents(expectedInExemption, IN_RATE_PPM[taxYear], roundingMode)),
        ).toBeLessThanOrEqual(100);
        expect(in0.warnings.some((w) => w.code === "IN_ADDITIONAL_DEPENDENT_CHILD_EXEMPTION_NOT_INCLUDED")).toBe(false);
        expect(in1.warnings.some((w) => w.code === "IN_ADDITIONAL_DEPENDENT_CHILD_EXEMPTION_NOT_INCLUDED")).toBe(false);
      },
    });
  });

  it("SDE-3: OH grants MAGI-tiered dependent exemptions and respects 2025/2026 cutoffs", () => {
    runProperty({
      name: "SDE-3 Ohio Tiered Dependent Exemptions",
      runs: 25,
      baseSeed: 0x53_4447,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        tier: rng.pick(["low", "mid", "high"] as const),
      }),
      check: ({ taxYear, filingStatus, tier }) => {
        const wagesByTier = { low: d(35_000), mid: d(60_000), high: d(150_000) } as const;
        const expectedExemption = { low: d(2_400), mid: d(2_150), high: d(1_900) } as const;
        const wagesCents = wagesByTier[tier];

        const oh0 = calculateReturn(makeReturn("OH", taxYear, filingStatus, wagesCents, [])).state;
        const oh1 = calculateReturn(makeReturn("OH", taxYear, filingStatus, wagesCents, makeDependents(1, true))).state;
        expect(oh0.taxableIncomeCents - oh1.taxableIncomeCents).toBe(expectedExemption[tier]);
        expect(oh1.totalTaxCents).toBeLessThanOrEqual(oh0.totalTaxCents);

        const cutoffWages = d(750_000);
        const ohCut0 = calculateReturn(makeReturn("OH", 2025, filingStatus, cutoffWages, [])).state;
        const ohCut1 = calculateReturn(makeReturn("OH", 2025, filingStatus, cutoffWages, makeDependents(2, true))).state;
        expect(ohCut1.totalTaxCents).toBe(ohCut0.totalTaxCents);
      },
    });
  });

  it("SDE-4: VT and RI grant dependent exemptions, ME grants the $300 Dependent Exemption Tax Credit, and DE grants a $110 per-dependent credit", () => {
    runProperty({
      name: "SDE-4 Northeast Dependent Exemptions And Delaware Credit",
      runs: 30,
      baseSeed: 0x53_4448,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.int(4_000_000, 12_000_000),
      }),
      check: ({ taxYear, filingStatus, wagesCents }) => {
        const oneDep = makeDependents(1, true);

        const vt0 = calculateReturn(makeReturn("VT", taxYear, filingStatus, wagesCents, [])).state;
        const vt1 = calculateReturn(makeReturn("VT", taxYear, filingStatus, wagesCents, oneDep)).state;
        expect(vt0.taxableIncomeCents - vt1.taxableIncomeCents).toBe(VT_EXEMPTION[taxYear]);
        expect(vt1.totalTaxCents).toBeLessThan(vt0.totalTaxCents);

        const me0 = calculateReturn(makeReturn("ME", taxYear, filingStatus, wagesCents, [])).state;
        const me1 = calculateReturn(makeReturn("ME", taxYear, filingStatus, wagesCents, oneDep)).state;
        const expectedMe = expectedMeDepCredit(taxYear, filingStatus, wagesCents);
        expect(me1.taxableIncomeCents).toBe(me0.taxableIncomeCents);
        expect(me1.lines.find((l) => l.line === "25d")?.amountCents).toBe(expectedMe);
        expect(me0.totalTaxCents - me1.totalTaxCents).toBeGreaterThanOrEqual(expectedMe);
        expect(me1.warnings.some((w) => String(w.code) === "ME_DEPENDENT_EXEMPTION_CREDIT_NOT_INCLUDED")).toBe(false);

        const ri0 = calculateReturn(makeReturn("RI", taxYear, filingStatus, wagesCents, [])).state;
        const ri1 = calculateReturn(makeReturn("RI", taxYear, filingStatus, wagesCents, oneDep)).state;
        expect(ri0.taxableIncomeCents - ri1.taxableIncomeCents).toBe(RI_EXEMPTION[taxYear]);
        expect(ri1.totalTaxCents).toBeLessThan(ri0.totalTaxCents);

        const de0 = calculateReturn(makeReturn("DE", taxYear, filingStatus, wagesCents, [])).state;
        const de1 = calculateReturn(makeReturn("DE", taxYear, filingStatus, wagesCents, oneDep)).state;
        expect(de1.taxableIncomeCents).toBe(de0.taxableIncomeCents);
        expect(de0.totalTaxCents - de1.totalTaxCents).toBe(d(110));
      },
    });
  });

  it("SDE-5: part-year/nonresident apportionment preserves dependent-exemption monotonicity", () => {
    for (const state of APPORTIONED_TARGET_STATES) {
      runProperty({
        name: `SDE-5 ${state} Apportioned Dependent Monotonicity`,
        runs: 15,
        baseSeed: 0x53_4449 + state.charCodeAt(0) * 31,
        generate: (rng: SeededRng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          wagesCents: rng.int(3_000_000, 20_000_000),
          ratio: rng.int(20, 80) / 100,
        }),
        check: ({ taxYear, filingStatus, wagesCents, ratio }) => {
          const residencies = [
            { state, residency: "part_year" as const, apportionmentRatio: ratio, stateSourceIncomeCents: Math.round(wagesCents * ratio) },
          ];
          const base0 = makeReturn(state, taxYear, filingStatus, wagesCents, []);
          const base1 = makeReturn(state, taxYear, filingStatus, wagesCents, makeDependents(2, true));
          const res0 = calculateReturn({ ...base0, partYearStates: residencies }).stateReturns![0]!;
          const res1 = calculateReturn({ ...base1, partYearStates: residencies }).stateReturns![0]!;
          expect(res1.totalTaxCents).toBeLessThanOrEqual(res0.totalTaxCents);
        },
      });
    }
  });
});
