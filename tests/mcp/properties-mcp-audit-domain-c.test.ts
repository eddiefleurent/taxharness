import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchCrossCheck } from "../../src/mcp/core/cross-check-tool.js";
import { dispatchInvestorTool, RECONCILE_EQUITY_COMP_TOOL } from "../../src/mcp/core/investor-tools.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { discoverEligibleTaxBreaks, type EligibleTaxBreak } from "../../src/mcp/core/tax-break-discovery.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalInvestorTool } from "../../src/mcp/reasoning/investor.js";
import { SIDECAR_FILE } from "../../src/mcp/workspace/sidecar.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyEquityCompFixesForReturn } from "../../src/tax/index.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";

const d = (dollars: number): number => dollars * 100;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-domain-c-")));
  roots.push(root);
  return root;
}

function parseJson<T>(res: McpToolCallResult): T {
  return JSON.parse(res.content[0]?.text ?? "{}") as T;
}

function discoverIds(draft: TaxReturnInputDraft): Map<string, EligibleTaxBreak> {
  const parsed = TaxReturnInputSchema.parse(draft);
  return new Map(discoverEligibleTaxBreaks(parsed, calculateReturn(parsed)).map((entry) => [entry.id, entry]));
}

describe("Domain C-1 & C-3: equity comp adjustmentConvention and wash-sale carryover rollover", () => {
  it("guides manual equity-comp fixes without corrupting W wash-sale lots and matches applyEquityCompFixesForReturn", () => {
    expect(RECONCILE_EQUITY_COMP_TOOL.description).not.toContain("adjustmentCents");
    expect(RECONCILE_EQUITY_COMP_TOOL.description).toContain("esppOrdinaryIncomeCents");

    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(200_000), box2FedWithheldCents: d(30_000) }],
      capitalLots: [
        {
          id: "lot-w",
          owner: "primary",
          source: "1099-b",
          broker: "Broker",
          description: "ACME RSU",
          dateAcquired: "2025-02-01",
          dateSold: "2025-06-01",
          quantity: 10,
          proceedsCents: d(1_500),
          costBasisCents: d(0),
          adjustmentCode: "W",
          adjustmentCents: d(200),
          washSaleDisallowedCents: d(200),
          term: "short",
        },
      ],
      equityCompFacts: [{ id: "f1", lotId: "lot-w", plan: "rsu", quantity: 10, actualCostCents: 0, acquisitionFmvCents: d(1_800) }],
    };

    const payload = parseJson<{ adjustmentConvention: string; fixes: Array<{ neededAdjustmentCents: number }> }>(
      dispatchInvestorTool("taxharness_reconcile_equity_comp", { input: draft }),
    );
    expect(payload.adjustmentConvention).toContain("apply: true");
    expect(payload.adjustmentConvention).toContain("esppOrdinaryIncomeCents");
    expect(payload.adjustmentConvention).toContain("basisReductionCents");
    expect(payload.adjustmentConvention).toContain("'W'");

    const needed = payload.fixes[0]?.neededAdjustmentCents ?? 0;
    expect(needed).toBe(-d(1_800));
    const parsed = TaxReturnInputSchema.parse(draft);
    const appliedByEngine = applyEquityCompFixesForReturn(parsed).input;
    const manualLot = {
      ...parsed.capitalLots[0]!,
      ...(needed < 0 ? { esppOrdinaryIncomeCents: -needed } : { basisReductionCents: needed }),
    };
    const manualInput = { ...parsed, capitalLots: [manualLot] };
    expect(manualInput.capitalLots[0]?.adjustmentCode).toBe("W");
    expect(manualInput.capitalLots[0]?.adjustmentCents).toBe(d(200));
    expect(calculateReturn(manualInput).federal.scheduleD.allowableCapitalGainLossCents).toBe(
      calculateReturn(appliedByEngine).federal.scheduleD.allowableCapitalGainLossCents,
    );
  });

  it("inspect_wash_sales applies carryoverLedger deferred wash rollover and matches calculateReturn", () => {
    fc.assert(
      fc.property(fc.integer({ min: 20_000, max: 120_000 }), fc.integer({ min: 1, max: 20 }), (deferredCents, shares) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          federalDependentCredits: { dependents: [] },
          carryoverLedger: {
            version: 1,
            sourceYear: 2024,
            provenance: "calculated",
            entries: [
              {
                kind: "wash",
                originYear: 2024,
                amountCents: deferredCents,
                provenance: "calculated",
                wash: {
                  acquisitionId: "prior-buy-1",
                  lossLotId: "prior-loss-1",
                  securityKey: "SECRETCO",
                  microShares: shares * 1_000_000,
                  tackedAcquiredDate: "2024-06-01",
                  replacementAcquiredDate: "2024-12-20",
                },
              },
            ],
            expectedDocuments: [],
            warnings: [],
          },
          capitalLots: [
            {
              id: "sale-1",
              owner: "primary",
              source: "1099-b",
              broker: "Broker A",
              accountId: "acct-1",
              description: "SECRETCO",
              symbol: "SECRETCO",
              dateAcquired: "2024-12-20",
              dateSold: "2025-03-10",
              quantity: shares,
              proceedsCents: 100_000,
              costBasisCents: 95_000,
              term: "short",
            },
          ],
          capitalAcquisitions: [
            {
              id: "rebuy-1",
              broker: "Broker B",
              accountId: "acct-2",
              description: "SECRETCO",
              symbol: "SECRETCO",
              dateAcquired: "2025-03-20",
              quantity: shares,
              costBasisCents: 98_000,
            },
          ],
        };

        const engine = calculateReturn(TaxReturnInputSchema.parse(draft)).federal.scheduleD;
        const inspected = parseJson<{
          appliedDisallowedCents: number;
          deferredBasisCarryforwardCents: number;
          permanentIraDisallowedCents: number;
          rollover?: { appliedBasisAdjustmentCents: number; applied: Array<{ securityKey: string }> };
        }>(dispatchInvestorTool("taxharness_inspect_wash_sales", { input: draft }));

        expect(engine.washSaleChains?.appliedDisallowedCents).toBe(deferredCents - 5_000);
        expect(inspected.appliedDisallowedCents).toBe(engine.washSaleChains?.appliedDisallowedCents);
        expect(inspected.deferredBasisCarryforwardCents).toBe(engine.washSaleChains?.deferredBasisCarryforwardCents);
        expect(inspected.permanentIraDisallowedCents).toBe(engine.washSaleChains?.permanentIraDisallowedCents);
        expect(inspected.rollover?.appliedBasisAdjustmentCents).toBe(deferredCents);
        expect(JSON.stringify(inspected)).not.toContain("SECRETCO");
      }),
      { numRuns: 15 },
    );
  });
});

