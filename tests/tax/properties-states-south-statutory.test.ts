import { describe, expect, it } from "vitest";
import { d, FEDERAL_YEAR_TABLES } from "../../src/tax/core/params-years.js";
import { FILING_STATUSES } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { baseDraft, lineCents } from "../helpers/properties-states-south-statutory-helpers.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("South statutory fixes (AL, AR, MO, SC, LA, MS)", () => {
  it("AL: deducts Schedule A (FICA + 50% SE tax + 4% medical floor), adds back educator/student loan, and allows unlimited capital loss", () => {
    runProperty({
      name: "AL Schedule A, non-conformity add-backs, and unlimited capital loss",
      runs: 80,
      baseSeed: 0x50_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.int(d(40_000), d(220_000)),
        medicalCents: rng.int(d(3_000), d(20_000)),
        mortgageCents: rng.int(0, d(12_000)),
        educatorCents: rng.int(d(100), d(300)),
        studentLoanCents: rng.int(d(500), d(2_500)),
        ltLossCents: rng.int(d(10_000), d(40_000)),
      }),
      check: ({ taxYear, filingStatus, wagesCents, medicalCents, mortgageCents, educatorCents, studentLoanCents, ltLossCents }) => {
        const plain = calculateReturn(baseDraft("AL", taxYear, filingStatus, wagesCents));
        const withScheduleA = calculateReturn(
          baseDraft("AL", taxYear, filingStatus, wagesCents, {
            scheduleA: {
              medicalExpensesCents: medicalCents,
              stateAndLocalTaxesCents: d(10_000),
              mortgageInterestCents: mortgageCents,
              charitableCashCents: 0,
              charitableNonCashCents: 0,
              otherItemizedCents: 0,
            },
          }),
        );
        const oasdiCap = FEDERAL_YEAR_TABLES[taxYear].oasdiWageBaseCents;
        const expectedFica = Math.round(Math.min(wagesCents, oasdiCap) * 0.062) + Math.round(wagesCents * 0.0145);
        const expectedMed = Math.max(0, medicalCents - Math.round(wagesCents * 0.04));
        const expectedItemized = expectedFica + expectedMed + mortgageCents;
        expect(lineCents(withScheduleA, "3")).toBeGreaterThanOrEqual(expectedItemized);
        expect(withScheduleA.state.taxableIncomeCents).toBeLessThanOrEqual(plain.state.taxableIncomeCents);

        const withAddBacks = calculateReturn(
          baseDraft("AL", taxYear, filingStatus, wagesCents, {
            educatorExpenses: { primaryExpensesCents: educatorCents },
            studentLoanInterest: { interestPaidCents: studentLoanCents },
          }),
        );
        expect(withAddBacks.federal.agiCents).toBeLessThan(plain.federal.agiCents);
        const addBackDiff = plain.federal.agiCents - withAddBacks.federal.agiCents;
        expect(addBackDiff).toBeGreaterThan(0);
        expect(withAddBacks.state.taxableIncomeCents).toBeGreaterThanOrEqual(plain.state.taxableIncomeCents);

        const withCapLoss = calculateReturn(
          baseDraft("AL", taxYear, filingStatus, wagesCents, {
            capitalLots: [
              {
                id: "l1",
                source: "1099-b",
                broker: "Broker",
                description: "TEST",
                symbol: "TEST",
                dateAcquired: "2020-01-01",
                dateSold: `${taxYear}-06-01`,
                proceedsCents: d(1_000),
                costBasisCents: d(1_000) + ltLossCents,
                term: "long",
              },
            ],
          }),
        );
        const fedCapLimit = filingStatus === "mfs" ? d(1_500) : d(3_000);
        expect(plain.federal.agiCents - withCapLoss.federal.agiCents).toBe(fedCapLimit);
        expect(plain.state.taxableIncomeCents - withCapLoss.state.taxableIncomeCents).toBeGreaterThan(fedCapLimit);
      },
    });
  });

  it("AR: grants HoH 2nd personal credit, Form AR3 itemized deductions, 50% SE add-back, and § 26-51-301 low-income credit", () => {
    runProperty({
      name: "AR HoH credit, AR3 itemized, SE add-back, and low-income table",
      runs: 80,
      baseSeed: 0x50_0002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.int(d(40_000), d(120_000)),
        deps: rng.int(0, 3),
        charityCents: rng.int(d(6_000), d(18_000)),
        seProfitCents: rng.int(d(15_000), d(60_000)),
        hsaCents: rng.int(d(500), d(3_000)),
      }),
      check: ({ taxYear, wagesCents, deps, charityCents, seProfitCents, hsaCents }) => {
        const dependents = Array.from({ length: deps }, () => ({ qualifyingChildUnder17: true }));
        const singleRes = calculateReturn(baseDraft("AR", taxYear, "single", wagesCents, { federalDependentCredits: { dependents } }));
        const hohRes = calculateReturn(baseDraft("AR", taxYear, "hoh", wagesCents, { federalDependentCredits: { dependents } }));
        expect(lineCents(hohRes, "6") - lineCents(hohRes, "8")).toBe(lineCents(singleRes, "6") - lineCents(singleRes, "8") + d(29));

        const itemizedRes = calculateReturn(
          baseDraft("AR", taxYear, "single", wagesCents, {
            scheduleA: {
              medicalExpensesCents: 0,
              stateAndLocalTaxesCents: d(8_000),
              mortgageInterestCents: 0,
              charitableCashCents: charityCents,
              charitableNonCashCents: 0,
              otherItemizedCents: 0,
            },
          }),
        );
        const expectedArCharity = taxYear >= 2026 ? Math.max(0, charityCents - Math.round(wagesCents * 0.005)) : charityCents;
        expect(lineCents(itemizedRes, "3")).toBe(expectedArCharity);
        expect(itemizedRes.state.totalTaxCents).toBeLessThan(singleRes.state.totalTaxCents);

        const seRes = calculateReturn(
          baseDraft("AR", taxYear, "single", 0, {
            scheduleCNetProfitCents: seProfitCents,
            hsa: { coverage: "self", directContributionsCents: hsaCents },
          }),
        );
        expect(seRes.state.taxableIncomeCents).toBe(
          Math.max(0, seRes.federal.agiCents + seRes.federal.deductibleHalfSeTaxCents - lineCents(seRes, "3")),
        );

        const lowIncomeSingle = calculateReturn(baseDraft("AR", taxYear, "single", d(12_000)));
        expect(lowIncomeSingle.state.totalTaxCents).toBe(0);
      },
    });
  });

  it("MO: computes MFJ separate spouse tax, HoH +$1,400 std ded, 2025+ 100% cap gain deduction, and WFTC", () => {
    runProperty({
      name: "MO separate spouse tax, HoH +$1,400, 2025+ LTCG, and WFTC",
      runs: 80,
      baseSeed: 0x50_0003,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        w1Cents: rng.int(d(45_000), d(120_000)),
        w2Cents: rng.int(d(35_000), d(100_000)),
        capGainCents: rng.int(d(10_000), d(80_000)),
      }),
      check: ({ taxYear, w1Cents, w2Cents, capGainCents }) => {
        const singleEarner = calculateReturn(baseDraft("MO", taxYear, "mfj", w1Cents + w2Cents));
        const dualEarner = calculateReturn(
          baseDraft("MO", taxYear, "mfj", w1Cents, {
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "A",
                box1WagesCents: w1Cents,
                box2FedWithheldCents: 0,
                state: "MO",
                box17StateWithheldCents: 0,
              },
              {
                id: "w2",
                owner: "spouse",
                employer: "B",
                box1WagesCents: w2Cents,
                box2FedWithheldCents: 0,
                state: "MO",
                box17StateWithheldCents: 0,
              },
            ],
          }),
        );
        expect(dualEarner.state.totalTaxCents).toBeLessThanOrEqual(singleEarner.state.totalTaxCents);

        const hohRes = calculateReturn(baseDraft("MO", taxYear, "hoh", w1Cents));
        expect(lineCents(hohRes, "3")).toBe(hohRes.federal.deductionCents + d(1_400));

        const withGain = calculateReturn(
          baseDraft("MO", taxYear, "single", w1Cents, {
            capitalLots: [
              {
                id: "g1",
                source: "1099-b",
                broker: "Broker",
                description: "GAIN",
                symbol: "GAIN",
                dateAcquired: "2020-01-01",
                dateSold: `${taxYear}-07-01`,
                proceedsCents: d(10_000) + capGainCents,
                costBasisCents: d(10_000),
                term: "long",
              },
            ],
          }),
        );
        if (taxYear >= 2025) {
          expect(lineCents(withGain, "2b")).toBe(capGainCents);
        } else {
          expect(lineCents(withGain, "2b")).toBe(0);
        }

        const eitcEligible = calculateReturn(
          baseDraft("MO", taxYear, "hoh", d(32_000), {
            federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }, { qualifyingChildUnder17: true }] },
          }),
        );
        const expectedWftcRate = taxYear === 2022 ? 0n : taxYear === 2023 ? 10n : 20n;
        const rawWftc = Number((BigInt(eitcEligible.federal.earnedIncomeCreditCents) * expectedWftcRate + 50n) / 100n);
        expect(lineCents(eitcEligible, "8")).toBe(Math.min(lineCents(eitcEligible, "7"), rawWftc));
        expect(eitcEligible.state.totalTaxCents).toBeGreaterThanOrEqual(0);
      },
    });
  });

  it("SC: adds back 2025 OBBBA standard deduction bump and OBBBA deductions while 2026 uses AGI + SCIAD", () => {
    runProperty({
      name: "SC 2025 OBBBA add-backs and 2026 AGI decoupling",
      runs: 60,
      baseSeed: 0x50_0004,
      generate: (rng) => ({
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        wagesCents: rng.int(d(45_000), d(130_000)),
        tipsCents: rng.int(d(1_000), d(10_000)),
      }),
      check: ({ filingStatus, wagesCents, tipsCents }) => {
        const plain2025 = calculateReturn(baseDraft("SC", 2025, filingStatus, wagesCents));
        const tips2025 = calculateReturn(
          baseDraft("SC", 2025, filingStatus, wagesCents, { obbbDeductions: { qualifiedTipsCents: tipsCents } }),
        );
        expect(tips2025.federal.taxableIncomeCents).toBeLessThan(plain2025.federal.taxableIncomeCents);
        expect(tips2025.state.taxableIncomeCents).toBe(plain2025.state.taxableIncomeCents);

        const zero2025 = calculateReturn(baseDraft("SC", 2025, filingStatus, 0));
        expect(zero2025.state.taxableIncomeCents).toBe(0);
        expect(zero2025.state.totalTaxCents).toBe(0);

        const tips2026 = calculateReturn(
          baseDraft("SC", 2026, filingStatus, wagesCents, { obbbDeductions: { qualifiedTipsCents: tipsCents } }),
        );
        const plain2026 = calculateReturn(baseDraft("SC", 2026, filingStatus, wagesCents));
        expect(tips2026.state.taxableIncomeCents).toBe(plain2026.state.taxableIncomeCents);
      },
    });
  });

  it("LA: uses Single brackets for 2022-2024 HoH, $1k dep/senior exemption, 5% refundable EITC, and tiered CDCC", () => {
    runProperty({
      name: "LA HoH brackets, 2022-2024 exemptions, refundable EITC, and CDCC",
      runs: 80,
      baseSeed: 0x50_0005,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.int(d(15_000), d(90_000)),
        careCents: rng.int(d(1_000), d(3_000)),
      }),
      check: ({ taxYear, wagesCents, careCents }) => {
        const lowIncomeEitc = calculateReturn(
          baseDraft("LA", taxYear, "hoh", d(12_000), {
            federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }] },
            dependentCareExpensesCents: careCents,
            dependentCareQualifyingPersons: 1,
          }),
        );
        expect(lowIncomeEitc.state.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(lowIncomeEitc.state.refundableCreditsCents ?? 0).toBeGreaterThan(0);
        expect(lowIncomeEitc.state.refundCents).toBe(lowIncomeEitc.state.refundableCreditsCents ?? 0);

        const hohHigh = calculateReturn(baseDraft("LA", 2024, "hoh", d(70_000)));
        const singleHigh = calculateReturn(baseDraft("LA", 2024, "single", d(70_000)));
        expect(hohHigh.state.totalTaxCents).toBeLessThan(singleHigh.state.totalTaxCents);

        const dep2024 = calculateReturn(
          baseDraft("LA", 2024, "single", wagesCents, {
            federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true }] },
            obbbDeductions: { primaryAge65OrOlder: true },
          }),
        );
        const noDep2024 = calculateReturn(baseDraft("LA", 2024, "single", wagesCents));
        expect(lineCents(dep2024, "3") - lineCents(noDep2024, "3")).toBe(d(2_000));
      },
    });
  });

  it("MS: grants age 65+ $1,500 exemption, adds back educator/student loan, and applies MS Schedule A", () => {
    runProperty({
      name: "MS age 65+ exemption, add-backs, and Schedule A",
      runs: 80,
      baseSeed: 0x50_0006,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.int(d(40_000), d(120_000)),
        charityCents: rng.int(d(6_000), d(15_000)),
        educatorCents: rng.int(d(100), d(300)),
        studentLoanCents: rng.int(d(500), d(2_500)),
      }),
      check: ({ taxYear, filingStatus, wagesCents, charityCents, educatorCents, studentLoanCents }) => {
        const plain = calculateReturn(baseDraft("MS", taxYear, filingStatus, wagesCents));
        const senior = calculateReturn(
          baseDraft("MS", taxYear, filingStatus, wagesCents, { obbbDeductions: { primaryAge65OrOlder: true } }),
        );
        expect(lineCents(senior, "4") - lineCents(plain, "4")).toBe(d(1_500));

        const itemized = calculateReturn(
          baseDraft("MS", taxYear, filingStatus, wagesCents, {
            scheduleA: {
              medicalExpensesCents: 0,
              stateAndLocalTaxesCents: d(10_000),
              mortgageInterestCents: 0,
              charitableCashCents: charityCents,
              charitableNonCashCents: 0,
              otherItemizedCents: 0,
            },
          }),
        );
        const expectedMsCharity = taxYear >= 2026 ? Math.max(0, charityCents - Math.round(wagesCents * 0.005)) : charityCents;
        expect(lineCents(itemized, "3")).toBe(expectedMsCharity);
        expect(itemized.state.taxableIncomeCents).toBeLessThan(plain.state.taxableIncomeCents);

        const withAddBacks = calculateReturn(
          baseDraft("MS", taxYear, filingStatus, wagesCents, {
            educatorExpenses: { primaryExpensesCents: educatorCents },
            studentLoanInterest: { interestPaidCents: studentLoanCents },
          }),
        );
        expect(withAddBacks.federal.agiCents).toBeLessThan(plain.federal.agiCents);
        expect(withAddBacks.state.taxableIncomeCents).toBe(plain.state.taxableIncomeCents);
      },
    });
  });

  it("AR low-income table: honors 2025 $14,643 zero-tax boundary and disqualifies on total income above ceiling", () => {
    runProperty({
      name: "AR low-income table boundary and total-income ceiling",
      runs: 60,
      baseSeed: 0x50_0007,
      generate: (rng) => ({ wagesCents: rng.int(d(14_701), d(17_500)), treasuryCents: rng.int(d(6_000), d(12_000)) }),
      check: ({ wagesCents, treasuryCents }) => {
        const atZeroMax = calculateReturn(baseDraft("AR", 2025, "single", d(14_643)));
        expect(atZeroMax.state.totalTaxCents).toBe(0);

        const aboveStep = calculateReturn(baseDraft("AR", 2025, "single", d(14_701)));
        expect(aboveStep.state.totalTaxCents).toBe(0);

        const belowCeiling = calculateReturn(baseDraft("AR", 2025, "single", wagesCents));
        expect(belowCeiling.state.totalTaxCents).toBeLessThan(lineCents(belowCeiling, "6"));

        const highTotalWithTreasury = calculateReturn(
          baseDraft("AR", 2025, "single", d(13_000), {
            form1099Ints: [
              {
                id: "i1",
                payer: "Treasury",
                box1InterestCents: treasuryCents,
                box3UsTreasuryInterestCents: treasuryCents,
                box4FedWithheldCents: 0,
                box8TaxExemptInterestCents: 0,
              },
            ],
          }),
        );
        expect(lineCents(highTotalWithTreasury, "8")).toBe(Math.max(0, lineCents(highTotalWithTreasury, "6") - d(89)));
      },
    });
  });
});
