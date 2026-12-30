import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type FilingStatus, TAX_YEARS, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const buildDeps = (count: number) =>
  Array.from({ length: count }, () => ({ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }));

const lineAmount = (result: TaxCalculationResult, line: string): number =>
  result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;

const oracleIaCdccRate = (iowaNetIncomeCents: number): number => {
  if (iowaNetIncomeCents < 1_000_000) return 0.75;
  if (iowaNetIncomeCents < 2_000_000) return 0.65;
  if (iowaNetIncomeCents < 2_500_000) return 0.55;
  if (iowaNetIncomeCents < 3_500_000) return 0.5;
  if (iowaNetIncomeCents < 4_000_000) return 0.4;
  if (iowaNetIncomeCents < 9_000_000) return 0.3;
  return 0;
};

const makeW2s = (filingStatus: FilingStatus, totalWagesCents: number) => {
  if (totalWagesCents <= 0) return [];
  if (filingStatus === "mfj") {
    const primaryWages = Math.floor(totalWagesCents / 2);
    const spouseWages = totalWagesCents - primaryWages;
    return [
      {
        id: "w2-p",
        owner: "primary" as const,
        employer: "Employer A",
        state: "IA" as const,
        box1WagesCents: primaryWages,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
      {
        id: "w2-s",
        owner: "spouse" as const,
        employer: "Employer B",
        state: "IA" as const,
        box1WagesCents: spouseWages,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ];
  }
  return [
    {
      id: "w2-p",
      owner: "primary" as const,
      employer: "Employer A",
      state: "IA" as const,
      box1WagesCents: totalWagesCents,
      box2FedWithheldCents: 0,
      box17StateWithheldCents: 0,
    },
  ];
};

const netStateTax = (result: TaxCalculationResult): number => result.state.totalTaxCents - (result.state.refundableCreditsCents ?? 0);

describe("Iowa dependent care credit net income tiers", () => {
  it("matches 2024 MFJ reproductions at $45,000 and $105,000 AGI with $6,000 care expenses", () => {
    const at105k = calculateReturn({
      taxYear: 2024,
      filingStatus: "mfj",
      state: "IA",
      roundingMode: "cents",
      w2s: makeW2s("mfj", 10_500_000),
      dependentCareExpensesCents: 600_000,
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(2) },
    });
    expect(at105k.federal.agiCents).toBe(10_500_000);
    expect(at105k.state.taxableIncomeCents).toBeLessThan(9_000_000);
    expect(at105k.federal.form2441?.tentativeCreditCents).toBe(120_000);
    expect(lineAmount(at105k, "4c")).toBe(0);

    const at45k = calculateReturn({
      taxYear: 2024,
      filingStatus: "mfj",
      state: "IA",
      roundingMode: "cents",
      w2s: makeW2s("mfj", 4_500_000),
      dependentCareExpensesCents: 600_000,
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(2) },
    });
    expect(at45k.federal.agiCents).toBe(4_500_000);
    expect(at45k.state.taxableIncomeCents).toBeLessThan(2_000_000);
    expect(at45k.federal.form2441?.tentativeCreditCents).toBe(120_000);
    expect(lineAmount(at45k, "4c")).toBe(36_000);
  });

  it("keys IA CDCC tiers on Iowa net income across 2022-2026, all filing statuses, standard/itemized/QBI deductions, and preserves other lines", () => {
    runProperty({
      name: "IA CDCC net income tiers across years, statuses, and deductions",
      runs: 120,
      baseSeed: 0x1a_cdcc01,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.pick([
          rng.cents(4_000, 9_500),
          rng.cents(10_500, 19_500),
          rng.cents(20_500, 39_500),
          rng.cents(40_500, 89_500),
          rng.cents(90_500, 125_000),
        ]),
        qbiProfitCents: rng.bool(0.35) ? rng.cents(5_000, 30_000) : 0,
        itemizedMortgageCents: rng.bool(0.35) ? rng.cents(20_000, 40_000) : 0,
        depCount: rng.int(1, 2),
        careCents: rng.cents(1_500, 6_000),
      }),
      check: (c) => {
        const base: TaxReturnInputDraft = {
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          state: "IA",
          roundingMode: "cents",
          w2s: makeW2s(c.filingStatus, c.wagesCents),
          ...(c.qbiProfitCents > 0 ? { scheduleCNetProfitCents: c.qbiProfitCents, scheduleCOwner: "primary" as const } : {}),
          ...(c.itemizedMortgageCents > 0
            ? {
                scheduleA: {
                  mortgageInterestCents: c.itemizedMortgageCents,
                  realEstateTaxesCents: 400_000,
                  charitableCashCents: 300_000,
                  stateAndLocalTaxesCents: 0,
                },
              }
            : {}),
          federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(c.depCount) },
        };
        const noCare = calculateReturn(base);
        const withCare = calculateReturn({ ...base, dependentCareExpensesCents: c.careCents, dependentCareQualifyingPersons: c.depCount });
        const fedTentativeCdcc = withCare.federal.form2441?.tentativeCreditCents ?? withCare.federal.childAndDependentCareCreditCents;
        const expectedIaCdcc = Math.round(fedTentativeCdcc * oracleIaCdccRate(withCare.federal.agiCents));
        expect(lineAmount(withCare, "4c")).toBe(expectedIaCdcc);
        expect(lineAmount(withCare, "4b")).toBe(lineAmount(noCare, "4b"));
        if (c.taxYear >= 2023) {
          expect(netStateTax(noCare) - netStateTax(withCare)).toBe(expectedIaCdcc);
          expect(withCare.state.taxableIncomeCents).toBe(noCare.state.taxableIncomeCents);
          expect(lineAmount(withCare, "4")).toBe(lineAmount(noCare, "4"));
          expect(lineAmount(withCare, "4a")).toBe(lineAmount(noCare, "4a"));
          expect(lineAmount(withCare, "19")).toBe(lineAmount(noCare, "19"));
        }
      },
    });
  });

  it("reflects Iowa additions and income subtractions in CDCC net income across 2022-2026", () => {
    runProperty({
      name: "IA CDCC net income with Iowa additions and subtractions",
      runs: 90,
      baseSeed: 0x1a_cdcc02,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        wagesCents: rng.cents(18_000, 95_000),
        outOfStateMuniCents: rng.bool(0.5) ? rng.cents(2_000, 15_000) : 0,
        ptetAddbackCents: rng.bool(0.4) ? rng.cents(2_000, 12_000) : 0,
        treasuryInterestCents: rng.bool(0.5) ? rng.cents(2_000, 15_000) : 0,
        retirementCents: rng.bool(0.5) ? rng.cents(3_000, 18_000) : 0,
        ssBenefitsCents: rng.bool(0.4) ? rng.cents(5_000, 15_000) : 0,
        careCents: rng.cents(2_000, 6_000),
      }),
      check: (c) => {
        const result = calculateReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          state: "IA",
          roundingMode: "cents",
          primaryAge: 60,
          w2s: makeW2s(c.filingStatus, c.wagesCents),
          form1099Ints: [
            ...(c.outOfStateMuniCents > 0
              ? [
                  {
                    id: "muni",
                    payer: "Muni",
                    box1InterestCents: 0,
                    box8TaxExemptInterestCents: c.outOfStateMuniCents,
                    state: "CA" as const,
                  },
                ]
              : []),
            ...(c.treasuryInterestCents > 0
              ? [{ id: "tsy", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: c.treasuryInterestCents }]
              : []),
          ],
          ...(c.ptetAddbackCents > 0
            ? {
                k1s: [
                  {
                    id: "k1-ia",
                    entityName: "Iowa LP",
                    entityType: "P" as const,
                    nonpassiveIncomeCents: 0,
                    ptetElections: [
                      { state: "IA" as const, entityPtetPaidCents: c.ptetAddbackCents, ownerCreditCents: c.ptetAddbackCents },
                    ],
                  },
                ],
              }
            : {}),
          ...(c.retirementCents > 0
            ? {
                form1099Rs: [
                  {
                    id: "r-1",
                    payer: "Plan",
                    box1GrossDistributionCents: c.retirementCents,
                    box2aTaxableAmountCents: c.retirementCents,
                    box7DistributionCode: "7",
                    iraSepSimple: false,
                    owner: "primary" as const,
                  },
                ],
              }
            : {}),
          ...(c.ssBenefitsCents > 0
            ? { ssa1099s: [{ box5NetBenefitsCents: c.ssBenefitsCents, box6FederalTaxWithheldCents: 0, recipient: "primary" as const }] }
            : {}),
          dependentCareExpensesCents: c.careCents,
          dependentCareQualifyingPersons: 2,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(2) },
        });
        const ssTaxableCents = result.federal.socialSecurityTaxableCents ?? 0;
        const retirementCapCents =
          c.taxYear >= 2023 ? c.retirementCents : Math.min(c.retirementCents, c.filingStatus === "mfj" ? 1_200_000 : 600_000);
        const expectedIaNetIncomeCents = Math.max(
          0,
          result.federal.agiCents +
            c.outOfStateMuniCents +
            c.ptetAddbackCents -
            c.treasuryInterestCents -
            ssTaxableCents -
            retirementCapCents,
        );
        const fedTentativeCdcc = result.federal.form2441?.tentativeCreditCents ?? result.federal.childAndDependentCareCreditCents;
        const expectedIaCdcc = Math.round(fedTentativeCdcc * oracleIaCdccRate(expectedIaNetIncomeCents));
        expect(lineAmount(result, "4c")).toBe(expectedIaCdcc);
      },
    });
  });

  it("does not inflate Iowa net income when federal taxable income is floored at zero", () => {
    const lowIncomeCases: ReadonlyArray<{ taxYear: TaxYear; filingStatus: FilingStatus; wagesCents: number; expectedRate: number }> = [
      { taxYear: 2024, filingStatus: "mfj", wagesCents: 800_000, expectedRate: 0.75 },
      { taxYear: 2024, filingStatus: "mfj", wagesCents: 1_500_000, expectedRate: 0.65 },
      { taxYear: 2024, filingStatus: "mfj", wagesCents: 2_200_000, expectedRate: 0.55 },
      { taxYear: 2025, filingStatus: "hoh", wagesCents: 1_800_000, expectedRate: 0.65 },
      { taxYear: 2026, filingStatus: "single", wagesCents: 900_000, expectedRate: 0.75 },
    ];
    for (const tc of lowIncomeCases) {
      const result = calculateReturn({
        taxYear: tc.taxYear,
        filingStatus: tc.filingStatus,
        state: "IA",
        roundingMode: "cents",
        w2s: makeW2s(tc.filingStatus, tc.wagesCents),
        dependentCareExpensesCents: 300_000,
        dependentCareQualifyingPersons: 1,
        federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(1) },
      });
      expect(result.federal.taxableIncomeCents).toBe(0);
      const fedTentativeCdcc = result.federal.form2441?.tentativeCreditCents ?? result.federal.childAndDependentCareCreditCents;
      expect(fedTentativeCdcc).toBeGreaterThan(0);
      expect(lineAmount(result, "4c")).toBe(Math.round(fedTentativeCdcc * tc.expectedRate));
    }
  });
});