describe("Domain C-5: federal discoverEligibleTaxBreaks statutory accuracy", () => {
  const baseSingle = (wagesDollars: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: "single",
    state: "TX",
    primaryAge: 35,
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(wagesDollars), box2FedWithheldCents: d(1_000) }],
    ...extra,
  });

  it("blocks EITC on Form 2555 benefit or when either joint spouse is claimable on a childless return", () => {
    expect(discoverIds(baseSingle(16_000)).has("eitc")).toBe(true);
    expect(discoverIds(baseSingle(16_000, { form2555: { foreignEarnedIncomeExclusionCents: d(1_000) } })).has("eitc")).toBe(false);

    const jointBase: TaxReturnInputDraft = { ...baseSingle(20_000), filingStatus: "mfj", spouseAge: 35 };
    expect(discoverIds(jointBase).has("eitc")).toBe(true);
    expect(discoverIds({ ...jointBase, spouseClaimable: true }).has("eitc")).toBe(false);
    expect(discoverIds({ ...jointBase, primaryClaimable: true }).has("eitc")).toBe(false);
  });

  it("uses obbbMagiCents for Saver's Credit and Education Credits and fixes undefined spouseAge & anyClaimable", () => {
    expect(discoverIds(baseSingle(30_000)).has("savers_credit")).toBe(true);
    expect(discoverIds(baseSingle(30_000, { form2555: { foreignEarnedIncomeExclusionCents: d(20_000) } })).has("savers_credit")).toBe(
      false,
    );
    expect(
      discoverIds(baseSingle(30_000, { federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: d(20_000) } })).has(
        "savers_credit",
      ),
    ).toBe(false);

    const mfjTeenPrimary = discoverIds({ ...baseSingle(35_000), filingStatus: "mfj", primaryAge: 17 });
    expect(mfjTeenPrimary.has("savers_credit")).toBe(true);
    const mfjBothTeens = discoverIds({ ...baseSingle(35_000), filingStatus: "mfj", primaryAge: 17, spouseAge: 17 });
    expect(mfjBothTeens.has("savers_credit")).toBe(false);

    expect(discoverIds(baseSingle(70_000)).has("education_credits")).toBe(true);
    expect(
      discoverIds(baseSingle(70_000, { federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: d(25_000) } })).has(
        "education_credits",
      ),
    ).toBe(false);
    expect(discoverIds({ ...baseSingle(70_000), filingStatus: "mfj", spouseClaimable: true }).has("education_credits")).toBe(false);
  });

  it("gates student loan interest on 1098-E, spouseInterestPaidCents, deductionCents, and anyClaimable", () => {
    expect(discoverIds(baseSingle(50_000)).has("student_loan_interest")).toBe(true);
    expect(
      discoverIds(baseSingle(50_000, { form1098Es: [{ id: "e1", lenderName: "Bank", box1StudentLoanInterestCents: d(500) }] })).has(
        "student_loan_interest",
      ),
    ).toBe(false);
    expect(
      discoverIds({
        ...baseSingle(50_000),
        filingStatus: "mfj",
        studentLoanInterest: { interestPaidCents: 0, spouseInterestPaidCents: d(400) },
      }).has("student_loan_interest"),
    ).toBe(false);
    expect(discoverIds({ ...baseSingle(50_000), filingStatus: "mfj", spouseClaimable: true }).has("student_loan_interest")).toBe(false);
  });

  it("subtracts Roth IRA contributions from Traditional IRA cap, guards spouse W-2 coverage with joint, and attributes SE retirement by owner", () => {
    const noRoth = discoverIds(baseSingle(50_000)).get("traditional_ira");
    const partialRoth = discoverIds(baseSingle(50_000, { iraDeduction: { primary: { rothContributionCents: d(3_000) } } })).get(
      "traditional_ira",
    );
    const fullRoth = discoverIds(baseSingle(50_000, { iraDeduction: { primary: { rothContributionCents: d(7_000) } } }));
    expect(noRoth?.maxPotentialBenefitCents ?? 0).toBeGreaterThan(partialRoth?.maxPotentialBenefitCents ?? 0);
    expect(fullRoth.has("traditional_ira")).toBe(false);

    const singleWithStraySpouseW2 = discoverIds({
      ...baseSingle(250_000),
      w2s: [
        { id: "wp", owner: "primary", employer: "A", box1WagesCents: d(250_000), box2FedWithheldCents: d(30_000) },
        { id: "ws", owner: "spouse", employer: "B", box1WagesCents: d(50_000), box2FedWithheldCents: 0, box13: { retirementPlan: true } },
      ],
    });
    expect(singleWithStraySpouseW2.has("traditional_ira")).toBe(true);

    const mfjSpouseSeOnly = discoverIds({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 35,
      spouseAge: 35,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(180_000), box2FedWithheldCents: d(20_000) }],
      spouseScheduleCNetProfitCents: d(20_000),
      seRetirement: { owner: "spouse", planType: "sep_ira", employerContributionCents: d(2_000) },
    });
    expect(mfjSpouseSeOnly.has("traditional_ira")).toBe(true);
  });
});

