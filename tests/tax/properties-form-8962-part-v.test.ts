import { describe, expect, it } from "vitest";
import { calculateForm8962, Form8962InputSchema } from "../../src/tax/core/form-8962.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { scopeFences } from "../../src/tax/scope-fences.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const ORACLE_REGIONS = ["contiguous", "alaska", "hawaii"] as const;
type OracleRegion = (typeof ORACLE_REGIONS)[number];

const ORACLE_FPL_TABLE: Record<TaxYear, Record<OracleRegion, { base: number; step: number }>> = {
  2022: {
    contiguous: { base: 1_288_000, step: 454_000 },
    alaska: { base: 1_609_000, step: 568_000 },
    hawaii: { base: 1_482_000, step: 522_000 },
  },
  2023: {
    contiguous: { base: 1_359_000, step: 472_000 },
    alaska: { base: 1_699_000, step: 590_000 },
    hawaii: { base: 1_563_000, step: 543_000 },
  },
  2024: {
    contiguous: { base: 1_458_000, step: 514_000 },
    alaska: { base: 1_821_000, step: 643_000 },
    hawaii: { base: 1_677_000, step: 591_000 },
  },
  2025: {
    contiguous: { base: 1_506_000, step: 538_000 },
    alaska: { base: 1_881_000, step: 673_000 },
    hawaii: { base: 1_731_000, step: 619_000 },
  },
  2026: {
    contiguous: { base: 1_565_000, step: 550_000 },
    alaska: { base: 1_955_000, step: 688_000 },
    hawaii: { base: 1_799_000, step: 633_000 },
  },
};

const ORACLE_MFJ_REPAYMENT_CAPS: Record<TaxYear, { under200: number; under300: number; under400: number } | null> = {
  2022: { under200: 65_000, under300: 165_000, under400: 280_000 },
  2023: { under200: 70_000, under300: 180_000, under400: 300_000 },
  2024: { under200: 75_000, under300: 190_000, under400: 315_000 },
  2025: { under200: 75_000, under300: 195_000, under400: 325_000 },
  2026: null,
};

function oracleRoundHalfUp(num: bigint, den: bigint): number {
  if (num <= 0n) return 0;
  return Number((2n * num + den) / (2n * den));
}

function oracleRoundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const sign = cents < 0 ? -1 : 1;
  const abs = BigInt(Math.abs(cents));
  return sign * oracleRoundHalfUp(abs, 100n) * 100;
}

function oracleRational(amount: number, num: bigint, den: bigint, mode: RoundingMode): number {
  if (amount <= 0) return 0;
  if (mode === "cents") {
    return oracleRoundHalfUp(BigInt(amount) * num, den);
  }
  return oracleRoundHalfUp(BigInt(amount) * num, den * 100n) * 100;
}

function oracleApplicableBps(year: TaxYear, fplPct: number): number | null {
  if (year === 2026) {
    if (fplPct > 400) return null;
    if (fplPct === 400) return 996;
    const bands: readonly [number, number, number, number][] = [
      [0, 133, 210, 210],
      [133, 150, 314, 419],
      [150, 200, 419, 660],
      [200, 250, 660, 844],
      [250, 300, 844, 996],
      [300, 400, 996, 996],
    ];
    for (const [lo, hi, startBps, endBps] of bands) {
      if (fplPct >= lo && fplPct < hi) {
        if (startBps === endBps) return startBps;
        const span = hi - lo;
        const delta = endBps - startBps;
        return startBps + Math.floor((2 * delta * (fplPct - lo) + span) / (2 * span));
      }
    }
    return null;
  }
  if (fplPct >= 400) return 850;
  const iraBands: readonly [number, number, number, number][] = [
    [0, 150, 0, 0],
    [150, 200, 0, 200],
    [200, 250, 200, 400],
    [250, 300, 400, 600],
    [300, 400, 600, 850],
  ];
  for (const [lo, hi, startBps, endBps] of iraBands) {
    if (fplPct >= lo && fplPct < hi) {
      if (startBps === endBps) return startBps;
      const span = hi - lo;
      const delta = endBps - startBps;
      return startBps + Math.floor((2 * delta * (fplPct - lo) + span) / (2 * span));
    }
  }
  return 850;
}

