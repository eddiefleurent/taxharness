import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type FilingStatus, type StateCode, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const WEST_STATES = ["OR", "HI", "NM", "MT", "ND", "WV"] as const;
type WestState = (typeof WEST_STATES)[number];

const w2Return = (
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  state: WestState,
  wagesCents: number,
  withholdingCents = 0,
  treasuryCents = 0,
): TaxReturnInputDraft => ({
  taxYear,
  filingStatus,
  state,
  w2s: [
    {
      id: "w2",
      owner: "primary",
      employer: "Employer",
      state,
      box1WagesCents: wagesCents,
      box2FedWithheldCents: 0,
      box17StateWithheldCents: withholdingCents,
    },
  ],
  form1099Ints:
    treasuryCents > 0 ? [{ id: "int", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }] : [],
});

const taxOf = (input: TaxReturnInputDraft): number => calculateReturn(input).state.totalTaxCents;

const warningCodes = (state: StateCode, taxYear: TaxYear, filingStatus: FilingStatus): string[] =>
  calculateReturn(w2Return(taxYear, filingStatus, state as WestState, 8_000_000)).warnings.map((w) => w.code);

const lineAmount = (input: TaxReturnInputDraft, label: string): number =>
  calculateReturn(input).state.lines.find((line) => line.label === label)?.amountCents ?? 0;