describe("Domain C-6: state discoverStateTaxBreaks accuracy", () => {
  it("restricts NY IT-214 to full_year residency and excludes part_year", () => {
    const baseNy: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      primaryAge: 40,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "NY", box1WagesCents: d(15_000), box2FedWithheldCents: 0 }],
    };
    expect(discoverIds({ ...baseNy, state: "NY" }).has("ny_real_property_tax_credit")).toBe(true);
    expect(
      discoverIds({ ...baseNy, partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }] }).has(
        "ny_real_property_tax_credit",
      ),
    ).toBe(false);
  });

  it("uses $20k threshold for NJ HOH and prefers NJ gross income line 29 from calculated state return", () => {
    const hohBelow20k: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      state: "NJ",
      primaryAge: 40,
      federalDependentCredits: { dependents: [{ age: 6, qualifyingChildUnder17: true }] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "NJ", box1WagesCents: d(15_000), box2FedWithheldCents: 0 }],
    };
    expect(discoverIds(hohBelow20k).has("nj_property_tax_benefit")).toBe(false);
    expect(
      discoverIds({
        ...hohBelow20k,
        w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "NJ", box1WagesCents: d(25_000), box2FedWithheldCents: 0 }],
      }).has("nj_property_tax_benefit"),
    ).toBe(true);

    const njTreasuryBelowThreshold: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NJ",
      primaryAge: 40,
      federalDependentCredits: { dependents: [] },
      form1099Ints: [{ id: "t1", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(25_000) }],
    };
    expect(discoverIds(njTreasuryBelowThreshold).has("nj_property_tax_benefit")).toBe(false);
  });

  it("skips MN charitable subtraction when MN is itemizing or scheduleA has non-cash charity", () => {
    const mnBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      primaryAge: 40,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "MN", box1WagesCents: d(80_000), box2FedWithheldCents: d(10_000) }],
    };
    expect(discoverIds(mnBase).has("mn_charitable_subtraction")).toBe(true);
    expect(discoverIds({ ...mnBase, scheduleA: { mortgageInterestCents: d(25_000) } }).has("mn_charitable_subtraction")).toBe(false);
    expect(discoverIds({ ...mnBase, scheduleA: { charitableNonCashCents: d(1_000) } }).has("mn_charitable_subtraction")).toBe(false);
  });

  it("uses calculated CA AGI (line 17) rather than Federal AGI for CA Renter's Credit", () => {
    const caTreasuryDropsBelowLimit: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      primaryAge: 40,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "CA", box1WagesCents: d(50_000), box2FedWithheldCents: d(5_000) }],
      form1099Ints: [{ id: "t1", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(10_000) }],
    };
    expect(discoverIds(caTreasuryDropsBelowLimit).has("ca_renters_credit")).toBe(true);

    const caHsaPushesAboveLimit: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      primaryAge: 40,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "CA", box1WagesCents: d(56_000), box2FedWithheldCents: d(5_000) }],
      hsa: { coverage: "self", directContributionsCents: d(4_000) },
    };
    expect(discoverIds(caHsaPushesAboveLimit).has("ca_renters_credit")).toBe(false);
  });
});