function oracleRepaymentCapMfj(year: TaxYear, fplPct: number): number | null {
  const caps = ORACLE_MFJ_REPAYMENT_CAPS[year];
  if (!caps || fplPct >= 400) return null;
  if (fplPct < 200) return caps.under200;
  if (fplPct < 300) return caps.under300;
  return caps.under400;
}

function oracleMonthlyContrib(
  year: TaxYear,
  region: OracleRegion,
  incomeCents: number,
  familySize: number,
  mode: RoundingMode,
): { monthlyContrib: number; fplPct: number; eligibleBase: boolean } {
  const guide = ORACLE_FPL_TABLE[year][region];
  const fpl = guide.base + (familySize - 1) * guide.step;
  const pos = Math.max(0, incomeCents);
  const fplPct = BigInt(pos) > BigInt(fpl) * 4n ? 401 : Number((BigInt(pos) * 100n) / BigInt(fpl));
  const bps = oracleApplicableBps(year, fplPct);
  const annual = bps !== null && pos > 0 ? oracleRational(pos, BigInt(bps), 10_000n, mode) : 0;
  const monthlyContrib = oracleRational(annual, 1n, 12n, mode);
  return { monthlyContrib, fplPct, eligibleBase: bps !== null && fplPct >= 100 };
}

interface OracleMonth {
  enrollmentPremiumsCents: number;
  slcspCents: number;
  aptcCents: number;
}

interface OraclePartVInput {
  year: TaxYear;
  region: OracleRegion;
  mode: RoundingMode;
  familySize: number;
  jointAgiCents: number;
  months: OracleMonth[];
  marriageMonth: number;
  taxpayerPreMagiCents: number;
  taxpayerPreFamilySize: number;
  spousePreMagiCents: number;
  spousePreFamilySize: number;
}

function oracleForm8962PartV(spec: OraclePartVInput) {
  const jointIncome = oracleRoundLine(spec.jointAgiCents, spec.mode);
  const joint = oracleMonthlyContrib(spec.year, spec.region, jointIncome, spec.familySize, spec.mode);
  const totalAptc = spec.months.reduce((acc, m) => acc + oracleRoundLine(m.aptcCents, spec.mode), 0);
  const cliffIneligible = spec.year === 2026 && joint.fplPct === 401;
  const standardEligible = !cliffIneligible && (joint.fplPct >= 100 || totalAptc > 0);

  const taxPre = oracleMonthlyContrib(
    spec.year,
    spec.region,
    oracleRoundLine(spec.taxpayerPreMagiCents, spec.mode),
    spec.taxpayerPreFamilySize,
    spec.mode,
  );
  const spousePre = oracleMonthlyContrib(
    spec.year,
    spec.region,
    oracleRoundLine(spec.spousePreMagiCents, spec.mode),
    spec.spousePreFamilySize,
    spec.mode,
  );

  const monthPtc = (enr: number, slcsp: number, contrib: number, eligible: boolean): number => {
    if (!eligible || slcsp <= 0) return 0;
    return Math.min(enr, Math.max(0, slcsp - contrib));
  };

  let standardTotalPtc = 0;
  let altTotalPtc = 0;
  for (let i = 0; i < spec.months.length; i++) {
    const m = spec.months[i];
    if (!m) continue;
    const enr = oracleRoundLine(m.enrollmentPremiumsCents, spec.mode);
    const slcsp = oracleRoundLine(m.slcspCents, spec.mode);
    const stdPtc = monthPtc(enr, slcsp, joint.monthlyContrib, standardEligible);
    standardTotalPtc += stdPtc;
    if (i + 1 < spec.marriageMonth) {
      const taxEnr = oracleRational(enr, 1n, 2n, spec.mode);
      const taxSlcsp = oracleRational(slcsp, 1n, 2n, spec.mode);
      const spouseEnr = enr - taxEnr;
      const spouseSlcsp = slcsp - taxSlcsp;
      altTotalPtc +=
        monthPtc(taxEnr, taxSlcsp, taxPre.monthlyContrib, taxPre.eligibleBase) +
        monthPtc(spouseEnr, spouseSlcsp, spousePre.monthlyContrib, spousePre.eligibleBase);
    } else {
      altTotalPtc += stdPtc;
    }
  }

  const hasStandardExcessAptc = standardTotalPtc < totalAptc;
  const partVUsed = hasStandardExcessAptc && altTotalPtc > standardTotalPtc;
  const effectiveTotalPtc = partVUsed ? Math.min(altTotalPtc, totalAptc) : standardTotalPtc;
  const netPtc = effectiveTotalPtc >= totalAptc ? effectiveTotalPtc - totalAptc : 0;
  const excessAptc = effectiveTotalPtc < totalAptc ? totalAptc - effectiveTotalPtc : 0;
  const cap = oracleRepaymentCapMfj(spec.year, joint.fplPct);
  const repayment = excessAptc > 0 ? (cap !== null ? Math.min(excessAptc, cap) : excessAptc) : 0;

  return { standardTotalPtc, altTotalPtc, partVUsed, effectiveTotalPtc, totalAptc, netPtc, excessAptc, cap, repayment };
}

