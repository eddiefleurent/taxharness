import assert from "node:assert/strict";
import { z } from "zod";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { interviewChecklist, planInterview, scheduleTwoPartTwoTaxCents } from "../../src/tax/index.js";
import type { HeadlessClient } from "./mcp-headless-client.js";

const record = z.record(z.string(), z.unknown());
const diagnostics = z.array(
  z.object({ code: z.string(), message: z.string(), confirmable: z.boolean().optional(), confirmLabel: z.string().optional() }),
);

function set(field: string, value: unknown) {
  return { op: "set", field, value };
}

function add(collection: string, item: Record<string, unknown>) {
  return { op: "add", collection, record: item };
}

function update(collection: string, id: string, changes: Record<string, unknown>) {
  return { op: "update", collection, id, changes };
}

async function assertEditorResult(
  client: HeadlessClient,
  workspace: string,
  rawExpected: Record<string, unknown>,
  semanticChecks: Set<string>,
  revision = 3,
) {
  const input = TaxReturnInputSchema.parse(rawExpected);
  const stored = await client.call("taxharness_workspace_status", { workspace, includeInput: true });
  assert.equal(stored.revision, revision);
  assert.deepEqual(TaxReturnInputSchema.parse(stored.input), input);
  const result = calculateReturn(input);
  const plan = buildFilingPlan(input, result);
  const calculation = await client.call("taxharness_calculate", { workspace });
  assert.equal(calculation.taxYear, result.federal.taxYear);
  assert.equal(calculation.filingStatus, result.filingStatus);
  assert.equal(calculation.roundingMode, input.roundingMode);
  assert.equal(calculation.filingReadiness, plan.readinessStatus);
  assert.deepEqual(calculation.invariants, []);
  const federal = record.parse(calculation.federal);
  const f = result.federal;
  assert.deepEqual(federal, {
    wagesCents: f.wagesCents,
    totalIncomeCents: f.totalIncomeCents,
    adjustmentsCents: f.adjustmentsCents,
    agiCents: f.agiCents,
    deductionUsed: f.deductionUsed,
    deductionCents: f.deductionCents,
    qbiDeductionCents: f.qbiDeductionCents,
    obbbDeductionsCents: f.obbbDeductionsCents,
    taxableIncomeCents: f.taxableIncomeCents,
    incomeTaxCents: f.incomeTaxCents,
    amtCents: f.amtCents,
    priorYearAmtCreditUsedCents: f.priorYearAmtCreditUsedCents,
    earlyDistributionPenaltyCents: f.earlyDistributionPenaltyCents,
    seTaxCents: f.seTaxCents,
    niitCents: f.niitCents,
    additionalMedicareTaxCents: f.additionalMedicareTaxCents,
    foreignTaxCreditCents: f.foreignTaxCreditCents,
    childAndDependentCareCreditCents: f.childAndDependentCareCreditCents,
    educationNonrefundableCreditCents: f.educationNonrefundableCreditCents,
    educationRefundableCreditCents: f.educationRefundableCreditCents,
    netPremiumTaxCreditCents: f.netPremiumTaxCreditCents,
    excessAptcRepaymentCents: f.excessAptcRepaymentCents,
    earnedIncomeCreditCents: f.earnedIncomeCreditCents,
    excessSocialSecurityCreditCents: f.excessSocialSecurityCreditCents,
    childTaxCreditAndOdcCents: f.childTaxCreditAndOdcCents,
    additionalChildTaxCreditCents: f.additionalChildTaxCreditCents,
    scheduleRCreditCents: f.scheduleRCreditCents ?? 0,
    otherTaxesCents: scheduleTwoPartTwoTaxCents(f),
    totalTaxCents: f.totalTaxCents,
    totalWithheldCents: f.totalWithheldCents,
    estimatedPaymentsCents: f.estimatedPaymentsCents,
    totalPaymentsCents: f.totalPaymentsCents,
    refundOrOwedCents: f.refundOrOwedCents,
  });
  const directStates = result.stateReturns ?? (result.state.status !== "federal_only" ? [result.state] : []);
  assert.deepEqual(
    z.array(record).parse(calculation.states),
    directStates.map((state) => ({
      code: state.code,
      name: state.name,
      status: state.status,
      formName: state.formName,
      taxableIncomeCents: state.taxableIncomeCents,
      totalTaxCents: state.totalTaxCents,
      withholdingCents: state.withholdingCents,
      estimatedPaymentsCents: state.estimatedPaymentsCents,
      refundCents: state.refundCents,
      amountOwedCents: state.amountOwedCents,
      refundOrOwedCents: state.refundCents - state.amountOwedCents,
      ...("residency" in state && "apportionmentRatio" in state && "otherStateTaxCreditCents" in state
        ? {
            residency: state.residency,
            apportionmentRatio: state.apportionmentRatio,
            otherStateTaxCreditCents: state.otherStateTaxCreditCents,
          }
        : {}),
    })),
  );
  if (directStates.length > 0) semanticChecks.add("full-state-calculation");
  const { warnings, blockingReasons, manualSteps, ...mcpPlan } = await client.call("taxharness_filing_plan", { workspace, compact: false });
  const { blockingReasons: planReasons, manualSteps: planManualSteps, ...expectedPlan } = plan;
  assert.deepEqual(mcpPlan, expectedPlan);
  assert.deepEqual(diagnostics.parse(blockingReasons), planReasons);
  assert.deepEqual(diagnostics.parse(manualSteps), planManualSteps);
  assert.deepEqual(
    diagnostics.parse(warnings).map((warning) => warning.code),
    result.warnings.map((warning) => warning.code),
  );
  const validated = await client.call("taxharness_validate", { workspace });
  assert.equal(validated.ok, true);
  assert.equal(validated.filingReadiness, plan.readinessStatus);
  return result.federal;
}

