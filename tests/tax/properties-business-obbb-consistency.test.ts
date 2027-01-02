import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapSchedule1AFields } from "../../src/export/federal/f1040s1a-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const BASE = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  roundingMode: "wholeDollar" as const,
  state: "none" as const,
  federalDependentCredits: { dependents: [] },
  fedEstimatedPaymentsCents: 3_000_000,
};

const W2_REGULAR = {
  id: "w-reg",
  owner: "primary" as const,
  employer: "Day Job",
  box1WagesCents: 4_000_000,
  box2FedWithheldCents: 1_000_000,
  box3SsWagesCents: 4_000_000,
  socialSecurityTaxWithheldCents: 248_000,
  box5MedicareWagesCents: 4_000_000,
  box6MedicareWithheldCents: 58_000,
};

describe("Group 4: statutory employee, passive/at-risk business losses, trader SE tax, phone line, and OBBB overtime", () => {
  it("charges $0 SE tax on statutoryEmployee Schedule C, excludes covered statutory W-2 Box 1 from Line 1a and state wages, and blocks uncovered statutory W-2", () => {
    const statW2 = {
      id: "w-stat",
      owner: "primary" as const,
      employer: "Sales Corp",
      state: "PA",
      box1WagesCents: 10_000_000,
      box2FedWithheldCents: 1_500_000,
      box3SsWagesCents: 10_000_000,
      socialSecurityTaxWithheldCents: 620_000,
      box5MedicareWagesCents: 10_000_000,
      box6MedicareWithheldCents: 145_000,
      box16StateWagesCents: 10_000_000,
      box17StateWithheldCents: 307_000,
      box13: { statutoryEmployee: true },
    };
    const pairedInput = {
      ...BASE,
      state: "PA" as const,
      w2s: [statW2],
      scheduleCBusinesses: [
        {
          id: "stat-1",
          owner: "primary" as const,
          businessName: "Regional Sales",
          statutoryEmployee: true,
          grossReceiptsCents: 10_000_000,
          officeExpenseCents: 2_000_000,
        },
      ],
    };
    const res = calculateReturn(pairedInput);
    expect(res.federal.wagesCents).toBe(0);
    expect(res.federal.scheduleCNetProfitCents).toBe(8_000_000);
    expect(res.federal.seTaxCents).toBe(0);
    expect(res.federal.deductibleHalfSeTaxCents).toBe(0);
    expect(res.federal.totalWithheldCents).toBe(1_500_000);
    expect(res.state.taxableIncomeCents).toBe(8_000_000);
    expect(res.state.withholdingCents).toBe(307_000);
    expect(res.warnings.map((w) => w.code)).not.toContain("STATUTORY_EMPLOYEE_SCHEDULE_C_REQUIRED");
    expect(filingReadiness(pairedInput, res).status).toBe("ready");

    const f1040 = mapForm1040Fields(pairedInput, res);
    expect(f1040.text[FORM_1040_FIELDS.line1aWages]).toBe("0");

    const uncovered = { ...BASE, w2s: [statW2] };
    const uncRes = calculateReturn(uncovered);
    expect(uncRes.warnings.map((w) => w.code)).toContain("STATUTORY_EMPLOYEE_SCHEDULE_C_REQUIRED");
    expect(filingReadiness(uncovered, uncRes).status).toBe("draft");
  });

  it("blocks Schedule C or Schedule F net loss when materialParticipation or allInvestmentAtRisk is false, while leaving profits unaffected", () => {
    const schCLossPassive = {
      ...BASE,
      w2s: [W2_REGULAR],
      scheduleCBusinesses: [
        { id: "c1", owner: "primary" as const, grossReceiptsCents: 1_000_000, officeExpenseCents: 3_000_000, materialParticipation: false },
      ],
    };
    const schCLossPassiveRes = calculateReturn(schCLossPassive);
    expect(schCLossPassiveRes.warnings.find((w) => w.code === "BUSINESS_LOSS_LIMITATION_REQUIRED")?.target).toEqual({
      section: "review-section-business-rentals",
    });
    expect(filingReadiness(schCLossPassive, schCLossPassiveRes).status).toBe("draft");

    const schCLossNotAtRisk = {
      ...BASE,
      w2s: [W2_REGULAR],
      scheduleCBusinesses: [
        { id: "c2", owner: "primary" as const, grossReceiptsCents: 1_000_000, officeExpenseCents: 3_000_000, allInvestmentAtRisk: false },
      ],
    };
    expect(calculateReturn(schCLossNotAtRisk).warnings.map((w) => w.code)).toContain("BUSINESS_LOSS_LIMITATION_REQUIRED");

    const schCProfitPassive = {
      ...BASE,
      w2s: [W2_REGULAR],
      scheduleCBusinesses: [
        {
          id: "c3",
          owner: "primary" as const,
          grossReceiptsCents: 5_000_000,
          officeExpenseCents: 1_000_000,
          materialParticipation: false,
          allInvestmentAtRisk: false,
        },
      ],
    };
    const profitRes = calculateReturn(schCProfitPassive);
    expect(profitRes.warnings.map((w) => w.code)).not.toContain("BUSINESS_LOSS_LIMITATION_REQUIRED");
    expect(filingReadiness(schCProfitPassive, profitRes).status).toBe("ready");

    const schFLoss = {
      ...BASE,
      w2s: [W2_REGULAR],
      scheduleF: {
        raisedProductsSalesCents: 1_000_000,
        otherFarmExpensesCents: 4_000_000,
        materialParticipation: false,
        allInvestmentAtRisk: true,
      },
    };
    const schFLossRes = calculateReturn(schFLoss);
    expect(schFLossRes.warnings.find((w) => w.code === "BUSINESS_LOSS_LIMITATION_REQUIRED")?.target).toEqual({
      section: "review-section-json-fields",
    });
    expect(filingReadiness(schFLoss, schFLossRes).status).toBe("draft");

    const schFProfit = {
      ...BASE,
      w2s: [W2_REGULAR],
      scheduleF: {
        raisedProductsSalesCents: 4_000_000,
        otherFarmExpensesCents: 1_000_000,
        materialParticipation: false,
        allInvestmentAtRisk: false,
      },
    };
    expect(calculateReturn(schFProfit).warnings.map((w) => w.code)).not.toContain("BUSINESS_LOSS_LIMITATION_REQUIRED");
  });

  it("excludes isTraderBusiness from net earnings from self-employment in both directions", () => {
    runProperty({
      name: "trader business excluded from SE tax both positive and negative",
      runs: 16,
      baseSeed: 0x0c0c_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        consultingCents: rng.int(30_000, 120_000) * 100,
        traderDeltaCents: (rng.bool() ? rng.int(5_000, 30_000) : -rng.int(5_000, 25_000)) * 100,
      }),
      check: ({ taxYear, consultingCents, traderDeltaCents }) => {
        const consulting = { id: "reg", owner: "primary" as const, businessName: "Consulting", grossReceiptsCents: consultingCents };
        const trader = {
          id: "tr",
          owner: "primary" as const,
          businessName: "Securities Trading",
          isTraderBusiness: true,
          grossReceiptsCents: Math.max(traderDeltaCents, 0),
          officeExpenseCents: traderDeltaCents < 0 ? -traderDeltaCents : 0,
        };
        const ctrl = calculateReturn({ ...BASE, taxYear, w2s: [W2_REGULAR], scheduleCBusinesses: [consulting] });
        const withTrader = calculateReturn({ ...BASE, taxYear, w2s: [W2_REGULAR], scheduleCBusinesses: [consulting, trader] });
        expect(withTrader.federal.seNetEarningsCents).toBe(ctrl.federal.seNetEarningsCents);
        expect(withTrader.federal.seTaxCents).toBe(ctrl.federal.seTaxCents);
        expect(withTrader.federal.scheduleCNetProfitCents).toBe(consultingCents + traderDeltaCents);
      },
    });
  });

  it("keeps phoneInternet deduction when isSecondDedicatedLine is false and asks for confirmation", () => {
    const phoneFirst = {
      ...BASE,
      w2s: [W2_REGULAR],
      scheduleCBusinesses: [
        {
          id: "b1",
          owner: "primary" as const,
          grossReceiptsCents: 10_000_000,
          phoneInternet: { phoneAnnualCents: 120_000, phoneBusinessUsePercent: 50, isSecondDedicatedLine: false },
        },
      ],
    };
    const res = calculateReturn(phoneFirst);
    expect(res.federal.scheduleCNetProfitCents).toBe(9_940_000);
    expect(res.warnings.map((w) => w.code)).toContain("SCHEDULE_C_PHONE_FIRST_LINE_REVIEW");
    const rd = filingReadiness(phoneFirst, res);
    expect(rd.status).toBe("draft");
    expect(rd.reasons.find((r) => r.code === "SCHEDULE_C_PHONE_FIRST_LINE_REVIEW")?.confirmable).toBe(true);
    expect(filingReadiness({ ...phoneFirst, reviewedWarnings: ["SCHEDULE_C_PHONE_FIRST_LINE_REVIEW"] }, res).status).toBe("ready");

    const secondLine = {
      ...BASE,
      w2s: [W2_REGULAR],
      scheduleCBusinesses: [
        {
          id: "b1",
          owner: "primary" as const,
          grossReceiptsCents: 10_000_000,
          phoneInternet: { phoneAnnualCents: 120_000, phoneBusinessUsePercent: 50, isSecondDedicatedLine: true },
        },
      ],
    };
    const res2 = calculateReturn(secondLine);
    expect(res2.warnings.map((w) => w.code)).not.toContain("SCHEDULE_C_PHONE_FIRST_LINE_REVIEW");
    expect(filingReadiness(secondLine, res2).status).toBe("ready");
  });

  it("uses per-spouse OBBB overtime sum when total is 0, blocks total-vs-split disagreement, and blocks unclaimed W-2 qualifiedOvertimeCents without auto-deducting", () => {
    const splitOnly = {
      ...BASE,
      filingStatus: "mfj" as const,
      w2s: [W2_REGULAR],
      obbbDeductions: { primaryQualifiedOvertimeCents: 600_000, spouseQualifiedOvertimeCents: 400_000 },
    };
    const totalOnly = { ...BASE, filingStatus: "mfj" as const, w2s: [W2_REGULAR], obbbDeductions: { qualifiedOvertimeCents: 1_000_000 } };
    const splitRes = calculateReturn(splitOnly);
    const totalRes = calculateReturn(totalOnly);
    expect(splitRes.federal.obbbDeductions?.overtimeDeductionCents).toBe(1_000_000);
    expect(splitRes.federal.totalTaxCents).toBe(totalRes.federal.totalTaxCents);
    expect(splitRes.warnings).toEqual([]);
    expect(filingReadiness(splitOnly, splitRes).status).toBe("ready");
    expect(mapSchedule1AFields(TaxReturnInputSchema.parse(splitOnly), splitRes).text).toEqual(
      mapSchedule1AFields(TaxReturnInputSchema.parse(totalOnly), totalRes).text,
    );

    const disagree = {
      ...splitOnly,
      obbbDeductions: { qualifiedOvertimeCents: 900_000, primaryQualifiedOvertimeCents: 600_000, spouseQualifiedOvertimeCents: 400_000 },
    };
    const disagreeRes = calculateReturn(disagree);
    expect(disagreeRes.warnings.map((w) => w.code)).toContain("OBBB_OVERTIME_CONFLICT");
    expect(filingReadiness(disagree, disagreeRes).status).toBe("draft");

    const w2OnlyOt = { ...BASE, w2s: [{ ...W2_REGULAR, qualifiedOvertimeCents: 800_000 }] };
    const w2Res = calculateReturn(w2OnlyOt);
    expect(w2Res.federal.obbbDeductionsCents).toBe(0);
    expect(w2Res.warnings.map((w) => w.code)).toContain("OBBB_OVERTIME_CONFLICT");
    expect(filingReadiness(w2OnlyOt, w2Res).status).toBe("draft");

    const gaQssBase = {
      ...BASE,
      taxYear: 2026 as const,
      filingStatus: "mfj" as const,
      qualifyingSurvivingSpouse: true,
      state: "GA" as const,
      w2s: [{ ...W2_REGULAR, state: "GA" as const, box16StateWagesCents: 10_000_000, box17StateWithheldCents: 500_000 }],
    };
    const gaQssWithSpouseOt = { ...gaQssBase, obbbDeductions: { spouseQualifiedOvertimeCents: 500_000 } };
    expect(calculateReturn(gaQssWithSpouseOt).state.taxableIncomeCents).toBe(calculateReturn(gaQssBase).state.taxableIncomeCents);
  });
});
