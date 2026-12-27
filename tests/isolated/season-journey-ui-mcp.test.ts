import { Window } from "happy-dom";
import { act, createElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS, EXACT_EXTERNAL_RECONCILE_TOLERANCE_CENTS } from "../../src/export/index.js";
import { formatUsd } from "../../src/export/transfer-sheet.js";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { Answers, Inventory } from "../../src/tax/index.js";
import { DEVICE_OWNER } from "../../src/ui/draft/draft-keys.js";
import { saveDraft } from "../../src/ui/draft/draft-store.js";
import { Workspace, type WorkspaceProps } from "../../src/ui/workbench/Workspace.js";

const McpCallResultSchema = z.object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string() })) });
const InterviewSchema = z.object({
  next: z.unknown(),
  missing: z.array(z.string()),
  review: z.array(z.string()),
  documents: z.array(z.object({ index: z.number(), form: z.string(), result: z.string() })),
});
const CalcSchema = z.object({ federal: z.object({ agiCents: z.number(), totalTaxCents: z.number(), refundOrOwedCents: z.number() }) });
const PlanSchema = z.object({
  readyToFile: z.boolean(),
  blockingReasons: z.array(z.object({ code: z.string(), message: z.string() })),
  options: z.array(z.object({ id: z.string(), eligible: z.boolean(), recommended: z.boolean(), estimatedCostUsd: z.string() })),
  expectedTotals: z.object({
    federal: z.object({
      agiCents: z.number(),
      taxableIncomeCents: z.number(),
      totalTaxCents: z.number(),
      totalPaymentsCents: z.number(),
      refundOrOwedCents: z.number(),
    }),
    states: z.array(z.object({ code: z.string(), status: z.string(), totalTaxCents: z.number(), refundOrOwedCents: z.number() })),
  }),
});
const ReconcileSchema = z.object({
  matched: z.boolean(),
  exactMatched: z.boolean(),
  readyToSubmit: z.boolean(),
  toleranceCents: z.number(),
});
const MissingCheckpointsSchema = z.object({ missingCheckpoints: z.object({ missingStates: z.array(z.string()) }) });

type PlanPayload = z.infer<typeof PlanSchema>;
interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const sessions: DomSession[] = [];
const WINDOW_KEYS =
  "window document navigator location history sessionStorage localStorage HTMLElement HTMLInputElement HTMLSelectElement HTMLButtonElement HTMLDetailsElement HTMLCanvasElement Element Node Text Event KeyboardEvent CustomEvent File FormData URL Blob".split(
    " ",
  );

function stubWindow(win: Window) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of WINDOW_KEYS) vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  vi.stubGlobal("getComputedStyle", win.getComputedStyle.bind(win));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
}

async function mountWorkspace(over: Partial<WorkspaceProps> = {}, existing?: Window): Promise<DomSession> {
  const win = existing ?? new Window({ url: "http://localhost:5173/" });
  stubWindow(win);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const session: DomSession = { win, container, root };
  sessions.push(session);
  const props: WorkspaceProps = { startWithSample: false, focusUpload: false, onHome: () => undefined, ...over };
  await act(async () => root.render(createElement(StrictMode, null, createElement(Workspace, props))));
  return session;
}

async function mountResumedDraft(taxInput: TaxReturnInputDraft, answers: Answers, inventory: Inventory = []): Promise<DomSession> {
  const win = new Window({ url: "http://localhost:5173/" });
  saveDraft(
    {
      taxInput,
      options: {
        taxYear: taxInput.taxYear,
        filingStatus: taxInput.filingStatus ?? "single",
        state: taxInput.state ?? "none",
        roundingMode: taxInput.roundingMode ?? "cents",
      },
      confirmations: {},
      importWarnings: [],
      answers,
      inventory,
      expectedIncomeTypes: [],
    },
    win.localStorage,
    { ownerId: DEVICE_OWNER, isSample: false },
  );
  const dom = await mountWorkspace({ resumeRequested: true }, win);
  await settleUntil(() => dom.container.querySelector('section[aria-label="Return summary"]') !== null);
  return dom;
}

