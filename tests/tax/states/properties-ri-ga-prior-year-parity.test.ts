import { describe, expect, it } from "vitest";
import { type FilingStatus, type RoundingMode, TAX_YEARS, type TaxReturnInputDraft, type TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const dollars = (amount: number): number => Math.round(amount * 100);

function roundPercentOfCents(baseCents: number, pct: bigint, mode: RoundingMode): number {
  const num = BigInt(baseCents) * pct;
  if (mode === "wholeDollar") {
    return Number(((num + 5_000n) / 10_000n) * 100n);
  }
  return Number((num + 50n) / 100n);
}

function lineCents(result: ReturnType<typeof calculateReturn>, lineId: string): number {
  return result.state.lines.find((row) => row.line === lineId)?.amountCents ?? 0;
}

function lineLabel(result: ReturnType<typeof calculateReturn>, lineId: string): string {
  return result.state.lines.find((row) => row.line === lineId)?.label ?? "";
}

function riEitcDraft(
  taxYear: TaxYear,
  roundingMode: RoundingMode,
  wagesCents: number,
  qualifyingChildren: 0 | 1 | 2,
  eligible: boolean,
): TaxReturnInputDraft {
  const deps = Array.from({ length: qualifyingChildren }, (_, idx) => ({
    age: 5 + idx * 3,
    qualifyingChildUnder17: true,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  }));
  return {
    taxYear,
    filingStatus: qualifyingChildren > 0 ? "hoh" : "single",
    state: "RI",
    roundingMode,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Ocean State Co",
        state: "RI",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
    earnedIncomeCredit: {
      qualifyingChildrenCount: qualifyingChildren,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: eligible,
    },
    ...(qualifyingChildren > 0 ? { federalDependentCredits: { primaryTin: "work_ssn", dependents: deps } } : {}),
  };
}

function gaDraft(
  taxYear: TaxYear,
  status: FilingStatus,
  wagesCents: number,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: status,
    state: "GA",
    roundingMode: "cents",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Peach State Co",
        state: "GA",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
    ...overrides,
  };
}

function gaPre2024BaseDeductionCents(status: FilingStatus, qss: boolean): number {
  if (qss) return dollars(5_400);
  if (status === "mfj") return dollars(7_100);
  if (status === "mfs") return dollars(3_550);
  return dollars(5_400);
}

function gaPre2024PersonalExemptionCents(status: FilingStatus, qss: boolean): number {
  if (qss) return dollars(2_700);
  if (status === "mfj") return dollars(7_400);
  if (status === "mfs") return dollars(3_700);
  return dollars(2_700);
}

describe("RI prior-year EITC statutory rate (R.I. Gen. Laws 44-30-2.6 / ADV 2023-13)", () => {
  it("applies 15% of federal EITC for 2022-2023 and 16% for 2024-2026 across rounding modes", () => {
    const netLiability = (r: ReturnType<typeof calculateReturn>): number => r.state.totalTaxCents - (r.state.refundableCreditsCents ?? 0);

    runProperty({
      name: "RI EITC rate parity 2022-2026",
      runs: 80,
      baseSeed: 0x5249_2023,
      generate: (rng) => {
        const qualifyingChildren = rng.pick([0, 1, 2] as const);
        return {
          taxYear: rng.pick(TAX_YEARS),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          qualifyingChildren,
          wagesCents: qualifyingChildren === 0 ? rng.cents(7_000, 12_000) : rng.cents(14_000, 26_000),
        };
      },
      check: ({ taxYear, roundingMode, qualifyingChildren, wagesCents }) => {
        const withEitc = calculateReturn(riEitcDraft(taxYear, roundingMode, wagesCents, qualifyingChildren, true));
        const withoutEitc = calculateReturn(riEitcDraft(taxYear, roundingMode, wagesCents, qualifyingChildren, false));
        expect(withEitc.invariants).toEqual([]);
        const fedEic = withEitc.federal.earnedIncomeCreditCents ?? 0;
        expect(fedEic).toBeGreaterThan(0);
        const expectedPct = taxYear <= 2023 ? 15n : 16n;
        const expectedRiEitc = roundPercentOfCents(fedEic, expectedPct, roundingMode);
        expect(lineCents(withEitc, "14b")).toBe(expectedRiEitc);
        expect(lineLabel(withEitc, "14b")).toContain(`(${expectedPct}%)`);
        expect(netLiability(withoutEitc) - netLiability(withEitc)).toBe(expectedRiEitc);
      },
    });
  });

  it("holds RI EITC rate constant at 15% from 2022 to 2023 and steps to 16% in 2024", () => {
    for (const mode of ["cents", "wholeDollar"] as const) {
      const r2022 = calculateReturn(riEitcDraft(2022, mode, dollars(18_000), 1, true));
      const r2023 = calculateReturn(riEitcDraft(2023, mode, dollars(18_000), 1, true));
      const r2024 = calculateReturn(riEitcDraft(2024, mode, dollars(18_000), 1, true));
      expect(lineCents(r2022, "14b")).toBe(roundPercentOfCents(r2022.federal.earnedIncomeCreditCents ?? 0, 15n, mode));
      expect(lineCents(r2023, "14b")).toBe(roundPercentOfCents(r2023.federal.earnedIncomeCreditCents ?? 0, 15n, mode));
      expect(lineCents(r2024, "14b")).toBe(roundPercentOfCents(r2024.federal.earnedIncomeCreditCents ?? 0, 16n, mode));
    }
  });
});

