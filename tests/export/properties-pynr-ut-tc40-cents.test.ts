import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapUtTc40FieldsPyNr } from "../../src/export/states/pynr-mn-ut-field-maps.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { reconcileStateReadback } from "../../src/export/states/state-reconcile.js";
import { UT_TC40_FIELDS } from "../../src/export/states/ut-tc40-fields.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const F = UT_TC40_FIELDS;

const UT_2025_PHASEOUT_THRESHOLD_CENTS: Record<FilingStatus, number> = {
  single: 1_821_300,
  mfs: 1_821_300,
  hoh: 2_732_000,
  mfj: 3_642_600,
};

function wholeDollars(cents: number): number {
  const sign = cents < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(cents) + 50) / 100);
}

function flatRateCents(baseCents: number, rateMillionths: number, mode: "cents" | "wholeDollar"): number {
  const raw = Math.floor((baseCents * rateMillionths + 500_000) / 1_000_000);
  if (mode === "wholeDollar") return wholeDollars(raw) * 100;
  return raw;
}

function lineNumber(text: Record<string, string>, field: string): number {
  return Number.parseInt(text[field] ?? "NaN", 10);
}

interface UtPyNrCase {
  filingStatus: FilingStatus;
  residency: "part_year" | "nonresident";
  roundingMode: "cents" | "wholeDollar";
  wagesCents: number;
  utRatio: number;
  withheldCents: number;
  estimatedCents: number;
  mortgageInterestCents?: number;
  stateIncomeTaxPaidCents?: number;
  realEstateTaxesCents?: number;
  otherStateCode?: "CA" | "CO";
  otherStateWagesCents?: number;
}

function buildUtPyNrInput(c: UtPyNrCase) {
  const utWagesCents = Math.round(c.wagesCents * c.utRatio);
  const w2s: NonNullable<TaxReturnInputDraft["w2s"]> = [
    {
      id: "w-ut",
      owner: "primary",
      employer: "Wasatch Corp",
      box1WagesCents: c.wagesCents,
      box2FedWithheldCents: 400_000,
      state: "UT",
      box16StateWagesCents: utWagesCents,
      box17StateWithheldCents: c.withheldCents,
    },
  ];
  const partYearStates: NonNullable<TaxReturnInputDraft["partYearStates"]> = [
    {
      state: "UT",
      residency: c.residency,
      ...(c.residency === "part_year" ? { startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181 } : {}),
      apportionmentRatio: c.utRatio,
    },
  ];
  if (c.otherStateCode && (c.otherStateWagesCents ?? 0) > 0) {
    w2s.push({
      id: "w-other",
      owner: "primary",
      employer: "Neighbor LLC",
      box1WagesCents: c.otherStateWagesCents ?? 0,
      box2FedWithheldCents: 100_000,
      state: c.otherStateCode,
      box16StateWagesCents: c.otherStateWagesCents ?? 0,
      box17StateWithheldCents: 50_000,
    });
    partYearStates.push({ state: c.otherStateCode, residency: "nonresident", apportionmentRatio: 0.25 });
  }
  const hasScheduleA = (c.mortgageInterestCents ?? 0) > 0 || (c.stateIncomeTaxPaidCents ?? 0) > 0 || (c.realEstateTaxesCents ?? 0) > 0;
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: c.filingStatus,
    state: "UT",
    roundingMode: c.roundingMode,
    w2s,
    ...(hasScheduleA
      ? {
          scheduleA: {
            mortgageInterestCents: c.mortgageInterestCents ?? 0,
            stateAndLocalTaxesCents: c.stateIncomeTaxPaidCents ?? 0,
            realEstateTaxesCents: c.realEstateTaxesCents ?? 0,
          },
        }
      : {}),
    stateEstimatedPaymentsCents: { UT: c.estimatedCents },
    partYearStates,
  });
}

function runUtPyNrExport(c: UtPyNrCase) {
  const input = buildUtPyNrInput(c);
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((p) => p.code === "UT");
  if (!plan) throw new Error("Missing UT state PDF plan");
  const spec = plan.specs.find((sp) => sp.key === "ut_tc40");
  if (!spec) throw new Error("Missing ut_tc40 template spec");
  const mapped = mapUtTc40FieldsPyNr(input, plan.stateReturn, result, plan.residency);
  return { input, result, plan, spec, mapped };
}

