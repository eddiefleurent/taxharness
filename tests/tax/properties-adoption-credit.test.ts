import { describe, expect, it } from "vitest";
import { form8839Triggered, mapForm8839Fields } from "../../src/export/federal/f8839-fields.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import {
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { AdoptionCreditInputSchema } from "../../src/tax/core/schemas-individual-breaks.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { type AdoptionCarryforwardBucket, calculateAdoptionCredit } from "../../src/tax/individual-credits.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const dollars = (amount: number): number => amount * 100;
const ADOPTION_MAX_DOLLARS: Record<TaxYear, number> = { 2022: 14_890, 2023: 15_950, 2024: 16_810, 2025: 17_280, 2026: 17_670 };
const ADOPTION_PHASEOUT_START_DOLLARS: Record<TaxYear, number> = {
  2022: 223_410,
  2023: 239_230,
  2024: 252_150,
  2025: 259_190,
  2026: 265_080,
};
const ADOPTION_REFUNDABLE_CAP_DOLLARS: Record<TaxYear, number> = { 2022: 0, 2023: 0, 2024: 0, 2025: 5_000, 2026: 5_120 };
const roundLine = (cents: number, mode: RoundingMode): number => (mode === "wholeDollar" ? Math.floor((cents + 50) / 100) * 100 : cents);
const phaseoutReduction = (tentative: number, magi: number, start: number, mode: RoundingMode): number => {
  if (magi <= start || tentative <= 0) return 0;
  const excess = magi - start;
  if (excess >= 4_000_000) return tentative;
  const den = mode === "wholeDollar" ? 400_000_000n : 4_000_000n;
  const q = (BigInt(tentative) * BigInt(excess) * 2n + den) / (den * 2n);
  return Number(mode === "wholeDollar" ? q * 100n : q);
};

function draft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  };
}

const run = (input: TaxReturnInputDraft): TaxCalculationResult => calculateReturn(input);
const warningCodes = (result: TaxCalculationResult): string[] => result.warnings.map((w) => w.code);
const adoptionOf = (result: TaxCalculationResult) => result.federal.individualBreaks?.adoptionCredit;

