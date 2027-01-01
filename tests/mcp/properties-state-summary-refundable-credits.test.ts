import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import * as fc from "fast-check";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { reconcileExternalTotals } from "../../src/export/reconcile/reconcile-external.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { buildCoverChecklistPdf } from "../../src/mcp/packet/cover-checklist.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { pdfTextPages } from "../../src/parsers/pdf-text-pages.js";
import { formatUsd } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form1040NetBalanceCents } from "../../src/tax/index.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

interface StateSummaryPayload {
  code: string;
  totalTaxCents: number;
  taxBeforeRefundableCreditsCents?: number;
  refundableCreditsCents?: number;
  withholdingCents?: number;
  estimatedPaymentsCents?: number;
  refundCents?: number;
  amountOwedCents?: number;
  refundOrOwedCents?: number;
}

async function pdfTextOf(bytes: Uint8Array): Promise<string> {
  const task = getDocument({
    data: bytes,
    standardFontDataUrl: fileURLToPath(new URL("../../node_modules/pdfjs-dist/standard_fonts/", import.meta.url)),
  });
  const pdf = await task.promise;
  try {
    const pages = await pdfTextPages(pdf);
    if (pages === null) throw new Error("Unexpected rotated page in cover checklist PDF");
    return pages
      .flat()
      .map((item) => item.str)
      .join(" ")
      .replace(/\s+/g, " ");
  } finally {
    await task.destroy();
  }
}

function explainAmount(input: TaxReturnInputDraft, state: string, line: string): number {
  const res = dispatchReasoningTool("taxharness_explain_line", { input, state, line });
  expect(res.isError).not.toBe(true);
  return (res.structuredContent as { line: { amountCents: number } }).line.amountCents;
}

async function workspaceStateSummary(input: TaxReturnInputDraft, stateCode: string): Promise<StateSummaryPayload> {
  const root = mkdtempSync(join(tmpdir(), "taxharness-ref-credits-"));
  tempDirs.push(root);
  const openRes = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ref-credits", input }, { root });
  expect(openRes.isError, openRes.content[0]?.text).not.toBe(true);
  const statusRes = await dispatchWorkspaceTool(
    "taxharness_workspace_status",
    { workspace: "ref-credits", includeHistory: false },
    { root },
  );
  expect(statusRes.isError, statusRes.content[0]?.text).not.toBe(true);
  const status = statusRes.structuredContent as { totals: { states: StateSummaryPayload[] } };
  const match = status.totals.states.find((entry) => entry.code === stateCode);
  if (!match) throw new Error(`Missing ${stateCode} in workspace_status totals`);
  return match;
}

function calculateStateSummary(input: TaxReturnInputDraft, stateCode: string): StateSummaryPayload {
  const res = dispatchToolCall("taxharness_calculate", { input });
  expect(res.isError).not.toBe(true);
  const body = res.structuredContent as { states: StateSummaryPayload[] };
  const match = body.states.find((entry) => entry.code === stateCode);
  if (!match) throw new Error(`Missing ${stateCode} in calculate states`);
  return match;
}

function filingPlanStateSummary(input: TaxReturnInputDraft, stateCode: string, compact = false): StateSummaryPayload {
  const res = dispatchToolCall("taxharness_filing_plan", { input, ...(compact ? { compact: true } : {}) });
  expect(res.isError).not.toBe(true);
  const body = res.structuredContent as { expectedTotals: { states: StateSummaryPayload[] } };
  const match = body.expectedTotals.states.find((entry) => entry.code === stateCode);
  if (!match) throw new Error(`Missing ${stateCode} in filing_plan expectedTotals.states`);
  return match;
}

function wiInput(wagesDollars: number, childCount: number, withheldDollars: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "hoh",
    state: "WI",
    roundingMode: "wholeDollar",
    primaryAge: 34,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Badger Co",
        box1WagesCents: wagesDollars * 100,
        box2FedWithheldCents: 100_000,
        state: "WI",
        box16StateWagesCents: wagesDollars * 100,
        box17StateWithheldCents: withheldDollars * 100,
      },
    ],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: Array.from({ length: childCount }, (_, index) => ({
        age: 4 + index,
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    },
    earnedIncomeCredit: {
      qualifyingChildrenCount: childCount,
      meetsAgeAndResidencyRules: true,
      canBeClaimedAsDependent: false,
      isQualifyingChildOfAnother: false,
    },
  };
}

