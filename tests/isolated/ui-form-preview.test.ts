import { Window } from "happy-dom";
import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import { FORM_8949_TOTAL_FIELDS, mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { createInitialReturnDocument, reduceReturnDocument, returnDocumentView } from "../../src/ui/draft/return-state.js";
import InteractiveFormPreview from "../../src/ui/review/InteractiveFormPreview.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import {
  mirrorGroups,
  mirrorPreviousValues,
  mirrorRowKey,
  mirrorTrace,
  traceForRow,
  traceRelations,
} from "../../src/ui/shared/form-preview-model.js";
import { actUntil } from "../helpers/act-settle.js";
import {
  auditProvenanceContract,
  CONTRACT_FIXTURES,
  MULTISTATE_NY_CA_NC_PTET_INPUT,
  RICH_FEDERAL_CA_INPUT,
} from "../helpers/provenance-fixtures.js";
import { ReturnResultsHarness } from "../helpers/return-results-harness.js";

function fixture(overrides: Partial<TaxReturnInputDraft> = {}) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [
      { id: "synthetic", owner: "primary", employer: "Synthetic employer", box1WagesCents: 9_000_321, box2FedWithheldCents: 1_200_001 },
    ],
    ...overrides,
  });
}

it("retains cent values for federal, itemized, QBI, AMT and active state lines", () => {
  const standard = fixture();
  const itemized = fixture({ itemizedDeductionsCents: 2_000_321 });
  const business = fixture({ w2s: [], scheduleCNetProfitCents: 8_000_321 });
  const amt = fixture({ isoBargainElementCents: 30_000_321 });
  const multi = fixture({
    state: "NC",
    partYearStates: [
      { state: "NC", residency: "part_year", apportionmentRatio: 0.5 },
      { state: "VA", residency: "part_year", apportionmentRatio: 0.5 },
    ],
  });
  for (const input of [standard, itemized, business, amt, multi]) {
    const result = calculateReturn(input);
    const groups = mirrorGroups(result, input);
    const amount = (form: string, line: string) =>
      groups.find((group) => group.form === form)?.entries.find((row) => row.line === line)?.amountCents;
    expect(amount("Form 1040", "9")).toBe(result.federal.totalIncomeCents);
    expect(amount("Form 1040", "15")).toBe(result.federal.taxableIncomeCents);
    expect(amount("Form 1040", "24")).toBe(result.federal.totalTaxCents);
    expect(amount("Form 1040", "33")).toBe(result.federal.totalPaymentsCents);
    if (input === standard) expect(groups.some((group) => group.form === "Schedule A")).toBe(false);
    if (input === itemized) {
      expect(result.federal.deductionUsed).toBe("itemized");
      expect(amount("Schedule A", "17")).toBe(2_000_321);
    }
    if (input === business) {
      expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
      expect(amount("Form 8995", "15")).toBe(result.federal.qbiDeductionCents);
      expect(amount("Schedule 1", "10")).toBe(8_000_321);
    }
    if (input === amt) {
      expect(result.federal.amtCents).toBeGreaterThan(0);
      expect(amount("Form 6251", "4")).toBe(result.federal.form6251?.amtiCents);
    }
    if (input === multi) {
      expect(result.stateReturns).toHaveLength(2);
      for (const state of result.stateReturns ?? []) {
        for (const row of state.lines) {
          expect(amount(state.formName ?? "", row.line)).toBe(row.amountCents);
        }
      }
    }
  }
});

it("follows both directions of the actual provenance graph", () => {
  const input = fixture();
  const result = calculateReturn(input);
  const lines = mirrorTrace(input, result);
  const row = { form: "Form 1040", line: "9", label: "Total income", amountCents: result.federal.totalIncomeCents };
  const trace = traceForRow(row, lines);
  if (!trace) throw new Error("Missing line 9 trace");
  const links = traceRelations(trace, lines);
  expect(links.upstream.map((line) => line.line)).toContain("1z");
  expect(links.downstream.map((line) => line.line)).toContain("15");
  expect(links.facts.some((item) => item.label === "W-2 #1")).toBe(true);
  expect(traceForRow({ ...row, amountCents: row.amountCents + 1 }, lines)).toBeUndefined();
});

