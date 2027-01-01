import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { mapOr40Fields, OR_40_FIELDS } from "../../src/export/states/or-field-map.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function orStateResultOf(result: ReturnType<typeof calculateReturn>) {
  const found = result.stateReturns?.find((entry) => entry.code === "OR");
  return found ?? result.state;
}

function runOr40StrictReconcile(rawInput: Record<string, unknown>) {
  const draft: TaxReturnInputDraft = TaxReturnInputSchema.parse(rawInput);
  const result = calculateReturn(draft);
  const stateResult = orStateResultOf(result);
  const plan = planStatePdfExports(draft, result).find((entry) => entry.code === "OR");
  const spec = plan?.specs[0];
  if (!plan || !spec) throw new Error("Missing official OR-40 PDF spec");
  const mapped = mapOr40Fields(draft, stateResult, result);
  reconcileStateReadback(spec, mapped, draft, stateResult, result, plan.residency);
  const dollars = (field: string): number => Number(mapped.text[field] ?? 0);
  return { draft, result, stateResult, plan, spec, mapped, dollars };
}

function assertOr40BalanceIdentity(dollars: (field: string) => number) {
  const line31 = dollars(OR_40_FIELDS.taxAfterCredits31);
  const line40 = dollars(OR_40_FIELDS.totalPayments40);
  const line46 = dollars(OR_40_FIELDS.amountOwed46);
  const line53 = dollars(OR_40_FIELDS.netRefund53);
  expect(line40 + line46 - line31).toBe(line53);
}

