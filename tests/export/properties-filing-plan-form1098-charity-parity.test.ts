import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { buildFilingPlanSections } from "../../src/export/filing-plan/filing-plan-sections.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const FILING_STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const OBBB_YEARS = [2025, 2026] as const;

interface Form1098Spec {
  id: string;
  lender: string;
  box1MortgageInterestCents: number;
  box2OutstandingPrincipalCents?: number;
  box6PointsPaidCents: number;
  box10PropertyTaxesCents: number;
}

function makeForm1098List(rng: SeededRng, count: number): Form1098Spec[] {
  const list: Form1098Spec[] = [];
  for (let i = 0; i < count; i += 1) {
    const hasBox1 = rng.bool(0.75);
    const hasBox6 = rng.bool(0.5);
    const hasBox10 = rng.bool(0.75);
    const hasBox2 = rng.bool(0.5);
    list.push({
      id: `f1098-${i + 1}`,
      lender: `Lender ${i + 1}`,
      box1MortgageInterestCents: hasBox1 ? rng.cents(100, 20_000) : 0,
      ...(hasBox2 ? { box2OutstandingPrincipalCents: rng.cents(50_000, 450_000) } : {}),
      box6PointsPaidCents: hasBox6 ? rng.cents(100, 3_500) : 0,
      box10PropertyTaxesCents: hasBox10 ? rng.cents(100, 10_000) : 0,
    });
  }
  return list;
}

function findItemCents(items: readonly { label: string; amountCents?: number }[] | undefined, label: string): number | undefined {
  return items?.find((item) => item.label === label)?.amountCents;
}