function assertUtPyNrReconcilesAndMatchesOracle(c: UtPyNrCase) {
  const { input, result, plan, spec, mapped } = runUtPyNrExport(c);
  reconcileStateReadback(spec, mapped, input, plan.stateReturn, result, plan.residency);

  const s = plan.stateReturn;
  const totalTaxCents = s.totalTaxCents;
  const totalPaymentsCents = s.withholdingCents + (s.localWithholdingCents ?? 0) + s.estimatedPaymentsCents;
  const refundableCents = s.refundableCreditsCents ?? 0;
  const expectedOwedCents = Math.max(0, totalTaxCents - totalPaymentsCents - refundableCents);
  const expectedRefundCents = Math.max(0, totalPaymentsCents + refundableCents - totalTaxCents);

  expect(lineNumber(mapped.text, F.totalTaxUseTax)).toBe(wholeDollars(totalTaxCents));
  expect(lineNumber(mapped.text, F.totalWithholdingRefundable)).toBe(wholeDollars(totalPaymentsCents));
  expect(lineNumber(mapped.text, F.taxDue)).toBe(wholeDollars(expectedOwedCents));
  expect(lineNumber(mapped.text, F.totalDue)).toBe(wholeDollars(expectedOwedCents));
  expect(lineNumber(mapped.text, F.refund)).toBe(wholeDollars(expectedRefundCents));

  return { input, result, plan, spec, mapped };
}

