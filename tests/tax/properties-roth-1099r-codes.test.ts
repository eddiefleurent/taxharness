import { describe, expect, it } from "vitest";
import { EXPORT_BLOCKED_ERROR, evaluateExportGate } from "../../src/export/export-gate.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { isBlockingWarningCode } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2025, 2026];

function oracleTenPercentPenaltyCents(taxableCents: number, roundingMode: "cents" | "wholeDollar"): number {
  const base = BigInt(Math.max(0, taxableCents));
  if (roundingMode === "wholeDollar") {
    return Number(((base + 500n) / 1000n) * 100n);
  }
  return Number((base + 5n) / 10n);
}

function oracleRoundLine(cents: number, roundingMode: "cents" | "wholeDollar"): number {
  if (roundingMode === "cents") return cents;
  return Number(((BigInt(cents) + 50n) / 100n) * 100n);
}

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false },
    ...overrides,
  };
}

describe("acceptance criteria: Roth 1099-R Codes Q, BQ, J, and T", () => {
  it.each([
    [2025 as TaxYear, "Q"],
    [2026 as TaxYear, "Q"],
    [2025 as TaxYear, "BQ"],
    [2026 as TaxYear, "BQ"],
  ])("TY%i 50k Code %s with omitted Box 2a produces zero taxable income, zero penalty, and ready status", (taxYear, code) => {
    const baselineDraft = baseReturn({
      taxYear,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 25_000_00 }],
    });
    const baseline = calculateReturn(baselineDraft);

    const draft = baseReturn({
      taxYear,
      w2s: baselineDraft.w2s,
      form1099Rs: [
        {
          id: `roth-${code}`,
          payer: "Roth Custodian",
          box1GrossDistributionCents: 50_000_00,
          box4FedWithheldCents: 0,
          box7DistributionCode: code,
          iraSepSimple: code === "Q",
        },
      ],
    });
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(result.federal.taxableIraAndPensionCents).toBe(0);
    expect(result.federal.earlyDistributionPenaltyCents).toBe(0);
    expect(result.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents);
    expect(result.warnings.some((w) => w.code === "FORM_8606_PART_III_ROTH_BASIS_REQUIRED")).toBe(false);

    const readiness = filingReadiness(draft, result);
    expect(readiness.status).toBe("ready");
    expect(readiness.reasons).toEqual([]);
  });

  it.each(YEARS)(
    "TY%i $30,000 gross / $20,000 taxable Code J computes $2,000 Form 5329 Part I penalty without recipientUnderAge59Half",
    (taxYear) => {
      const draft = baseReturn({
        taxYear,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 80_000_00, box2FedWithheldCents: 20_000_00 }],
        form1099Rs: [
          {
            id: "roth-j-explicit",
            payer: "Roth Custodian",
            box1GrossDistributionCents: 30_000_00,
            box2aTaxableAmountCents: 20_000_00,
            box4FedWithheldCents: 0,
            box7DistributionCode: "J",
            iraSepSimple: false,
          },
        ],
      });
      const result = calculateReturn(draft);
      expect(result.invariants).toEqual([]);
      expect(result.federal.taxableIraAndPensionCents).toBe(20_000_00);
      expect(result.federal.earlyDistributionPenaltyCents).toBe(2_000_00);
      expect(result.federal.form5329?.primary.partOne.line1EarlyDistributionsCents).toBe(20_000_00);
      expect(result.federal.form5329?.primary.partOne.line4AdditionalTaxCents).toBe(2_000_00);
      expect(result.warnings.some((w) => w.code === "FORM_8606_PART_III_ROTH_BASIS_REQUIRED")).toBe(false);
    },
  );

  it.each(["J", "T"] as const)(
    "Code %s with omitted Box 2a emits FORM_8606_PART_III_ROTH_BASIS_REQUIRED, blocks readiness/export, resists bypass, and clears when Box 2a is supplied",
    async (code) => {
      expect(isBlockingWarningCode("FORM_8606_PART_III_ROTH_BASIS_REQUIRED")).toBe(true);
      const blockedDraft = baseReturn({
        taxYear: 2025,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 80_000_00, box2FedWithheldCents: 25_000_00 }],
        form1099Rs: [
          {
            id: `roth-${code}-blank`,
            payer: "Roth Custodian",
            box1GrossDistributionCents: 30_000_00,
            box4FedWithheldCents: 0,
            box7DistributionCode: code,
            iraSepSimple: false,
          },
        ],
      });
      const blocked = calculateReturn(blockedDraft);
      expect(blocked.invariants).toEqual([]);
      expect(blocked.warnings.some((w) => w.code === "FORM_8606_PART_III_ROTH_BASIS_REQUIRED")).toBe(true);

      const readiness = filingReadiness(blockedDraft, blocked);
      expect(readiness.status).toBe("draft");
      expect(readiness.reasons.map((r) => r.code)).toContain("FORM_8606_PART_III_ROTH_BASIS_REQUIRED");

      const gate = evaluateExportGate(blockedDraft, blocked);
      expect(gate.ok).toBe(false);
      if (!gate.ok) {
        expect(gate.response.status).toBe(422);
        const body = (await gate.response.json()) as { error: string; reasons: Array<{ code: string }> };
        expect(body.error).toBe(EXPORT_BLOCKED_ERROR);
        expect(body.reasons.map((r) => r.code)).toContain("FORM_8606_PART_III_ROTH_BASIS_REQUIRED");
      }

      const bypassAttempt: TaxReturnInputDraft = { ...blockedDraft, reviewedWarnings: ["FORM_8606_PART_III_ROTH_BASIS_REQUIRED"] };
      expect(TaxReturnInputSchema.safeParse(bypassAttempt).success).toBe(true);
      expect(evaluateExportGate(bypassAttempt, blocked).ok).toBe(false);

      const resolvedDraft = baseReturn({
        ...blockedDraft,
        form1099Rs: [
          {
            id: `roth-${code}-resolved`,
            payer: "Roth Custodian",
            box1GrossDistributionCents: 30_000_00,
            box2aTaxableAmountCents: 0,
            box4FedWithheldCents: 0,
            box7DistributionCode: code,
            iraSepSimple: false,
          },
        ],
      });
      const resolved = calculateReturn(resolvedDraft);
      expect(resolved.invariants).toEqual([]);
      expect(resolved.warnings.some((w) => w.code === "FORM_8606_PART_III_ROTH_BASIS_REQUIRED")).toBe(false);
      expect(resolved.federal.taxableIraAndPensionCents).toBe(0);
      expect(filingReadiness(resolvedDraft, resolved).status).toBe("ready");
    },
  );
});

