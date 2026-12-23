import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function w2(id: string, owner: "primary" | "spouse", state: string, wagesCents: number, box16StateWagesCents?: number) {
  return {
    id,
    owner,
    employer: "Co",
    state,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box17StateWithheldCents: 0,
    ...(box16StateWagesCents !== undefined ? { box16StateWagesCents } : {}),
  };
}

const codes = (items: readonly { code: string }[] | undefined) => (items ?? []).map((item) => item.code);

function hiReturn(entry?: TaxReturnInputDraft["partYearStates"] extends infer T ? T : never): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "HI",
    roundingMode: "wholeDollar",
    w2s: [w2("w", "primary", "HI", 1_000_000)],
    ...(entry !== undefined ? { partYearStates: entry } : {}),
  } as TaxReturnInputDraft;
}

function hiNetLiability(input: TaxReturnInputDraft): number {
  const result = calculateReturn(input);
  const row = result.stateReturns?.[0] ?? result.state;
  return row.totalTaxCents - (row.refundableCreditsCents ?? 0);
}

const HI_FULL_YEAR_NET = hiNetLiability(hiReturn());

describe("HI food/excise credit physical-presence gate (P2-2)", () => {
  it("2025 reproducer: part-year filer with 200 resident days gets $0 (not $220 prorated)", () => {
    expect(hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", residentDays: 200, apportionmentRatio: 1 }]))).toBe(
      HI_FULL_YEAR_NET + 22_000,
    );
    const result = calculateReturn(hiReturn([{ state: "HI", residency: "part_year", residentDays: 200, apportionmentRatio: 1 }]));
    expect(result.stateReturns![0]!.refundableCreditsCents ?? 0).toBe(0);
  });

  it("full-year and >9-month part-year filers keep the full $220 single credit", () => {
    expect(hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", residentDays: 300, apportionmentRatio: 1 }]))).toBe(
      HI_FULL_YEAR_NET,
    );
    expect(hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", residentDays: 365, apportionmentRatio: 1 }]))).toBe(
      HI_FULL_YEAR_NET,
    );
    expect(calculateReturn(hiReturn()).state.lines.find((line) => line.line === "FE")!.amountCents).toBe(22_000);
  });

  it("boundary: 273 days in 2025 fails, 274 days passes (more than 9 months)", () => {
    expect(hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", residentDays: 273, apportionmentRatio: 1 }]))).toBe(
      HI_FULL_YEAR_NET + 22_000,
    );
    expect(hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", residentDays: 274, apportionmentRatio: 1 }]))).toBe(
      HI_FULL_YEAR_NET,
    );
  });

  it("move dates and residentMonths apply the same 9-month rule", () => {
    expect(
      hiNetLiability(
        hiReturn([{ state: "HI", residency: "part_year", startDate: "2025-01-01", endDate: "2025-07-19", apportionmentRatio: 1 }]),
      ),
    ).toBe(HI_FULL_YEAR_NET + 22_000);
    expect(
      hiNetLiability(
        hiReturn([{ state: "HI", residency: "part_year", startDate: "2025-01-01", endDate: "2025-10-31", apportionmentRatio: 1 }]),
      ),
    ).toBe(HI_FULL_YEAR_NET);
    expect(hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", residentMonths: 9, apportionmentRatio: 1 }]))).toBe(
      HI_FULL_YEAR_NET + 22_000,
    );
    expect(hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", residentMonths: 10, apportionmentRatio: 1 }]))).toBe(
      HI_FULL_YEAR_NET,
    );
  });

  it("nonresidents get $0 even at a 100% income ratio", () => {
    expect(hiNetLiability(hiReturn([{ state: "HI", residency: "nonresident", residentDays: 365, apportionmentRatio: 1 }]))).toBe(
      HI_FULL_YEAR_NET + 22_000,
    );
    const result = calculateReturn(hiReturn([{ state: "HI", residency: "nonresident", apportionmentRatio: 1 }]));
    expect(result.stateReturns![0]!.refundableCreditsCents ?? 0).toBe(0);
  });

  it("absent presence evidence on a part-year entry fails closed with a warning (never an invariant)", () => {
    const result = calculateReturn(hiReturn([{ state: "HI", residency: "part_year", apportionmentRatio: 1 }]));
    expect(hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", apportionmentRatio: 1 }]))).toBe(HI_FULL_YEAR_NET + 22_000);
    expect(codes(result.stateReturns![0]!.warnings)).toContain("HI_FOOD_EXCISE_PRESENCE_REQUIRED");
    expect(codes(result.invariants)).not.toContain("HI_FOOD_EXCISE_PRESENCE_REQUIRED");
    expect(result.stateReturns![0]!.refundableCreditsCents ?? 0).toBe(0);
  });

  it("qualifying part-year HI filer (300 days, 0.82 ratio) receives the full unprorated $220 N-311 credit", () => {
    const eligible = hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", residentDays: 300, apportionmentRatio: 0.82 }]));
    const ineligible = hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", residentDays: 200, apportionmentRatio: 0.82 }]));
    expect(ineligible - eligible).toBe(22_000);
  });

  it("property: presence days at or below 273 yield $0; 274 or more yield the full tier credit", () => {
    runProperty({
      name: "HI N-311 presence threshold",
      runs: 40,
      baseSeed: 0x4849_0900,
      generate: (rng) => ({ days: rng.int(0, 365) }),
      check: ({ days }) => {
        const net = hiNetLiability(hiReturn([{ state: "HI", residency: "part_year", residentDays: days, apportionmentRatio: 1 }]));
        expect(net).toBe(days >= 274 ? HI_FULL_YEAR_NET : HI_FULL_YEAR_NET + 22_000);
      },
    });
  });
});

function wiReturn(spouseState: string, spouseWagesCents: number, ratio: number, primaryWagesCents = 2_500_000): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfj",
    state: "WI",
    roundingMode: "wholeDollar",
    w2s: [w2("wp", "primary", "WI", primaryWagesCents), w2("ws", "spouse", spouseState, spouseWagesCents)],
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 20_000_000, box3UsTreasuryInterestCents: 0 }],
    partYearStates: [{ state: "WI", residency: "part_year", apportionmentRatio: ratio }],
  };
}

