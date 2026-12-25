import { describe, expect, it } from "vitest";
import { calculateForm8863 } from "../../src/tax/core/form-8863.js";
import { calculateStudentLoanInterest } from "../../src/tax/core/individual-adjustments.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import {
  linearPhaseoutCents,
  type RatioPhaseoutBasis,
  ratioPhaseoutCents,
  steppedPhaseoutCents,
  type TaperRounding,
  type TaperStepMode,
  taperRoundingFor,
} from "../../src/tax/core/tapers.js";
import { calculateAdoptionCredit } from "../../src/tax/individual-credits.js";
import { calculateObbbDeductions } from "../../src/tax/obbb-deductions.js";
import { calculateScheduleA } from "../../src/tax/schedule-a.js";
import { azDependentTaxCreditCents } from "../../src/tax/states/jurisdictions/az.js";
import { decliningExemptionCents, phaseOutAmountCents } from "../../src/tax/states/northeast-helpers.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const ROUNDINGS: readonly TaperRounding[] = ["halfUp", "floor", "ceil", "wholeDollar"];
const STEP_MODES: readonly TaperStepMode[] = ["ceil", "floor"];
const RATIO_BASES: readonly RatioPhaseoutBasis[] = ["reduction", "remaining"];

function genSpan(rng: SeededRng): { floorCents: number; maxCents: number } {
  const floorCents = rng.int(-50_000, 500_000);
  const span = rng.bool(0.1) ? 0 : rng.int(1, 5_000_000);
  return { floorCents, maxCents: floorCents + span };
}

