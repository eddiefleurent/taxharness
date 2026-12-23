import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (amount: number): number => amount * 100;

function halfUpDiv(num: bigint, den: bigint): number {
  return Number((2n * num + den) / (2n * den));
}

function w2(wagesCents: number) {
  return { id: "w1", owner: "primary" as const, employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 };
}

function baseReturn(wagesCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none", w2s: [w2(wagesCents)], ...extra };
}

function legalFees(amountCents: number): Partial<TaxReturnInputDraft> {
  return {
    legalFeeAdjustments: {
      discriminationLegalFeesCents: amountCents,
      discriminationTaxableAwardCents: amountCents,
      whistleblowerLegalFeesCents: 0,
      whistleblowerTaxableAwardCents: 0,
    },
  };
}

function form3903(amountCents: number): Partial<TaxReturnInputDraft> {
  return {
    form3903: { activeDutyMilitaryOrder: true, householdGoodsCents: amountCents, travelAndLodgingCents: 0, employerReimbursementsCents: 0 },
  };
}

function form2106(amountCents: number): Partial<TaxReturnInputDraft> {
  return { form2106: { category: "reservist", travelExpensesCents: amountCents, reservistMilesFromHome: 250 } };
}

function ssTaxableSingle2025Oracle(grossBenefitsCents: number, otherIncomeCents: number, taxExemptInterestCents: number): number {
  if (grossBenefitsCents <= 0) return 0;
  const halfBenefits = halfUpDiv(BigInt(grossBenefitsCents), 2n);
  const combined = otherIncomeCents + taxExemptInterestCents + halfBenefits;
  if (combined <= dollars(25_000)) return 0;
  const line10 = combined - dollars(25_000);
  const line11 = dollars(9_000);
  const line12 = Math.max(0, line10 - line11);
  const line13 = Math.min(line10, line11);
  const line14 = halfUpDiv(BigInt(line13), 2n);
  const line15 = Math.min(halfBenefits, line14);
  const line16 = halfUpDiv(BigInt(line12) * 85n, 100n);
  const line17 = line15 + line16;
  const line18 = halfUpDiv(BigInt(grossBenefitsCents) * 85n, 100n);
  return Math.min(line17, line18);
}

function incomeTaxSingle2025Oracle(taxableIncomeCents: number): number {
  const bounds = [
    { width: dollars(11_925), rateNum: 10n },
    { width: dollars(36_550), rateNum: 12n },
    { width: dollars(54_875), rateNum: 22n },
    { width: dollars(93_300), rateNum: 24n },
    { width: dollars(53_250), rateNum: 32n },
    { width: dollars(38_200), rateNum: 35n },
  ];
  let remaining = Math.max(0, taxableIncomeCents);
  let tax = 0;
  for (const bracket of bounds) {
    const slice = Math.min(remaining, bracket.width);
    tax += halfUpDiv(BigInt(slice) * bracket.rateNum, 100n);
    remaining -= slice;
    if (remaining <= 0) return tax;
  }
  return tax + halfUpDiv(BigInt(remaining) * 37n, 100n);
}

function ratioReductionOracle(maxCents: number, incomeCents: number, startCents: number, endCents: number): number {
  if (incomeCents <= startCents) return maxCents;
  if (incomeCents >= endCents) return 0;
  const excess = BigInt(incomeCents - startCents);
  const range = BigInt(endCents - startCents);
  const reduction = halfUpDiv(BigInt(maxCents) * excess, range);
  return Math.max(0, maxCents - reduction);
}

function iraCoveredSingleOracle(magiCents: number, contributionCents: number): number {
  const start = dollars(79_000);
  const end = dollars(89_000);
  if (magiCents <= start) return contributionCents;
  if (magiCents >= end) return 0;
  const range = BigInt(end - start);
  const remaining = BigInt(end - magiCents);
  const units = (BigInt(contributionCents) * remaining + range * 1_000n - 1n) / (range * 1_000n);
  return Math.min(contributionCents, Math.max(dollars(200), Number(units) * 1_000));
}

function bondExclusionSingleOracle(tentativeCents: number, magiCents: number): number {
  return ratioReductionOracle(tentativeCents, magiCents, dollars(99_500), dollars(114_500));
}

function passiveAllowanceOracle(lossCents: number, magiCents: number): number {
  const room = Math.max(0, dollars(150_000) - magiCents);
  return Math.min(lossCents, dollars(25_000), halfUpDiv(BigInt(room), 2n));
}

