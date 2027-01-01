import { describe, expect, it } from "vitest";
import { mapScheduleAFields, SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import { form4952FieldsForYear, mapForm4952Fields } from "../../src/export/federal/f4952-fields.js";
import { form8949RowFields, mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { d } from "../../src/tax/core/params-years.js";
import { type FilingStatus, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const baseSingle = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  state: "none" as const,
  roundingMode: "cents" as const,
  w2s: [{ id: "w1", owner: "primary" as const, employer: "Synthetic", box1WagesCents: d(200_000), box2FedWithheldCents: 0 }],
};

describe("Form 4952 investment interest expense deduction (IRC §163(d))", () => {
  it("property: conserves total investment interest between deduction and carryforward and separates it from SALT cap", () => {
    runProperty({
      name: "Form 4952 conservation, NII cap, and SALT-cap independence",
      runs: 25,
      baseSeed: 0x4952_2025,
      generate: (rng) => ({
        currentExpense: d(rng.int(1_000, 60_000)),
        priorCarry: d(rng.int(0, 30_000)),
        interestIncome: d(rng.int(0, 30_000)),
        nonQualDiv: d(rng.int(0, 15_000)),
        stGain: d(rng.int(0, 20_000)),
        saltPaid: d(rng.int(45_000, 80_000)),
      }),
      check: ({ currentExpense, priorCarry, interestIncome, nonQualDiv, stGain, saltPaid }) => {
        const without4952 = calculateReturn(
          TaxReturnInputSchema.parse({
            ...baseSingle,
            electItemized: true,
            form1099Ints: interestIncome > 0 ? [{ id: "i1", payer: "Bank", box1InterestCents: interestIncome }] : [],
            form1099Divs:
              nonQualDiv > 0 ? [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: nonQualDiv, box1bQualifiedDividendsCents: 0 }] : [],
            capitalLots:
              stGain > 0
                ? [
                    {
                      id: "st1",
                      source: "1099-b",
                      broker: "Synthetic",
                      description: "Short-term equity",
                      term: "short",
                      proceedsCents: stGain,
                      costBasisCents: 0,
                    },
                  ]
                : [],
            scheduleA: { stateAndLocalTaxesCents: saltPaid },
          }),
        );

        const with4952 = calculateReturn(
          TaxReturnInputSchema.parse({
            ...baseSingle,
            electItemized: true,
            investmentInterestExpenseCents: currentExpense,
            priorYearInvestmentInterestCarryforwardCents: priorCarry,
            form1099Ints: interestIncome > 0 ? [{ id: "i1", payer: "Bank", box1InterestCents: interestIncome }] : [],
            form1099Divs:
              nonQualDiv > 0 ? [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: nonQualDiv, box1bQualifiedDividendsCents: 0 }] : [],
            capitalLots:
              stGain > 0
                ? [
                    {
                      id: "st1",
                      source: "1099-b",
                      broker: "Synthetic",
                      description: "Short-term equity",
                      term: "short",
                      proceedsCents: stGain,
                      costBasisCents: 0,
                    },
                  ]
                : [],
            scheduleA: { stateAndLocalTaxesCents: saltPaid },
          }),
        );

        const f4952 = with4952.federal.form4952;
        expect(f4952?.totalInvestmentInterestCents).toBe(currentExpense + priorCarry);
        expect(f4952!.deductibleCents + f4952!.carryforwardOutCents).toBe(f4952!.totalInvestmentInterestCents);
        expect(f4952!.deductibleCents).toBeLessThanOrEqual(f4952!.netInvestmentIncomeCents);
        expect(f4952!.deductibleCents).toBeLessThanOrEqual(f4952!.totalInvestmentInterestCents);
        expect(f4952!.carryforwardOutCents).toBeGreaterThanOrEqual(0);
        expect(with4952.federal.scheduleA?.investmentInterestCents).toBe(f4952!.deductibleCents);
        expect(with4952.federal.deductionCents - without4952.federal.deductionCents).toBe(f4952!.deductibleCents);
        expect(with4952.federal.scheduleA?.saltCappedCents).toBe(without4952.federal.scheduleA?.saltCappedCents);
        expect(with4952.invariants).toEqual([]);
        expect(() => reconcileTransferSheet(with4952, buildFilingTransferSheet(with4952))).not.toThrow();
      },
    });
  });

  it("property: top-level Form 4952 works without scheduleA and beats standard deduction when larger", () => {
    runProperty({
      name: "Top-level Form 4952 synthesizes Schedule A when larger than standard deduction",
      runs: 15,
      baseSeed: 0x4952_0002,
      generate: (rng) => ({ expense: d(rng.int(20_000, 50_000)), interestIncome: d(rng.int(50_000, 80_000)) }),
      check: ({ expense, interestIncome }) => {
        const input = TaxReturnInputSchema.parse({
          ...baseSingle,
          investmentInterestExpenseCents: expense,
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: interestIncome }],
        });
        const result = calculateReturn(input);
        expect(result.federal.form4952?.deductibleCents).toBe(expense);
        expect(result.federal.form4952?.carryforwardOutCents).toBe(0);
        expect(result.federal.deductionUsed).toBe("itemized");
        expect(result.federal.deductionCents).toBe(expense);
        expect(result.federal.scheduleA?.investmentInterestCents).toBe(expense);
        expect(result.invariants).toEqual([]);
        const schA = mapScheduleAFields(input, result);
        expect(schA.divergence).toBeUndefined();
        expect(schA.text[SCHEDULE_A_FIELDS.line9Interest]).toBe(formatIrsDollarString(expense, "cents"));
        expect(() => reconcileTransferSheet(result, buildFilingTransferSheet(result))).not.toThrow();
      },
    });
  });

  it("property: electing qualified dividends / LTCG unlocks Form 4952 deduction and reduces preferential-rate income when itemizing", () => {
    runProperty({
      name: "Form 4952 election shifts preferential income to ordinary rate and unlocks deduction",
      runs: 15,
      baseSeed: 0x4952_0003,
      generate: (rng) => ({ qualDiv: d(rng.int(20_000, 40_000)), ltcg: d(rng.int(20_000, 40_000)), election: d(rng.int(5_000, 25_000)) }),
      check: ({ qualDiv, ltcg, election }) => {
        const common = {
          ...baseSingle,
          electItemized: true,
          investmentInterestExpenseCents: d(50_000),
          form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: qualDiv, box1bQualifiedDividendsCents: qualDiv }],
          capitalLots: [
            {
              id: "lt1",
              source: "1099-b" as const,
              broker: "Synthetic",
              description: "Long-term stock",
              term: "long" as const,
              proceedsCents: ltcg,
              costBasisCents: 0,
            },
          ],
          scheduleA: { stateAndLocalTaxesCents: d(20_000) },
        };
        const noElection = calculateReturn(TaxReturnInputSchema.parse(common));
        const withElection = calculateReturn(TaxReturnInputSchema.parse({ ...common, electQualifiedDividendsAndLtcgCents: election }));
        expect(noElection.federal.form4952?.deductibleCents).toBe(0);
        expect(noElection.federal.form4952?.carryforwardOutCents).toBe(d(50_000));
        expect(withElection.federal.form4952?.electedQualifiedDividendsAndLtcgCents).toBe(election);
        expect(withElection.federal.form4952?.deductibleCents).toBe(election);
        expect(withElection.federal.form4952?.carryforwardOutCents).toBe(d(50_000) - election);
        expect(withElection.federal.preferentialTaxCents).toBeLessThan(noElection.federal.preferentialTaxCents);
        expect(withElection.federal.incomeTaxCents).toBeLessThan(noElection.federal.incomeTaxCents);
        expect(withElection.invariants).toEqual([]);
      },
    });
  });

  it("does not reduce preferential-rate tax when standard deduction is used despite Form 4952 election", () => {
    const base = {
      ...baseSingle,
      form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: d(20_000), box1bQualifiedDividendsCents: d(20_000) }],
    };
    const withoutElection = calculateReturn(TaxReturnInputSchema.parse(base));
    const withElectionStandard = calculateReturn(
      TaxReturnInputSchema.parse({ ...base, investmentInterestExpenseCents: d(5_000), electQualifiedDividendsAndLtcgCents: d(5_000) }),
    );
    expect(withElectionStandard.federal.deductionUsed).toBe("standard");
    expect(withElectionStandard.federal.preferentialTaxCents).toBe(withoutElection.federal.preferentialTaxCents);
    expect(withElectionStandard.federal.incomeTaxCents).toBe(withoutElection.federal.incomeTaxCents);
    expect(withElectionStandard.invariants).toEqual([]);
  });

  it("property: includes all four portfolio royalty streams and directly connected expenses across 2022-2026 with PDF reconciliation", () => {
    const years = [2022, 2023, 2024, 2025, 2026] as const;
    runProperty({
      name: "Form 4952 includes all four portfolio royalty streams and expenses across 2022-2026",
      runs: 25,
      baseSeed: 0x4952_4001,
      generate: (rng) => ({
        taxYear: years[rng.int(0, years.length - 1)]!,
        interest: d(rng.int(0, 10_000)),
        schERoyalty: d(rng.int(5_000, 25_000)),
        schEExpense: d(rng.int(1_000, 4_000)),
        miscRoyalty: d(rng.int(2_000, 15_000)),
        k1Royalty: d(rng.int(2_000, 15_000)),
        ogGross: d(rng.int(8_000, 20_000)),
        ogOpex: d(rng.int(500, 2_000)),
        ogCostDepletion: d(rng.int(500, 2_000)),
        invInterest: d(rng.int(20_000, 80_000)),
      }),
      check: (g) => {
        const input = TaxReturnInputSchema.parse({
          ...baseSingle,
          taxYear: g.taxYear,
          electItemized: true,
          investmentInterestExpenseCents: g.invInterest,
          form1099Ints: g.interest > 0 ? [{ id: "i1", payer: "Bank", box1InterestCents: g.interest }] : [],
          form1099Miscs: [{ id: "m1", payer: "Publisher", box2RoyaltiesCents: g.miscRoyalty, subjectToSeTax: false }],
          scheduleK1s: [{ id: "k1", entityName: "Mineral LP", form: "1065", owner: "primary", royaltiesCents: g.k1Royalty }],
          scheduleEProperties: [
            { id: "roy1", name: "Patent Trust", isRoyalty: true, royaltiesReceivedCents: g.schERoyalty, otherExpensesCents: g.schEExpense },
          ],
          oilGasBreaks: {
            properties: [
              {
                id: "og1",
                propertyName: "Permian Royalty",
                isWorkingInterest: false,
                grossIncomeCents: g.ogGross,
                operatingExpensesCents: g.ogOpex,
                costDepletionCents: g.ogCostDepletion,
                isIndependentProducer: false,
              },
            ],
          },
        });
        const result = calculateReturn(input);
        const f4952 = result.federal.form4952!;
        const grossRoyalties = g.schERoyalty + g.miscRoyalty + g.k1Royalty + g.ogGross;
        const royaltyExpenses = g.schEExpense + g.ogOpex + g.ogCostDepletion;
        const expectedNii = Math.max(0, g.interest + grossRoyalties - royaltyExpenses);
        expect(f4952.portfolioRoyaltiesGrossCents).toBe(grossRoyalties);
        expect(f4952.portfolioRoyaltyExpensesCents).toBe(royaltyExpenses);
        expect(f4952.grossInvestmentIncomeCents).toBe(g.interest + grossRoyalties);
        expect(f4952.investmentExpensesCents).toBe(royaltyExpenses);
        expect(f4952.netInvestmentIncomeCents).toBe(expectedNii);
        expect(f4952.deductibleCents).toBe(Math.min(g.invInterest, expectedNii));
        expect(f4952.deductibleCents + f4952.carryforwardOutCents).toBe(g.invInterest);
        expect(result.invariants).toEqual([]);
        const mapped = mapForm4952Fields(input, result);
        const F = form4952FieldsForYear(g.taxYear);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.text[F.line4aGrossInvestmentIncome]).toBe(formatIrsDollarString(g.interest + grossRoyalties, "cents"));
        expect(mapped.text[F.line5InvestmentExpenses]).toBe(formatIrsDollarString(royaltyExpenses, "cents"));
        expect(mapped.text[F.line6NetInvestmentIncome]).toBe(formatIrsDollarString(expectedNii, "cents"));
        expect(() => reconcileTransferSheet(result, buildFilingTransferSheet(result))).not.toThrow();
      },
    });
  });

  it("property: net royalty losses reduce other investment income, clamp Line 6 at zero, and warn when combined with manual expenses", () => {
    runProperty({
      name: "Form 4952 net royalty loss and combined expense warning",
      runs: 20,
      baseSeed: 0x4952_4002,
      generate: (rng) => ({
        interest: d(rng.int(2_000, 15_000)),
        schERoyalty: d(rng.int(0, 5_000)),
        schELossExtra: d(rng.int(5_000, 20_000)),
        manualExpense: rng.int(0, 1) === 1 ? d(rng.int(500, 3_000)) : 0,
      }),
      check: ({ interest, schERoyalty, schELossExtra, manualExpense }) => {
        const schEExpense = schERoyalty + schELossExtra;
        const input = TaxReturnInputSchema.parse({
          ...baseSingle,
          electItemized: true,
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: interest }],
          scheduleEProperties: [
            {
              id: "roy-loss",
              name: "Dry Hole Royalty",
              isRoyalty: true,
              royaltiesReceivedCents: schERoyalty,
              otherExpensesCents: schEExpense,
            },
          ],
          scheduleA: { investmentInterest: { expensesCents: d(30_000), investmentExpensesCents: manualExpense } },
        });
        const result = calculateReturn(input);
        const f4952 = result.federal.form4952!;
        const expectedNii = Math.max(0, interest + schERoyalty - schEExpense - manualExpense);
        expect(f4952.netInvestmentIncomeCents).toBe(expectedNii);
        expect(f4952.deductibleCents).toBe(expectedNii);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((w) => w.code === "FORM_4952_ROYALTY_EXPENSES_COMBINED")).toBe(manualExpense > 0);
        expect(mapForm4952Fields(input, result).divergence).toBeUndefined();
      },
    });
  });

  it("property: excludes SE 1099-MISC Box 2 and working-interest oil & gas, deduplicates matching Schedule E royalties, and reduces NIIT", () => {
    runProperty({
      name: "Form 4952 excludes SE royalties and working interests and deduplicates Schedule E oil & gas",
      runs: 15,
      baseSeed: 0x4952_4003,
      generate: (rng) => ({
        seRoyalty: d(rng.int(5_000, 30_000)),
        workingGross: d(rng.int(10_000, 40_000)),
        portfolioRoyalty: d(rng.int(10_000, 30_000)),
        invInterest: d(rng.int(10_000, 25_000)),
      }),
      check: ({ seRoyalty, workingGross, portfolioRoyalty, invInterest }) => {
        const shared = {
          ...baseSingle,
          w2s: [{ id: "w1", owner: "primary" as const, employer: "Synthetic", box1WagesCents: d(260_000), box2FedWithheldCents: 0 }],
          electItemized: true,
          investmentInterestExpenseCents: invInterest,
          scheduleEProperties: [{ id: "roy-dup", name: "Eagle Ford Royalty", isRoyalty: true, royaltiesReceivedCents: portfolioRoyalty }],
        };
        const baseline = calculateReturn(TaxReturnInputSchema.parse(shared));
        const withExcludedAndDup = calculateReturn(
          TaxReturnInputSchema.parse({
            ...shared,
            form1099Miscs: [{ id: "m-se", payer: "Trade Pub", box2RoyaltiesCents: seRoyalty, subjectToSeTax: true }],
            oilGasBreaks: {
              properties: [
                { id: "og-dup", propertyName: "Eagle Ford Royalty", isWorkingInterest: false, grossIncomeCents: portfolioRoyalty },
                { id: "og-wi", propertyName: "Bakken WI", isWorkingInterest: true, grossIncomeCents: workingGross },
              ],
            },
          }),
        );
        expect(withExcludedAndDup.federal.form4952?.portfolioRoyaltiesGrossCents).toBe(portfolioRoyalty);
        expect(withExcludedAndDup.federal.form4952?.deductibleCents).toBe(baseline.federal.form4952?.deductibleCents);
        const withoutInvInterest = calculateReturn(TaxReturnInputSchema.parse({ ...shared, investmentInterestExpenseCents: 0 }));
        expect(baseline.federal.niitCents).toBeLessThan(withoutInvInterest.federal.niitCents);
        expect(withExcludedAndDup.invariants).toEqual([]);
      },
    });
  });
});