describe("adoption credit", () => {
  const child = (overrides: Record<string, unknown> = {}) => ({ id: "c1", qualifiedExpensesCents: dollars(40_000), ...overrides });

  it("splits refundable and nonrefundable portions: $5,000 in 2025, $5,120 in 2026, none before", () => {
    for (const year of TAX_YEARS) {
      const result = run(draft(year, "single", dollars(150_000), { adoptionCredit: { children: [child()] } }));
      const credit = result.federal.individualBreaks?.adoptionCredit;
      const max = dollars(ADOPTION_MAX_DOLLARS[year]);
      const refundable = dollars(ADOPTION_REFUNDABLE_CAP_DOLLARS[year]);
      expect(credit?.refundableCreditCents).toBe(refundable);
      expect(credit?.nonrefundableCreditCents).toBe(max - refundable);
      expect(credit?.carryforwardOutCents).toBe(0);
      const baseline = run(draft(year, "single", dollars(150_000)));
      expect(result.federal.refundOrOwedCents - baseline.federal.refundOrOwedCents).toBe(max);
      expect(result.federal.totalPaymentsCents - baseline.federal.totalPaymentsCents).toBe(refundable);
    }
  });

  it("caps the refundable portion per qualifying child and keeps it independent of tax liability", () => {
    const result = run(
      draft(2025, "single", 0, {
        adoptionCredit: { children: [child({ id: "a", qualifiedExpensesCents: dollars(3_000) }), child({ id: "b" })] },
      }),
    );
    const credit = result.federal.individualBreaks?.adoptionCredit;
    expect(credit?.children.map((c) => c.refundableCreditCents)).toEqual([dollars(3_000), dollars(5_000)]);
    expect(credit?.refundableCreditCents).toBe(dollars(8_000));
    expect(credit?.nonrefundableCreditCents).toBe(0);
    expect(credit?.carryforwardOutCents).toBe(dollars(12_280));
    expect(result.federal.refundOrOwedCents).toBe(dollars(8_000));
    expect(warningCodes(result)).toContain("ADOPTION_CREDIT_CARRYFORWARD");
  });

  it("enforces the per-child refundable cap of $5,000 (2025), $5,120 (2026), and $0 before 2025 on two-child MFJ returns", () => {
    const twoChildren = [
      child({ id: "c1", qualifiedExpensesCents: dollars(15_000) }),
      child({ id: "c2", qualifiedExpensesCents: dollars(15_000) }),
    ];
    for (const year of TAX_YEARS) {
      const perChildCap = dollars(ADOPTION_REFUNDABLE_CAP_DOLLARS[year]);
      const expectedChildren = 2 * Math.min(dollars(ADOPTION_MAX_DOLLARS[year]), dollars(15_000));
      const expectedCarryforward = expectedChildren - 2 * perChildCap;
      const result = run(draft(year, "mfj", 0, { adoptionCredit: { children: twoChildren } }));
      const credit = result.federal.individualBreaks?.adoptionCredit;
      expect(credit?.children.map((c) => c.refundableCreditCents)).toEqual([perChildCap, perChildCap]);
      expect(credit?.refundableCreditCents).toBe(2 * perChildCap);
      expect(credit?.nonrefundableCreditCents).toBe(0);
      expect(credit?.carryforwardOutCents).toBe(expectedCarryforward);
      expect(credit?.carryforwardsOut).toEqual([{ originYear: year, amountCents: expectedCarryforward, fromPriorJointReturn: true }]);
      expect(result.federal.refundOrOwedCents).toBe(2 * perChildCap);
    }
  });

  it("gives special needs adoptions the full maximum minus prior-year basis", () => {
    const result = run(
      draft(2026, "single", dollars(150_000), {
        adoptionCredit: {
          children: [child({ specialNeedsFinalized: true, qualifiedExpensesCents: 0, priorYearExpensesCents: dollars(5_000) })],
        },
      }),
    );
    expect(result.federal.individualBreaks?.adoptionCredit?.children[0]?.tentativeCreditCents).toBe(dollars(12_670));
  });

  it("phases out linearly over $40,000 of MAGI and is gone at the end", () => {
    for (const year of TAX_YEARS) {
      const start = ADOPTION_PHASEOUT_START_DOLLARS[year];
      const total = (magi: number): number => {
        const credit = run(draft(year, "single", dollars(magi), { adoptionCredit: { children: [child()] } })).federal.individualBreaks
          ?.adoptionCredit;
        return (credit?.refundableCreditCents ?? 0) + (credit?.nonrefundableCreditCents ?? 0) + (credit?.carryforwardOutCents ?? 0);
      };
      const max = dollars(ADOPTION_MAX_DOLLARS[year]);
      expect(total(start)).toBe(max);
      expect(total(start + 20_000)).toBe(max / 2);
      expect(total(start + 40_000)).toBe(0);
    }
  });

  it("is monotone non-increasing in MAGI and conserves the nonrefundable pool", () => {
    runProperty({
      name: "adoption monotone and conserved",
      runs: 120,
      baseSeed: 44_001,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "mfj", "hoh"] as const),
        mode: rng.pick(ROUNDING_MODES),
        wages: rng.cents(0, 330_000),
        extra: rng.cents(0, 60_000),
        expenses: rng.cents(500, 30_000),
        carryforward: rng.cents(0, 4_000),
      }),
      check: ({ year, status, mode, wages, extra, expenses, carryforward }) => {
        const at = (w: number) =>
          run(
            draft(year, status, w, {
              roundingMode: mode,
              adoptionCredit: {
                children: [child({ qualifiedExpensesCents: expenses })],
                carryforwards: [{ originYear: year - 1, amountCents: carryforward }],
              },
            }),
          ).federal.individualBreaks?.adoptionCredit;
        const low = at(wages);
        const high = at(wages + extra);
        const newCredit = (c: typeof low) => c?.children[0]?.creditAfterPhaseoutCents ?? -1;
        expect(newCredit(high)).toBeLessThanOrEqual(newCredit(low));
        expect(newCredit(high)).toBeGreaterThanOrEqual(0);
        for (const c of [low, high]) {
          expect(c?.nonrefundableAvailableCents).toBe(
            (c?.nonrefundableCreditCents ?? 0) + (c?.carryforwardOutCents ?? 0) + (c?.lapsedCarryforwardCents ?? 0),
          );
          expect(c?.refundableCreditCents).toBeLessThanOrEqual(dollars(ADOPTION_REFUNDABLE_CAP_DOLLARS[year]));
          expect(c?.nonrefundableCreditCents).toBeGreaterThanOrEqual(0);
        }
      },
    });
  });

  it("computes no current-year credit for married filing separately and preserves non-joint carryforwards", () => {
    const result = run(
      draft(2026, "mfs", dollars(150_000), {
        adoptionCredit: { children: [child()], carryforwards: [{ originYear: 2025, amountCents: dollars(1_000) }] },
      }),
    );
    const credit = result.federal.individualBreaks?.adoptionCredit;
    expect(credit?.refundableCreditCents).toBe(0);
    expect(credit?.nonrefundableCreditCents).toBe(0);
    expect(credit?.carryforwardsOut).toEqual([{ originYear: 2025, amountCents: dollars(1_000), fromPriorJointReturn: false }]);
    expect(warningCodes(result)).toContain("ADOPTION_CREDIT_MFS_NOT_COMPUTED");
  });

  it("matches an independent IRS Form 8839 Part II worksheet oracle across 1 to 4 children, 2022-2026, and both rounding modes", () => {
    runProperty({
      name: "form 8839 part II independent worksheet oracle",
      runs: 180,
      baseSeed: 48_001,
      generate: (rng) => {
        const year = rng.pick(TAX_YEARS);
        const mode = rng.pick(ROUNDING_MODES);
        const status = rng.pick(["single", "mfj", "hoh"] as const);
        const count = rng.int(1, 4);
        const magiCents = rng.cents(0, 320_000);
        const taxLimitCents = rng.bool(0.25) ? 0 : rng.cents(0, 40_000);
        const carryforwardCents = rng.bool(0.4) ? rng.cents(0, 8_000) : 0;
        const children = Array.from({ length: count }, (_, idx) => ({
          id: `oracle-${idx + 1}`,
          specialNeedsFinalized: rng.bool(0.2),
          qualifiedExpensesCents: rng.cents(0, 25_000),
          priorYearExpensesCents: rng.bool(0.3) ? rng.cents(0, 6_000) : 0,
          ...(rng.bool(0.25) ? { maxCreditShareCents: rng.cents(1_000, 20_000) } : {}),
        }));
        return { year, mode, status, magiCents, taxLimitCents, carryforwardCents, children };
      },
      check: ({ year, mode, status, magiCents, taxLimitCents, carryforwardCents, children }) => {
        const math = makeLineMath(mode);
        const linedMagi = roundLine(magiCents, mode);
        const linedLimit = roundLine(taxLimitCents, mode);
        const credit = calculateAdoptionCredit(
          AdoptionCreditInputSchema.parse({
            children,
            carryforwards: carryforwardCents > 0 ? [{ originYear: year - 1, amountCents: carryforwardCents }] : [],
          }),
          taxParamsFor(year, status),
          linedMagi,
          linedLimit,
          math,
        )!;
        const yearMax = dollars(ADOPTION_MAX_DOLLARS[year]);
        const phaseStart = dollars(ADOPTION_PHASEOUT_START_DOLLARS[year]);
        const perChildCap = dollars(ADOPTION_REFUNDABLE_CAP_DOLLARS[year]);

        let line12 = 0;
        let line13 = 0;
        for (const c of children) {
          const line2 = c.maxCreditShareCents === undefined ? yearMax : Math.min(roundLine(c.maxCreditShareCents, mode), yearMax);
          const line4 = Math.max(0, line2 - roundLine(c.priorYearExpensesCents, mode));
          const line6 = c.specialNeedsFinalized ? line4 : Math.min(line4, roundLine(c.qualifiedExpensesCents, mode));
          const line10 = phaseoutReduction(line6, linedMagi, phaseStart, mode);
          const childCredit = line6 - line10;
          line12 += childCredit;
          line13 += Math.min(childCredit, perChildCap);
        }
        const line15 = roundLine(carryforwardCents, mode);
        const line16 = line12 - line13 + line15;
        const line18 = Math.min(line16, linedLimit);

        expect(credit.refundableCreditCents).toBe(line13);
        expect(credit.refundableCreditCents).toBeLessThanOrEqual(perChildCap * children.length);
        expect(credit.children.reduce((acc, c) => acc + c.refundableCreditCents, 0)).toBe(line13);
        expect(credit.children.reduce((acc, c) => acc + c.nonrefundableCreditCents, 0)).toBe(line12 - line13);
        expect(credit.nonrefundableAvailableCents).toBe(line16);
        expect(credit.nonrefundableCreditCents).toBe(line18);
        expect(credit.carryforwardOutCents).toBe(line16 - line18);
        if (mode === "wholeDollar") {
          expect(credit.refundableCreditCents % 100).toBe(0);
          expect(credit.children.every((c) => c.refundableCreditCents % 100 === 0 && c.nonrefundableCreditCents % 100 === 0)).toBe(true);
        }
      },
    });
  });

  it("flags 2025 carryforwards for refundable-portion review without changing the split", () => {
    const result = run(
      draft(2025, "single", dollars(150_000), {
        adoptionCredit: { children: [], carryforwards: [{ originYear: 2022, amountCents: dollars(2_000) }] },
      }),
    );
    expect(result.federal.individualBreaks?.adoptionCredit?.refundableCreditCents).toBe(0);
    expect(warningCodes(result)).toContain("ADOPTION_CARRYFORWARD_2025_REFUNDABLE_REVIEW");
  });

  it("applies IRC 23(f)(1) MFS living-apart exception across 2022-2026, both rounding modes, multi-child caps, carryforwards, and Form 8839 export", () => {
    runProperty({
      name: "form 8839 MFS living-apart independent oracle",
      runs: 140,
      baseSeed: 48_501,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        mode: rng.pick(ROUNDING_MODES),
        apart: rng.bool(),
        wages: rng.bool(0.2) ? 0 : rng.cents(20_000, 320_000),
        nonJointCf: rng.bool(0.6) ? rng.cents(100, 4_000) : 0,
        jointCf: rng.bool(0.5) ? rng.cents(100, 4_000) : 0,
        children: Array.from({ length: rng.int(1, 3) }, (_, i) => ({
          id: `mfs-${i + 1}`,
          specialNeedsFinalized: rng.bool(0.25),
          qualifiedExpensesCents: rng.cents(0, 25_000),
          priorYearExpensesCents: rng.bool(0.3) ? rng.cents(0, 5_000) : 0,
        })),
        nonMfsStatus: rng.pick(["single", "mfj", "hoh"] as const),
      }),
      check: ({ year, mode, apart, wages, nonJointCf, jointCf, children, nonMfsStatus }) => {
        const cfs = [
          ...(nonJointCf > 0 ? [{ originYear: year - 2, amountCents: nonJointCf, fromPriorJointReturn: false }] : []),
          ...(jointCf > 0 ? [{ originYear: year - 1, amountCents: jointCf, fromPriorJointReturn: true }] : []),
        ];
        const buildDraft = (status: FilingStatus, flag: boolean) =>
          draft(year, status, wages, {
            roundingMode: mode,
            adoptionCredit: { children, carryforwards: cfs, mfsLivedApartException: flag },
          });
        const mfsDraft = buildDraft("mfs", apart);
        const result = run(mfsDraft);
        const credit = adoptionOf(result)!;
        let [expRef, expCurNonref] = [0, 0];
        if (apart) {
          for (const c of children) {
            const room = Math.max(0, dollars(ADOPTION_MAX_DOLLARS[year]) - roundLine(c.priorYearExpensesCents, mode));
            const tent = c.specialNeedsFinalized ? room : Math.min(room, roundLine(c.qualifiedExpensesCents, mode));
            const after = tent - phaseoutReduction(tent, credit.magiCents, dollars(ADOPTION_PHASEOUT_START_DOLLARS[year]), mode);
            const ref = Math.min(after, dollars(ADOPTION_REFUNDABLE_CAP_DOLLARS[year]));
            expRef += ref;
            expCurNonref += after - ref;
          }
        }
        const expEligCf = roundLine(jointCf, mode) + (apart ? roundLine(nonJointCf, mode) : 0);
        const expAvail = expEligCf + expCurNonref;
        expect([credit.refundableCreditCents, credit.eligibleCarryforwardCents]).toEqual([expRef, expEligCf]);
        expect([credit.nonrefundableAvailableCents, credit.nonrefundableCreditCents]).toEqual([
          expAvail,
          Math.min(expAvail, credit.taxLimitCents),
        ]);
        expect(credit.carryforwardsOut.filter((b) => b.originYear === year).every((b) => !b.fromPriorJointReturn)).toBe(true);
        const attempted = children.some((c) => c.specialNeedsFinalized || roundLine(c.qualifiedExpensesCents, mode) > 0);
        expect(warningCodes(result).includes("ADOPTION_CREDIT_MFS_NOT_COMPUTED")).toBe(!apart && attempted);
        const parsedMfs = TaxReturnInputSchema.parse(mfsDraft);
        if (apart && form8839Triggered(parsedMfs, result)) {
          const f8839 = mapForm8839Fields(parsedMfs, result);
          expect([f8839.divergence, Object.keys(f8839.text).length > 0]).toEqual([undefined, true]);
        }
        expect(adoptionOf(run(buildDraft(nonMfsStatus, true)))).toEqual(adoptionOf(run(buildDraft(nonMfsStatus, false))));
      },
    });
  });
});

