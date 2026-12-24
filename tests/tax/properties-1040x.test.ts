import * as fc from "fast-check";
import { expect, it } from "vitest";
import { TAX_YEARS, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment, hasSchedule1ADeductions } from "../../src/tax/index.js";

function single(n: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "NC",
    form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: n }],
  });
}
const details = {
  original: single(100000),
  previouslyAdjusted: false,
  paidCents: 0,
  overpaymentCents: 0,
  reason: "income",
  confirmed: true,
};
it("uses the latest adjusted amounts and refuses a missing adjustment baseline", () => {
  const corrected = single(115000);
  const adjustment = { ...details, previouslyAdjusted: true };
  expect(() => calculateAmendment(corrected, adjustment, calculateReturn)).toThrow("adjusted");
  const result = calculateAmendment(corrected, { ...adjustment, adjusted: single(110000) }, calculateReturn);
  expect(result.rows[0]).toEqual({ line: "1", originalCents: 110000, changeCents: 5000, correctedCents: 115000 });
  expect(result.explanation).toContain("previously adjusted");
  expect(result.states[0]?.code).toBe("NC");
});
it("restores the original taxable loss for the IRS line 5 example; negative 19 is additional tax", () => {
  const report = calculateAmendment(single(1675000), { ...details, original: single(1475000), overpaymentCents: 10000 }, calculateReturn);
  expect(report.rows.find((r) => r.line === "5")).toEqual({
    line: "5",
    originalCents: -100000,
    changeCents: 200000,
    correctedCents: 100000,
  });
  expect(report.settlement["19"]).toBe(-10000);
  expect(report.settlement["20"]).toBe(10000 + calculateReturn(single(1675000)).federal.totalTaxCents);
});
it("conserves cash and column amounts for payments, offsets and settled unchanged returns", () => {
  const amount = fc.integer({ min: 1, max: 20000000 });
  fc.assert(
    fc.property(amount, amount, amount, amount, (a, c, paid, prior) => {
      const original = single(a),
        corrected = single(c);
      const report = calculateAmendment(corrected, { ...details, original, paidCents: paid, overpaymentCents: prior }, calculateReturn);
      const s = report.settlement;
      const correctedCash = calculateReturn(corrected).federal.refundOrOwedCents;
      expect((s["22"] ?? 0) - (s["20"] ?? 0) + prior - paid).toBe(correctedCash);
      for (const row of report.rows) expect(row.originalCents + row.changeCents).toBe(row.correctedCents);
      const old = calculateReturn(original).federal.refundOrOwedCents;
      const same = calculateAmendment(
        original,
        { ...details, original, paidCents: Math.max(0, -old), overpaymentCents: Math.max(0, old) },
        calculateReturn,
      );
      expect(same.rows.map((row) => row.changeCents)).toEqual(Array(15).fill(0));
      expect(same.settlement).toMatchObject({ "20": 0, "21": 0, "22": 0 });
    }),
    { numRuns: 35 },
  );
});

it("handles all four Line 5 taxable-income sign combinations without bogus positive Column B increases", () => {
  const negToNegDecrease = calculateAmendment(single(800000), { ...details, original: single(1000000) }, calculateReturn);
  expect(negToNegDecrease.rows.find((r) => r.line === "5")).toEqual({ line: "5", originalCents: 0, changeCents: 0, correctedCents: 0 });

  const negToNegIncrease = calculateAmendment(single(1200000), { ...details, original: single(1000000) }, calculateReturn);
  expect(negToNegIncrease.rows.find((r) => r.line === "5")).toEqual({ line: "5", originalCents: 0, changeCents: 0, correctedCents: 0 });

  const negToPos = calculateAmendment(single(1675000), { ...details, original: single(1475000) }, calculateReturn);
  expect(negToPos.rows.find((r) => r.line === "5")).toEqual({
    line: "5",
    originalCents: -100000,
    changeCents: 200000,
    correctedCents: 100000,
  });

  const posToNeg = calculateAmendment(single(1475000), { ...details, original: single(1675000) }, calculateReturn);
  expect(posToNeg.rows.find((r) => r.line === "5")).toEqual({ line: "5", originalCents: 100000, changeCents: -100000, correctedCents: 0 });

  for (const report of [negToNegDecrease, negToNegIncrease, negToPos, posToNeg]) {
    for (const row of report.rows) {
      expect(row.originalCents + row.changeCents).toBe(row.correctedCents);
    }
  }
});