async function assertRevision(client: HeadlessClient, workspace: string, expectedRevision: number, operations: Record<string, unknown>[]) {
  const response = await client.call("taxharness_workspace_patch", { workspace, expectedRevision, operations });
  assert.equal(response.revision, expectedRevision + 1);
}

const wages = {
  id: "editor-wages",
  owner: "primary",
  employer: "Synthetic employer",
  box1WagesCents: 9_000_000,
  box2FedWithheldCents: 300_000,
  box3SsWagesCents: 9_000_000,
};
const game = { id: "editor-gambling", payerName: "Synthetic game", box1GrossWinningsCents: 40_000 };
const partYearStates = [
  { state: "NC", residency: "part_year", apportionmentRatio: 0.5, startDate: "2025-01-01", endDate: "2025-06-30" },
  { state: "SC", residency: "part_year", apportionmentRatio: 0.5, startDate: "2025-07-01", endDate: "2025-12-31" },
];

async function contextual(client: HeadlessClient, semanticChecks: Set<string>) {
  const workspace = "review-context";
  const setup = { taxYear: 2025, filingStatus: "mfj", state: "SC", roundingMode: "cents", partYearStates };
  const opened = await client.call("taxharness_workspace_open", { workspace, ...setup });
  assert.equal(opened.revision, 1);
  const blank = await client.call("taxharness_workspace_status", { workspace, includeInput: true });
  assert.deepEqual(TaxReturnInputSchema.parse(blank.input), TaxReturnInputSchema.parse(setup));
  const lot = {
    id: "startup-stock",
    source: "1099-b",
    broker: "Synthetic broker",
    description: "Synthetic stock",
    term: "long",
    dateAcquired: "2018-05-01",
    dateSold: "2025-05-01",
    proceedsCents: 960_000,
    costBasisCents: 320_000,
  };
  const hsa = {
    coverage: "family",
    spouseCoverage: "family",
    eligibleMonths: 9,
    spouseEligibleMonths: 8,
    directContributionsCents: 83_000,
    spouseDirectContributionsCents: 64_000,
    age55OrOlder: true,
    spouseAge55OrOlder: true,
    lastMonthRule: true,
    spouseLastMonthRule: true,
    primaryFamilyLimitCents: 470_000,
    lastMonthRuleFailureCents: 3000,
    spouseLastMonthRuleFailureCents: 4000,
    qhfdFailureCents: 1000,
    spouseQhfdFailureCents: 2000,
    priorYearExcessHsaCents: 500,
    spousePriorYearExcessHsaCents: 600,
    yearEndAccountValueCents: 172_000,
    spouseYearEndAccountValueCents: 250_000,
  };
  const scheduleA = {
    charitableCashCents: 3_600_000,
    stateAndLocalTaxesCents: 150_000,
    stateAndLocalGeneralSalesTaxCents: 200_000,
    gamblingLossesCents: 61_000,
  };
  const qsbs = {
    isQsbs: true,
    qsbsIssuer: "Synthetic issuer",
    qsbsAcquiredDate: "2018-05-01",
    qsbsExclusionPercent: 100,
    qsbsAggregateBasisCents: 430_000,
    qsbsPriorEligibleGainCents: 100_000,
  };
  await assertRevision(client, workspace, 1, [add("w2s", wages), add("capitalLots", lot), add("formW2Gs", game)]);
  await assertRevision(client, workspace, 2, [
    set("roundingMode", "wholeDollar"),
    { op: "update", collection: "partYearStates", index: 0, changes: { residentDays: 181 } },
    set("scheduleA", scheduleA),
    set("hsa", hsa),
    set("primaryBlind", true),
    set("spouseBlind", true),
    update("capitalLots", lot.id, qsbs),
  ]);
  const expectedContextual = {
    ...setup,
    roundingMode: "wholeDollar",
    partYearStates: partYearStates.map((entry) => (entry.state === "NC" ? { ...entry, residentDays: 181 } : entry)),
    w2s: [wages],
    formW2Gs: [game],
    capitalLots: [{ ...lot, ...qsbs }],
    scheduleA,
    hsa,
    primaryBlind: true,
    spouseBlind: true,
  };
  const federal = await assertEditorResult(client, workspace, expectedContextual, semanticChecks);
  const parsedContextual = TaxReturnInputSchema.parse(expectedContextual);
  const mcpInterview = await client.call("taxharness_interview", { workspace, includeChecklist: true });
  const expectedInterview = planInterview(parsedContextual, {});
  assert.deepEqual(mcpInterview.checklist, interviewChecklist(parsedContextual.taxYear, expectedInterview, {}));
  semanticChecks.add("editor-interview-checklist");
  assert.equal(federal.deductionUsed, "itemized");
  assert.equal(federal.scheduleA?.saltElection, "sales");
  assert.equal(federal.scheduleA?.gamblingLossesCents, 40_000);
  assert.equal(federal.hsa?.primary.part3TotalIncomeCents, 4000);
  assert.equal(federal.hsa?.spouse?.part3TotalIncomeCents, 6000);
}