function wiRow(input: TaxReturnInputDraft) {
  return calculateReturn(input).stateReturns![0]!;
}

function wiCreditsLine(input: TaxReturnInputDraft): number {
  return wiRow(input).lines.find((line) => line.line === "Credits")!.amountCents;
}

describe("WI married couple credit on WI-sourced spouse earnings (P2-3)", () => {
  it("2025 reproducer: $25,000 WI wages each at a 50% household ratio yields the full $480 credit (not $240)", () => {
    expect(wiCreditsLine(wiReturn("WI", 2_500_000, 0.5))).toBe(48_000);
  });

  it("credit does not change when only the household apportionment ratio changes", () => {
    for (const ratio of [0.25, 0.5, 0.75]) {
      expect(wiCreditsLine(wiReturn("WI", 2_500_000, ratio))).toBe(48_000);
    }
  });

  it("lesser-earning spouse's WI wages drive the credit: 3% of $10,000 is $300", () => {
    expect(wiCreditsLine(wiReturn("WI", 1_000_000, 0.5))).toBe(30_000);
  });

  it("a spouse with only non-WI wages earns no WI married couple credit", () => {
    expect(wiCreditsLine(wiReturn("MN", 2_500_000, 0.5))).toBe(0);
  });

  it("WI W-2 Box 16 wages (not total Box 1) measure WI-sourced earnings", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "WI",
      roundingMode: "wholeDollar",
      w2s: [w2("wp", "primary", "WI", 2_500_000, 1_000_000), w2("ws", "spouse", "WI", 2_500_000, 1_000_000)],
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 20_000_000, box3UsTreasuryInterestCents: 0 }],
      partYearStates: [{ state: "WI", residency: "part_year", apportionmentRatio: 0.5 }],
    };
    expect(wiCreditsLine(input)).toBe(30_000);
  });

  it("unattributed earnings fall back to the apportionment ratio", () => {
    const input = wiReturn("", 5_000_000, 0.5, 5_000_000);
    expect(wiCreditsLine(input)).toBe(48_000);
  });

  it("property: WI married couple credit is invariant to the household ratio and monotonic in lesser WI spouse wages", () => {
    const oracleCases = [
      [0, 0],
      [500_000, 15_000],
      [1_000_000, 30_000],
      [1_600_000, 48_000],
      [2_500_000, 48_000],
      [4_000_000, 48_000],
    ] as const;
    runProperty({
      name: "WI married couple credit on WI earnings",
      runs: 30,
      baseSeed: 0x5749_0300,
      generate: (rng) => ({ pair: rng.pick(oracleCases), ratioBp: rng.int(2_000, 9_000) }),
      check: ({ pair: [spouseWagesCents, expected], ratioBp }) => {
        const credits = wiCreditsLine(wiReturn("WI", spouseWagesCents, ratioBp / 10_000));
        expect(credits).toBe(expected);
      },
    });
  });
});