async function reloadWorkspace(dom: DomSession): Promise<DomSession> {
  await act(async () => dom.root.unmount());
  const idx = sessions.indexOf(dom);
  if (idx >= 0) sessions.splice(idx, 1);
  dom.container.remove();
  const next = await mountWorkspace({ resumeRequested: true }, dom.win);
  await settleUntil(() => next.container.querySelector('section[aria-label="Return summary"]') !== null);
  return next;
}

function queryBy<T extends HTMLElement>(dom: DomSession, selector: string, ctor: { new (): T }): T {
  const found = dom.container.querySelector(selector);
  if (!(found instanceof ctor)) throw new Error(`Missing element: ${selector}`);
  return found;
}
const queryEl = (dom: DomSession, selector: string) => queryBy(dom, selector, HTMLElement);
const queryInput = (dom: DomSession, selector: string) => queryBy(dom, selector, HTMLInputElement);
const querySelect = (dom: DomSession, selector: string) => queryBy(dom, selector, HTMLSelectElement);

function buttonByText(dom: DomSession, label: string): HTMLButtonElement {
  const found = [...dom.container.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  if (!(found instanceof HTMLButtonElement)) throw new Error(`Missing button: ${label}`);
  return found;
}

const click = (el: HTMLElement) => act(async () => el.click());

function setInputValue(_dom: DomSession, input: HTMLInputElement, value: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function setSelectValue(_dom: DomSession, select: HTMLSelectElement, value: string) {
  return act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function settleUntil(check: () => boolean, timeoutMs = 15_000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error("Timed out waiting for UI state");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
}

function callMcp<T>(name: string, args: Record<string, unknown>, schema: z.ZodType<T>, expectError = false): T {
  const response = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  if (response === null || "error" in response) throw new Error(`Unexpected JSON-RPC error for ${name}: ${JSON.stringify(response)}`);
  const parsed = McpCallResultSchema.parse(response.result);
  expect(Boolean(parsed.isError), parsed.content[0]?.text).toBe(expectError);
  return schema.parse(JSON.parse(parsed.content[0]?.text ?? "{}"));
}

function dollarsText(cents: number): string {
  const abs = Math.abs(cents);
  return `${cents < 0 ? "-" : ""}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

async function openFileAndReconcile(dom: DomSession, plan: PlanPayload, perturbFedTaxCents = 0): Promise<void> {
  await click(buttonByText(dom, "4. File"));
  await settleUntil(() => dom.container.querySelector('[data-testid="external-summary"]') !== null);
  const fed = plan.expectedTotals.federal;
  await setInputValue(dom, queryInput(dom, '[data-testid="external-input-federal:agi"]'), dollarsText(fed.agiCents));
  await setInputValue(
    dom,
    queryInput(dom, '[data-testid="external-input-federal:tax"]'),
    dollarsText(sumSafeCents([fed.totalTaxCents, perturbFedTaxCents])),
  );
  await setInputValue(dom, queryInput(dom, '[data-testid="external-input-federal:payments"]'), dollarsText(fed.totalPaymentsCents));
  await setInputValue(dom, queryInput(dom, '[data-testid="external-input-federal:balance"]'), dollarsText(Math.abs(fed.refundOrOwedCents)));
  if (fed.refundOrOwedCents !== 0) {
    await setSelectValue(
      dom,
      querySelect(dom, '[data-testid="external-direction-federal:balance"]'),
      fed.refundOrOwedCents > 0 ? "refund" : "owed",
    );
  }
  for (const state of plan.expectedTotals.states.filter((s) => s.status === "calculated")) {
    await setInputValue(dom, queryInput(dom, `[data-testid="external-input-${state.code}:tax"]`), dollarsText(state.totalTaxCents));
    await setInputValue(
      dom,
      queryInput(dom, `[data-testid="external-input-${state.code}:balance"]`),
      dollarsText(Math.abs(state.refundOrOwedCents)),
    );
    if (state.refundOrOwedCents !== 0) {
      await setSelectValue(
        dom,
        querySelect(dom, `[data-testid="external-direction-${state.code}:balance"]`),
        state.refundOrOwedCents > 0 ? "refund" : "owed",
      );
    }
  }
}

function externalFromPlan(plan: PlanPayload, perturbFedTaxCents = 0) {
  const fed = plan.expectedTotals.federal;
  const states = plan.expectedTotals.states
    .filter((s) => s.status === "calculated")
    .map((s) => ({ code: s.code, totalTaxCents: s.totalTaxCents, refundOrOwedCents: s.refundOrOwedCents }));
  return {
    federal: {
      agiCents: fed.agiCents,
      taxableIncomeCents: fed.taxableIncomeCents,
      totalTaxCents: sumSafeCents([fed.totalTaxCents, perturbFedTaxCents]),
      totalPaymentsCents: fed.totalPaymentsCents,
      refundOrOwedCents: fed.refundOrOwedCents,
    },
    ...(states.length > 0 ? { states } : {}),
  };
}

function reconcileMcp(input: TaxReturnInputDraft, plan: PlanPayload, toleranceCents?: number, perturbFedTaxCents = 0) {
  const external = externalFromPlan(plan, perturbFedTaxCents);
  const args = toleranceCents === undefined ? { input, external } : { input, external, toleranceCents };
  return callMcp("taxharness_reconcile_external", args, ReconcileSchema);
}

function expectUiSummaryMatchesPlan(dom: DomSession, plan: PlanPayload) {
  const summary = queryEl(dom, 'section[aria-label="Return summary"]');
  expect(summary.textContent).toContain(`Federal AGI${formatUsd(plan.expectedTotals.federal.agiCents)}`);
  expect(summary.textContent).toContain(`Federal Total Tax${formatUsd(plan.expectedTotals.federal.totalTaxCents)}`);
  expect(summary.textContent).toContain(formatUsd(Math.abs(plan.expectedTotals.federal.refundOrOwedCents)));
}

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    await act(async () => session.root.unmount());
    await session.win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

describe("Filing-season end-to-end journeys across Workbench UI and local MCP", () => {
  it("Journey 1: simple W-2 first-time filer shows free route, exact source-to-return totals, and exact vs $1 tolerance parity", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-j1",
          owner: "primary",
          employer: "Starter Cafe Synthetic LLC",
          box1WagesCents: 6_200_000,
          box2FedWithheldCents: 650_000,
          box16StateWagesCents: 6_200_000,
          box17StateWithheldCents: 240_000,
          state: "NC",
        },
      ],
    };
    const answers: Answers = { states: "no", household: "no", jobs: "1", banks: "0", other: "no" };
    const inventory: Inventory = [{ form: "primaryW2", issuer: "Starter Cafe Synthetic LLC", status: "expected" }];

    const plan = callMcp("taxharness_filing_plan", { input }, PlanSchema);
    const calc = callMcp("taxharness_calculate", { input }, CalcSchema);
    const interview = callMcp("taxharness_interview", { input, answers, inventory }, InterviewSchema);
    expect(plan.readyToFile).toBe(true);
    expect(plan.options.find((o) => o.id === "cashapp")).toMatchObject({
      eligible: true,
      recommended: true,
      estimatedCostUsd: "$0 federal / $0 state",
    });
    expect(interview.missing).toEqual([]);
    expect(plan.expectedTotals.federal.agiCents).toBe(calc.federal.agiCents);

    const dom = await mountResumedDraft(input, answers, inventory);
    expectUiSummaryMatchesPlan(dom, plan);
    await openFileAndReconcile(dom, plan, 0);
    expect(dom.container.textContent).toContain("$0 federal / $0 state");
    expect(queryEl(dom, '[data-testid="external-summary-status"]').textContent).toBe("All totals match");
    expect(queryEl(dom, '[data-testid="external-summary-verdict"]').textContent).toBe("Every total matches to the cent.");

    expect(reconcileMcp(input, plan, EXACT_EXTERNAL_RECONCILE_TOLERANCE_CENTS, 0)).toMatchObject({
      matched: true,
      exactMatched: true,
      readyToSubmit: true,
      toleranceCents: 0,
    });

    await setInputValue(
      dom,
      queryInput(dom, '[data-testid="external-input-federal:tax"]'),
      dollarsText(sumSafeCents([plan.expectedTotals.federal.totalTaxCents, 100])),
    );
    expect(queryEl(dom, '[data-testid="external-summary-status"]').textContent).toBe("1 of 6 differ");
    expect(reconcileMcp(input, plan, EXACT_EXTERNAL_RECONCILE_TOLERANCE_CENTS, 100)).toMatchObject({
      matched: false,
      exactMatched: false,
      readyToSubmit: false,
    });

    await click(queryEl(dom, '[data-testid="external-summary-tolerance-toggle"]'));
    expect(queryEl(dom, '[data-testid="external-summary-status"]').textContent).toBe("All totals match within $1");
    expect(queryEl(dom, '[data-testid="external-summary-verdict"]').textContent).toBe("Every total matches within $1.");
    expect(reconcileMcp(input, plan, undefined, 100)).toMatchObject({
      matched: true,
      exactMatched: false,
      readyToSubmit: true,
      toleranceCents: DEFAULT_EXTERNAL_RECONCILE_TOLERANCE_CENTS,
    });
  });

  it("Journey 2: joint household with missing spouse W-2 blocks premature completion across reload, then reconciles after adding W-2", async () => {
    const employer = "Same Employer Hospital Synthetic";
    const incompleteInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-j2-primary",
          owner: "primary",
          employer,
          box1WagesCents: 8_200_000,
          box2FedWithheldCents: 950_000,
          box16StateWagesCents: 8_200_000,
          box17StateWithheldCents: 310_000,
          state: "",
        },
      ],
    };
    const answers: Answers = { states: "no", household: "no", jobs: "1", spouseJobs: "1", banks: "0", other: "no" };
    const inventory: Inventory = [
      { form: "primaryW2", issuer: employer, status: "expected" },
      { form: "spouseW2", issuer: employer, status: "expected" },
    ];

    const interviewBefore = callMcp("taxharness_interview", { input: incompleteInput, answers, inventory }, InterviewSchema);
    const planBefore = callMcp("taxharness_filing_plan", { input: incompleteInput }, PlanSchema);
    expect(interviewBefore.missing).toEqual(["Spouse W-2s · 0 of 1 entered"]);
    expect(planBefore.readyToFile).toBe(false);
    expect(reconcileMcp(incompleteInput, planBefore, 0)).toMatchObject({ matched: true, exactMatched: true, readyToSubmit: false });

    const reloaded = await reloadWorkspace(await mountResumedDraft(incompleteInput, answers, inventory));
    expectUiSummaryMatchesPlan(reloaded, planBefore);
    await openFileAndReconcile(reloaded, planBefore);
    expect(queryEl(reloaded, '[data-testid="external-summary-verdict"]').textContent).toContain("blocking items in 2. Review");

    const completeInput: TaxReturnInputDraft = {
      ...incompleteInput,
      w2s: [
        {
          id: "w2-j2-primary",
          owner: "primary",
          employer,
          box1WagesCents: 8_200_000,
          box2FedWithheldCents: 950_000,
          box16StateWagesCents: 8_200_000,
          box17StateWithheldCents: 310_000,
          state: "NC",
        },
        {
          id: "w2-j2-spouse",
          owner: "spouse",
          employer,
          box1WagesCents: 7_400_000,
          box2FedWithheldCents: 820_000,
          box16StateWagesCents: 7_400_000,
          box17StateWithheldCents: 280_000,
          state: "NC",
        },
      ],
    };
    const planAfter = callMcp("taxharness_filing_plan", { input: completeInput }, PlanSchema);
    expect(callMcp("taxharness_interview", { input: completeInput, answers, inventory }, InterviewSchema).missing).toEqual([]);
    expect(planAfter.readyToFile).toBe(true);
    expect(reconcileMcp(completeInput, planAfter, 0)).toMatchObject({ matched: true, exactMatched: true, readyToSubmit: true });

    const domComplete = await mountResumedDraft(completeInput, answers, inventory);
    expectUiSummaryMatchesPlan(domComplete, planAfter);
    await openFileAndReconcile(domComplete, planAfter);
    expect(queryEl(domComplete, '[data-testid="external-summary-verdict"]').textContent).toBe("Every total matches to the cent.");
  });

  it("Journey 3: two banks (one closed, corrected 1099-INT) resolves duplicate/correction, recomputes once, and reconciles", async () => {
    const duplicateInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-j3",
          owner: "primary",
          employer: "Pacific Tech Synthetic",
          box1WagesCents: 11_000_000,
          box2FedWithheldCents: 1_900_000,
          box16StateWagesCents: 11_000_000,
          box17StateWithheldCents: 620_000,
          state: "CA",
        },
      ],
      form1099Ints: [
        { id: "int-orig", payer: "Open Savings Synthetic", box1InterestCents: 120_000 },
        { id: "int-corr", payer: "Open Savings Synthetic", box1InterestCents: 145_000 },
      ],
    };
    const answers: Answers = { states: "no", household: "no", jobs: "1", banks: "2", closed: "yes", other: "no" };
    const beforeInventory: Inventory = [
      { form: "interest", issuer: "Open Savings Synthetic", status: "corrected" },
      { form: "interest", issuer: "Closed Credit Union Synthetic", nickname: "closed-cd", status: "expected" },
    ];

    const ivBefore = callMcp("taxharness_interview", { input: duplicateInput, answers, inventory: beforeInventory }, InterviewSchema);
    const calcBefore = callMcp("taxharness_calculate", { input: duplicateInput }, CalcSchema);
    expect(ivBefore.review).toContain("Check final interest from closed accounts.");
    expect(ivBefore.documents).toEqual([
      { index: 0, form: "interest", result: "review" },
      { index: 1, form: "interest", result: "missing" },
    ]);

    const resolvedInput: TaxReturnInputDraft = {
      ...duplicateInput,
      form1099Ints: [
        { id: "int-corr", payer: "Open Savings Synthetic", box1InterestCents: 145_000 },
        { id: "int-closed-final", payer: "Closed Credit Union Synthetic", box1InterestCents: 35_000 },
      ],
    };
    const resolvedInventory: Inventory = [
      { form: "interest", issuer: "Open Savings Synthetic", status: "expected" },
      { form: "interest", issuer: "Closed Credit Union Synthetic", nickname: "closed-cd", status: "expected" },
    ];

    const planAfter = callMcp("taxharness_filing_plan", { input: resolvedInput }, PlanSchema);
    expect(
      callMcp("taxharness_interview", { input: resolvedInput, answers, inventory: resolvedInventory }, InterviewSchema).missing,
    ).toEqual([]);
    expect(planAfter.expectedTotals.federal.agiCents).toBe(sumSafeCents([calcBefore.federal.agiCents, -120_000, 35_000]));
    expect(reconcileMcp(resolvedInput, planAfter, 0)).toMatchObject({ matched: true, exactMatched: true, readyToSubmit: true });

    const reloaded = await reloadWorkspace(await mountResumedDraft(resolvedInput, answers, resolvedInventory));
    expectUiSummaryMatchesPlan(reloaded, planAfter);
    await openFileAndReconcile(reloaded, planAfter);
    expect(queryEl(reloaded, '[data-testid="external-summary-verdict"]').textContent).toBe("Every total matches to the cent.");
  });

  it("Journey 4: retiree with Social Security and possible rollover blocks premature completion until clarified", async () => {
    const baseCarryover = {
      version: 1 as const,
      sourceYear: 2024,
      provenance: "user_attested" as const,
      entries: [],
      expectedDocuments: [],
      warnings: ["Confirm rollover treatment and prior IRA basis."],
    };
    const unclarifiedInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "FL",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 2_800_000, box6FederalTaxWithheldCents: 200_000 }],
      form1099Rs: [
        {
          id: "r-j4",
          owner: "primary",
          payer: "Civic Retirement Synthetic",
          box1GrossDistributionCents: 4_000_000,
          box2aTaxableAmountCents: 4_000_000,
          box4FedWithheldCents: 400_000,
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
      ],
      carryoverLedger: { ...baseCarryover, reviewed: false },
    };
    const answers: Answers = { states: "no", household: "no", jobs: "0", banks: "0", rollover: "yes", other: "no" };
    answers.governmentPension = "no";

    const interview = callMcp("taxharness_interview", { input: unclarifiedInput, answers }, InterviewSchema);
    const planBlocked = callMcp("taxharness_filing_plan", { input: unclarifiedInput }, PlanSchema);
    expect(interview.next).toBeNull();
    expect(interview.review).toContain("Review rollover treatment before relying on the taxable amount.");
    expect(planBlocked.readyToFile).toBe(false);
    expect(planBlocked.blockingReasons.some((r) => r.code === "CARRYOVER_REVIEW")).toBe(true);
    expect(reconcileMcp(unclarifiedInput, planBlocked, 0)).toMatchObject({ matched: true, exactMatched: true, readyToSubmit: false });

    const domBlocked = await mountResumedDraft(unclarifiedInput, answers);
    expectUiSummaryMatchesPlan(domBlocked, planBlocked);
    await openFileAndReconcile(domBlocked, planBlocked);
    expect(queryEl(domBlocked, '[data-testid="external-summary-verdict"]').textContent).toBe(
      "Every total matches to the cent, but TaxHarness still has blocking items in 2. Review.",
    );

    const clarifiedInput: TaxReturnInputDraft = {
      ...unclarifiedInput,
      form1099Rs: [
        {
          id: "r-j4",
          owner: "primary",
          payer: "Civic Retirement Synthetic",
          box1GrossDistributionCents: 4_000_000,
          box2aTaxableAmountCents: 0,
          box4FedWithheldCents: 400_000,
          box7DistributionCode: "G",
          iraSepSimple: true,
        },
      ],
      carryoverLedger: { ...baseCarryover, reviewed: true },
    };
    const planReady = callMcp("taxharness_filing_plan", { input: clarifiedInput }, PlanSchema);
    expect(planReady.readyToFile).toBe(true);
    expect(planReady.expectedTotals.federal.agiCents).toBeLessThan(planBlocked.expectedTotals.federal.agiCents);
    expect(reconcileMcp(clarifiedInput, planReady, 0)).toMatchObject({ matched: true, exactMatched: true, readyToSubmit: true });

    const domReady = await mountResumedDraft(clarifiedInput, answers);
    expectUiSummaryMatchesPlan(domReady, planReady);
    await openFileAndReconcile(domReady, planReady);
    expect(queryEl(domReady, '[data-testid="external-summary-verdict"]').textContent).toBe("Every total matches to the cent.");
  });

  it("Journey 5: interstate move with dependent avoids single-state shortcut and reconciles federal + both states", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w2-j5-ny",
          owner: "primary",
          employer: "Empire Co Synthetic",
          box1WagesCents: 6_500_000,
          box2FedWithheldCents: 700_000,
          box16StateWagesCents: 6_500_000,
          box17StateWithheldCents: 350_000,
          state: "NY",
        },
        {
          id: "w2-j5-nc",
          owner: "spouse",
          employer: "Piedmont Co Synthetic",
          box1WagesCents: 5_500_000,
          box2FedWithheldCents: 580_000,
          box16StateWagesCents: 5_500_000,
          box17StateWithheldCents: 210_000,
          state: "NC",
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [{ age: 7, tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
      },
      partYearStates: [
        { state: "NY", residency: "part_year", residentDays: 180, apportionmentRatio: 0.5 },
        { state: "NC", residency: "part_year", residentDays: 185, apportionmentRatio: 0.5 },
      ],
    };
    const answers: Answers = { states: "yes", household: "no", jobs: "1", spouseJobs: "1", banks: "0", other: "no" };

    const interview = callMcp("taxharness_interview", { input, answers }, InterviewSchema);
    const plan = callMcp("taxharness_filing_plan", { input }, PlanSchema);
    expect(interview.review.join(" ")).toContain("Add a partYearStates entry for each state");
    expect(plan.options.find((o) => o.id === "cashapp")?.eligible).toBe(false);
    expect(plan.options.find((o) => o.id === "freetaxusa")).toMatchObject({ eligible: true, recommended: true });
    expect(plan.expectedTotals.states.map((s) => s.code)).toEqual(["NY", "NC"]);

    const fullExternal = externalFromPlan(plan);
    const missingState = callMcp(
      "taxharness_reconcile_external",
      { input, external: { federal: fullExternal.federal, states: fullExternal.states?.slice(0, 1) } },
      MissingCheckpointsSchema,
      true,
    );
    expect(missingState.missingCheckpoints.missingStates).toEqual(["NC"]);
    expect(callMcp("taxharness_reconcile_external", { input, external: fullExternal, toleranceCents: 0 }, ReconcileSchema)).toMatchObject({
      matched: true,
      exactMatched: true,
      readyToSubmit: true,
    });

    const dom = await mountResumedDraft(input, answers);
    expectUiSummaryMatchesPlan(dom, plan);
    await openFileAndReconcile(dom, plan);
    expect(queryEl(dom, '[data-testid="external-summary-status"]').textContent).toBe("All totals match");
    expect(queryEl(dom, '[data-testid="external-summary-verdict"]').textContent).toBe("Every total matches to the cent.");
  });
});