describe("adoption credit carryforwards (IRC 23(c), Form 8839 worksheet)", () => {
  const child = { id: "c1", qualifiedExpensesCents: dollars(40_000) };

  it("expires buckets older than five years and drops the year-five remainder at year end", () => {
    runProperty({
      name: "adoption carryforward five-year window",
      runs: 150,
      baseSeed: 46_001,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        status: rng.pick(["single", "mfj", "hoh"] as const),
        age: rng.int(-1, 9),
        amount: rng.cents(100, 4_000),
        rich: rng.bool(),
      }),
      check: ({ year, status, age, amount, rich }) => {
        const result = run(
          draft(year, status, rich ? dollars(200_000) : 0, {
            adoptionCredit: { carryforwards: [{ originYear: year - age, amountCents: amount }] },
          }),
        );
        const credit = adoptionOf(result);
        const usable = age >= 1 && age <= 5;
        expect(credit?.nonrefundableCreditCents).toBe(usable && rich ? amount : 0);
        expect(credit?.expiredCarryforwardCents).toBe(age > 5 ? amount : 0);
        expect(credit?.invalidCarryforwardCents).toBe(age <= 0 ? amount : 0);
        expect(credit?.carryforwardOutCents).toBe(usable && !rich && age <= 4 ? amount : 0);
        expect(credit?.lapsedCarryforwardCents).toBe(usable && !rich && age === 5 ? amount : 0);
        const codes = warningCodes(result);
        expect(codes.includes("ADOPTION_CARRYFORWARD_EXPIRED")).toBe(age > 5 || (usable && !rich && age === 5));
        expect(codes.includes("ADOPTION_CARRYFORWARD_INVALID_ORIGIN_YEAR")).toBe(age <= 0);
      },
    });
  });

  it("consumes the oldest origin year first and uses carryforwards before current-year credit", () => {
    runProperty({
      name: "adoption carryforward FIFO",
      runs: 150,
      baseSeed: 46_201,
      generate: (rng) => {
        const year = rng.pick(TAX_YEARS);
        const origins = rng.shuffle([1, 2, 3, 4]).slice(0, rng.int(2, 4));
        return {
          year,
          wages: rng.cents(0, 90_000),
          withChild: rng.bool(),
          buckets: origins.map((age) => ({ originYear: year - age, amountCents: rng.cents(100, 3_000) })),
        };
      },
      check: ({ year, wages, withChild, buckets }) => {
        const credit = adoptionOf(
          run(draft(year, "single", wages, { adoptionCredit: { children: withChild ? [child] : [], carryforwards: buckets } })),
        );
        const left = (originYear: number): number => credit?.carryforwardsOut.find((b) => b.originYear === originYear)?.amountCents ?? 0;
        const oldestFirst = [...buckets].sort((a, b) => a.originYear - b.originYear);
        let untouchedFromHere = false;
        for (const b of oldestFirst) {
          const used = b.amountCents - left(b.originYear);
          expect(used).toBeGreaterThanOrEqual(0);
          if (untouchedFromHere) expect(used).toBe(0);
          if (used < b.amountCents) untouchedFromHere = true;
        }
        const total = buckets.reduce((sum, b) => sum + b.amountCents, 0);
        const usedFromOld = oldestFirst.reduce((sum, b) => sum + b.amountCents - left(b.originYear), 0);
        expect(usedFromOld).toBe(Math.min(total, credit?.taxLimitCents ?? 0));
        if (untouchedFromHere) expect(credit?.nonrefundableCreditCents).toBe(usedFromOld);
        const currentPool = (credit?.nonrefundableAvailableCents ?? 0) - total;
        expect(left(year)).toBe(currentPool - ((credit?.nonrefundableCreditCents ?? 0) - usedFromOld));
      },
    });
  });

  it("lets MFS apply prior-joint carryforwards while current-year MFS expenses stay at zero", () => {
    runProperty({
      name: "adoption MFS prior-joint carryforward",
      runs: 120,
      baseSeed: 46_401,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        wages: rng.cents(0, 120_000),
        expenses: rng.cents(0, 30_000),
        buckets: [1, 2, 3]
          .filter(() => rng.bool(0.7))
          .map((age) => ({ age, amountCents: rng.cents(100, 3_000), fromPriorJointReturn: rng.bool() })),
      }),
      check: ({ year, wages, expenses, buckets }) => {
        const result = run(
          draft(year, "mfs", wages, {
            adoptionCredit: {
              children: expenses > 0 ? [{ id: "c1", qualifiedExpensesCents: expenses }] : [],
              carryforwards: buckets.map((b) => ({
                originYear: year - b.age,
                amountCents: b.amountCents,
                fromPriorJointReturn: b.fromPriorJointReturn,
              })),
            },
          }),
        );
        const credit = adoptionOf(result);
        const joint = buckets.filter((b) => b.fromPriorJointReturn).reduce((sum, b) => sum + b.amountCents, 0);
        expect(credit?.children).toEqual([]);
        expect(credit?.refundableCreditCents).toBe(0);
        expect(credit?.nonrefundableCreditCents).toBe(Math.min(joint, credit?.taxLimitCents ?? 0));
        expect(credit?.carryforwardsOut.filter((b) => b.originYear === year)).toEqual([]);
        const heldBack = (credit?.carryforwardsOut ?? []).filter((b) => !b.fromPriorJointReturn);
        expect(heldBack.reduce((sum, b) => sum + b.amountCents, 0)).toBe(
          buckets.filter((b) => !b.fromPriorJointReturn).reduce((sum, b) => sum + b.amountCents, 0),
        );
        expect(warningCodes(result).includes("ADOPTION_CREDIT_MFS_NOT_COMPUTED")).toBe(expenses > 0);
      },
    });
  });

  it("lapses a fifth-year non-joint carryforward held back on MFS instead of dropping it silently", () => {
    const year: TaxYear = 2026;
    const amountCents = dollars(2_000);
    const result = run(
      draft(year, "mfs", dollars(150_000), {
        adoptionCredit: { carryforwards: [{ originYear: year - 5, amountCents, fromPriorJointReturn: false }] },
      }),
    );
    const credit = adoptionOf(result);
    expect(credit?.nonrefundableCreditCents).toBe(0);
    expect(credit?.carryforwardsOut).toEqual([]);
    expect(credit?.lapsedCarryforwardCents).toBe(amountCents);
    expect(warningCodes(result)).toContain("ADOPTION_CARRYFORWARD_EXPIRED");
  });

  it("carries an unused joint-return credit into a later separate return", () => {
    for (const year of [2022, 2023, 2024, 2025] as const) {
      const jointYear = adoptionOf(run(draft(year, "mfj", 0, { adoptionCredit: { children: [child] } })));
      const carried = jointYear?.carryforwardsOut ?? [];
      expect(carried).toEqual([
        {
          originYear: year,
          amountCents: dollars(ADOPTION_MAX_DOLLARS[year] - ADOPTION_REFUNDABLE_CAP_DOLLARS[year]),
          fromPriorJointReturn: true,
        },
      ]);
      const next = adoptionOf(run(draft((year + 1) as TaxYear, "mfs", dollars(200_000), { adoptionCredit: { carryforwards: carried } })));
      expect(next?.nonrefundableCreditCents).toBe(carried[0]?.amountCents);
      expect(next?.carryforwardOutCents).toBe(0);
    }
  });
});

