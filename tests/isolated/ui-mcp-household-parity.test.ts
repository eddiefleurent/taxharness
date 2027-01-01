import { Window } from "happy-dom";
import { act, createElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatUsd } from "../../src/export/transfer-sheet.js";
import { handleMcpRequest, type McpToolCallResult } from "../../src/mcp/core/server.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { Answers, Inventory, planInterview } from "../../src/tax/index.js";
import { DEVICE_OWNER } from "../../src/ui/draft/draft-keys.js";
import { saveDraft } from "../../src/ui/draft/draft-store.js";
import { Workspace, type WorkspaceProps } from "../../src/ui/workbench/Workspace.js";

type InterviewPlan = ReturnType<typeof planInterview>;

interface McpCalcPayload {
  taxYear: number;
  filingStatus: string;
  federal: { wagesCents: number; agiCents: number; taxableIncomeCents: number; totalTaxCents: number; refundOrOwedCents: number };
  states: Array<{
    code: string;
    status: string;
    formName?: string;
    totalTaxCents: number;
    refundCents: number;
    amountOwedCents: number;
    refundOrOwedCents: number;
  }>;
  warnings: Array<{ code: string; message: string }>;
  invariants: Array<{ code: string; message: string }>;
}

interface McpTransferPayload {
  lineCount: number;
  lines: Array<{ form: string; line: string; label: string; amountCents: number }>;
}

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

function q<T = HTMLElement>(dom: DomSession, selector: string): T {
  const found = dom.container.querySelector(selector);
  if (!found) throw new Error(`Missing element: ${selector}`);
  return found as unknown as T;
}

