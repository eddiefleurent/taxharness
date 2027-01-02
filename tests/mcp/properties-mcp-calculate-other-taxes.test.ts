import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

type CalculateFederal = {
  incomeTaxCents: number;
  amtCents: number;
  excessAptcRepaymentCents: number;
  seTaxCents: number;
  niitCents: number;
  additionalMedicareTaxCents: number;
  earlyDistributionPenaltyCents: number;
  otherTaxesCents: number;
  totalTaxCents: number;
};

type CalculatePayload = { federal: CalculateFederal; invariants: unknown[] };

type CrossCheckRow = {
  key: string;
  line: string;
  taxHarnessCents: number;
  filedCents: number | null;
  diffCents: number | null;
  status: string;
};

type CrossCheckPayload = { rows: CrossCheckRow[] };

type WhatIfPayload = { federal: Array<{ field: string; beforeCents: number; afterCents: number; deltaCents: number }> };

type TransferSheetPayload = { lines: Array<{ form: string; line: string; label: string; amountCents: number }> };

function payloadOf<T>(result: McpToolCallResult): T {
  expect(result.isError, result.content[0]?.text).not.toBe(true);
  return JSON.parse(result.content[0]?.text ?? "{}") as T;
}

function calculate(input: TaxReturnInputDraft): CalculatePayload {
  return payloadOf<CalculatePayload>(dispatchToolCall("taxharness_calculate", { input }));
}

function crossCheckLine23(input: TaxReturnInputDraft, expectedCents: number): number {
  const payload = payloadOf<CrossCheckPayload>(dispatchToolCall("taxharness_cross_check", { input, filedLines: { "23": expectedCents } }));
  const row = payload.rows.find((candidate) => candidate.line === "23");
  if (!row) throw new Error("Missing Form 1040 line 23 cross-check row");
  return row.taxHarnessCents;
}

function transferSheetLine(input: TaxReturnInputDraft, form: string, line: string): number {
  const payload = payloadOf<TransferSheetPayload>(dispatchToolCall("taxharness_transfer_sheet", { input }));
  const entry = payload.lines.find((candidate) => candidate.form === form && candidate.line === line);
  if (!entry) throw new Error(`Missing transfer sheet line ${form} ${line}`);
  return entry.amountCents;
}

function oracleRoundHalfUp(numerator: bigint, denominator: bigint, roundingMode: RoundingMode): number {
  const unit = roundingMode === "wholeDollar" ? 100n : 1n;
  const scaledDen = denominator * unit;
  const q = numerator / scaledDen;
  const r = numerator % scaledDen;
  return Number((r * 2n >= scaledDen ? q + 1n : q) * unit);
}

function oracleHsaAdditionalTaxesCents(
  annualLimitCents: number,
  directContributionCents: number,
  nonqualifiedDistributionCents: number,
  roundingMode: RoundingMode,
): number {
  const excessCents = Math.max(0, directContributionCents - annualLimitCents);
  const exciseTaxCents = oracleRoundHalfUp(BigInt(excessCents) * 3n, 50n, roundingMode);
  const distributionTaxCents = oracleRoundHalfUp(BigInt(nonqualifiedDistributionCents) * 1n, 5n, roundingMode);
  return exciseTaxCents + distributionTaxCents;
}

function baseW2Return(
  filingStatus: FilingStatus,
  roundingMode: RoundingMode,
  wagesCents: number,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    state: "none",
    roundingMode,
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 600_000 }],
    ...overrides,
  };
}