describe("adoption credit multi-year state machine (IRC 23(c), five-year carryforward)", () => {
  const STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
  const CHAIN_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
  const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

  interface ChainYear {
    year: TaxYear;
    status: FilingStatus;
    magiCents: number;
    taxLimitCents: number;
    children: {
      id: string;
      specialNeedsFinalized: boolean;
      qualifiedExpensesCents: number;
      priorYearExpensesCents: number;
      maxCreditShareCents?: number;
    }[];
  }

  const FIXED_PATHS: readonly (readonly FilingStatus[])[] = [
    ["mfj", "mfs", "mfj", "mfs", "mfj"],
    ["single", "single", "single", "single", "single"],
    ["mfj", "mfj", "mfs", "mfs", "single"],
  ];

  it("keeps strict FIFO order, five-year expiry and cumulative conservation across chained returns", () => {
    runProperty({
      name: "adoption five-year carryforward chain",
      runs: 220,
      baseSeed: 47_001,
      generate: (rng) => {
        const mode: RoundingMode = rng.pick(ROUNDING_MODES);
        const fixed = rng.bool(0.4) ? rng.pick(FIXED_PATHS) : undefined;
        let status: FilingStatus = rng.pick(STATUSES);
        const years: ChainYear[] = CHAIN_YEARS.map((year, i) => {
          status = fixed ? fixed[i]! : rng.bool(0.5) ? status : rng.pick(STATUSES);
          const fullLimit = rng.bool(0.3);
          return {
            year,
            status,
            magiCents: rng.cents(0, 300_000),
            taxLimitCents: rng.bool(0.25) ? 0 : fullLimit ? dollars(5_000_000) : rng.cents(0, 6_000),
            children: Array.from({ length: rng.int(0, 2) }, (_, c) => ({
              id: `c${year}-${c}`,
              specialNeedsFinalized: rng.bool(0.2),
              qualifiedExpensesCents: rng.cents(0, 40_000),
              priorYearExpensesCents: rng.bool(0.2) ? rng.cents(0, 5_000) : 0,
              ...(rng.bool(0.3) ? { maxCreditShareCents: rng.cents(0, 9_000) } : {}),
            })),
          };
        });
        const seed: AdoptionCarryforwardBucket[] = [1, 2, 3, 4, 5]
          .filter(() => rng.bool(0.4))
          .map((age) => ({ originYear: CHAIN_YEARS[0]! - age, amountCents: rng.cents(50, 3_000), fromPriorJointReturn: rng.bool() }));
        return { mode, years, seed };
      },
      check: ({ mode, years, seed }) => {
        const math = makeLineMath(mode);
        let carried = seed.map((b) => ({ ...b, amountCents: math.line(b.amountCents) }));
        const initialCents = sum(carried.map((b) => b.amountCents));
        let currentTotalCents = 0;
        let usedTotalCents = 0;
        let lapsedTotalCents = 0;

        for (const rawStep of years) {
          const step = { ...rawStep, taxLimitCents: math.line(rawStep.taxLimitCents) };
          const credit = calculateAdoptionCredit(
            AdoptionCreditInputSchema.parse({ children: step.children, carryforwards: carried }),
            taxParamsFor(step.year, step.status),
            math.line(step.magiCents),
            step.taxLimitCents,
            math,
          )!;
          const currentCents = sum(credit.children.map((c) => c.nonrefundableCreditCents));
          const needsJoint = step.status === "mfs";
          const live = carried.filter((b) => b.amountCents > 0).sort((a, b) => a.originYear - b.originYear);
          const eligible = live.filter((b) => !needsJoint || b.fromPriorJointReturn);
          const leftOf = (b: AdoptionCarryforwardBucket): number =>
            credit.carryforwardsOut.find((o) => o.originYear === b.originYear)?.amountCents ?? 0;

          expect(credit.carryforwardsOut.every((b) => step.year - b.originYear < 5 && b.amountCents > 0)).toBe(true);
          expect(credit.carryforwardInCents).toBe(sum(live.map((b) => b.amountCents)));
          expect(credit.carryforwardInCents + currentCents).toBe(
            credit.nonrefundableCreditCents + credit.carryforwardOutCents + credit.lapsedCarryforwardCents,
          );

          const eligibleTotal = sum(eligible.map((b) => b.amountCents));
          expect(credit.nonrefundableCreditCents).toBe(Math.min(step.taxLimitCents, eligibleTotal + currentCents));
          let untouchedFromHere = false;
          for (const b of eligible.filter((x) => step.year - x.originYear < 5)) {
            const used = b.amountCents - leftOf(b);
            expect(used).toBeGreaterThanOrEqual(0);
            if (untouchedFromHere) expect(used).toBe(0);
            if (used < b.amountCents) untouchedFromHere = true;
          }
          for (const b of live.filter((x) => needsJoint && !x.fromPriorJointReturn && step.year - x.originYear < 5)) {
            expect(leftOf(b)).toBe(b.amountCents);
          }
          if (step.taxLimitCents === 0) {
            expect(credit.lapsedCarryforwardCents).toBe(sum(live.filter((b) => step.year - b.originYear === 5).map((b) => b.amountCents)));
          }
          const currentUsedCents = credit.nonrefundableCreditCents - Math.min(step.taxLimitCents, eligibleTotal);
          const youngestOut = credit.carryforwardsOut.find((b) => b.originYear === step.year);
          expect(youngestOut?.amountCents ?? 0).toBe(currentCents - currentUsedCents);
          if (youngestOut) expect(youngestOut.fromPriorJointReturn).toBe(step.status === "mfj");
          if (mode === "wholeDollar") {
            expect(credit.carryforwardsOut.every((b) => b.amountCents % 100 === 0)).toBe(true);
          }

          currentTotalCents += currentCents;
          usedTotalCents += credit.nonrefundableCreditCents;
          lapsedTotalCents += credit.lapsedCarryforwardCents;
          carried = credit.carryforwardsOut;
        }
        expect(initialCents + currentTotalCents).toBe(usedTotalCents + lapsedTotalCents + sum(carried.map((b) => b.amountCents)));
      },
    });
  });
});
