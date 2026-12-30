import { describe, expect, it } from "vitest";
import { FILING_STATUSES, type FilingStatus, TAX_YEARS, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const buildDeps = (count: number) =>
  Array.from({ length: count }, () => ({ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }));

const lineAmount = (result: TaxCalculationResult, line: string): number =>
  result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;

const oracleIaCdccRate = (iowaIncomeCents: number): number => {
  if (iowaIncomeCents < 1_000_000) return 0.75;
  if (iowaIncomeCents < 2_000_000) return 0.65;
  if (iowaIncomeCents < 2_500_000) return 0.55;
  if (iowaIncomeCents < 3_500_000) return 0.5;
  if (iowaIncomeCents < 4_000_000) return 0.4;
  if (iowaIncomeCents < 9_000_000) return 0.3;
  return 0;
};

type IaTierCase = {
  taxYear: TaxYear;
  filingStatus: "single" | "mfj" | "hoh";
  wagesCents: number;
  outOfStateMuniCents: number;
  ptetAddbackCents: number;
  treasuryInterestCents: number;
  retirementCents: number;
  ssBenefitsCents: number;
};

const federalStandardDeductionCents: Record<TaxYear, Record<"single" | "mfj" | "hoh", number>> = {
  2022: { single: 1_295_000, mfj: 2_590_000, hoh: 1_940_000 },
  2023: { single: 1_385_000, mfj: 2_770_000, hoh: 2_080_000 },
  2024: { single: 1_460_000, mfj: 2_920_000, hoh: 2_190_000 },
  2025: { single: 1_575_000, mfj: 3_150_000, hoh: 2_362_500 },
  2026: { single: 1_610_000, mfj: 3_220_000, hoh: 2_415_000 },
};

const roundHalfUpRatio = (amountCents: number, numerator: number, denominator: number): number =>
  Math.floor((amountCents * numerator + denominator / 2) / denominator);

const oracleTaxableSocialSecurity = (c: IaTierCase): number => {
  if (c.ssBenefitsCents <= 0) return 0;
  const [baseCents, adjustedBaseCents] = c.filingStatus === "mfj" ? [3_200_000, 4_400_000] : [2_500_000, 3_400_000];
  const provisionalIncomeCents =
    roundHalfUpRatio(c.ssBenefitsCents, 1, 2) + c.wagesCents + c.treasuryInterestCents + c.retirementCents + c.outOfStateMuniCents;
  if (provisionalIncomeCents <= baseCents) return 0;
  const maxTaxableCents = roundHalfUpRatio(c.ssBenefitsCents, 85, 100);
  if (provisionalIncomeCents <= adjustedBaseCents) {
    return Math.min(roundHalfUpRatio(c.ssBenefitsCents, 1, 2), roundHalfUpRatio(provisionalIncomeCents - baseCents, 1, 2));
  }
  const tier1Cents = Math.min(
    roundHalfUpRatio(c.ssBenefitsCents, 1, 2),
    roundHalfUpRatio(provisionalIncomeCents - baseCents, 1, 2),
    roundHalfUpRatio(adjustedBaseCents - baseCents, 1, 2),
  );
  const tier2Cents = roundHalfUpRatio(provisionalIncomeCents - adjustedBaseCents, 85, 100);
  return Math.min(maxTaxableCents, tier1Cents + tier2Cents);
};

const oracleFederalAgi = (c: IaTierCase): number =>
  c.wagesCents + c.treasuryInterestCents + c.retirementCents + oracleTaxableSocialSecurity(c);

const oracleIowaTierIncome = (c: IaTierCase): number => {
  const federalAgiCents = oracleFederalAgi(c);
  const baseCents =
    c.taxYear === 2022 ? federalAgiCents : Math.max(0, federalAgiCents - federalStandardDeductionCents[c.taxYear][c.filingStatus]);
  const retirementSubtractionCents =
    c.taxYear === 2022 ? Math.min(c.retirementCents, c.filingStatus === "mfj" ? 1_200_000 : 600_000) : c.retirementCents;
  const additionsCents = c.outOfStateMuniCents + c.ptetAddbackCents;
  const subtractionsCents = c.treasuryInterestCents + oracleTaxableSocialSecurity(c) + retirementSubtractionCents;
  return Math.max(0, baseCents + additionsCents - subtractionsCents);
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

const mfjCareReturn = (taxYear: TaxYear, wagesCents: number, ages: { primaryAge?: number; spouseAge?: number } = {}) =>
  calculateReturn({
    taxYear,
    filingStatus: "mfj",
    state: "IA",
    roundingMode: "cents",
    ...ages,
    w2s: makeW2s("mfj", wagesCents),
    dependentCareExpensesCents: 600_000,
    dependentCareQualifyingPersons: 2,
    federalDependentCredits: { primaryTin: "work_ssn", dependents: buildDeps(2) },
  });

const netStateTax = (result: TaxCalculationResult): number => result.state.totalTaxCents - (result.state.refundableCreditsCents ?? 0);

describe("Iowa dependent care credit income tiers", () => {
  it("keys 2024 MFJ tiers on IA 1040 line 4 at $45,000 and $105,000 AGI with $6,000 care expenses", () => {
    for (const tc of [
      { wagesCents: 4_500_000, line4Cents: 1_580_000, creditCents: 78_000 },
      { wagesCents: 10_500_000, line4Cents: 7_580_000, creditCents: 36_000 },
    ]) {
      const result = mfjCareReturn(2024, tc.wagesCents);
      expect(result.federal.agiCents).toBe(tc.wagesCents);
      expect(result.state.taxableIncomeCents).toBe(tc.line4Cents);
      expect(result.federal.form2441?.tentativeCreditCents).toBe(120_000);
      expect(lineAmount(result, "4c")).toBe(tc.creditCents);
    }
  });

  it("preserves the 2025 and 2026 credit when Schedule 1-A deductions bring line 4 below $90,000", () => {
    for (const tc of [
      { taxYear: 2025 as const, line4Cents: 8_330_000, tentativeCents: 120_000, creditCents: 36_000 },
      { taxYear: 2026 as const, line4Cents: 8_250_000, tentativeCents: 210_000, creditCents: 63_000 },
    ]) {
      const withoutSeniorDeduction = mfjCareReturn(tc.taxYear, 13_000_000);
      expect(withoutSeniorDeduction.state.taxableIncomeCents).toBeGreaterThanOrEqual(9_000_000);
      expect(lineAmount(withoutSeniorDeduction, "4c")).toBe(0);

      const seniors = mfjCareReturn(tc.taxYear, 13_000_000, { primaryAge: 67, spouseAge: 67 });
      expect(seniors.federal.agiCents).toBe(13_000_000);
      expect(seniors.state.taxableIncomeCents).toBe(tc.line4Cents);
      expect(seniors.federal.form2441?.tentativeCreditCents).toBe(tc.tentativeCents);
      expect(lineAmount(seniors, "4c")).toBe(tc.creditCents);
    }
  });

  it("keys 2022 tiers on AGI-based Iowa net income rather than Iowa taxable income", () => {
    const at45k = mfjCareReturn(2022, 4_500_000);
    expect(at45k.state.taxableIncomeCents).toBeLessThan(4_000_000);
    expect(at45k.federal.form2441?.tentativeCreditCents).toBe(120_000);
    expect(lineAmount(at45k, "4c")).toBe(36_000);

    const at100k = mfjCareReturn(2022, 10_000_000);
    expect(at100k.state.taxableIncomeCents).toBeLessThan(9_000_000);
    expect(at100k.federal.form2441?.tentativeCreditCents).toBe(120_000);
    expect(lineAmount(at100k, "4c")).toBe(0);
  });

  it("keys IA CDCC tiers on AGI in 2022 and IA 1040 line 4 in 2023-2026 across all filing statuses, standard/itemized/QBI deductions, and preserves other lines", () => {
    runProperty({
      name: "IA CDCC income tiers across years, statuses, and deductions",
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
        const expectedIaCdcc = Math.round(
          fedTentativeCdcc * oracleIaCdccRate(c.taxYear === 2022 ? withCare.federal.agiCents : withCare.federal.taxableIncomeCents),
        );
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

  it("reflects Iowa additions and income subtractions in CDCC tier income across 2022-2026", () => {
    runProperty({
      name: "IA CDCC tier income with Iowa additions and subtractions",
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
        const expectedTierIncomeCents = oracleIowaTierIncome(c);
        const fedTentativeCdcc = result.federal.form2441?.tentativeCreditCents ?? result.federal.childAndDependentCareCreditCents;
        const expectedIaCdcc = Math.round(fedTentativeCdcc * oracleIaCdccRate(expectedTierIncomeCents));
        expect(lineAmount(result, "4c")).toBe(expectedIaCdcc);
      },
    });
  });
});
