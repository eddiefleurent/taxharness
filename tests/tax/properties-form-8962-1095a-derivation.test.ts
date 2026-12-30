import { expect, it } from "vitest";
import { mapForm8962Fields } from "../../src/export/federal/f8962-fields.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { parseExportInput } from "../../src/export/parse-export-input.js";
import { parseTaxInput } from "../../src/pipeline/input/parse-input.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { applyOperations } from "../../src/workspace/patch.js";

const base = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  state: "none" as const,
  w2s: [{ id: "w", owner: "primary" as const, employer: "Test", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
};
const row = { enrollmentPremiumsCents: 50_000, slcspCents: 45_000, aptcCents: 28_000 };
const months = Array.from({ length: 6 }, (_, i) => ({ ...row, month: i + 1 }));
const form1095As = [{ id: "a", months }];

it("repays all six advances once when income precludes a credit", () => {
  expect(calculateReturn({ ...base, form1095As }).federal.excessAptcRepaymentCents).toBe(168_000);
});

it("matches explicit calendar coverage across income and coverage periods", () => {
  const zero = { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 };
  for (const wages of [2_000_000, 4_000_000, 20_000_000]) {
    const input = { ...base, w2s: [{ ...base.w2s[0]!, box1WagesCents: wages }] };
    for (let count = 1; count <= 12; count++) {
      const calendar = Array.from({ length: 12 }, (_, i) => (i < count ? row : zero));
      const policies = calendar
        .slice(0, count)
        .map((amounts, i) => ({ id: String(i), months: [{ ...amounts, month: i + 1 }] }))
        .reverse();
      const form8962 = { familySize: 1, months: calendar };
      const explicit = calculateReturn({ ...input, form8962 }).federal;
      const derived = calculateReturn({ ...input, form1095As: policies }).federal;
      expect(derived.form8962).toEqual(explicit.form8962);
      expect(derived.form8962?.totalAptcCents).toBe(count * 28_000);
      expect(derived.totalTaxCents).toBe(explicit.totalTaxCents);
      expect(derived.totalPaymentsCents).toBe(explicit.totalPaymentsCents);
      if (wages === 2_000_000) expect(derived.netPremiumTaxCreditCents).toBe(count * 17_000);
    }
  }
});

it("sums overlapping premiums and advances with a single benchmark", () => {
  const result = calculateReturn({ ...base, form1095As: [...form1095As, { id: "b", months: months.slice(3) }] });
  expect(result.federal.form8962).toMatchObject({
    totalEnrollmentPremiumsCents: 450_000,
    totalSlcspCents: 270_000,
    totalAptcCents: 252_000,
  });
  expect(result.warnings).toContainEqual(expect.objectContaining({ message: expect.stringMatching(/overlapped/) }));
});

it("fills empty coverage while preserving elections and treating explicit amounts as authoritative", () => {
  const input = { ...base, form1095As };
  const elections = { familySize: 3, region: "hawaii" as const };
  for (const form8962 of [elections, { ...elections, months: [] }]) {
    expect(calculateReturn({ ...input, form8962 }).federal.form8962).toMatchObject({ ...elections, totalAptcCents: 168_000 });
  }
  for (const coverage of [{ annual: row }, { months: [row] }]) {
    expect(calculateReturn({ ...input, form8962: { ...elections, ...coverage } }).federal.excessAptcRepaymentCents).toBe(28_000);
  }
});

it("flags annual totals for verification and identifies annual amounts excluded from mixed coverage", () => {
  const annual = { id: "annual", annual: row };
  const only = calculateReturn({ ...base, form1095As: [annual] });
  expect(only.federal.excessAptcRepaymentCents).toBe(28_000);
  expect(only.warnings).toContainEqual(
    expect.objectContaining({ code: "FORM_1095_A_COVERAGE_REVIEW", message: expect.stringMatching(/annual reconciliation/) }),
  );
  const mixed = calculateReturn({ ...base, form1095As: [annual, ...form1095As] });
  expect(mixed.federal.excessAptcRepaymentCents).toBe(168_000);
  expect(mixed.warnings).toContainEqual(expect.objectContaining({ message: expect.stringMatching(/were not added/) }));
});

const reviewCodes = (input: TaxReturnInputDraft) => {
  const result = calculateReturn(input);
  return filingReadiness(input, result).reasons.map((reason) => reason.code);
};
const marketplaceCodes = (input: TaxReturnInputDraft) => reviewCodes(input).filter((code) => /^FORM_(1095|8962)_/.test(code));

it("treats complete monthly policies without a Form 8962 draft as filing coverage", () => {
  for (let count = 1; count <= 12; count++) {
    const policy = { id: "a", months: Array.from({ length: count }, (_, i) => ({ ...row, month: i + 1 })) };
    for (const form8962 of [undefined, {}, { familySize: 1, months: [] }]) {
      const input = { ...base, form1095As: [policy], ...(form8962 ? { form8962 } : {}) } as TaxReturnInputDraft;
      expect(marketplaceCodes(input)).toEqual([]);
    }
  }
});

it("keeps the coverage review when stored amounts only copy unreconciled policies", () => {
  const annual = { id: "annual", annual: row };
  const annualDraft = { ...base, form1095As: [annual], form8962: { familySize: 1, annual: row } };
  expect(marketplaceCodes(annualDraft)).toEqual(["FORM_1095_A_COVERAGE_REVIEW"]);

  const zero = { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 };
  const calendar = Array.from({ length: 12 }, (_, i) => (i < 6 ? row : zero));
  const mixed = { ...base, form1095As: [annual, ...form1095As], form8962: { familySize: 1, months: calendar } };
  expect(marketplaceCodes(mixed)).toEqual(["FORM_1095_A_COVERAGE_REVIEW"]);
});

it("clears the coverage review once amounts are entered by month or overridden", () => {
  const policies = [{ id: "annual", annual: row }];
  for (const coverage of [{ months: [row] }, { annual: { ...row, aptcCents: row.aptcCents + 1 } }]) {
    expect(marketplaceCodes({ ...base, form1095As: policies, form8962: { familySize: 1, ...coverage } })).toEqual([]);
  }
});

it("keeps the coverage review after a workspace edit saves annual totals", () => {
  const outcome = applyOperations(base, [{ op: "add", collection: "form1095As", record: { id: "annual", annual: row } }]);
  if (!outcome.ok) throw new Error(JSON.stringify(outcome.issues));
  const input = TaxReturnInputSchema.parse(outcome.input);
  expect(input.form8962?.annual).toEqual(row);
  expect(marketplaceCodes(input)).toEqual(["FORM_1095_A_COVERAGE_REVIEW"]);
});

it("plans, exports and parses an empty months placeholder the same way it calculates it", () => {
  for (const form8962 of [{ months: [] }, { familySize: 1, months: [] }]) {
    const input = { ...base, form1095As, form8962 } as TaxReturnInputDraft;
    const result = calculateReturn(input);
    expect(result.federal.excessAptcRepaymentCents).toBe(168_000);
    const plan = buildFilingPlan(input, result);
    expect(plan.blockingReasons.map((reason) => reason.code).filter((code) => /^FORM_(1095|8962)_/.test(code))).toEqual([]);
    expect(Object.values(mapForm8962Fields(parseExportInput(input), result).text)).toContain("1,680.00");
    expect(parseTaxInput(input).ok).toBe(true);
  }
});

it("still rejects an empty months list without Form 1095-A coverage", () => {
  const input = { ...base, form8962: { familySize: 1, months: [] } };
  expect(() => parseExportInput(input)).toThrow();
  expect(parseTaxInput(input).ok).toBe(false);
});
