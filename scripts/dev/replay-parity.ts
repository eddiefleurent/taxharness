import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn, type Federal1040Result } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { scheduleTwoPartTwoTaxCents } from "../../src/tax/index.js";
import { workspaceDocumentReadiness } from "../../src/ui/draft/return-state.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { calculationSchema, type ParityPlan, planSchema, toolResultSchema, validationSchema } from "./replay-parity-schema.js";

const d = (dollars: number): number => dollars * 100;
type W2 = NonNullable<TaxReturnInputDraft["w2s"]>[number];
export type ParityHousehold = { id: string; label: string; input: TaxReturnInputDraft };
export type FederalSnapshot = Pick<
  Federal1040Result,
  "agiCents" | "taxableIncomeCents" | "incomeTaxCents" | "otherTaxesCents" | "totalTaxCents" | "totalPaymentsCents"
> & { refundCents: number; amountOwedCents: number };
export type StateSnapshot = {
  code: string;
  taxableIncomeCents: number;
  totalTaxCents: number;
  refundCents: number;
  amountOwedCents: number;
  refundOrOwedCents: number;
};
export type PlanSnapshot = {
  readyToFile: boolean;
  readinessStatus: string;
  blockingCodes: string[];
  manualStepCodes: string[];
  optionEligibility: Record<string, boolean>;
  presentSectionIds: string[];
  statePortalCodes: string[];
  requiredAttachments: string[];
  expectedFederal: Record<string, number | string>;
  expectedStates: Array<Record<string, number | string>>;
};
export type ParitySnapshot = {
  federal: FederalSnapshot;
  states: StateSnapshot[];
  readinessStatus: string;
  blockerCodes: string[];
  validationBlockerCodes: string[];
  invariantCodes: string[];
  manualStepCodes: string[];
  reviewQueueBlockingCodes: string[];
  filingPlan: PlanSnapshot;
};
export type ParityHouseholdResult = { id: string; label: string; ui: ParitySnapshot; mcp: ParitySnapshot; discrepancies: string[] };
type Row = { code: string };
const sorted = (values: readonly string[]): string[] => [...values].sort();
const codes = (rows: readonly Row[] | undefined): string[] => sorted((rows ?? []).map((row) => row.code));
const w2 = (over: Pick<W2, "box1WagesCents" | "box2FedWithheldCents"> & Partial<W2>): W2 => ({
  id: "w2-1",
  owner: "primary",
  employer: "Synthetic Employer",
  ...over,
});
const stateW2 = (state: W2["state"], wages: number, fed: number, stateWh: number): W2 =>
  w2({ state, box1WagesCents: wages, box2FedWithheldCents: fed, box16StateWagesCents: wages, box17StateWithheldCents: stateWh });
