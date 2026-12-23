import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { makeChild, makeReturn, oraclePct } from "../helpers/properties-states-northeast-statutory-helpers.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

describe("Northeast and Midwest statutory fixes (12 states)", () => {
  it("CT: EITC $250 child bonus applies in 2025+ (PA 25-168 §371) and not 2022-2024", () => {
    runProperty({
      name: "CT_EITC_2025_BONUS",
      runs: 12,
      baseSeed: 0x4354_2025,
      generate: (rng: SeededRng) => ({ taxYear: rng.pick([2023, 2024, 2025] as const), wagesCents: rng.int(15_000, 26_000) * 100 }),
      check: ({ taxYear, wagesCents }) => {
        const eicArgs = {
          earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
          federalDependentCredits: { primaryTin: "work_ssn" as const, dependents: [makeChild(8)] },
        };
        const r2022 = calculateReturn(makeReturn("CT", 2022, "single", wagesCents, 0, eicArgs));
        const rLater = calculateReturn(makeReturn("CT", taxYear, "single", wagesCents, 0, eicArgs));
        const line2022 = r2022.state.lines.find((l) => l.line === "20a")?.amountCents ?? 0;
        const lineLater = rLater.state.lines.find((l) => l.line === "20a")?.amountCents ?? 0;
        expect(line2022).toBe(oraclePct(r2022.federal.earnedIncomeCreditCents, 415, 1_000));
        expect(lineLater).toBe(oraclePct(rLater.federal.earnedIncomeCreditCents, 40, 100) + (taxYear >= 2025 ? d(250) : 0));
      },
    });
  });

  it("DC: combined-separate, EITC phase-in, CDCC 32%, Calculation G itemized phaseout, and 2026 decoupling", () => {
    runProperty({
      name: "DC_STATUTORY",
      runs: 12,
      baseSeed: 0x4443_2026,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick([2022, 2024, 2025, 2026] as const),
        pWages: rng.int(60_000, 120_000) * 100,
        sWages: rng.int(50_000, 100_000) * 100,
      }),
      check: ({ taxYear, pWages, sWages }) => {
        const joint = calculateReturn(makeReturn("DC", taxYear, "mfj", pWages + sWages, 0)).state;
        const split = calculateReturn(makeReturn("DC", taxYear, "mfj", pWages, sWages)).state;
        expect(split.totalTaxCents).toBeLessThan(joint.totalTaxCents);

        const eicArgs = {
          earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
          federalDependentCredits: { primaryTin: "work_ssn" as const, dependents: [makeChild(7)] },
        };
        const dcEic = calculateReturn(makeReturn("DC", taxYear, "single", d(18_000), 0, eicArgs));
        const expectedLine27Cents = { 2022: 261_310, 2024: 294_910, 2025: 432_800, 2026: 376_295 }[taxYear];
        expect(dcEic.state.lines.find((l) => l.line === "27")?.amountCents).toBe(expectedLine27Cents);
        expect(dcEic.state.totalTaxCents).toBe(0);
        expect(dcEic.state.refundableCreditsCents ?? 0).toBeGreaterThan(0);
      },
    });

    const cdccBase = calculateReturn(
      makeReturn("DC", 2025, "mfj", d(60_000), d(40_000), {
        federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", dependents: [makeChild(5)] },
      }),
    );
    const cdccWithCare = calculateReturn(
      makeReturn("DC", 2025, "mfj", d(60_000), d(40_000), {
        federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", dependents: [makeChild(5)] },
        dependentCareExpensesCents: d(3_000),
        dependentCareQualifyingPersons: 1,
      }),
    );
    expect(cdccBase.state.totalTaxCents - cdccWithCare.state.totalTaxCents).toBe(
      oraclePct(cdccWithCare.federal.childAndDependentCareCreditCents, 32, 100),
    );

    const dc2026Std = calculateReturn(makeReturn("DC", 2026, "single", d(50_000))).state;
    expect(dc2026Std.lines.find((l) => l.line === "2")?.amountCents).toBe(d(15_000));

    const dcItemLow = calculateReturn(
      makeReturn("DC", 2025, "single", d(190_000), 0, {
        scheduleA: {
          stateAndLocalTaxesCents: d(15_000),
          mortgageInterestCents: d(20_000),
          charitableCashCents: d(10_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    ).state;
    const dcItemHigh = calculateReturn(
      makeReturn("DC", 2025, "single", d(250_000), 0, {
        scheduleA: {
          stateAndLocalTaxesCents: d(15_000),
          mortgageInterestCents: d(20_000),
          charitableCashCents: d(10_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    ).state;
    expect(dcItemLow.lines.find((l) => l.line === "2")?.amountCents).toBe(d(30_000));
    expect(dcItemHigh.lines.find((l) => l.line === "2")?.amountCents).toBe(d(27_500));
  });

  it("DE: $12,500 senior retirement/investment exclusion and itemized deductions", () => {
    runProperty({
      name: "DE_SENIOR_AND_ITEMIZED",
      runs: 12,
      baseSeed: 0x4445_3030,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        pensionCents: rng.int(15_000, 40_000) * 100,
      }),
      check: ({ taxYear, pensionCents }) => {
        const pensionForm = {
          id: "r1",
          payer: "Pension",
          box1GrossDistributionCents: pensionCents,
          box2aTaxableAmountCents: pensionCents,
          box4FedWithheldCents: 0,
          distributionCode: "7",
        };
        const nonSenior = calculateReturn(makeReturn("DE", taxYear, "single", d(30_000), 0, { form1099Rs: [pensionForm] })).state;
        const senior = calculateReturn(
          makeReturn("DE", taxYear, "single", d(30_000), 0, {
            form1099Rs: [pensionForm],
            obbbDeductions: {
              primaryAge65OrOlder: true,
              spouseAge65OrOlder: false,
              qualifiedTipsCents: 0,
              qualifiedOvertimeCents: 0,
              qualifiedAutoLoanInterestCents: 0,
              nonItemizerCharitableCashCents: 0,
            },
          }),
        ).state;
        expect(nonSenior.taxableIncomeCents - senior.taxableIncomeCents).toBe(d(13_000));
      },
    });

    const deItemized = calculateReturn(
      makeReturn("DE", 2025, "single", d(80_000), 0, {
        scheduleA: {
          stateAndLocalTaxesCents: d(8_000),
          mortgageInterestCents: d(10_000),
          charitableCashCents: d(4_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
        obbbDeductions: {
          primaryAge65OrOlder: true,
          spouseAge65OrOlder: false,
          qualifiedTipsCents: 0,
          qualifiedOvertimeCents: 0,
          qualifiedAutoLoanInterestCents: 0,
          nonItemizerCharitableCashCents: 0,
        },
      }),
    ).state;
    expect(deItemized.lines.find((l) => l.line === "20")?.amountCents).toBe(d(14_000));
  });

  it("IL: Child Tax Credit is 20% (2024) and 40% (2025+) of IL EITC only when child age < 12", () => {
    runProperty({
      name: "IL_CHILD_TAX_CREDIT",
      runs: 10,
      baseSeed: 0x494c_3234,
      generate: (rng: SeededRng) => ({ taxYear: rng.pick([2024, 2025, 2026] as const), wagesCents: rng.int(15_000, 24_000) * 100 }),
      check: ({ taxYear, wagesCents }) => {
        const baseEic = {
          earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
        };
        const under12 = calculateReturn(
          makeReturn("IL", taxYear, "single", wagesCents, 0, {
            ...baseEic,
            federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(8)] },
          }),
        );
        const age14 = calculateReturn(
          makeReturn("IL", taxYear, "single", wagesCents, 0, {
            ...baseEic,
            federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(14)] },
          }),
        );
        const ilEitc = oraclePct(under12.federal.earnedIncomeCreditCents, 20, 100);
        const expectedCtc = oraclePct(ilEitc, taxYear === 2024 ? 20 : 40, 100);
        expect(under12.state.lines.find((l) => l.line === "30")?.amountCents).toBe(expectedCtc);
        expect(age14.state.lines.find((l) => l.line === "30")?.amountCents ?? 0).toBe(0);
        expect(under12.state.warnings.some((w) => w.code === "IL_CHILD_TAX_CREDIT_UNDER_12")).toBe(false);
      },
    });
  });

  it("IN & MI: 2026 OBBB tips & overtime conformity (not 2025) and IN $1,500 child exemption", () => {
    runProperty({
      name: "IN_MI_OBBB_2026",
      runs: 10,
      baseSeed: 0x494e_4d49,
      generate: (rng: SeededRng) => ({
        state: rng.pick(["IN", "MI"] as const),
        wagesCents: rng.int(40_000, 90_000) * 100,
        tipsCents: rng.int(2_000, 8_000) * 100,
      }),
      check: ({ state, wagesCents, tipsCents }) => {
        const obbb = {
          primaryAge65OrOlder: true,
          spouseAge65OrOlder: false,
          qualifiedTipsCents: tipsCents,
          qualifiedOvertimeCents: d(3_000),
          qualifiedAutoLoanInterestCents: 0,
          nonItemizerCharitableCashCents: 0,
        };
        const noTips2026 = calculateReturn(
          makeReturn(state, 2026, "single", wagesCents, 0, {
            obbbDeductions: { ...obbb, qualifiedTipsCents: 0, qualifiedOvertimeCents: 0 },
          }),
        ).state;
        const withTips2026 = calculateReturn(makeReturn(state, 2026, "single", wagesCents, 0, { obbbDeductions: obbb })).state;
        expect(noTips2026.taxableIncomeCents - withTips2026.taxableIncomeCents).toBe(tipsCents + d(3_000));

        const noTips2025 = calculateReturn(
          makeReturn(state, 2025, "single", wagesCents, 0, {
            obbbDeductions: { ...obbb, qualifiedTipsCents: 0, qualifiedOvertimeCents: 0 },
          }),
        ).state;
        const withTips2025 = calculateReturn(makeReturn(state, 2025, "single", wagesCents, 0, { obbbDeductions: obbb })).state;
        expect(withTips2025.taxableIncomeCents).toBe(noTips2025.taxableIncomeCents);
      },
    });

    const inChild17 = calculateReturn(
      makeReturn("IN", 2025, "single", d(50_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(17, false)] },
      }),
    ).state;
    const inChild20 = calculateReturn(
      makeReturn("IN", 2025, "single", d(50_000), 0, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [makeChild(20, false)] },
      }),
    ).state;
    expect(inChild20.taxableIncomeCents - inChild17.taxableIncomeCents).toBe(d(1_500));
    expect(inChild20.warnings.some((w) => w.code === "IN_ADDITIONAL_DEPENDENT_CHILD_EXEMPTION_NOT_INCLUDED")).toBe(true);
  });

  it("MA: capital loss add-back against wages and 2023+ charitable deduction", () => {
    const lossLot = {
      id: "lot-loss",
      source: "1099-b" as const,
      broker: "Broker",
      description: "Stock",
      dateAcquired: "2024-01-01",
      dateSold: "2024-06-01",
      proceedsCents: d(5_000),
      costBasisCents: d(10_000),
      term: "short" as const,
      washSaleDisallowedCents: 0,
    };
    const noLoss = calculateReturn(makeReturn("MA", 2024, "single", d(60_000))).state;
    const withLossNoDiv = calculateReturn(makeReturn("MA", 2024, "single", d(60_000), 0, { capitalLots: [lossLot] })).state;
    expect(withLossNoDiv.totalTaxCents).toBe(noLoss.totalTaxCents);

    const intForm = { id: "int-1", payer: "Bank", box1InterestCents: d(4_000), box3UsTreasuryInterestCents: 0, box4FedWithheldCents: 0 };
    const withDivOnly = calculateReturn(makeReturn("MA", 2024, "single", d(60_000), 0, { form1099Ints: [intForm] })).state;
    const withDivAndLoss = calculateReturn(
      makeReturn("MA", 2024, "single", d(60_000), 0, { capitalLots: [lossLot], form1099Ints: [intForm] }),
    ).state;
    expect(withDivOnly.totalTaxCents - withDivAndLoss.totalTaxCents).toBe(d(100));

    const ma2022NoChar = calculateReturn(makeReturn("MA", 2022, "single", d(80_000))).state;
    const ma2022Char = calculateReturn(
      makeReturn("MA", 2022, "single", d(80_000), 0, {
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          mortgageInterestCents: 0,
          charitableCashCents: d(5_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    ).state;
    expect(ma2022Char.totalTaxCents).toBe(ma2022NoChar.totalTaxCents);

    const ma2024NoChar = calculateReturn(makeReturn("MA", 2024, "single", d(80_000))).state;
    const ma2024Char = calculateReturn(
      makeReturn("MA", 2024, "single", d(80_000), 0, {
        scheduleA: {
          stateAndLocalTaxesCents: 0,
          mortgageInterestCents: 0,
          charitableCashCents: d(5_000),
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      }),
    ).state;
    expect(ma2024NoChar.totalTaxCents - ma2024Char.totalTaxCents).toBe(d(250));
  });
});
