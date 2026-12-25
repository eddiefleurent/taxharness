import { describe, expect, it } from "vitest";
import { mapSchedule1AFields, SCHEDULE_1A_FIELDS } from "../../src/export/federal/f1040s1a-fields.js";
import { mapSchedule1A2026Fields, SCHEDULE_1A_2026_FIELDS } from "../../src/export/federal/f1040s1a-fields-2026.js";
import { mapSchedule8812Fields, SCHEDULE_8812_FIELDS } from "../../src/export/federal/f1040s8-fields.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => Math.round(dollars * 100);
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];
const roundLine = (cents: number, mode: RoundingMode) => (mode === "wholeDollar" ? Math.round(cents / 100) * 100 : cents);
const printed = (text: string | undefined) => Math.round(Number((text ?? "0").replaceAll(",", "")) * 100);
const CONFLICT = "TERRITORY_EXCLUSION_MAGI_CONFLICT";
const UNCONFIRMED = "TERRITORY_EXCLUSION_SOURCE_UNCONFIRMED";

function draftOf(overrides: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", employer: "Co", owner: "primary", box1WagesCents: d(80_000), box2FedWithheldCents: 0 }],
    federalDependentCredits: { dependents: [] },
    ...overrides,
  };
}

const childFacts = {
  dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
  primaryTin: "work_ssn" as const,
  specialSituations: false,
};

const codes = (draft: TaxReturnInputDraft) => calculateReturn(draft).warnings.map((w) => w.code);

function schedule1ALines(draft: TaxReturnInputDraft) {
  const result = calculateReturn(draft);
  const input = TaxReturnInputSchema.parse(draft);
  const is2026 = draft.taxYear === 2026;
  const mapped = is2026 ? mapSchedule1A2026Fields(input, result) : mapSchedule1AFields(input, result);
  const F = is2026 ? SCHEDULE_1A_2026_FIELDS : SCHEDULE_1A_FIELDS;
  const issues: ExportReconciliationIssue[] = [];
  reconcileSupportingForms(result, { f1040s1a: mapped }, issues, input);
  return {
    issues,
    line1: printed(mapped.text[F.line1Agi]),
    line2a: printed(mapped.text[F.line2aPuertoRicoExclusion]),
    line2b: printed(mapped.text[F.line2bForm2555Exclusion]),
    line2c: printed(mapped.text[F.line2cForm2555HousingDeduction]),
    line2d: printed(mapped.text[F.line2dForm4563Exclusion]),
    line2e: printed(mapped.text[F.line2eTotalAdjustments]),
    line3: printed(mapped.text[F.line3Magi]),
  };
}