function nyInput(wagesDollars: number, childCount: number, withheldDollars: number, partYear: boolean): TaxReturnInputDraft {
  const base: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "hoh",
    state: "NY",
    roundingMode: "wholeDollar",
    primaryAge: 34,
    nyLocalResidency: { nycFullYearResident: false, yonkersFullYearResident: false },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Empire Co",
        box1WagesCents: wagesDollars * 100,
        box2FedWithheldCents: 150_000,
        state: "NY",
        box16StateWagesCents: wagesDollars * 100,
        box17StateWithheldCents: withheldDollars * 100,
      },
    ],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: Array.from({ length: childCount }, (_, index) => ({
        age: 5 + index,
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    },
    earnedIncomeCredit: {
      qualifyingChildrenCount: childCount,
      meetsAgeAndResidencyRules: true,
      canBeClaimedAsDependent: false,
      isQualifyingChildOfAnother: false,
    },
  };
  return partYear
    ? { ...base, partYearStates: [{ state: "NY", residency: "part_year", residentDays: 200, stateSourceIncomeCents: wagesDollars * 100 }] }
    : base;
}

describe("state summary refundable-credits clarity", () => {
  it("exposes pre-refundable form tax and refundable credits consistently across WI EIC returns", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 25_000, max: 42_000 }),
        fc.integer({ min: 1, max: 3 }),
        fc.integer({ min: 0, max: 1_500 }),
        async (wagesDollars, childCount, withheldDollars) => {
          const input = wiInput(wagesDollars, childCount, withheldDollars);
          const parsed = TaxReturnInputSchema.parse(input);
          const result = calculateReturn(parsed);
          const explainedTax = explainAmount(input, "WI", "total-tax");
          const explainedCredits = explainAmount(input, "WI", "credits");
          expect(explainedCredits).toBeGreaterThan(0);

          const calcState = calculateStateSummary(input, "WI");
          const wsState = await workspaceStateSummary(input, "WI");
          const planState = filingPlanStateSummary(input, "WI", false);
          const compactPlanState = filingPlanStateSummary(input, "WI", true);

          const netBalance = result.state.refundCents - result.state.amountOwedCents;
          const settlementTax = result.state.totalTaxCents;
          const absorbed = result.state.absorbedRefundableCreditsCents ?? 0;
          expect(absorbed).toBeGreaterThan(0);

          for (const summary of [calcState, wsState, planState, compactPlanState]) {
            expect(summary.totalTaxCents).toBe(settlementTax);
            expect(summary.taxBeforeRefundableCreditsCents).toBe(explainedTax);
            expect(summary.refundableCreditsCents).toBe(explainedCredits);
            expect(explainedTax - explainedCredits).toBeLessThanOrEqual(settlementTax);
          }
          expect(calcState.withholdingCents! + calcState.estimatedPaymentsCents! + explainedCredits - explainedTax).toBe(netBalance);
          expect(calcState.refundOrOwedCents).toBe(netBalance);
          expect(wsState.refundOrOwedCents).toBe(netBalance);
          expect(planState.refundOrOwedCents).toBe(netBalance);

          const plan = buildFilingPlan(input, result);
          const coverText = await pdfTextOf(await buildCoverChecklistPdf(input.taxYear, plan, [{ code: "WI", isOfficialForm: true }]));
          expect(coverText).toContain(
            `WI: Form Tax: ${formatUsd(explainedTax)} | Refundable Credits: ${formatUsd(explainedCredits)} | Net Tax: ${formatUsd(settlementTax)}`,
          );
          if (explainedTax !== settlementTax) {
            expect(coverText).not.toContain(`WI: Tax: ${formatUsd(explainedTax)} |`);
          }
        },
      ),
      { numRuns: 10 },
    );
  });

  it("matches reconciliation Net Tax and Form Tax labels on WI returns with refundable EIC", async () => {
    const input = wiInput(30_000, 1, 200);
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(parsed);
    const explainedTax = explainAmount(input, "WI", "total-tax");
    const explainedCredits = explainAmount(input, "WI", "credits");
    const settlementTax = result.state.totalTaxCents;
    const netBalance = result.state.refundCents - result.state.amountOwedCents;
    expect(explainedCredits).toBeGreaterThan(0);
    expect(explainedTax).toBeGreaterThan(settlementTax);

    const plan = buildFilingPlan(input, result);
    const coverText = await pdfTextOf(await buildCoverChecklistPdf(input.taxYear, plan, [{ code: "WI", isOfficialForm: true }]));
    expect(coverText).toContain(
      `WI: Form Tax: ${formatUsd(explainedTax)} | Refundable Credits: ${formatUsd(explainedCredits)} | Net Tax: ${formatUsd(settlementTax)}`,
    );

    const reconciledNet = reconcileExternalTotals(
      parsed,
      result,
      {
        federal: {
          agiCents: result.federal.agiCents,
          taxableIncomeCents: result.federal.taxableIncomeCents,
          totalTaxCents: result.federal.totalTaxCents,
          refundOrOwedCents: form1040NetBalanceCents(result.federal),
        },
        states: [{ code: "WI", totalTaxCents: settlementTax, refundOrOwedCents: netBalance }],
      },
      0,
    );
    expect(reconciledNet.matched).toBe(true);
    expect(reconciledNet.exactMatched).toBe(true);
  });

  it("preserves absorbed refundable credits on part-year MN returns when credits exceed positive tax", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      state: "MN",
      roundingMode: "wholeDollar",
      primaryAge: 34,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Northstar Co",
          box1WagesCents: 3_500_000,
          box2FedWithheldCents: 150_000,
          state: "MN",
          box16StateWagesCents: 2_500_000,
          box17StateWithheldCents: 50_000,
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [
          { age: 4, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { age: 7, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
      },
      earnedIncomeCredit: {
        qualifyingChildrenCount: 2,
        meetsAgeAndResidencyRules: true,
        canBeClaimedAsDependent: false,
        isQualifyingChildOfAnother: false,
      },
      partYearStates: [{ state: "MN", residency: "part_year", residentDays: 200, stateSourceIncomeCents: 2_500_000 }],
    };
    const parsed = TaxReturnInputSchema.parse(input);
    const result = calculateReturn(parsed);
    const mn = result.stateReturns?.find((entry) => entry.code === "MN");
    expect(mn !== undefined).toBe(true);
    if (!mn) return;
    expect(mn.totalTaxCents).toBe(0);
    expect(mn.absorbedRefundableCreditsCents ?? 0).toBeGreaterThan(0);
    expect(mn.preCreditAbsorbedRefundableCreditsCents).toBe(mn.absorbedRefundableCreditsCents);

    const explainedTax = explainAmount(input, "MN", "total-tax");
    const explainedCredits = explainAmount(input, "MN", "credits");
    expect(explainedTax).toBe(mn.absorbedRefundableCreditsCents);
    expect(explainedCredits).toBe((mn.refundableCreditsCents ?? 0) + (mn.absorbedRefundableCreditsCents ?? 0));

    const calcState = calculateStateSummary(input, "MN");
    const wsState = await workspaceStateSummary(input, "MN");
    const planState = filingPlanStateSummary(input, "MN", false);
    const compactPlanState = filingPlanStateSummary(input, "MN", true);
    for (const summary of [calcState, wsState, planState, compactPlanState]) {
      expect(summary.totalTaxCents).toBe(0);
      expect(summary.taxBeforeRefundableCreditsCents).toBe(explainedTax);
      expect(summary.refundableCreditsCents).toBe(explainedCredits);
    }

    const plan = buildFilingPlan(input, result);
    const coverText = await pdfTextOf(await buildCoverChecklistPdf(input.taxYear, plan, [{ code: "MN", isOfficialForm: true }]));
    expect(coverText).toContain(
      `MN: Form Tax: ${formatUsd(explainedTax)} | Refundable Credits: ${formatUsd(explainedCredits)} | Net Tax: ${formatUsd(0)}`,
    );
  });

  it("exposes taxBeforeRefundableCreditsCents and refundableCreditsCents consistently across NY IT-201 and IT-203 returns", async () => {
    for (const partYear of [false, true]) {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: partYear ? 18_000 : 20_000, max: partYear ? 30_000 : 45_000 }),
          fc.integer({ min: 1, max: 2 }),
          fc.integer({ min: 0, max: 1_800 }),
          async (wagesDollars, childCount, withheldDollars) => {
            const input = nyInput(wagesDollars, childCount, withheldDollars, partYear);
            const parsed = TaxReturnInputSchema.parse(input);
            const result = calculateReturn(parsed);
            const nyState = result.stateReturns?.find((entry) => entry.code === "NY") ?? result.state;
            const explainedTax = explainAmount(input, "NY", "total-tax");
            const explainedCredits = explainAmount(input, "NY", "credits");
            expect(explainedCredits).toBeGreaterThan(0);

            const calcState = calculateStateSummary(input, "NY");
            const wsState = await workspaceStateSummary(input, "NY");
            const planState = filingPlanStateSummary(input, "NY", false);
            const compactPlanState = filingPlanStateSummary(input, "NY", true);
            const netBalance = nyState.refundCents - nyState.amountOwedCents;

            for (const summary of [calcState, wsState, planState, compactPlanState]) {
              expect(summary.totalTaxCents).toBe(nyState.totalTaxCents);
              expect(summary.taxBeforeRefundableCreditsCents).toBe(nyState.totalTaxCents);
              expect(summary.taxBeforeRefundableCreditsCents).toBe(explainedTax);
              expect(summary.refundableCreditsCents).toBe(explainedCredits);
            }
            expect(calcState.withholdingCents! + calcState.estimatedPaymentsCents! + explainedCredits - explainedTax).toBe(netBalance);
            expect(calcState.refundOrOwedCents).toBe(netBalance);
            expect(wsState.refundOrOwedCents).toBe(netBalance);
            expect(planState.refundOrOwedCents).toBe(netBalance);

            const plan = buildFilingPlan(input, result);
            const coverText = await pdfTextOf(await buildCoverChecklistPdf(input.taxYear, plan, [{ code: "NY", isOfficialForm: true }]));
            expect(coverText).toContain(
              `NY: Form Tax: ${formatUsd(explainedTax)} | Refundable Credits: ${formatUsd(explainedCredits)} | Net Tax: ${formatUsd(nyState.totalTaxCents)}`,
            );
          },
        ),
        { numRuns: 5 },
      );
    }
  });

  it("omits refundable credit summary fields and cover-checklist label when refundable credits are zero", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("WI", "NC") as fc.Arbitrary<"WI" | "NC">,
        fc.integer({ min: 45_000, max: 90_000 }),
        async (stateCode, wagesDollars) => {
          const input: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "single",
            state: stateCode,
            roundingMode: "wholeDollar",
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Employer Co",
                box1WagesCents: wagesDollars * 100,
                box2FedWithheldCents: 600_000,
                state: stateCode,
                box16StateWagesCents: wagesDollars * 100,
                box17StateWithheldCents: 250_000,
              },
            ],
            federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
          };
          const parsed = TaxReturnInputSchema.parse(input);
          const result = calculateReturn(parsed);

          for (const summary of [
            calculateStateSummary(input, stateCode),
            await workspaceStateSummary(input, stateCode),
            filingPlanStateSummary(input, stateCode, false),
            filingPlanStateSummary(input, stateCode, true),
          ]) {
            expect(summary.totalTaxCents).toBe(result.state.totalTaxCents);
            expect(Object.hasOwn(summary, "taxBeforeRefundableCreditsCents")).toBe(false);
            expect(Object.hasOwn(summary, "refundableCreditsCents")).toBe(false);
          }

          const plan = buildFilingPlan(input, result);
          const coverText = await pdfTextOf(await buildCoverChecklistPdf(input.taxYear, plan, [{ code: stateCode, isOfficialForm: true }]));
          expect(coverText).toContain(`${stateCode}: Tax: ${formatUsd(result.state.totalTaxCents)} | Withheld:`);
          expect(coverText).not.toContain("Refundable Credits:");
        },
      ),
      { numRuns: 6 },
    );
  });
});
