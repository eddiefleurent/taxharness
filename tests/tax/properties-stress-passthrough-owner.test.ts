import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS as S1 } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS as S2 } from "../../src/export/federal/f1040s2-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (n: number) => n * 100;
const wages = (amount: number) => [
  { id: "w", owner: "primary" as const, employer: "Studio", box1WagesCents: d(amount), box2FedWithheldCents: 0 },
];
const cases = ([2023, 2024, 2025] as const).flatMap((taxYear) =>
  (["single", "mfj"] as const).flatMap((filingStatus) =>
    (["cents", "wholeDollar"] as const).map((roundingMode) => ({ taxYear, filingStatus, roundingMode })),
  ),
);

describe.each(cases)("Owner $taxYear $filingStatus $roundingMode", (base) => {
  const fmt = (n: number) => formatIrsDollarString(n, base.roundingMode);
  function run(extra: Partial<TaxReturnInputDraft>) {
    const input = TaxReturnInputSchema.parse({ ...base, state: "none", ...extra });
    const result = calculateReturn(input);
    const f = result.federal;
    expect(result.invariants).toEqual([]);
    expect(f.agiCents).toBe(f.totalIncomeCents - f.adjustmentsCents);
    expect(f.taxableIncomeCents).toBe(f.agiCents - f.deductionCents - f.qbiDeductionCents);
    expect(f.totalPaymentsCents - f.totalTaxCents).toBe(f.refundOrOwedCents);
    const s1 = mapSchedule1Fields(input, result).text;
    if (f.scheduleEOrdinaryIncomeCents) expect(s1[S1.line5RentalIncome]).toBe(fmt(f.scheduleEOrdinaryIncomeCents));
    expect(s1[S1.line10AdditionalIncome]).toBe(
      fmt(f.scheduleCNetProfitCents + f.scheduleEOrdinaryIncomeCents + f.form4797OrdinaryLossCents),
    );
    return { input, result, f, s1 };
  }
  const shop = { id: "k", entityName: "Mill", form: "1120S" as const, materialParticipation: true };
  const basis = { id: "b", entityName: "Mill", k1Id: "k" };
  it("exhausts stock and both loans before suspending the remaining K-1 loss", () => {
    const { f, result, input } = run({
      w2s: wages(90000),
      scheduleK1s: [{ ...shop, ordinaryBusinessCents: -d(15000) }],
      sCorpBases: [
        {
          ...basis,
          beginningStockBasisCents: d(4000),
          loans: [2000, 4000].map((n) => ({ id: String(n), beginningBalanceCents: d(n), beginningDebtBasisCents: d(n) })),
        },
      ],
    });
    const form = f.form7203s![0]!;
    expect(form).toMatchObject({ line11AllowedFromStockCents: d(4000), line15EndingStockBasisCents: 0, suspendedLossCents: d(5000) });
    expect(form.loans.map((l) => l.line31EndingDebtBasisCents)).toEqual([0, 0]);
    expect(f.scheduleEOrdinaryIncomeCents).toBe(-d(10000));
    expect(f.agiCents).toBe(d(80000));
    expect(rollForward(result, input).sCorpBases?.[0]?.losses?.ordinaryBusiness?.carryoverCents).toBe(d(5000));
  });
  it.each(["formal_note", "open_account"] as const)("restores repaid %s first and routes only the uncovered gain", (kind) => {
    const loan = { beginningBalanceCents: d(10000), beginningDebtBasisCents: d(4000) };
    for (const income of [4000, 8000]) {
      const { f, s1 } = run({
        w2s: wages(90000),
        scheduleK1s: [{ ...shop, ordinaryBusinessCents: d(income) }],
        sCorpBases: [
          {
            ...basis,
            loans: [
              { ...loan, id: "held" },
              { ...loan, id: "paid", kind, repaymentCents: d(10000) },
            ],
          },
        ],
      });
      const loans = f.form7203s![0]!.loans;
      expect(loans.map((l) => l.line23RestorationCents)).toEqual(income === 4000 ? [0, d(4000)] : [d(2000), d(6000)]);
      const gain = income === 4000 ? d(2000) : 0;
      expect(loans[1]?.line34RepaymentGainCents).toBe(gain);
      expect(f.scheduleD.passThroughBasisLongTermGainCents ?? 0).toBe(kind === "formal_note" ? gain : 0);
      expect(f.form4797OrdinaryLossCents).toBe(kind === "open_account" ? gain : 0);
      if (kind === "open_account" && gain) expect(s1[S1.line4OtherGainsLosses]).toBe(fmt(gain));
      expect(f.agiCents).toBe(d(90000 + income) + gain);
    }
  });
  it.each([
    [100000, 25000],
    [125000, 12500],
    [150000, 0],
  ])("offsets passive income and phases out rental allowance at %i", (pay, allowance) => {
    const rental = {
      address: "River House",
      propertyType: "1" as const,
      rentsReceivedCents: d(12000),
      otherExpensesCents: d(42000),
      priorSuspendedLossCents: d(5000),
      activeRentalParticipation: true,
    };
    const facts = { w2s: wages(pay), k1s: [{ entityName: "Storage", passiveIncomeCents: d(5000) }] };
    const { input, result, f } = run({ ...facts, scheduleEProperties: [rental] });
    expect(f.form8582).toMatchObject({ magiCents: d(pay), specialAllowanceCents: d(allowance) });
    expect(f.passiveLossAllowedCents).toBe(d(5000 + allowance));
    const suspended = d(30000 - allowance);
    expect(f.passiveLossDisallowedCents).toBe(suspended);
    expect(f.scheduleEOrdinaryIncomeCents).toBe(0 - d(allowance));
    expect(f.agiCents).toBe(d(pay - allowance));
    const seed = rollForward(result, input).scheduleEProperties![0]!;
    expect(seed.priorSuspendedLossCents).toBe(suspended);
    if (base.taxYear !== 2025) {
      const next = run({
        taxYear: base.taxYear === 2023 ? 2024 : 2025,
        w2s: wages(150000),
        scheduleEProperties: [{ ...seed, disposedInFull: true }],
      }).f;
      expect(next.agiCents).toBe(d(150000) - suspended);
      expect(next.passiveLossDisallowedCents).toBe(0);
    }
    const sale = run({ ...facts, scheduleEProperties: [{ ...rental, disposedInFull: true }] }).f;
    expect(sale.passiveLossDisallowedCents).toBe(0);
    expect(sale.agiCents).toBe(d(pay - 30000));
    expect(f.taxableIncomeCents - sale.taxableIncomeCents).toBe(suspended);
  });
  it.each(["sep_ira", "solo_401k"] as const)("carries depreciation through SE and %s limits", (planType) => {
    const employee = planType === "solo_401k" ? d(10000) : 0;
    const { input, result, f, s1 } = run({
      scheduleCNetProfitCents: d(112000),
      form4562: {
        assets: [
          {
            activity: "scheduleC",
            costBasisCents: d(20000),
            placedInServiceDate: `${String(base.taxYear)}-06-15`,
            recoveryPeriodYears: 5,
            section179ElectedCents: d(10000),
            bonusEligible: false,
          },
        ],
      },
      seRetirement: { planType, employeeDeferralCents: employee, employerContributionCents: d(30000) },
      seHealthInsurance: { premiumsPaidCents: d(6000) },
    });
    const whole = base.roundingMode === "wholeDollar";
    const half = whole ? 706500 : 706478;
    const employer = whole ? 1858700 : 1858704;
    expect(f.form4562).toMatchObject({
      section179AllowedCents: d(10000),
      macrsDepreciationCents: d(2000),
      scheduleCDepreciationCents: d(12000),
    });
    expect(f.scheduleCNetProfitCents).toBe(d(100000));
    expect(f.seNetEarningsCents).toBe(d(92350));
    expect(f.seTaxCents).toBe(whole ? 1412900 : 1412955);
    expect(f.deductibleHalfSeTaxCents).toBe(half);
    expect(f.individualBreaks?.seRetirement).toMatchObject({
      allowedEmployerContributionCents: employer,
      deductionCents: employer + employee,
    });
    expect(f.individualBreaks?.seHealthInsurance?.deductionCents).toBe(d(6000));
    expect(f.adjustmentsCents).toBe(half + employer + employee + d(6000));
    expect(f.agiCents).toBe(d(100000) - f.adjustmentsCents);
    expect(s1).toMatchObject({
      [S1.line3BusinessIncome]: fmt(d(100000)),
      [S1.line15HalfSeTax]: fmt(half),
      [S1.line16SeRetirement]: fmt(employer + employee),
      [S1.line17SeHealthInsurance]: fmt(d(6000)),
      [S1.line26Adjustments]: fmt(f.adjustmentsCents),
    });
    const s2 = mapSchedule2Fields(input, result).text;
    expect(s2[S2.line4SelfEmploymentTax]).toBe(fmt(f.seTaxCents));
    expect(s2[S2.line21TotalOtherTaxes]).toBe(fmt(f.seTaxCents));
    expect(f.totalTaxCents).toBe(f.incomeTaxCents + f.seTaxCents);
  });
  it("excludes the SSTB, tests both wage limits and nets NY PTET against VA credit", () => {
    const trade = (amount: number, w: number, u: number, isSstb: boolean) => ({
      entityName: `Trade ${amount}`,
      entityType: "S" as const,
      nonpassiveIncomeCents: d(amount),
      qbiW2WagesCents: d(w),
      qbiUbiaCents: d(u),
      qbi: { trade: true, qbiCents: d(amount), ptpCents: 0, isSstb, materialParticipation: true },
    });
    const { result, f } = run({
      state: "VA",
      k1s: [
        {
          ...trade(300000, 40000, 800000, false),
          ptetElections: [{ state: "NY", entityPtetPaidCents: d(6000), ownerCreditCents: d(6000) }],
        },
        trade(200000, 50000, 0, false),
        trade(100000, 100000, 0, true),
      ],
      partYearStates: [
        { state: "VA", residency: "full_year", otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: d(100000) }] },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: d(100000) },
      ],
    });
    expect(f.qbiAboveThreshold).toBe(true);
    expect(f.qbiTrades?.map((t) => t.componentCents)).toEqual([d(30000), d(25000), 0]);
    expect(f.qbiDeductionCents).toBe(d(55000));
    const va = result.stateReturns!.find((s) => s.code === "VA")!;
    const ny = result.stateReturns!.find((s) => s.code === "NY")!;
    expect(ny.ptetCreditRefundableCents).toBe(d(6000));
    expect(va.outOfStatePtetAddbackCents).toBe(d(6000));
    expect(va.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(va.otherStateTaxCreditCents).toBeLessThanOrEqual(ny.totalTaxCents);
  });
  it("binds the taxable-income cap after removing long-term gain", () => {
    const { f } = run({
      scheduleK1s: [
        {
          ...shop,
          ordinaryBusinessCents: d(600000),
          netLongTermCapitalGainCents: d(100000),
          qbiIncomeCents: d(600000),
          qbiW2WagesCents: d(300000),
        },
      ],
    });
    expect(f.scheduleD.netLongTermGainLossCents).toBe(d(100000));
    expect(f.agiCents).toBe(d(700000));
    expect(f.qbiDeductionCents).toBeLessThan(d(120000));
    expect(5 * f.qbiDeductionCents).toBe(f.agiCents - f.deductionCents - d(100000));
  });
});
