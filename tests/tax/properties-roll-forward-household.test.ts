import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { applyOperations, parseOperations } from "../../src/workspace/patch.js";
import { cents, kids, residency, wage } from "../helpers/carolinas-helpers.js";

const couple = (taxYear: TaxReturnInputDraft["taxYear"], extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
  taxYear,
  filingStatus: "mfj",
  state: "NC",
  roundingMode: "wholeDollar",
  w2s: [wage("primary", "NC", 90_000), wage("spouse", "NC", 50_000)],
  ...extra,
});

function roll(draft: TaxReturnInputDraft) {
  const input = TaxReturnInputSchema.parse(draft);
  const seed = rollForward(calculateReturn(input), input);
  return { seed, next: TaxReturnInputSchema.parse(seed), notes: seed.carryoverLedger.warnings.join(" ") };
}
const creditDollars = (draft: TaxReturnInputDraft) => calculateReturn(draft).federal.dependentCredits.childTaxCreditAndOdcCents / 100;

describe("dependents in a rolled-forward return", () => {
  it("adds a year to every age and stops the under-17 flag at 17", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 90 }), { minLength: 1, maxLength: 6 }), (ages) => {
        const { next, notes } = roll(couple(2025, kids(...ages)));
        const dependents = next.federalDependentCredits?.dependents ?? [];
        expect(dependents.map(({ age }) => age)).toEqual(ages.map((age) => age + 1));
        expect(dependents.map(({ qualifyingChildUnder17 }) => qualifyingChildUnder17)).toEqual(ages.map((age) => age < 16));
        expect(next.federalDependentCredits?.specialSituations).toBeUndefined();
        expect(notes).toContain("made one year older");
      }),
      { numRuns: 25 },
    );
  });

  it("moves a child who turns 17 from the $2,200 credit to the $500 credit", () => {
    const source = couple(2025, kids(16, 9));
    expect(creditDollars(source)).toBe(2_200 + 2_200);
    const { seed } = roll(source);
    const answered = { ...seed, w2s: source.w2s, federalDependentCredits: { ...seed.federalDependentCredits, specialSituations: false } };
    expect(creditDollars(answered)).toBe(500 + 2_200);
  });

  it("uses the birth year when no age is entered, and keeps identity but not one-year facts", () => {
    const dependent = (birthYear?: number) => ({
      qualifyingChildUnder17: true,
      adoptedInTaxYear: true,
      eicDetails: { firstName: "Test", relationship: "Child", birthYear, monthsInUs: 12, qualifyingForEic: true, studentUnder24: true },
    });
    const { next } = roll(couple(2025, { federalDependentCredits: { dependents: [dependent(2009), dependent(2010), dependent()] } }));
    const rolled = next.federalDependentCredits?.dependents ?? [];
    expect(rolled.map(({ qualifyingChildUnder17 }) => qualifyingChildUnder17)).toEqual([false, true, undefined]);
    expect(rolled[1]).toEqual({ qualifyingChildUnder17: true, eicDetails: { firstName: "Test", relationship: "Child", birthYear: 2010 } });
  });

  it("still asks for a review of what was copied before the new return can be filed", () => {
    const { seed } = roll(couple(2025, kids(4)));
    const codes = filingReadiness(seed, calculateReturn(seed)).reasons.map(({ code }) => code);
    expect(codes).toContain("CARRYOVER_REVIEW");
  });
});

describe("states in a rolled-forward return", () => {
  it("copies a home state and a nonresident state without last year's amounts", () => {
    const { seed, notes } = roll(couple(2025, { partYearStates: [residency("NC", "full_year"), residency("SC", "nonresident", 7_913)] }));
    expect(seed.partYearStates).toEqual([
      { state: "NC", residency: "full_year" },
      { state: "SC", residency: "nonresident" },
    ]);
    expect(notes).toContain("stateSourceIncomeCents");
    const next = calculateReturn({ ...seed, w2s: couple(2025).w2s });
    expect(next.warnings.map(({ code }) => code)).toContain("STATE_APPORTIONMENT_INCOMPLETE");
  });

  it("does not repeat a move, and says so", () => {
    const { seed, notes } = roll(
      couple(2025, { partYearStates: [residency("SC", "part_year", 50_000), residency("NC", "part_year", 90_000)] }),
    );
    expect(seed.partYearStates).toBeUndefined();
    expect(notes).toContain("move between states (SC, NC)");
    expect(roll(couple(2025)).notes).not.toContain("partYearStates");
  });
});