it("triggers Line 5 recalculation for a Line 4a-only QBI deduction change", () => {
  const orig = AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    obbbDeductions: { primaryAge65OrOlder: true },
    form1099Divs: [{ id: "d1", payer: "REIT", box1aOrdinaryDividendsCents: 2500000, section199aDividendsCents: 2000000 }],
  });
  const corr = AuditInputSchema.parse({
    ...orig,
    form1099Divs: [{ id: "d1", payer: "REIT", box1aOrdinaryDividendsCents: 2500000, section199aDividendsCents: 0 }],
  });
  const report = calculateAmendment(corr, { ...details, original: orig, reason: "deductions" }, calculateReturn);
  expect(report.rows.find((r) => r.line === "1")?.changeCents).toBe(0);
  expect(report.rows.find((r) => r.line === "2")?.changeCents).toBe(0);
  expect(report.rows.find((r) => r.line === "4b")?.changeCents).toBe(0);
  expect(report.rows.find((r) => r.line === "4a")).toEqual({ line: "4a", originalCents: 25000, changeCents: -25000, correctedCents: 0 });
  expect(report.rows.find((r) => r.line === "5")).toEqual({ line: "5", originalCents: 100000, changeCents: 25000, correctedCents: 125000 });

  const baseResult = calculateReturn(corr);
  const unclampReport = calculateAmendment(corr, { ...details, original: orig, reason: "deductions" }, (inp) => {
    const isOrig = (inp.form1099Divs[0]?.section199aDividendsCents ?? 0) > 0;
    const qbiCents = isOrig ? 145000 : 0;
    const taxable = isOrig ? 0 : 125000;
    return { ...baseResult, federal: { ...baseResult.federal, qbiDeductionCents: qbiCents, taxableIncomeCents: taxable } };
  });
  expect(unclampReport.rows.find((r) => r.line === "5")).toEqual({
    line: "5",
    originalCents: -20000,
    changeCents: 145000,
    correctedCents: 125000,
  });
});

it("detects dependent attribute edits and computes Line 30 flags without inferring missing optional fields", () => {
  const baseDep = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
  const original = AuditInputSchema.parse({
    ...single(5000000),
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [baseDep] },
  });
  const wageOnly = AuditInputSchema.parse({ ...original, form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 5200000 }] });
  const unchangedReport = calculateAmendment(wageOnly, { ...details, original }, calculateReturn);
  expect(unchangedReport.dependents.changed).toBe(false);
  expect(unchangedReport.dependents.line30).toEqual([
    {
      livedWithYouMoreThanHalfYear: true,
      livedInUsMoreThanHalfYear: false,
      fullTimeStudent: false,
      permanentlyDisabled: false,
      childTaxCredit: true,
      creditForOtherDependents: false,
    },
  ]);

  const attrEdited = AuditInputSchema.parse({
    ...original,
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [{ ...baseDep, isDisabled: true, eicDetails: { monthsInUs: 12, studentUnder24: true } }],
    },
  });
  const editedReport = calculateAmendment(attrEdited, { ...details, original }, calculateReturn);
  expect(editedReport.dependents.changed).toBe(true);
  expect(editedReport.dependents.children).toEqual({ originalCount: 1, changeCount: 0, correctedCount: 1 });
  expect(editedReport.dependents.line30).toEqual([
    {
      livedWithYouMoreThanHalfYear: true,
      livedInUsMoreThanHalfYear: true,
      fullTimeStudent: true,
      permanentlyDisabled: true,
      childTaxCredit: true,
      creditForOtherDependents: false,
    },
  ]);
});

