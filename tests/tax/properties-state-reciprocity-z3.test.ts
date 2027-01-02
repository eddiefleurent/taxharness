import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { currentYearDispositionGainCents } from "../../src/tax/states/dispositions.js";
import { resolveStateDeduction } from "../../src/tax/states/mfs-deduction.js";
import { jointSpouseAgiPortionsCents, percentCreditCents, phaseOutAmountCents } from "../../src/tax/states/northeast-helpers.js";
import { partYearWageShares, resolveWageReciprocity, wageReciprocityLines } from "../../src/tax/states/reciprocity.js";
import { structuredScheduleEStateAmounts } from "../../src/tax/states/schedule-e-structured.js";
import type { StateFederalContext } from "../../src/tax/states/types.js";

const amount = fc.integer({ min: 0, max: 1_000_000 });
const mode = fc.constantFrom("cents" as const, "wholeDollar" as const);
const cents = makeLineMath("cents");
const inputFor = (overrides: Partial<TaxReturnInputDraft> = {}) =>
  TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "MI", ...overrides });

function roundLine(value: number, wholeDollars: boolean): number {
  return wholeDollars ? Math.sign(value) * Math.floor((Math.abs(value) + 50) / 100) * 100 : value;
}

describe("state worksheet properties", () => {
  it("removes only reciprocal work wages from mixed Indiana source income, without exempting its local tax", () => {
    fc.assert(
      fc.property(amount, amount, mode, (wages, other, roundingMode) => {
        const source = wages + other;
        const input = inputFor({
          w2s: [{ id: "work", owner: "primary", employer: "Employer", state: "IN", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        });
        const home: StateResidency = { state: "MI", residency: "full_year" };
        const work: StateResidency = { state: "IN", residency: "nonresident", stateSourceIncomeCents: source };
        const federal = { wagesCents: wages, agiCents: source } as StateFederalContext;
        const math = makeLineMath(roundingMode);
        const resolved = resolveWageReciprocity(work, [home, work], input, federal, false, math, undefined);
        const excluded = roundLine(wages, math.wholeDollar);
        const balance = roundLine(source, math.wholeDollar) - excluded;
        expect(resolved.localExempt).toBe(false);
        expect(resolved.exclusionCents).toBe(excluded);
        expect(wageReciprocityLines("IN", resolved).map((row) => row.amountCents)).toEqual(excluded > 0 ? [excluded] : []);
        expect(resolved.exempt).toBe(excluded > 0 && balance === 0);
        expect(resolved.entry.stateSourceIncomeCents).toBe(excluded > 0 ? balance : source);
        const election = { ...work, actualOtherStateTaxPaidCents: 0 };
        expect(resolveWageReciprocity(election, [home, election], input, federal, false, math, undefined).exclusionCents).toBe(0);
      }),
    );
  });

  it("restores unrounded W-2 wages in the denominator of wage-only moves and declines an explicit ratio", () => {
    fc.assert(
      fc.property(amount, amount, (first, second) => {
        const raw = first + second + 51;
        const federal = { wagesCents: roundLine(raw, true) } as StateFederalContext;
        const input = inputFor({
          w2s: [
            { id: "first", owner: "primary", employer: "First", state: "MI", box1WagesCents: first, box2FedWithheldCents: 0 },
            { id: "second", owner: "primary", employer: "Second", state: "IN", box1WagesCents: second, box2FedWithheldCents: 0 },
            { id: "third", owner: "primary", employer: "Third", state: "IL", box1WagesCents: 51, box2FedWithheldCents: 0 },
          ],
        });
        const moves: StateResidency[] = [
          { state: "MI", residency: "part_year", stateSourceIncomeCents: first },
          { state: "IN", residency: "part_year", stateSourceIncomeCents: second },
        ];
        const math = makeLineMath("wholeDollar");
        expect(partYearWageShares(moves, input, federal, math)).toEqual(
          new Map([
            ["MI", { num: BigInt(first), den: BigInt(raw) }],
            ["IN", { num: BigInt(second), den: BigInt(raw) }],
          ]),
        );
        expect(
          partYearWageShares([...moves, { state: "IL", residency: "part_year", apportionmentRatio: 0 }], input, federal, math),
        ).toBeUndefined();
        expect(partYearWageShares([], input, federal, math)).toBeUndefined();
      }),
    );
  });

  it("conserves allocated joint AGI and does not treat a surviving spouse as a joint spouse", () => {
    fc.assert(
      fc.property(amount, amount, (total, spouseWage) => {
        const input = inputFor({
          filingStatus: "mfj",
          w2s: [{ id: "spouse", employer: "Employer", owner: "spouse", state: "MI", box1WagesCents: spouseWage, box2FedWithheldCents: 0 }],
        });
        const federal = { agiCents: total } as StateFederalContext;
        const result = jointSpouseAgiPortionsCents(input, federal, total, 0);
        expect(result?.spouseCents).toBeLessThanOrEqual(total);
        expect(result?.spouseCents).toBeLessThanOrEqual(spouseWage);
        expect(result?.spouseCents === total || result?.spouseCents === spouseWage).toBe(true);
        expect(result && result.primaryCents + result.spouseCents).toBe(total);
        expect(jointSpouseAgiPortionsCents({ ...input, qualifyingSurvivingSpouse: true }, federal, total, 0)).toBeNull();
      }),
    );
    expect(percentCreditCents(5_000, 0, [], cents)).toBe(0);
    expect(() => phaseOutAmountCents(100, 101, 100, 0, cents)).toThrow(RangeError);
  });

  it("prefers standard on ordinary ties but mandates itemization for MFS with an itemizing spouse", () => {
    fc.assert(
      fc.property(amount, amount, (standard, itemized) => {
        expect(resolveStateDeduction({ filingStatus: "mfs", spouseItemizes: true }, standard, itemized)).toEqual({
          standardDeductionCents: 0,
          deductionCents: itemized,
          usedItemized: true,
        });
        expect(resolveStateDeduction({ filingStatus: "mfj", spouseItemizes: true }, standard, standard)).toEqual({
          standardDeductionCents: standard,
          deductionCents: standard,
          usedItemized: false,
        });
      }),
    );
  });

  it("does not route partnership losses into S-corp or rental income", () => {
    const math = makeLineMath("wholeDollar");
    const empty = { k1PartnershipCents: 0, k1SCorpCents: 0, rentalNetCents: 0 };
    expect(structuredScheduleEStateAmounts(inputFor(), math)).toEqual(empty);
    fc.assert(
      fc.property(amount, (loss) => {
        const input = inputFor({ k1s: [{ entityName: "Partnership", entityType: "P", passiveLossCents: loss }] });
        expect(structuredScheduleEStateAmounts(input, math)).toEqual({ ...empty, k1PartnershipCents: -roundLine(loss, true) || 0 });
      }),
    );
  });

  it("nets disposition sources before rounding and clips a net loss to zero", () => {
    expect(currentYearDispositionGainCents(inputFor(), cents)).toBe(0);
    fc.assert(
      fc.property(amount, mode, (gain, roundingMode) => {
        const math = makeLineMath(roundingMode);
        const input = inputFor({ k1ShortTermCapitalGainCents: -gain, k1LongTermCapitalGainCents: gain + 49 });
        expect(currentYearDispositionGainCents(input, math)).toBe(roundLine(49, math.wholeDollar));
        expect(currentYearDispositionGainCents({ ...input, k1LongTermCapitalGainCents: gain - 50 }, math)).toBe(0);
      }),
    );
  });
});
