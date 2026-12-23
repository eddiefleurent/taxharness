import { describe, expect, it } from "vitest";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { needsEarnedIncomeCreditReview } from "../../src/tax/earned-income-credit-review.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";

function w2(box1WagesCents: number, box2FedWithheldCents = 0) {
  return { id: "w2-1", owner: "primary" as const, employer: "Test Employer", box1WagesCents, box2FedWithheldCents };
}

describe("Form 8863, Form 8962, and EIC end-to-end engine integration", () => {
  it("applies Form 8863 AOTC nonrefundable and refundable credits and reconciles receipts", () => {
    const base: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "none", w2s: [w2(5_000_000, 400_000)] };
    const withoutEd = calculateReturn(base);
    const withEd = calculateReturn({
      ...base,
      form8863: { students: [{ id: "student-1", creditType: "aotc", qualifiedExpensesCents: 400_000 }] },
    });

    expect(withEd.federal.educationNonrefundableCreditCents).toBe(150_000);
    expect(withEd.federal.educationRefundableCreditCents).toBe(100_000);
    expect(withEd.federal.totalTaxCents).toBe(withoutEd.federal.totalTaxCents - 150_000);
    expect(withEd.federal.totalPaymentsCents).toBe(withoutEd.federal.totalPaymentsCents + 100_000);
    expect(withEd.federal.refundOrOwedCents).toBe(withoutEd.federal.refundOrOwedCents + 250_000);

    const bundle = buildCalculationReceipts(
      { ...base, form8863: { students: [{ id: "student-1", creditType: "aotc", qualifiedExpensesCents: 400_000 }] } },
      withEd,
    );
    const line24 = bundle.receipts.find((r) => r.id === "f1040.24")!;
    expect(sumSafeCents(line24.steps.slice(0, -1).map((s) => s.amountCents))).toBe(line24.amountCents);
    const balance = bundle.receipts.find((r) => r.id === "f1040.34_or_37")!;
    expect(sumSafeCents(balance.steps.slice(0, -1).map((s) => s.amountCents))).toBe(balance.amountCents);
  });

  it("applies Form 8962 net PTC to payments and excess APTC repayment to total tax", () => {
    const base: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "none", w2s: [w2(3_012_000, 200_000)] };
    const baseline = calculateReturn(base);
    const withNetPtc = calculateReturn({
      ...base,
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 300_000 } },
    });
    expect(withNetPtc.federal.netPremiumTaxCreditCents).toBeGreaterThan(0);
    expect(withNetPtc.federal.excessAptcRepaymentCents).toBe(0);
    expect(withNetPtc.federal.totalPaymentsCents).toBe(baseline.federal.totalPaymentsCents + withNetPtc.federal.netPremiumTaxCreditCents);

    const withRepayment = calculateReturn({
      ...base,
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 590_000 } },
    });
    expect(withRepayment.federal.netPremiumTaxCreditCents).toBe(0);
    expect(withRepayment.federal.excessAptcRepaymentCents).toBeGreaterThan(0);
    expect(withRepayment.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents + withRepayment.federal.excessAptcRepaymentCents);

    const bundle = buildCalculationReceipts(
      { ...base, form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 590_000 } } },
      withRepayment,
    );
    const line24 = bundle.receipts.find((r) => r.id === "f1040.24")!;
    expect(sumSafeCents(line24.steps.slice(0, -1).map((s) => s.amountCents))).toBe(line24.amountCents);
  });

  it("allows TY2026 Form 8962 at exactly 400.00% FPL and enforces the cliff at 400%+1 cent", () => {
    const exact400 = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [w2(6_260_000)],
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 900_000, slcspCents: 900_000, aptcCents: 0 } },
    });
    expect(exact400.federal.form8962?.fplPercent).toBe(400);
    expect(exact400.federal.form8962?.eligible).toBe(true);
    expect(exact400.federal.form8962?.applicableFigureBps).toBe(996);
    expect(exact400.federal.netPremiumTaxCreditCents).toBeGreaterThan(0);

    const over400 = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [w2(6_260_001)],
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 900_000, slcspCents: 900_000, aptcCents: 100_000 } },
    });
    expect(over400.federal.form8962?.fplPercent).toBe(401);
    expect(over400.federal.form8962?.eligible).toBe(false);
    expect(over400.federal.netPremiumTaxCreditCents).toBe(0);
    expect(over400.federal.excessAptcRepaymentCents).toBe(100_000);
  });

  it("computes EIC when opted in and suppresses the EIC review scope fence", () => {
    const base: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "none", w2s: [w2(1_500_000, 50_000)] };
    const withoutEic = calculateReturn(base);
    expect(withoutEic.federal.earnedIncomeCreditCents).toBe(0);
    expect(needsEarnedIncomeCreditReview(base, withoutEic)).toBe(true);

    const eicInput: TaxReturnInputDraft = { ...base, earnedIncomeCredit: { qualifyingChildrenCount: 1 } };
    const withEic = calculateReturn(eicInput);
    expect(withEic.federal.earnedIncomeCreditCents).toBe(432_800);
    expect(withEic.federal.totalPaymentsCents).toBe(withoutEic.federal.totalPaymentsCents + 432_800);
    expect(needsEarnedIncomeCreditReview(eicInput, withEic)).toBe(false);
  });

  it("flags EIC review when the only earned income is a disability pension before minimum retirement age", () => {
    const disabilityForm = {
      id: "disability-1",
      payer: "Employer plan",
      owner: "primary" as const,
      box1GrossDistributionCents: 1_500_000,
      box2aTaxableAmountCents: 1_500_000,
      box7DistributionCode: "3",
      disabilityBeforeMinimumRetirementAge: true,
    };
    const pensionOnly: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      primaryAge: 40,
      state: "none",
      form1099Rs: [disabilityForm],
    };
    expect(needsEarnedIncomeCreditReview(pensionOnly, calculateReturn(pensionOnly))).toBe(true);

    const unflagged: TaxReturnInputDraft = {
      ...pensionOnly,
      form1099Rs: [{ ...disabilityForm, disabilityBeforeMinimumRetirementAge: undefined }],
    };
    expect(needsEarnedIncomeCreditReview(unflagged, calculateReturn(unflagged))).toBe(false);
  });

  it("disqualifies EIC and suppresses EIC review for $15,000 of Schedule E rental, 1099-MISC royalty, or passive K-1 income", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [w2(2_000_000)],
      earnedIncomeCredit: { qualifyingChildrenCount: 2 },
    };
    const cases: readonly TaxReturnInputDraft[] = [
      { ...base, scheduleEProperties: [{ id: "p1", rentsReceivedCents: 1_500_000, activeRentalParticipation: true }] },
      { ...base, form1099Miscs: [{ id: "m1", payer: "Publisher", box2RoyaltiesCents: 1_500_000, subjectToSeTax: false }] },
      { ...base, k1s: [{ id: "k1", entityName: "Passive LP", entityType: "P", passiveIncomeCents: 1_500_000 }] },
      { ...base, scheduleEOrdinaryIncomeCents: 1_500_000 },
      { ...base, scheduleEProperties: [{ id: "p2", rentsReceivedCents: 1_500_000, selfRentalRecharacterization: true }] },
    ];
    for (const draft of cases) {
      const res = calculateReturn(draft);
      expect(res.federal.earnedIncomeCredit?.disqualifiedReason).toBe("investment_income_limit");
      expect(res.federal.earnedIncomeCreditCents).toBe(0);
      expect(res.warnings.some((w) => w.code === "EIC_INVESTMENT_INCOME_LIMIT")).toBe(true);
      const { earnedIncomeCredit: _omitted, ...reviewDraft } = draft;
      expect(needsEarnedIncomeCreditReview(reviewDraft, calculateReturn(reviewDraft))).toBe(false);
    }
  });

  it("excludes active business rentals, non-passive K-1s, SE royalties, and Master's rentals from EIC investment income", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      w2s: [w2(2_000_000)],
      earnedIncomeCredit: { qualifyingChildrenCount: 2 },
    };
    const excludedCases: readonly TaxReturnInputDraft[] = [
      { ...base, k1s: [{ id: "k1", entityName: "Active S-Corp", entityType: "S", nonpassiveIncomeCents: 1_500_000 }] },
      {
        ...base,
        realEstateProfessional: true,
        scheduleEProperties: [{ id: "p1", rentsReceivedCents: 1_500_000, materialParticipation: true }],
      },
      { ...base, scheduleEProperties: [{ id: "p2", rentsReceivedCents: 1_500_000, averageGuestStayDays: 4, materialParticipation: true }] },
      {
        ...base,
        scheduleEProperties: [
          { id: "p3", rentsReceivedCents: 1_500_000, selfRentalRecharacterization: true, section162RentalBusiness: true },
        ],
      },
      { ...base, form1099Miscs: [{ id: "m1", payer: "Publisher", box2RoyaltiesCents: 1_500_000, subjectToSeTax: true }] },
      { ...base, scheduleEProperties: [{ id: "p4", rentsReceivedCents: 1_500_000, fairRentalDays: 12, personalUseDays: 300 }] },
    ];
    for (const draft of excludedCases) {
      const res = calculateReturn(draft);
      expect(res.federal.earnedIncomeCredit?.disqualifiedReason).toBe(undefined);
      expect(res.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    }
  });

  it("floors Schedule E rental losses at zero so they never offset interest, and avoids double counting in MO WFTC", () => {
    const lossWithInterest = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [w2(2_000_000)],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 1_250_000 }],
      scheduleEProperties: [{ id: "p1", rentsReceivedCents: 200_000, repairsCents: 1_200_000, activeRentalParticipation: true }],
      earnedIncomeCredit: { qualifyingChildrenCount: 2 },
    });
    expect(lossWithInterest.federal.earnedIncomeCredit?.disqualifiedReason).toBe("investment_income_limit");
    expect(lossWithInterest.federal.earnedIncomeCreditCents).toBe(0);

    const moNoDoubleCount = calculateReturn({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "MO",
      w2s: [w2(3_200_000)],
      scheduleEOrdinaryIncomeCents: 300_000,
      earnedIncomeCredit: { qualifyingChildrenCount: 2 },
    });
    const wftcLine = moNoDoubleCount.state.lines.find((line) => line.line === "8");
    expect(wftcLine?.amountCents).toBeGreaterThan(0);
  });
});