describe("Domain C-7, C-8, C-10, C-11, C-12: cross-check, explain-line, receipts, and investor workspace", () => {
  const sampleInput: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Private Corp", box1WagesCents: d(85_000), box2FedWithheldCents: d(12_000) }],
  };

  it("cross_check accepts 2025/2026 aliases 7a/11a/11b/12e, hints on empty filedLines, and catches overflow", () => {
    const calc = calculateReturn(TaxReturnInputSchema.parse(sampleInput)).federal;
    for (const [k7, k11, k12] of [
      ["7a", "11a", "12e"],
      ["line7a", "line11a", "line12e"],
      ["7", "11b", "12"],
      ["line7", "line11b", "line12"],
    ] as const) {
      const res = dispatchCrossCheck({
        input: sampleInput,
        filedLines: { [k7]: calc.scheduleD.allowableCapitalGainLossCents, [k11]: calc.agiCents, [k12]: calc.deductionCents },
      });
      expect(res.isError).toBeUndefined();
      const body = parseJson<{ matched: boolean; summary: { matchedCount: number; mismatchCount: number } }>(res);
      expect(body.matched).toBe(true);
      expect(body.summary.matchedCount).toBe(3);
      expect(body.summary.mismatchCount).toBe(0);
    }

    const emptyRes = dispatchCrossCheck({ input: sampleInput, filedLines: {} });
    expect(emptyRes.isError).toBeUndefined();
    const emptyBody = parseJson<{ matched: boolean; hints?: string[] }>(emptyRes);
    expect(emptyBody.matched).toBe(false);
    expect((emptyBody.hints ?? []).length).toBeGreaterThan(0);

    const overflowRes = dispatchCrossCheck({
      input: {
        taxYear: 2025,
        filingStatus: "single",
        w2s: [
          { id: "w1", owner: "primary", employer: "Secret", box1WagesCents: Number.MAX_SAFE_INTEGER, box2FedWithheldCents: 0 },
          { id: "w2", owner: "primary", employer: "Secret", box1WagesCents: 100, box2FedWithheldCents: 0 },
        ],
      },
      filedLines: { "11a": 0 },
    });
    expect(overflowRes.isError).toBe(true);
  });

  it("caps transitiveFacts at 50 on large capital-lot returns, validates state/form/includeUnchanged, and sanitizes diff labels", () => {
    const manyLots: TaxReturnInputDraft = {
      ...sampleInput,
      capitalLots: Array.from({ length: 70 }, (_, i) => ({
        id: `lot-${i}`,
        owner: "primary" as const,
        source: "1099-b" as const,
        broker: "Secret Broker",
        description: `STK${i}`,
        dateAcquired: "2024-01-10",
        dateSold: "2025-05-10",
        quantity: 1,
        proceedsCents: d(200),
        costBasisCents: d(100),
        term: "long" as const,
      })),
    };
    const explained = parseJson<{
      graph?: { transitiveFacts: unknown[]; transitiveFactsTruncatedCount?: number; transitiveFactsHint?: string };
    }>(dispatchReasoningTool("taxharness_explain_line", { input: manyLots, line: "7a" }));
    expect(explained.graph?.transitiveFacts).toHaveLength(50);
    expect(explained.graph?.transitiveFactsTruncatedCount ?? 0).toBeGreaterThan(0);
    expect(explained.graph?.transitiveFactsHint ?? "").toContain("includeGraph: false");

    expect(dispatchReasoningTool("taxharness_explain_line", { input: sampleInput, state: 123 }).isError).toBe(true);
    expect(dispatchReasoningTool("taxharness_explain_line", { input: sampleInput, form: ["Form 1040"] }).isError).toBe(true);
    expect(
      dispatchReasoningTool("taxharness_diff_returns", {
        before: { input: sampleInput },
        after: { input: sampleInput },
        includeUnchanged: "yes",
      }).isError,
    ).toBe(true);

    const diffed = dispatchReasoningTool("taxharness_diff_returns", {
      before: {
        input: {
          ...sampleInput,
          scheduleEProperties: [{ id: "p1", name: "Secret Beach Villa", rentsReceivedCents: d(10_000), expensesCents: d(2_000) }],
        },
      },
      after: {
        input: {
          ...sampleInput,
          scheduleEProperties: [{ id: "p1", name: "Secret Beach Villa", rentsReceivedCents: d(15_000), expensesCents: d(2_000) }],
        },
      },
    });
    expect(diffed.isError).toBeUndefined();
    expect(JSON.stringify(parseJson(diffed))).not.toContain("Secret Beach Villa");
  });

  it("normalizes f1040/1040/form 1040/line selectors consistently in both receipts and explain_line", () => {
    const selectors = ["f1040.24", "1040.24", "form 1040 24", "line 24", "f1040.11a", "1040.11a", "form 1040 11a", "line 11a"];
    for (const sel of selectors) {
      const rec = dispatchToolCall("taxharness_receipts", { input: sampleInput, lines: [sel] });
      expect(rec.isError, sel).toBeUndefined();
      const recBody = parseJson<{ receipts: Array<{ id: string }>; unmatchedLines?: string[] }>(rec);
      expect(recBody.receipts).toHaveLength(1);
      expect(recBody.unmatchedLines).toBeUndefined();

      const exp = dispatchReasoningTool("taxharness_explain_line", { input: sampleInput, line: sel });
      expect(exp.isError, sel).toBeUndefined();
      const expBody = parseJson<{ line: { form: string; line: string } }>(exp);
      expect(expBody.line.form).toBe("Form 1040");
    }

    const overflowReceipts = dispatchToolCall("taxharness_receipts", {
      input: {
        taxYear: 2025,
        filingStatus: "single",
        w2s: [
          { id: "w1", owner: "primary", employer: "Secret", box1WagesCents: Number.MAX_SAFE_INTEGER, box2FedWithheldCents: 0 },
          { id: "w2", owner: "primary", employer: "Secret", box1WagesCents: 100, box2FedWithheldCents: 0 },
        ],
      },
    });
    expect(overflowReceipts.isError).toBe(true);
  });

  it("investor apply:true fails closed on corrupt sidecar and reports clearedReviewedWarnings", async () => {
    const root = tempRoot();
    const opts = { root, now: () => "2026-04-01T12:00:00.000Z" };
    const equityInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(150_000), box2FedWithheldCents: d(20_000) }],
      capitalLots: [
        {
          id: "lot-1",
          owner: "primary",
          source: "1099-b",
          broker: "Broker",
          description: "ACME RSU",
          dateAcquired: "2025-02-01",
          dateSold: "2025-06-01",
          quantity: 10,
          proceedsCents: d(2_000),
          costBasisCents: 0,
          term: "short",
        },
      ],
      equityCompFacts: [{ id: "f1", lotId: "lot-1", plan: "rsu", quantity: 10, actualCostCents: 0, acquisitionFmvCents: d(1_500) }],
      form1099SAs: [{ box1GrossDistributionCents: d(500) }],
    };

    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "inv-c12", input: equityInput }, opts);
    expect(opened.isError).toBeUndefined();
    const confirmed = await dispatchWorkspaceTool(
      "taxharness_workspace_confirm",
      { workspace: "inv-c12", expectedRevision: 1, confirmWarnings: ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"] },
      opts,
    );
    expect(confirmed.isError).toBeUndefined();

    const ref = resolveWorkspaceRef("inv-c12", root);
    if (!ref.ok) throw new Error(ref.error);
    const sidecarPath = join(ref.value.dir, SIDECAR_FILE);
    writeFileSync(sidecarPath, "{corrupt", { mode: 0o600 });
    const blocked = await dispatchLocalInvestorTool(
      "taxharness_reconcile_equity_comp",
      { workspace: "inv-c12", apply: true, expectedRevision: 2 },
      opts,
    );
    expect(blocked.isError).toBe(true);
    expect(parseJson<{ error: string }>(blocked).error).toContain("repairSidecar");

    const repaired = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "inv-c12", repairSidecar: true }, opts);
    expect(repaired.isError).toBeUndefined();

    const applied = await dispatchLocalInvestorTool(
      "taxharness_reconcile_equity_comp",
      { workspace: "inv-c12", apply: true, expectedRevision: 2 },
      opts,
    );
    expect(applied.isError).toBeUndefined();
    const body = parseJson<{ applied: boolean; clearedReviewedWarnings?: string[] }>(applied);
    expect(body.applied).toBe(true);
    expect(body.clearedReviewedWarnings).toContain("FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");
  });
});
