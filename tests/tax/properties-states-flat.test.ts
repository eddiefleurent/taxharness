import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type FilingStatus, TAX_YEARS, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const FLAT_STATES = ["IL", "GA", "MI", "AZ", "IN", "CO", "PA", "MA", "UT", "KY", "ID", "IA"] as const;

type FlatState = (typeof FLAT_STATES)[number];

const lot = (proceedsCents: number, costBasisCents: number, term: "short" | "long") => ({
  id: "lot",
  source: "1099-b" as const,
  broker: "Broker",
  description: "Stock",
  term,
  proceedsCents,
  costBasisCents,
});

const wageReturn = (
  state: FlatState,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  box1WagesCents: number,
  box17StateWithheldCents = 0,
  w2State: string = state,
): TaxReturnInputDraft => ({
  taxYear,
  filingStatus,
  state,
  roundingMode: "cents",
  w2s: [
    { id: "w2", owner: "primary", employer: "Employer", state: w2State, box1WagesCents, box2FedWithheldCents: 0, box17StateWithheldCents },
  ],
});

const moneyFields = (result: TaxCalculationResult): number[] => {
  const state = result.state;
  return [
    state.taxableIncomeCents,
    state.totalTaxCents,
    state.withholdingCents,
    state.estimatedPaymentsCents,
    state.refundCents,
    state.amountOwedCents,
    ...state.lines.map((line) => line.amountCents),
  ];
};

const assertCalculated = (result: TaxCalculationResult, state: FlatState): void => {
  expect(result.state).toMatchObject({ code: state, status: "calculated" });
  expect(result.state.formName).toEqual(expect.any(String));
  for (const cents of moneyFields(result)) expect(Number.isSafeInteger(cents)).toBe(true);
  expect(result.state.totalTaxCents).toBeGreaterThanOrEqual(0);
  expect(result.state.taxableIncomeCents).toBeGreaterThanOrEqual(0);
  expect(result.state.refundCents - result.state.amountOwedCents).toBe(
    result.state.withholdingCents + (result.state.refundableCreditsCents ?? 0) - result.state.totalTaxCents,
  );
  expect(result.state.estimatedPaymentsCents).toBe(0);
  const invariantCodes = new Set(result.invariants.map((item) => item.code));
  for (const warning of result.state.warnings) expect(invariantCodes.has(warning.code)).toBe(false);
};