describe("IRC §1202 QSBS exclusion", () => {
  it("property: enforces pre-OBBBA per-issuer dollar caps by filing status ($10M Single/MFJ/HOH, $5M MFS) with 100% exclusion", () => {
    const caps: Array<[FilingStatus, number]> = [
      ["single", d(10_000_000)],
      ["mfj", d(10_000_000)],
      ["hoh", d(10_000_000)],
      ["mfs", d(5_000_000)],
    ];
    runProperty({
      name: "Pre-OBBBA §1202 per-issuer dollar cap across all filing statuses",
      runs: 16,
      baseSeed: 0x1202_0001,
      generate: (rng) => ({ statusIdx: rng.int(0, caps.length - 1), excessMillions: rng.int(1, 5), priorMillions: rng.int(0, 3) }),
      check: ({ statusIdx, excessMillions, priorMillions }) => {
        const [filingStatus, capCents] = caps[statusIdx]!;
        const priorCents = d(priorMillions * 1_000_000);
        const basisCents = d(100_000);
        const gainCents = capCents + d(excessMillions * 1_000_000);
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus,
          state: "none",
          roundingMode: "cents",
          capitalLots: [
            {
              id: "qsbs-1",
              source: "1099-b",
              broker: "Carta",
              description: "Acme Corp QSBS",
              symbol: "ACME",
              term: "long",
              dateAcquired: "2018-01-15",
              dateSold: "2025-06-01",
              proceedsCents: basisCents + gainCents,
              costBasisCents: basisCents,
              isQsbs: true,
              qsbsPriorEligibleGainCents: priorCents,
            },
          ],
        });
        const result = calculateReturn(input);
        const expectedCap = Math.max(Math.max(0, capCents - priorCents), basisCents * 10);
        expect(result.federal.qsbs?.totalExcludedGainCents).toBe(expectedCap);
        expect(result.federal.qsbs?.total28RateGainCents).toBe(0);
        expect(result.federal.qsbs?.totalAmtPreferenceCents).toBe(0);
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(gainCents - expectedCap);
        expect(result.federal.scheduleD.rate28GainCents).toBeUndefined();
        expect(result.invariants).toEqual([]);

        const f8949 = mapForm8949Sheets(input, result);
        const part2 = f8949.sheets[0]?.part2?.fields.text;
        const row0 = form8949RowFields(2, 0);
        expect(part2?.[row0.code]).toBe("Q");
        expect(() => reconcileTransferSheet(result, buildFilingTransferSheet(result))).not.toThrow();
      },
    });
  });

  it("property: applies OBBBA post-2025-07-04 $15M ($7.5M MFS) cap and 3yr=50%, 4yr=75%, 5yr+=100% schedule", () => {
    const cases: Array<[FilingStatus, number]> = [
      ["single", d(15_000_000)],
      ["mfj", d(15_000_000)],
      ["mfs", d(7_500_000)],
    ];
    const holdingTiers: Array<[string, 0 | 50 | 75 | 100]> = [
      ["2027-07-05", 0],
      ["2028-07-05", 50],
      ["2029-07-05", 75],
      ["2030-07-05", 100],
    ];
    runProperty({
      name: "OBBBA post-2025-07-04 QSBS $15M/$7.5M cap and tiered holding period exclusion",
      runs: 24,
      baseSeed: 0x1202_0002,
      generate: (rng) => ({ statusIdx: rng.int(0, cases.length - 1), tierIdx: rng.int(0, holdingTiers.length - 1) }),
      check: ({ statusIdx, tierIdx }) => {
        const [filingStatus, capCents] = cases[statusIdx]!;
        const [dateSold, expectedPct] = holdingTiers[tierIdx]!;
        const basisCents = d(50_000);
        const gainCents = d(20_000_000);
        const result = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2026,
            filingStatus,
            state: "none",
            roundingMode: "cents",
            capitalLots: [
              {
                id: "obbba-qsbs",
                source: "1099-b",
                broker: "Carta",
                description: "NewCo QSBS",
                symbol: "NEWCO",
                term: "long",
                qsbsAcquiredDate: "2025-07-05",
                dateSold,
                proceedsCents: basisCents + gainCents,
                costBasisCents: basisCents,
                isQsbs: true,
              },
            ],
          }),
        );
        const lotRes = result.federal.qsbs?.lots[0];
        expect(lotRes?.isPostObbba).toBe(true);
        expect(lotRes?.exclusionPercent).toBe(expectedPct);
        const expectedEligible = expectedPct > 0 ? capCents : 0;
        const expectedExcluded = (expectedEligible * expectedPct) / 100;
        expect(result.federal.qsbs?.totalExcludedGainCents).toBe(expectedExcluded);
        expect(result.federal.qsbs?.total28RateGainCents).toBe(expectedEligible - expectedExcluded);
        expect(result.federal.qsbs?.totalAmtPreferenceCents).toBe(0);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("property: 10x aggregate basis cap exceeds dollar cap when basis is large and survives exhausted dollar cap", () => {
    runProperty({
      name: "§1202 10x basis cap prong dominates when 10x basis exceeds remaining dollar cap",
      runs: 15,
      baseSeed: 0x1202_0003,
      generate: (rng) => ({ basisMillions: rng.int(2, 5), priorExhausted: rng.bool() }),
      check: ({ basisMillions, priorExhausted }) => {
        const basisCents = d(basisMillions * 1_000_000);
        const tenXBasis = basisCents * 10;
        const gainCents = tenXBasis + d(5_000_000);
        const result = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            capitalLots: [
              {
                id: "high-basis-qsbs",
                source: "1099-b",
                broker: "Carta",
                description: "CapHeavy Inc",
                symbol: "CAPH",
                term: "long",
                dateAcquired: "2019-03-01",
                dateSold: "2025-05-01",
                proceedsCents: basisCents + gainCents,
                costBasisCents: basisCents,
                isQsbs: true,
                qsbsPriorEligibleGainCents: priorExhausted ? d(10_000_000) : 0,
              },
            ],
          }),
        );
        expect(result.federal.qsbs?.totalExcludedGainCents).toBe(tenXBasis);
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(d(5_000_000));
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("property: taxes non-excluded 50%/75% QSBS gain at 28% rate and adds 7% AMT preference for pre-Sept 27, 2010 stock", () => {
    runProperty({
      name: "50%/75% pre-2010 QSBS routes taxable portion to 28% rate and triggers 7% AMT preference",
      runs: 16,
      baseSeed: 0x1202_0004,
      generate: (rng) => ({ pct: rng.bool() ? (50 as const) : (75 as const), gainDollars: rng.int(200_000, 1_000_000) }),
      check: ({ pct, gainDollars }) => {
        const gainCents = d(gainDollars);
        const acquiredDate = pct === 50 ? "2008-06-01" : "2009-06-01";
        const highWages = [
          { id: "w1", owner: "primary" as const, employer: "Synthetic", box1WagesCents: d(800_000), box2FedWithheldCents: 0 },
        ];

        const wagesOnly = calculateReturn(
          TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents", w2s: highWages }),
        );

        const qsbsResult = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            roundingMode: "cents",
            w2s: highWages,
            capitalLots: [
              {
                id: "pre2010",
                source: "1099-b",
                broker: "Carta",
                description: "LegacyCo QSBS",
                symbol: "LEG",
                term: "long",
                dateAcquired: acquiredDate,
                dateSold: "2025-08-01",
                proceedsCents: gainCents,
                costBasisCents: 0,
                isQsbs: true,
              },
            ],
          }),
        );

        const excludedCents = Math.round((gainCents * pct) / 100);
        const taxable28Cents = gainCents - excludedCents;
        const expectedAmtPref = Math.round((excludedCents * 7) / 100);

        expect(qsbsResult.federal.qsbs?.totalExcludedGainCents).toBe(excludedCents);
        expect(qsbsResult.federal.qsbs?.total28RateGainCents).toBe(taxable28Cents);
        expect(qsbsResult.federal.scheduleD.rate28GainCents).toBe(taxable28Cents);
        expect(qsbsResult.federal.qsbs?.totalAmtPreferenceCents).toBe(expectedAmtPref);
        expect(qsbsResult.federal.form6251?.qsbsAmtPreferenceCents).toBe(expectedAmtPref);

        const marginalIncomeTaxCents = qsbsResult.federal.incomeTaxCents - wagesOnly.federal.incomeTaxCents;
        const expected28TaxCents = Math.round(taxable28Cents * 0.28);
        expect(Math.abs(marginalIncomeTaxCents - expected28TaxCents)).toBeLessThanOrEqual(1);
        expect(qsbsResult.invariants).toEqual([]);
        expect(() => reconcileTransferSheet(qsbsResult, buildFilingTransferSheet(qsbsResult))).not.toThrow();
      },
    });
  });

  it("property: preserves bit-for-bit backward compatibility when Form 4952 and QSBS fields are absent", () => {
    runProperty({
      name: "Omitted Form 4952 and QSBS fields leave existing returns untouched",
      runs: 15,
      baseSeed: 0x1202_0005,
      generate: (rng) => ({ wages: d(rng.int(60_000, 350_000)), ltcg: d(rng.int(1_000, 100_000)), interest: d(rng.int(0, 10_000)) }),
      check: ({ wages, ltcg, interest }) => {
        const result = calculateReturn(
          TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            roundingMode: "cents",
            w2s: [{ id: "w1", owner: "primary", employer: "Synthetic", box1WagesCents: wages, box2FedWithheldCents: 0 }],
            form1099Ints: interest > 0 ? [{ id: "i1", payer: "Bank", box1InterestCents: interest }] : [],
            capitalLots: [
              {
                id: "reg-lt",
                source: "1099-b",
                broker: "Synthetic",
                description: "Index ETF",
                term: "long",
                proceedsCents: ltcg + d(10_000),
                costBasisCents: d(10_000),
              },
            ],
          }),
        );
        expect(result.federal.form4952).toBeUndefined();
        expect(result.federal.qsbs).toBeUndefined();
        expect(result.federal.scheduleD.rate28GainCents).toBeUndefined();
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(ltcg);
        expect(result.invariants).toEqual([]);
        expect(() => reconcileTransferSheet(result, buildFilingTransferSheet(result))).not.toThrow();
      },
    });
  });
});