function paDependent() {
  return {
    firstName: "Child",
    lastName: "Tester",
    relationship: "child" as const,
    qualifyingChildUnder17: true,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  };
}

function paReturn(opts: {
  filingStatus: FilingStatus;
  paWagesCents: number;
  otherWagesCents: number;
  residency: "part_year" | "nonresident";
  dependents?: number;
}): TaxReturnInputDraft {
  const deps = opts.dependents ?? 0;
  return {
    taxYear: 2025,
    filingStatus: opts.filingStatus,
    state: "PA",
    roundingMode: "wholeDollar",
    w2s: [
      w2("wp", "primary", "PA", opts.paWagesCents),
      ...(opts.otherWagesCents > 0 ? [w2("wo", "primary", "NJ", opts.otherWagesCents)] : []),
    ],
    ...(deps > 0
      ? {
          federalDependentCredits: {
            primaryTin: "work_ssn" as const,
            specialSituations: false,
            dependents: Array.from({ length: deps }, paDependent),
          },
        }
      : {}),
    partYearStates: [{ state: "PA", residency: opts.residency, stateSourceIncomeCents: opts.paWagesCents }],
  } as TaxReturnInputDraft;
}

describe("PA Schedule SP tax forgiveness on NRH returns (P2-4)", () => {
  it("2025 reproducer: part-year and nonresident HoH with $12,000 worldwide / $6,000 PA wages owes $0 (not $184.00)", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      const row = calculateReturn(
        paReturn({ filingStatus: "hoh", paWagesCents: 600_000, otherWagesCents: 600_000, residency, dependents: 1 }),
      ).stateReturns![0]!;
      expect(row.totalTaxCents).toBe(0);
      expect(row.lines.find((line) => line.line === "SP")!.amountCents).toBe(18_400);
    }
  });

  it("worldwide income, not PA-source income, sets the percentage: $30,000 worldwide earns no forgiveness on $6,000 PA wages", () => {
    const row = calculateReturn(
      paReturn({ filingStatus: "hoh", paWagesCents: 600_000, otherWagesCents: 2_400_000, residency: "part_year", dependents: 1 }),
    ).stateReturns![0]!;
    expect(row.totalTaxCents).toBe(18_400);
    expect(row.lines.find((line) => line.line === "SP")).toBeUndefined();
  });

  it("partial forgiveness: MFJ $14,000 worldwide ($13,000 base) forgives 60% of the PA tax", () => {
    const row = calculateReturn(
      paReturn({ filingStatus: "mfj", paWagesCents: 600_000, otherWagesCents: 800_000, residency: "nonresident" }),
    ).stateReturns![0]!;
    expect(row.lines.find((line) => line.line === "SP")!.amountCents).toBe(11_000);
    expect(row.totalTaxCents).toBe(7_400);
  });

  it("property: forgiveness follows worldwide eligibility income for HoH with one dependent", () => {
    runProperty({
      name: "PA Schedule SP worldwide percentage",
      runs: 30,
      baseSeed: 0x5041_0c00,
      generate: (rng) => ({ eligible: rng.bool(), otherDollars: rng.int(19_000, 60_000) }),
      check: ({ eligible, otherDollars }) => {
        const otherWagesCents = eligible ? rngOtherUnderLimit(otherDollars) : otherDollars * 100;
        const row = calculateReturn(
          paReturn({ filingStatus: "hoh", paWagesCents: 600_000, otherWagesCents, residency: "part_year", dependents: 1 }),
        ).stateReturns![0]!;
        if (eligible) {
          expect(row.totalTaxCents).toBe(0);
        } else {
          expect(row.totalTaxCents).toBe(18_400);
        }
      },
    });
  });
});

function rngOtherUnderLimit(otherDollars: number): number {
  return Math.min(otherDollars, 10_000) * 100;
}
