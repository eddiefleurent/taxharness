import { describe, expect, it } from "vitest";
import { CO_DR0104_FIELDS, mapCoDr0104Fields } from "../../../src/export/states/co-az-md-in-field-maps.js";
import { CO_DR0104PN_FIELDS, mapCoDr0104PnFields } from "../../../src/export/states/pynr-pa-co-or-field-maps.js";
import { expectDefined } from "../../../src/tax/core/index.js";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Extra = Partial<TaxReturnInputDraft>;

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const STANDARD: Record<TaxYear, number> = { 2022: 12_950, 2023: 13_850, 2024: 14_600, 2025: 15_750, 2026: 16_100 };
const cents = (dollars: number) => Math.round(dollars * 100);
const halfUp = (value: number) => Math.floor(value + 0.5 + 1e-9);

function draft(taxYear: TaxYear, wagesDollars: number, extra: Extra = {}): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "CO",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: cents(wagesDollars), box2FedWithheldCents: 0 }],
    ...extra,
  };
}

function line(state: { lines: readonly { line: string; amountCents: number }[] } | undefined, id: string): number {
  return (state?.lines.find((row) => row.line === id)?.amountCents ?? 0) / 100;
}

const refund = (dollars: number): Extra => ({
  form1099Gs: [{ id: "g", box2StateLocalRefundCents: cents(dollars) }],
  priorYearItemizedDeductions: true,
  priorYearSaltPaidCents: cents(4_000),
  priorYearSaltCapCents: cents(10_000),
  priorYearItemizedExcessOverStandardCents: cents(9_000),
});

describe("DR 0104AD line 1: a state refund in federal income is subtracted", () => {
  it("brings $82,000 of income with a $2,000 refund back to $64,250", () => {
    const result = calculateReturn(draft(2025, 80_000, refund(2_000)));
    expect(result.federal.taxableIncomeCents).toBe(cents(66_250));
    expect(line(result.state, "DR 0104AD 1")).toBe(2_000);
    expect(result.state.taxableIncomeCents).toBe(cents(64_250));
  });
});

