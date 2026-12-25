import { describe, expect, it } from "vitest";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS, scheduleTwoTriggered } from "../../src/export/federal/f1040s2-fields.js";
import { mapSchedule22026Fields, SCHEDULE_2_2026_FIELDS } from "../../src/export/federal/f1040s2-fields-2026.js";
import { mapScheduleHFields, SCHEDULE_H_FIELDS, scheduleHTriggered } from "../../src/export/federal/f1040sh-fields.js";
import { d } from "../../src/tax/core/params-years.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { scheduleTwoPartTwoTaxCents } from "../../src/tax/family-filing-readiness.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const parseDollarsToCents = (text: string | undefined): number => Math.round(Number((text ?? "").replace(/,/g, "")) * 100);

const YEARS: readonly TaxReturnInputDraft["taxYear"][] = [2022, 2023, 2024, 2025, 2026];
const SS_THRESHOLDS: Record<TaxReturnInputDraft["taxYear"], number> = {
  2022: d(2_400),
  2023: d(2_600),
  2024: d(2_700),
  2025: d(2_800),
  2026: d(3_000),
};

function roundIndependent(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  return Math.floor((cents + 50) / 100) * 100;
}

function applyBpsIndependent(baseCents: number, bps: number, mode: RoundingMode): number {
  if (mode === "cents") {
    return Number((BigInt(baseCents) * BigInt(bps) + 5_000n) / 10_000n);
  }
  return Number(((BigInt(baseCents) * BigInt(bps) + 500_000n) / 1_000_000n) * 100n);
}

function base(
  taxYear: TaxReturnInputDraft["taxYear"],
  roundingMode: RoundingMode,
  scheduleH: TaxReturnInputDraft["scheduleH"],
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "mfj",
    roundingMode,
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(60_000), box2FedWithheldCents: 0 }],
    scheduleH,
  };
}

