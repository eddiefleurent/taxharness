import { describe, expect, it } from "vitest";
import { mapSchedule1Fields } from "../../src/export/federal/f1040s1-fields.js";
import { FORM_7206_FIELDS, mapForm7206Fields } from "../../src/export/federal/f7206-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { readMcpResource } from "../../src/mcp/core/resources.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type FilingStatus, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  FORM_8829_SIMPLIFIED_MAX_DEDUCTION_CENTS,
  FORM_8829_SIMPLIFIED_MAX_SQFT,
  FORM_8829_SIMPLIFIED_RATE_CENTS,
} from "../../src/tax/form-8829.js";
import { buildReturnProvenance } from "../../src/tax/provenance/line-provenance.js";
import { applyRationalTestRate, ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const SE_BENEFIT_YEARS: readonly TaxYear[] = [2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];

const EXPECTED_LIMITS: Record<2024 | 2025 | 2026, { limit415c: number; deferral402g: number; catchUp50: number; super60To63: number }> = {
  2024: { limit415c: 69_000_00, deferral402g: 23_000_00, catchUp50: 7_500_00, super60To63: 7_500_00 },
  2025: { limit415c: 70_000_00, deferral402g: 23_500_00, catchUp50: 7_500_00, super60To63: 11_250_00 },
  2026: { limit415c: 72_000_00, deferral402g: 24_500_00, catchUp50: 8_000_00, super60To63: 11_250_00 },
};

describe("properties: simplified Form 8829 home office deduction (Rev. Proc. 2013-13)", () => {
  it("applies $5/sqft up to 300 sqft, floors Schedule C profit at zero, and cascades to SE tax and AGI", () => {
    runProperty({
      name: "form8829-simplified-caps-and-cascade",
      runs: 120,
      baseSeed: 882901,
      generate: (rng) => ({
        taxYear: rng.pick(SE_BENEFIT_YEARS),
        filingStatus: rng.pick(STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        scheduleCNetProfitCents: rng.cents(-5_000, 120_000, false),
        squareFeet: rng.int(0, 600),
      }),
      check: ({ taxYear, filingStatus, roundingMode, scheduleCNetProfitCents, squareFeet }) => {
        const base = calculateReturn({ taxYear, filingStatus, roundingMode, state: "none", scheduleCNetProfitCents });
        const withOffice = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          scheduleCNetProfitCents,
          homeOffice: { squareFeet },
        });
        const f8829 = withOffice.federal.individualBreaks?.form8829;
        if (!f8829) throw new Error("expected form8829 result");
        const expectedSqft = Math.min(squareFeet, FORM_8829_SIMPLIFIED_MAX_SQFT);
        const expectedTentative = expectedSqft * FORM_8829_SIMPLIFIED_RATE_CENTS;
        const expectedDeduction = Math.min(expectedTentative, Math.max(0, scheduleCNetProfitCents));
        expect(f8829!.cappedSquareFeet).toBe(expectedSqft);
        expect(f8829!.tentativeDeductionCents).toBe(expectedTentative);
        expect(f8829!.tentativeDeductionCents).toBeLessThanOrEqual(FORM_8829_SIMPLIFIED_MAX_DEDUCTION_CENTS);
        expect(f8829!.deductionCents).toBe(expectedDeduction);
        expect(f8829!.disallowedByIncomeLimitCents).toBe(expectedTentative - expectedDeduction);
        expect(withOffice.federal.scheduleCNetProfitCents).toBe(scheduleCNetProfitCents - expectedDeduction);
        if (scheduleCNetProfitCents >= 0) {
          expect(withOffice.federal.scheduleCNetProfitCents).toBeGreaterThanOrEqual(0);
        } else {
          expect(f8829!.deductionCents).toBe(0);
          expect(withOffice.federal.scheduleCNetProfitCents).toBe(scheduleCNetProfitCents);
        }
        expect(withOffice.federal.seTaxCents).toBeLessThanOrEqual(base.federal.seTaxCents);
        expect(withOffice.federal.agiCents).toBeLessThanOrEqual(base.federal.agiCents);
        expect(withOffice.invariants).toEqual([]);
      },
    });
  });
});