const base = (over: Partial<TaxReturnInputDraft>): TaxReturnInputDraft => ({
  taxYear: 2025,
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  ...over,
});
export function syntheticHouseholds(): ParityHousehold[] {
  return [
    {
      id: "w2-brokerage-md-montgomery",
      label: "W-2 + brokerage + MD Montgomery County local tax",
      input: base({
        filingStatus: "single",
        state: "MD",
        mdCounty: "Montgomery",
        w2s: [stateW2("MD", d(120_000), d(18_000), d(5_000))],
        form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: d(500) }],
        capitalLots: [
          {
            id: "lot-1",
            source: "1099-b",
            broker: "Synthetic Brokerage",
            description: "Synthetic Index Fund",
            term: "long",
            covered: true,
            dateAcquired: "2024-01-15",
            dateSold: "2025-06-01",
            proceedsCents: d(20_000),
            costBasisCents: d(12_000),
            washSaleDisallowedCents: 0,
          },
        ],
      }),
    },
    {
      id: "mfj-dependents-schedule-h-1099q",
      label: "MFJ + dependent + Schedule H + Form 1099-Q",
      input: base({
        filingStatus: "mfj",
        state: "none",
        federalDependentCredits: {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          specialSituations: false,
          dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
        },
        w2s: [w2({ box1WagesCents: d(90_000), box2FedWithheldCents: d(9_000) })],
        scheduleH: {
          cashWagesCents: d(10_000),
          socialSecurityMedicareWithheldCents: d(765),
          federalIncomeTaxWithheldCents: d(100),
          employees: [{ cashWagesCents: d(10_000), futaWagesCents: d(10_000), maxQuarterlyWagesCents: d(10_000) }],
        },
        form1099Qs: [
          {
            box1GrossDistributionCents: d(20_000),
            box2EarningsCents: d(4_000),
            box3BasisCents: d(16_000),
            qualifiedEducationExpensesCents: d(10_000),
            educationCreditClaimedExpensesCents: d(2_000),
            penaltyExceptionAmountCents: d(400),
          },
        ],
      }),
    },
    {
      id: "self-employed-qbi-2210-schedule-ai",
      label: "Self-employed Schedule C + QBI + Form 2210 Schedule AI",
      input: base({
        filingStatus: "single",
        state: "none",
        w2s: [w2({ box1WagesCents: d(20_000), box2FedWithheldCents: d(2_000) })],
        scheduleCNetProfitCents: d(80_000),
        form2210: {
          priorYearTaxCents: d(12_000),
          priorYearAgiCents: 0,
          quarterlyAnnualizedIncomeCents: [d(15_000), d(20_000), d(25_000), d(20_000)],
        },
      }),
    },
    {
      id: "kiddie-tax-complete-parent",
      label: "Form 8615 kiddie tax with complete parent information",
      input: base({
        filingStatus: "single",
        primaryClaimable: true,
        state: "none",
        fedEstimatedPaymentsCents: d(4_000),
        form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: d(20_000) }],
        form8615: { childSubjectToKiddieTax: true, parentFilingStatus: "mfj", parentTaxableIncomeCents: d(100_000) },
      }),
    },
    {
      id: "kiddie-tax-missing-parent",
      label: "Form 8615 kiddie tax with missing parent information",
      input: base({
        filingStatus: "single",
        primaryClaimable: true,
        state: "none",
        fedEstimatedPaymentsCents: d(4_000),
        form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: d(20_000) }],
        form8615: { childSubjectToKiddieTax: true },
      }),
    },
    {
      id: "part-year-ny-nj",
      label: "Part-year/nonresident NY + NJ multi-state",
      input: base({
        filingStatus: "mfj",
        state: "NJ",
        w2s: [stateW2("NJ", d(150_000), d(20_000), d(6_000))],
        partYearStates: [
          { state: "NY", residency: "nonresident", apportionmentRatio: 0.4 },
          { state: "NJ", residency: "part_year", apportionmentRatio: 0.6, residentDays: 200 },
        ],
      }),
    },
  ];
}
function federalSnapshot(values: Omit<FederalSnapshot, "refundCents" | "amountOwedCents">, refundOrOwedCents: number): FederalSnapshot {
  return { ...values, refundCents: Math.max(0, refundOrOwedCents), amountOwedCents: Math.max(0, -refundOrOwedCents) };
}
const stateSnapshots = (states: readonly StateSnapshot[]): StateSnapshot[] =>
  states.map(({ code, taxableIncomeCents, totalTaxCents, refundCents, amountOwedCents, refundOrOwedCents }) => ({
    code,
    taxableIncomeCents,
    totalTaxCents,
    refundCents,
    amountOwedCents,
    refundOrOwedCents,
  }));
