import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
import { HsaFields } from "../../src/ui/review/BreakAdjustmentSections.js";
import { clearSpouseHsaAmounts } from "../../src/ui/review/break-edits.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const dollars = (n: number): number => n * 100;

const SUPPORTED_YEARS = [2025, 2026] as const;
const NON_JOINT_MODES: readonly { filingStatus: FilingStatus; qualifyingSurvivingSpouse?: boolean }[] = [
  { filingStatus: "single" },
  { filingStatus: "mfs" },
  { filingStatus: "hoh" },
  { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
];

const SPOUSE_HSA_FIELDS = [
  "spouseDirectContributionsCents",
  "spousePriorYearExcessHsaCents",
  "spouseLastMonthRuleFailureCents",
  "spouseQhfdFailureCents",
] as const;

type HardBlockingScenarioCode =
  | "IRA_SPOUSE_IGNORED_NON_JOINT"
  | "QCD_SPOUSE_IGNORED_NON_JOINT"
  | "FORM_4562_COST_SEG_BASIS_EXCEEDED"
  | "PASS_THROUGH_K1_SE_NOT_PARTNERSHIP"
  | "SPOUSE_HSA_ON_NON_JOINT_RETURN";

const HARD_BLOCKING_CODES: readonly HardBlockingScenarioCode[] = [
  "IRA_SPOUSE_IGNORED_NON_JOINT",
  "QCD_SPOUSE_IGNORED_NON_JOINT",
  "FORM_4562_COST_SEG_BASIS_EXCEEDED",
  "PASS_THROUGH_K1_SE_NOT_PARTNERSHIP",
  "SPOUSE_HSA_ON_NON_JOINT_RETURN",
];

function makeBaseReturn(taxYear: 2025 | 2026, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return cleanReturn({ taxYear, state: "none", ...overrides });
}

const renderHsaEditor = (input: TaxReturnInputDraft, result: TaxCalculationResult): string =>
  renderToStaticMarkup(createElement(HsaFields, { input, result, onChange: () => undefined }));

describe("contradictory federal inputs and non-joint spouse HSA readiness guards", () => {
  it("property: all five hard-blocking contradictory federal paths stay draft on TY2025 and TY2026 even with reviewedWarnings", () => {
    runProperty({
      name: "contradictory-federal-hard-blockers-2025-2026",
      runs: 80,
      baseSeed: 0x4562_2026,
      generate: (rng) => ({
        taxYear: rng.pick(SUPPORTED_YEARS),
        code: rng.pick(HARD_BLOCKING_CODES),
        amountCents: rng.cents(500, 6_000),
        k1Form: rng.pick(["1120S", "1041"] as const),
        hsaField: rng.pick(SPOUSE_HSA_FIELDS),
      }),
      check: ({ taxYear, code, amountCents, k1Form, hsaField }) => {
        expect(warningReadinessPolicy(code)?.disposition).toBe("blocking");

        let conflicting: TaxReturnInputDraft;
        let resolved: TaxReturnInputDraft;

        if (code === "IRA_SPOUSE_IGNORED_NON_JOINT") {
          conflicting = makeBaseReturn(taxYear, {
            iraDeduction: {
              primary: { traditionalContributionCents: dollars(2_000) },
              spouse: { traditionalContributionCents: amountCents },
            },
          });
          resolved = makeBaseReturn(taxYear, { iraDeduction: { primary: { traditionalContributionCents: dollars(2_000) } } });
        } else if (code === "QCD_SPOUSE_IGNORED_NON_JOINT") {
          conflicting = makeBaseReturn(taxYear, { qcd: { spouse: { distributionCents: amountCents, age70HalfOrOlder: true } } });
          resolved = makeBaseReturn(taxYear);
        } else if (code === "FORM_4562_COST_SEG_BASIS_EXCEEDED") {
          const buildingBasisCents = dollars(200_000);
          conflicting = makeBaseReturn(taxYear, {
            scheduleEProperties: [{ name: "Rental A", rentsReceivedCents: dollars(24_000) }],
            form4562: {
              assets: [
                {
                  activity: "scheduleE",
                  activityIndex: 0,
                  description: "Rental Building",
                  costBasisCents: buildingBasisCents,
                  placedInServiceDate: `${taxYear}-01-15`,
                  acquisitionDate: `${taxYear}-01-15`,
                  recoveryPeriodYears: 27.5,
                  bonusEligible: false,
                  costSegregation: {
                    studyCompleted: true,
                    fiveYearCents: dollars(120_000),
                    sevenYearCents: dollars(60_000),
                    fifteenYearCents: dollars(20_000) + amountCents,
                  },
                },
              ],
            },
          });
          resolved = makeBaseReturn(taxYear, {
            scheduleEProperties: [{ name: "Rental A", rentsReceivedCents: dollars(24_000) }],
            form4562: {
              assets: [
                {
                  activity: "scheduleE",
                  activityIndex: 0,
                  description: "Rental Building",
                  costBasisCents: buildingBasisCents,
                  placedInServiceDate: `${taxYear}-01-15`,
                  acquisitionDate: `${taxYear}-01-15`,
                  recoveryPeriodYears: 27.5,
                  bonusEligible: false,
                  costSegregation: {
                    studyCompleted: true,
                    fiveYearCents: dollars(30_000),
                    sevenYearCents: dollars(20_000),
                    fifteenYearCents: dollars(10_000),
                  },
                },
              ],
            },
          });
        } else if (code === "PASS_THROUGH_K1_SE_NOT_PARTNERSHIP") {
          conflicting = makeBaseReturn(taxYear, {
            scheduleK1s: [
              {
                id: "k1-non-partnership",
                entityName: "Non Partnership Entity",
                form: k1Form,
                materialParticipation: true,
                ordinaryBusinessCents: dollars(30_000),
                selfEmploymentEarningsCents: amountCents,
              },
            ],
          });
          resolved = makeBaseReturn(taxYear, {
            scheduleK1s: [
              {
                id: "k1-non-partnership",
                entityName: "Non Partnership Entity",
                form: k1Form,
                materialParticipation: true,
                ordinaryBusinessCents: dollars(30_000),
                selfEmploymentEarningsCents: 0,
              },
            ],
          });
        } else {
          conflicting = makeBaseReturn(taxYear, {
            hsa: { coverage: "self", directContributionsCents: dollars(1_000), [hsaField]: amountCents },
          });
          resolved = makeBaseReturn(taxYear, { hsa: { coverage: "self", directContributionsCents: dollars(1_000) } });
        }

        const result = calculateReturn(conflicting);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.map((w) => w.code)).toContain(code);

        const readiness = filingReadiness(conflicting, result);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.map((r) => r.code)).toContain(code);
        expect(evaluateExportGate(conflicting, result).ok).toBe(false);

        const attemptedBypass: TaxReturnInputDraft = { ...conflicting, reviewedWarnings: [code] };
        const bypassReadiness = filingReadiness(attemptedBypass, result);
        expect(bypassReadiness.status).toBe("draft");
        expect(bypassReadiness.reasons.map((r) => r.code)).toContain(code);
        expect(evaluateExportGate(attemptedBypass, result).ok).toBe(false);

        const resolvedResult = calculateReturn(resolved);
        expect(resolvedResult.invariants).toEqual([]);
        expect(resolvedResult.warnings.map((w) => w.code)).not.toContain(code);
        expect(filingReadiness(resolved, resolvedResult).status).toBe("ready");
      },
    });
  });

  it("property: every zeroed spouse HSA field blocks all non-joint filing statuses and passes MFJ", () => {
    runProperty({
      name: "spouse-hsa-non-joint-guard-all-four-fields",
      runs: 60,
      baseSeed: 0x8889_2026,
      generate: (rng) => ({
        taxYear: rng.pick(SUPPORTED_YEARS),
        mode: rng.pick(NON_JOINT_MODES),
        field: rng.pick(SPOUSE_HSA_FIELDS),
        amountCents: rng.cents(100, 4_000),
      }),
      check: ({ taxYear, mode, field, amountCents }) => {
        const hsa = { coverage: "self" as const, directContributionsCents: dollars(500), [field]: amountCents };
        const nonJoint = makeBaseReturn(taxYear, {
          filingStatus: mode.filingStatus,
          ...(mode.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
          hsa,
        });
        const nonJointResult = calculateReturn(nonJoint);
        expect(nonJointResult.invariants).toEqual([]);
        expect(nonJointResult.warnings.map((w) => w.code)).toContain("SPOUSE_HSA_ON_NON_JOINT_RETURN");
        const readiness = filingReadiness(nonJoint, nonJointResult);
        expect(readiness.status).toBe("draft");
        expect(readiness.reasons.map((r) => r.code)).toContain("SPOUSE_HSA_ON_NON_JOINT_RETURN");
        expect(filingReadiness({ ...nonJoint, reviewedWarnings: ["SPOUSE_HSA_ON_NON_JOINT_RETURN"] }, nonJointResult).status).toBe("draft");

        const mfj = makeBaseReturn(taxYear, { filingStatus: "mfj", hsa });
        const mfjResult = calculateReturn(mfj);
        expect(mfjResult.invariants).toEqual([]);
        expect(mfjResult.warnings.map((w) => w.code)).not.toContain("SPOUSE_HSA_ON_NON_JOINT_RETURN");
      },
    });
  });

  it("property: joint-to-non-joint spouse HSA amounts are removable in the Workbench without changing any tax cents", () => {
    runProperty({
      name: "spouse-hsa-stranded-amounts-removable",
      runs: 60,
      baseSeed: 0x8889_c1ea,
      generate: (rng) => ({
        taxYear: rng.pick(SUPPORTED_YEARS),
        mode: rng.pick(NON_JOINT_MODES),
        field: rng.pick(SPOUSE_HSA_FIELDS),
        extraField: rng.pick(SPOUSE_HSA_FIELDS),
        amountCents: rng.cents(100, 4_000),
        directCents: rng.cents(100, 2_000),
      }),
      check: ({ taxYear, mode, field, extraField, amountCents, directCents }) => {
        const primary = { coverage: "self" as const, directContributionsCents: directCents };
        const joint = makeBaseReturn(taxYear, {
          filingStatus: "mfj",
          hsa: { ...primary, [field]: amountCents, [extraField]: amountCents },
        });
        const switched: TaxReturnInputDraft = {
          ...joint,
          filingStatus: mode.filingStatus,
          ...(mode.qualifyingSurvivingSpouse ? { qualifyingSurvivingSpouse: true } : {}),
          spouseItemizes: false,
          ncQualifyingChildCount: 1,
        };
        const blocked = calculateReturn(switched);
        expect(filingReadiness(switched, blocked).status).toBe("draft");
        expect(renderHsaEditor(switched, blocked)).toContain("breaks-hsa-clear-spouse");

        const cleared = clearSpouseHsaAmounts(switched);
        expect(cleared.hsa).toEqual({ ...switched.hsa, [field]: undefined, [extraField]: undefined });
        for (const key of SPOUSE_HSA_FIELDS) expect(cleared.hsa?.[key] ?? 0).toBe(0);
        const result = calculateReturn(cleared);
        expect(result.federal.totalTaxCents).toBe(blocked.federal.totalTaxCents);
        expect(result.federal.agiCents).toBe(blocked.federal.agiCents);
        expect(filingReadiness(cleared, result).status).toBe("ready");
        expect(evaluateExportGate(cleared, result).ok).toBe(true);
        expect(renderHsaEditor(cleared, result)).not.toContain("breaks-hsa-clear-spouse");
        expect(renderHsaEditor(joint, calculateReturn(joint))).not.toContain("breaks-hsa-clear-spouse");
      },
    });
  });

  it("property: IRA_WORKPLACE_PLAN_CONFLICT is draft by default and transitions to ready when reviewed on TY2025 and TY2026", () => {
    runProperty({
      name: "ira-workplace-plan-conflict-confirmable-2025-2026",
      runs: 40,
      baseSeed: 0x1a13_2026,
      generate: (rng) => ({
        taxYear: rng.pick(SUPPORTED_YEARS),
        wagesCents: rng.cents(50_000, 120_000),
        contributionCents: rng.cents(1_000, 7_000),
      }),
      check: ({ taxYear, wagesCents, contributionCents }) => {
        expect(warningReadinessPolicy("IRA_WORKPLACE_PLAN_CONFLICT")?.disposition).toBe("confirmable");
        const draft = makeBaseReturn(taxYear, {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme Corp",
              state: "",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: Math.trunc(wagesCents * 0.3),
              box3SsWagesCents: wagesCents,
              box13: { retirementPlan: true },
            },
          ],
          iraDeduction: { primary: { traditionalContributionCents: contributionCents, coveredByWorkplacePlan: false } },
        });
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.map((w) => w.code)).toContain("IRA_WORKPLACE_PLAN_CONFLICT");

        const defaultReadiness = filingReadiness(draft, result);
        expect(defaultReadiness.status).toBe("draft");
        expect(defaultReadiness.reasons.map((r) => r.code)).toContain("IRA_WORKPLACE_PLAN_CONFLICT");
        expect(evaluateExportGate(draft, result).ok).toBe(false);

        const reviewedDraft: TaxReturnInputDraft = { ...draft, reviewedWarnings: ["IRA_WORKPLACE_PLAN_CONFLICT"] };
        const reviewedReadiness = filingReadiness(reviewedDraft, result);
        expect(reviewedReadiness.status).toBe("ready");
        expect(reviewedReadiness.reasons).toEqual([]);
        expect(evaluateExportGate(reviewedDraft, result).ok).toBe(true);
      },
    });
  });
});
