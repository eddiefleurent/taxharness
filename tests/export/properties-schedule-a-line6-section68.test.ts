import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { mapScheduleAFields, SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import { planSupportingForms, supportingFormDivergenceReasons } from "../../src/export/federal/supporting-forms.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

function printedCents(text: string | undefined): number {
  expect(text === undefined || text === "").toBe(false);
  const raw = text ?? "";
  const negative = raw.startsWith("-") || raw.startsWith("(");
  const [whole, fraction = ""] = raw.replace(/[-(),]/g, "").split(".");
  const cents = Number(whole || "0") * 100 + Number(`${fraction}00`.slice(0, 2));
  return negative ? -cents : cents;
}

function makeReturn(params: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  wagesCents: number;
  scheduleA: NonNullable<TaxReturnInputDraft["scheduleA"]>;
  electItemized?: boolean;
}): TaxReturnInputDraft {
  return {
    taxYear: params.taxYear,
    filingStatus: params.filingStatus,
    roundingMode: params.roundingMode,
    state: "none",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Synthetic",
        box1WagesCents: params.wagesCents,
        box2FedWithheldCents: Math.round(params.wagesCents * 0.4),
      },
    ],
    scheduleA: params.scheduleA,
    ...(params.electItemized !== undefined ? { electItemized: params.electItemized } : {}),
  };
}