function planSnapshot(plan: ParityPlan): PlanSnapshot {
  const optionEligibility: Record<string, boolean> = {};
  for (const option of plan.options) optionEligibility[option.id] = option.eligible;
  return {
    readyToFile: plan.readyToFile,
    readinessStatus: plan.readinessStatus,
    blockingCodes: codes(plan.blockingReasons),
    manualStepCodes: codes(plan.manualSteps),
    optionEligibility,
    presentSectionIds: sorted(plan.sections.filter((s) => s.present).map((s) => s.id)),
    statePortalCodes: sorted(plan.statePortals.map((p) => p.code)),
    requiredAttachments: sorted(plan.paperPacket.requiredAttachments),
    expectedFederal: { ...plan.expectedTotals.federal },
    expectedStates: plan.expectedTotals.states.map(
      ({ code, status, residency, taxableIncomeCents, totalTaxCents, withholdingCents, refundOrOwedCents }) => ({
        code,
        status,
        residency,
        taxableIncomeCents,
        totalTaxCents,
        withholdingCents,
        refundOrOwedCents,
      }),
    ),
  };
}
export function runUiPath(input: TaxReturnInputDraft): ParitySnapshot {
  const result = calculateReturn(input);
  const readiness = workspaceDocumentReadiness(input, result, input.state ?? null).readiness ?? filingReadiness(input, result);
  const queue = buildReviewQueue({ input, result, readiness, openFindings: [], audit: [], importWarnings: [] });
  const f = result.federal;
  const states =
    result.stateReturns && result.stateReturns.length > 0
      ? result.stateReturns
      : result.state.status !== "federal_only"
        ? [result.state]
        : [];
  const blockerCodes = codes(readiness.reasons);
  const blockingQueueCodes = queue.items.filter((i) => i.category === "blocking").flatMap((i) => (i.code ? [i.code] : []));
  return {
    federal: federalSnapshot(
      {
        agiCents: f.agiCents,
        taxableIncomeCents: f.taxableIncomeCents,
        incomeTaxCents: f.incomeTaxCents,
        otherTaxesCents: scheduleTwoPartTwoTaxCents(f),
        totalTaxCents: f.totalTaxCents,
        totalPaymentsCents: f.totalPaymentsCents,
      },
      f.refundOrOwedCents,
    ),
    states: stateSnapshots(states.map((state) => ({ ...state, refundOrOwedCents: state.refundCents - state.amountOwedCents }))),
    readinessStatus: readiness.status,
    blockerCodes,
    validationBlockerCodes: blockerCodes,
    invariantCodes: codes(result.invariants),
    manualStepCodes: codes(readiness.manualSteps),
    reviewQueueBlockingCodes: sorted([...new Set(blockingQueueCodes)]),
    filingPlan: planSnapshot(buildFilingPlan(input, result)),
  };
}
function callMcp(name: string, input: TaxReturnInputDraft, id: number): unknown {
  const res = handleMcpRequest({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: { input } } });
  if (res === null || "error" in res) throw new Error(`MCP ${name} failed`);
  const raw = toolResultSchema.parse(res.result);
  if (raw.isError) throw new Error(`MCP ${name} returned an error`);
  return JSON.parse(raw.content[0]?.text ?? "{}");
}
export function runMcpPath(input: TaxReturnInputDraft): ParitySnapshot {
  const validated = validationSchema.parse(callMcp("taxharness_validate", input, 1));
  const calculated = calculationSchema.parse(callMcp("taxharness_calculate", input, 2));
  const plan = planSchema.parse(callMcp("taxharness_filing_plan", input, 3));
  const federal = calculated.federal;
  const blockerCodes = codes(calculated.blockingReasons);
  return {
    federal: federalSnapshot(
      {
        agiCents: federal.agiCents,
        taxableIncomeCents: federal.taxableIncomeCents,
        incomeTaxCents: federal.incomeTaxCents,
        otherTaxesCents: federal.otherTaxesCents,
        totalTaxCents: federal.totalTaxCents,
        totalPaymentsCents: federal.totalPaymentsCents,
      },
      federal.refundOrOwedCents,
    ),
    states: stateSnapshots(calculated.states ?? []),
    readinessStatus: String(calculated.filingReadiness ?? ""),
    blockerCodes,
    validationBlockerCodes: codes(validated.blockingReasons),
    invariantCodes: codes(calculated.invariants),
    manualStepCodes: codes(plan.manualSteps),
    reviewQueueBlockingCodes: blockerCodes,
    filingPlan: planSnapshot(plan),
  };
}
export function compareSnapshots(ui: ParitySnapshot, mcp: ParitySnapshot): string[] {
  const out: string[] = [];
  const check = (path: string, left: unknown, right: unknown): void => {
    if (JSON.stringify(left) !== JSON.stringify(right)) out.push(`${path}: ui=${JSON.stringify(left)} mcp=${JSON.stringify(right)}`);
  };
  for (const key of [
    "agiCents",
    "taxableIncomeCents",
    "incomeTaxCents",
    "otherTaxesCents",
    "totalTaxCents",
    "totalPaymentsCents",
    "refundCents",
    "amountOwedCents",
  ] as const)
    check(`federal.${key}`, ui.federal[key], mcp.federal[key]);
  check("states", ui.states, mcp.states);
  check("readinessStatus", ui.readinessStatus, mcp.readinessStatus);
  check("blockerCodes", ui.blockerCodes, mcp.blockerCodes);
  check("validationBlockerCodes", ui.validationBlockerCodes, mcp.validationBlockerCodes);
  check("invariantCodes", ui.invariantCodes, mcp.invariantCodes);
  check("manualStepCodes", ui.manualStepCodes, mcp.manualStepCodes);
  check("filingPlan", ui.filingPlan, mcp.filingPlan);
  return out;
}
export function runParityReplay(households: readonly ParityHousehold[] = syntheticHouseholds()): ParityHouseholdResult[] {
  return households.map(({ id, label, input }) => {
    const ui = runUiPath(input);
    const mcp = runMcpPath(input);
    const discrepancies = compareSnapshots(ui, mcp);
    const queueOnly = ui.reviewQueueBlockingCodes.filter((code) => !ui.blockerCodes.includes(code));
    if (queueOnly.length > 0) discrepancies.push(`reviewQueueBlockingCodes: ui-only=${queueOnly.join(",")}`);
    return { id, label, ui, mcp, discrepancies };
  });
}
const entry = process.argv[1] ?? "";
if (entry.endsWith("replay-parity.ts") || entry.endsWith("replay-parity.js")) {
  const results = runParityReplay();
  for (const result of results) {
    console.log(
      `${result.discrepancies.length === 0 ? "parity-ok" : "parity-diff"} ${result.id} readiness=${result.ui.readinessStatus} blockers=${result.ui.blockerCodes.join(",") || "-"}`,
    );
    for (const line of result.discrepancies) console.log(`  ${line}`);
  }
  const failed = results.filter((r) => r.discrepancies.length > 0).length;
  console.log(`replay-parity: ${results.length - failed}/${results.length} households in parity`);
  if (failed > 0) process.exitCode = 1;
}