describe("properties: SEP-IRA and Solo 401(k) deductions (IRC 404(a)(8), 402(g), 415(c), 414(v))", () => {
  it("enforces 20% net-adjusted SE earnings cap and annual 415(c) ceiling for SEP-IRA across 2024-2026", () => {
    runProperty({
      name: "sep-ira-20pct-and-415c-cap",
      runs: 120,
      baseSeed: 404801,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        filingStatus: rng.pick(STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        scheduleCNetProfitCents: rng.cents(-2_000, 450_000, false),
        employerContributionCents: rng.cents(0, 90_000, false),
      }),
      check: ({ taxYear, filingStatus, roundingMode, scheduleCNetProfitCents, employerContributionCents }) => {
        const base = calculateReturn({ taxYear, filingStatus, roundingMode, state: "none", scheduleCNetProfitCents });
        const res = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          scheduleCNetProfitCents,
          seRetirement: { planType: "sep_ira", employerContributionCents },
        });
        const sep = res.federal.individualBreaks?.seRetirement;
        if (!sep) throw new Error("expected seRetirement result");
        const netAdj = Math.max(0, res.federal.scheduleCNetProfitCents - res.federal.deductibleHalfSeTaxCents);
        const rateCap = applyRationalTestRate(netAdj, 1n, 5n, roundingMode === "wholeDollar");
        const expectedCap = Math.min(rateCap, EXPECTED_LIMITS[taxYear].limit415c);
        const expectedDeduction = Math.min(employerContributionCents, expectedCap);
        expect(sep!.netAdjustedSeEarningsCents).toBe(netAdj);
        expect(sep!.employerContributionCapCents).toBe(expectedCap);
        expect(sep!.deductionCents).toBe(expectedDeduction);
        expect(sep!.deductionCents).toBeLessThanOrEqual(EXPECTED_LIMITS[taxYear].limit415c);
        expect(res.federal.adjustmentsCents).toBe(base.federal.adjustmentsCents + expectedDeduction);
        expect(res.federal.agiCents).toBe(base.federal.agiCents - expectedDeduction);
        expect(res.invariants).toEqual([]);
        if (employerContributionCents > expectedCap) {
          expect(res.warnings.some((w) => w.code === "SE_RETIREMENT_CONTRIBUTION_LIMITED")).toBe(true);
        }
      },
    });
  });

  it("coordinates Solo 401(k) 402(g) deferrals with W-2 Box 12 D/E/F/S and applies age 50+ and 60-63 catch-ups", () => {
    runProperty({
      name: "solo-401k-w2-box12-and-catchups",
      runs: 150,
      baseSeed: 402901,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        primaryAge: rng.pick([32, 49, 50, 59, 60, 62, 63, 64, 70]),
        scheduleCNetProfitCents: rng.cents(5_000, 420_000, false),
        w2Box12Code: rng.pick(["D", "E", "F", "S"] as const),
        w2DeferralCents: rng.cents(0, 26_000, false),
        spouseW2DeferralCents: rng.cents(0, 23_000, false),
        employeeDeferralCents: rng.cents(0, 40_000, false),
        employerContributionCents: rng.cents(0, 80_000, false),
      }),
      check: ({
        taxYear,
        roundingMode,
        primaryAge,
        scheduleCNetProfitCents,
        w2Box12Code,
        w2DeferralCents,
        spouseW2DeferralCents,
        employeeDeferralCents,
        employerContributionCents,
      }) => {
        const res = calculateReturn({
          taxYear,
          filingStatus: "mfj",
          roundingMode,
          state: "none",
          primaryAge,
          w2s: [
            {
              id: "w2-p",
              owner: "primary",
              employer: "Day Job Inc",
              box1WagesCents: 100_000_00,
              box2FedWithheldCents: 15_000_00,
              box3SsWagesCents: 100_000_00,
              box12: w2DeferralCents > 0 ? [{ code: w2Box12Code, amountCents: w2DeferralCents }] : [],
            },
            {
              id: "w2-s",
              owner: "spouse",
              employer: "Spouse Job Inc",
              box1WagesCents: 80_000_00,
              box2FedWithheldCents: 10_000_00,
              box3SsWagesCents: 80_000_00,
              box12: spouseW2DeferralCents > 0 ? [{ code: "D", amountCents: spouseW2DeferralCents }] : [],
            },
          ],
          scheduleCNetProfitCents,
          scheduleCOwner: "primary",
          seRetirement: { planType: "solo_401k", employeeDeferralCents, employerContributionCents },
        });
        const solo = res.federal.individualBreaks?.seRetirement;
        if (!solo) throw new Error("expected solo 401(k) result");
        const limits = EXPECTED_LIMITS[taxYear];
        const expectedCatchUp = primaryAge >= 60 && primaryAge <= 63 ? limits.super60To63 : primaryAge >= 50 ? limits.catchUp50 : 0;
        const netAdj = Math.max(0, res.federal.scheduleCNetProfitCents - res.federal.deductibleHalfSeTaxCents);
        const remainingElective = Math.max(0, limits.deferral402g + expectedCatchUp - w2DeferralCents);
        const expectedEmployee = Math.min(employeeDeferralCents, netAdj, remainingElective);
        const regularEmployee = Math.min(expectedEmployee, Math.max(0, limits.deferral402g - w2DeferralCents));
        const expectedCatchUpUsed = expectedEmployee - regularEmployee;
        const rateCap = applyRationalTestRate(netAdj, 1n, 5n, roundingMode === "wholeDollar");
        const remaining415c = Math.max(0, limits.limit415c - regularEmployee);
        const expectedEmployer = Math.min(employerContributionCents, rateCap, remaining415c, Math.max(0, netAdj - expectedEmployee));
        expect(solo!.w2ElectiveDeferralsCents).toBe(w2DeferralCents);
        expect(solo!.catchUpLimitCents).toBe(expectedCatchUp);
        expect(solo!.allowedEmployeeDeferralCents).toBe(expectedEmployee);
        expect(solo!.catchUpDeferralCents).toBe(expectedCatchUpUsed);
        expect(solo!.allowedEmployerContributionCents).toBe(expectedEmployer);
        expect(solo!.deductionCents).toBe(expectedEmployee + expectedEmployer);
        expect(solo!.deductionCents).toBeLessThanOrEqual(netAdj);
        expect(regularEmployee + solo!.allowedEmployerContributionCents).toBeLessThanOrEqual(limits.limit415c);
        expect(solo!.deductionCents).toBeLessThanOrEqual(limits.limit415c + expectedCatchUp);
        expect(res.invariants).toEqual([]);
      },
    });
  });
});