describe("property: independent-oracle Roth 1099-R Codes Q, BQ, J, T, and excess returns", () => {
  it("Code Q and Code BQ with omitted Box 2a always yield $0 taxable income and $0 penalty across years and rounding modes", () => {
    runProperty({
      name: "roth-code-q-bq-zero-taxable-default",
      runs: 60,
      baseSeed: 0x1099_0001,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        code: rng.pick(["Q", "BQ", "QB"] as const),
        grossCents: rng.cents(100, 25_000_000),
        rolloverCents: rng.bool(0.3) ? rng.cents(0, 5_000_000) : 0,
        primaryAge: rng.bool(0.5) ? rng.int(30, 80) : undefined,
      }),
      check: (c) => {
        const draft = baseReturn({
          taxYear: c.taxYear,
          roundingMode: c.roundingMode,
          ...(c.primaryAge !== undefined ? { primaryAge: c.primaryAge } : {}),
          form1099Rs: [
            {
              id: "roth-q",
              payer: "Roth Custodian",
              box1GrossDistributionCents: c.grossCents,
              rolloverCents: c.rolloverCents,
              box4FedWithheldCents: 0,
              box7DistributionCode: c.code,
              iraSepSimple: c.code === "Q",
            },
          ],
        });
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(result.federal.taxableIraAndPensionCents).toBe(0);
        expect(result.federal.earlyDistributionPenaltyCents).toBe(0);
        expect(result.warnings.some((w) => w.code === "FORM_8606_PART_III_ROTH_BASIS_REQUIRED")).toBe(false);
      },
    });
  });

  it("Code J with explicit Box 2a matches independent 10% early penalty oracle without recipientUnderAge59Half", () => {
    runProperty({
      name: "roth-code-j-early-penalty-oracle",
      runs: 80,
      baseSeed: 0x1099_0002,
      generate: (rng) => {
        const grossCents = rng.cents(1_000, 15_000_000);
        const rolloverCents = rng.bool(0.25) ? rng.cents(0, grossCents) : 0;
        const box2aCents = rng.cents(0, grossCents);
        const ageChoice = rng.pick(["none", "under61", "over61"] as const);
        const primaryAge = ageChoice === "none" ? undefined : ageChoice === "under61" ? rng.int(25, 60) : rng.int(61, 85);
        return {
          taxYear: rng.pick(YEARS),
          roundingMode: rng.pick(ROUNDING_MODES),
          grossCents,
          rolloverCents,
          box2aCents,
          primaryAge,
          earlyException: rng.bool(0.3),
        };
      },
      check: (c) => {
        const draft = baseReturn({
          taxYear: c.taxYear,
          roundingMode: c.roundingMode,
          ...(c.primaryAge !== undefined ? { primaryAge: c.primaryAge } : {}),
          form1099Rs: [
            {
              id: "roth-j",
              payer: "Roth Custodian",
              box1GrossDistributionCents: c.grossCents,
              box2aTaxableAmountCents: c.box2aCents,
              rolloverCents: c.rolloverCents,
              box4FedWithheldCents: 0,
              box7DistributionCode: "J",
              iraSepSimple: false,
              earlyDistributionException: c.earlyException,
            },
          ],
        });
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((w) => w.code === "FORM_8606_PART_III_ROTH_BASIS_REQUIRED")).toBe(false);

        const netGross = Math.max(0, c.grossCents - c.rolloverCents);
        const rawTaxable = Math.min(c.box2aCents, netGross);
        const expectedTaxable = oracleRoundLine(rawTaxable, c.roundingMode);
        const exempt = c.earlyException || (c.primaryAge !== undefined && c.primaryAge >= 61);
        const expectedPenalty = exempt ? 0 : oracleTenPercentPenaltyCents(expectedTaxable, c.roundingMode);

        expect(result.federal.taxableIraAndPensionCents).toBe(expectedTaxable);
        expect(result.federal.earlyDistributionPenaltyCents).toBe(expectedPenalty);
      },
    });
  });

  it("Code J and T with omitted Box 2a emit blocking readiness warning iff non-excess and gross > 0, while J8/JP emit excess-return advisory only", () => {
    runProperty({
      name: "roth-code-j-t-readiness-gate-partition",
      runs: 80,
      baseSeed: 0x1099_0003,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        code: rng.pick(["J", "T", "J8", "8J", "JP"] as const),
        grossCents: rng.bool(0.15) ? 0 : rng.cents(100, 10_000_000),
        supplyBox2a: rng.bool(0.4),
        box2aCents: rng.cents(0, 5_000_000),
        owner: rng.pick(["primary", "spouse"] as const),
      }),
      check: (c) => {
        const isJoint = c.owner === "spouse";
        const draft = baseReturn({
          taxYear: c.taxYear,
          filingStatus: isJoint ? "mfj" : "single",
          form1099Rs: [
            {
              id: "roth-dist",
              owner: c.owner,
              payer: "Roth Custodian",
              box1GrossDistributionCents: c.grossCents,
              ...(c.supplyBox2a ? { box2aTaxableAmountCents: Math.min(c.box2aCents, c.grossCents) } : {}),
              box4FedWithheldCents: 0,
              box7DistributionCode: c.code,
              iraSepSimple: false,
            },
          ],
        });
        const result = calculateReturn(draft);
        expect(result.invariants).toEqual([]);

        const isExcess = c.code === "J8" || c.code === "8J" || c.code === "JP";
        const expectRothBasisWarning = !isExcess && c.grossCents > 0 && !c.supplyBox2a;
        const expectExcessWarning = isExcess && c.grossCents > 0 && !c.supplyBox2a;

        expect(result.warnings.some((w) => w.code === "FORM_8606_PART_III_ROTH_BASIS_REQUIRED")).toBe(expectRothBasisWarning);
        expect(result.warnings.some((w) => w.code === "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A")).toBe(expectExcessWarning);

        const readiness = filingReadiness(draft, result);
        expect(readiness.reasons.some((r) => r.code === "FORM_8606_PART_III_ROTH_BASIS_REQUIRED")).toBe(expectRothBasisWarning);
        if (expectRothBasisWarning) {
          expect(readiness.status).toBe("draft");
          expect(evaluateExportGate(draft, result).ok).toBe(false);
        }
        if (isExcess && !c.supplyBox2a) {
          expect(result.federal.taxableIraAndPensionCents).toBe(0);
          expect(result.federal.earlyDistributionPenaltyCents).toBe(0);
        }
      },
    });
  });
});