it("calculates Form 1040-X across all supported tax years (2022-2026) and rejects mismatched tax years", () => {
  const byYear = (taxYear: TaxYear, interestCents: number) =>
    AuditInputSchema.parse({
      taxYear,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NC",
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: interestCents }],
    });

  for (const taxYear of TAX_YEARS) {
    const original = byYear(taxYear, 5_000_000);
    const corrected = byYear(taxYear, 5_500_000);
    const report = calculateAmendment(corrected, { ...details, original }, calculateReturn);
    expect(report.taxYear).toBe(taxYear);
    expect(report.rows.find((r) => r.line === "1")).toEqual({
      line: "1",
      originalCents: 5_000_000,
      changeCents: 500_000,
      correctedCents: 5_500_000,
    });
    for (const row of report.rows) expect(row.originalCents + row.changeCents).toBe(row.correctedCents);
    const correctedCash = calculateReturn(corrected).federal.refundOrOwedCents;
    expect((report.settlement["22"] ?? 0) - (report.settlement["20"] ?? 0)).toBe(correctedCash);
  }

  expect(() => calculateAmendment(byYear(2024, 5_500_000), { ...details, original: byYear(2023, 5_000_000) }, calculateReturn)).toThrow(
    /tax year/i,
  );
  expect(() =>
    calculateAmendment(
      byYear(2024, 5_500_000),
      { ...details, original: byYear(2024, 5_000_000), previouslyAdjusted: true, adjusted: byYear(2025, 5_100_000) },
      calculateReturn,
    ),
  ).toThrow(/tax year/i);
  expect(() => calculateAmendment(byYear(2026, 5_500_000), { ...details, original: byYear(2025, 5_000_000) }, calculateReturn)).toThrow(
    /tax year/i,
  );
});

it("rounds each settlement payment line independently before summing in whole-dollar mode", () => {
  const arb = fc.integer({ min: 0, max: 999_999 });
  const round = (cents: number, mode: "cents" | "wholeDollar") =>
    mode === "wholeDollar" ? Number(((BigInt(cents) + 50n) / 100n) * 100n) : cents;
  for (const roundingMode of ["cents", "wholeDollar"] as const) {
    const original = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode,
      state: "none",
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 100_000 }],
    });
    const base = calculateReturn(original);
    fc.assert(
      fc.property(arb, arb, arb, arb, arb, arb, (l12, l13, l14, l15, paid, overpaid) => {
        const payments = {
          ...base,
          federal: {
            ...base.federal,
            totalWithheldCents: l12,
            excessSocialSecurityCreditCents: 0,
            estimatedPaymentsCents: l13,
            earnedIncomeCreditCents: l14,
            totalPaymentsCents: l12 + l13 + l14 + l15,
          },
        };
        const report = calculateAmendment(
          original,
          { original, previouslyAdjusted: false, paidCents: paid, overpaymentCents: overpaid, reason: "payments", confirmed: true },
          () => payments,
        );
        const s16 = round(paid, roundingMode);
        const s17 = round(l12, roundingMode) + round(l13, roundingMode) + round(l14, roundingMode) + round(l15, roundingMode) + s16;
        const s18 = round(overpaid, roundingMode);
        const s19 = s17 - s18;
        const net = s19 - round(base.federal.totalTaxCents, roundingMode);
        expect(report.settlement).toMatchObject({
          "16": s16,
          "17": s17,
          "18": s18,
          "19": s19,
          "20": Math.max(0, -net),
          "21": Math.max(0, net),
          "22": Math.max(0, net),
          "23": 0,
        });
      }),
      { numRuns: 40 },
    );
  }
});

it("keeps Line 4b at zero for 2022-2024 and reports Schedule 1-A deductions for 2025-2026", () => {
  for (const taxYear of [2022, 2023, 2024] as const) {
    expect(hasSchedule1ADeductions(taxYear)).toBe(false);
    const orig = AuditInputSchema.parse({
      taxYear,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      obbbDeductions: { primaryAge65OrOlder: false },
      w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
    });
    const corr = AuditInputSchema.parse({ ...orig, obbbDeductions: { primaryAge65OrOlder: true } });
    const report = calculateAmendment(corr, { ...details, original: orig, reason: "deductions" }, calculateReturn);
    expect(report.rows.find((r) => r.line === "4b")).toEqual({ line: "4b", originalCents: 0, changeCents: 0, correctedCents: 0 });
  }

  for (const taxYear of [2025, 2026] as const) {
    expect(hasSchedule1ADeductions(taxYear)).toBe(true);
    const orig = AuditInputSchema.parse({
      taxYear,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      obbbDeductions: { primaryAge65OrOlder: false },
      w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
    });
    const corr = AuditInputSchema.parse({ ...orig, obbbDeductions: { primaryAge65OrOlder: true } });
    const report = calculateAmendment(corr, { ...details, original: orig, reason: "deductions" }, calculateReturn);
    const row4b = report.rows.find((r) => r.line === "4b");
    expect(row4b?.originalCents).toBe(0);
    expect(row4b?.correctedCents).toBeGreaterThan(0);
    expect(row4b?.changeCents).toBe(row4b?.correctedCents);
  }
});