describe("late Schedule 1 deductions feed every MAGI gate", () => {
  it("eliminates the 2025 single $90k wages + $30k Social Security + $60k deduction + $2,500 student loan overcharge", () => {
    const baseInput = baseReturn(dollars(90_000), {
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: dollars(30_000), box6FederalTaxWithheldCents: 0 }],
      studentLoanInterest: { interestPaidCents: dollars(2_500), form1098EReceived: true },
    });
    const variants: Array<{ name: string; extra: Partial<TaxReturnInputDraft> }> = [
      { name: "legal fees", extra: legalFees(dollars(60_000)) },
      { name: "Form 3903", extra: form3903(dollars(60_000)) },
      { name: "Form 2106", extra: form2106(dollars(60_000)) },
      { name: "pre-2018 NOL", extra: { nolCarryforward: { pre2018CarryforwardCents: dollars(60_000), post2017CarryforwardCents: 0 } } },
      { name: "post-2017 NOL", extra: { nolCarryforward: { pre2018CarryforwardCents: 0, post2017CarryforwardCents: dollars(60_000) } } },
    ];
    const expectedProvisional = dollars(90_000) - dollars(60_000) + dollars(15_000);
    const expectedSsTaxable = ssTaxableSingle2025Oracle(dollars(30_000), expectedProvisional - dollars(15_000), 0);
    expect(expectedSsTaxable).toBe(dollars(13_850));
    for (const variant of variants) {
      const result = calculateReturn(TaxReturnInputSchema.parse({ ...baseInput, ...variant.extra }));
      const federal = result.federal;
      expect(result.invariants, variant.name).toEqual([]);
      expect(federal.socialSecurityTaxableCents, variant.name).toBe(expectedSsTaxable);
      expect(federal.individualBreaks?.studentLoanInterest?.magiCents, variant.name).toBe(dollars(43_850));
      expect(federal.individualBreaks?.studentLoanInterest?.deductionCents, variant.name).toBe(dollars(2_500));
      expect(federal.agiCents, variant.name).toBe(dollars(41_350));
      expect(federal.taxableIncomeCents, variant.name).toBe(dollars(25_600));
      expect(federal.incomeTaxCents, variant.name).toBe(incomeTaxSingle2025Oracle(dollars(25_600)));
      expect(federal.incomeTaxCents, variant.name).toBe(dollars(2_833.5));
      expect(dollars(4_531.5) - federal.incomeTaxCents, variant.name).toBe(dollars(1_698));
    }
  });

  it("matches ordinary above-the-line adjustments across Social Security, IRA, student loan, Form 8815, and Form 8582", () => {
    runProperty({
      name: "late schedule 1 special adjustments match generic Schedule 1 line 25 adjustments across MAGI gates",
      runs: 60,
      baseSeed: 0x51c1_0001,
      generate: (rng) => {
        const wagesCents = dollars(rng.int(80_000, 145_000));
        const deductionCents = dollars(rng.int(1_000, Math.min(60_000, Math.floor(wagesCents / 100) - 1)));
        const ssGrossCents = rng.pick([0, dollars(rng.int(5_000, 30_000))]);
        const sliInterestCents = rng.pick([0, dollars(rng.int(500, 3_000))]);
        const iraContributionCents = rng.pick([0, dollars(7_000)]);
        const bondInterestCents = rng.pick([0, dollars(rng.int(1_000, 8_000))]);
        const rentalLossCents = rng.pick([0, dollars(rng.int(5_000, 22_000))]);
        const deductionKind = rng.pick(["legal", "form3903", "form2106"] as const);
        return {
          wagesCents,
          deductionCents,
          ssGrossCents,
          sliInterestCents,
          iraContributionCents,
          bondInterestCents,
          rentalLossCents,
          deductionKind,
        };
      },
      check: (s) => {
        const shared: Partial<TaxReturnInputDraft> = {
          ...(s.ssGrossCents > 0 && {
            ssa1099s: [{ recipient: "primary" as const, box5NetBenefitsCents: s.ssGrossCents, box6FederalTaxWithheldCents: 0 }],
          }),
          ...(s.sliInterestCents > 0 && { studentLoanInterest: { interestPaidCents: s.sliInterestCents, form1098EReceived: true } }),
          ...(s.iraContributionCents > 0 && {
            iraDeduction: { primary: { traditionalContributionCents: s.iraContributionCents, coveredByWorkplacePlan: true, age: 40 } },
          }),
          ...(s.bondInterestCents > 0 && {
            form1099Ints: [{ id: "b1", payer: "Treasury", box1InterestCents: s.bondInterestCents }],
            form8815: {
              totalProceedsCents: s.bondInterestCents,
              interestRedeemedCents: s.bondInterestCents,
              qualifiedHigherEducationExpensesCents: s.bondInterestCents,
              nontaxableEducationalBenefitsCents: 0,
            },
          }),
          ...(s.rentalLossCents > 0 && { scheduleEOrdinaryIncomeCents: -s.rentalLossCents, scheduleEActiveRentalParticipation: true }),
        };
        const ordinary = calculateReturn(baseReturn(s.wagesCents, { ...shared, adjustmentsToIncomeCents: s.deductionCents }));
        const lateExtra =
          s.deductionKind === "legal"
            ? legalFees(s.deductionCents)
            : s.deductionKind === "form3903"
              ? form3903(s.deductionCents)
              : form2106(s.deductionCents);
        const late = calculateReturn(baseReturn(s.wagesCents, { ...shared, ...lateExtra }));
        expect(late.invariants).toEqual([]);
        expect(ordinary.invariants).toEqual([]);
        expect(late.federal.socialSecurityTaxableCents).toBe(ordinary.federal.socialSecurityTaxableCents);
        expect(late.federal.agiCents).toBe(ordinary.federal.agiCents);
        expect(late.federal.taxableIncomeCents).toBe(ordinary.federal.taxableIncomeCents);
        expect(late.federal.incomeTaxCents).toBe(ordinary.federal.incomeTaxCents);
        expect(late.federal.individualBreaks?.iraDeduction?.magiCents).toBe(ordinary.federal.individualBreaks?.iraDeduction?.magiCents);
        expect(late.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(
          ordinary.federal.individualBreaks?.iraDeduction?.deductionCents,
        );
        expect(late.federal.individualBreaks?.studentLoanInterest?.magiCents).toBe(
          ordinary.federal.individualBreaks?.studentLoanInterest?.magiCents,
        );
        expect(late.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(
          ordinary.federal.individualBreaks?.studentLoanInterest?.deductionCents,
        );
        expect(late.federal.form8815?.magiCents).toBe(ordinary.federal.form8815?.magiCents);
        expect(late.federal.form8815?.appliedExclusionCents).toBe(ordinary.federal.form8815?.appliedExclusionCents);
        expect(late.federal.passiveLossAllowedCents).toBe(ordinary.federal.passiveLossAllowedCents);
      },
    });
  });

  it("reduces Social Security provisional income by Form 2106, Form 3903, legal fees, and NOL with Pub 915 oracle", () => {
    runProperty({
      name: "Pub 915 taxable Social Security follows late Schedule 1 deductions",
      runs: 70,
      baseSeed: 0x0915_0001,
      generate: (rng) => ({
        wagesCents: dollars(rng.int(55_000, 140_000)),
        ssGrossCents: dollars(rng.int(5_000, 35_000)),
        taxExemptCents: rng.pick([0, dollars(rng.int(500, 8_000))]),
        deductionCents: dollars(rng.int(0, 70_000)),
        kind: rng.pick(["legal", "form3903", "form2106"] as const),
      }),
      check: (s) => {
        const extra =
          s.kind === "legal"
            ? legalFees(s.deductionCents)
            : s.kind === "form3903"
              ? form3903(s.deductionCents)
              : form2106(s.deductionCents);
        const draft: Partial<TaxReturnInputDraft> = {
          ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: s.ssGrossCents, box6FederalTaxWithheldCents: 0 }],
          ...(s.taxExemptCents > 0 && {
            form1099Ints: [{ id: "i1", payer: "Muni", box1InterestCents: 0, box8TaxExemptInterestCents: s.taxExemptCents }],
          }),
          ...extra,
        };
        const result = calculateReturn(baseReturn(s.wagesCents, draft));
        expect(result.invariants).toEqual([]);
        const expected = ssTaxableSingle2025Oracle(s.ssGrossCents, s.wagesCents - s.deductionCents, s.taxExemptCents);
        expect(result.federal.socialSecurityTaxableCents ?? 0).toBe(expected);
      },
    });
  });

  it("feeds late deductions into IRA, student loan, and savings bond phaseout MAGI with independent oracles", () => {
    runProperty({
      name: "IRA, student loan, and Form 8815 MAGI oracles",
      runs: 70,
      baseSeed: 0x2190_0221,
      generate: (rng) => ({
        wagesCents: dollars(rng.int(95_000, 150_000)),
        deductionCents: dollars(rng.int(0, 60_000)),
        sliInterestCents: dollars(rng.int(500, 3_500)),
        bondInterestCents: dollars(rng.int(1_000, 8_000)),
        contributionCents: dollars(7_000),
      }),
      check: (s) => {
        const expectedMagiBeforeSli = s.wagesCents - s.deductionCents;
        const ira = calculateReturn(
          baseReturn(s.wagesCents, {
            ...legalFees(s.deductionCents),
            iraDeduction: { primary: { traditionalContributionCents: s.contributionCents, coveredByWorkplacePlan: true, age: 40 } },
            studentLoanInterest: { interestPaidCents: s.sliInterestCents, form1098EReceived: true },
          }),
        );
        expect(ira.invariants).toEqual([]);
        expect(ira.federal.individualBreaks?.iraDeduction?.magiCents).toBe(expectedMagiBeforeSli);
        expect(ira.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(
          iraCoveredSingleOracle(expectedMagiBeforeSli, s.contributionCents),
        );
        expect(ira.federal.individualBreaks?.studentLoanInterest?.magiCents).toBe(
          expectedMagiBeforeSli - (ira.federal.individualBreaks?.iraDeduction?.deductionCents ?? 0),
        );
        expect(ira.federal.individualBreaks?.studentLoanInterest?.deductionCents).toBe(
          ratioReductionOracle(
            Math.min(s.sliInterestCents, dollars(2_500)),
            expectedMagiBeforeSli - (ira.federal.individualBreaks?.iraDeduction?.deductionCents ?? 0),
            dollars(85_000),
            dollars(100_000),
          ),
        );

        const bondMagi = s.wagesCents + s.bondInterestCents - s.deductionCents;
        const bond = calculateReturn(
          baseReturn(s.wagesCents, {
            ...form3903(s.deductionCents),
            form1099Ints: [{ id: "b1", payer: "Treasury", box1InterestCents: s.bondInterestCents }],
            form8815: {
              totalProceedsCents: s.bondInterestCents,
              interestRedeemedCents: s.bondInterestCents,
              qualifiedHigherEducationExpensesCents: s.bondInterestCents,
              nontaxableEducationalBenefitsCents: 0,
            },
          }),
        );
        expect(bond.invariants).toEqual([]);
        expect(bond.federal.form8815?.magiCents).toBe(bondMagi);
        expect(bond.federal.form8815?.excludableInterestCents).toBe(bondExclusionSingleOracle(s.bondInterestCents, bondMagi));
      },
    });
  });

  it("feeds late deductions and NOL into Form 8582 special allowance MAGI and active rental loss", () => {
    runProperty({
      name: "Form 8582 MAGI includes late Schedule 1 deductions",
      runs: 60,
      baseSeed: 0x8582_51c1,
      generate: (rng) => ({
        wagesCents: dollars(rng.int(105_000, 145_000)),
        deductionCents: dollars(rng.int(0, 55_000)),
        rentalLossCents: dollars(rng.int(5_000, 22_000)),
        kind: rng.pick(["legal", "form3903", "form2106"] as const),
      }),
      check: (s) => {
        const extra =
          s.kind === "legal"
            ? legalFees(s.deductionCents)
            : s.kind === "form3903"
              ? form3903(s.deductionCents)
              : form2106(s.deductionCents);
        const result = calculateReturn(
          baseReturn(s.wagesCents, {
            ...extra,
            scheduleEOrdinaryIncomeCents: -s.rentalLossCents,
            scheduleEActiveRentalParticipation: true,
          }),
        );
        expect(result.invariants).toEqual([]);
        const magi = s.wagesCents - s.deductionCents;
        const expected = passiveAllowanceOracle(s.rentalLossCents, magi);
        expect(result.federal.passiveLossAllowedCents).toBe(expected);
        expect(result.federal.passiveLossDisallowedCents).toBe(s.rentalLossCents - expected);
      },
    });

    const nolWithRental = calculateReturn(
      baseReturn(dollars(120_000), {
        nolCarryforward: { pre2018CarryforwardCents: dollars(30_000), post2017CarryforwardCents: 0 },
        scheduleEOrdinaryIncomeCents: -dollars(20_000),
        scheduleEActiveRentalParticipation: true,
      }),
    );
    expect(nolWithRental.invariants).toEqual([]);
    expect(nolWithRental.federal.nolCarryforward?.allowedDeductionCents).toBe(dollars(30_000));
    expect(nolWithRental.federal.passiveLossAllowedCents).toBe(passiveAllowanceOracle(dollars(20_000), dollars(90_000)));
  });
});
