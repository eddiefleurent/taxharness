import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildReturnProvenance, form1040LineLabels } from "../../src/tax/index.js";
import { form1040Candidates } from "../../src/ui/amend/AmendReport.js";
import { SummaryCards } from "../../src/ui/review/SummaryCards.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;
const SCHEDULE_3A = "SCHEDULE_3A_PUBLIC_BENEFIT_ELIGIBILITY";

function deductionsReturn(taxYear: 2025 | 2026, tips: number, charity: number, receipts: number): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w2", owner: "primary", employer: "Diner", box1WagesCents: dollars(40_000), box2FedWithheldCents: dollars(3_000) }],
    obbbDeductions: { qualifiedTipsCents: tips, nonItemizerCharitableCashCents: charity },
    scheduleCBusinesses: receipts > 0 ? [{ id: "biz", businessName: "Catering", grossReceiptsCents: receipts }] : [],
  };
}

function familyReturn(taxYear: 2025 | 2026, wages: number): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "hoh",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true, age: 6 }] },
    earnedIncomeCredit: { qualifyingChildrenCount: 1 },
    w2s: [{ id: "w2", owner: "primary", employer: "Clinic", box1WagesCents: wages, box2FedWithheldCents: 0 }],
  };
}

const sheetLine = (input: TaxReturnInputDraft, line: string) =>
  buildFilingTransferSheet(calculateReturn(input)).find((row) => row.form === "Form 1040" && row.line === line);

describe("2025 vs 2026 Form 1040 deduction line labels", () => {
  it("moves Schedule 1-A to line 13a and QBI to line 13b in 2026 and adds line 12f for non-itemizer charity", () => {
    expect(form1040LineLabels(2026)).toMatchObject({ nonItemizerCharitable: "12f", scheduleOneA: "13a", qbi: "13b" });
    expect(form1040LineLabels(2025)).toMatchObject({ nonItemizerCharitable: null, scheduleOneA: "13b", qbi: "13a" });
    expect(form1040LineLabels(2024)).toMatchObject({ nonItemizerCharitable: null, qbi: "13" });
    expect(form1040Candidates("4a", 2026)).toEqual(["13b", "13"]);
    expect(form1040Candidates("4b", 2026)).toEqual(["13a"]);
    expect(form1040Candidates("4a", 2025)).toEqual(["13a", "13"]);
    expect(form1040Candidates("4b", 2025)).toEqual(["13b"]);
  });

  it("labels the transfer sheet, provenance and summary cards with the year's line numbers", () => {
    const tips = dollars(4_000);
    const charity = dollars(800);
    const input2026 = deductionsReturn(2026, tips, charity, dollars(30_000));
    const result2026 = calculateReturn(input2026);
    const qbi = result2026.federal.qbiDeductionCents;
    expect(qbi).toBeGreaterThan(0);
    expect(sheetLine(input2026, "12f")?.amountCents).toBe(charity);
    expect(sheetLine(input2026, "13a (Sch 1-A)")?.amountCents).toBe(tips);
    expect(sheetLine(input2026, "13b")?.amountCents).toBe(qbi);
    const order = buildFilingTransferSheet(result2026).map((row) => row.line);
    expect(order.indexOf("12f")).toBeLessThan(order.indexOf("13a (Sch 1-A)"));
    expect(order.indexOf("13a (Sch 1-A)")).toBeLessThan(order.indexOf("13b"));
    const provenance = buildReturnProvenance(TaxReturnInputSchema.parse(input2026), result2026).federal.filter(
      (line) => line.form === "Form 1040",
    );
    expect(provenance.find((line) => line.line === "12f")?.label).toBe("Charitable contributions deduction for non-itemizers");
    expect(provenance.find((line) => line.line === "13a")?.label).toBe("Additional deductions (Schedule 1-A)");
    expect(provenance.find((line) => line.line === "13b")?.label).toMatch(/^Qualified business income deduction/);
    const cards = renderToStaticMarkup(createElement(SummaryCards, { result: result2026 }));
    for (const text of ["Form 1040 line 12f", "Form 1040 line 13a", "Form 1040 line 13b"]) expect(cards).toContain(text);

    const input2025 = deductionsReturn(2025, tips, 0, dollars(30_000));
    const result2025 = calculateReturn(input2025);
    expect(sheetLine(input2025, "13b (Sch 1-A)")?.amountCents).toBe(tips);
    expect(sheetLine(input2025, "13a")?.amountCents).toBe(result2025.federal.qbiDeductionCents);
    expect(sheetLine(input2025, "12f")).toBeUndefined();
    const provenance2025 = buildReturnProvenance(TaxReturnInputSchema.parse(input2025), result2025).federal.filter(
      (line) => line.form === "Form 1040",
    );
    expect(provenance2025.find((line) => line.line === "13b")?.label).toBe("Additional deductions (Schedule 1-A)");
    expect(provenance2025.find((line) => line.line === "13a")?.label).toMatch(/^Qualified business income deduction/);
  });

  it("Property: 2026 lines 12f, 13a and 13b add up to the OBBB and QBI deductions and taxable income subtracts them", () => {
    runProperty({
      name: "2026 deduction lines reconcile",
      runs: 25,
      baseSeed: 0x2026_1213,
      generate: (rng) => ({
        tips: rng.int(0, dollars(20_000)),
        charity: rng.int(0, dollars(2_500)),
        receipts: rng.bool(0.5) ? rng.int(0, dollars(80_000)) : 0,
      }),
      check: ({ tips, charity, receipts }) => {
        const result = calculateReturn(deductionsReturn(2026, tips, charity, receipts));
        const federal = result.federal;
        const sheet = buildFilingTransferSheet(result);
        const amount = (line: string) => sheet.find((row) => row.form === "Form 1040" && row.line === line)?.amountCents ?? 0;
        expect(amount("12f") + amount("13a (Sch 1-A)")).toBe(federal.obbbDeductionsCents);
        expect(amount("13b")).toBe(federal.qbiDeductionCents);
        const oracle = federal.agiCents - federal.deductionCents - amount("12f") - amount("13a (Sch 1-A)") - amount("13b");
        expect(federal.taxableIncomeCents).toBe(Math.max(0, oracle));
      },
    });
  });
});