describe("rental property in a rolled-forward return", () => {
  it("keeps the days and the joint venture choice, and asks for this year's days", () => {
    const property = { id: "p1", rentsReceivedCents: cents(18_000), fairRentalDays: 357, personalUseDays: 9, qjv: true };
    const { next, notes } = roll(couple(2024, { scheduleEProperties: [property, { id: "p2", rentsReceivedCents: cents(5_000) }] }));
    expect(next.scheduleEProperties?.map(({ fairRentalDays, personalUseDays, qjv }) => [fairRentalDays, personalUseDays, qjv])).toEqual([
      [356, 9, true],
      [undefined, undefined, false],
    ]);
    expect(next.scheduleEProperties?.map(({ rentsReceivedCents }) => rentsReceivedCents)).toEqual([0, 0]);
    expect(notes).toContain("personal use days were copied");
  });

  it("trims copied days so a leap year's total still fits the next year", () => {
    const rolledDays = (fairRentalDays?: number, personalUseDays?: number) => {
      const { next } = roll(couple(2024, { scheduleEProperties: [{ id: "p1", fairRentalDays, personalUseDays }] }));
      return [next.scheduleEProperties?.[0]?.fairRentalDays, next.scheduleEProperties?.[0]?.personalUseDays];
    };
    expect(rolledDays(300, 66)).toEqual([299, 66]);
    expect(rolledDays(0, 366)).toEqual([0, 365]);
    expect(rolledDays(undefined, 366)).toEqual([undefined, 365]);
    expect(rolledDays(300, 65)).toEqual([300, 65]);
    expect(rolledDays(366, 366)).toEqual([365, 365]);
    const days = fc.integer({ min: 0, max: 366 });
    fc.assert(
      fc.property(days, days, (rental, personal) => {
        const [nextRental = -1, nextPersonal = -1] = rolledDays(rental, personal);
        expect(Math.min(nextRental, nextPersonal)).toBeGreaterThanOrEqual(0);
        expect(Math.max(nextRental, nextPersonal)).toBeLessThanOrEqual(365);
        if (rental + personal <= 366) expect(nextRental + nextPersonal).toBe(Math.min(365, rental + personal));
      }),
      { numRuns: 60 },
    );
  });

  it("reminds a North Carolina filer of the 20% deduction for five years after the bonus year", () => {
    const appliance = {
      description: "Appliances",
      activity: "scheduleE" as const,
      activityIndex: 0,
      costBasisCents: cents(2_400),
      placedInServiceDate: "2024-03-05",
      recoveryPeriodYears: 5 as const,
      bonusEligible: true,
    };
    const { seed } = roll(
      couple(2024, {
        scheduleEProperties: [{ id: "p1", rentsReceivedCents: cents(18_000) }],
        form4562: { assets: [appliance] },
        ncScheduleSAdditionsCents: cents(1_224),
      }),
    );
    const reminder = (draft: TaxReturnInputDraft) =>
      calculateReturn(draft).state.warnings.find(({ code }) => code === "NC_BONUS_DEPRECIATION_DEDUCTION_REMINDER")?.message;
    const next: TaxReturnInputDraft = { ...seed, w2s: couple(2025).w2s };
    expect(reminder(next)).toContain("$245");
    expect(reminder({ ...next, ncScheduleSDeductionsCents: cents(50) })).toContain("$245");
    expect(reminder({ ...next, ncScheduleSDeductionsCents: cents(245) })).toBeUndefined();
    const placed = (placedInServiceDate: string) =>
      couple(2026, {
        form4562: {
          assets: [
            {
              ...appliance,
              bonusEligible: false,
              placedInServiceDate,
              priorDepreciationCents: cents(1_440),
              priorExpensingCents: cents(1_440),
            },
          ],
        },
      });
    expect(reminder(placed("2021-03-05"))).toContain("$245");
    expect(reminder(placed("2020-03-05"))).toBeUndefined();
    expect(reminder({ ...placed("2021-03-05"), state: "SC" })).toBeUndefined();
  });
});

describe("state entries in the workspace", () => {
  const set = (input: Record<string, unknown>, value: unknown) => {
    const parsed = parseOperations([{ op: "set", field: "partYearStates", value }]);
    if (!parsed.ok) throw new Error("operation did not parse");
    return applyOperations(input, parsed.operations);
  };
  const base = { ...couple(2025) };

  it("sets partYearStates when empty and says why it cannot when it is not", () => {
    const rows = [{ state: "NC", residency: "full_year" }];
    const first = set(base, rows);
    expect(first.ok && first.input.partYearStates).toEqual(rows);
    const again = set({ ...base, partYearStates: rows }, rows);
    expect(again.ok ? "" : again.issues[0]?.message).toContain("already has 1 record");
    const single = set(base, rows[0]);
    expect(single.ok ? "" : single.issues[0]?.message).toContain("needs an array of records");
  });

  it("points out a ratio and a source amount that disagree, and stays quiet when they agree", () => {
    const conflict = (apportionmentRatio: number, dollars = 28_000) =>
      calculateReturn(
        couple(2025, {
          partYearStates: [residency("NC", "full_year"), { ...residency("SC", "nonresident", dollars), apportionmentRatio }],
        }),
      ).warnings.find(({ code }) => code === "STATE_APPORTIONMENT_INPUTS_DISAGREE")?.message;
    expect(conflict(0.35)).toMatch(/^SC: .*35\.0%.*20\.0%/);
    expect(conflict(0.2)).toBeUndefined();
    expect(conflict(0.205)).toBeUndefined();
  });

  it("names Virginia's federal AGI field when that is the amount that disagrees", () => {
    const message = (stateSourceFederalAgiCents: number) =>
      calculateReturn(
        couple(2025, {
          state: "VA",
          partYearStates: [
            {
              state: "VA",
              residency: "part_year",
              apportionmentRatio: 0.4,
              stateSourceIncomeCents: cents(56_000),
              stateSourceFederalAgiCents,
            },
            { state: "TX", residency: "part_year", apportionmentRatio: 0.6 },
          ],
        }),
      ).warnings.find(({ code }) => code === "STATE_APPORTIONMENT_INPUTS_DISAGREE")?.message;
    expect(message(cents(70_000))).toContain("stateSourceFederalAgiCents entered is 50.0%");
    expect(message(cents(56_000))).toBeUndefined();
  });
});