describe("OR-40 strict reconciliation with pre-refundable credits", () => {
  it("reconciles TY2025 Single return with $85,000 wages and $493 Oregon Kicker", () => {
    const { stateResult, dollars } = runOr40StrictReconcile({
      taxYear: 2025,
      filingStatus: "single",
      state: "OR",
      roundingMode: "wholeDollar",
      or2024TaxLiabilityCents: 500_000,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Cascade Corp",
          state: "OR",
          box1WagesCents: 8_500_000,
          box2FedWithheldCents: 1_100_000,
          box16StateWagesCents: 8_500_000,
          box17StateWithheldCents: 600_000,
        },
      ],
    });
    expect(stateResult.totalTaxCents).toBeGreaterThan(0);
    expect(stateResult.absorbedRefundableCreditsCents).toBe(49_300);
    expect(dollars(OR_40_FIELDS.kicker32)).toBe(493);
    expect(dollars(OR_40_FIELDS.taxAfterCredits31)).toBe(dollars(OR_40_FIELDS.tax20) - dollars(OR_40_FIELDS.exemptionCredit25));
    expect(dollars(OR_40_FIELDS.totalPayments40)).toBe(6_000 + 493);
    assertOr40BalanceIdentity(dollars);
  });

  it("reconciles TY2025 HOH return with EITC, Oregon Kids Credit, and WFHDC fully absorbing tax", () => {
    const { stateResult, dollars } = runOr40StrictReconcile({
      taxYear: 2025,
      filingStatus: "hoh",
      state: "OR",
      roundingMode: "wholeDollar",
      dependentCareExpensesCents: 400_000,
      earnedIncomeCredit: { qualifyingChildrenCount: 2 },
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [
          { qualifyingChildUnder17: true, age: 2 },
          { qualifyingChildUnder17: true, age: 4 },
        ],
      },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Willamette Services",
          state: "OR",
          box1WagesCents: 2_400_000,
          box2FedWithheldCents: 100_000,
          box16StateWagesCents: 2_400_000,
          box17StateWithheldCents: 80_000,
        },
      ],
    });
    expect(stateResult.totalTaxCents).toBe(0);
    expect(stateResult.absorbedRefundableCreditsCents).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.taxAfterCredits31)).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.eitc37)).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.kidsCredit38)).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.otherRefundable39)).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.totalPayments40)).toBe(
      dollars(OR_40_FIELDS.withholding33) +
        dollars(OR_40_FIELDS.estimated35) +
        dollars(OR_40_FIELDS.kicker32) +
        dollars(OR_40_FIELDS.eitc37) +
        dollars(OR_40_FIELDS.kidsCredit38) +
        dollars(OR_40_FIELDS.otherRefundable39),
    );
    assertOr40BalanceIdentity(dollars);
  });

  it.each([
    { label: "partial OSTC", otherStateWagesCents: 2_500_000, or2024TaxCents: 500_000 },
    { label: "large OSTC freeing absorbed Kicker", otherStateWagesCents: 8_000_000, or2024TaxCents: 1_500_000 },
  ])("reconciles full-year OR return combining Kicker with multi-state OSTC ($label)", ({ otherStateWagesCents, or2024TaxCents }) => {
    const { stateResult, dollars } = runOr40StrictReconcile({
      taxYear: 2025,
      filingStatus: "single",
      state: "OR",
      roundingMode: "wholeDollar",
      or2024TaxLiabilityCents: or2024TaxCents,
      partYearStates: [
        { state: "OR", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: otherStateWagesCents },
      ],
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "OR Employer",
          state: "OR",
          box1WagesCents: 9_000_000 - otherStateWagesCents,
          box2FedWithheldCents: 1_000_000,
          box16StateWagesCents: 9_000_000 - otherStateWagesCents,
          box17StateWithheldCents: 300_000,
        },
        {
          id: "w2",
          owner: "primary",
          employer: "NY Employer",
          state: "NY",
          box1WagesCents: otherStateWagesCents,
          box2FedWithheldCents: 400_000,
          box16StateWagesCents: otherStateWagesCents,
          box17StateWithheldCents: 200_000,
        },
      ],
    });
    const ostcDollars = dollars(OR_40_FIELDS.standardCreditsAsc27);
    expect(ostcDollars).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.kicker32)).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.taxAfterCredits31)).toBe(
      Math.max(0, dollars(OR_40_FIELDS.tax20) - dollars(OR_40_FIELDS.exemptionCredit25) - ostcDollars),
    );
    expect(dollars(OR_40_FIELDS.totalPayments40)).toBe(
      dollars(OR_40_FIELDS.withholding33) + dollars(OR_40_FIELDS.estimated35) + dollars(OR_40_FIELDS.kicker32),
    );
    expect(stateResult.status).toBe("calculated");
    assertOr40BalanceIdentity(dollars);
  });

  it.each([
    { label: "PTET partially absorbing tax with Kicker", ptetCreditCents: 200_000 },
    { label: "PTET exceeding tax with Kicker", ptetCreditCents: 2_500_000 },
  ])("reconciles full-year OR return combining Kicker and refundable PTET without double-counting ($label)", ({ ptetCreditCents }) => {
    const { stateResult, dollars } = runOr40StrictReconcile({
      taxYear: 2025,
      filingStatus: "single",
      state: "OR",
      roundingMode: "wholeDollar",
      or2024TaxLiabilityCents: 800_000,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Pacific Tech",
          state: "OR",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_500_000,
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 400_000,
        },
      ],
      k1s: [
        {
          entityName: "Columbia Pass-Through LLC",
          entityType: "P",
          nonpassiveIncomeCents: 6_000_000,
          ptetElections: [{ state: "OR", entityPtetPaidCents: ptetCreditCents, ownerCreditCents: ptetCreditCents }],
        },
      ],
    });
    expect(stateResult.absorbedRefundableCreditsCents).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.kicker32)).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.otherRefundable39)).toBe(Math.round(ptetCreditCents / 100));
    expect(dollars(OR_40_FIELDS.taxAfterCredits31)).toBe(
      Math.max(0, dollars(OR_40_FIELDS.tax20) - dollars(OR_40_FIELDS.exemptionCredit25)),
    );
    expect(dollars(OR_40_FIELDS.totalPayments40)).toBe(
      dollars(OR_40_FIELDS.withholding33) +
        dollars(OR_40_FIELDS.estimated35) +
        dollars(OR_40_FIELDS.kicker32) +
        dollars(OR_40_FIELDS.otherRefundable39),
    );
    assertOr40BalanceIdentity(dollars);
  });

  it("reconciles full-year OR return combining Kicker, multi-state OSTC, and Oregon refundable PTET together", () => {
    const ptetCreditCents = 300_000;
    const { stateResult, dollars } = runOr40StrictReconcile({
      taxYear: 2025,
      filingStatus: "single",
      state: "OR",
      roundingMode: "wholeDollar",
      or2024TaxLiabilityCents: 1_000_000,
      partYearStates: [
        { state: "OR", residency: "full_year" },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
      ],
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "OR Employer",
          state: "OR",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 1_000_000,
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 300_000,
        },
        {
          id: "w2",
          owner: "primary",
          employer: "NY Employer",
          state: "NY",
          box1WagesCents: 4_000_000,
          box2FedWithheldCents: 600_000,
          box16StateWagesCents: 4_000_000,
          box17StateWithheldCents: 250_000,
        },
      ],
      k1s: [
        {
          entityName: "Willamette Partners LLC",
          entityType: "P",
          nonpassiveIncomeCents: 4_000_000,
          ptetElections: [{ state: "OR", entityPtetPaidCents: ptetCreditCents, ownerCreditCents: ptetCreditCents }],
        },
      ],
    });
    const ostcDollars = dollars(OR_40_FIELDS.standardCreditsAsc27);
    expect(ostcDollars).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.kicker32)).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.otherRefundable39)).toBe(Math.round(ptetCreditCents / 100));
    expect(stateResult.absorbedRefundableCreditsCents).toBeGreaterThan(0);
    expect(dollars(OR_40_FIELDS.taxAfterCredits31)).toBe(
      Math.max(0, dollars(OR_40_FIELDS.tax20) - dollars(OR_40_FIELDS.exemptionCredit25) - ostcDollars),
    );
    expect(dollars(OR_40_FIELDS.totalPayments40)).toBe(
      dollars(OR_40_FIELDS.withholding33) +
        dollars(OR_40_FIELDS.estimated35) +
        dollars(OR_40_FIELDS.kicker32) +
        dollars(OR_40_FIELDS.otherRefundable39),
    );
    assertOr40BalanceIdentity(dollars);
  });

  it("still rejects tampered Line 31 or Line 40 values in strict reconciliation", () => {
    const draft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "OR",
      roundingMode: "wholeDollar",
      or2024TaxLiabilityCents: 500_000,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Cascade Corp",
          state: "OR",
          box1WagesCents: 8_500_000,
          box2FedWithheldCents: 1_100_000,
          box16StateWagesCents: 8_500_000,
          box17StateWithheldCents: 600_000,
        },
      ],
    });
    const result = calculateReturn(draft);
    const stateResult = orStateResultOf(result);
    const plan = planStatePdfExports(draft, result).find((entry) => entry.code === "OR");
    const spec = plan?.specs[0];
    if (!plan || !spec) throw new Error("Missing official OR-40 PDF spec");
    const mapped = mapOr40Fields(draft, stateResult, result);

    const tamperedTax = {
      ...mapped,
      text: { ...mapped.text, [OR_40_FIELDS.taxAfterCredits31]: String(Number(mapped.text[OR_40_FIELDS.taxAfterCredits31]) + 100) },
    };
    expect(() => reconcileStateReadback(spec, tamperedTax, draft, stateResult, result, plan.residency)).toThrow(ExportReconciliationError);

    const tamperedPayments = {
      ...mapped,
      text: { ...mapped.text, [OR_40_FIELDS.totalPayments40]: String(Number(mapped.text[OR_40_FIELDS.totalPayments40]) + 100) },
    };
    expect(() => reconcileStateReadback(spec, tamperedPayments, draft, stateResult, result, plan.residency)).toThrow(
      ExportReconciliationError,
    );
  });
});