describe("Schedule A Line 6 other taxes and Line 7 reconciliation", () => {
  it("maps Line 6 and Line 7 with and without SALT, attaches f1040sa, and catches Line 6, 7, and 16 mutations", () => {
    runProperty({
      name: "schedule-a-line6-line7-mapping-and-readback",
      runs: 48,
      baseSeed: 0x5a06_6801,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        includeSalt: rng.bool(0.5),
        saltCents: rng.cents(100, 60_000),
        otherTaxesCents: rng.cents(100, 25_000),
        mortgageInterestCents: rng.cents(35_000, 55_000),
        wagesCents: rng.cents(90_000, 250_000, false),
      }),
      check: (c) => {
        const draft = makeReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          roundingMode: c.roundingMode,
          wagesCents: c.wagesCents,
          electItemized: true,
          scheduleA: {
            ...(c.includeSalt ? { stateAndLocalTaxesCents: c.saltCents } : {}),
            otherTaxesCents: c.otherTaxesCents,
            mortgageInterestCents: c.mortgageInterestCents,
          },
        });
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(parsed);
        expect(result.invariants).toEqual([]);
        expect(result.federal.deductionUsed).toBe("itemized");
        const sched = result.federal.scheduleA;
        expect(sched === undefined).toBe(false);
        if (!sched) return;

        const mapped = mapScheduleAFields(parsed, result);
        expect(mapped.divergence).toBeUndefined();
        expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line6OtherTaxes])).toBe(sched.otherTaxesCents);
        expect(mapped.text[SCHEDULE_A_FIELDS.line6OtherTaxesDescription]).toContain(
          formatIrsDollarString(sched.otherTaxesCents, c.roundingMode),
        );
        const expectedLine7 = sched.saltCappedCents + sched.otherTaxesCents;
        expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line7Taxes])).toBe(expectedLine7);
        if (!c.includeSalt) {
          expect(mapped.text[SCHEDULE_A_FIELDS.line5eSaltDeduction]).toBeUndefined();
          expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line7Taxes])).toBe(sched.otherTaxesCents);
        }
        expect(mapped.text[SCHEDULE_A_FIELDS.line16Other]).toBeUndefined();
        expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line17Total])).toBe(result.federal.deductionCents);

        const cleanIssues: Parameters<typeof reconcileSupportingForms>[2] = [];
        reconcileSupportingForms(result, { f1040sa: mapped }, cleanIssues, parsed);
        expect(cleanIssues).toEqual([]);

        for (const field of [SCHEDULE_A_FIELDS.line6OtherTaxes, SCHEDULE_A_FIELDS.line7Taxes]) {
          for (const mutatedValue of ["", "1.00"]) {
            const mutatedIssues: Parameters<typeof reconcileSupportingForms>[2] = [];
            reconcileSupportingForms(
              result,
              { f1040sa: { ...mapped, text: { ...mapped.text, [field]: mutatedValue } } },
              mutatedIssues,
              parsed,
            );
            expect(mutatedIssues.some((issue) => issue.field === field && issue.code === "line_mismatch")).toBe(true);
          }
        }

        const line16MutatedIssues: Parameters<typeof reconcileSupportingForms>[2] = [];
        reconcileSupportingForms(
          result,
          {
            f1040sa: {
              ...mapped,
              text: { ...mapped.text, [SCHEDULE_A_FIELDS.line16Other]: formatIrsDollarString(sched.otherTaxesCents, c.roundingMode) },
            },
          },
          line16MutatedIssues,
          parsed,
        );
        expect(line16MutatedIssues.some((issue) => issue.field === SCHEDULE_A_FIELDS.line16Other && issue.code === "line_mismatch")).toBe(
          true,
        );

        const divergenceReasons = supportingFormDivergenceReasons(parsed, result, parsed);
        expect(divergenceReasons.some((r) => r.code === "SCHEDULE_A_TOTAL_MISMATCH")).toBe(false);
        const gate = evaluateExportGate(parsed, result, divergenceReasons);
        expect(gate.readiness.reasons.some((r) => r.code === "SCHEDULE_A_TOTAL_MISMATCH")).toBe(false);
        if (c.roundingMode === "wholeDollar" && c.filingStatus !== "hoh") {
          expect(gate.ok).toBe(true);
        }

        if (c.taxYear === 2025) {
          const plan = planSupportingForms(parsed, result, { f1040sa: new Uint8Array([1]) });
          expect(plan.attach.some((item) => item.key === "f1040sa")).toBe(true);
          expect(plan.reasons.some((r) => r.code === "SCHEDULE_A_TOTAL_MISMATCH")).toBe(false);
        }
      },
    });
  });

  it("passes strict export gating and attaches f1040sa for TY2025 otherTaxesCents = 50000", () => {
    const draft = makeReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      wagesCents: 15_000_000,
      scheduleA: { stateAndLocalTaxesCents: 1_500_000, mortgageInterestCents: 1_500_000, otherTaxesCents: 50_000 },
    });
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(parsed);
    expect(result.invariants).toEqual([]);
    const mapped = mapScheduleAFields(parsed, result);
    expect(mapped.divergence).toBeUndefined();
    expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line6OtherTaxes])).toBe(50_000);
    expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line7Taxes])).toBe(result.federal.scheduleA!.saltCappedCents + 50_000);
    const plan = planSupportingForms(parsed, result, { f1040sa: new Uint8Array([1]) });
    expect(plan.attach.some((item) => item.key === "f1040sa")).toBe(true);
    expect(plan.reasons).toEqual([]);
    const gate = evaluateExportGate(parsed, result, plan.reasons);
    expect(gate.ok).toBe(true);
    const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040sa: mapped }, issues, parsed);
    expect(issues).toEqual([]);
  });
});