it("links the printed NC taxable-income line to its state trace", () => {
  const input = fixture({ state: "NC" });
  const result = calculateReturn(input);
  const group = mirrorGroups(result, input).find((item) => item.form === result.state.formName);
  const row = group?.entries.find((entry) => entry.line === "14");
  if (!row) throw new Error("Missing NC taxable income row");
  expect(group?.state).toBe(true);
  expect(traceForRow(row, mirrorTrace(input, result))?.line).toBe("14");
});

it("opens the live preview from Results & Checks, renders h3 form sheet headings, and moves focus into the Glassbox drawer", async () => {
  const win = new Window({ url: "http://localhost:5173" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event"] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const input = fixture();
  const result = calculateReturn(input);
  const previousResult = calculateReturn(fixture({ w2s: [{ ...input.w2s[0]!, box1WagesCents: 9_000_299 }] }));
  const noop = () => undefined;
  try {
    await act(async () =>
      root.render(
        createElement(ReturnResultsHarness, {
          tab: "results",
          onTabChange: noop,
          taxInput: input,
          result,
          previousResult,
          readiness: null,
          reviewVersion: 0,
          openFindings: [],
          audit: [],
          importWarnings: [],
          totalCostUsd: null,
          transferLines: buildFilingTransferSheet(result),
          onJump: noop,
          onChange: noop,
          onOptionsChange: noop,
          onAddMissingFiles: noop,
          onConfirmFinding: noop,
          onAudit: noop,
        }),
      ),
    );
    expect(container.querySelector('[data-testid="interactive-form-preview"]')).toBeNull();
    const summary = [...container.querySelectorAll("summary")].find(
      (node) => node.textContent === "Preview Form 1040, schedules and state returns",
    );
    if (!summary) throw new Error("Missing preview toggle");
    await act(async () => summary.click());
    const preview = await actUntil(() => container.querySelector('[data-testid="interactive-form-preview"]'));
    expect(preview.querySelector(".form-preview-sheet h3")?.textContent).toBe("Form 1040");
    expect(preview.querySelector(".form-preview-sheet header h4")).toBeNull();
    const line = [...preview.querySelectorAll("button")].find((node) => node.textContent === "Total income");
    if (!line) throw new Error("Missing line 9 button");
    expect(line.closest("tr")?.textContent).toContain("$90,003.21");
    expect(line.closest("tr")?.textContent).toContain("+$0.22");
    line.focus();
    await act(async () => line.click());
    expect(line.getAttribute("aria-expanded")).toBe("true");
    const drawer = container.querySelector('[data-testid="glassbox-inspection-drawer"]');
    expect(drawer?.contains(document.activeElement)).toBe(true);
    expect(drawer?.textContent).toContain("Affected lines");
    expect(drawer?.textContent).toContain("W-2 #1");
  } finally {
    await act(async () => root.unmount());
    await win.happyDOM.close();
    vi.unstubAllGlobals();
  }
});

it("shows both standalone Schedule 2 surtaxes in their printed line positions", () => {
  const wage = fixture().w2s[0]!;
  const input = fixture({
    w2s: [{ ...wage, box1WagesCents: 26_000_000, box5MedicareWagesCents: 26_000_000 }],
    form1099Ints: [{ id: "int", payer: "Synthetic bank", owner: "primary", box1InterestCents: 2_000_000 }],
  });
  const result = calculateReturn(input);
  const schedule = mirrorGroups(result, input).find((group) => group.form === "Schedule 2");
  expect(result.federal.additionalMedicareTaxCents).toBeGreaterThan(0);
  expect(result.federal.niitCents).toBeGreaterThan(0);
  expect(schedule?.entries.find((row) => row.line === "11")?.amountCents).toBe(result.federal.additionalMedicareTaxCents);
  expect(schedule?.entries.find((row) => row.line === "12")?.amountCents).toBe(result.federal.niitCents);
});

it("compares Form 8949 proceeds edits against the atomically retained input and skips moved lots", () => {
  const lot = {
    id: "lot",
    source: "1099-b",
    broker: "Synthetic",
    description: "Stock",
    term: "long",
    proceedsCents: 32_000,
    costBasisCents: 10_000,
  } as const;
  const before = fixture({ capitalLots: [lot] });
  const after = fixture({ capitalLots: [{ ...lot, proceedsCents: 32_123 }] });
  const beforeResult = calculateReturn(before);
  const afterResult = calculateReturn(after);
  const state = createInitialReturnDocument({ taxInput: before, result: beforeResult });
  const edited = returnDocumentView(reduceReturnDocument(state, { type: "apply_calculation", taxInput: after, result: afterResult }));
  const prior = TaxReturnInputSchema.parse(edited.previousInput);
  expect(edited.previousResult).toBe(beforeResult);
  expect(prior.capitalLots[0]?.proceedsCents).toBe(32_000);
  const row = mirrorGroups(afterResult, after).find((group) => group.form === "Form 8949")?.entries[0];
  if (!row) throw new Error("Missing Form 8949 page total");
  const values = mirrorPreviousValues(2025, after, edited.previousResult, prior);
  expect(row.amountCents).toBe(22_123);
  expect(values.get(mirrorRowKey(row))).toBe(22_000);
  const moved = fixture({ capitalLots: [{ ...lot, id: "changed-lot" }] });
  expect(mirrorPreviousValues(2025, moved, edited.previousResult, prior).get(mirrorRowKey(row))).toBeUndefined();
});

it("matches independently computed continuation totals in the preview and PDF fields", () => {
  for (const mode of ["cents", "wholeDollar"] as const) {
    const input = fixture({
      roundingMode: mode,
      capitalLots: Array.from({ length: 12 }, (_, index) => ({
        id: `lot-${index}`,
        source: "1099-b",
        broker: "Synthetic",
        description: "Stock",
        term: "long",
        proceedsCents: 10_049,
        costBasisCents: 5_000,
      })),
    });
    const result = calculateReturn(input);
    const preview = mirrorGroups(result, input).find((group) => group.form === "Form 8949");
    expect(preview?.entries.map(({ amountCents }) => amountCents)).toEqual(mode === "wholeDollar" ? [55_600, 5_000] : [55_539, 5_049]);
    const { sheets } = mapForm8949Sheets(input, result);
    expect(sheets.map(({ part2 }) => part2?.fields.text[FORM_8949_TOTAL_FIELDS.part2GainLoss])).toEqual(
      mode === "wholeDollar" ? ["556", "50"] : ["555.39", "50.49"],
    );
  }
});

it("expands inline TraceDetail fallback for untraced rows when onInspect returns false even with an active shared drawer trace", async () => {
  const win = new Window({ url: "http://localhost:5173" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of ["window", "document", "navigator", "HTMLElement", "HTMLSelectElement", "Element", "Node", "Event"] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const input = fixture({ isoBargainElementCents: 30_000_321 });
  const result = calculateReturn(input);
  const traces = mirrorTrace(input, result);
  const line9Trace = traces.find((item) => item.form === "Form 1040" && item.line === "9");
  if (!line9Trace) throw new Error("Missing Form 1040 line 9 trace");
  const syntheticUntraced = { form: "Form 9999", line: "99", label: "Synthetic untraced entry", amountCents: 12_300 };
  const onInspect = vi.fn((row) => Boolean(traceForRow(row, traces)));
  try {
    await act(async () =>
      root.render(
        createElement(InteractiveFormPreview, {
          input,
          result,
          lines: [...buildFilingTransferSheet(result), syntheticUntraced],
          onInspect,
          inspectedTrace: line9Trace,
        }),
      ),
    );
    const select = container.querySelector(".form-preview-picker select");
    if (!select) throw new Error("Missing form picker");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, "Form 9999");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const amtiRow = [...container.querySelectorAll("tbody tr")].find((tr) => tr.querySelector("td")?.textContent === "99");
    const amtiBtn = amtiRow?.querySelector("button");
    if (!amtiBtn) throw new Error("Missing Form 9999 line 99 button");

    await act(async () => amtiBtn.click());
    expect(onInspect).toHaveBeenCalledTimes(1);
    expect(amtiBtn.getAttribute("aria-expanded")).toBe("true");
    const panelId = amtiBtn.getAttribute("aria-controls");
    expect(panelId).not.toBeNull();
    const fallbackPanel = container.querySelector(".form-preview-trace td");
    expect(fallbackPanel?.id).toBe(panelId);
    expect(fallbackPanel?.textContent).toContain("line-by-line trace isn’t available for this entry yet");
    expect(fallbackPanel?.textContent).not.toContain("W-2 #1");

    await act(async () => amtiBtn.click());
    expect(amtiBtn.getAttribute("aria-expanded")).toBe("false");
    expect(amtiBtn.getAttribute("aria-controls")).toBeNull();
    expect(container.querySelector(".form-preview-trace")).toBeNull();

    await act(async () => amtiBtn.click());
    expect(container.querySelector(".form-preview-trace")).not.toBeNull();
    const otherBtn = [...container.querySelectorAll("tbody tr:not(.form-preview-trace)")]
      .find((tr) => tr.querySelector("td")?.textContent !== "4")
      ?.querySelector("button");
    if (!otherBtn) throw new Error("Missing secondary Form 6251 button");
    await act(async () => otherBtn.click());
    expect(container.querySelector(".form-preview-trace")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    await win.happyDOM.close();
    vi.unstubAllGlobals();
  }
});

it("keeps all calculated forms in mirrorGroups with zero unresolved preview rows across rich and multi-state fixtures", () => {
  for (const { name, input } of CONTRACT_FIXTURES) {
    const audit = auditProvenanceContract(input);
    expect(
      audit.unresolvedPreviewRows.map((r) => `${r.form}:${r.line}:${r.label}`),
      name,
    ).toEqual([]);
    expect(audit.droppedForms, name).toEqual([]);
  }
  const richForms = new Set(auditProvenanceContract(RICH_FEDERAL_CA_INPUT).groups.map((g) => g.form));
  for (const form of ["Form 1116 (Passive)", "Form 1116 (General)", "Form 8889", "Form 8582", "Form 8960 / 8959"]) {
    expect(richForms.has(form), `expected ${form} in mirrorGroups`).toBe(true);
  }
  const msForms = new Set(auditProvenanceContract(MULTISTATE_NY_CA_NC_PTET_INPUT).groups.map((g) => g.form));
  expect(msForms.has("Multi-State Summary")).toBe(true);
});

it("resolves every factEditTarget and lineEditTargets anchor to a real DOM element in QuickEditInspector", async () => {
  const win = new Window({ url: "http://localhost:5173" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event"] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    for (const { name, input } of CONTRACT_FIXTURES) {
      await act(async () => root.render(createElement(QuickEditInspector, { input, onChange: () => undefined })));
      const anchors = auditProvenanceContract(input).anchors;
      expect(anchors.length, name).toBeGreaterThan(0);
      const missing = anchors.filter((anchor) => document.getElementById(anchor) === null);
      expect(missing, name).toEqual([]);
    }
  } finally {
    await act(async () => root.unmount());
    await win.happyDOM.close();
    vi.unstubAllGlobals();
  }
});