describe("GA 2022-2023 Form 500 Line 11b additional $1,300 standard deduction for 65+ or blind", () => {
  it("adds $1,300 per eligible 65+/blind box in 2022-2023 only for standard deduction filers and drops it in 2024-2026", () => {
    const modes = [
      { status: "single" as const, qss: false },
      { status: "hoh" as const, qss: false },
      { status: "mfs" as const, qss: false },
      { status: "mfj" as const, qss: false },
      { status: "mfj" as const, qss: true },
    ];

    runProperty({
      name: "GA Line 11b additional standard deduction",
      runs: 100,
      baseSeed: 0x4741_11b0,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filing: rng.pick(modes),
        wagesCents: rng.int(40_000, 120_000) * 100,
        primary65: rng.bool(),
        spouse65: rng.bool(),
        primaryBlind: rng.bool(),
        spouseBlind: rng.bool(),
      }),
      check: ({ taxYear, filing, wagesCents, primary65, spouse65, primaryBlind, spouseBlind }) => {
        const isJoint = filing.status === "mfj" && !filing.qss;
        const result = calculateReturn(
          gaDraft(taxYear, filing.status, wagesCents, {
            qualifyingSurvivingSpouse: filing.qss,
            primaryAge: primary65 ? 65 : 45,
            ...(isJoint || filing.status === "mfs" ? { spouseAge: spouse65 ? 65 : 45 } : {}),
            primaryBlind,
            spouseBlind,
          }),
        );
        expect(result.invariants).toEqual([]);

        if (taxYear <= 2023) {
          const boxCount = (primary65 ? 1 : 0) + (primaryBlind ? 1 : 0) + (isJoint && spouse65 ? 1 : 0) + (isJoint && spouseBlind ? 1 : 0);
          const expectedAdditionalDed = boxCount * dollars(1_300);
          const expectedRetExclusion = primary65 ? dollars(4_000) : 0;
          const expectedTaxable = Math.max(
            0,
            wagesCents -
              gaPre2024BaseDeductionCents(filing.status, filing.qss) -
              gaPre2024PersonalExemptionCents(filing.status, filing.qss) -
              expectedAdditionalDed -
              expectedRetExclusion,
          );
          expect(result.state.taxableIncomeCents).toBe(expectedTaxable);
        } else {
          const blindResult = calculateReturn(
            gaDraft(taxYear, filing.status, wagesCents, {
              qualifyingSurvivingSpouse: filing.qss,
              primaryAge: primary65 ? 65 : 45,
              ...(isJoint || filing.status === "mfs" ? { spouseAge: spouse65 ? 65 : 45 } : {}),
              primaryBlind: false,
              spouseBlind: false,
            }),
          );
          expect(result.state.taxableIncomeCents).toBe(blindResult.state.taxableIncomeCents);
        }
      },
    });
  });

  it("excludes Line 11b when itemizing and includes Line 11b in Schedule 3 part-year proration and age-65 flag fallback", () => {
    const itemizedScheduleA = {
      stateAndLocalTaxesCents: 0,
      mortgageInterestCents: dollars(24_000),
      realEstateTaxesCents: dollars(8_000),
      charitableCashCents: dollars(6_000),
    };
    for (const taxYear of [2022, 2023] as const) {
      const itemBase = calculateReturn(gaDraft(taxYear, "mfj", dollars(120_000), { scheduleA: itemizedScheduleA }));
      const itemBlind = calculateReturn(
        gaDraft(taxYear, "mfj", dollars(120_000), { scheduleA: itemizedScheduleA, primaryBlind: true, spouseBlind: true }),
      );
      expect(itemBlind.state.taxableIncomeCents).toBe(itemBase.state.taxableIncomeCents);

      const mfsSpouseOnly = calculateReturn(gaDraft(taxYear, "mfs", dollars(60_000), { primaryAge: 45, spouseAge: 70, spouseBlind: true }));
      const mfsPlain = calculateReturn(gaDraft(taxYear, "mfs", dollars(60_000), { primaryAge: 45, spouseAge: 45 }));
      expect(mfsSpouseOnly.state.taxableIncomeCents).toBe(mfsPlain.state.taxableIncomeCents);

      const flagSenior = calculateReturn(gaDraft(taxYear, "single", dollars(60_000), { obbbDeductions: { primaryAge65OrOlder: true } }));
      const under65 = calculateReturn(gaDraft(taxYear, "single", dollars(60_000), { primaryAge: 45 }));
      expect(under65.state.taxableIncomeCents - flagSenior.state.taxableIncomeCents).toBe(dollars(5_300));

      const pyBase = calculateReturn(
        gaDraft(taxYear, "mfj", dollars(100_000), { partYearStates: [{ state: "GA", residency: "part_year", apportionmentRatio: 0.5 }] }),
      );
      const pyBlindBoth = calculateReturn(
        gaDraft(taxYear, "mfj", dollars(100_000), {
          primaryBlind: true,
          spouseBlind: true,
          partYearStates: [{ state: "GA", residency: "part_year", apportionmentRatio: 0.5 }],
        }),
      );
      const pyBaseRow = pyBase.stateReturns?.[0] ?? pyBase.state;
      const pyBlindRow = pyBlindBoth.stateReturns?.[0] ?? pyBlindBoth.state;
      expect(
        (pyBlindRow.lines.find((l) => l.line === "Sch 3 10")?.amountCents ?? 0) -
          (pyBaseRow.lines.find((l) => l.line === "Sch 3 10")?.amountCents ?? 0),
      ).toBe(dollars(2_600));
      expect(pyBaseRow.taxableIncomeCents - pyBlindRow.taxableIncomeCents).toBe(dollars(1_300));
    }
  });
});
