import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { FILING_STATUSES, type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { limitPassiveRentalLoss } from "../../src/tax/form-8582.js";
import { runProperty } from "../helpers/property-harness.js";

type Year = 2024 | 2025 | 2026;
const YEARS: readonly Year[] = [2024, 2025, 2026];

function statuteAllowance(status: FilingStatus, magiCents: number, lossCents: number): number {
  const [maximum, zeroAt] = status === "mfs" ? [1_250_000, 7_500_000] : [2_500_000, 15_000_000];
  const room = Math.max(0, zeroAt - magiCents);
  return Math.min(lossCents, maximum, Math.floor((room + 1) / 2));
}

interface Scenario {
  year: Year;
  status: FilingStatus;
  wagesCents: number;
  lossCents: number;
  iraAdoptionCents?: number;
  bondAdoptionCents?: number;
  iraContributionCents?: number;
  studentLoanInterestCents?: number;
}

function run(s: Scenario) {
  const mfs = s.status === "mfs";
  const iraDeduction =
    s.iraAdoptionCents !== undefined || s.iraContributionCents !== undefined
      ? {
          ...(s.iraContributionCents !== undefined && {
            primary: { traditionalContributionCents: s.iraContributionCents, coveredByWorkplacePlan: false, age: 40 },
          }),
          excludedEmployerAdoptionBenefitsCents: s.iraAdoptionCents ?? 0,
        }
      : undefined;
  const draft: TaxReturnInputDraft = {
    taxYear: s.year,
    filingStatus: s.status,
    state: "none",
    ...(mfs && { mfsLivedApartAllYear: true, scheduleEMfsLivedApartAllYear: true }),
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: s.wagesCents, box2FedWithheldCents: 0 }],
    passiveActivities: [
      {
        id: "r1",
        name: "Rental",
        currentIncomeOrLossCents: -s.lossCents,
        priorSuspendedLossCents: 0,
        activeRentalParticipation: true,
        materialParticipation: false,
        disposedInFull: false,
      },
    ],
    ...(iraDeduction && { iraDeduction }),
    ...(s.bondAdoptionCents !== undefined && { form8815: { excludedEmployerAdoptionBenefitsCents: s.bondAdoptionCents } }),
    ...(s.studentLoanInterestCents !== undefined && {
      studentLoanInterest: { interestPaidCents: s.studentLoanInterestCents, form1098EReceived: true },
    }),
  };
  const result = calculateReturn(draft);
  expect(result.invariants).toEqual([]);
  return result.federal;
}

describe("Form 8582 MAGI under IRC 469(i)(3)(E)", () => {
  it("adds back the IRC 137 employer adoption exclusion reported on either worksheet", () => {
    runProperty({
      name: "form-8582-adoption-exclusion-magi",
      runs: 180,
      baseSeed: 0x8582_0137,
      generate: (rng) => {
        const status = rng.pick(FILING_STATUSES);
        const mfs = status === "mfs";
        return {
          year: rng.pick(YEARS),
          status,
          wagesCents: rng.int(mfs ? 2_000_000 : 6_000_000, mfs ? 7_000_000 : 14_000_000) * 2,
          lossCents: rng.int(200_000, 3_500_000),
          iraAdoptionCents: rng.pick([0, rng.int(1, 1_700_000)]),
          bondAdoptionCents: rng.pick([0, rng.int(1, 1_700_000)]),
        };
      },
      check: (s) => {
        const federal = run(s);
        const adoption = Math.max(s.iraAdoptionCents, s.bondAdoptionCents);
        const expected = statuteAllowance(s.status, s.wagesCents + adoption, s.lossCents);
        expect(federal.form8582?.specialAllowanceCents).toBe(expected);
        expect(federal.passiveLossAllowedCents).toBe(expected);
        expect(federal.passiveLossDisallowedCents).toBe(s.lossCents - expected);
        const baseline = run({ year: s.year, status: s.status, wagesCents: s.wagesCents, lossCents: s.lossCents });
        expect(federal.passiveLossAllowedCents).toBeLessThanOrEqual(baseline.passiveLossAllowedCents);
        expect(baseline.passiveLossAllowedCents).toBe(statuteAllowance(s.status, s.wagesCents, s.lossCents));
      },
    });
  });

  it("ignores the IRA deduction and student loan interest deduction while they still lower AGI", () => {
    runProperty({
      name: "form-8582-ira-student-loan-invariance",
      runs: 90,
      baseSeed: 0x8582_0219,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        status: "mfj" as const,
        wagesCents: rng.int(5_000_000, 7_000_000) * 2,
        lossCents: rng.int(500_000, 3_000_000),
        iraContributionCents: rng.int(100_000, 600_000),
        studentLoanInterestCents: rng.int(50_000, 250_000),
      }),
      check: (s) => {
        const deducted = run(s);
        const plain = run({ year: s.year, status: s.status, wagesCents: s.wagesCents, lossCents: s.lossCents });
        const expected = statuteAllowance(s.status, s.wagesCents, s.lossCents);
        expect(plain.passiveLossAllowedCents).toBe(expected);
        expect(deducted.passiveLossAllowedCents).toBe(expected);
        expect(deducted.form8582?.specialAllowanceCents).toBe(expected);
        expect(deducted.agiCents).toBeLessThan(plain.agiCents - s.iraContributionCents + 1);
      },
    });
  });

  it("pins the add-back transition across the zero-allowance MAGI for every status", () => {
    for (const year of YEARS) {
      for (const status of FILING_STATUSES) {
        const zeroAt = status === "mfs" ? 7_500_000 : 15_000_000;
        const at = run({ year, status, wagesCents: zeroAt - 1_000_000, lossCents: 5_000_000, iraAdoptionCents: 1_000_000 });
        expect(at.passiveLossAllowedCents).toBe(0);
        const below = run({ year, status, wagesCents: zeroAt - 1_000_000, lossCents: 5_000_000, bondAdoptionCents: 999_998 });
        expect(below.passiveLossAllowedCents).toBe(1);
        const none = run({ year, status, wagesCents: zeroAt - 1_000_000, lossCents: 5_000_000 });
        expect(none.passiveLossAllowedCents).toBe(500_000);
      }
    }
  });

  it("propagates scheduleEProperties.section162RentalBusiness into scheduleEBusinessNetCents", () => {
    runProperty({
      name: "form-8582-schedule-e-section-162-rental-business",
      runs: 60,
      baseSeed: 0x8582_0162,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        status: rng.pick(FILING_STATUSES),
        bizRentCents: rng.int(100_000, 2_000_000),
        nonBizRentCents: rng.int(100_000, 2_000_000),
      }),
      check: (g) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: g.year,
          filingStatus: g.status,
          state: "none",
          roundingMode: "cents",
          scheduleEProperties: [
            { propertyType: "1", rentsReceivedCents: g.bizRentCents, section162RentalBusiness: true },
            { propertyType: "1", rentsReceivedCents: g.nonBizRentCents, section162RentalBusiness: false },
          ],
        });
        const out = limitPassiveRentalLoss(input, taxParamsFor(g.year, g.status), 5_000_000, 0, makeLineMath("cents"));
        expect(out.scheduleEOrdinaryIncomeCents).toBe(g.bizRentCents + g.nonBizRentCents);
        expect(out.scheduleEBusinessNetCents).toBe(g.bizRentCents);
      },
    });
  });
});