describe("taxharness_calculate federal.otherTaxesCents Schedule 2 Part II reconciliation", () => {
  it("reports Form 8889 20% nonqualified distribution tax and Form 5329 6% excess HSA contribution excise tax", () => {
    const input = baseW2Return("single", "wholeDollar", 6_000_000, {
      hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: 550_000 },
      form1099SAs: [{ id: "sa-1", box1GrossDistributionCents: 120_000, qualifiedMedicalExpensesCents: 0 }],
      reviewedWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"],
    });
    const expectedOtherTaxesCents = oracleHsaAdditionalTaxesCents(430_000, 550_000, 120_000, "wholeDollar");
    expect(expectedOtherTaxesCents).toBe(31_200);
    const calc = calculate(input);
    expect(calc.invariants).toEqual([]);
    expect(calc.federal.otherTaxesCents).toBe(31_200);
    expect(calc.federal.totalTaxCents).toBe(calc.federal.incomeTaxCents + calc.federal.otherTaxesCents);
    expect(crossCheckLine23(input, 31_200)).toBe(31_200);
    expect(transferSheetLine(input, "Form 1040", "23")).toBe(31_200);
    expect(transferSheetLine(input, "Form 5329", "49 (Sch 2 L8)")).toBe(7_200);
    expect(transferSheetLine(input, "Form 5329", "Sch 2 L8")).toBe(7_200);
  });

  it("matches independent HSA tax oracle, cross_check line 23, totalTax reconciliation, and what-if deltas", () => {
    const statusArb = fc.constantFrom("single", "mfj") as fc.Arbitrary<FilingStatus>;
    const roundingArb = fc.constantFrom("cents", "wholeDollar") as fc.Arbitrary<RoundingMode>;
    const hsaCaseArb = fc.tuple(
      statusArb,
      roundingArb,
      fc.constantFrom("self", "family") as fc.Arbitrary<"self" | "family">,
      fc.integer({ min: 40_000, max: 140_000 }),
      fc.integer({ min: 0, max: 4_000 }),
      fc.integer({ min: 0, max: 4_000 }),
    );
    fc.assert(
      fc.property(hsaCaseArb, ([filingStatus, roundingMode, coverage, wagesDollars, excessDollars, nonqualDistDollars]) => {
        const annualLimitCents = coverage === "self" ? 430_000 : 855_000;
        const directContributionsCents = annualLimitCents + excessDollars * 100;
        const distCents = nonqualDistDollars * 100;
        const expectedHsaTaxesCents = oracleHsaAdditionalTaxesCents(annualLimitCents, directContributionsCents, distCents, roundingMode);
        const input = baseW2Return(filingStatus, roundingMode, wagesDollars * 100, {
          hsa: { coverage, eligibleMonths: 12, directContributionsCents },
          ...(distCents > 0
            ? { form1099SAs: [{ id: "sa-1", box1GrossDistributionCents: distCents, qualifiedMedicalExpensesCents: 0 }] }
            : {}),
        });
        const calc = calculate(input);
        const f = calc.federal;
        expect(calc.invariants).toEqual([]);
        expect(f.otherTaxesCents).toBe(expectedHsaTaxesCents);
        expect(f.otherTaxesCents).toBe(crossCheckLine23(input, expectedHsaTaxesCents));
        expect(f.totalTaxCents).toBe(f.incomeTaxCents + f.amtCents + f.excessAptcRepaymentCents + f.otherTaxesCents);
        if (expectedHsaTaxesCents > 0) {
          const baseline = baseW2Return(filingStatus, roundingMode, wagesDollars * 100, {
            hsa: { coverage, eligibleMonths: 12, directContributionsCents: annualLimitCents },
          });
          const whatIf = payloadOf<WhatIfPayload>(
            dispatchReasoningTool("taxharness_diff_returns", { before: { input: baseline }, after: { input } }),
          );
          const otherDelta = whatIf.federal.find((entry) => entry.field === "otherTaxesCents")?.deltaCents ?? 0;
          expect(otherDelta).toBe(expectedHsaTaxesCents);
        }
      }),
      { numRuns: 40 },
    );
  });

  it("includes SE tax, Form 5329 Part I early distribution penalty, HSA taxes, and Schedule H in otherTaxesCents", () => {
    const combinedArb = fc.tuple(
      fc.integer({ min: 0, max: 30_000 }),
      fc.integer({ min: 0, max: 10_000 }),
      fc.integer({ min: 0, max: 2_500 }),
      fc.integer({ min: 0, max: 2_500 }),
      fc.boolean(),
    );
    fc.assert(
      fc.property(combinedArb, ([seProfitDollars, earlyDistDollars, hsaExcessDollars, hsaDistDollars, includeScheduleH]) => {
        const input = baseW2Return("single", "wholeDollar", 6_000_000, {
          ...(seProfitDollars > 0 ? { scheduleCNetProfitCents: seProfitDollars * 100 } : {}),
          ...(earlyDistDollars > 0
            ? {
                form1099Rs: [
                  {
                    id: "r-1",
                    owner: "primary",
                    payer: "Synthetic Custodian",
                    box1GrossDistributionCents: earlyDistDollars * 100,
                    box2aTaxableAmountCents: earlyDistDollars * 100,
                    box7DistributionCode: "1",
                    iraSepSimple: true,
                  },
                ],
              }
            : {}),
          hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: 430_000 + hsaExcessDollars * 100 },
          ...(hsaDistDollars > 0
            ? { form1099SAs: [{ id: "sa-1", box1GrossDistributionCents: hsaDistDollars * 100, qualifiedMedicalExpensesCents: 0 }] }
            : {}),
          ...(includeScheduleH
            ? {
                scheduleH: {
                  cashWagesCents: 500_000,
                  socialSecurityMedicareWithheldCents: 38_250,
                  federalIncomeTaxWithheldCents: 0,
                  employees: [{ cashWagesCents: 500_000, futaWagesCents: 500_000, maxQuarterlyWagesCents: 500_000 }],
                },
              }
            : {}),
        });
        const calc = calculate(input);
        const f = calc.federal;
        expect(calc.invariants).toEqual([]);
        expect(f.otherTaxesCents).toBe(crossCheckLine23(input, f.otherTaxesCents));
        expect(f.totalTaxCents).toBe(f.incomeTaxCents + f.amtCents + f.excessAptcRepaymentCents + f.otherTaxesCents);
        const itemizedComponents = f.seTaxCents + f.niitCents + f.additionalMedicareTaxCents + f.earlyDistributionPenaltyCents;
        const expectedHsaTaxes = oracleHsaAdditionalTaxesCents(
          430_000,
          430_000 + hsaExcessDollars * 100,
          hsaDistDollars * 100,
          "wholeDollar",
        );
        expect(f.otherTaxesCents).toBeGreaterThanOrEqual(itemizedComponents + expectedHsaTaxes);
        if (earlyDistDollars > 0) {
          expect(f.earlyDistributionPenaltyCents).toBe(oracleRoundHalfUp(BigInt(earlyDistDollars * 100), 10n, "wholeDollar"));
        }
      }),
      { numRuns: 30 },
    );
  });
});