describe("2026 Schedule 3-A advisory", () => {
  it("warns on 2026 returns with refundable EIC or ACTC, never in invariants, and stays silent for 2025 and higher incomes", () => {
    const low2026 = calculateReturn(familyReturn(2026, dollars(24_000)));
    expect(low2026.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
    const warning = low2026.warnings.find((item) => item.code === SCHEDULE_3A);
    expect(warning?.message).toContain("line 27a (earned income credit)");
    expect(warning?.message).toContain("Schedule 3-A");
    expect(low2026.invariants).toEqual([]);
    expect(calculateReturn(familyReturn(2025, dollars(24_000))).warnings.some((item) => item.code === SCHEDULE_3A)).toBe(false);
    const high2026 = calculateReturn(familyReturn(2026, dollars(400_000)));
    expect(high2026.federal.earnedIncomeCreditCents + high2026.federal.additionalChildTaxCreditCents).toBe(0);
    expect(high2026.warnings.some((item) => item.code === SCHEDULE_3A)).toBe(false);
  });

  it("Property: the advisory appears exactly when a 2026 return has refundable credits on lines 27a through 30", () => {
    runProperty({
      name: "Schedule 3-A advisory trigger",
      runs: 25,
      baseSeed: 0x3a_2026,
      generate: (rng) => ({ wages: rng.int(dollars(1_000), dollars(250_000)), year: rng.pick([2025, 2026] as const) }),
      check: ({ wages, year }) => {
        const result = calculateReturn(familyReturn(year, wages));
        const federal = result.federal;
        const refundable =
          federal.earnedIncomeCreditCents +
          federal.additionalChildTaxCreditCents +
          federal.educationRefundableCreditCents +
          (federal.individualBreaks?.adoptionCredit?.refundableCreditCents ?? 0);
        expect(result.warnings.some((item) => item.code === SCHEDULE_3A)).toBe(year === 2026 && refundable > 0);
        expect(result.invariants.some((item) => item.code === SCHEDULE_3A)).toBe(false);
      },
    });
  });
});
