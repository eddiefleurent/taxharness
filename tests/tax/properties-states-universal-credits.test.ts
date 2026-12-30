import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const buildDeps = (count: number, under17Count: number) =>
  Array.from({ length: count }, (_, idx) => ({
    qualifyingChildUnder17: idx < under17Count,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  }));

const baseReturn = (
  state: "MA" | "ID" | "IA" | "AL" | "HI",
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
): TaxReturnInputDraft => ({
  taxYear,
  filingStatus,
  state,
  roundingMode: "cents",
  w2s:
    wagesCents > 0
      ? [
          {
            id: "w2-1",
            owner: "primary",
            employer: "Employer",
            state,
            box1WagesCents: wagesCents,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ]
      : [],
});

describe("State universal credits and exemptions (MA, ID, IA, AL, HI)", () => {
  it("MA deducts FICA up to $2,000/adult, adds $1,000/dep and $700/senior exemptions, $440/dep CFTC (2024+), and 40% EITC", () => {
    runProperty({
      name: "MA FICA, exemptions, CFTC, and EITC",
      runs: 60,
      baseSeed: 0x51_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        primaryWages: rng.cents(10_000, 120_000),
        spouseWages: rng.cents(5_000, 60_000),
        depCount: rng.int(0, 3),
        seniorPrimary: rng.bool(0.4),
        seniorSpouse: rng.bool(0.4),
      }),
      check: (c) => {
        const base = baseReturn("MA", c.taxYear, c.filingStatus, c.primaryWages);
        const withSpouseW2: TaxReturnInputDraft = {
          ...base,
          w2s: [
            ...(base.w2s ?? []),
            ...(c.filingStatus === "mfj"
              ? [
                  {
                    id: "w2-2",
                    owner: "spouse" as const,
                    employer: "Spouse Employer",
                    state: "MA",
                    box1WagesCents: c.spouseWages,
                    box2FedWithheldCents: 0,
                    box17StateWithheldCents: 0,
                  },
                ]
              : []),
          ],
        };
        const noDepRes = calculateReturn(withSpouseW2);
        const withDepsAndSeniors = calculateReturn({
          ...withSpouseW2,
          obbbDeductions: { primaryAge65OrOlder: c.seniorPrimary, spouseAge65OrOlder: c.seniorSpouse },
          federalDependentCredits: c.depCount > 0 ? { primaryTin: "work_ssn", dependents: buildDeps(c.depCount, c.depCount) } : undefined,
        });
        expect(withDepsAndSeniors.state.totalTaxCents).toBeLessThanOrEqual(noDepRes.state.totalTaxCents);
        const expectedTaxableDrop =
          c.depCount * 100_000 + ((c.seniorPrimary ? 1 : 0) + (c.filingStatus === "mfj" && c.seniorSpouse ? 1 : 0)) * 70_000;
        expect(noDepRes.state.taxableIncomeCents - withDepsAndSeniors.state.taxableIncomeCents).toBeLessThanOrEqual(expectedTaxableDrop);
        expect(withDepsAndSeniors.state.refundCents - withDepsAndSeniors.state.amountOwedCents).toBe(
          withDepsAndSeniors.state.withholdingCents +
            (withDepsAndSeniors.state.refundableCreditsCents ?? 0) -
            withDepsAndSeniors.state.totalTaxCents,
        );
      },
    });

    const explicitFica = calculateReturn({
      ...baseReturn("MA", 2025, "single", 8_000_000),
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Employer",
          state: "MA",
          box1WagesCents: 8_000_000,
          socialSecurityTaxWithheldCents: 150_000,
          box6MedicareWithheldCents: 100_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
    });
    const uncappedFica = calculateReturn({
      ...baseReturn("MA", 2025, "single", 8_000_000),
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Employer",
          state: "MA",
          box1WagesCents: 8_000_000,
          socialSecurityTaxWithheldCents: 120_000,
          box6MedicareWithheldCents: 80_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
    });
    expect(explicitFica.state.taxableIncomeCents).toBe(uncappedFica.state.taxableIncomeCents);

    const lowEarnerWithChild = calculateReturn({
      ...baseReturn("MA", 2024, "hoh", 1_500_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
    });
    const eitc40 = Math.round(lowEarnerWithChild.federal.earnedIncomeCreditCents * 0.4);
    expect(lowEarnerWithChild.state.totalTaxCents - (lowEarnerWithChild.state.refundableCreditsCents ?? 0)).toBeLessThan(0);
    expect(lowEarnerWithChild.state.refundCents).toBeGreaterThanOrEqual(44_000 + eitc40 - 35_000);

    const unknownAgeChild = calculateReturn({
      ...baseReturn("MA", 2024, "hoh", 4_000_000),
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
    });
    expect(unknownAgeChild.state.lines.find((row) => row.line === "4c")?.amountCents).toBe(0);
    expect(unknownAgeChild.state.warnings.some((w) => w.code === "MA_CFTC_DEPENDENT_AGE_UNKNOWN")).toBe(true);

    const ma2023WithChild = calculateReturn({
      ...baseReturn("MA", 2023, "single", 4_000_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(2, 2) },
    });
    expect(ma2023WithChild.state.lines.find((row) => row.line === "4c")?.amountCents).toBe(62_000);

    const maNonresident = calculateReturn({
      ...baseReturn("MA", 2024, "single", 6_000_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
      partYearStates: [{ state: "MA", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    const maNonresidentNoChild = calculateReturn({
      ...baseReturn("MA", 2024, "single", 6_000_000),
      partYearStates: [{ state: "MA", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    expect(maNonresidentNoChild.state.totalTaxCents - maNonresident.state.totalTaxCents).toBe(2_500);

    const maPartYearDays = calculateReturn({
      ...baseReturn("MA", 2025, "single", 10_000_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
      partYearStates: [{ state: "MA", residency: "part_year", apportionmentRatio: 0.2, residentDays: 182 }],
    });
    const maPartYearDaysNoCftc = calculateReturn({
      ...baseReturn("MA", 2025, "single", 10_000_000),
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
      partYearStates: [{ state: "MA", residency: "part_year", apportionmentRatio: 0.2, residentDays: 182 }],
    });
    expect(maPartYearDaysNoCftc.state.totalTaxCents - maPartYearDays.state.totalTaxCents).toBe(0);
    expect((maPartYearDays.state.refundableCreditsCents ?? 0) - (maPartYearDaysNoCftc.state.refundableCreditsCents ?? 0)).toBe(21_938);

    const mfsWithChild = calculateReturn({
      ...baseReturn("MA", 2024, "mfs", 6_000_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
    });
    const mfsNoChild = calculateReturn(baseReturn("MA", 2024, "mfs", 6_000_000));
    expect(mfsNoChild.state.totalTaxCents - mfsWithChild.state.totalTaxCents).toBe(5_000);

    const maChildUnder13NoCare = calculateReturn({
      ...baseReturn("MA", 2025, "hoh", 5_000_000),
      dependentCareExpensesCents: 0,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 8, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    expect(maChildUnder13NoCare.state.lines.find((row) => row.line === "4c")?.amountCents).toBe(44_000);
    expect(maChildUnder13NoCare.state.warnings.some((w) => w.code === "MA_CFTC_DEPENDENT_AGE_UNKNOWN")).toBe(false);

    const maSeniorDepCapable = calculateReturn({
      ...baseReturn("MA", 2025, "single", 5_000_000),
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 70, isDisabled: false, qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    expect(maSeniorDepCapable.state.lines.find((row) => row.line === "4c")?.amountCents).toBe(44_000);

    const maTeenNotDisabled = calculateReturn({
      ...baseReturn("MA", 2025, "single", 5_000_000),
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 16, isDisabled: false, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    expect(maTeenNotDisabled.state.lines.find((row) => row.line === "4c")?.amountCents).toBe(0);
    expect(maTeenNotDisabled.state.warnings.some((w) => w.code === "MA_CFTC_DEPENDENT_AGE_UNKNOWN")).toBe(false);

    const maNoDoubleCount = calculateReturn({
      ...baseReturn("MA", 2025, "mfj", 8_000_000),
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
      spouseIncapableOfSelfCare: true,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 8, isDisabled: true, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    expect(maNoDoubleCount.state.lines.find((row) => row.line === "4c")?.amountCents).toBe(88_000);
  });

  it("ID applies refundable Grocery Tax Credit ($120+$20 senior in 2024, $155 flat in 2025+) and nonrefundable $205 CTC", () => {
    runProperty({
      name: "ID grocery credit and nonrefundable CTC",
      runs: 60,
      baseSeed: 0x51_0002,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.pick([0, rng.cents(5_000, 12_000), rng.cents(40_000, 120_000)]),
        under17Count: rng.int(0, 3),
        otherDepCount: rng.int(0, 2),
        seniorPrimary: rng.bool(0.5),
      }),
      check: (c) => {
        const totalDeps = c.under17Count + c.otherDepCount;
        const res = calculateReturn({
          ...baseReturn("ID", c.taxYear, c.filingStatus, c.wagesCents),
          obbbDeductions: { primaryAge65OrOlder: c.seniorPrimary },
          federalDependentCredits: totalDeps > 0 ? { primaryTin: "work_ssn", dependents: buildDeps(totalDeps, c.under17Count) } : undefined,
        });
        const filers = c.filingStatus === "mfj" ? 2 : 1;
        const perPerson = c.taxYear >= 2025 ? 15_500 : 12_000;
        const seniorBonus = c.taxYear >= 2025 ? 0 : c.seniorPrimary ? 2_000 : 0;
        const expectedGrocery = (filers + totalDeps) * perPerson + seniorBonus;
        const netTaxCents = res.state.totalTaxCents - (res.state.refundableCreditsCents ?? 0);
        expect(netTaxCents).toBeGreaterThanOrEqual(-expectedGrocery);
        if (c.wagesCents === 0) {
          expect(netTaxCents).toBe(-expectedGrocery);
          expect(res.state.refundCents).toBe(expectedGrocery);
        }
        const withoutUnder17 = calculateReturn({
          ...baseReturn("ID", c.taxYear, c.filingStatus, c.wagesCents),
          obbbDeductions: { primaryAge65OrOlder: c.seniorPrimary },
          federalDependentCredits: totalDeps > 0 ? { primaryTin: "work_ssn", dependents: buildDeps(totalDeps, 0) } : undefined,
        });
        if (c.taxYear >= 2026) {
          expect(withoutUnder17.state.totalTaxCents - res.state.totalTaxCents).toBe(0);
        } else {
          expect(withoutUnder17.state.totalTaxCents - res.state.totalTaxCents).toBeLessThanOrEqual(c.under17Count * 20_500);
          expect(withoutUnder17.state.totalTaxCents - res.state.totalTaxCents).toBeGreaterThanOrEqual(0);
        }
      },
    });

    const id2026WithChild = calculateReturn({
      ...baseReturn("ID", 2026, "single", 6_000_000),
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
    });
    expect(id2026WithChild.state.lines.find((row) => row.line === "4a")?.amountCents).toBe(0);

    const idNrWithChild = calculateReturn({
      ...baseReturn("ID", 2025, "single", 6_000_000),
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
      partYearStates: [{ state: "ID", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    const idNrNoChild = calculateReturn({
      ...baseReturn("ID", 2025, "single", 6_000_000),
      partYearStates: [{ state: "ID", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    expect(idNrNoChild.state.totalTaxCents - idNrWithChild.state.totalTaxCents).toBe(0);

    const idPyWithChild = calculateReturn({
      ...baseReturn("ID", 2024, "single", 6_000_000),
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
      partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 1, residentDays: 183 }],
    });
    const idPyOtherDep = calculateReturn({
      ...baseReturn("ID", 2024, "single", 6_000_000),
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 0) },
      partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 1, residentDays: 183 }],
    });
    expect(idPyOtherDep.state.totalTaxCents - idPyWithChild.state.totalTaxCents).toBe(10_250);

    const idPyMissingDays = calculateReturn({
      ...baseReturn("ID", 2025, "single", 6_000_000),
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
      partYearStates: [{ state: "ID", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    expect(idPyMissingDays.state.lines.find((row) => row.line === "4a")?.amountCents).toBe(0);
    expect(idPyMissingDays.state.warnings.some((w) => w.code === "ID_CTC_RESIDENCY_DAYS_REQUIRED")).toBe(true);
  });

  it("IA applies nonrefundable personal exemption credit ($40/$80 + $40/dep + $20/senior), 15% EITC, and tiered CDCC", () => {
    runProperty({
      name: "IA exemption credit, EITC, and CDCC",
      runs: 60,
      baseSeed: 0x51_0003,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.pick([rng.cents(8_000, 18_000), rng.cents(30_000, 80_000), rng.cents(95_000, 140_000)]),
        depCount: rng.int(1, 3),
        careCents: rng.cents(1_000, 6_000),
      }),
      check: (c) => {
        const noCare = calculateReturn({
          ...baseReturn("IA", c.taxYear, c.filingStatus, c.wagesCents),
          federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(c.depCount, c.depCount) },
        });
        const withCare = calculateReturn({
          ...baseReturn("IA", c.taxYear, c.filingStatus, c.wagesCents),
          dependentCareExpensesCents: c.careCents,
          dependentCareQualifyingPersons: c.depCount,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(c.depCount, c.depCount) },
        });
        const fedCdcc = withCare.federal.form2441?.tentativeCreditCents ?? withCare.federal.childAndDependentCareCreditCents;
        const netTax = (s: { totalTaxCents: number; refundableCreditsCents?: number }) => s.totalTaxCents - (s.refundableCreditsCents ?? 0);
        const cdccDiff = netTax(noCare.state) - netTax(withCare.state);
        const iaNetIncomeCents = withCare.federal.agiCents;
        if (iaNetIncomeCents >= 9_000_000) {
          expect(cdccDiff).toBe(0);
        } else if (fedCdcc > 0) {
          const expectedRate =
            iaNetIncomeCents < 1_000_000
              ? 0.75
              : iaNetIncomeCents < 2_000_000
                ? 0.65
                : iaNetIncomeCents < 2_500_000
                  ? 0.55
                  : iaNetIncomeCents < 3_500_000
                    ? 0.5
                    : iaNetIncomeCents < 4_000_000
                      ? 0.4
                      : 0.3;
          expect(cdccDiff).toBe(Math.round(fedCdcc * expectedRate));
        }
        expect(withCare.state.refundCents - withCare.state.amountOwedCents).toBe(
          withCare.state.withholdingCents + (withCare.state.refundableCreditsCents ?? 0) - withCare.state.totalTaxCents,
        );
      },
    });

    const ia2025At95kTaxable = calculateReturn({
      ...baseReturn("IA", 2025, "single", 11_500_000),
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
    });
    expect(ia2025At95kTaxable.state.taxableIncomeCents).toBeGreaterThanOrEqual(9_000_000);
    expect(ia2025At95kTaxable.state.lines.find((row) => row.line === "4c")?.amountCents).toBe(0);

    const hohLow = calculateReturn({ ...baseReturn("IA", 2025, "hoh", 4_000_000), obbbDeductions: { primaryAge65OrOlder: true } });
    expect(hohLow.state.lines.find((row) => row.line === "4a")?.amountCents).toBe(10_000);
    const singleLow = calculateReturn(baseReturn("IA", 2025, "single", 4_000_000));
    expect(singleLow.state.lines.find((row) => row.line === "4a")?.amountCents).toBe(4_000);
    const hohHigher = calculateReturn(baseReturn("IA", 2025, "hoh", 4_000_000));
    expect(hohHigher.state.lines.find((row) => row.line === "4a")?.amountCents).toBe(8_000);
  });

  it("AL applies AGI-tiered dependent exemptions ($1,000/$500/$300), subtracts refundable credits from Line 12, and exempts 2024 overtime", () => {
    runProperty({
      name: "AL dependent exemption tiers and Line 12",
      runs: 50,
      baseSeed: 0x51_0004,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        wagesCents: rng.pick([rng.cents(25_000, 48_000), rng.cents(52_000, 95_000), rng.cents(105_000, 180_000)]),
        depCount: rng.int(1, 3),
      }),
      check: (c) => {
        const noDep = calculateReturn(baseReturn("AL", c.taxYear, c.filingStatus, c.wagesCents));
        const withDep = calculateReturn({
          ...baseReturn("AL", c.taxYear, c.filingStatus, c.wagesCents),
          federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(c.depCount, c.depCount) },
        });
        expect(withDep.state.totalTaxCents).toBeLessThanOrEqual(noDep.state.totalTaxCents);
        const expectedPerDep = c.wagesCents <= 5_000_000 ? 100_000 : c.wagesCents <= 10_000_000 ? 50_000 : 30_000;
        const exemptionLine = withDep.state.lines.find((row) => row.line === "4")?.amountCents ?? 0;
        const baseExemption = noDep.state.lines.find((row) => row.line === "4")?.amountCents ?? 0;
        expect(exemptionLine - baseExemption).toBe(c.depCount * expectedPerDep);
      },
    });

    const alOt2024 = calculateReturn({
      ...baseReturn("AL", 2024, "single", 6_000_000),
      obbbDeductions: { qualifiedOvertimeCents: 500_000 },
    });
    const alBase2024 = calculateReturn(baseReturn("AL", 2024, "single", 6_000_000));
    expect(alBase2024.state.totalTaxCents - alOt2024.state.totalTaxCents).toBe(0);
    expect(alOt2024.state.warnings.some((w) => w.code === "AL_OVERTIME_EXEMPTION_NOT_COMPUTED")).toBe(true);

    const alOt2026 = calculateReturn({
      ...baseReturn("AL", 2026, "single", 6_000_000),
      obbbDeductions: { qualifiedOvertimeCents: 500_000 },
    });
    const alBase2026 = calculateReturn(baseReturn("AL", 2026, "single", 6_000_000));
    const alFedDedDrop2026 =
      (alBase2026.state.lines.find((row) => row.line === "5")?.amountCents ?? 0) -
      (alOt2026.state.lines.find((row) => row.line === "5")?.amountCents ?? 0);
    expect(alBase2026.state.taxableIncomeCents - alOt2026.state.taxableIncomeCents + alFedDedDrop2026).toBe(100_000);
    expect(alBase2026.state.totalTaxCents - alOt2026.state.totalTaxCents).toBe(2_000);

    const w2Pair = (pOt?: number, sOt?: number) => [
      {
        id: "w2-1",
        owner: "primary" as const,
        employer: "E1",
        state: "AL",
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
        ...(pOt !== undefined && { qualifiedOvertimeCents: pOt }),
      },
      {
        id: "w2-2",
        owner: "spouse" as const,
        employer: "E2",
        state: "AL",
        box1WagesCents: 4_000_000,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
        ...(sOt !== undefined && { qualifiedOvertimeCents: sOt }),
      },
    ];
    const alMfjBase2026 = calculateReturn({ ...baseReturn("AL", 2026, "mfj", 6_000_000), w2s: w2Pair() });
    const alMfjBothOt2026 = calculateReturn({ ...baseReturn("AL", 2026, "mfj", 6_000_000), w2s: w2Pair(150_000, 120_000) });
    expect(alMfjBase2026.state.taxableIncomeCents - alMfjBothOt2026.state.taxableIncomeCents).toBe(200_000);
    expect(alMfjBothOt2026.state.warnings.some((w) => w.code === "AL_OVERTIME_MFJ_CAP_ESTIMATE")).toBe(false);

    const alMfjSingleSpouseOt2026 = calculateReturn({ ...baseReturn("AL", 2026, "mfj", 6_000_000), w2s: w2Pair(200_000) });
    expect(alMfjBase2026.state.taxableIncomeCents - alMfjSingleSpouseOt2026.state.taxableIncomeCents).toBe(100_000);

    const alMfjUnattributedOt2026 = calculateReturn({
      ...baseReturn("AL", 2026, "mfj", 10_000_000),
      obbbDeductions: { qualifiedOvertimeCents: 200_000 },
    });
    expect(alMfjUnattributedOt2026.state.warnings.some((w) => w.code === "AL_OVERTIME_MFJ_CAP_ESTIMATE")).toBe(true);

    const alWithAotc = calculateReturn({
      ...baseReturn("AL", 2025, "single", 6_000_000),
      form8863: { students: [{ id: "stu-1", creditType: "aotc", qualifiedExpensesCents: 400_000 }] },
    });
    const alNoAotc = calculateReturn(baseReturn("AL", 2025, "single", 6_000_000));
    const alLine5WithAotc = alWithAotc.state.lines.find((row) => row.line === "5")?.amountCents ?? 0;
    const alLine5NoAotc = alNoAotc.state.lines.find((row) => row.line === "5")?.amountCents ?? 0;
    expect(alWithAotc.federal.educationRefundableCreditCents).toBeGreaterThan(0);
    expect(alLine5WithAotc).toBeLessThan(alLine5NoAotc);
    expect(alLine5NoAotc - alLine5WithAotc).toBe(
      alWithAotc.federal.educationNonrefundableCreditCents + alWithAotc.federal.educationRefundableCreditCents,
    );
  });

  it("HI applies exemptionCount + seniorCount ($1,144), Food/Excise Credit, 40% EITC, and 15%-25% refundable CDCC", () => {
    runProperty({
      name: "HI exemptions, Food/Excise, EITC, and CDCC",
      runs: 60,
      baseSeed: 0x51_0005,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.pick([0, rng.cents(10_000, 24_000), rng.cents(42_000, 58_000), rng.cents(70_000, 120_000)]),
        depCount: rng.int(0, 2),
        seniorPrimary: rng.bool(0.4),
        careCents: rng.cents(1_000, 12_000),
      }),
      check: (c) => {
        const res = calculateReturn({
          ...baseReturn("HI", c.taxYear, c.filingStatus, c.wagesCents),
          obbbDeductions: { primaryAge65OrOlder: c.seniorPrimary },
          dependentCareExpensesCents: c.depCount > 0 ? c.careCents : 0,
          dependentCareQualifyingPersons: c.depCount,
          federalDependentCredits: c.depCount > 0 ? { primaryTin: "work_ssn", dependents: buildDeps(c.depCount, c.depCount) } : undefined,
        });
        const filers = c.filingStatus === "mfj" ? 2 : 1;
        const expectedExemptions = filers + c.depCount + (c.seniorPrimary ? 1 : 0);
        const peLine = res.state.lines.find((row) => row.line === "PE")?.amountCents ?? 0;
        expect(peLine).toBe(expectedExemptions * 114_400);

        const foodLine = res.state.lines.find((row) => row.line === "FE")?.amountCents ?? 0;
        const ceiling = c.filingStatus === "single" ? 4_000_000 : 6_000_000;
        if (c.wagesCents >= ceiling) {
          expect(foodLine).toBe(0);
        } else {
          expect(foodLine).toBeGreaterThan(0);
        }

        const cdccLine = res.state.lines.find((row) => row.line === "CDCC")?.amountCents ?? 0;
        const expectedEarnedCap = c.filingStatus === "mfj" ? 0 : c.wagesCents;
        if (c.filingStatus === "mfs" || c.depCount === 0 || expectedEarnedCap === 0) {
          expect(cdccLine).toBe(0);
        } else {
          expect(cdccLine).toBeGreaterThan(0);
        }
        expect(res.state.refundCents - res.state.amountOwedCents).toBe(
          res.state.withholdingCents + (res.state.refundableCreditsCents ?? 0) - res.state.totalTaxCents,
        );
      },
    });

    const hiOlderChildOnly = calculateReturn({
      ...baseReturn("HI", 2025, "single", 4_000_000),
      dependentCareExpensesCents: 300_000,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1, 1) },
    });
    expect(hiOlderChildOnly.state.lines.find((row) => row.line === "CDCC")?.amountCents).toBe(0);

    const hiSpouseLowEarned = calculateReturn({
      ...baseReturn("HI", 2025, "mfj", 8_000_000),
      dependentCareExpensesCents: 1_000_000,
      dependentCareQualifyingPersons: 2,
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Primary Employer",
          state: "HI",
          box1WagesCents: 8_000_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
        {
          id: "w2-2",
          owner: "spouse",
          employer: "Spouse Employer",
          state: "HI",
          box1WagesCents: 200_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
    });
    expect(hiSpouseLowEarned.state.lines.find((row) => row.line === "CDCC")?.amountCents).toBe(30_000);
  });
});