describe("properties: self-employed health insurance deduction (IRC 162(l), Form 7206)", () => {
  it("caps deduction at net SE profit minus half SE tax and SE retirement, and never double-counts on Schedule A", () => {
    runProperty({
      name: "se-health-insurance-earned-income-cap-and-schedule-a-non-double-count",
      runs: 140,
      baseSeed: 162101,
      generate: (rng) => ({
        taxYear: rng.pick(SE_BENEFIT_YEARS),
        filingStatus: rng.pick(STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        scheduleCNetProfitCents: rng.cents(0, 120_000, false),
        homeOfficeSqFt: rng.bool(0.5) ? rng.int(0, 350) : 0,
        sepContributionCents: rng.bool(0.6) ? rng.cents(0, 25_000, false) : 0,
        premiumsPaidCents: rng.cents(0, 30_000, false),
        otherMedicalCents: rng.cents(0, 20_000, false),
        employerSubsidizedPlanEligible: rng.bool(0.15),
        eligibleMonths: rng.bool(0.3) ? rng.int(0, 12) : undefined,
      }),
      check: ({
        taxYear,
        filingStatus,
        roundingMode,
        scheduleCNetProfitCents,
        homeOfficeSqFt,
        sepContributionCents,
        premiumsPaidCents,
        otherMedicalCents,
        employerSubsidizedPlanEligible,
        eligibleMonths,
      }) => {
        const totalScheduleAMedicalInput = sumSafeCents([premiumsPaidCents, otherMedicalCents]);
        const res = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          scheduleCNetProfitCents,
          homeOffice: homeOfficeSqFt > 0 ? { squareFeet: homeOfficeSqFt } : undefined,
          seRetirement: sepContributionCents > 0 ? { planType: "sep_ira", employerContributionCents: sepContributionCents } : undefined,
          seHealthInsurance: { premiumsPaidCents, employerSubsidizedPlanEligible, ...(eligibleMonths !== undefined && { eligibleMonths }) },
          scheduleA: { medicalExpensesCents: totalScheduleAMedicalInput, mortgageInterestCents: 20_000_00 },
        });
        const health = res.federal.individualBreaks?.seHealthInsurance;
        if (!health) throw new Error("expected seHealthInsurance result");
        const sepDed = res.federal.individualBreaks?.seRetirement?.deductionCents ?? 0;
        const expectedEarnedLimit = Math.max(0, res.federal.scheduleCNetProfitCents - res.federal.deductibleHalfSeTaxCents - sepDed);
        expect(health!.earnedIncomeLimitCents).toBe(expectedEarnedLimit);
        const expectedEligiblePremiums =
          employerSubsidizedPlanEligible || eligibleMonths === 0
            ? 0
            : eligibleMonths !== undefined && eligibleMonths < 12
              ? applyRationalTestRate(premiumsPaidCents, BigInt(eligibleMonths), 12n, roundingMode === "wholeDollar")
              : premiumsPaidCents;
        const expectedHealthDeduction = Math.min(expectedEligiblePremiums, expectedEarnedLimit);
        expect(health!.deductionCents).toBe(expectedHealthDeduction);
        expect(health!.excessPremiumsForScheduleACents).toBe(premiumsPaidCents - expectedHealthDeduction);

        const remainingMedicalForScheduleA = Math.max(0, totalScheduleAMedicalInput - expectedHealthDeduction);
        const agiFloor = applyRationalTestRate(Math.max(0, res.federal.agiCents), 3n, 40n, roundingMode === "wholeDollar");
        const expectedScheduleAMedical = Math.max(0, remainingMedicalForScheduleA - agiFloor);
        expect(res.federal.scheduleA?.medicalDeductibleCents).toBe(expectedScheduleAMedical);
        expect(health!.deductionCents + (res.federal.scheduleA?.medicalDeductibleCents ?? 0)).toBeLessThanOrEqual(
          totalScheduleAMedicalInput,
        );
        expect(res.invariants).toEqual([]);
      },
    });
  });

  it("emits Rev. Proc. 2014-41 advisory warning when Form 8962 PTC is also active and reconciles Schedule 1 Part II", () => {
    const raw = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      state: "none" as const,
      scheduleCNetProfitCents: 45_000_00,
      homeOffice: { squareFeet: 200 },
      seRetirement: { planType: "solo_401k" as const, employeeDeferralCents: 5_000_00, employerContributionCents: 3_000_00 },
      seHealthInsurance: { premiumsPaidCents: 8_400_00 },
      form8962: {
        familySize: 1,
        state: "NC" as const,
        annualEnrollmentPremiumCents: 8_400_00,
        annualSlcspPremiumCents: 7_800_00,
        annualAptcCents: 3_600_00,
      },
    };
    const parsed = TaxReturnInputSchema.parse(raw);
    const res = calculateReturn(raw);
    expect(res.invariants).toEqual([]);
    expect(res.warnings.some((w) => w.code === "SE_HEALTH_INSURANCE_PTC_CIRCULAR_REVIEW")).toBe(true);
    const s1 = mapSchedule1Fields(parsed, res);
    expect(s1.divergence).toBeUndefined();
  });

  it("does not count W-2 Box 12 Code G (457(b)) against Solo 401(k) 402(g) room and reduces QBI by SE deductions", () => {
    const base = calculateReturn({ taxYear: 2025, filingStatus: "single", state: "none", scheduleCNetProfitCents: 100_000_00 });
    const withSeBenefits = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [
        {
          id: "w2-457b",
          owner: "primary",
          employer: "State University",
          box1WagesCents: 50_000_00,
          box2FedWithheldCents: 6_000_00,
          box3SsWagesCents: 50_000_00,
          box12: [{ code: "G", amountCents: 23_500_00 }],
        },
      ],
      scheduleCNetProfitCents: 100_000_00,
      homeOffice: { squareFeet: 300 },
      seRetirement: { planType: "solo_401k", employeeDeferralCents: 23_500_00, employerContributionCents: 10_000_00 },
      seHealthInsurance: { premiumsPaidCents: 6_000_00 },
    });
    const ret = withSeBenefits.federal.individualBreaks?.seRetirement;
    expect(ret?.w2ElectiveDeferralsCents).toBe(0);
    expect(ret?.allowedEmployeeDeferralCents).toBe(23_500_00);
    expect(ret?.deductionCents).toBe(33_500_00);
    expect(withSeBenefits.federal.qbiDeductionCents).toBeLessThan(base.federal.qbiDeductionCents);
    const adjustedQbiBase =
      withSeBenefits.federal.scheduleCNetProfitCents -
      withSeBenefits.federal.deductibleHalfSeTaxCents -
      (ret?.deductionCents ?? 0) -
      (withSeBenefits.federal.individualBreaks?.seHealthInsurance?.deductionCents ?? 0);
    expect(withSeBenefits.federal.qbiDeductionCents).toBe(Math.round(adjustedQbiBase * 0.2));
    expect(withSeBenefits.invariants).toEqual([]);
  });

  it("preserves backwards compatibility when optional self-employed benefit fields are omitted", () => {
    const res = calculateReturn({ taxYear: 2025, filingStatus: "single", state: "none", scheduleCNetProfitCents: 80_000_00 });
    expect(res.federal.individualBreaks).toBeUndefined();
    expect(res.federal.scheduleCNetProfitCents).toBe(80_000_00);
    expect(res.invariants).toEqual([]);
  });

  it("reconciles Form 7206 without divergence across Schedule C, Schedule F, and K-1 SE earnings for primary and spouse owners", () => {
    runProperty({
      name: "form7206-se-profit-snapshot-reconciliation",
      runs: 80,
      baseSeed: 720601,
      generate: (rng) => ({
        filingStatus: rng.pick(STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        owner: rng.pick(["primary", "spouse"] as const),
        schedC: rng.cents(-15_000, 90_000, false),
        farm: rng.cents(-10_000, 60_000, false),
        k1Se: rng.cents(-10_000, 90_000, false),
        premiumsPaidCents: rng.cents(1_000, 18_000, false),
      }),
      check: ({ filingStatus, roundingMode, owner, schedC, farm, k1Se, premiumsPaidCents }) => {
        const raw = {
          taxYear: 2025 as const,
          filingStatus,
          roundingMode,
          state: "none" as const,
          ...(owner === "primary" ? { scheduleCNetProfitCents: schedC } : { spouseScheduleCNetProfitCents: schedC }),
          scheduleF: { owner, raisedProductsSalesCents: Math.max(0, farm), otherFarmExpensesCents: Math.max(0, -farm) },
          k1s: [
            {
              id: "k1-prop",
              entityName: "Prop LLP",
              entityType: "P" as const,
              owner,
              nonpassiveIncomeCents: Math.max(0, k1Se),
              nonpassiveLossCents: Math.max(0, -k1Se),
              selfEmploymentEarningsCents: k1Se,
            },
          ],
          seHealthInsurance: { owner, premiumsPaidCents },
        };
        const parsed = TaxReturnInputSchema.parse(raw);
        const res = calculateReturn(parsed);
        const seHealth = res.federal.individualBreaks?.seHealthInsurance;
        if (!seHealth) throw new Error("expected seHealthInsurance result");
        const expectedOwnerProfit = owner === "spouse" && filingStatus !== "mfj" ? 0 : sumSafeCents([schedC, farm, k1Se]);
        expect(seHealth.ownerSeProfitCents).toBe(expectedOwnerProfit);
        const mapped = mapForm7206Fields(parsed, res);
        expect(mapped.divergence).toBeUndefined();
        if (seHealth.deductionCents > 0) {
          expect(mapped.text[FORM_7206_FIELDS.line4NetProfit]).toBe(formatIrsDollarString(Math.max(0, expectedOwnerProfit), roundingMode));
          expect(mapped.text[FORM_7206_FIELDS.line10ProfitLimit]).toBe(
            formatIrsDollarString(seHealth.earnedIncomeLimitCents, roundingMode),
          );
          expect(mapped.text[FORM_7206_FIELDS.line14Deduction]).toBe(formatIrsDollarString(seHealth.deductionCents, roundingMode));
        } else {
          expect(mapped.text).toEqual({});
        }
        expect(res.invariants).toEqual([]);
      },
    });
  });
});