describe("Utah PY/NR TC-40 exact-cent field mapping and strict reconciliation", () => {
  for (const residency of ["part_year", "nonresident"] as const) {
    for (const roundingMode of ["cents", "wholeDollar"] as const) {
      it(`reconciles half-dollar boundary totalTaxCents vs estimatedPaymentsCents (${residency}, ${roundingMode})`, () => {
        const { plan, mapped } = assertUtPyNrReconcilesAndMatchesOracle({
          filingStatus: "single",
          residency,
          roundingMode,
          wagesCents: 3_500_000,
          utRatio: 0.4501,
          withheldCents: 0,
          estimatedCents: 10_049,
        });
        expect(mapped.text[F.taxDue]).toBe(mapped.text[F.totalDue]);
        expect(lineNumber(mapped.text, F.taxDue)).toBe(wholeDollars(plan.stateReturn.amountOwedCents));
      });
    }
  }

  it("handles refund returns with Line 39 = 0 and Line 42 matching exact refundCents", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      const { plan, mapped } = assertUtPyNrReconcilesAndMatchesOracle({
        filingStatus: "single",
        residency,
        roundingMode: "cents",
        wagesCents: 4_200_033,
        utRatio: 0.5,
        withheldCents: 80_049,
        estimatedCents: 60_049,
      });
      expect(plan.stateReturn.refundCents).toBeGreaterThan(0);
      expect(mapped.text[F.taxDue]).toBe("0");
      expect(mapped.text[F.totalDue]).toBe("0");
      expect(lineNumber(mapped.text, F.refund)).toBe(wholeDollars(plan.stateReturn.refundCents));
    }
  });

  it("handles zero balance due returns with Lines 39, 41, and 42 all equal to 0", () => {
    const probe = runUtPyNrExport({
      filingStatus: "single",
      residency: "part_year",
      roundingMode: "cents",
      wagesCents: 3_500_000,
      utRatio: 0.4501,
      withheldCents: 0,
      estimatedCents: 0,
    });
    const exactTaxCents = probe.plan.stateReturn.totalTaxCents;
    const halfA = Math.floor(exactTaxCents / 2);
    const halfB = exactTaxCents - halfA;
    const { plan, mapped } = assertUtPyNrReconcilesAndMatchesOracle({
      filingStatus: "single",
      residency: "part_year",
      roundingMode: "cents",
      wagesCents: 3_500_000,
      utRatio: 0.4501,
      withheldCents: halfA,
      estimatedCents: halfB,
    });
    expect(plan.stateReturn.amountOwedCents).toBe(0);
    expect(plan.stateReturn.refundCents).toBe(0);
    expect(mapped.text[F.taxDue]).toBe("0");
    expect(mapped.text[F.totalDue]).toBe("0");
    expect(mapped.text[F.refund]).toBe("0");
  });

  it("computes initialCredit and taxpayerCredit from exact cents with non-whole-dollar itemized deductions", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      const { result, plan, mapped } = assertUtPyNrReconcilesAndMatchesOracle({
        filingStatus: "single",
        residency,
        roundingMode: "cents",
        wagesCents: 2_300_037,
        utRatio: 0.6,
        withheldCents: 5_049,
        estimatedCents: 5_049,
        mortgageInterestCents: 1_900_049,
        stateIncomeTaxPaidCents: 200_033,
        realEstateTaxesCents: 100_017,
      });
      expect(result.federal.deductionUsed).toBe("itemized");
      const baseTaxableCents = plan.stateReturn.lines.find((l) => l.line === "Base")?.amountCents ?? 0;
      const expectedStateTaxInItemized = 200_033;
      const expectedCreditBase = Math.max(0, result.federal.deductionCents - expectedStateTaxInItemized);
      const expectedInitialCredit = flatRateCents(expectedCreditBase, 60_000, "cents");
      const expectedThreshold = UT_2025_PHASEOUT_THRESHOLD_CENTS.single;
      const expectedPhaseoutIncome = Math.max(0, baseTaxableCents - expectedThreshold);
      const expectedPhaseout = flatRateCents(expectedPhaseoutIncome, 13_000, "cents");
      const expectedTaxpayerCredit = Math.max(0, expectedInitialCredit - expectedPhaseout);
      const expectedGrossTax = flatRateCents(baseTaxableCents, 45_000, "cents");
      const expectedTaxAfterCredit = Math.max(0, expectedGrossTax - expectedTaxpayerCredit);

      expect(lineNumber(mapped.text, F.initialCredit)).toBe(wholeDollars(expectedInitialCredit));
      expect(lineNumber(mapped.text, F.phaseoutThreshold)).toBe(wholeDollars(expectedThreshold));
      expect(lineNumber(mapped.text, F.phaseoutIncome)).toBe(wholeDollars(expectedPhaseoutIncome));
      expect(lineNumber(mapped.text, F.phaseoutAmount)).toBe(wholeDollars(expectedPhaseout));
      expect(lineNumber(mapped.text, F.taxpayerCredit)).toBe(wholeDollars(expectedTaxpayerCredit));
      expect(lineNumber(mapped.text, F.taxAfterCredit)).toBe(wholeDollars(expectedTaxAfterCredit));
    }
  });

  it("reconciles multi-state part-year OSTC returns with fractional cents", () => {
    assertUtPyNrReconcilesAndMatchesOracle({
      filingStatus: "single",
      residency: "part_year",
      roundingMode: "cents",
      wagesCents: 6_000_037,
      utRatio: 0.55,
      withheldCents: 40_049,
      estimatedCents: 30_049,
      otherStateCode: "CA",
      otherStateWagesCents: 2_000_041,
    });
  });

  it("passes strict reconcileStateReadback and matches exact-cent oracle across random PY/NR returns", () => {
    fc.assert(
      fc.property(
        fc.record({
          filingStatus: fc.constantFrom<FilingStatus>("single", "mfj", "hoh", "mfs"),
          residency: fc.constantFrom<"part_year" | "nonresident">("part_year", "nonresident"),
          roundingMode: fc.constantFrom<"cents" | "wholeDollar">("cents", "wholeDollar"),
          wagesCents: fc.integer({ min: 1_500_000, max: 12_000_000 }),
          utRatioPct: fc.integer({ min: 10, max: 90 }),
          withheldCents: fc.integer({ min: 0, max: 250_000 }),
          estimatedCents: fc.integer({ min: 0, max: 150_000 }),
          useItemized: fc.boolean(),
          mortgageInterestCents: fc.integer({ min: 1_800_000, max: 3_500_000 }),
          stateIncomeTaxPaidCents: fc.integer({ min: 0, max: 400_000 }),
          includeOstc: fc.boolean(),
          otherStateWagesCents: fc.integer({ min: 500_000, max: 3_000_000 }),
        }),
        (g) => {
          assertUtPyNrReconcilesAndMatchesOracle({
            filingStatus: g.filingStatus,
            residency: g.residency,
            roundingMode: g.roundingMode,
            wagesCents: g.wagesCents,
            utRatio: g.utRatioPct / 100,
            withheldCents: g.withheldCents,
            estimatedCents: g.estimatedCents,
            ...(g.useItemized
              ? { mortgageInterestCents: g.mortgageInterestCents, stateIncomeTaxPaidCents: g.stateIncomeTaxPaidCents }
              : {}),
            ...(g.includeOstc ? { otherStateCode: "CO" as const, otherStateWagesCents: g.otherStateWagesCents } : {}),
          });
        },
      ),
      { numRuns: 50 },
    );
  });
});