describe("TY2026 Schedule A Section 68 cap reconciliation and continuation", () => {
  it("reconciles Section 68 reductions with an attached continuation statement and manual step across rounding modes", () => {
    runProperty({
      name: "schedule-a-ty2026-section68-continuation",
      runs: 36,
      baseSeed: 0x5a68_2026,
      generate: (rng: SeededRng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.cents(850_000, 1_500_000, false),
        mortgageInterestCents: rng.cents(25_000, 60_000),
        charitableCashCents: rng.cents(30_000, 120_000),
        otherTaxesCents: rng.bool(0.5) ? rng.cents(100, 10_000) : 0,
      }),
      check: (c) => {
        const draft = makeReturn({
          taxYear: 2026,
          filingStatus: c.filingStatus,
          roundingMode: c.roundingMode,
          wagesCents: c.wagesCents,
          scheduleA: {
            stateAndLocalTaxesCents: 5_000_000,
            mortgageInterestCents: c.mortgageInterestCents,
            charitableCashCents: c.charitableCashCents,
            ...(c.otherTaxesCents > 0 ? { otherTaxesCents: c.otherTaxesCents } : {}),
          },
        });
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(parsed);
        expect(result.invariants).toEqual([]);
        expect(result.federal.deductionUsed).toBe("itemized");
        const sched = result.federal.scheduleA;
        expect(sched === undefined).toBe(false);
        if (!sched) return;
        expect(sched.section68ReductionCents).toBeGreaterThan(0);

        const mapped = mapScheduleAFields(parsed, result);
        expect(mapped.divergence).toBeUndefined();
        expect(printedCents(mapped.text[SCHEDULE_A_FIELDS.line17Total])).toBe(result.federal.deductionCents);
        expect(mapped.continuations?.length).toBe(1);
        const continuation = mapped.continuations![0]!;
        expect(continuation.rows.length).toBe(2);
        expect(printedCents(continuation.rows[0]?.[1])).toBe(sched.itemizedBeforeSection68Cents);
        expect(printedCents(continuation.rows[1]?.[1])).toBe(-sched.section68ReductionCents);
        expect(printedCents(continuation.totalsRow?.[1])).toBe(result.federal.deductionCents);
        expect(continuation.totalChecks).toEqual([{ parentField: SCHEDULE_A_FIELDS.line17Total, columnIndex: 1 }]);
        expect(mapped.manualSteps.some((step) => step.code === "SCHEDULE_A_SECTION_68_LIMITATION")).toBe(true);

        const cleanIssues: Parameters<typeof reconcileSupportingForms>[2] = [];
        reconcileSupportingForms(result, { f1040sa: mapped }, cleanIssues, parsed);
        expect(cleanIssues).toEqual([]);

        const badContinuationIssues: Parameters<typeof reconcileSupportingForms>[2] = [];
        reconcileSupportingForms(
          result,
          { f1040sa: { ...mapped, continuations: [{ ...continuation, rows: [continuation.rows[0]!, [continuation.rows[1]![0]!, "0"]] }] } },
          badContinuationIssues,
          parsed,
        );
        expect(badContinuationIssues.some((issue) => issue.code === "continuation_total_mismatch")).toBe(true);

        const divergenceReasons = supportingFormDivergenceReasons(parsed, result, parsed);
        expect(divergenceReasons.some((r) => r.code === "SCHEDULE_A_TOTAL_MISMATCH")).toBe(false);
        const gate = evaluateExportGate(parsed, result, divergenceReasons);
        expect(gate.readiness.reasons.some((r) => r.code === "SCHEDULE_A_TOTAL_MISMATCH")).toBe(false);
        if (c.roundingMode === "wholeDollar" && c.filingStatus !== "hoh") {
          expect(gate.ok).toBe(true);
        }
      },
    });
  });

  it("reconciles the TY2026 $900,000 wages Section 68 case without SCHEDULE_A_TOTAL_MISMATCH", () => {
    const draft = makeReturn({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      wagesCents: 90_000_000,
      scheduleA: { stateAndLocalTaxesCents: 5_000_000, mortgageInterestCents: 3_000_000, charitableCashCents: 5_000_000 },
    });
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(parsed);
    expect(result.invariants).toEqual([]);
    expect(result.federal.scheduleA?.section68ReductionCents).toBeGreaterThan(0);
    const mapped = mapScheduleAFields(parsed, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.continuations?.length).toBe(1);
    expect(mapped.manualSteps.some((step) => step.code === "SCHEDULE_A_SECTION_68_LIMITATION")).toBe(true);
    const issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040sa: mapped }, issues, parsed);
    expect(issues).toEqual([]);
    const gate = evaluateExportGate(parsed, result, supportingFormDivergenceReasons(parsed, result, parsed));
    expect(gate.ok).toBe(true);
  });
});