const OASDI_BASE_BY_YEAR: Record<2024 | 2025 | 2026, number> = { 2024: 168_600_00, 2025: 176_100_00, 2026: 184_500_00 };

function halfSeTaxOracle(combinedProfitCents: number, taxYear: 2024 | 2025 | 2026, wholeDollar: boolean): number {
  if (combinedProfitCents <= 0) return 0;
  const seNet = applyRationalTestRate(combinedProfitCents, 9235n, 10000n, wholeDollar);
  if (seNet < 400_00) return 0;
  const oasdi = applyRationalTestRate(Math.min(seNet, OASDI_BASE_BY_YEAR[taxYear]), 124n, 1000n, wholeDollar);
  const medicare = applyRationalTestRate(seNet, 29n, 1000n, wholeDollar);
  return applyRationalTestRate(oasdi + medicare, 1n, 2n, wholeDollar);
}

describe("properties: per-business SEP/SE retirement limit (IRC 404(a)(8)(C)-(D), 401(c)(2), Pub. 560)", () => {
  it("isolates a named profitable business from another business loss and warns when unnamed", () => {
    runProperty({
      name: "sep-per-business-profit-and-loss",
      runs: 100,
      baseSeed: 4048801,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        profitA: rng.cents(2_000, 80_000, false),
        lossB: rng.cents(1_000, 50_000, false),
        sepRequest: rng.cents(500, 20_000, false),
      }),
      check: ({ taxYear, roundingMode, profitA, lossB, sepRequest }) => {
        const wholeDollar = roundingMode === "wholeDollar";
        const businesses = [
          { id: "biz-plan", owner: "primary" as const, businessName: "Consulting", grossReceiptsCents: profitA },
          { id: "biz-loss", owner: "primary" as const, businessName: "Accounting", suppliesCents: lossB },
        ];
        const halfSe = halfSeTaxOracle(profitA - lossB, taxYear, wholeDollar);
        const named = calculateReturn({
          taxYear,
          filingStatus: "single",
          roundingMode,
          state: "none",
          scheduleCBusinesses: businesses,
          seRetirement: { planType: "sep_ira", scheduleCBusinessId: "biz-plan", employerContributionCents: sepRequest },
        });
        const expectedNet = Math.max(0, profitA - halfSe);
        const expectedCap = Math.min(applyRationalTestRate(expectedNet, 1n, 5n, wholeDollar), EXPECTED_LIMITS[taxYear].limit415c);
        const namedSep = named.federal.individualBreaks?.seRetirement;
        const scoped = calculateReturn({
          taxYear,
          filingStatus: "single",
          roundingMode,
          state: "none",
          scheduleCBusinesses: businesses.map((biz, index) => (index ? biz : { ...biz, sepContributionCents: sepRequest })),
        });
        expect(scoped.federal.individualBreaks?.seRetirement?.deductionCents).toBe(Math.min(sepRequest, expectedCap));
        expect(namedSep?.netAdjustedSeEarningsCents).toBe(expectedNet);
        expect(namedSep?.employerContributionCapCents).toBe(expectedCap);
        expect(namedSep?.deductionCents).toBe(Math.min(sepRequest, expectedCap));
        expect(namedSep?.sponsoringBusinessId).toBe("biz-plan");
        expect(namedSep?.sponsoringBusinessName).toBe("Consulting");
        expect(named.warnings.some((w) => w.code === "SE_MULTIPLE_BUSINESSES_REVIEW")).toBe(false);
        expect(named.invariants).toEqual([]);

        const unnamed = calculateReturn({
          taxYear,
          filingStatus: "single",
          roundingMode,
          state: "none",
          scheduleCBusinesses: businesses,
          seRetirement: { planType: "sep_ira", employerContributionCents: sepRequest },
        });
        const combinedNet = Math.max(0, profitA - lossB - halfSe);
        const combinedCap = Math.min(applyRationalTestRate(combinedNet, 1n, 5n, wholeDollar), EXPECTED_LIMITS[taxYear].limit415c);
        expect(unnamed.federal.individualBreaks?.seRetirement?.deductionCents).toBe(Math.min(sepRequest, combinedCap));
        const multiWarn = unnamed.warnings.find((w) => w.code === "SE_MULTIPLE_BUSINESSES_REVIEW");
        expect(multiWarn?.code).toBe("SE_MULTIPLE_BUSINESSES_REVIEW");
        expect(multiWarn?.message.toLowerCase()).toContain("loss");
        expect(unnamed.invariants).toEqual([]);
      },
    });
  });

  it("allocates half-SE tax proportionally across multiple profitable businesses and zeroes a loss business", () => {
    runProperty({
      name: "sep-per-business-two-profitable-proportionate-half-se",
      runs: 100,
      baseSeed: 4048802,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        profitA: rng.cents(5_000, 120_000, false),
        profitB: rng.cents(5_000, 120_000, false),
        sepRequest: rng.cents(1_000, 40_000, false),
      }),
      check: ({ taxYear, roundingMode, profitA, profitB, sepRequest }) => {
        const wholeDollar = roundingMode === "wholeDollar";
        const businesses = [
          { id: "biz-a", owner: "primary" as const, businessName: "Alpha", grossReceiptsCents: profitA },
          { id: "biz-b", owner: "primary" as const, businessName: "Beta", grossReceiptsCents: profitB },
        ];
        const totalHalfSe = halfSeTaxOracle(profitA + profitB, taxYear, wholeDollar);
        const shareHalfSe = applyRationalTestRate(totalHalfSe, BigInt(profitA), BigInt(profitA + profitB), wholeDollar);
        const expectedNet = Math.max(0, profitA - shareHalfSe);
        const expectedCap = Math.min(applyRationalTestRate(expectedNet, 1n, 5n, wholeDollar), EXPECTED_LIMITS[taxYear].limit415c);
        const res = calculateReturn({
          taxYear,
          filingStatus: "single",
          roundingMode,
          state: "none",
          scheduleCBusinesses: businesses,
          seRetirement: { planType: "sep_ira", scheduleCBusinessId: "biz-a", employerContributionCents: sepRequest },
        });
        expect(res.federal.individualBreaks?.seRetirement?.netAdjustedSeEarningsCents).toBe(expectedNet);
        expect(res.federal.individualBreaks?.seRetirement?.employerContributionCapCents).toBe(expectedCap);
        expect(res.federal.individualBreaks?.seRetirement?.deductionCents).toBe(Math.min(sepRequest, expectedCap));
        const multiple = calculateReturn({
          taxYear,
          filingStatus: "single",
          roundingMode,
          state: "none",
          scheduleCBusinesses: businesses.map((biz, i) => ({ ...biz, keoghContributionsCents: i ? 100 : sepRequest })),
        });
        expect(multiple.federal.individualBreaks?.seRetirement?.deductionCents).toBe(Math.min(sepRequest, expectedCap) + 100);
        expect(res.invariants).toEqual([]);
      },
    });
  });

  it("flags overlapping retirement inputs without counting the contribution twice", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      scheduleCBusinesses: [{ grossReceiptsCents: 1000000, sepContributionCents: 10000 }],
      seRetirement: { planType: "sep_ira", employerContributionCents: 20000 },
    });
    expect(result.federal.individualBreaks?.seRetirement?.deductionCents).toBe(10000);
    expect(result.warnings.some((w) => w.code === "SE_MULTIPLE_BUSINESSES_REVIEW")).toBe(true);
  });

  it("matches $10k profit / $6k loss worked example and surfaces business scoping in provenance, filing plan, and MCP schema", () => {
    const raw = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      roundingMode: "wholeDollar" as const,
      state: "none" as const,
      scheduleCBusinesses: [
        { id: "consulting", owner: "primary" as const, businessName: "Consulting", grossReceiptsCents: 10_000_00 },
        { id: "accounting", owner: "primary" as const, businessName: "Accounting", suppliesCents: 6_000_00 },
      ],
      seRetirement: { planType: "sep_ira" as const, scheduleCBusinessId: "consulting", employerContributionCents: 1_500_00 },
    };
    const parsed = TaxReturnInputSchema.parse(raw);
    const res = calculateReturn(parsed);
    expect(res.federal.deductibleHalfSeTaxCents).toBe(283_00);
    expect(res.federal.individualBreaks?.seRetirement?.netAdjustedSeEarningsCents).toBe(9_717_00);
    expect(res.federal.individualBreaks?.seRetirement?.employerContributionCapCents).toBe(1_943_00);
    expect(res.federal.individualBreaks?.seRetirement?.deductionCents).toBe(1_500_00);
    const lossNamed = calculateReturn({
      ...raw,
      seRetirement: { planType: "sep_ira", scheduleCBusinessId: "accounting", employerContributionCents: 1_500_00 },
    });
    expect(lossNamed.federal.individualBreaks?.seRetirement?.deductionCents).toBe(0);
    const provenance = buildReturnProvenance(parsed, res);
    const line16 = provenance.federal.find((entry) => entry.form === "Schedule 1" && entry.line === "16");
    expect(line16?.steps.at(-1)?.statement).toContain("Consulting");
    const plan = buildFilingPlan(parsed, res);
    const contribSection = plan.sections.find((s) => s.id === "contributions");
    expect(contribSection?.notes.join(" ")).toContain("Consulting");
    const schemaRes = readMcpResource("taxharness://schema/tax-return-input");
    if (!schemaRes.ok) throw new Error("expected MCP schema resource");
    const schema = JSON.parse(schemaRes.content.text) as {
      properties: Record<string, { description?: string; properties?: Record<string, { description?: string }> }>;
    };
    expect(schema.properties.seRetirement?.description).toContain("scheduleCBusinessId");
    expect(schema.properties.seRetirement?.properties?.scheduleCBusinessId?.description).toBeTypeOf("string");

    const byName = calculateReturn({
      ...raw,
      scheduleCBusinesses: [
        { owner: "primary", businessName: "Consulting", grossReceiptsCents: 10_000_00 },
        { owner: "primary", businessName: "Accounting", suppliesCents: 6_000_00 },
      ],
      seRetirement: { planType: "sep_ira", scheduleCBusinessId: "Consulting", employerContributionCents: 1_500_00 },
    });
    expect(byName.federal.individualBreaks?.seRetirement?.deductionCents).toBe(1_500_00);

    const missing = calculateReturn({
      ...raw,
      seRetirement: { planType: "sep_ira", scheduleCBusinessId: "nonexistent", employerContributionCents: 1_500_00 },
    });
    expect(missing.warnings.some((w) => w.code === "SE_RETIREMENT_BUSINESS_NOT_FOUND")).toBe(true);
    expect(missing.federal.individualBreaks?.seRetirement?.deductionCents).toBe(743_00);
  });
});