async function specialized(client: HeadlessClient, semanticChecks: Set<string>) {
  const workspace = "business-investor-review";
  const setup = { taxYear: 2026, filingStatus: "single", state: "none", roundingMode: "cents" };
  assert.equal((await client.call("taxharness_workspace_open", { workspace, ...setup })).revision, 1);
  const business = {
    id: "sample-business",
    businessName: "Synthetic services",
    grossReceiptsCents: 4_500_000,
    startedOrAcquiredInYear: true,
  };
  const breaks = {
    vehicleMethod: "standard_mileage",
    businessMiles: 1200,
    applyMealsFiftyPercentCap: true,
    grossMealsCents: 121_000,
    startupCosts: { totalCostCents: 310_000, placedInServiceDate: "2026-03-01", priorAmortizationCents: 0 },
  };
  const obbbDeductions = { nonItemizerCharitableCashCents: 120_000 };
  const form6781 = {
    netSection1256GainLossCents: 100_000,
    mixedStraddleElection: true,
    straddleByStraddleElection: true,
    mixedStraddleAccountElection: true,
  };
  const section1244 = { losses: [{ description: "Synthetic LLC stock", costBasisCents: 350_000, proceedsCents: 150_000, term: "short" }] };
  const form982 = {
    canceledDebtCents: 80_000,
    liabilitiesBeforeDischargeCents: 320_000,
    assetsFmvBeforeDischargeCents: 300_000,
    insolvency: true,
    nolReductionCents: 7500,
    basisReductionCents: 12500,
  };
  const nolCarryforward = { pre2018CarryforwardCents: 37_000, post2017CarryforwardCents: 55_000 };
  await assertRevision(client, workspace, 1, [add("w2s", wages), add("scheduleCBusinesses", business)]);
  await assertRevision(client, workspace, 2, [
    update("scheduleCBusinesses", business.id, breaks),
    set("obbbDeductions", obbbDeductions),
    set("form6781", form6781),
    set("section1244", section1244),
    set("form982", form982),
    set("nolCarryforward", nolCarryforward),
  ]);
  const expected = {
    ...setup,
    w2s: [wages],
    scheduleCBusinesses: [{ ...business, ...breaks }],
    obbbDeductions,
    form6781,
    section1244,
    form982,
    nolCarryforward,
  };
  const federal = await assertEditorResult(client, workspace, expected, semanticChecks);
  assert.equal(federal.form6781?.line8ShortTermGainLossCents, 40_000);
  assert.equal(federal.form6781?.line9LongTermGainLossCents, 60_000);
  assert.equal(federal.section1244?.ordinaryLossAllowedCents, 200_000);
  assert.equal(federal.form982?.excludedCanceledDebtCents, 20_000);
  assert.equal(federal.form982?.taxableCanceledDebtCents, 60_000);
  assert.equal(federal.obbbDeductions?.nonItemizerCharitableDeductionCents, 100_000);
  assert.equal(federal.scheduleCBreaks?.totalMealsDeductionCents, 60_500);
  assert.equal(federal.scheduleCBreaks?.totalStartupDeductionCents, 310_000);
  assert.equal(federal.nolCarryforward?.allowedDeductionCents, 92_000);
  const scheduleA = { mortgageInsurancePremiumsCents: 98_000, charitableCashCents: 2_500_000, gamblingLossesCents: 30_000 };
  const lowerWages = { box1WagesCents: 3_000_000, box3SsWagesCents: 3_000_000 };
  await assertRevision(client, workspace, 3, [
    set("form6781", null),
    set("section1244", null),
    set("form982", null),
    set("nolCarryforward", null),
    set("scheduleA", scheduleA),
    add("formW2Gs", game),
    update("w2s", wages.id, lowerWages),
  ]);
  const { form6781: cleared6781, section1244: cleared1244, form982: cleared982, nolCarryforward: clearedNol, ...cleared } = expected;
  const itemized = await assertEditorResult(
    client,
    workspace,
    { ...cleared, w2s: [{ ...wages, ...lowerWages }], formW2Gs: [game], scheduleA },
    semanticChecks,
    4,
  );
  assert.equal(itemized.deductionUsed, "itemized");
  assert.equal(itemized.scheduleA?.mortgageInsurancePremiumsCents, 98_000);
  assert.equal(itemized.scheduleA?.gamblingLossesCents, 27_000);
}

export async function editorParity(client: HeadlessClient, semanticChecks: Set<string>): Promise<void> {
  await contextual(client, semanticChecks);
  await specialized(client, semanticChecks);
}