describe("Flat-rate states", () => {
  it("ST-F1: every flat state, year, and status stays integral, monotonic, and Treasury-exempt", () => {
    for (const state of FLAT_STATES) {
      for (const taxYear of TAX_YEARS) {
        for (const filingStatus of FILING_STATUSES) {
          runProperty({
            name: `ST-F1 ${state} ${taxYear} ${filingStatus}`,
            runs: 6,
            baseSeed: (0xf1_0000 + taxYear * 17 + filingStatus.charCodeAt(0) + state.charCodeAt(0) * 257 + state.charCodeAt(1)) >>> 0,
            generate: (rng: SeededRng) => ({
              wagesCents: rng.int(0, 80_000_000),
              extraCents: rng.int(0, 20_000_000),
              interestCents: rng.int(100_000, 5_000_000),
              withheldCents: rng.int(0, 2_000_000),
              lossCents: rng.int(0, 5_000_000),
              roundingMode: rng.bool() ? ("wholeDollar" as const) : ("cents" as const),
            }),
            check: ({ wagesCents, extraCents, interestCents, withheldCents, lossCents, roundingMode }) => {
              const base: TaxReturnInputDraft = {
                ...wageReturn(state, taxYear, filingStatus, wagesCents, withheldCents),
                roundingMode,
                form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: interestCents, box3UsTreasuryInterestCents: 0 }],
              };
              const low = calculateReturn(base);
              const high = calculateReturn({ ...base, w2s: [{ ...base.w2s![0]!, box1WagesCents: wagesCents + extraCents }] });
              const shifted = calculateReturn({
                ...base,
                form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 0, box3UsTreasuryInterestCents: interestCents }],
              });
              const blank = calculateReturn({ ...base, w2s: [{ ...base.w2s![0]!, state: "" }] });
              const other = calculateReturn({ ...base, w2s: [{ ...base.w2s![0]!, state: "NC" }] });
              assertCalculated(low, state);
              const roundingUnit = roundingMode === "wholeDollar" ? 100 : 1;
              expect(low.state.withholdingCents).toBe(Math.round(withheldCents / roundingUnit) * roundingUnit);
              expect(low.state.totalTaxCents % roundingUnit).toBe(0);
              expect(high.state.totalTaxCents).toBeGreaterThanOrEqual(low.state.totalTaxCents);
              if (low.state.totalTaxCents > 0) {
                expect(shifted.state.totalTaxCents).toBeLessThan(low.state.totalTaxCents);
              } else {
                expect(shifted.state.totalTaxCents).toBe(0);
              }
              expect(blank.state.withholdingCents).toBe(0);
              expect(blank.warnings.map((warning) => warning.code)).not.toContain("STATE_W2_STATE_MISMATCH");
              expect(other.state.withholdingCents).toBe(0);
              expect(other.warnings.map((warning) => warning.code)).toContain("STATE_W2_STATE_MISMATCH");
              expect(other.invariants.map((item) => item.code)).not.toContain("STATE_W2_STATE_MISMATCH");
              if (state === "IN") {
                expect(low.warnings.map((warning) => warning.code)).toContain("IN_COUNTY_INCOME_TAX_NOT_INCLUDED");
                expect(low.invariants.map((item) => item.code)).not.toContain("IN_COUNTY_INCOME_TAX_NOT_INCLUDED");
              }
              if (state === "PA") {
                expect(low.warnings.map((warning) => warning.code)).toContain("PA_LOCAL_EIT_NOT_INCLUDED");
                expect(low.invariants.map((item) => item.code)).not.toContain("PA_LOCAL_EIT_NOT_INCLUDED");
                const withLoss = calculateReturn({ ...base, capitalLots: [lot(0, lossCents, "short")] });
                expect(withLoss.state.totalTaxCents).toBe(low.state.totalTaxCents);
              }
            },
          });
        }
      }
    }
  }, 15_000);

  it("ST-F2: statutory wage-only tax matches the enacted rate, deduction, and bracket", () => {
    const cases: readonly [FlatState, TaxYear, FilingStatus, number, number][] = [
      ["IL", 2022, "single", 5_000_000, 235_496],
      ["IL", 2025, "single", 5_000_000, 233_393],
      ["IL", 2025, "mfj", 5_000_000, 219_285],
      ["GA", 2022, "single", 2_000_000, 51_175],
      ["GA", 2025, "single", 5_000_000, 197_220],
      ["GA", 2025, "mfj", 5_000_000, 134_940],
      ["GA", 2026, "single", 5_000_000, 174_650],
      ["MI", 2023, "single", 5_000_000, 180_630],
      ["MI", 2025, "single", 5_000_000, 187_850],
      ["MI", 2026, "single", 5_000_000, 187_425],
      ["AZ", 2022, "single", 5_000_000, 98_088],
      ["AZ", 2025, "single", 5_000_000, 85_625],
      ["IN", 2025, "single", 5_000_000, 147_000],
      ["IN", 2026, "single", 5_000_000, 144_550],
      ["CO", 2024, "single", 5_000_000, 132_750],
      ["CO", 2025, "single", 5_000_000, 148_800],
      ["PA", 2025, "single", 5_000_000, 153_500],
      ["MA", 2025, "single", 5_000_000, 218_000],
      ["UT", 2025, "single", 5_000_000, 171_823],
      ["UT", 2026, "single", 5_000_000, 166_595],
      ["KY", 2025, "single", 5_000_000, 186_920],
      ["KY", 2025, "mfj", 5_000_000, 186_920],
      ["KY", 2026, "single", 5_000_000, 163_240],
      ["ID", 2024, "single", 5_000_000, 163_990],
      ["ID", 2025, "single", 5_000_000, 141_527],
      ["IA", 2023, "single", 5_000_000, 173_135],
      ["IA", 2024, "single", 5_000_000, 167_848],
      ["IA", 2025, "single", 5_000_000, 126_150],
    ];
    for (const [state, taxYear, filingStatus, wagesCents, expected] of cases) {
      expect(calculateReturn(wageReturn(state, taxYear, filingStatus, wagesCents)).state.totalTaxCents).toBe(expected);
    }
  });

  it("ST-F3: Pennsylvania taxes net gains and floors a net capital loss at zero", () => {
    const base = wageReturn("PA", 2024, "mfj", 4_000_000);
    expect(calculateReturn(base).state.totalTaxCents).toBe(122_800);
    expect(calculateReturn({ ...base, capitalLots: [lot(0, 500_000, "short")] }).state.totalTaxCents).toBe(122_800);
    expect(calculateReturn({ ...base, capitalLots: [lot(500_000, 0, "long")] }).state.totalTaxCents).toBe(138_150);
    expect(
      calculateReturn({ taxYear: 2026, filingStatus: "hoh", state: "PA", capitalLots: [lot(0, 1_000_000, "long")] }).state.totalTaxCents,
    ).toBe(0);
  });

  it("ST-F4: Massachusetts taxes short-term gains above the flat rate and adds the surtax only after 2022", () => {
    const gain = (amountCents: number, term: "short" | "long") =>
      calculateReturn({ taxYear: 2025, filingStatus: "single", state: "MA", capitalLots: [lot(amountCents, 0, term)] }).state.totalTaxCents;
    expect(gain(2_000_000, "short")).toBe(132_600);
    expect(gain(2_000_000, "long")).toBe(78_000);
    expect(gain(1_000_000, "short")).toBe(20_000);
    expect(gain(1_000_000, "long")).toBe(20_000);
    expect(calculateReturn(wageReturn("MA", 2022, "single", 120_000_000)).state.totalTaxCents).toBe(5_968_000);
    expect(calculateReturn(wageReturn("MA", 2023, "single", 120_000_000)).state.totalTaxCents).toBe(6_742_400);
    expect(calculateReturn(wageReturn("MA", 2023, "mfs", 120_000_000)).state.totalTaxCents).toBeGreaterThan(
      calculateReturn(wageReturn("MA", 2022, "mfs", 120_000_000)).state.totalTaxCents,
    );
  });

  it("ST-F4b: Massachusetts No Tax Status and Limited Income Credit apply for single, MFJ, and HoH but exclude MFS", () => {
    const ntsThresholds = { single: 800_000, hoh: 1_440_000, mfj: 1_640_000 } as const;
    const exemptions = { single: 440_000, mfs: 440_000, hoh: 680_000, mfj: 880_000 } as const;
    const roundRate = (baseCents: number, num: number, den: number, mode: "cents" | "wholeDollar") => {
      const scaled = Math.round((baseCents * num) / den);
      return mode === "wholeDollar" ? Math.round(scaled / 100) * 100 : scaled;
    };
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        runProperty({
          name: `ST-F4b MA NTS/LIC ${taxYear} ${filingStatus}`,
          runs: 25,
          baseSeed: (0xf4_0000 + taxYear * 13 + filingStatus.charCodeAt(0)) >>> 0,
          generate: (rng: SeededRng) => ({
            wagesCents: rng.int(0, 2_500_000),
            stcgCents: rng.bool() ? rng.int(0, 1_500_000) : 0,
            treasuryCents: rng.bool() ? rng.int(0, 500_000) : 0,
            roundingMode: rng.bool() ? ("wholeDollar" as const) : ("cents" as const),
          }),
          check: ({ wagesCents, stcgCents, treasuryCents, roundingMode }) => {
            const result = calculateReturn({
              taxYear,
              filingStatus,
              state: "MA",
              roundingMode,
              w2s: [{ id: "w2", owner: "primary", employer: "Employer", state: "MA", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
              form1099Ints:
                treasuryCents > 0
                  ? [{ id: "int", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }]
                  : [],
              capitalLots: stcgCents > 0 ? [lot(stcgCents, 0, "short")] : [],
            });
            const unit = roundingMode === "wholeDollar" ? 100 : 1;
            const roundLine = (cents: number) => Math.round(cents / unit) * unit;
            const maAgiCents = Math.max(0, result.federal.agiCents - roundLine(treasuryCents));
            const ficaCents = Math.min(
              200_000,
              roundRate(wagesCents, 62_000, 1_000_000, roundingMode) + roundRate(wagesCents, 14_500, 1_000_000, roundingMode),
            );
            const afterExemption = Math.max(0, maAgiCents - exemptions[filingStatus] - ficaCents);
            const partA = Math.min(roundLine(stcgCents), afterExemption);
            const partB = afterExemption - partA;
            const stRate = taxYear === 2022 ? 120_000 : 85_000;
            const regularTax = roundRate(partB, 50_000, 1_000_000, roundingMode) + roundRate(partA, stRate, 1_000_000, roundingMode);
            if (filingStatus === "mfs") {
              expect(result.state.totalTaxCents).toBe(regularTax);
              return;
            }
            const threshold = ntsThresholds[filingStatus];
            const ceiling = Math.round(threshold * 1.75);
            if (maAgiCents <= threshold) {
              expect(result.state.totalTaxCents).toBe(0);
            } else if (maAgiCents <= ceiling) {
              const capTax = roundRate(maAgiCents - threshold, 100_000, 1_000_000, roundingMode);
              expect(result.state.totalTaxCents).toBe(Math.min(regularTax, capTax));
              expect(result.state.totalTaxCents).toBeLessThanOrEqual(capTax);
            } else {
              expect(result.state.totalTaxCents).toBe(regularTax);
            }
          },
        });
      }
      expect(calculateReturn(wageReturn("MA", taxYear, "mfs", 800_000)).state.totalTaxCents).toBe(14_940);
      expect(calculateReturn(wageReturn("MA", taxYear, "single", 800_000)).state.totalTaxCents).toBe(0);
      expect(calculateReturn(wageReturn("MA", taxYear, "mfj", 1_640_000)).state.totalTaxCents).toBe(0);
      expect(calculateReturn(wageReturn("MA", taxYear, "hoh", 1_440_000)).state.totalTaxCents).toBe(0);
    }
    for (const [status, ceiling, capped, uncapped] of [
      ["single", 1_400_000, 60_000, 81_600],
      ["mfj", 2_870_000, 123_000, 169_150],
      ["hoh", 2_520_000, 108_000, 156_400],
    ] as const) {
      const atCeiling = calculateReturn({ taxYear: 2025, filingStatus: status, state: "MA", capitalLots: [lot(ceiling, 0, "short")] });
      const aboveCeiling = calculateReturn({
        taxYear: 2025,
        filingStatus: status,
        state: "MA",
        capitalLots: [lot(ceiling + 1, 0, "short")],
      });
      expect(atCeiling.state.totalTaxCents).toBe(capped);
      expect(aboveCeiling.state.totalTaxCents).toBe(uncapped);
    }
  });

  it("ST-F5: Iowa starts with federal taxable income in 2023 and 2024", () => {
    for (const taxYear of [2023, 2024] as const) {
      for (const filingStatus of FILING_STATUSES) {
        runProperty({
          name: `ST-F5 IA ${taxYear} ${filingStatus}`,
          runs: 30,
          baseSeed: 0xf5_0000 + taxYear,
          generate: (rng: SeededRng) => ({ wagesCents: rng.int(4_000_000, 30_000_000), itemizedDeductionsCents: rng.int(0, 3_500_000) }),
          check: ({ wagesCents, itemizedDeductionsCents }) => {
            const result = calculateReturn({ ...wageReturn("IA", taxYear, filingStatus, wagesCents), itemizedDeductionsCents });
            expect(result.federal.taxableIncomeCents).toBeLessThan(result.federal.agiCents);
            expect(result.state.taxableIncomeCents).toBe(result.federal.taxableIncomeCents);
          },
        });
      }
    }
  });

  it("ST-F6: Pennsylvania excludes direct Treasury interest from an interest-only return", () => {
    for (const taxYear of TAX_YEARS) {
      for (const roundingMode of ["cents", "wholeDollar"] as const) {
        runProperty({
          name: `ST-F6 PA ${taxYear} ${roundingMode}`,
          runs: 30,
          baseSeed: 0xf6_0000 + taxYear,
          generate: (rng: SeededRng) => ({
            extraInterestCents: rng.bool() ? 0 : rng.int(1, 5_000_000),
            filingStatus: rng.pick(FILING_STATUSES),
          }),
          check: ({ extraInterestCents, filingStatus }) => {
            const base = { taxYear, filingStatus, state: "PA" as const, roundingMode };
            const deposit = { id: "interest", payer: "Bank", box1InterestCents: 0, box3UsTreasuryInterestCents: 2_000_000 };
            const treasury = calculateReturn({
              ...base,
              form1099Ints: [deposit, { ...deposit, id: "extra", box3UsTreasuryInterestCents: extraInterestCents }],
            });
            const bank = calculateReturn({
              ...base,
              form1099Ints: [{ id: deposit.id, payer: deposit.payer, box1InterestCents: 2_000_000 + extraInterestCents }],
            });
            expect(treasury.state).toMatchObject({ taxableIncomeCents: 0, totalTaxCents: 0 });
            expect(treasury.state.totalTaxCents).toBeLessThan(bank.state.totalTaxCents);
            expect(treasury.federal.agiCents).toBe(bank.federal.agiCents);
          },
        });
      }
    }
  });
});
