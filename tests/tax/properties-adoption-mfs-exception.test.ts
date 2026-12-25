import { describe, expect, it } from "vitest";
import { form8839Triggered, mapForm8839Fields } from "../../src/export/federal/f8839-fields.js";
import { mapForm88392026Fields } from "../../src/export/federal/f8839-fields-2026.js";
import { rollForward } from "../../src/tax/carryover-ledger.js";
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

describe("Form 8839 MFS living-apart exception (IRC 23(f)(1))", () => {
  it("matches independent worksheet oracle across 2022-2026, both rounding modes, Single/HOH parity, carryforwards, and Form 8839 export", () => {
    runProperty({
      name: "form 8839 MFS living-apart independent oracle",
      runs: 160,
      baseSeed: 48_501,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        mode: rng.pick(ROUNDING_MODES),
        apart: rng.bool(),
        wages: rng.bool(0.2) ? 0 : rng.cents(20_000, 320_000),
        nonJointCf: rng.bool(0.6) ? rng.cents(100, 4_000) : 0,
        jointCf: rng.bool(0.5) ? rng.cents(100, 4_000) : 0,
        children: Array.from({ length: rng.int(0, 3) }, (_, i) => ({
          id: `mfs-${i + 1}`,
          specialNeedsFinalized: rng.bool(0.25),
          qualifiedExpensesCents: rng.cents(0, 25_000),
          priorYearExpensesCents: rng.bool(0.3) ? rng.cents(0, 5_000) : 0,
          ...(rng.bool(0.2) ? { maxCreditShareCents: rng.cents(2_000, 18_000) } : {}),
        })),
        parityStatus: rng.pick(["single", "hoh"] as const),
        nonMfsStatus: rng.pick(["single", "mfj", "hoh"] as const),
      }),
      check: ({ year, mode, apart, wages, nonJointCf, jointCf, children, parityStatus, nonMfsStatus }) => {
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
            const yrMax = dollars(ADOPTION_MAX_DOLLARS[year]);
            const cap = c.maxCreditShareCents === undefined ? yrMax : Math.min(roundLine(c.maxCreditShareCents, mode), yrMax);
            const room = Math.max(0, cap - roundLine(c.priorYearExpensesCents, mode));
            const tent = c.specialNeedsFinalized ? room : Math.min(room, roundLine(c.qualifiedExpensesCents, mode));
            const after = tent - phaseoutReduction(tent, credit.magiCents, dollars(ADOPTION_PHASEOUT_START_DOLLARS[year]), mode);
            const ref = Math.min(after, dollars(ADOPTION_REFUNDABLE_CAP_DOLLARS[year]));
            expRef += ref;
            expCurNonref += after - ref;
          }
          const parity = calculateAdoptionCredit(
            AdoptionCreditInputSchema.parse({ children, carryforwards: cfs, mfsLivedApartException: false }),
            taxParamsFor(year, parityStatus),
            credit.magiCents,
            credit.taxLimitCents,
            makeLineMath(mode),
          )!;
          expect(credit).toEqual(parity);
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
        const excludedNonJointCf = !apart && roundLine(nonJointCf, mode) > 0;
        expect(warningCodes(result).includes("ADOPTION_CREDIT_MFS_NOT_COMPUTED")).toBe((!apart && attempted) || excludedNonJointCf);
        const parsedMfs = TaxReturnInputSchema.parse(mfsDraft);
        if (apart && form8839Triggered(parsedMfs, result)) {
          const f8839 = year === 2026 ? mapForm88392026Fields(parsedMfs, result) : mapForm8839Fields(parsedMfs, result);
          expect([f8839.divergence, Object.keys(f8839.text).length > 0]).toEqual([undefined, true]);
        }
        expect(adoptionOf(run(buildDraft(nonMfsStatus, true)))).toEqual(adoptionOf(run(buildDraft(nonMfsStatus, false))));
      },
    });
  });

  it("tags MFS living-apart carryforwards as non-joint so later ordinary MFS holds them back while living-apart MFS consumes them", () => {
    const sum = (values: readonly number[]): number => values.reduce((a, b) => a + b, 0);
    runProperty({
      name: "form 8839 MFS living-apart multi-year carryforward chain",
      runs: 120,
      baseSeed: 48_701,
      generate: (rng) => ({
        mode: rng.pick(ROUNDING_MODES),
        expenses2024: rng.cents(6_000, 22_000),
        taxLimit2024: rng.bool(0.4) ? 0 : rng.cents(500, 4_000),
        taxLimit2025: rng.cents(1_000, 20_000),
        taxLimit2026: rng.cents(1_000, 20_000),
        apart2025: rng.bool(),
        apart2026: rng.bool(),
      }),
      check: ({ mode, expenses2024, taxLimit2024, taxLimit2025, taxLimit2026, apart2025, apart2026 }) => {
        const math = makeLineMath(mode);
        const y2024 = calculateAdoptionCredit(
          AdoptionCreditInputSchema.parse({
            children: [{ id: "c1", qualifiedExpensesCents: expenses2024 }],
            carryforwards: [],
            mfsLivedApartException: true,
          }),
          taxParamsFor(2024, "mfs"),
          dollars(100_000),
          math.line(taxLimit2024),
          math,
        )!;
        const cf2024: AdoptionCarryforwardBucket[] = y2024.carryforwardsOut;
        expect(cf2024.every((b) => b.originYear === 2024 && b.fromPriorJointReturn === false)).toBe(true);
        const pool2024 = sum(cf2024.map((b) => b.amountCents));

        const y2025 = calculateAdoptionCredit(
          AdoptionCreditInputSchema.parse({ children: [], carryforwards: cf2024, mfsLivedApartException: apart2025 }),
          taxParamsFor(2025, "mfs"),
          dollars(100_000),
          math.line(taxLimit2025),
          math,
        )!;
        expect(y2025.eligibleCarryforwardCents).toBe(apart2025 ? pool2024 : 0);
        expect(y2025.nonrefundableCreditCents).toBe(apart2025 ? Math.min(pool2024, math.line(taxLimit2025)) : 0);

        const y2026 = calculateAdoptionCredit(
          AdoptionCreditInputSchema.parse({ children: [], carryforwards: y2025.carryforwardsOut, mfsLivedApartException: apart2026 }),
          taxParamsFor(2026, "mfs"),
          dollars(100_000),
          math.line(taxLimit2026),
          math,
        )!;
        const pool2025 = sum(y2025.carryforwardsOut.map((b) => b.amountCents));
        expect(y2026.eligibleCarryforwardCents).toBe(apart2026 ? pool2025 : 0);
        expect(y2026.nonrefundableCreditCents).toBe(apart2026 ? Math.min(pool2025, math.line(taxLimit2026)) : 0);
        expect(y2024.nonrefundableAvailableCents).toBe(
          y2024.nonrefundableCreditCents + y2025.nonrefundableCreditCents + y2026.nonrefundableCreditCents + y2026.carryforwardOutCents,
        );
      },
    });
  });

  it("warns when a rolled-over non-joint MFS carryforward is excluded in the next year until mfsLivedApartException is set", () => {
    const y2024Input = TaxReturnInputSchema.parse(
      draft(2024, "mfs", 0, {
        adoptionCredit: {
          children: [{ id: "c1", qualifiedExpensesCents: dollars(10_000) }],
          carryforwards: [],
          mfsLivedApartException: true,
        },
      }),
    );
    const y2024Result = run(y2024Input);
    const rolled = rollForward(y2024Result, y2024Input);
    expect(rolled.adoptionCredit?.children).toEqual([]);
    expect(rolled.adoptionCredit?.mfsLivedApartException).toBeUndefined();
    expect(rolled.adoptionCredit?.carryforwards).toEqual([{ originYear: 2024, amountCents: dollars(10_000), fromPriorJointReturn: false }]);

    const y2025Blocked = run({
      ...rolled,
      w2s: [{ id: "w2-2025", owner: "primary", employer: "Acme Corp", box1WagesCents: dollars(120_000), box2FedWithheldCents: 0 }],
    });
    expect(adoptionOf(y2025Blocked)?.nonrefundableCreditCents).toBe(0);
    expect(adoptionOf(y2025Blocked)?.eligibleCarryforwardCents).toBe(0);
    expect(warningCodes(y2025Blocked)).toContain("ADOPTION_CREDIT_MFS_NOT_COMPUTED");

    const y2025Allowed = run({
      ...rolled,
      w2s: [{ id: "w2-2025", owner: "primary", employer: "Acme Corp", box1WagesCents: dollars(120_000), box2FedWithheldCents: 0 }],
      adoptionCredit: { ...rolled.adoptionCredit, mfsLivedApartException: true },
    });
    expect(adoptionOf(y2025Allowed)?.nonrefundableCreditCents).toBe(dollars(10_000));
    expect(warningCodes(y2025Allowed)).not.toContain("ADOPTION_CREDIT_MFS_NOT_COMPUTED");
  });

  it("defaults mfsLivedApartException to false and keeps strict unknown-key rejection", () => {
    expect(AdoptionCreditInputSchema.parse({}).mfsLivedApartException).toBe(false);
    expect(AdoptionCreditInputSchema.parse({ mfsLivedApartException: true }).mfsLivedApartException).toBe(true);
    expect(AdoptionCreditInputSchema.safeParse({ mfsLivedApartException: true, extraFlag: true }).success).toBe(false);
  });
});