describe("Filing Plan Form 1098 and non-itemizer charity parity properties", () => {
  it("property: form1098s-only returns populate schedule_a with summed mortgage interest, points, and property taxes", () => {
    runProperty({
      name: "filing-plan-form1098-only-schedule-a",
      baseSeed: 20260901,
      runs: 80,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const form1098s = makeForm1098List(rng, rng.int(1, 3));
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          w2s: [
            {
              id: "w2-1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: rng.cents(60_000, 220_000),
              box2FedWithheldCents: rng.cents(6_000, 30_000),
            },
          ],
          form1098s,
        };
        return { draft, form1098s };
      },
      check: ({ draft, form1098s }) => {
        const result = calculateReturn(draft);
        const plan = buildFilingPlan(draft, result);
        const sections = buildFilingPlanSections(draft, result);
        const planSchA = plan.sections.find((section) => section.id === "schedule_a");
        const directSchA = sections.find((section) => section.id === "schedule_a");

        expect(planSchA).toEqual(directSchA);

        const expectedMortgageCents = form1098s.reduce((sum, item) => sum + item.box1MortgageInterestCents + item.box6PointsPaidCents, 0);
        const expectedPropertyTaxCents = form1098s.reduce((sum, item) => sum + item.box10PropertyTaxesCents, 0);
        const expectPresent = expectedMortgageCents > 0 || expectedPropertyTaxCents > 0;

        expect(planSchA?.present).toBe(expectPresent);
        expect(findItemCents(planSchA?.items, "Schedule A mortgage interest (Form 1098)")).toBe(
          expectedMortgageCents > 0 ? expectedMortgageCents : undefined,
        );
        expect(findItemCents(planSchA?.items, "Schedule A real estate taxes")).toBe(
          expectedPropertyTaxCents > 0 ? expectedPropertyTaxCents : undefined,
        );
      },
    });
  });

  it("property: explicit scheduleA fields and itemizedDeductionsCents lump sums take precedence over form1098s without double-counting", () => {
    runProperty({
      name: "filing-plan-form1098-precedence",
      baseSeed: 20260902,
      runs: 80,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const form1098s = makeForm1098List(rng, rng.int(1, 2));
        const useLumpSum = rng.bool(0.4);
        const lumpSumCents = useLumpSum ? rng.cents(18_000, 45_000) : 0;
        const explicitMortgage = !useLumpSum && rng.bool(0.55) ? rng.cents(1_000, 25_000) : 0;
        const explicitPropertyTax = !useLumpSum && rng.bool(0.55) ? rng.cents(1_000, 12_000) : 0;
        const explicitCharity = !useLumpSum && rng.bool(0.5) ? rng.cents(500, 5_000) : 0;
        return { taxYear, filingStatus, form1098s, useLumpSum, lumpSumCents, explicitMortgage, explicitPropertyTax, explicitCharity };
      },
      check: ({ taxYear, filingStatus, form1098s, useLumpSum, lumpSumCents, explicitMortgage, explicitPropertyTax, explicitCharity }) => {
        const foldedMortgage = form1098s.reduce((sum, item) => sum + item.box1MortgageInterestCents + item.box6PointsPaidCents, 0);
        const foldedPropertyTax = form1098s.reduce((sum, item) => sum + item.box10PropertyTaxesCents, 0);

        if (useLumpSum) {
          const draft: TaxReturnInputDraft = {
            taxYear,
            filingStatus,
            w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: 15_000_000, box2FedWithheldCents: 2_000_000 }],
            itemizedDeductionsCents: lumpSumCents,
            form1098s,
          };
          const result = calculateReturn(draft);
          const plan = buildFilingPlan(draft, result);
          const schA = plan.sections.find((section) => section.id === "schedule_a");

          expect(schA?.present).toBe(true);
          expect(findItemCents(schA?.items, "Itemized deductions (total entered)")).toBe(lumpSumCents);
          expect(findItemCents(schA?.items, "Schedule A mortgage interest (Form 1098)")).toBeUndefined();
          expect(findItemCents(schA?.items, "Schedule A real estate taxes")).toBeUndefined();
          return;
        }

        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Employer", box1WagesCents: 15_000_000, box2FedWithheldCents: 2_000_000 }],
          scheduleA: {
            mortgageInterestCents: explicitMortgage,
            realEstateTaxesCents: explicitPropertyTax,
            charitableCashCents: explicitCharity,
          },
          form1098s,
        };
        const result = calculateReturn(draft);
        const plan = buildFilingPlan(draft, result);
        const schA = plan.sections.find((section) => section.id === "schedule_a");

        const expectedMortgage = explicitMortgage > 0 ? explicitMortgage : foldedMortgage;
        const expectedPropertyTax = explicitPropertyTax > 0 ? explicitPropertyTax : foldedPropertyTax;
        const expectPresent = expectedMortgage > 0 || expectedPropertyTax > 0 || explicitCharity > 0;

        expect(schA?.present).toBe(expectPresent);
        expect(findItemCents(schA?.items, "Schedule A mortgage interest (Form 1098)")).toBe(
          expectedMortgage > 0 ? expectedMortgage : undefined,
        );
        expect(findItemCents(schA?.items, "Schedule A real estate taxes")).toBe(expectedPropertyTax > 0 ? expectedPropertyTax : undefined);
        expect(findItemCents(schA?.items, "Schedule A charitable cash contributions")).toBe(
          explicitCharity > 0 ? explicitCharity : undefined,
        );
      },
    });
  });

  it("property: TY2025 vs TY2026 deductions separate Form 1040 Line 12f charity from Schedule 1-A and never duplicate QBI", () => {
    runProperty({
      name: "filing-plan-obbb-charity-and-schedule-1a-split",
      baseSeed: 20260903,
      runs: 100,
      generate: (rng) => {
        const taxYear = rng.pick(OBBB_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const hasCharity = rng.bool(0.75);
        const hasScheduleOneAInput = rng.bool(0.7);
        const hasQbi = rng.bool(0.5);
        const charitableCashCents = hasCharity ? rng.cents(100, 3_000) : 0;
        const qualifiedTipsCents = hasScheduleOneAInput && rng.bool(0.6) ? rng.cents(200, 8_000) : 0;
        const qualifiedAutoLoanInterestCents = hasScheduleOneAInput && rng.bool(0.6) ? rng.cents(200, 6_000) : 0;
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          w2s: [
            {
              id: "w2-1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: rng.cents(45_000, 110_000),
              box2FedWithheldCents: rng.cents(4_000, 15_000),
            },
          ],
          ...(hasQbi
            ? {
                form1099Divs: [
                  {
                    id: "div-reit",
                    owner: "primary",
                    payer: "REIT Fund",
                    box1aOrdinaryDividendsCents: rng.cents(1_000, 6_000),
                    section199aDividendsCents: rng.cents(500, 3_000),
                  },
                ],
              }
            : {}),
          obbbDeductions: { qualifiedTipsCents, qualifiedAutoLoanInterestCents, nonItemizerCharitableCashCents: charitableCashCents },
        };
        return { draft, taxYear };
      },
      check: ({ draft, taxYear }) => {
        const result = calculateReturn(draft);
        const sheet = buildFilingTransferSheet(result);
        const plan = buildFilingPlan(draft, result);
        const sections = buildFilingPlanSections(draft, result);
        const deductions = plan.sections.find((section) => section.id === "deductions");
        const directDeductions = sections.find((section) => section.id === "deductions");
        const selfEmployment = plan.sections.find((section) => section.id === "self_employment");

        expect(deductions).toEqual(directDeductions);

        const sheetCharity = sheet.find((row) => row.form === "Form 1040" && row.line === "12f")?.amountCents ?? 0;
        const sheetScheduleOneA = sheet.find((row) => row.form === "Form 1040" && row.line.includes("(Sch 1-A)"))?.amountCents ?? 0;

        const planCharity = findItemCents(deductions?.items, "Non-itemizer charitable deduction (Form 1040 Line 12f)");
        const planTips = findItemCents(deductions?.items, "Schedule 1-A Part II qualified tips deduction");
        const planOvertime = findItemCents(deductions?.items, "Schedule 1-A Part III qualified overtime deduction");
        const planAuto = findItemCents(deductions?.items, "Schedule 1-A Part IV qualified auto loan interest deduction");
        const planSenior = findItemCents(deductions?.items, "Schedule 1-A Part V senior deduction (age 65+)");
        const planLumpSum = findItemCents(deductions?.items, "Schedule 1-A additional deductions");
        const o = result.federal.obbbDeductions;

        expect(planLumpSum).toBeUndefined();
        expect(planTips).toBe((o?.tipsDeductionCents ?? 0) > 0 ? o?.tipsDeductionCents : undefined);
        expect(planOvertime).toBe((o?.overtimeDeductionCents ?? 0) > 0 ? o?.overtimeDeductionCents : undefined);
        expect(planAuto).toBe((o?.autoLoanInterestDeductionCents ?? 0) > 0 ? o?.autoLoanInterestDeductionCents : undefined);
        expect(planSenior).toBe((o?.seniorDeductionCents ?? 0) > 0 ? o?.seniorDeductionCents : undefined);

        const planScheduleOneASum = (planTips ?? 0) + (planOvertime ?? 0) + (planAuto ?? 0) + (planSenior ?? 0);

        if (taxYear === 2025) {
          expect(planCharity).toBeUndefined();
          expect(sheetCharity).toBe(0);
          expect(planScheduleOneASum).toBe(sheetScheduleOneA);
        } else {
          expect(planCharity).toBe(sheetCharity > 0 ? sheetCharity : undefined);
          expect(planScheduleOneASum).toBe(sheetScheduleOneA);
        }

        const totalDisplayedObbb = (planCharity ?? 0) + planScheduleOneASum;
        expect(totalDisplayedObbb).toBe(result.federal.obbbDeductionsCents);
        expect(plan.expectedTotals.federal.obbbDeductionsCents ?? 0).toBe(result.federal.obbbDeductionsCents);

        const qbiInDeductions = (deductions?.items ?? []).filter((item) => item.label.toLowerCase().includes("qbi"));
        expect(qbiInDeductions).toEqual([]);
        const qbiInSe = findItemCents(selfEmployment?.items, "QBI deduction (Form 8995)");
        expect(qbiInSe).toBe(result.federal.qbiDeductionCents > 0 ? result.federal.qbiDeductionCents : undefined);
      },
    });
  });
});