describe("taper combinators: generalized algebraic & boundary properties", () => {
  it("linearPhaseoutCents satisfies bounds, antitonicity, boundaries, shift-invariance, and rounding order", () => {
    runProperty({
      name: "linearPhaseoutCents laws",
      runs: 400,
      baseSeed: 2026_0101,
      generate: (rng) => {
        const { floorCents, maxCents } = genSpan(rng);
        const startCents = rng.int(-1_000_000, 50_000_000);
        const inc1 = startCents + rng.int(-500_000, 20_000_000);
        const inc2 = inc1 + rng.int(0, 20_000_000);
        const rateNum = BigInt(rng.bool(0.08) ? 0 : rng.int(1, 250_000));
        const rateDen = BigInt(rng.pick([1, 2, 3, 4, 10, 50, 100, 10_000, 1_000_000]));
        const rounding = rng.pick(ROUNDINGS);
        const shift = rng.int(-1_000_000, 1_000_000);
        return { floorCents, maxCents, startCents, inc1, inc2, rateNum, rateDen, rounding, shift };
      },
      check: ({ floorCents, maxCents, startCents, inc1, inc2, rateNum, rateDen, rounding, shift }) => {
        const common = { maxCents, floorCents, startCents, rateNum, rateDen, rounding };
        const r1 = linearPhaseoutCents({ ...common, incomeCents: inc1 });
        const r2 = linearPhaseoutCents({ ...common, incomeCents: inc2 });

        expect(Number.isSafeInteger(r1)).toBe(true);
        expect(r1).toBeGreaterThanOrEqual(floorCents);
        expect(r1).toBeLessThanOrEqual(maxCents);

        expect(r2).toBeLessThanOrEqual(r1);

        expect(linearPhaseoutCents({ ...common, incomeCents: startCents })).toBe(maxCents);
        expect(linearPhaseoutCents({ ...common, incomeCents: startCents - 1 })).toBe(maxCents);

        if (rateNum > 0n) {
          const span = BigInt(maxCents) - BigInt(floorCents);
          const margin = rounding === "wholeDollar" ? 100n : 1n;
          const fullExcess = ((span + margin) * rateDen + rateNum - 1n) / rateNum;
          if (BigInt(startCents) + fullExcess <= BigInt(Number.MAX_SAFE_INTEGER)) {
            expect(linearPhaseoutCents({ ...common, incomeCents: startCents + Number(fullExcess) })).toBe(floorCents);
          }
        } else {
          expect(r1).toBe(maxCents);
        }

        expect(linearPhaseoutCents({ ...common, incomeCents: inc1 + shift, startCents: startCents + shift })).toBe(r1);

        const rCeil = linearPhaseoutCents({ ...common, incomeCents: inc1, rounding: "ceil" });
        const rHalf = linearPhaseoutCents({ ...common, incomeCents: inc1, rounding: "halfUp" });
        const rFloor = linearPhaseoutCents({ ...common, incomeCents: inc1, rounding: "floor" });
        expect(rCeil).toBeLessThanOrEqual(rHalf);
        expect(rHalf).toBeLessThanOrEqual(rFloor);
      },
    });
  });

  it("steppedPhaseoutCents satisfies bounds, antitonicity, cliff/grace boundaries, and ceil <= floor", () => {
    runProperty({
      name: "steppedPhaseoutCents laws",
      runs: 400,
      baseSeed: 2026_0202,
      generate: (rng) => {
        const { floorCents, maxCents } = genSpan(rng);
        const startCents = rng.int(-500_000, 40_000_000);
        const stepCents = rng.pick([1, 2, 100, 1_000, 50_000, 100_000, 1_000_000]);
        const dropPerStepCents = rng.bool(0.08) ? 0 : rng.int(1, 250_000);
        const inc1 = startCents + rng.int(-200_000, 15_000_000);
        const inc2 = inc1 + rng.int(0, 15_000_000);
        const stepMode = rng.pick(STEP_MODES);
        const shift = rng.int(-500_000, 500_000);
        return { floorCents, maxCents, startCents, stepCents, dropPerStepCents, inc1, inc2, stepMode, shift };
      },
      check: ({ floorCents, maxCents, startCents, stepCents, dropPerStepCents, inc1, inc2, stepMode, shift }) => {
        const common = { maxCents, floorCents, startCents, stepCents, dropPerStepCents, stepMode };
        const r1 = steppedPhaseoutCents({ ...common, incomeCents: inc1 });
        const r2 = steppedPhaseoutCents({ ...common, incomeCents: inc2 });

        expect(Number.isSafeInteger(r1)).toBe(true);
        expect(r1).toBeGreaterThanOrEqual(floorCents);
        expect(r1).toBeLessThanOrEqual(maxCents);

        expect(r2).toBeLessThanOrEqual(r1);

        expect(steppedPhaseoutCents({ ...common, incomeCents: startCents })).toBe(maxCents);
        expect(steppedPhaseoutCents({ ...common, incomeCents: startCents - 1 })).toBe(maxCents);

        if (stepMode === "ceil") {
          expect(steppedPhaseoutCents({ ...common, incomeCents: startCents + 1 })).toBe(Math.max(floorCents, maxCents - dropPerStepCents));
        } else if (stepCents > 1) {
          expect(steppedPhaseoutCents({ ...common, incomeCents: startCents + stepCents - 1 })).toBe(maxCents);
        }
        expect(steppedPhaseoutCents({ ...common, incomeCents: startCents + stepCents })).toBe(
          Math.max(floorCents, maxCents - dropPerStepCents),
        );

        const rCeil = steppedPhaseoutCents({ ...common, incomeCents: inc1, stepMode: "ceil" });
        const rFloor = steppedPhaseoutCents({ ...common, incomeCents: inc1, stepMode: "floor" });
        expect(rCeil).toBeLessThanOrEqual(rFloor);

        expect(steppedPhaseoutCents({ ...common, incomeCents: inc1 + shift, startCents: startCents + shift })).toBe(r1);

        if (dropPerStepCents > 0) {
          expect(steppedPhaseoutCents({ ...common, incomeCents: Number.MAX_SAFE_INTEGER })).toBe(floorCents);
        }
      },
    });
  });

  it("ratioPhaseoutCents satisfies bounds, antitonicity, boundary exactness, and basis dualities", () => {
    runProperty({
      name: "ratioPhaseoutCents laws",
      runs: 400,
      baseSeed: 2026_0303,
      generate: (rng) => {
        const { floorCents, maxCents } = genSpan(rng);
        const startCents = rng.int(-500_000, 20_000_000);
        const rangeCents = rng.pick([1, 2, 3, 7, 100, 1_000, 1_000_000, 1_500_000, 2_000_000, 4_000_000]);
        const inc1 = startCents + rng.int(-100_000, rangeCents + 100_000);
        const inc2 = inc1 + rng.int(0, rangeCents + 100_000);
        const rounding = rng.pick(ROUNDINGS);
        const basis = rng.pick(RATIO_BASES);
        const shift = rng.int(-500_000, 500_000);
        return { floorCents, maxCents, startCents, rangeCents, inc1, inc2, rounding, basis, shift };
      },
      check: ({ floorCents, maxCents, startCents, rangeCents, inc1, inc2, rounding, basis, shift }) => {
        const common = { maxCents, floorCents, startCents, rangeCents, rounding, basis };
        const r1 = ratioPhaseoutCents({ ...common, incomeCents: inc1 });
        const r2 = ratioPhaseoutCents({ ...common, incomeCents: inc2 });

        expect(Number.isSafeInteger(r1)).toBe(true);
        expect(r1).toBeGreaterThanOrEqual(floorCents);
        expect(r1).toBeLessThanOrEqual(maxCents);

        expect(r2).toBeLessThanOrEqual(r1);

        expect(ratioPhaseoutCents({ ...common, incomeCents: startCents })).toBe(maxCents);
        expect(ratioPhaseoutCents({ ...common, incomeCents: startCents - 1 })).toBe(maxCents);
        expect(ratioPhaseoutCents({ ...common, incomeCents: startCents + rangeCents })).toBe(floorCents);
        expect(ratioPhaseoutCents({ ...common, incomeCents: startCents + rangeCents + 1 })).toBe(floorCents);

        expect(ratioPhaseoutCents({ ...common, incomeCents: inc1, rounding: "floor", basis: "reduction" })).toBe(
          ratioPhaseoutCents({ ...common, incomeCents: inc1, rounding: "ceil", basis: "remaining" }),
        );
        expect(ratioPhaseoutCents({ ...common, incomeCents: inc1, rounding: "ceil", basis: "reduction" })).toBe(
          ratioPhaseoutCents({ ...common, incomeCents: inc1, rounding: "floor", basis: "remaining" }),
        );

        expect(ratioPhaseoutCents({ ...common, incomeCents: inc1, rounding: "halfUp", basis: "reduction" })).toBeLessThanOrEqual(
          ratioPhaseoutCents({ ...common, incomeCents: inc1, rounding: "halfUp", basis: "remaining" }),
        );

        expect(ratioPhaseoutCents({ ...common, incomeCents: inc1 + shift, startCents: startCents + shift })).toBe(r1);
      },
    });
  });

  it("rejects invalid bounds, non-safe floats, and nonpositive denominators/steps/ranges", () => {
    expect(() => linearPhaseoutCents({ maxCents: 100, floorCents: 200, incomeCents: 0, startCents: 0, rateNum: 1n, rateDen: 2n })).toThrow(
      RangeError,
    );
    expect(() => linearPhaseoutCents({ maxCents: 100.5, incomeCents: 0, startCents: 0, rateNum: 1n, rateDen: 2n })).toThrow(RangeError);
    expect(() => linearPhaseoutCents({ maxCents: 100, incomeCents: 0, startCents: 0, rateNum: -1n, rateDen: 2n })).toThrow(RangeError);
    expect(() => linearPhaseoutCents({ maxCents: 100, incomeCents: 0, startCents: 0, rateNum: 1n, rateDen: 0n })).toThrow(RangeError);
    expect(() => steppedPhaseoutCents({ maxCents: 100, incomeCents: 0, startCents: 0, stepCents: 0, dropPerStepCents: 5 })).toThrow(
      RangeError,
    );
    expect(() => steppedPhaseoutCents({ maxCents: 100, incomeCents: 0, startCents: 0, stepCents: 100, dropPerStepCents: -5 })).toThrow(
      RangeError,
    );
    expect(() => ratioPhaseoutCents({ maxCents: 100, incomeCents: 0, startCents: 0, rangeCents: 0 })).toThrow(RangeError);
    expect(taperRoundingFor(makeLineMath("cents"))).toBe("halfUp");
    expect(taperRoundingFor(makeLineMath("wholeDollar"))).toBe("wholeDollar");
  });

  it("migrated federal and state phase-out call sites preserve antitonicity and bounds across AGI", () => {
    runProperty({
      name: "migrated call sites antitonicity",
      runs: 100,
      baseSeed: 2026_0404,
      generate: (rng) => {
        const roundingMode = rng.pick(["cents", "wholeDollar"] as const);
        const filingStatus = rng.pick(["single", "mfj", "hoh"] as const);
        const agi1 = rng.int(5_000_000, 65_000_000);
        const agi2 = agi1 + rng.int(0, 15_000_000);
        return { roundingMode, filingStatus, agi1, agi2 };
      },
      check: ({ roundingMode, filingStatus, agi1, agi2 }) => {
        const math = makeLineMath(roundingMode);
        const params2025 = taxParamsFor(2025, filingStatus);

        const saInput = {
          stateAndLocalTaxesCents: 5_000_000,
          realEstateTaxesCents: 0,
          mortgageInterestCents: 0,
          medicalExpensesCents: 0,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          otherItemizedCents: 0,
        };
        const sa1 = calculateScheduleA(saInput, agi1, params2025, math);
        const sa2 = calculateScheduleA(saInput, agi2, params2025, math);
        expect(sa2.saltCappedCents).toBeLessThanOrEqual(sa1.saltCappedCents);
        expect(sa2.saltCappedCents).toBeGreaterThanOrEqual(params2025.federal.salt[filingStatus].floorCents);

        const obbbInput = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus,
          roundingMode,
          primaryAge: 67,
          obbbDeductions: { qualifiedTipsCents: 2_000_000, qualifiedOvertimeCents: 1_200_000, qualifiedAutoLoanInterestCents: 800_000 },
        });
        const ob1 = calculateObbbDeductions(obbbInput, params2025, agi1, "standard", math).result!;
        const ob2 = calculateObbbDeductions(obbbInput, params2025, agi2, "standard", math).result!;
        expect(ob2.tipsDeductionCents).toBeLessThanOrEqual(ob1.tipsDeductionCents);
        expect(ob2.overtimeDeductionCents).toBeLessThanOrEqual(ob1.overtimeDeductionCents);
        expect(ob2.autoLoanInterestDeductionCents).toBeLessThanOrEqual(ob1.autoLoanInterestDeductionCents);
        expect(ob2.seniorDeductionCents).toBeLessThanOrEqual(ob1.seniorDeductionCents);

        const f8863Input = {
          students: [
            { id: "s1", creditType: "aotc" as const, qualifiedExpensesCents: 400_000, meetsAotcEligibility: true },
            { id: "s2", creditType: "llc" as const, qualifiedExpensesCents: 500_000, meetsAotcEligibility: true },
          ],
          underAge24KiddieTaxIneligible: false,
        };
        const ed1 = calculateForm8863(f8863Input, params2025, agi1, 10_000_000, math).result;
        const ed2 = calculateForm8863(f8863Input, params2025, agi2, 10_000_000, math).result;
        expect(ed2.phasedOutAotcCents).toBeLessThanOrEqual(ed1.phasedOutAotcCents);
        expect(ed2.phasedOutLlcCents).toBeLessThanOrEqual(ed1.phasedOutLlcCents);

        const sl1 = calculateStudentLoanInterest(
          { interestPaidCents: 250_000, form1098EReceived: true, disqualified: false },
          params2025,
          agi1,
          math,
        )!;
        const sl2 = calculateStudentLoanInterest(
          { interestPaidCents: 250_000, form1098EReceived: true, disqualified: false },
          params2025,
          agi2,
          math,
        )!;
        expect(sl2.deductionCents).toBeLessThanOrEqual(sl1.deductionCents);

        const adInput = {
          children: [{ id: "c1", qualifiedExpensesCents: 1_500_000, priorYearExpensesCents: 0, specialNeedsFinalized: false }],
          carryforwards: [],
          mfsLivedApartException: false,
        };
        const ad1 = calculateAdoptionCredit(adInput, params2025, agi1, 10_000_000, math)!;
        const ad2 = calculateAdoptionCredit(adInput, params2025, agi2, 10_000_000, math)!;
        expect(ad2.children[0]!.creditAfterPhaseoutCents).toBeLessThanOrEqual(ad1.children[0]!.creditAfterPhaseoutCents);

        const az1 = azDependentTaxCreditCents(agi1, filingStatus, 2, 3, math.applyRationalRate, 2025);
        const az2 = azDependentTaxCreditCents(agi2, filingStatus, 2, 3, math.applyRationalRate, 2025);
        expect(az2).toBeLessThanOrEqual(az1);

        expect(decliningExemptionCents(agi2, 1_500_000, 1_500_000, 100_000)).toBeLessThanOrEqual(
          decliningExemptionCents(agi1, 1_500_000, 1_500_000, 100_000),
        );
        expect(phaseOutAmountCents(500_000, agi2, 10_000_000, 500_000, math)).toBeLessThanOrEqual(
          phaseOutAmountCents(500_000, agi1, 10_000_000, 500_000, math),
        );
      },
    });
  });

  it("preserves exact safe-integer results across full signed safe-integer spans", () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    expect(
      linearPhaseoutCents({
        maxCents: maxSafe,
        floorCents: -maxSafe,
        incomeCents: 1,
        startCents: -maxSafe,
        rateNum: 1n,
        rateDen: 1n,
        rounding: "halfUp",
      }),
    ).toBe(-1);
    expect(
      steppedPhaseoutCents({
        maxCents: maxSafe,
        floorCents: -maxSafe,
        incomeCents: 1,
        startCents: -maxSafe,
        stepCents: 1,
        dropPerStepCents: 1,
        stepMode: "ceil",
      }),
    ).toBe(-1);
    expect(
      ratioPhaseoutCents({
        maxCents: maxSafe,
        floorCents: -maxSafe,
        incomeCents: 1,
        startCents: -maxSafe,
        rangeCents: maxSafe,
        rounding: "halfUp",
        basis: "reduction",
      }),
    ).toBe(-maxSafe);
  });
});