function buttonByText(dom: DomSession, label: string): HTMLButtonElement {
  const found = [...dom.container.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  if (!found) throw new Error(`Missing button: ${label}`);
  return found as HTMLButtonElement;
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
}

async function setSelect(win: Window, select: HTMLSelectElement, value: string) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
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

function callMcpTool<T>(
  name: string,
  args: Record<string, unknown>,
  expectError = false,
): { payload: T; rawText: string; isError: boolean } {
  const response = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  if (response === null || "error" in response) throw new Error(`Unexpected JSON-RPC error for ${name}: ${JSON.stringify(response)}`);
  const result = response.result as McpToolCallResult;
  const isError = Boolean(result.isError);
  expect(isError).toBe(expectError);
  const rawText = result.content[0]?.text ?? "";
  return { payload: JSON.parse(rawText) as T, rawText, isError };
}

function expectUiMatchesMcpAmounts(dom: DomSession, calc: McpCalcPayload) {
  const summary = q(dom, 'section[aria-label="Return summary"]');
  expect(summary.textContent).toContain(`Federal AGI${formatUsd(calc.federal.agiCents)}`);
  expect(summary.textContent).toContain(`Federal Total Tax${formatUsd(calc.federal.totalTaxCents)}`);
  expect(summary.textContent).toContain(calc.federal.refundOrOwedCents >= 0 ? "Federal Refund" : "Federal Owed");
  expect(summary.textContent).toContain(formatUsd(Math.abs(calc.federal.refundOrOwedCents)));
  if (calc.states.length === 1) {
    const state = calc.states[0];
    if (!state) return;
    const net = state.refundOrOwedCents;
    expect(summary.textContent).toContain(formatUsd(Math.abs(net)));
    expect(summary.textContent).toContain(
      state.status === "no_income_tax" ? "No General State Income Tax" : `${state.code} tax ${formatUsd(state.totalTaxCents)}`,
    );
  } else if (calc.states.length > 1) {
    const totalNet = calc.states.reduce((acc, s) => acc + s.refundOrOwedCents, 0);
    expect(summary.textContent).toContain(`Multi-State (${calc.states.length})`);
    expect(summary.textContent).toContain(formatUsd(Math.abs(totalNet)));
  }
}

afterEach(async () => {
  for (const session of sessions.splice(0)) {
    await act(async () => session.root.unmount());
    await session.win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

describe("UI vs MCP household parity replay", () => {
  it("Household 1: first-time filer with one W-2 matches interview, final amounts, transfer sheet, and TXF", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w2-first-time",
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

    const dom = await mountResumedDraft(input, answers, inventory);

    const interview = callMcpTool<InterviewPlan>("taxharness_interview", { input, answers, inventory });
    const calc = callMcpTool<McpCalcPayload>("taxharness_calculate", { input });
    const sheet = callMcpTool<McpTransferPayload>("taxharness_transfer_sheet", { input });
    const txf = callMcpTool<{ recordCount: number; txf: string }>("taxharness_txf", { input });

    expect(interview.payload.next).toBeNull();
    expect(interview.payload.missing).toEqual([]);
    expect(interview.payload.review).toEqual([]);
    expect(interview.payload.documents).toEqual([{ index: 0, form: "primaryW2", result: "matched" }]);
    expect(interview.rawText).not.toContain("Starter Cafe Synthetic LLC");
    expect(txf.rawText).not.toContain("Starter Cafe Synthetic LLC");
    expect(txf.payload.txf).toContain("V042");

    expectUiMatchesMcpAmounts(dom, calc.payload);

    await click(buttonByText(dom, "4. File"));
    await settleUntil(
      () =>
        dom.container.querySelector('[data-testid="filing-tracker"]') !== null && dom.container.querySelector("table.sheet-table") !== null,
    );
    for (const line of sheet.payload.lines) {
      expect(dom.container.textContent).toContain(formatUsd(line.amountCents));
    }
  });

  it("Household 2: joint same-employer missing spouse W-2 persists across reload, reconciles when added, and resets on MFJ->Single", async () => {
    const sharedEmployer = "Same Employer Hospital Synthetic";
    const missingSpouseInput: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "cents",
      w2s: [
        {
          id: "w2-primary-same",
          owner: "primary",
          employer: sharedEmployer,
          box1WagesCents: 8_200_000,
          box2FedWithheldCents: 950_000,
          box16StateWagesCents: 8_200_000,
          box17StateWithheldCents: 310_000,
          state: "NC",
        },
      ],
    };
    const answers: Answers = { states: "no", household: "no", jobs: "1", spouseJobs: "1", banks: "0", other: "no" };
    const inventory: Inventory = [
      { form: "primaryW2", issuer: sharedEmployer, status: "expected" },
      { form: "spouseW2", issuer: sharedEmployer, status: "expected" },
    ];

    const dom = await mountResumedDraft(missingSpouseInput, answers, inventory);

    const mcpBefore = callMcpTool<InterviewPlan>("taxharness_interview", { input: missingSpouseInput, answers, inventory });
    expect(mcpBefore.payload.missing).toEqual(["Spouse W-2s · 0 of 1 entered"]);
    expect(mcpBefore.payload.documents).toEqual([
      { index: 0, form: "primaryW2", result: "matched" },
      { index: 1, form: "spouseW2", result: "missing" },
    ]);
    expect(mcpBefore.rawText).not.toContain(sharedEmployer);

    const reloaded = await reloadWorkspace(dom);
    expectUiMatchesMcpAmounts(reloaded, callMcpTool<McpCalcPayload>("taxharness_calculate", { input: missingSpouseInput }).payload);

    const completeInput: TaxReturnInputDraft = {
      ...missingSpouseInput,
      w2s: [
        ...(missingSpouseInput.w2s ?? []),
        {
          id: "w2-spouse-same",
          owner: "spouse",
          employer: sharedEmployer,
          box1WagesCents: 7_400_000,
          box2FedWithheldCents: 820_000,
          box16StateWagesCents: 7_400_000,
          box17StateWithheldCents: 280_000,
          state: "NC",
        },
      ],
    };

    const domComplete = await mountResumedDraft(completeInput, answers, inventory);
    const mcpComplete = callMcpTool<InterviewPlan>("taxharness_interview", { input: completeInput, answers, inventory });
    const calcComplete = callMcpTool<McpCalcPayload>("taxharness_calculate", { input: completeInput });

    expect(mcpComplete.payload.missing).toEqual([]);
    expect(mcpComplete.payload.documents).toEqual([
      { index: 0, form: "primaryW2", result: "matched" },
      { index: 1, form: "spouseW2", result: "matched" },
    ]);
    expectUiMatchesMcpAmounts(domComplete, calcComplete.payload);

    const singleInput: TaxReturnInputDraft = { ...completeInput, filingStatus: "single" };
    const singleAnswers: Answers = { states: "no", household: "no", jobs: "1", banks: "0", other: "no" };
    const mcpSingle = callMcpTool<InterviewPlan>("taxharness_interview", { input: singleInput, answers: singleAnswers, inventory });
    const calcSingle = callMcpTool<McpCalcPayload>("taxharness_calculate", { input: singleInput });

    await setSelect(domComplete.win, q<HTMLSelectElement>(domComplete, 'select[aria-label="Filing status"]'), "single");
    const singleTotalTax = `Federal Total Tax${formatUsd(calcSingle.payload.federal.totalTaxCents)}`;
    await settleUntil(() => q(domComplete, 'section[aria-label="Return summary"]').textContent?.includes(singleTotalTax) ?? false);

    expect(mcpSingle.payload.questions.map((item) => item.id)).not.toContain("spouseJobs");
    expect(mcpSingle.payload.review).toContain("Check who earned each W-2 before counting it.");
    expectUiMatchesMcpAmounts(domComplete, calcSingle.payload);
  });

  it("Household 3: two banks (one closed, corrected duplicate) flags review then recomputes identically after resolution", async () => {
    const duplicateInput: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "CA",
      roundingMode: "cents",
      w2s: [
        { id: "w2-ca", owner: "primary", employer: "Pacific Tech Synthetic", box1WagesCents: 11_000_000, box2FedWithheldCents: 1_900_000 },
      ],
      form1099Ints: [
        { id: "int-orig", payer: "Open Savings Synthetic", box1InterestCents: 120_000 },
        { id: "int-corr", payer: "Open Savings Synthetic", box1InterestCents: 145_000 },
      ],
    };
    const answers: Answers = { states: "no", household: "no", jobs: "1", banks: "2", closed: "yes", other: "no" };
    const initialInventory: Inventory = [
      { form: "interest", issuer: "Open Savings Synthetic", status: "corrected" },
      { form: "interest", issuer: "Closed Credit Union Synthetic", nickname: "closed-cd", status: "expected" },
    ];

    const mcpDup = callMcpTool<InterviewPlan>("taxharness_interview", { input: duplicateInput, answers, inventory: initialInventory });
    expect(mcpDup.payload.review).toContain("Check final interest from closed accounts.");
    expect(mcpDup.payload.documents).toEqual([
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

    const dom = await mountResumedDraft(resolvedInput, answers, resolvedInventory);

    const mcpResolved = callMcpTool<InterviewPlan>("taxharness_interview", { input: resolvedInput, answers, inventory: resolvedInventory });
    const calcResolved = callMcpTool<McpCalcPayload>("taxharness_calculate", { input: resolvedInput });
    const calcBefore = callMcpTool<McpCalcPayload>("taxharness_calculate", { input: duplicateInput });

    expect(calcResolved.payload.federal.agiCents).not.toBe(calcBefore.payload.federal.agiCents);
    expect(mcpResolved.payload.missing).toEqual([]);
    expect(mcpResolved.payload.review).toEqual(["Check final interest from closed accounts."]);
    expect(mcpResolved.payload.documents).toEqual([
      { index: 0, form: "interest", result: "matched" },
      { index: 1, form: "interest", result: "matched" },
    ]);

    expectUiMatchesMcpAmounts(dom, calcResolved.payload);
  });

  it("Household 4: retiree with Social Security and possible rollover flags treatment without claiming readiness", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "FL",
      roundingMode: "cents",
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 2_800_000, box6FederalTaxWithheldCents: 200_000 }],
      form1099Rs: [
        {
          id: "r-1",
          owner: "primary",
          payer: "Civic Retirement Synthetic",
          box1GrossDistributionCents: 4_000_000,
          box2aTaxableAmountCents: 4_000_000,
          box4FedWithheldCents: 400_000,
          box7DistributionCode: "7",
        },
      ],
    };
    const answers: Answers = {
      states: "no",
      household: "no",
      jobs: "0",
      banks: "0",
      rollover: "yes",
      governmentPension: "no",
      other: "no",
    };

    const dom = await mountResumedDraft(input, answers);

    const mcpInterview = callMcpTool<InterviewPlan>("taxharness_interview", { input, answers });
    const mcpCalc = callMcpTool<McpCalcPayload>("taxharness_calculate", { input });

    expect(mcpInterview.payload.next).toBeNull();
    expect(mcpInterview.payload.review).toContain("Review rollover treatment before relying on the taxable amount.");

    expect(dom.container.textContent).toContain("No General State Income Tax");
    expectUiMatchesMcpAmounts(dom, mcpCalc.payload);
  });

  it("Household 5: interstate move with a dependent avoids single-state shortcut and matches multi-state totals", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "cents",
      w2s: [
        {
          id: "w2-ny",
          owner: "primary",
          employer: "Empire Co Synthetic",
          box1WagesCents: 6_500_000,
          box2FedWithheldCents: 700_000,
          box16StateWagesCents: 6_500_000,
          box17StateWithheldCents: 350_000,
          state: "NY",
        },
        {
          id: "w2-nc",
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

    const dom = await mountResumedDraft(input, answers);

    const mcpInterview = callMcpTool<InterviewPlan>("taxharness_interview", { input, answers });
    const mcpCalc = callMcpTool<McpCalcPayload>("taxharness_calculate", { input });

    expect(mcpInterview.payload.review).toContain(
      "Add a partYearStates entry for each state: full_year, part_year with move dates, or nonresident, and the income each state taxes.",
    );
    expect(mcpCalc.payload.states.map((s) => s.code)).toEqual(["NY", "NC"]);

    expectUiMatchesMcpAmounts(dom, mcpCalc.payload);

    await click(buttonByText(dom, "4. File"));
    const tracker = q<HTMLDetailsElement>(dom, '[data-testid="filing-tracker"]');
    tracker.open = true;
    expect(dom.container.querySelector('select[aria-label="Federal filing status"]')).not.toBeNull();
    expect(dom.container.querySelector('select[aria-label="NY filing status"]')).not.toBeNull();
    expect(dom.container.querySelector('select[aria-label="NC filing status"]')).not.toBeNull();
  });

  it("Household 6: stale invalid answers rejected by MCP, tax-year reset, separate accepted/rejected tracker, and invariant export routing-out match", async () => {
    const staleInput: TaxReturnInputDraft = { taxYear: 2026, filingStatus: "single", state: "NC", roundingMode: "cents", w2s: [] };
    const staleAnswers: Answers = { states: "no", household: "no", jobs: "99", banks: "0", other: "no" };
    const mcpStale = callMcpTool<{ error: string }>("taxharness_interview", { input: staleInput, answers: staleAnswers }, true);
    expect(mcpStale.payload.error).toContain("Invalid interview arguments");

    const base = { taxYear: 2026 as const, filingStatus: "single" as const, state: "NC" as const, roundingMode: "cents" as const };
    const w2 = {
      id: "w2-track",
      owner: "primary" as const,
      employer: "Tracker Synthetic LLC",
      box1WagesCents: 5_000_000,
      box2FedWithheldCents: 500_000,
    };
    const dom = await mountResumedDraft({ ...base, w2s: [w2] }, { states: "no", household: "no", jobs: "1", banks: "0", other: "no" });
    await click(buttonByText(dom, "4. File"));
    const tracker = q<HTMLDetailsElement>(dom, '[data-testid="filing-tracker"]');
    tracker.open = true;
    const sel = (label: string) => q<HTMLSelectElement>(dom, `select[aria-label="${label}"]`);
    const fedSel = sel("Federal filing status");
    const ncSel = sel("NC filing status");
    await setSelect(dom.win, fedSel, "accepted");
    await setSelect(dom.win, ncSel, "rejected");
    expect([fedSel.value, ncSel.value]).toEqual(["accepted", "rejected"]);
    expect(tracker.textContent).toContain("1 to follow up");
    expect(tracker.textContent).toContain("Read the rejection notice");
    await setSelect(dom.win, fedSel, "pending");
    expect(fedSel.value).toBe("accepted");
    expect(q(dom, '[data-testid="filing-warning-federal"]').textContent).toContain("Do not submit again");
    await setSelect(dom.win, fedSel, "rejected");
    expect(fedSel.value).toBe("accepted");
    await setSelect(dom.win, ncSel, "pending");
    await click(q(dom, '[data-testid="resubmit-NC"]'));
    expect(q(dom, '[data-testid="filing-warning-NC"]').textContent).toContain("Do not submit again");
    await setSelect(dom.win, sel("Tax year"), "2025");
    await click(buttonByText(dom, "Start blank return"));
    await click(buttonByText(dom, "4. File"));
    q<HTMLDetailsElement>(dom, '[data-testid="filing-tracker"]').open = true;
    expect([sel("Federal filing status").value, sel("NC filing status").value]).toEqual(["unknown", "unknown"]);
    const badW2 = {
      id: "w2-bad-123-45-6789",
      owner: "primary" as const,
      employer: "Invariant Failure Synthetic",
      box1WagesCents: 100_000,
      box2FedWithheldCents: 200_000,
    };
    const invalidReturn: TaxReturnInputDraft = { ...base, w2s: [badW2] };
    const mcpTransferBlocked = callMcpTool<{ error: string; invariants: Array<{ code: string; message: string }> }>(
      "taxharness_transfer_sheet",
      { input: invalidReturn },
      true,
    );
    const mcpTxfBlocked = callMcpTool<{ error: string }>("taxharness_txf", { input: invalidReturn }, true);
    expect([mcpTransferBlocked.payload.error, mcpTxfBlocked.payload.error]).toEqual([
      expect.stringContaining("Export blocked"),
      expect.stringContaining("Export blocked"),
    ]);
    expect(mcpTransferBlocked.rawText).not.toMatch(/Invariant Failure Synthetic|123-45-6789/);

    const domBlocked = await mountResumedDraft(invalidReturn, {});
    await click(buttonByText(domBlocked, "4. File"));
    expect(domBlocked.container.textContent).toContain("2. Review");
  });
});