describe("Schedule H employer-level FUTA threshold (IRC 3306(a)(3))", () => {
  it("property: evaluates the $1,000 quarterly FUTA threshold across all household employees combined with per-employee $7,000 caps", () => {
    const cap = d(7_000);
    const quarterThreshold = d(1_000);
    const annualGuaranteed = d(4_000);
    const runH = (taxYear: TaxReturnInputDraft["taxYear"], mode: RoundingMode, scheduleH: TaxReturnInputDraft["scheduleH"]) => {
      const res = calculateReturn(base(taxYear, mode, scheduleH));
      expect(res.invariants).toEqual([]);
      return res;
    };
    runProperty({
      name: "schedule-h-employer-level-futa-threshold",
      runs: 50,
      baseSeed: 0x5c80_0001,
      generate: (rng) => {
        const taxYear = YEARS[rng.int(0, YEARS.length - 1)] ?? 2025;
        const mode: RoundingMode = rng.bool() ? "wholeDollar" : "cents";
        const q1 = rng.cents(100, 999);
        const q2 = rng.cents(100, 999);
        const w1 = q1 + rng.cents(0, 9_000);
        const w2 = q2 + rng.cents(0, 2_000);
        const ann1 = rng.cents(200, 3_200);
        const ann2 = rng.cents(200, 3_200);
        const highW = rng.cents(4_000, 12_000);
        const highQ = rng.cents(1_000, 3_000);
        const lowW = rng.cents(200, 900);
        const lowQ = Math.min(lowW, rng.cents(100, 800));
        const creditBps = [540, 450, 420, 270][rng.int(0, 3)] ?? 540;
        return { taxYear, mode, q1, q2, w1, w2, ann1, ann2, highW, highQ, lowW, lowQ, creditBps };
      },
      check: ({ taxYear, mode, q1, q2, w1, w2, ann1, ann2, highW, highQ, lowW, lowQ, creditBps }) => {
        const lq1 = roundIndependent(q1, mode);
        const lq2 = roundIndependent(q2, mode);
        const lw1 = roundIndependent(w1, mode);
        const lw2 = roundIndependent(w2, mode);
        const lAnn1 = roundIndependent(ann1, mode);
        const lAnn2 = roundIndependent(ann2, mode);
        const lHighW = roundIndependent(highW, mode);
        const lLowW = roundIndependent(lowW, mode);

        const combinedRes = runH(taxYear, mode, {
          cashWagesCents: w1 + w2,
          stateUnemploymentCreditRateBps: creditBps,
          employees: [
            { cashWagesCents: w1, maxQuarterlyWagesCents: q1 },
            { cashWagesCents: w2, maxQuarterlyWagesCents: q2 },
          ],
        });
        const combined = combinedRes.federal.scheduleH;
        const met = lq1 + lq2 >= quarterThreshold;
        const expectedTaxable = met ? Math.min(lw1, cap) + Math.min(lw2, cap) : 0;
        const expectedRateBps = 600 - Math.min(creditBps, 540);
        const expectedTax = applyBpsIndependent(expectedTaxable, expectedRateBps, mode);
        expect(combined?.thresholdCents).toBe(SS_THRESHOLDS[taxYear]);
        expect(combined?.futaTaxableWagesCents).toBe(expectedTaxable);
        expect(combined?.futaNetRateBps).toBe(expectedRateBps);
        expect(combined?.futaTaxCents).toBe(expectedTax);
        expect(combined?.futaQuarterlyExempt).toBe(!met);
        expect(combinedRes.warnings.some((w) => w.code === "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")).toBe(false);

        const annualRes = runH(taxYear, mode, {
          cashWagesCents: ann1 + ann2,
          employees: [{ cashWagesCents: ann1 }, { cashWagesCents: ann2 }],
        });
        const annualSum = lAnn1 + lAnn2;
        const annualMet = annualSum >= quarterThreshold;
        expect(annualRes.federal.scheduleH?.futaTaxableWagesCents).toBe(annualMet ? Math.min(lAnn1, cap) + Math.min(lAnn2, cap) : 0);
        expect(annualRes.federal.scheduleH?.futaQuarterlyExempt).toBe(!annualMet);
        expect(annualRes.warnings.some((w) => w.code === "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")).toBe(
          annualSum >= quarterThreshold && annualSum < annualGuaranteed,
        );

        const singleAnnualRes = runH(taxYear, mode, { cashWagesCents: ann1 });
        expect(singleAnnualRes.federal.scheduleH?.futaTaxableWagesCents).toBe(lAnn1 >= quarterThreshold ? Math.min(lAnn1, cap) : 0);
        expect(singleAnnualRes.federal.scheduleH?.futaQuarterlyExempt).toBe(lAnn1 < quarterThreshold);
        expect(singleAnnualRes.warnings.some((w) => w.code === "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")).toBe(
          lAnn1 >= quarterThreshold && lAnn1 < annualGuaranteed,
        );

        const partialQ = runH(taxYear, mode, {
          cashWagesCents: w1 + lowW,
          employees: [{ cashWagesCents: w1, maxQuarterlyWagesCents: q1 }, { cashWagesCents: lowW }],
        }).federal.scheduleH;
        const partialMet = lq1 + lLowW >= quarterThreshold;
        expect(partialQ?.futaTaxableWagesCents).toBe(partialMet ? Math.min(lw1, cap) + Math.min(lLowW, cap) : 0);
        expect(partialQ?.futaQuarterlyExempt).toBe(!partialMet);

        const cross = runH(taxYear, mode, {
          cashWagesCents: highW + lowW,
          employees: [
            { cashWagesCents: highW, maxQuarterlyWagesCents: highQ },
            { cashWagesCents: lowW, maxQuarterlyWagesCents: lowQ },
          ],
        }).federal.scheduleH;
        expect(cross?.futaTaxableWagesCents).toBe(Math.min(lHighW, cap) + Math.min(lLowW, cap));
        expect(cross?.futaQuarterlyExempt).toBe(false);

        const legacyEmployeeFalse = runH(taxYear, mode, {
          cashWagesCents: w1 + w2,
          employees: [
            { cashWagesCents: w1, maxQuarterlyWagesCents: q1, futaApplies: false },
            { cashWagesCents: w2, maxQuarterlyWagesCents: q2, futaApplies: false },
          ],
        }).federal.scheduleH;
        expect(legacyEmployeeFalse?.futaTaxableWagesCents).toBe(expectedTaxable);
        expect(legacyEmployeeFalse?.futaQuarterlyExempt).toBe(!met);

        const suppressed = runH(taxYear, mode, {
          cashWagesCents: highW + lowW,
          futaApplies: false,
          employees: [
            { cashWagesCents: highW, maxQuarterlyWagesCents: highQ, futaApplies: true },
            { cashWagesCents: lowW, maxQuarterlyWagesCents: lowQ },
          ],
        }).federal.scheduleH;
        expect(suppressed?.futaTaxableWagesCents).toBe(0);
        expect(suppressed?.futaQuarterlyExempt).toBe(true);

        const priorYearTriggered = runH(taxYear, mode, {
          cashWagesCents: lowW + d(300),
          futaApplies: true,
          employees: [
            { cashWagesCents: lowW, maxQuarterlyWagesCents: d(200), futaApplies: false },
            { cashWagesCents: d(300), maxQuarterlyWagesCents: d(200), futaApplies: false },
          ],
        });
        expect(priorYearTriggered.federal.scheduleH?.futaTaxableWagesCents).toBe(Math.min(lLowW, cap) + d(300));
        expect(priorYearTriggered.federal.scheduleH?.futaQuarterlyExempt).toBe(false);
        expect(priorYearTriggered.warnings.some((w) => w.code === "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")).toBe(false);

        const empFlag = runH(taxYear, mode, {
          cashWagesCents: lowW + d(300),
          employees: [
            { cashWagesCents: lowW, maxQuarterlyWagesCents: d(200), futaApplies: true },
            { cashWagesCents: d(300), maxQuarterlyWagesCents: d(200) },
          ],
        }).federal.scheduleH;
        expect(empFlag?.futaTaxableWagesCents).toBe(Math.min(lLowW, cap) + d(300));

        const overrideBelow = runH(taxYear, mode, {
          cashWagesCents: highW + lowW,
          maxQuarterlyFutaWagesCents: d(999),
          employees: [
            { cashWagesCents: highW, maxQuarterlyWagesCents: highQ },
            { cashWagesCents: lowW, maxQuarterlyWagesCents: lowQ },
          ],
        }).federal.scheduleH;
        expect(overrideBelow?.futaTaxableWagesCents).toBe(0);
        expect(overrideBelow?.futaQuarterlyExempt).toBe(true);

        const overrideAbove = runH(taxYear, mode, {
          cashWagesCents: w1 + lowW,
          maxQuarterlyFutaWagesCents: quarterThreshold,
          employees: [
            { cashWagesCents: w1, maxQuarterlyWagesCents: d(400) },
            { cashWagesCents: lowW, maxQuarterlyWagesCents: d(400) },
          ],
        }).federal.scheduleH;
        expect(overrideAbove?.futaTaxableWagesCents).toBe(Math.min(lw1, cap) + Math.min(lLowW, cap));
        expect(overrideAbove?.futaQuarterlyExempt).toBe(false);

        const exemptWithQuarterly = runH(taxYear, mode, {
          cashWagesCents: d(4_800) + lowW,
          employees: [
            { cashWagesCents: d(4_800), futaWagesCents: 0, maxQuarterlyWagesCents: d(1_200) },
            { cashWagesCents: lowW, futaWagesCents: lowW, maxQuarterlyWagesCents: lowQ },
          ],
        });
        expect(exemptWithQuarterly.federal.scheduleH?.futaTaxableWagesCents).toBe(0);
        expect(exemptWithQuarterly.federal.scheduleH?.futaQuarterlyExempt).toBe(true);
        expect(exemptWithQuarterly.warnings.some((w) => w.code === "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")).toBe(false);

        const exemptAnnualOnly = runH(taxYear, mode, {
          cashWagesCents: d(5_000) + lowW,
          employees: [
            { cashWagesCents: d(5_000), futaWagesCents: 0 },
            { cashWagesCents: lowW, futaWagesCents: lowW },
          ],
        });
        expect(exemptAnnualOnly.federal.scheduleH?.futaTaxableWagesCents).toBe(0);
        expect(exemptAnnualOnly.federal.scheduleH?.futaQuarterlyExempt).toBe(true);
        expect(exemptAnnualOnly.warnings.some((w) => w.code === "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")).toBe(false);
      },
    });
  });

  it("applies conservative FUTA with advisory warning for annual-only $1,000-$3,999.99 wages and clears warning once quarterly max is supplied", () => {
    const seasonalDraft = base(2025, "cents", { cashWagesCents: d(1_500) });
    const seasonal = calculateReturn(seasonalDraft);
    expect(seasonal.federal.scheduleH?.futaTaxableWagesCents).toBe(d(1_500));
    expect(seasonal.federal.scheduleH?.futaTaxCents).toBe(900);
    expect(seasonal.warnings.some((w) => w.code === "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")).toBe(true);
    expect(warningReadinessPolicy("SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")?.disposition).toBe("advisory");
    expect(filingReadiness(TaxReturnInputSchema.parse(seasonalDraft), seasonal).reasons.map((r) => r.code)).not.toContain(
      "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY",
    );

    const yearRoundUnqualified = calculateReturn(
      base(2025, "cents", { cashWagesCents: d(1_200), employees: [{ cashWagesCents: d(600) }, { cashWagesCents: d(600) }] }),
    );
    expect(yearRoundUnqualified.federal.scheduleH?.futaTaxableWagesCents).toBe(d(1_200));
    expect(yearRoundUnqualified.warnings.some((w) => w.code === "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")).toBe(true);

    const yearRoundWithQuarter = calculateReturn(
      base(2025, "cents", {
        cashWagesCents: d(1_200),
        maxQuarterlyFutaWagesCents: d(300),
        employees: [{ cashWagesCents: d(600) }, { cashWagesCents: d(600) }],
      }),
    );
    expect(yearRoundWithQuarter.federal.scheduleH?.futaTaxableWagesCents).toBe(0);
    expect(yearRoundWithQuarter.warnings.some((w) => w.code === "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")).toBe(false);

    const guaranteedAnnual = calculateReturn(
      base(2025, "cents", { cashWagesCents: d(4_000), employees: [{ cashWagesCents: d(2_000) }, { cashWagesCents: d(2_000) }] }),
    );
    expect(guaranteedAnnual.federal.scheduleH?.futaTaxableWagesCents).toBe(d(4_000));
    expect(guaranteedAnnual.warnings.some((w) => w.code === "SCHEDULE_H_FUTA_ANNUAL_TOTALS_ONLY")).toBe(false);

    const exemptSpouseWithQuarter = calculateReturn(
      base(2025, "cents", {
        cashWagesCents: d(6_000),
        employees: [
          { cashWagesCents: d(4_800), futaWagesCents: 0, maxQuarterlyWagesCents: d(1_200) },
          { cashWagesCents: d(1_200), maxQuarterlyWagesCents: d(300) },
        ],
      }),
    ).federal.scheduleH;
    expect(exemptSpouseWithQuarter?.futaTaxableWagesCents).toBe(0);
    expect(exemptSpouseWithQuarter?.futaQuarterlyExempt).toBe(true);

    const legacyFalseTriggered = calculateReturn(
      base(2025, "cents", {
        cashWagesCents: d(2_400),
        employees: [
          { cashWagesCents: d(1_200), maxQuarterlyWagesCents: d(600), futaApplies: false },
          { cashWagesCents: d(1_200), maxQuarterlyWagesCents: d(600), futaApplies: false },
        ],
      }),
    ).federal.scheduleH;
    expect(legacyFalseTriggered?.futaTaxableWagesCents).toBe(d(2_400));
    expect(legacyFalseTriggered?.futaQuarterlyExempt).toBe(false);
  });

  it("exports Schedule H Question C and propagates employer-level FUTA tax to Schedule 2 for 2025 and 2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      const draft = base(taxYear, "cents", {
        cashWagesCents: d(1_200),
        employees: [
          { cashWagesCents: d(600), maxQuarterlyWagesCents: d(600) },
          { cashWagesCents: d(600), maxQuarterlyWagesCents: d(600) },
        ],
      });
      const result = calculateReturn(draft);
      const parsed = TaxReturnInputSchema.parse(draft);
      expect(result.invariants).toEqual([]);
      expect(result.federal.scheduleH?.socialSecurityMedicareExempt).toBe(true);
      expect(result.federal.scheduleH?.futaTaxableWagesCents).toBe(d(1_200));
      expect(result.federal.scheduleH?.futaTaxCents).toBe(720);
      expect(result.federal.scheduleH?.totalTaxCents).toBe(720);
      expect(scheduleHTriggered(parsed, result)).toBe(true);
      expect(scheduleTwoTriggered(parsed, result)).toBe(true);
      expect(scheduleTwoPartTwoTaxCents(result.federal)).toBe(720);
      const sh = mapScheduleHFields(parsed, result);
      expect(sh.divergence).toBeUndefined();
      expect(sh.checkboxes[SCHEDULE_H_FIELDS.questionANo]).toBe(true);
      expect(sh.checkboxes[SCHEDULE_H_FIELDS.questionBNo]).toBe(true);
      expect(sh.checkboxes[SCHEDULE_H_FIELDS.questionCYes]).toBe(true);
      expect(parseDollarsToCents(sh.text[SCHEDULE_H_FIELDS.line20FutaWages])).toBe(d(1_200));
      expect(parseDollarsToCents(sh.text[SCHEDULE_H_FIELDS.line24FutaTax])).toBe(720);
      expect(parseDollarsToCents(sh.text[SCHEDULE_H_FIELDS.line26TotalTax])).toBe(720);
      const s2 = taxYear === 2026 ? mapSchedule22026Fields(parsed, result) : mapSchedule2Fields(parsed, result);
      expect(s2.divergence).toBeUndefined();
      const s2Field =
        taxYear === 2026 ? SCHEDULE_2_2026_FIELDS.line17aHouseholdEmploymentTaxes : SCHEDULE_2_FIELDS.line9HouseholdEmploymentTaxes;
      expect(parseDollarsToCents(s2.text[s2Field])).toBe(720);
      expect(
        parseDollarsToCents(
          s2.text[taxYear === 2026 ? SCHEDULE_2_2026_FIELDS.line21TotalOtherTaxes : SCHEDULE_2_FIELDS.line21TotalOtherTaxes],
        ),
      ).toBe(720);
    }
  });
});