describe("DR 0104AD line 12: charitable gifts over $500 for filers who take the standard deduction", () => {
  it("subtracts $2,500 of $3,000 in gifts for 2025, and $2,200 for 2026 on top of the $1,000 federal deduction", () => {
    const gifts = { scheduleA: { charitableCashCents: cents(3_000) } };
    expect(calculateReturn(draft(2025, 60_000, gifts)).state.taxableIncomeCents).toBe(cents(60_000 - 15_750 - 2_500));
    const result2026 = calculateReturn(draft(2026, 60_000, gifts));
    expect(line(result2026.state, "DR 0104AD 12")).toBe(2_200);
    expect(result2026.state.taxableIncomeCents).toBe(cents(60_000 - 16_100 - 1_000 - 2_200));
  });

  it("allows DR 0104AD line 12 independently of federal Form 1040 line 12f for MFJ and K-1 cash gifts", () => {
    const mfjBaseline = calculateReturn(draft(2026, 50_000, { filingStatus: "mfj" }));
    const mfjResult = calculateReturn(draft(2026, 50_000, { filingStatus: "mfj", scheduleA: { charitableCashCents: cents(2_000) } }));
    expect(line(mfjResult.state, "DR 0104AD 12")).toBe(1_250);
    expect(mfjBaseline.state.taxableIncomeCents - mfjResult.state.taxableIncomeCents).toBe(cents(2_000 + 1_250));

    const k1NonCash = calculateReturn(
      draft(2026, 60_000, {
        scheduleA: { charitableNonCashCents: cents(3_000) },
        scheduleK1s: [{ id: "k1-1", entityName: "Partnership", form: "1065", charitableCashCents: cents(1_000) }],
      }),
    );
    expect(k1NonCash.federal.obbbDeductions?.nonItemizerCharitableDeductionCents).toBe(cents(1_000));
    expect(line(k1NonCash.state, "DR 0104AD 12")).toBe(3_200);
    expect(k1NonCash.state.taxableIncomeCents).toBe(cents(60_000 - 16_100 - 1_000 - 3_200));
  });

  it("combines with the refund in every year and carries both to DR 0104 line 8", () => {
    runProperty({
      name: "CO_DR0104AD_SUBTRACTIONS",
      runs: 50,
      baseSeed: 0x104_0012,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        wages: rng.int(50_000, 200_000),
        refunded: rng.int(0, 4_000),
        cash: rng.int(0, 6_000),
        property: rng.int(0, 2_000),
      }),
      check: ({ taxYear, wages, refunded, cash, property }) => {
        const input = draft(taxYear, wages, {
          ...refund(refunded),
          scheduleA: { charitableCashCents: cents(cash), charitableNonCashCents: cents(property) },
        });
        const floor = taxYear === 2026 ? halfUp((wages + refunded) * 0.005) : 0;
        const gifts = Math.max(0, cash + property - floor);
        const subtraction = gifts > 500 ? gifts - 500 : 0;
        const result = calculateReturn(input);
        expect(line(result.state, taxYear === 2022 ? "DR 0104AD 11" : "DR 0104AD 12")).toBe(subtraction);
        const federalCash = taxYear === 2026 ? Math.min(cash, 1_000) : 0;
        expect(result.state.taxableIncomeCents).toBe(cents(wages - STANDARD[taxYear] - federalCash - subtraction));
        const mapped = mapCoDr0104Fields(input, result.state, result);
        expect(Number(mapped.text[CO_DR0104_FIELDS.subtractions])).toBe(refunded + subtraction);
        expect(mapped.text[CO_DR0104_FIELDS.otherAdditions]).toBe("0");
      },
    });
  });

  it("computes TY2026 federal IRC 170(p) and DR 0104AD line 12 independently across single, MFJ, and mixed cash/non-cash inputs", () => {
    runProperty({
      name: "CO_2026_CHARITABLE_INDEPENDENT_OF_IRC_170P",
      runs: 80,
      baseSeed: 0x170_2026,
      generate: (rng) => {
        const filingStatus = rng.pick(["single", "mfj"] as const);
        const cap = filingStatus === "mfj" ? 2_000 : 1_000;
        const bucket = rng.pick(["belowCap", "aboveCap", "mixed"] as const);
        const cash =
          bucket === "belowCap" ? rng.int(0, cap) : bucket === "aboveCap" ? rng.int(cap + 1, cap + 5_000) : rng.int(0, cap + 3_000);
        const nonCash = bucket === "mixed" ? rng.int(1, 4_000) : 0;
        return { filingStatus, cap, wages: rng.int(50_000, 180_000), cash, nonCash };
      },
      check: ({ filingStatus, cap, wages, cash, nonCash }) => {
        const baseline = calculateReturn(draft(2026, wages, { filingStatus }));
        const gifted = calculateReturn(
          draft(2026, wages, { filingStatus, scheduleA: { charitableCashCents: cents(cash), charitableNonCashCents: cents(nonCash) } }),
        );
        expect(gifted.federal.deductionUsed).toBe("standard");
        const federalReduction = (baseline.federal.taxableIncomeCents - gifted.federal.taxableIncomeCents) / 100;
        expect(federalReduction).toBe(Math.min(cash, cap));
        const dr0104ad12 = line(gifted.state, "DR 0104AD 12");
        const totalCoReduction = (baseline.state.taxableIncomeCents - gifted.state.taxableIncomeCents) / 100;
        expect(totalCoReduction).toBe(federalReduction + dr0104ad12);
        const expectedSubtraction = Math.max(0, Math.max(0, cash + nonCash - halfUp(wages * 0.005)) - 500);
        expect(dr0104ad12).toBe(expectedSubtraction);
        if (expectedSubtraction === 0) {
          expect(gifted.state.lines.some((row) => row.line === "DR 0104AD 12")).toBe(false);
        }
      },
    });
  });

  it("gives itemizers nothing extra", () => {
    const itemizer = calculateReturn(
      draft(2025, 100_000, { scheduleA: { charitableCashCents: cents(5_000), mortgageInterestCents: cents(20_000) } }),
    );
    expect(itemizer.federal.deductionUsed).toBe("itemized");
    expect(itemizer.state.taxableIncomeCents).toBe(cents(75_000));
  });
});

