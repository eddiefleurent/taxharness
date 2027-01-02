import { describe, expect, it } from "vitest";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { MS_80205_FIELDS } from "../../src/export/states/pynr-ar-ms-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import { otherStateCreditCentsOf } from "../../src/export/states/state-field-map-kit.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function oracleHalfUpCents(num: bigint, den: bigint): number {
  return Number((2n * num + den) / (2n * den));
}

function oracleWholeDollars(cents: number): number {
  return Math.round(cents / 100);
}

function oracleMsBracketTaxCents(taxableCents: number, taxYear: 2025 | 2026): number {
  const rateNum = taxYear === 2025 ? 44n : 40n;
  const overThreshold = Math.max(0, taxableCents - 1_000_000);
  return oracleHalfUpCents(BigInt(overThreshold) * rateNum, 1000n);
}

function intField(text: Record<string, string>, field: string): number {
  const raw = text[field];
  if (raw === undefined) throw new Error(`Missing field ${field}`);
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed)) throw new Error(`Non-numeric field ${field}: ${raw}`);
  return parsed;
}

function planAndMapMs80205(draft: TaxReturnInputDraft) {
  const result = calculateReturn(draft);
  const plan = planStatePdfExports(draft, result).find((p) => p.code === "MS");
  const spec = plan?.specs.find((s) => s.key === "ms_80205");
  if (!plan || !spec) throw new Error("Expected ms_80205 plan and spec");
  const mapped = spec.mapFields(draft, plan.stateReturn, result, plan.residency);
  return { result, plan, spec, mapped };
}

function expectReconcileError(fn: () => void, code: "line_mismatch" | "arithmetic_mismatch") {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught instanceof ExportReconciliationError).toBe(true);
  if (caught instanceof ExportReconciliationError) {
    expect(caught.issues.some((issue) => issue.code === code)).toBe(true);
  }
}