describe("Territory income exclusions on Schedule 1-A and Schedule 8812", () => {
  it("foots exported Schedule 1-A lines 1 through 3 with Puerto Rico, Form 2555, and Form 4563 exclusions", () => {
    runProperty({
      name: "Schedule 1-A Part I printed line-sum oracle",
      runs: 80,
      baseSeed: 0x9310_0101,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        mode: rng.pick(MODES),
        prCents: rng.pick([0, rng.int(d(1_000), d(20_000))]),
        samoaCents: rng.pick([0, rng.int(d(1_000), d(20_000))]),
        feieCents: rng.pick([0, rng.int(d(1_000), d(10_000))]),
      }),
      check: ({ taxYear, mode, prCents, samoaCents, feieCents }) => {
        const lines = schedule1ALines(
          draftOf({
            taxYear,
            roundingMode: mode,
            obbbDeductions: { qualifiedTipsCents: d(5_000) },
            federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: prCents, form4563ExclusionCents: samoaCents },
            ...(feieCents > 0 && { scheduleA: { foreignEarnedIncomeExclusionCents: feieCents } }),
          }),
        );
        expect(lines.line2a).toBe(roundLine(prCents, mode));
        expect(lines.line2b).toBe(roundLine(feieCents, mode));
        expect(lines.line2d).toBe(roundLine(samoaCents, mode));
        expect(lines.line2e).toBe(lines.line2a + lines.line2b + lines.line2c + lines.line2d);
        expect(lines.line3).toBe(lines.line1 + lines.line2e);
        expect(lines.issues).toEqual([]);
      },
    });
  });

  it("reports a Schedule 1-A line 2e that drops the territory exclusion", () => {
    const draft = draftOf({
      obbbDeductions: { qualifiedTipsCents: d(5_000) },
      federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: d(10_000) },
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(draft);
    const mapped = mapSchedule1AFields(input, result);
    const text = { ...mapped.text, [SCHEDULE_1A_FIELDS.line2eTotalAdjustments]: "0.00" };
    const issues: ExportReconciliationIssue[] = [];
    reconcileSupportingForms(result, { f1040s1a: { ...mapped, text } }, issues, input);
    expect(issues.map((i) => i.field)).toContain(SCHEDULE_1A_FIELDS.line2eTotalAdjustments);
  });

  it("never prints an unattributed possession exclusion as Puerto Rico or Form 4563 income", () => {
    runProperty({
      name: "Unattributed possession exclusion labeling oracle",
      runs: 60,
      baseSeed: 0x9310_0102,
      generate: (rng) => ({
        mode: rng.pick(MODES),
        source: rng.pick(["scheduleA", "form8582"] as const),
        possessionCents: rng.int(d(1_000), d(40_000)),
      }),
      check: ({ mode, source, possessionCents }) => {
        const possession = { possessionIncomeExclusionCents: possessionCents };
        const draft = draftOf({
          roundingMode: mode,
          obbbDeductions: { qualifiedTipsCents: d(5_000) },
          federalDependentCredits: childFacts,
          ...(source === "scheduleA" ? { scheduleA: possession } : { form8582MagiAdjustments: possession }),
        });
        const result = calculateReturn(draft);
        const { text } = mapSchedule8812Fields(result.federal);
        const total = roundLine(possessionCents, mode);
        expect(printed(text[SCHEDULE_8812_FIELDS["2a"]])).toBe(0);
        expect(printed(text[SCHEDULE_8812_FIELDS["2c"]])).toBe(0);
        expect(printed(text[SCHEDULE_8812_FIELDS["2d"]])).toBe(total);
        expect(printed(text[SCHEDULE_8812_FIELDS[3]])).toBe(d(80_000) + total);
        const s1a = schedule1ALines(draft);
        expect([s1a.line2a, s1a.line2d, s1a.line2e]).toEqual([0, 0, total]);
        expect(s1a.line3).toBe(s1a.line1 + total);

        const reasons = (input: TaxReturnInputDraft) => buildFilingPlan(input, calculateReturn(input)).blockingReasons.map((r) => r.code);
        expect(reasons(draft)).toContain(UNCONFIRMED);
        expect(reasons({ ...draft, reviewedWarnings: [UNCONFIRMED] })).not.toContain(UNCONFIRMED);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("asks for the territory source only when a filed schedule itemizes it", () => {
    const scheduleA = { possessionIncomeExclusionCents: d(10_000) };
    expect(codes(draftOf({ scheduleA }))).not.toContain(UNCONFIRMED);
    expect(codes(draftOf({ scheduleA, obbbDeductions: { qualifiedTipsCents: d(1_000) } }))).toContain(UNCONFIRMED);
    expect(codes(draftOf({ scheduleA, federalDependentCredits: childFacts }))).toContain(UNCONFIRMED);
    const samoa = { ...childFacts, form4563ExclusionCents: d(10_000) };
    expect(codes(draftOf({ scheduleA, federalDependentCredits: samoa }))).not.toContain(UNCONFIRMED);
    const conflicting = codes(draftOf({ scheduleA, federalDependentCredits: { ...childFacts, form4563ExclusionCents: d(4_000) } }));
    expect(conflicting).toContain(CONFLICT);
    expect(conflicting).not.toContain(UNCONFIRMED);
  });

  it("accepts whole-dollar territory entries whose exact amounts agree", () => {
    const cases = [
      { each: 10_000.5, exact: 20_001, itemized: 20_002 },
      { each: 10_000.4, exact: 20_000.8, itemized: 20_000 },
    ];
    for (const { each, exact, itemized } of cases) {
      const territory = {
        roundingMode: "wholeDollar" as const,
        obbbDeductions: { qualifiedTipsCents: d(5_000) },
        federalDependentCredits: { ...childFacts, puertoRicoExcludedIncomeCents: d(each), form4563ExclusionCents: d(each) },
      };
      for (const other of [
        { scheduleA: { possessionIncomeExclusionCents: d(exact) } },
        { form8582MagiAdjustments: { possessionIncomeExclusionCents: d(exact) } },
        { scheduleA: { possessionIncomeExclusionCents: d(itemized) } },
      ]) {
        const draft = draftOf({ ...territory, ...other });
        const result = calculateReturn(draft);
        const found = result.warnings.map((w) => w.code);
        expect(found).not.toContain(CONFLICT);
        expect(found).not.toContain(UNCONFIRMED);
        const lines = result.federal.dependentCredits.schedule8812?.lines;
        expect(lines?.["2a"]).toBe(d(itemized / 2));
        expect(lines?.["2c"]).toBe(d(itemized / 2));
        expect(lines?.["2d"]).toBe(d(itemized));
        const s1a = schedule1ALines(draft);
        expect(s1a.line2e).toBe(d(itemized));
        expect(s1a.issues).toEqual([]);
      }
      const misreported = draftOf({ ...territory, scheduleA: { possessionIncomeExclusionCents: d(itemized + 5) } });
      expect(codes(misreported)).toContain(CONFLICT);
    }
  });
});
