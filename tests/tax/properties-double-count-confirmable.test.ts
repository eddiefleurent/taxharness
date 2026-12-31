import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { evaluateWorkspaceInput } from "../../src/mcp/workspace/eval.js";
import { sidecarStatusFields } from "../../src/mcp/workspace/ingest-warnings.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";

const FORM_1099K_CODE = "FORM_1099K_CLASSIFICATION_REVIEW";
const FORM_8606_CODE = "FORM_8606_POTENTIAL_CONVERSION_DOUBLE_COUNT";

const wholeDollarCents = fc.integer({ min: 1, max: 50_000 }).map((dollars) => dollars * 100);

function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 15_000_000,
        box2FedWithheldCents: 5_000_000,
        box3SsWagesCents: 15_000_000,
        state: "NC",
        box16StateWagesCents: 15_000_000,
        box17StateWithheldCents: 1_000_000,
      },
    ],
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    ...overrides,
  };
}

function mcpConfirmableWarningsFor(draft: TaxReturnInputDraft): string[] {
  const evaluated = evaluateWorkspaceInput(draft);
  expect(evaluated.ok).toBe(true);
  if (!evaluated.ok) return [];
  const rawInput: Record<string, unknown> = { ...draft };
  const loadedStub: Parameters<typeof sidecarStatusFields>[1] = {
    ref: { id: "synthetic", dir: "/tmp/synthetic" },
    head: { head: 1, redo: [] },
    record: { schemaVersion: 1, revision: 1, parent: null, op: "init", createdAt: "2025-01-01T00:00:00Z", changes: [], input: rawInput },
  };
  const status = sidecarStatusFields({ schemaVersion: 1 }, loadedStub, rawInput, evaluated.evaluation.report);
  return status.confirmableWarnings ?? [];
}