describe("MS Form 80-205 Column A/B split, OSTC mapping, and readback reconciliation", () => {
  it("property: populates Column A and Column B to match dual-earner bracket tax in TY2025 and TY2026", () => {
    runProperty({
      name: "MS Form 80-205 dual-earner MFJ columns and bracket tax",
      runs: 40,
      baseSeed: 0x8020_5a1b,
      generate: (rng) => {
        const years: readonly (2025 | 2026)[] = [2025, 2026];
        const residencies: readonly ("nonresident" | "part_year")[] = ["nonresident", "part_year"];
        return {
          taxYear: years[rng.int(0, 1)] ?? 2025,
          residency: residencies[rng.int(0, 1)] ?? "nonresident",
          primaryMsDollars: rng.int(20_000, 90_000),
          spouseMsDollars: rng.int(20_000, 90_000),
          nonMsDollars: rng.int(10_000, 60_000),
        };
      },
      check: ({ taxYear, residency, primaryMsDollars, spouseMsDollars, nonMsDollars }) => {
        const primaryMsCents = primaryMsDollars * 100;
        const spouseMsCents = spouseMsDollars * 100;
        const nonMsCents = nonMsDollars * 100;
        const msTotalCents = primaryMsCents + spouseMsCents;
        const draft: TaxReturnInputDraft = {
          state: "TN",
          taxYear,
          filingStatus: "mfj",
          roundingMode: "cents",
          w2s: [
            {
              id: "w-p-ms",
              owner: "primary",
              employer: "MS Primary Co",
              state: "MS",
              box1WagesCents: primaryMsCents,
              box16StateWagesCents: primaryMsCents,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 200_000,
            },
            {
              id: "w-s-ms",
              owner: "spouse",
              employer: "MS Spouse Co",
              state: "MS",
              box1WagesCents: spouseMsCents,
              box16StateWagesCents: spouseMsCents,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 150_000,
            },
            {
              id: "w-s-tn",
              owner: "spouse",
              employer: "TN Co",
              state: "TN",
              box1WagesCents: nonMsCents,
              box16StateWagesCents: nonMsCents,
              box2FedWithheldCents: 0,
            },
          ],
          partYearStates: [
            { state: "TN", residency: residency === "part_year" ? "part_year" : "full_year", stateSourceIncomeCents: nonMsCents },
            {
              state: "MS",
              residency,
              stateSourceIncomeCents: msTotalCents,
              ...(residency === "part_year" ? { startDate: `${taxYear}-01-01`, endDate: `${taxYear}-06-30`, residentDays: 181 } : {}),
            },
          ],
        };
        const { result, plan, spec, mapped } = planAndMapMs80205(draft);
        const agi13a = intField(mapped.text, MS_80205_FIELDS.msAgi13a);
        const ded14b = intField(mapped.text, MS_80205_FIELDS.msDeductions14b);
        const ex15b = intField(mapped.text, MS_80205_FIELDS.msExemptions15b);
        const agiA = intField(mapped.text, MS_80205_FIELDS.msAgiTaxpayer16A);
        const agiB = intField(mapped.text, MS_80205_FIELDS.msAgiSpouse16B);
        const dedA = intField(mapped.text, MS_80205_FIELDS.deductionTaxpayer17A);
        const dedB = intField(mapped.text, MS_80205_FIELDS.deductionSpouse17B);
        const exA = intField(mapped.text, MS_80205_FIELDS.exemptionsTaxpayer18A);
        const exB = intField(mapped.text, MS_80205_FIELDS.exemptionsSpouse18B);
        const taxA = intField(mapped.text, MS_80205_FIELDS.taxableTaxpayer19A);
        const taxB = intField(mapped.text, MS_80205_FIELDS.taxableSpouse19B);
        const line20 = intField(mapped.text, MS_80205_FIELDS.incomeTaxDue20);
        const line21 = intField(mapped.text, MS_80205_FIELDS.otherCredits21);
        const line22 = intField(mapped.text, MS_80205_FIELDS.netIncomeTax22);

        expect(agiA).toBeGreaterThan(0);
        expect(agiB).toBeGreaterThan(0);
        expect(taxA).toBeGreaterThan(0);
        expect(taxB).toBeGreaterThan(0);
        expect(dedA).toBeGreaterThanOrEqual(0);
        expect(dedB).toBeGreaterThanOrEqual(0);
        expect(exA).toBeGreaterThanOrEqual(0);
        expect(exB).toBeGreaterThanOrEqual(0);
        expect(Math.abs(agiA + agiB - agi13a)).toBeLessThanOrEqual(1);
        expect(Math.abs(dedA + dedB - ded14b)).toBeLessThanOrEqual(1);
        expect(Math.abs(exA + exB - ex15b)).toBeLessThanOrEqual(1);
        expect(Math.abs(agiA - dedA - exA - taxA)).toBeLessThanOrEqual(1);
        expect(Math.abs(agiB - dedB - exB - taxB)).toBeLessThanOrEqual(1);
        expect(Math.abs(taxA + taxB - oracleWholeDollars(plan.stateReturn.taxableIncomeCents))).toBeLessThanOrEqual(1);
        expect(intField(mapped.text, MS_80205_FIELDS.splitMsAgiTaxpayer68A)).toBe(agiA);
        expect(intField(mapped.text, MS_80205_FIELDS.splitMsAgiSpouse68B)).toBe(agiB);

        const oracleTaxFromColumns = oracleWholeDollars(
          oracleMsBracketTaxCents(taxA * 100, taxYear) + oracleMsBracketTaxCents(taxB * 100, taxYear),
        );
        expect(Math.abs(line20 - oracleTaxFromColumns)).toBeLessThanOrEqual(1);
        expect(line21).toBe(0);
        expect(line22).toBe(line20);
        expect(mapped.warnings.some((w) => w.startsWith("MS_80205_MFJ_COLUMN_A_BUNDLED"))).toBe(false);
        reconcileStateReadback(spec, mapped, draft, plan.stateReturn, result, plan.residency);
      },
    });
  });

  it("keeps Column B at zero with no bundling warning for single-MS-earner border commuters", () => {
    for (const taxYear of [2025, 2026] as const) {
      const draft: TaxReturnInputDraft = {
        state: "TN",
        taxYear,
        filingStatus: "mfj",
        roundingMode: "cents",
        w2s: [
          {
            id: "w-p-ms",
            owner: "primary",
            employer: "MS Employer",
            state: "MS",
            box1WagesCents: 6_000_000,
            box16StateWagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 200_000,
          },
          {
            id: "w-s-tn",
            owner: "spouse",
            employer: "TN Employer",
            state: "TN",
            box1WagesCents: 6_000_000,
            box16StateWagesCents: 6_000_000,
            box2FedWithheldCents: 0,
          },
        ],
        partYearStates: [
          { state: "TN", residency: "full_year" },
          { state: "MS", residency: "nonresident", stateSourceIncomeCents: 6_000_000 },
        ],
      };
      const { result, plan, spec, mapped } = planAndMapMs80205(draft);
      expect(mapped.text[MS_80205_FIELDS.msAgiSpouse16B]).toBe("0");
      expect(mapped.text[MS_80205_FIELDS.deductionSpouse17B]).toBe("0");
      expect(mapped.text[MS_80205_FIELDS.exemptionsSpouse18B]).toBe("0");
      expect(mapped.text[MS_80205_FIELDS.taxableSpouse19B]).toBe("0");
      expect(mapped.text[MS_80205_FIELDS.splitMsAgiSpouse68B]).toBe("0");
      expect(mapped.warnings.some((w) => w.startsWith("MS_80205_MFJ_COLUMN_A_BUNDLED"))).toBe(false);
      const expectedTax = oracleWholeDollars(oracleMsBracketTaxCents(plan.stateReturn.taxableIncomeCents, taxYear));
      expect(intField(mapped.text, MS_80205_FIELDS.incomeTaxDue20)).toBe(expectedTax);
      reconcileStateReadback(spec, mapped, draft, plan.stateReturn, result, plan.residency);
    }
  });

  it("emits MS_80205_MFJ_COLUMN_A_BUNDLED when joint return bundles spouse MS income into Column A", () => {
    const draft: TaxReturnInputDraft = {
      state: "TN",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [
        {
          id: "w-p-tn",
          owner: "primary",
          employer: "TN Employer",
          state: "TN",
          box1WagesCents: 6_000_000,
          box16StateWagesCents: 6_000_000,
          box2FedWithheldCents: 0,
        },
        {
          id: "w-s-ms",
          owner: "spouse",
          employer: "MS Employer",
          state: "MS",
          box1WagesCents: 5_000_000,
          box16StateWagesCents: 5_000_000,
          box2FedWithheldCents: 0,
        },
      ],
      partYearStates: [
        { state: "TN", residency: "full_year" },
        { state: "MS", residency: "nonresident", stateSourceIncomeCents: 5_000_000 },
      ],
    };
    const { result, plan, spec, mapped } = planAndMapMs80205(draft);
    expect(mapped.text[MS_80205_FIELDS.msAgiSpouse16B]).toBe("0");
    expect(mapped.warnings.some((w) => w.startsWith("MS_80205_MFJ_COLUMN_A_BUNDLED:"))).toBe(true);
    reconcileStateReadback(spec, mapped, draft, plan.stateReturn, result, plan.residency);
  });

  it("clamps per-column deductions and exemptions without negative values when MS taxable income is zero", () => {
    const draft: TaxReturnInputDraft = {
      state: "TN",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [
        {
          id: "w-p-ms",
          owner: "primary",
          employer: "MS Primary",
          state: "MS",
          box1WagesCents: 500_000,
          box16StateWagesCents: 500_000,
          box2FedWithheldCents: 0,
        },
        {
          id: "w-s-ms",
          owner: "spouse",
          employer: "MS Spouse",
          state: "MS",
          box1WagesCents: 400_000,
          box16StateWagesCents: 400_000,
          box2FedWithheldCents: 0,
        },
      ],
      partYearStates: [
        { state: "TN", residency: "nonresident", stateSourceIncomeCents: 0 },
        { state: "MS", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", stateSourceIncomeCents: 900_000 },
      ],
    };
    const { result, plan, spec, mapped } = planAndMapMs80205(draft);
    expect(plan.stateReturn.taxableIncomeCents).toBe(0);
    for (const field of [
      MS_80205_FIELDS.msAgiTaxpayer16A,
      MS_80205_FIELDS.msAgiSpouse16B,
      MS_80205_FIELDS.deductionTaxpayer17A,
      MS_80205_FIELDS.deductionSpouse17B,
      MS_80205_FIELDS.exemptionsTaxpayer18A,
      MS_80205_FIELDS.exemptionsSpouse18B,
      MS_80205_FIELDS.taxableTaxpayer19A,
      MS_80205_FIELDS.taxableSpouse19B,
    ]) {
      expect(intField(mapped.text, field)).toBeGreaterThanOrEqual(0);
    }
    expect(intField(mapped.text, MS_80205_FIELDS.taxableTaxpayer19A)).toBe(0);
    expect(intField(mapped.text, MS_80205_FIELDS.taxableSpouse19B)).toBe(0);
    reconcileStateReadback(spec, mapped, draft, plan.stateReturn, result, plan.residency);
  });

  it("maps gross tax to Line 20, OSTC to Line 21, and net tax to Line 22 on part-year MS returns in TY2025 and TY2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      const draft: TaxReturnInputDraft = {
        state: "MS",
        taxYear,
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [
          {
            id: "w-ms-al",
            owner: "primary",
            employer: "Regional Employer",
            state: "MS",
            box1WagesCents: 10_000_000,
            box16StateWagesCents: 6_000_000,
            box2FedWithheldCents: 1_200_000,
            box17StateWithheldCents: 200_000,
            additionalStates: [{ state: "AL", incomeCents: 4_000_000, withheldCents: 150_000 }],
          },
        ],
        partYearStates: [
          {
            state: "MS",
            residency: "part_year",
            startDate: `${taxYear}-01-01`,
            endDate: `${taxYear}-06-30`,
            stateSourceIncomeCents: 8_000_000,
          },
          { state: "AL", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      };
      const { result, plan, spec, mapped } = planAndMapMs80205(draft);
      const ostcCents = otherStateCreditCentsOf(plan.stateReturn);
      expect(ostcCents).toBeGreaterThan(0);
      const line20 = intField(mapped.text, MS_80205_FIELDS.incomeTaxDue20);
      const line21 = intField(mapped.text, MS_80205_FIELDS.otherCredits21);
      const line22 = intField(mapped.text, MS_80205_FIELDS.netIncomeTax22);
      const line25 = intField(mapped.text, MS_80205_FIELDS.totalTaxDue25);
      expect(line21).toBe(oracleWholeDollars(ostcCents));
      expect(line22).toBe(oracleWholeDollars(plan.stateReturn.totalTaxCents));
      expect(line25).toBe(line22);
      expect(Math.abs(line20 - line21 - line22)).toBeLessThanOrEqual(1);
      const expectedGross = oracleWholeDollars(oracleMsBracketTaxCents(plan.stateReturn.taxableIncomeCents, taxYear));
      expect(Math.abs(line20 - expectedGross)).toBeLessThanOrEqual(1);
      reconcileStateReadback(spec, mapped, draft, plan.stateReturn, result, plan.residency);

      const droppedOstc: FormFieldValues = {
        ...mapped,
        text: { ...mapped.text, [MS_80205_FIELDS.incomeTaxDue20]: String(line22), [MS_80205_FIELDS.otherCredits21]: "0" },
      };
      expectReconcileError(
        () => reconcileStateReadback(spec, droppedOstc, draft, plan.stateReturn, result, plan.residency),
        "line_mismatch",
      );

      const badNetMath: FormFieldValues = { ...mapped, text: { ...mapped.text, [MS_80205_FIELDS.otherCredits21]: String(line21 + 500) } };
      expectReconcileError(
        () => reconcileStateReadback(spec, badNetMath, draft, plan.stateReturn, result, plan.residency),
        "arithmetic_mismatch",
      );
    }
  });

  it("rejects tampered Column B and column arithmetic mismatches during readback reconciliation", () => {
    const draft: TaxReturnInputDraft = {
      state: "TN",
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [
        {
          id: "w-p",
          owner: "primary",
          employer: "MS Primary",
          state: "MS",
          box1WagesCents: 6_000_000,
          box16StateWagesCents: 6_000_000,
          box2FedWithheldCents: 0,
        },
        {
          id: "w-s",
          owner: "spouse",
          employer: "MS Spouse",
          state: "MS",
          box1WagesCents: 4_000_000,
          box16StateWagesCents: 4_000_000,
          box2FedWithheldCents: 0,
        },
      ],
      partYearStates: [
        { state: "TN", residency: "full_year" },
        { state: "MS", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    };
    const { result, plan, spec, mapped } = planAndMapMs80205(draft);
    reconcileStateReadback(spec, mapped, draft, plan.stateReturn, result, plan.residency);

    const zeroedColB: FormFieldValues = {
      ...mapped,
      text: {
        ...mapped.text,
        [MS_80205_FIELDS.msAgiTaxpayer16A]: mapped.text[MS_80205_FIELDS.msAgi13a] ?? "0",
        [MS_80205_FIELDS.msAgiSpouse16B]: "0",
        [MS_80205_FIELDS.deductionTaxpayer17A]: mapped.text[MS_80205_FIELDS.msDeductions14b] ?? "0",
        [MS_80205_FIELDS.deductionSpouse17B]: "0",
        [MS_80205_FIELDS.exemptionsTaxpayer18A]: mapped.text[MS_80205_FIELDS.msExemptions15b] ?? "0",
        [MS_80205_FIELDS.exemptionsSpouse18B]: "0",
        [MS_80205_FIELDS.taxableTaxpayer19A]: String(oracleWholeDollars(plan.stateReturn.taxableIncomeCents)),
        [MS_80205_FIELDS.taxableSpouse19B]: "0",
      },
    };
    expectReconcileError(() => reconcileStateReadback(spec, zeroedColB, draft, plan.stateReturn, result, plan.residency), "line_mismatch");

    const badAgiSum: FormFieldValues = {
      ...mapped,
      text: { ...mapped.text, [MS_80205_FIELDS.msAgiSpouse16B]: String(intField(mapped.text, MS_80205_FIELDS.msAgiSpouse16B) + 500) },
    };
    expectReconcileError(
      () => reconcileStateReadback(spec, badAgiSum, draft, plan.stateReturn, result, plan.residency),
      "arithmetic_mismatch",
    );

    const badColBTaxable: FormFieldValues = {
      ...mapped,
      text: {
        ...mapped.text,
        [MS_80205_FIELDS.deductionSpouse17B]: String(intField(mapped.text, MS_80205_FIELDS.deductionSpouse17B) + 500),
      },
    };
    expectReconcileError(
      () => reconcileStateReadback(spec, badColBTaxable, draft, plan.stateReturn, result, plan.residency),
      "arithmetic_mismatch",
    );

    const badTaxableTotal: FormFieldValues = {
      ...mapped,
      text: { ...mapped.text, [MS_80205_FIELDS.taxableSpouse19B]: String(intField(mapped.text, MS_80205_FIELDS.taxableSpouse19B) - 500) },
    };
    expectReconcileError(
      () => reconcileStateReadback(spec, badTaxableTotal, draft, plan.stateReturn, result, plan.residency),
      "arithmetic_mismatch",
    );
  });
});