describe("Form 8962 Part V excess APTC gating and zero Net PTC cap properties", () => {
  it("matches independent Form 8962 Part II and Part V worksheet oracle across 2022-2026", () => {
    let sawEliminatedToZero = 0;
    let sawPartialWithCap = 0;
    let sawPartialUncapped = 0;
    let sawStandardRefundableBlockedPartV = 0;
    let sawNotBeneficial = 0;

    runProperty({
      name: "form-8962-part-v-independent-oracle",
      runs: 400,
      baseSeed: 896250,
      generate: (rng) => {
        const year = rng.pick(TAX_YEARS);
        const region = rng.pick(ORACLE_REGIONS);
        const mode = rng.pick(ROUNDING_MODES);
        const regime = rng.int(0, 3);
        const marriageMonth = rng.int(2, 12);
        const familySize = rng.int(2, 4);
        const jointAgiCents = regime === 2 ? rng.cents(30_000, 55_000) : rng.cents(55_000, 120_000);
        const taxpayerPreMagiCents = regime === 3 ? rng.cents(70_000, 140_000) : rng.cents(16_000, 30_000);
        const spousePreMagiCents = regime === 3 ? rng.cents(70_000, 140_000) : rng.cents(16_000, 30_000);
        const monthlyEnr = rng.cents(700, 1_400);
        const monthlySlcsp = rng.cents(650, 1_300);
        const monthlyAptc =
          regime === 0
            ? rng.cents(350, 700)
            : regime === 1
              ? rng.cents(750, 1_300)
              : regime === 2
                ? rng.cents(0, 150)
                : rng.cents(500, 1_000);
        const months: OracleMonth[] = Array.from({ length: 12 }, () => ({
          enrollmentPremiumsCents: monthlyEnr,
          slcspCents: monthlySlcsp,
          aptcCents: monthlyAptc,
        }));
        return {
          year,
          region,
          mode,
          familySize,
          jointAgiCents,
          months,
          marriageMonth,
          taxpayerPreMagiCents,
          taxpayerPreFamilySize: 1,
          spousePreMagiCents,
          spousePreFamilySize: 1,
        };
      },
      check: (spec) => {
        const expected = oracleForm8962PartV(spec);
        const input = Form8962InputSchema.parse({
          familySize: spec.familySize,
          region: spec.region,
          months: spec.months,
          alternativeMarriageYear: {
            marriageMonth: spec.marriageMonth,
            taxpayerPreMarriageMagiCents: spec.taxpayerPreMagiCents,
            taxpayerPreMarriageFamilySize: spec.taxpayerPreFamilySize,
            spousePreMarriageMagiCents: spec.spousePreMagiCents,
            spousePreMarriageFamilySize: spec.spousePreFamilySize,
          },
        });
        const { result } = calculateForm8962(input, taxParamsFor(spec.year, "mfj"), spec.jointAgiCents, 0, makeLineMath(spec.mode));

        expect(result.alternativeMarriageYearPtcCents).toBe(expected.altTotalPtc);
        expect(result.alternativeMarriageYearUsed).toBe(expected.partVUsed);
        expect(result.totalPtcCents).toBe(expected.effectiveTotalPtc);
        expect(result.totalAptcCents).toBe(expected.totalAptc);
        expect(result.netPremiumTaxCreditCents).toBe(expected.netPtc);
        expect(result.excessAptcCents).toBe(expected.excessAptc);
        expect(result.repaymentCapCents).toBe(expected.cap);
        expect(result.excessAptcRepaymentCents).toBe(expected.repayment);

        if (result.alternativeMarriageYearUsed) {
          expect(result.netPremiumTaxCreditCents).toBe(0);
          expect(result.totalPtcCents).toBeLessThanOrEqual(result.totalAptcCents);
        }
        if (expected.standardTotalPtc >= expected.totalAptc) {
          expect(result.alternativeMarriageYearUsed).toBe(false);
          expect(result.netPremiumTaxCreditCents).toBe(expected.standardTotalPtc - expected.totalAptc);
        }

        if (expected.partVUsed && expected.altTotalPtc >= expected.totalAptc) {
          sawEliminatedToZero++;
        } else if (expected.partVUsed && expected.excessAptc > 0 && expected.cap !== null) {
          sawPartialWithCap++;
        } else if (expected.partVUsed && expected.excessAptc > 0 && expected.cap === null) {
          sawPartialUncapped++;
        } else if (expected.standardTotalPtc >= expected.totalAptc && expected.altTotalPtc > expected.standardTotalPtc) {
          sawStandardRefundableBlockedPartV++;
        } else if (expected.standardTotalPtc < expected.totalAptc && expected.altTotalPtc <= expected.standardTotalPtc) {
          sawNotBeneficial++;
        }
      },
    });

    expect(sawEliminatedToZero).toBeGreaterThan(0);
    expect(sawPartialWithCap).toBeGreaterThan(0);
    expect(sawPartialUncapped).toBeGreaterThan(0);
    expect(sawStandardRefundableBlockedPartV).toBeGreaterThan(0);
    expect(sawNotBeneficial).toBeGreaterThan(0);
  });

  it("never emits refundable Net PTC from Part V on filing-ready MFJ returns across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const input: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "mfj",
        state: "none",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_000_000 }],
        form8962: {
          familySize: 2,
          months: Array.from({ length: 12 }, () => ({ enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 40_000 })),
          alternativeMarriageYear: {
            marriageMonth: 7,
            taxpayerPreMarriageMagiCents: 2_000_000,
            taxpayerPreMarriageFamilySize: 1,
            spousePreMarriageMagiCents: 2_000_000,
            spousePreMarriageFamilySize: 1,
          },
        },
      };

      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(scopeFences(input, result).reasons.map((r) => r.code)).not.toContain("FORM_8962_PART_IV_V_UNSUPPORTED");
      expect(result.federal.form8962?.alternativeMarriageYearUsed).toBe(true);
      expect(result.federal.form8962?.totalPtcCents).toBe(480_000);
      expect(result.federal.form8962?.netPremiumTaxCreditCents).toBe(0);
      expect(result.federal.netPremiumTaxCreditCents).toBe(0);
      expect(result.federal.form8962?.excessAptcCents).toBe(0);
      expect(result.federal.form8962?.excessAptcRepaymentCents).toBe(0);
    }
  });
});