describe("confirmable double-counting warnings (1099-K and Form 8606)", () => {
  it("registers confirmable policies with manualStep, confirmLabel, and confirmedSummary for both codes", () => {
    for (const code of [FORM_1099K_CODE, FORM_8606_CODE]) {
      const policy = warningReadinessPolicy(code);
      expect(policy?.disposition).toBe("confirmable");
      if (policy?.disposition === "confirmable") {
        expect(policy.manualStep?.length ?? 0).toBeGreaterThan(0);
        expect(policy.confirmLabel?.length ?? 0).toBeGreaterThan(0);
        expect(policy.confirmedSummary?.length ?? 0).toBeGreaterThan(0);
      }
    }
  });

  it("property: business Form 1099-K holds return in draft until confirmed or marked personal/non-business", async () => {
    await fc.assert(
      fc.asyncProperty(wholeDollarCents, fc.option(wholeDollarCents, { nil: undefined }), async (grossCents, schedCProfit) => {
        const unconfirmed = baseDraft({
          form1099Ks: [{ id: "k1", payerName: "Payment Processor", box1aGrossAmountCents: grossCents }],
          ...(schedCProfit !== undefined ? { scheduleCNetProfitCents: schedCProfit } : {}),
        });
        const result = calculateReturn(unconfirmed);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.map((w) => w.code)).toContain(FORM_1099K_CODE);

        const pendingReadiness = filingReadiness(unconfirmed, result);
        expect(pendingReadiness.status).toBe("draft");
        const reason = pendingReadiness.reasons.find((r) => r.code === FORM_1099K_CODE);
        expect(reason?.confirmable).toBe(true);

        const pendingGate = evaluateExportGate(unconfirmed, result);
        expect(pendingGate.ok).toBe(false);
        if (!pendingGate.ok) expect(pendingGate.response.status).toBe(422);
        expect(mcpConfirmableWarningsFor(unconfirmed)).toContain(FORM_1099K_CODE);

        const confirmed: TaxReturnInputDraft = { ...unconfirmed, reviewedWarnings: [FORM_1099K_CODE] };
        const confirmedReadiness = filingReadiness(confirmed, result);
        expect(confirmedReadiness.status).toBe("ready");
        expect(confirmedReadiness.reasons).toEqual([]);
        expect(evaluateExportGate(confirmed, result).ok).toBe(true);
        expect(mcpConfirmableWarningsFor(confirmed)).not.toContain(FORM_1099K_CODE);

        const personal = baseDraft({
          form1099Ks: [{ id: "k1", payerName: "Payment Processor", box1aGrossAmountCents: grossCents, isPersonalOrNonBusiness: true }],
          ...(schedCProfit !== undefined ? { scheduleCNetProfitCents: schedCProfit } : {}),
        });
        const personalResult = calculateReturn(personal);
        expect(personalResult.invariants).toEqual([]);
        expect(personalResult.warnings.map((w) => w.code)).not.toContain(FORM_1099K_CODE);
        expect(filingReadiness(personal, personalResult).status).toBe("ready");
        expect(evaluateExportGate(personal, personalResult).ok).toBe(true);
        expect(mcpConfirmableWarningsFor(personal)).not.toContain(FORM_1099K_CODE);
      }),
      { numRuns: 30 },
    );
  });

  it("property: Form 8606 potential Roth conversion double-count holds return in draft until confirmed or split/flagged", async () => {
    const distGen = fc.integer({ min: 0, max: 15_000 }).map((dollars) => dollars * 100);
    const convGen = fc.integer({ min: 1, max: 15_000 }).map((dollars) => dollars * 100);
    await fc.assert(
      fc.asyncProperty(distGen, convGen, distGen, async (distCents, convCents, priorBasisCents) => {
        const totalGrossCents = distCents + convCents;
        const unconfirmed = baseDraft({
          form8606: {
            priorBasisCents,
            yearEndTraditionalIraValueCents: 0,
            traditionalIraDistributionsCents: distCents,
            rothConversionCents: convCents,
          },
          form1099Rs: [
            {
              id: "r-unsplit",
              owner: "primary",
              payer: "Custodian",
              box1GrossDistributionCents: totalGrossCents,
              iraSepSimple: true,
              box7DistributionCode: "7",
            },
          ],
        });
        const result = calculateReturn(unconfirmed);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.map((w) => w.code)).toContain(FORM_8606_CODE);

        const pendingReadiness = filingReadiness(unconfirmed, result);
        expect(pendingReadiness.status).toBe("draft");
        const reason = pendingReadiness.reasons.find((r) => r.code === FORM_8606_CODE);
        expect(reason?.confirmable).toBe(true);

        const pendingGate = evaluateExportGate(unconfirmed, result);
        expect(pendingGate.ok).toBe(false);
        if (!pendingGate.ok) expect(pendingGate.response.status).toBe(422);
        expect(mcpConfirmableWarningsFor(unconfirmed)).toContain(FORM_8606_CODE);

        const confirmed: TaxReturnInputDraft = { ...unconfirmed, reviewedWarnings: [FORM_8606_CODE] };
        const confirmedReadiness = filingReadiness(confirmed, result);
        expect(confirmedReadiness.status).toBe("ready");
        expect(confirmedReadiness.reasons).toEqual([]);
        expect(evaluateExportGate(confirmed, result).ok).toBe(true);
        expect(mcpConfirmableWarningsFor(confirmed)).not.toContain(FORM_8606_CODE);

        const splitRecords = [
          ...(distCents > 0
            ? [
                {
                  id: "r-dist",
                  owner: "primary" as const,
                  payer: "Custodian",
                  box1GrossDistributionCents: distCents,
                  iraSepSimple: true,
                  box7DistributionCode: "7",
                },
              ]
            : []),
          {
            id: "r-conv",
            owner: "primary" as const,
            payer: "Custodian",
            box1GrossDistributionCents: convCents,
            iraSepSimple: true,
            isRothConversion: true,
            box7DistributionCode: "7",
          },
        ];
        const reconciled = baseDraft({ form8606: unconfirmed.form8606, form1099Rs: splitRecords });
        const reconciledResult = calculateReturn(reconciled);
        expect(reconciledResult.invariants).toEqual([]);
        expect(reconciledResult.warnings.map((w) => w.code)).not.toContain(FORM_8606_CODE);
        expect(filingReadiness(reconciled, reconciledResult).status).toBe("ready");
        expect(evaluateExportGate(reconciled, reconciledResult).ok).toBe(true);
        expect(mcpConfirmableWarningsFor(reconciled)).not.toContain(FORM_8606_CODE);
      }),
      { numRuns: 30 },
    );
  });
});
