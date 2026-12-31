import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { d } from "../../src/tax/core/params-years.js";
import { FILING_STATUSES, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import type { StateFederalContext } from "../../src/tax/core/state-types.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { MN_STATE_MODULE } from "../../src/tax/states/jurisdictions/mn.js";
import {
  expectIntegerState,
  randomCase,
  STATES,
  stateLine,
  treasuryReturn,
  wageReturn,
} from "../helpers/properties-states-midwest-south-helpers.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("Midwest and South progressive states", () => {
  it("MS-1: every state, year, and status reports integer cents and a consistent balance", () => {
    for (const state of STATES) {
      runProperty({
        name: `MS-1 ${state}`,
        runs: 120,
        baseSeed: 0x5a_0001,
        generate: (rng) => ({ ...randomCase(rng), state, withholdingCents: rng.int(0, 1_000_000) }),
        check: ({ state: selected, taxYear, filingStatus, wagesCents, withholdingCents }) => {
          const result = calculateReturn(wageReturn(selected, taxYear, filingStatus, wagesCents, withholdingCents));
          expect(result.state.code).toBe(selected);
          expect(result.state.status).toBe("calculated");
          expect(result.state.formName).not.toBeNull();
          expect(result.state.withholdingCents).toBe(withholdingCents);
          expectIntegerState(result);
        },
      });
    }
  }, 30_000);

  it("MS-2: sampled wage increases preserve state tax and taxable income ordering", () => {
    for (const state of STATES) {
      runProperty({
        name: `MS-2 ${state}`,
        runs: 120,
        baseSeed: 0x5a_0002,
        generate: (rng) => ({ ...randomCase(rng), state, extraWagesCents: rng.int(1, 40_000_000) }),
        check: ({ state: selected, taxYear, filingStatus, wagesCents, extraWagesCents }) => {
          const base = calculateReturn(wageReturn(selected, taxYear, filingStatus, wagesCents));
          const higher = calculateReturn(wageReturn(selected, taxYear, filingStatus, wagesCents + extraWagesCents));
          expect(higher.state.totalTaxCents).toBeGreaterThanOrEqual(base.state.totalTaxCents);
          expect(higher.state.taxableIncomeCents).toBeGreaterThanOrEqual(base.state.taxableIncomeCents);
        },
      });
    }
  }, 30_000);

  it("MS-3: U.S. Treasury interest is subtracted from state taxable income", () => {
    for (const state of STATES) {
      runProperty({
        name: `MS-3 ${state}`,
        runs: 120,
        baseSeed: 0x5a_0003,
        generate: (rng) => ({ ...randomCase(rng), state, treasuryCents: rng.int(1, 40_000_000) }),
        check: ({ state: selected, taxYear, filingStatus, wagesCents, treasuryCents }) => {
          const withoutTreasury = calculateReturn(wageReturn(selected, taxYear, filingStatus, wagesCents));
          const withTreasury = calculateReturn(treasuryReturn(selected, taxYear, filingStatus, wagesCents, treasuryCents));
          if (selected === "SC" && taxYear === 2026) {
            expect(withTreasury.state.taxableIncomeCents).toBe(Math.max(0, wagesCents - stateLine(withTreasury, "SCIAD")));
          } else if (selected === "MN") {
            expect(withTreasury.state.taxableIncomeCents + stateLine(withTreasury, "4")).toBeLessThanOrEqual(
              withoutTreasury.state.taxableIncomeCents + stateLine(withoutTreasury, "4"),
            );
          } else if (selected === "OK" || selected === "AR") {
            expect(withTreasury.state.taxableIncomeCents).toBeLessThanOrEqual(withoutTreasury.state.taxableIncomeCents);
          } else {
            expect(withTreasury.state.totalTaxCents).toBeLessThanOrEqual(withoutTreasury.state.totalTaxCents);
          }
          expectIntegerState(withTreasury);
        },
      });
    }
  }, 30_000);

  it("MS-4: Louisiana uses a flat 3% rate with the Act 11 deduction from 2025", () => {
    const singleDeduction = { 2022: 4_500, 2023: 4_500, 2024: 4_500, 2025: 12_500, 2026: 12_838 };
    for (const taxYear of TAX_YEARS) {
      runProperty({
        name: `MS-4 LA deduction ${taxYear}`,
        runs: 40,
        baseSeed: 0x5a_0004,
        generate: (rng) => ({
          filingStatus: rng.pick(FILING_STATUSES),
          wagesCents: rng.int(3_000_000, 30_000_000),
          deltaCents: rng.int(100_000, 5_000_000),
        }),
        check: ({ filingStatus, wagesCents, deltaCents }) => {
          const jointDeduction = filingStatus === "mfj" || filingStatus === "hoh";
          const deductionCents = d(singleDeduction[taxYear]) * (jointDeduction ? 2 : 1);
          const result = calculateReturn(wageReturn("LA", taxYear, filingStatus, wagesCents));
          const higher = calculateReturn(wageReturn("LA", taxYear, filingStatus, wagesCents + deltaCents));
          const taxableCents = Math.max(0, wagesCents - deductionCents);
          expect(stateLine(result, "3")).toBe(deductionCents);
          expect(result.state.taxableIncomeCents).toBe(taxableCents);
          if (taxYear >= 2025) {
            expect(higher.state.totalTaxCents - result.state.totalTaxCents).toBeGreaterThanOrEqual(Math.floor(deltaCents * 0.03) - 1);
            expect(higher.state.totalTaxCents - result.state.totalTaxCents).toBeLessThanOrEqual(Math.ceil(deltaCents * 0.03) + 1);
          } else {
            expect(result.state.totalTaxCents).toBeGreaterThanOrEqual(Math.floor(taxableCents * 0.0185));
            expect(result.state.totalTaxCents).toBeLessThanOrEqual(Math.ceil(taxableCents * 0.0425));
          }
        },
      });
    }
    expect(calculateReturn(wageReturn("LA", 2024, "single", d(100_000))).state.totalTaxCents).toBe(358_550);
    expect(calculateReturn(wageReturn("LA", 2024, "mfj", d(100_000))).state.totalTaxCents).toBe(292_100);
    expect(calculateReturn(wageReturn("LA", 2025, "single", d(100_000))).state.totalTaxCents).toBe(262_500);
    expect(calculateReturn(wageReturn("LA", 2026, "single", d(100_000))).state.totalTaxCents).toBe(261_486);
  });

  it("MS-5: Mississippi exempts the first $10,000 of taxable income", () => {
    for (const taxYear of [2023, 2024, 2025, 2026] as const) {
      const atLimit = calculateReturn(wageReturn("MS", taxYear, "single", 1_830_000));
      expect(atLimit.state.taxableIncomeCents).toBe(1_000_000);
      expect(atLimit.state.totalTaxCents).toBe(0);
      expect(calculateReturn(wageReturn("MS", taxYear, "single", 1_930_000)).state.totalTaxCents).toBeGreaterThan(0);
    }
    const twentyTwentyTwo = calculateReturn(wageReturn("MS", 2022, "single", 1_830_000));
    expect(twentyTwentyTwo.state.taxableIncomeCents).toBe(1_000_000);
    expect(twentyTwentyTwo.state.totalTaxCents).toBe(20_000);
  });

  it("MS-6: Alabama deducts federal income tax and NIIT net of credits", () => {
    runProperty({
      name: "MS-6 Alabama eligible federal taxes",
      runs: 60,
      baseSeed: 0x5a_0006,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        status: rng.pick(FILING_STATUSES),
        wages: rng.int(d(260_000), d(500_000)),
        profit: rng.int(d(500), d(90_000)),
        dividends: rng.int(d(1_000), d(20_000)),
        foreignTax: rng.int(100, d(300)),
      }),
      check: ({ year, status, wages, profit, dividends, foreignTax }) => {
        const withoutFtc = calculateReturn({
          ...wageReturn("AL", year, status, wages),
          scheduleCNetProfitCents: profit,
          form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: dividends, box7ForeignTaxPaidCents: 0 }],
        });
        const withFtc = calculateReturn({
          ...wageReturn("AL", year, status, wages),
          scheduleCNetProfitCents: profit,
          form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: dividends, box7ForeignTaxPaidCents: foreignTax }],
        });
        const { federal } = withFtc;
        expect(federal.seTaxCents).toBeGreaterThan(0);
        expect(federal.additionalMedicareTaxCents).toBeGreaterThan(0);
        expect(federal.niitCents).toBeGreaterThan(0);
        expect(stateLine(withFtc, "5")).toBeGreaterThan(0);
        expect(stateLine(withFtc, "5")).toBeLessThan(federal.totalTaxCents);
        expect(stateLine(withoutFtc, "5") - stateLine(withFtc, "5")).toBe(federal.foreignTaxCreditCents);
        expect(withFtc.state.taxableIncomeCents).toBeGreaterThanOrEqual(withoutFtc.state.taxableIncomeCents);
        expect(stateLine(withFtc, "3")).toBeGreaterThan(0);
        expect(withFtc.state.taxableIncomeCents).toBeLessThan(federal.agiCents + (federal.deductibleHalfSeTaxCents ?? 0));
      },
    });
  });

  it("MS-7: Ohio always warns that local income tax is not included", () => {
    runProperty({
      name: "MS-7 OH Local Warning",
      runs: 80,
      baseSeed: 0x5a_0007,
      generate: (rng) => ({
        state: rng.pick(STATES),
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.int(0, 30_000_000),
      }),
      check: ({ state, taxYear, filingStatus, wagesCents }) => {
        const codes = calculateReturn(wageReturn(state, taxYear, filingStatus, wagesCents)).warnings.map((warning) => warning.code);
        expect(codes.includes("OH_LOCAL_INCOME_TAX")).toBe(state === "OH");
      },
    });
  });

  it("MS-8: a whole-dollar return keeps state results in integer cents", () => {
    for (const state of STATES) {
      const result = calculateReturn({ ...wageReturn(state, 2025, "mfj", 17_654_321, 345_678), roundingMode: "wholeDollar" });
      expectIntegerState(result);
      expect(result.state.withholdingCents % 100).toBe(0);
    }
  });
});
describe("Midwest and South statutory schedules", () => {
  it("MS-9: Ohio uses one schedule and applies the same MAGI exemption limits to each filer", () => {
    const rows = [
      { year: 2024 as const, baseCents: 36_069, topRate: 0.035, cap: d(750_000) },
      { year: 2025 as const, baseCents: 34_200, topRate: 0.03125, cap: d(750_000) },
      { year: 2026 as const, baseCents: 33_200, topRate: 0.0275, cap: d(500_000) },
    ];
    for (const { year, baseCents, topRate, cap } of rows) {
      runProperty({
        name: `MS-9 Ohio ${year}`,
        runs: 80,
        baseSeed: 0x5a_0009,
        generate: (rng) => ({ income: rng.int(0, d(800_000)), status: rng.pick(FILING_STATUSES), treasury: rng.int(0, d(5_000)) }),
        check: ({ income, status, treasury }) => {
          const filers = status === "mfj" ? 2 : 1;
          const result = calculateReturn(treasuryReturn("OH", year, status, income, treasury));
          const ex = stateLine(result, "4");
          expect(ex).toBeGreaterThanOrEqual(0);
          expect(ex).toBeLessThanOrEqual(d(2_400) * filers);
          if (income >= cap) expect(ex).toBe(0);
          if (result.state.taxableIncomeCents <= d(26_050)) {
            expect(result.state.totalTaxCents).toBe(0);
          } else {
            expect(result.state.totalTaxCents).toBeLessThanOrEqual(Math.ceil(result.state.taxableIncomeCents * topRate));
          }
          const singleRes = calculateReturn(treasuryReturn("OH", year, "single", income, treasury));
          expect(ex).toBe(stateLine(singleRes, "4") * filers);
        },
      });
      for (const status of FILING_STATUSES) {
        const filers = status === "mfj" ? 2 : 1;
        for (const edge of year === 2026 ? [26_050] : [26_050, 100_000]) {
          const exemption = d(edge === 26_050 ? 2_400 : 1_900) * filers;
          const lower = calculateReturn(wageReturn("OH", year, status, d(edge) + exemption));
          const upper = calculateReturn(wageReturn("OH", year, status, d(edge) + exemption + 1));
          const credit = edge === 26_050 ? d(20) * filers : 0;
          expect(lower.state.totalTaxCents).toBe(edge === 26_050 ? 0 : baseCents + 203_363);
          expect(upper.state.totalTaxCents).toBe(edge === 26_050 ? baseCents - credit : 239_432);
        }
      }
    }
    expect(calculateReturn(wageReturn("OH", 2026, "single", d(200_000))).state.totalTaxCents).toBeLessThan(
      calculateReturn(wageReturn("OH", 2025, "single", d(200_000))).state.totalTaxCents,
    );
    expect(calculateReturn(wageReturn("OH", 2025, "single", d(200_000))).state.totalTaxCents).toBeLessThan(
      calculateReturn(wageReturn("OH", 2024, "single", d(200_000))).state.totalTaxCents,
    );
  });

  it("MS-10: Wisconsin applies indexed deductions and filing-status brackets", () => {
    const maxByYear: Record<TaxYear, readonly [number, number, number, number]> = {
      2022: [11_790, 21_820, 15_230, 10_370],
      2023: [12_760, 23_620, 16_480, 11_220],
      2024: [13_230, 24_490, 17_090, 11_630],
      2025: [13_560, 25_110, 17_520, 11_930],
      2026: [13_960, 25_840, 18_030, 12_280],
    };
    for (const year of TAX_YEARS) {
      runProperty({
        name: `MS-10 Wisconsin ${year}`,
        runs: 80,
        baseSeed: 0x5a_0010,
        generate: (rng) => ({ status: rng.pick(FILING_STATUSES), lowIncome: rng.int(0, d(120_000)), delta: rng.int(d(1_000), d(80_000)) }),
        check: ({ status, lowIncome, delta }) => {
          const maxDed = d(maxByYear[year][FILING_STATUSES.indexOf(status)]!);
          const low = calculateReturn(wageReturn("WI", year, status, lowIncome));
          const high = calculateReturn(wageReturn("WI", year, status, lowIncome + delta));
          const lowDed = stateLine(low, "8");
          const highDed = stateLine(high, "8");
          expect(lowDed).toBeGreaterThanOrEqual(0);
          expect(lowDed).toBeLessThanOrEqual(maxDed);
          expect(highDed).toBeLessThanOrEqual(lowDed);
          expect(low.state.taxableIncomeCents).toBe(Math.max(0, lowIncome - lowDed - d(status === "mfj" ? 1_400 : 700)));
          expect(low.state.totalTaxCents).toBeGreaterThanOrEqual(Math.floor(low.state.taxableIncomeCents * 0.035) - 230);
          expect(low.state.totalTaxCents).toBeLessThanOrEqual(Math.ceil(low.state.taxableIncomeCents * 0.0765) + 450);
          if (status === "hoh") {
            const singleSame = calculateReturn(wageReturn("WI", year, "single", lowIncome));
            expect(lowDed).toBeGreaterThanOrEqual(stateLine(singleSame, "8"));
          }
        },
      });
    }
    expect(calculateReturn(wageReturn("WI", 2025, "single", d(50_000))).state.totalTaxCents).toBe(d(1_604));
    expect(stateLine(calculateReturn(wageReturn("WI", 2025, "single", d(10_000))), "8")).toBe(d(13_560));
    expect(stateLine(calculateReturn(wageReturn("WI", 2025, "single", d(200_000))), "8")).toBe(0);
  });

  it("MS-11: Missouri uses one indexed tax chart and flags combined spouse estimates", () => {
    const holdouts: readonly [TaxYear, number][] = [
      [2023, 655_520],
      [2024, 631_947],
      [2025, 613_377],
      [2026, 611_281],
    ];
    for (const [year, expectedTaxCents] of holdouts) {
      expect(calculateReturn(wageReturn("MO", year, "single", d(150_000))).state.totalTaxCents).toBe(expectedTaxCents);
    }
    const topRates = { 2023: 0.0495, 2024: 0.048, 2025: 0.047, 2026: 0.047 } as const;
    for (const year of [2023, 2024, 2025, 2026] as const) {
      runProperty({
        name: `MS-11 Missouri ${year}`,
        runs: 60,
        baseSeed: 0x5a_0011,
        generate: (rng) => ({
          status: rng.pick(FILING_STATUSES),
          wages: rng.int(d(15_000), d(180_000)),
          delta: rng.int(d(1_000), d(20_000)),
        }),
        check: ({ status, wages, delta }) => {
          const base = calculateReturn(wageReturn("MO", year, status, wages));
          const higher = calculateReturn(wageReturn("MO", year, status, wages + delta));
          expect(base.state.totalTaxCents).toBeLessThanOrEqual(Math.ceil(base.state.taxableIncomeCents * topRates[year]));
          expect(higher.state.totalTaxCents).toBeGreaterThanOrEqual(base.state.totalTaxCents);
          expect(base.state.warnings.some(({ code }) => String(code) === "MO_MFJ_SEPARATE_SPOUSE_TAX")).toBe(false);
        },
      });
    }
  });

  it("MS-12: Minnesota uses individual status brackets and nets gains from both terms for NIIT", () => {
    const mnNiitReturn = (year: TaxYear, shortGain: number, longGain: number) =>
      calculateReturn({
        ...wageReturn("MN", year, "single", d(100_000)),
        form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: d(200_000) }],
        capitalLots: [
          {
            id: "s",
            term: "short",
            source: "1099-b",
            broker: "B",
            description: "S",
            proceedsCents: Math.max(0, shortGain),
            costBasisCents: Math.max(0, -shortGain),
          },
          {
            id: "l",
            term: "long",
            source: "1099-b",
            broker: "B",
            description: "L",
            proceedsCents: Math.max(0, longGain),
            costBasisCents: Math.max(0, -longGain),
          },
        ],
      });
    expect(stateLine(mnNiitReturn(2023, 0, d(1_000_000)), "8")).toBe(0);
    expect(stateLine(mnNiitReturn(2024, 0, d(1_000_000)), "8")).toBe(d(2_000));
    expect(stateLine(mnNiitReturn(2024, -d(100_000), d(1_000_000)), "8")).toBe(d(1_000));
    expect(calculateReturn(wageReturn("MN", 2025, "single", d(100_000))).state.totalTaxCents).toBe(531_100);

    for (const year of TAX_YEARS) {
      runProperty({
        name: `MS-12 Minnesota ${year}`,
        runs: 60,
        baseSeed: 0x5a_0012,
        generate: (rng) => ({
          status: rng.pick(FILING_STATUSES),
          wages: rng.int(0, d(300_000)),
          short: rng.int(-d(150_000), d(700_000)),
          long: rng.int(-d(150_000), d(700_000)),
          dividends: rng.int(0, d(175_000)),
          interest: rng.int(0, d(175_000)),
          treasury: rng.int(0, d(100_000)),
        }),
        check: ({ status, wages, short, long, dividends, interest, treasury }) => {
          const result = calculateReturn({
            ...wageReturn("MN", year, status, wages),
            form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: dividends }],
            form1099Ints: [{ id: "int", payer: "Broker", box1InterestCents: interest, box3UsTreasuryInterestCents: treasury }],
            capitalLots: (["short", "long"] as const).map((term) => {
              const gain = term === "short" ? short : long;
              return {
                id: term,
                term,
                source: "1099-b" as const,
                broker: "Broker",
                description: "Asset",
                proceedsCents: Math.max(0, gain),
                costBasisCents: Math.max(0, -gain),
              };
            }),
          });
          const baseTax = stateLine(result, "10");
          const niit = stateLine(result, "8");
          expect(baseTax).toBeGreaterThanOrEqual(Math.floor(result.state.taxableIncomeCents * 0.0535) - 100);
          expect(baseTax).toBeLessThanOrEqual(Math.ceil(result.state.taxableIncomeCents * 0.0985) + 100);
          if (year < 2024) {
            expect(niit).toBe(0);
          } else {
            const capLossLimit = status === "mfs" ? -d(1_500) : -d(3_000);
            const allowableCap = Math.max(capLossLimit, short + long);
            const netInv = Math.max(0, allowableCap + dividends + interest);
            expect(niit > 0).toBe(netInv > d(1_000_000));
            expect(niit).toBeLessThanOrEqual(Math.ceil(Math.max(0, netInv - d(1_000_000)) * 0.01));
          }
          expect(result.state.totalTaxCents).toBe(baseTax + niit);
        },
      });
    }
  });

  it("MS-13: Minnesota NIIT propagates Form 8960 passive income, deductions, exclusions, capital losses, and apportionment", () => {
    const niitYears = [2024, 2025, 2026] as const;

    for (const year of niitYears) {
      let capturedFederal: StateFederalContext | undefined;
      const passiveResult = calculateReturnWithState(
        {
          taxYear: year,
          filingStatus: "single",
          state: "MN",
          form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: d(800_000) }],
          scheduleEProperties: [{ id: "rent", address: "100 Main St", rentsReceivedCents: d(700_000) }],
        },
        (code) =>
          code === "MN"
            ? {
                code: "MN",
                calculate: (input, federal, math) => {
                  capturedFederal = federal;
                  return MN_STATE_MODULE.calculate(input, federal, math);
                },
              }
            : undefined,
      );
      expect(capturedFederal?.federalNetInvestmentIncomeCents).toBe(d(1_500_000));
      expect(stateLine(passiveResult, "8")).toBe(d(5_000));

      const invInterestResult = calculateReturn({
        taxYear: year,
        filingStatus: "single",
        state: "MN",
        form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: d(1_200_000) }],
        scheduleA: { investmentInterest: { expensesCents: d(200_000) } },
      });
      expect(stateLine(invInterestResult, "8")).toBe(year === 2026 ? 10_811 : 0);

      const excludedResult = calculateReturn({
        taxYear: year,
        filingStatus: "single",
        state: "MN",
        realEstateProfessional: true,
        form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: d(900_000) }],
        form1099Ints: [{ id: "tsy", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(400_000) }],
        k1s: [{ id: "k1", entityName: "Active S Corp", entityType: "S", nonpassiveIncomeCents: d(500_000) }],
        passiveActivities: [{ currentIncomeOrLossCents: d(350_000), materialParticipation: true, niitRealEstateSafeHarbor: true }],
      });
      expect(stateLine(excludedResult, "8")).toBe(0);
    }

    const pre2024Passive = calculateReturn({
      taxYear: 2023,
      filingStatus: "single",
      state: "MN",
      form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: d(800_000) }],
      scheduleEProperties: [{ id: "rent", address: "100 Main St", rentsReceivedCents: d(700_000) }],
    });
    expect(stateLine(pre2024Passive, "8")).toBe(0);

    const capLossSingle = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: d(1_002_000) }],
      capitalLots: [
        { id: "loss", term: "long", source: "1099-b", broker: "B", description: "L", proceedsCents: 0, costBasisCents: d(10_000) },
      ],
    });
    expect(stateLine(capLossSingle, "8")).toBe(0);

    const capLossMfs = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "MN",
      form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: d(1_002_000) }],
      capitalLots: [
        { id: "loss", term: "long", source: "1099-b", broker: "B", description: "L", proceedsCents: 0, costBasisCents: d(10_000) },
      ],
    });
    expect(stateLine(capLossMfs, "8")).toBe(d(5));

    const apportionedPassive = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: d(800_000) }],
      scheduleEProperties: [{ id: "rent", address: "100 Main St", rentsReceivedCents: d(700_000) }],
      partYearStates: [{ state: "MN", residency: "part_year", stateSourceIncomeCents: d(750_000) }],
    });
    const mnApportioned = apportionedPassive.stateReturns?.[0];
    expect(mnApportioned?.lines.find((l) => l.line === "M1NI 12")?.amountCents).toBe(d(2_500));

    const apportionedDeducted = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: d(1_200_000) }],
      scheduleA: { investmentInterest: { expensesCents: d(200_000) } },
      partYearStates: [{ state: "MN", residency: "part_year", stateSourceIncomeCents: d(600_000) }],
    });
    const mnDeducted = apportionedDeducted.stateReturns?.[0];
    expect(mnDeducted?.lines.find((l) => l.line === "M1NI 12")).toBeUndefined();

    const fallbackInput = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "MN" });
    const partialFederal: StateFederalContext = {
      agiCents: d(1_300_000),
      taxableIncomeCents: d(1_285_000),
      totalFederalTaxCents: 0,
      federalIncomeTaxCents: 0,
      federalIncomeTaxAfterCreditsCents: 0,
      federalNetInvestmentIncomeTaxCents: 0,
      deductionCents: d(15_000),
      qbiDeductionCents: 0,
      wagesCents: 0,
      taxableInterestCents: d(600_000),
      ordinaryDividendsCents: d(800_000),
      usTreasuryInterestCents: d(100_000),
      usTreasuryDividendCents: 0,
      netLongTermGainLossCents: 0,
      netShortTermGainLossCents: 0,
      combinedCapitalGainLossCents: 0,
      earnedIncomeCreditCents: 0,
      childAndDependentCareCreditCents: 0,
      childTaxCreditAndOdcCents: 0,
      additionalChildTaxCreditCents: 0,
    };
    const fallbackResult = MN_STATE_MODULE.calculate(fallbackInput, partialFederal, makeLineMath("cents"));
    expect(fallbackResult.state.lines.find((l) => l.line === "8")?.amountCents).toBe(d(3_000));

    for (const year of niitYears) {
      runProperty({
        name: `MS-13 Minnesota Form 8960 NII ${year}`,
        runs: 60,
        baseSeed: 0x5a_0013,
        generate: (rng) => ({
          status: rng.pick(FILING_STATUSES),
          dividends: rng.int(0, d(800_000)),
          interest: rng.int(0, d(500_000)),
          treasury: rng.int(0, d(200_000)),
          passiveRent: rng.int(0, d(600_000)),
          nonpassiveK1: rng.int(0, d(400_000)),
          invInterestExp: rng.int(0, d(300_000)),
        }),
        check: ({ status, dividends, interest, treasury, passiveRent, nonpassiveK1, invInterestExp }) => {
          const result = calculateReturn({
            taxYear: year,
            filingStatus: status,
            state: "MN",
            form1099Divs: [{ id: "div", payer: "Broker", box1aOrdinaryDividendsCents: dividends }],
            form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: interest, box3UsTreasuryInterestCents: treasury }],
            scheduleEProperties: passiveRent > 0 ? [{ id: "rent", address: "100 Main St", rentsReceivedCents: passiveRent }] : [],
            k1s: nonpassiveK1 > 0 ? [{ id: "k1", entityName: "Active Co", entityType: "S", nonpassiveIncomeCents: nonpassiveK1 }] : [],
            ...(invInterestExp > 0 ? { scheduleA: { investmentInterest: { expensesCents: invInterestExp } } } : {}),
          });
          const fedItemizedInvInterest =
            result.federal.deductionUsed === "itemized" ? (result.federal.scheduleA?.itemizedDeductionsCents ?? 0) : 0;
          const fedNii = Math.max(0, interest + treasury + dividends + passiveRent - fedItemizedInvInterest);
          const mnTotalNii = Math.max(0, fedNii - treasury);
          const excessNii = Math.max(0, mnTotalNii - d(1_000_000));
          const expectedNiit = Math.floor((excessNii * 10_000 + 500_000) / 1_000_000);
          expect(stateLine(result, "8")).toBe(expectedNiit);
        },
      });
    }
  });
});