describe("DR 0104PN line 34 and DR 0104CR line 31: percentages carry four decimal places", () => {
  it("taxes $30,000 of $90,000 at 33.3333% of the full-year tax", () => {
    const row = calculateReturn(
      draft(2025, 90_000, { partYearStates: [{ state: "CO", residency: "nonresident", stateSourceIncomeCents: cents(30_000) }] }),
    ).stateReturns?.[0];
    expect(line(row, "PN 36")).toBe(halfUp(line(row, "PN 35") * 0.333333));
  });

  it("charges the same tax when $100,000 over $80,000 is entered as a ratio of 1.25", () => {
    const taxFor = (share: { apportionmentRatio: number } | { stateSourceIncomeCents: number }) =>
      line(
        calculateReturn(draft(2025, 80_000, { partYearStates: [{ state: "CO", residency: "nonresident", ...share }] })).stateReturns?.[0],
        "PN 36",
      );
    expect(taxFor({ apportionmentRatio: 1.25 })).toBeGreaterThan(0);
    expect(taxFor({ apportionmentRatio: 1.25 })).toBe(taxFor({ stateSourceIncomeCents: cents(100_000) }));
  });

  it("rounds to a millionth, keeps the refund out of both sides, and may exceed 100%", () => {
    runProperty({
      name: "CO_DR0104PN_LINE_34",
      runs: 50,
      baseSeed: 0x104_0034,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        wages: rng.int(60_000, 900_000),
        refunded: rng.int(0, 4_000),
        source: rng.int(1_000, 1_000_000),
      }),
      check: ({ taxYear, wages, refunded, source }) => {
        const input = draft(taxYear, wages, {
          ...refund(refunded),
          partYearStates: [{ state: "CO", residency: "nonresident", stateSourceIncomeCents: cents(source) }],
        });
        const result = calculateReturn(input);
        const row = expectDefined(result.stateReturns?.[0]);
        expect(line(row, "PN 32")).toBe(wages);
        expect(line(row, "PN 33")).toBe(source);
        const millionths = (BigInt(source) * 2_000_000n + BigInt(wages)) / BigInt(2 * wages);
        const tax = BigInt(line(row, "PN 35"));
        expect(line(row, "PN 36")).toBe(Number((tax * millionths * 2n + 1_000_000n) / 2_000_000n));
        const printed = mapCoDr0104PnFields(input, row, result, input.partYearStates?.[0]).text[CO_DR0104PN_FIELDS.ratio];
        expect(printed).toBe((Number(millionths) / 10_000).toFixed(4));
      },
    });
  });

  it("limits the other-state credit to the same kind of percentage", () => {
    runProperty({
      name: "CO_DR0104CR_LINE_31",
      runs: 40,
      baseSeed: 0x104_0031,
      generate: (rng) => ({ taxYear: rng.pick(YEARS), wages: rng.int(60_000, 900_000), room: rng.next() }),
      check: ({ taxYear, wages, room }) => {
        const both = Math.floor(wages * (0.1 + 0.8 * room));
        const row = calculateReturn(
          draft(taxYear, wages, {
            partYearStates: [
              {
                state: "CO",
                residency: "full_year",
                otherStateCredits: [{ otherState: "UT", doubleTaxedIncomeCents: cents(both), actualOtherStateTaxPaidCents: cents(90_000) }],
              },
              { state: "UT", residency: "nonresident", stateSourceIncomeCents: cents(both) },
            ],
          }),
        ).stateReturns?.find((state) => state.code === "CO");
        const rate = taxYear === 2024 ? 425n : 440n;
        const taxableDollars = BigInt((row?.taxableIncomeCents ?? 0) / 100);
        const tax = (taxableDollars * rate * 2n + 10_000n) / 20_000n;
        const millionths = (BigInt(both) * 2_000_000n + BigInt(wages)) / BigInt(2 * wages);
        expect((row?.otherStateTaxCreditCents ?? 0) / 100).toBe(Number((tax * millionths * 2n + 1_000_000n) / 2_000_000n));
      },
    });
  });
});