describe("West six state support", () => {
  it("W6-1: every state, year, and filing status returns integer cents and an exact balance", () => {
    for (const state of WEST_STATES) {
      for (const taxYear of TAX_YEARS) {
        for (const filingStatus of FILING_STATUSES) {
          runProperty({
            name: `W6-1 ${state} ${taxYear} ${filingStatus}`,
            runs: 6,
            baseSeed: 0x6a_0001,
            generate: (rng) => ({
              wagesCents: rng.cents(0, 300_000),
              withholdingCents: rng.int(0, 2_000_000),
              treasuryCents: rng.cents(0, 50_000),
              wholeDollar: rng.bool(),
            }),
            check: ({ wagesCents, withholdingCents, treasuryCents, wholeDollar }) => {
              const result = calculateReturn({
                ...w2Return(taxYear, filingStatus, state, wagesCents, withholdingCents, treasuryCents),
                roundingMode: wholeDollar ? "wholeDollar" : "cents",
              });
              const { state: stateResult } = result;
              expect(stateResult.status).toBe("calculated");
              expect(stateResult.formName).not.toBeNull();
              for (const cents of [
                stateResult.taxableIncomeCents,
                stateResult.totalTaxCents,
                stateResult.withholdingCents,
                stateResult.refundCents,
                stateResult.amountOwedCents,
              ]) {
                expect(Number.isSafeInteger(cents)).toBe(true);
                expect(cents).toBeGreaterThanOrEqual(0);
              }
              expect(stateResult.totalTaxCents).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
              expect(stateResult.refundCents - stateResult.amountOwedCents).toBe(stateResult.withholdingCents - stateResult.totalTaxCents);
              expect(result.invariants).toEqual([]);
            },
          });
        }
      }
    }
  });

  it("W6-2: higher W-2 wages never decrease state tax", () => {
    for (const state of WEST_STATES) {
      for (const taxYear of TAX_YEARS) {
        for (const filingStatus of FILING_STATUSES) {
          runProperty({
            name: `W6-2 ${state} ${taxYear} ${filingStatus}`,
            runs: 6,
            baseSeed: 0x6a_0002,
            generate: (rng) => ({ lowCents: rng.cents(0, 400_000), increaseCents: rng.cents(1, 200_000) }),
            check: ({ lowCents, increaseCents }) => {
              const lowTax = taxOf(w2Return(taxYear, filingStatus, state, lowCents));
              const highTax = taxOf(w2Return(taxYear, filingStatus, state, lowCents + increaseCents));
              expect(highTax).toBeGreaterThanOrEqual(lowTax);
            },
          });
        }
      }
    }
  });

  it("W6-3: Treasury interest never increases state tax", () => {
    for (const state of WEST_STATES) {
      for (const taxYear of TAX_YEARS) {
        for (const filingStatus of FILING_STATUSES) {
          runProperty({
            name: `W6-3 ${state} ${taxYear} ${filingStatus}`,
            runs: 6,
            baseSeed: 0x6a_0003,
            generate: (rng) => ({ treasuryCents: rng.cents(1, 20_000) }),
            check: ({ treasuryCents }) => {
              const withoutTreasury = taxOf(w2Return(taxYear, filingStatus, state, 7_000_000));
              const withTreasury = taxOf(w2Return(taxYear, filingStatus, state, 7_000_000, 0, treasuryCents));
              expect(withTreasury).toBeLessThanOrEqual(withoutTreasury);
            },
          });
        }
      }
    }
  });

  it("W6-5: North Dakota taxes the bottom bracket at zero from 2023", () => {
    for (const filingStatus of FILING_STATUSES) {
      for (const taxYear of [2023, 2024, 2025, 2026] as const) {
        expect(taxOf(w2Return(taxYear, filingStatus, "ND", 2_000_000))).toBe(0);
      }
    }
    expect(taxOf(w2Return(2022, "single", "ND", 6_000_000))).toBeGreaterThan(0);
    expect(taxOf(w2Return(2023, "single", "ND", 5_500_000))).toBe(0);
  });

  it("W6-6: Oregon subtracts federal tax, caps it, and phases it out by AGI", () => {
    expect(lineAmount(w2Return(2025, "single", "OR", 10_000_000), "Federal tax liability subtraction")).toBe(850_000);
    expect(lineAmount(w2Return(2026, "single", "OR", 10_000_000), "Federal tax liability subtraction")).toBe(875_000);
    expect(lineAmount(w2Return(2025, "single", "OR", 12_500_000), "Federal tax liability subtraction")).toBe(680_000);
    expect(lineAmount(w2Return(2025, "single", "OR", 13_500_000), "Federal tax liability subtraction")).toBe(340_000);
    expect(lineAmount(w2Return(2025, "single", "OR", 30_000_000), "Federal tax liability subtraction")).toBe(0);
    expect(lineAmount(w2Return(2025, "mfj", "OR", 25_000_000), "Federal tax liability subtraction")).toBe(680_000);
    expect(lineAmount(w2Return(2025, "mfj", "OR", 29_000_000), "Federal tax liability subtraction")).toBe(0);
    expect(lineAmount(w2Return(2025, "mfs", "OR", 8_000_000), "Federal tax liability subtraction")).toBe(425_000);
    expect(lineAmount(w2Return(2025, "mfs", "OR", 14_500_000), "Federal tax liability subtraction")).toBe(0);
    expect(warningCodes("OR", 2025, "single")).not.toContain("OR_LOCAL_TAX_NOT_INCLUDED");
    expect(calculateReturn(w2Return(2025, "single", "OR", 20_000_000)).warnings.map((w) => w.code)).toContain("OR_LOCAL_TAX_NOT_INCLUDED");
    for (const state of ["HI", "NM", "MT", "ND", "WV"] as const) {
      expect(warningCodes(state, 2025, "single")).not.toContain("OR_LOCAL_TAX_NOT_INCLUDED");
    }
  });

  it("W6-7: West Virginia applies its 2023 and 2025 rate cuts", () => {
    const tax = (year: TaxYear) => taxOf(w2Return(year, "single", "WV", 8_000_000));
    expect(tax(2023)).toBeLessThan(tax(2022));
    expect(tax(2025)).toBeLessThan(tax(2024));
    expect(tax(2026)).toBeLessThan(tax(2025));
  });

  it("W6-8: Hawaii applies Act 46 standard deductions and the 2025 bracket widening", () => {
    expect(taxOf(w2Return(2024, "single", "HI", 2_000_000))).toBeLessThan(taxOf(w2Return(2023, "single", "HI", 2_000_000)));
    expect(taxOf(w2Return(2025, "single", "HI", 2_000_000))).toBeLessThan(taxOf(w2Return(2024, "single", "HI", 2_000_000)));
    expect(taxOf(w2Return(2026, "single", "HI", 2_000_000))).toBeLessThan(taxOf(w2Return(2025, "single", "HI", 2_000_000)));
  });

  it("W6-10: Oregon exemption credits use the year and filing status", () => {
    const credits = { 2022: 21_900, 2023: 23_600, 2024: 24_900, 2025: 25_600, 2026: 26_300 };
    for (const year of TAX_YEARS) {
      for (const status of FILING_STATUSES) {
        expect(lineAmount(w2Return(year, status, "OR", 5_000_000), "Oregon exemption credit")).toBe(
          credits[year] * (status === "mfj" ? 2 : 1),
        );
      }
    }
  });

  it("W6-11: Oregon federal subtraction excludes self-employment tax", () => {
    const caps: Record<TaxYear, number> = { 2022: 725_000, 2023: 780_000, 2024: 825_000, 2025: 850_000, 2026: 875_000 };
    const seOnly = calculateReturn({ ...w2Return(2025, "single", "OR", 0), scheduleCNetProfitCents: 1_200_000 });
    expect(seOnly.federal.seTaxCents).toBeGreaterThan(0);
    expect(seOnly.federal.totalTaxCents - seOnly.federal.seTaxCents).toBe(0);
    expect(seOnly.state.lines.find((line) => line.label === "Federal tax liability subtraction")?.amountCents).toBe(0);

    for (const year of TAX_YEARS) {
      for (const status of FILING_STATUSES) {
        const cap = status === "mfs" ? Math.round(caps[year] / 2) : caps[year];
        runProperty({
          name: `W6-11 ${year} ${status}`,
          runs: 20,
          baseSeed: 0x6a_0011,
          generate: (rng) => ({ profit: rng.cents(1_000, 90_000), wholeDollar: rng.bool() }),
          check: ({ profit, wholeDollar }) => {
            const result = calculateReturn({
              ...w2Return(year, status, "OR", 0),
              scheduleCNetProfitCents: profit,
              roundingMode: wholeDollar ? "wholeDollar" : "cents",
            });
            const federal = result.federal;
            const nonSeTax = Math.max(0, federal.totalTaxCents - federal.seTaxCents);
            const subtraction = result.state.lines.find((line) => line.label === "Federal tax liability subtraction")?.amountCents ?? -1;
            expect(federal.seTaxCents).toBeGreaterThan(0);
            expect(subtraction).toBe(Math.min(nonSeTax, cap));
          },
        });
      }
    }
  });

  it("W6-12: Montana HOH uses joint deduction bounds and one exemption", () => {
    for (const [year, minimum, maximum, exemption] of [
      [2022, 452_000, 1_018_000, 271_000],
      [2023, 492_000, 1_108_000, 296_000],
    ] as const) {
      for (const wages of [0, 3_500_000, 10_000_000]) {
        const input = w2Return(year, "hoh", "MT", wages);
        const deduction = lineAmount(input, "Montana standard deduction (Head of household)");
        expect(deduction).toBe(Math.min(maximum, Math.max(minimum, wages / 5)));
        expect(lineAmount(input, "Montana personal exemptions (1)")).toBe(exemption);
      }
    }
  });

  it("W6-13: Montana starting base and deductions reconcile to taxable income", () => {
    for (const year of TAX_YEARS) {
      for (const status of FILING_STATUSES) {
        runProperty({
          name: `W6-13 ${year} ${status}`,
          runs: 20,
          baseSeed: 0x6a_0013,
          generate: (rng) => ({ wages: rng.cents(0, 150_000), treasury: rng.cents(1, 30_000) }),
          check: ({ wages, treasury }) => {
            const result = calculateReturn(w2Return(year, status, "MT", wages, 0, treasury));
            const lines = result.state.lines;
            const amount = (id: string) => lines.find((line) => line.line === id)?.amountCents ?? 0;
            const starting = year >= 2024 ? result.federal.taxableIncomeCents : result.federal.agiCents;
            expect(amount("1")).toBe(starting);
            expect(amount("2")).toBe(treasury);
            expect(amount("TI")).toBe(Math.max(0, starting - treasury - amount("SD") - amount("EX")));
          },
        });
      }
    }
  });

  it("W6-14: Hawaii caps net long-term capital gains tax at 7.25% and never exceeds regular tax", () => {
    const capLot = (id: string, gainCents: number, term: "short" | "long") => ({
      id,
      source: "1099-b" as const,
      broker: "Broker",
      description: "Asset",
      term,
      proceedsCents: Math.max(0, gainCents),
      costBasisCents: Math.max(0, -gainCents),
    });
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        runProperty({
          name: `W6-14 HI 7.25% LTCG ${taxYear} ${filingStatus}`,
          runs: 15,
          baseSeed: (0x6a_1400 + taxYear * 19 + filingStatus.charCodeAt(0)) >>> 0,
          generate: (rng) => ({
            wagesCents: rng.cents(80_000, 250_000),
            ltcgCents: rng.cents(5_000, 300_000),
            treasuryCents: rng.bool() ? rng.cents(0, 30_000) : 0,
          }),
          check: ({ wagesCents, ltcgCents, treasuryCents }) => {
            const base = calculateReturn(w2Return(taxYear, filingStatus, "HI", wagesCents, 0, treasuryCents));
            const withLtcg = calculateReturn({
              ...w2Return(taxYear, filingStatus, "HI", wagesCents, 0, treasuryCents),
              capitalLots: [capLot("lt", ltcgCents, "long")],
            });
            const withStcg = calculateReturn({
              ...w2Return(taxYear, filingStatus, "HI", wagesCents, 0, treasuryCents),
              capitalLots: [capLot("st", ltcgCents, "short")],
            });
            expect(withLtcg.state.totalTaxCents).toBeLessThanOrEqual(withStcg.state.totalTaxCents);
            expect(withLtcg.state.totalTaxCents - base.state.totalTaxCents).toBeLessThanOrEqual(
              Math.round((ltcgCents * 72_500) / 1_000_000) + 1,
            );
            expect(withLtcg.state.totalTaxCents).toBeGreaterThanOrEqual(base.state.totalTaxCents);
          },
        });
      }
    }
    const pureLtcg = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "HI",
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "HI", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
      capitalLots: [capLot("lt", 20_000_000, "long")],
    });
    const ordinaryAtSameAgi = calculateReturn(w2Return(2025, "single", "HI", 40_000_000));
    expect(pureLtcg.state.totalTaxCents).toBeLessThan(ordinaryAtSameAgi.state.totalTaxCents);
    const wageOnly = calculateReturn(w2Return(2025, "single", "HI", 20_000_000)).state.totalTaxCents;
    expect(pureLtcg.state.totalTaxCents - wageOnly).toBe(1_450_000);
  });

  it("W6-15: North Dakota excludes 40% of net long-term capital gains from taxable income", () => {
    const capLot = (id: string, gainCents: number, term: "short" | "long") => ({
      id,
      source: "1099-b" as const,
      broker: "Broker",
      description: "Asset",
      term,
      proceedsCents: Math.max(0, gainCents),
      costBasisCents: Math.max(0, -gainCents),
    });
    for (const taxYear of TAX_YEARS) {
      for (const filingStatus of FILING_STATUSES) {
        runProperty({
          name: `W6-15 ND 40% LTCG ${taxYear} ${filingStatus}`,
          runs: 15,
          baseSeed: (0x6a_1500 + taxYear * 23 + filingStatus.charCodeAt(0)) >>> 0,
          generate: (rng) => ({
            wagesCents: rng.cents(50_000, 250_000),
            ltcgCents: rng.cents(10_000, 300_000),
            treasuryCents: rng.bool() ? rng.cents(0, 30_000) : 0,
          }),
          check: ({ wagesCents, ltcgCents, treasuryCents }) => {
            const withLtcg = calculateReturn({
              ...w2Return(taxYear, filingStatus, "ND", wagesCents, 0, treasuryCents),
              capitalLots: [capLot("lt", ltcgCents, "long")],
            });
            const withStcg = calculateReturn({
              ...w2Return(taxYear, filingStatus, "ND", wagesCents, 0, treasuryCents),
              capitalLots: [capLot("st", ltcgCents, "short")],
            });
            const expectedExclusion = Math.round((ltcgCents * 2) / 5);
            expect(withLtcg.state.lines.find((line) => line.line === "6")?.amountCents).toBe(expectedExclusion);
            expect(withLtcg.state.taxableIncomeCents).toBe(
              Math.max(0, withLtcg.federal.taxableIncomeCents - treasuryCents - expectedExclusion),
            );
            expect(withLtcg.state.totalTaxCents).toBeLessThanOrEqual(withStcg.state.totalTaxCents);
          },
        });
      }
    }
    const anchor = calculateReturn({ ...w2Return(2025, "single", "ND", 10_000_000), capitalLots: [capLot("lt", 10_000_000, "long")] });
    expect(anchor.state.lines.find((line) => line.line === "6")?.amountCents).toBe(4_000_000);
    expect(anchor.state.taxableIncomeCents).toBe(14_425_000);
    expect(anchor.state.totalTaxCents).toBe(186_761);
  });

  it("W6-16: Montana Form 2 (2024-2026) starts from federal taxable income without a QBI add-back", () => {
    const mtEdgesCents: Record<2024 | 2025 | 2026, Record<FilingStatus, number>> = {
      2024: { single: 2_050_000, mfs: 2_050_000, hoh: 3_075_000, mfj: 4_100_000 },
      2025: { single: 2_110_000, mfs: 2_110_000, hoh: 3_170_000, mfj: 4_220_000 },
      2026: { single: 4_750_000, mfs: 4_750_000, hoh: 7_125_000, mfj: 9_500_000 },
    };
    const mtTopRateMillionths: Record<2024 | 2025 | 2026, number> = { 2024: 59_000, 2025: 59_000, 2026: 56_500 };
    const halfUpMillionths = (cents: number, rateMillionths: number): number => Math.floor((cents * rateMillionths + 500_000) / 1_000_000);
    const oracleMtTax = (taxableCents: number, year: 2024 | 2025 | 2026, status: FilingStatus): number => {
      const edge = mtEdgesCents[year][status];
      const lower = Math.min(taxableCents, edge);
      const upper = Math.max(0, taxableCents - edge);
      return halfUpMillionths(lower, 47_000) + halfUpMillionths(upper, mtTopRateMillionths[year]);
    };
    for (const taxYear of [2024, 2025, 2026] as const) {
      for (const filingStatus of FILING_STATUSES) {
        runProperty({
          name: `W6-16 MT no QBI add-back ${taxYear} ${filingStatus}`,
          runs: 15,
          baseSeed: (0x6a_1600 + taxYear * 29 + filingStatus.charCodeAt(0)) >>> 0,
          generate: (rng) => ({ profitCents: rng.cents(40_000, 150_000), treasuryCents: rng.bool() ? rng.cents(0, 10_000) : 0 }),
          check: ({ profitCents, treasuryCents }) => {
            const result = calculateReturn({
              taxYear,
              filingStatus,
              state: "MT",
              roundingMode: "cents",
              scheduleCNetProfitCents: profitCents,
              form1099Ints:
                treasuryCents > 0
                  ? [{ id: "int", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: treasuryCents }]
                  : [],
            });
            expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
            const line1 = result.state.lines.find((line) => line.line === "1");
            expect(line1?.label).toBe("Federal taxable income");
            const expectedBase = Math.max(0, result.federal.taxableIncomeCents);
            const expectedTaxable = Math.max(0, expectedBase - treasuryCents);
            expect(line1?.amountCents).toBe(expectedBase);
            expect(result.state.taxableIncomeCents).toBe(expectedTaxable);
            expect(result.state.totalTaxCents).toBe(oracleMtTax(expectedTaxable, taxYear, filingStatus));
          },
        });
      }
    }
    for (const [taxYear, wholeDollarTax, centsTax] of [
      [2024, 345_100, 345_142],
      [2025, 339_000, 338_994],
      [2026, 302_200, 302_170],
    ] as const) {
      const whole = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "MT",
        roundingMode: "wholeDollar",
        scheduleCNetProfitCents: 10_000_000,
      });
      expect(whole.federal.qbiDeductionCents).toBeGreaterThan(0);
      expect(whole.state.taxableIncomeCents).toBe(whole.federal.taxableIncomeCents);
      expect(whole.state.totalTaxCents).toBe(wholeDollarTax);
      const exact = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "MT",
        roundingMode: "cents",
        scheduleCNetProfitCents: 10_000_000,
      });
      expect(exact.state.taxableIncomeCents).toBe(exact.federal.taxableIncomeCents);
      expect(exact.state.totalTaxCents).toBe(centsTax);
    }
  });
});
