import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { flushPendingCommits } from "../../src/ui/draft/use-debounced-commit.js";
import { parseReturnJson, QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { jumpToAnchor, warningAnchor } from "../../src/ui/shared/review-targets.js";

const GLOBAL_KEYS = ["window", "document", "HTMLElement", "HTMLDetailsElement", "CustomEvent", "IS_REACT_ACT_ENVIRONMENT"] as const;
const globals = globalThis as Record<string, unknown>;

let activeWindow: Window | null = null;
let activeRoot: Root | null = null;
let previous: Record<string, PropertyDescriptor | undefined> = {};

async function mount(initial: TaxReturnInputDraft) {
  dispose();
  const win = new Window({ url: "http://localhost/" });
  activeWindow = win;
  previous = Object.fromEntries(GLOBAL_KEYS.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const key of GLOBAL_KEYS) {
    const value = key === "IS_REACT_ACT_ENVIRONMENT" ? true : key === "window" ? win : win[key as "document"];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(container as unknown as Element);
  activeRoot = root;
  const state = { input: initial };
  function Harness() {
    const [input, setInput] = useState(initial);
    state.input = input;
    return createElement(QuickEditInspector, { input, result: null, onChange: setInput });
  }
  act(() => root.render(createElement(Harness)));
  return state;
}

function dispose() {
  if (!activeRoot) return;
  act(() => activeRoot?.unmount());
  activeRoot = null;
  activeWindow?.close();
  activeWindow = null;
  for (const key of GLOBAL_KEYS) {
    const descriptor = previous[key];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globals[key];
  }
}

afterEach(dispose);

function jumpForWarning(input: TaxReturnInputDraft, code: string, about = ""): HTMLElement {
  const warning = calculateReturn(input).warnings.find((entry) => entry.code === code && entry.message.includes(about));
  expect(warning?.code).toBe(code);
  return jumpTo(warningAnchor(code, input, warning?.target));
}

function queuedAnchor(input: TaxReturnInputDraft, code: string): string | undefined {
  const result = calculateReturn(input);
  const readiness = filingReadiness(input, result);
  const queue = buildReviewQueue({ input, result, readiness, openFindings: [], audit: [], importWarnings: [] });
  return queue.items.find((item) => item.code === code)?.anchor;
}

function jumpTo(anchor: string | undefined): HTMLElement {
  expect(anchor).toMatch(/^review-/);
  act(() => {
    jumpToAnchor(anchor!);
  });
  const focused = document.activeElement as unknown as HTMLElement;
  return focused.closest<HTMLElement>(".quick-edit-row, .editor-card") ?? focused;
}

function controlIn(container: HTMLElement, label: string): HTMLInputElement | null {
  const match = [...container.querySelectorAll("label")].find((node) => node.querySelector(".review-label")?.textContent === label);
  return match?.querySelector("input") ?? null;
}

function type(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set;
  act(() => {
    setter?.call(input, text);
    input.dispatchEvent(new activeWindow!.Event("input", { bubbles: true }) as unknown as Event);
  });
  act(() => {
    flushPendingCommits();
  });
}

const codes = (input: TaxReturnInputDraft) => calculateReturn(input).warnings.map((warning) => warning.code);

const BASE: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", roundingMode: "wholeDollar", state: "NC" };

const W2 = { id: "w1", owner: "primary" as const, employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 };

const SLIPS = [
  { key: "form1099Ints", withheld: "box17StateWithholdingCents", base: { id: "s", payer: "Bank", box1InterestCents: 900_000 } },
  { key: "form1099Divs", withheld: "box16StateWithholdingCents", base: { id: "s", payer: "Fund", box1aOrdinaryDividendsCents: 900_000 } },
  { key: "form1099Gs", withheld: "box11StateWithholdingCents", base: { id: "s", box1UnemploymentCents: 900_000 } },
  { key: "form1099Ks", withheld: "box8StateWithholdingCents", base: { id: "s", box1aGrossAmountCents: 900_000 } },
  { key: "formW2Gs", withheld: "box15StateWithholdingCents", base: { id: "s", box1GrossWinningsCents: 900_000 } },
] as const;

const JSON_ONLY: readonly { code: string; input: TaxReturnInputDraft }[] = [
  { code: "FORM_8829_BUSINESS_SQFT_EXCEEDS_HOME", input: { ...BASE, homeOffice: { squareFeet: 900, totalHomeSquareFeet: 400 } } },
  {
    code: "MFS_LIVED_APART_CONFLICT",
    input: { ...BASE, filingStatus: "mfs", mfsLivedApartAllYear: false, scheduleEMfsLivedApartAllYear: true },
  },
  {
    code: "FORM_1099_MISC_BOX6_SE_TAX_REVIEW",
    input: { ...BASE, form1099Miscs: [{ id: "m", payer: "Clinic", box6MedicalHealthCarePaymentsCents: 500_000 }] },
  },
];

describe("Fix field lands where the named field can be edited", () => {
  it("property: the state advisory opens the filer W-2 after excluded spouse rows", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("NC", "NY", "TX"), fc.integer({ min: 1, max: 4000 }), async (state, dollars) => {
        const view = await mount({
          ...BASE,
          filingStatus: "mfs",
          state,
          w2s: [
            { ...W2, id: "spouse", owner: "spouse", box17StateWithheldCents: 0 },
            { ...W2, box17StateWithheldCents: dollars * 100 },
          ],
        });
        const code = "W2_STATE_WITHHOLDING_WITHOUT_STATE";
        const anchor = queuedAnchor(view.input, code);
        expect(anchor).toBe("review-record-w2s-1");
        type(controlIn(jumpTo(anchor), "Box 15 state")!, state);
        expect(view.input.w2s?.[1]?.state).toBe(state);
        expect(view.input.w2s?.[0]?.state).toBeUndefined();
        expect(codes(view.input)).not.toContain(code);
      }),
      { numRuns: 6 },
    );
  });

  it("property: typing the Box 15 state on the jumped-to W-2 card clears the missing-state warning", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("NC", "VA", "ca"), fc.integer({ min: 1, max: 4_000 }), async (state, dollars) => {
        const view = await mount({ ...BASE, w2s: [{ ...W2, box17StateWithheldCents: dollars * 100 }] });
        const card = jumpForWarning(view.input, "W2_STATE_MISSING");
        const field = controlIn(card, "Box 15 state");
        expect(field).not.toBeNull();
        type(field!, state);
        expect(view.input.w2s?.[0]?.state).toBe(state.toUpperCase());
        expect(codes(view.input)).not.toContain("W2_STATE_MISSING");
      }),
      { numRuns: 4 },
    );
  });

  it("property: correcting Box 17 on the jumped-to W-2 card clears the withholding-above-wages warning", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 2_000 }), async (dollars) => {
        const view = await mount({
          ...BASE,
          w2s: [
            { ...W2, id: "first", state: "NC" },
            { ...W2, state: "NC", box17StateWithheldCents: 9_000_000 },
          ],
        });
        expect(queuedAnchor(view.input, "WITHHOLDING_EXCEEDS_GROSS_PAYMENT")).toBe("review-field-w2s-1-box17StateWithheldCents");
        const card = jumpForWarning(view.input, "WITHHOLDING_EXCEEDS_GROSS_PAYMENT");
        const field = controlIn(card, "Box 17 state tax withheld");
        expect(field).not.toBeNull();
        type(field!, String(dollars));
        expect(view.input.w2s?.[1]?.box17StateWithheldCents).toBe(dollars * 100);
        expect(codes(view.input)).not.toContain("WITHHOLDING_EXCEEDS_GROSS_PAYMENT");
      }),
      { numRuns: 4 },
    );
  });

  it.each(SLIPS)("$key: the state named by the 1099 warning is editable and clearable on that slip", async ({ key, withheld, base }) => {
    const view = await mount({ ...BASE, [key]: [{ ...base, [withheld]: 20_000 }] } as TaxReturnInputDraft);
    const target = jumpForWarning(view.input, "FORM_1099_STATE_MISSING");
    const field = controlIn(target, "State (2-letter code)");
    expect(field).not.toBeNull();
    type(field!, "va");
    expect(view.input[key]?.[0]?.state).toBe("VA");
    expect(codes(view.input)).not.toContain("FORM_1099_STATE_MISSING");
    type(field!, "");
    expect(view.input[key]?.[0]).not.toHaveProperty("state");
    expect(codes(view.input)).toContain("FORM_1099_STATE_MISSING");
  });

  it.each(JSON_ONLY)("$code: a field with no quick-edit control focuses the JSON inspector", async ({ code, input }) => {
    await mount(input);
    expect(jumpForWarning(input, code).getAttribute("data-testid")).toBe("json-inspector-text");
  });

  it.each([
    { key: "form1099Rs", row: { payer: "Plan", box1GrossDistributionCents: 900_000 } },
    { key: "form1099Necs", row: { payer: "Client", box1NonemployeeCompensationCents: 900_000 } },
    { key: "form1099Miscs", row: { payer: "Clinic", box3OtherIncomeCents: 900_000 } },
    {
      key: "capitalLots",
      row: {
        description: "ACME",
        dateAcquired: "2025-01-06",
        dateSold: "2025-03-10",
        proceedsCents: 900_000,
        costBasisCents: 800_000,
        source: "1099-b",
        broker: "Broker",
        term: "short",
        box16StateWithholdingCents: 20_000,
      },
    },
  ])("$key: a missing 1099 state focuses the JSON inspector", async ({ key, row }) => {
    const withheld = key === "capitalLots" ? {} : { stateWithheldCents: 20_000 };
    const parsed = parseReturnJson(JSON.stringify({ ...BASE, [key]: [{ id: "r", ...row, ...withheld }] }));
    expect(parsed).toMatchObject({ ok: true });
    if (!parsed.ok) return;
    await mount(parsed.input);
    expect(jumpForWarning(parsed.input, "FORM_1099_STATE_MISSING").getAttribute("data-testid")).toBe("json-inspector-text");
  });

  it("property: each missing-state warning opens its own form, even when an interest slip is also missing one", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 900 }), async (position, dollars) => {
        const interest = Array.from({ length: position }, (_, index) => ({
          id: `i${index}`,
          payer: "Bank",
          box1InterestCents: 900_000,
          ...(index === position - 1 ? { box17StateWithholdingCents: dollars * 100 } : {}),
        }));
        const parsed = parseReturnJson(
          JSON.stringify({
            ...BASE,
            form1099Ints: interest,
            form1099Rs: [{ id: "r", payer: "Plan", box1GrossDistributionCents: 900_000, stateWithheldCents: 20_000 }],
          }),
        );
        expect(parsed).toMatchObject({ ok: true });
        if (!parsed.ok) return;
        const view = await mount(parsed.input);
        const retirement = jumpForWarning(view.input, "FORM_1099_STATE_MISSING", "1099-R");
        expect(retirement.getAttribute("data-testid")).toBe("json-inspector-text");
        jumpTo(queuedAnchor(view.input, "FORM_1099_STATE_MISSING"));
        expect(document.activeElement?.getAttribute("data-testid")).toBe("json-inspector-text");
        const card = jumpForWarning(view.input, "FORM_1099_STATE_MISSING", "1099-INT");
        expect(card.getAttribute("data-testid")).toBe(`slip-form1099Ints-${position - 1}`);
        expect(document.activeElement).toBe(controlIn(card, "State (2-letter code)"));
        const fixedRetirement = { ...view.input, form1099Rs: [{ ...view.input.form1099Rs![0]!, state: "NC" }] };
        expect(queuedAnchor(fixedRetirement, "FORM_1099_STATE_MISSING")).toBe(`review-field-form1099Ints-${position - 1}-state`);
      }),
      { numRuns: 3 },
    );
  });

  it("conflicting NY local withholding focuses the JSON inspector holding both amounts", async () => {
    const input: TaxReturnInputDraft = {
      ...BASE,
      state: "NY",
      nyLocalResidency: { nycFullYearResident: true },
      w2s: [{ ...W2, state: "NY", box19LocalWithheldCents: 100_000, box20LocalityName: "NYC", box19NycWithheldCents: 200_000 }],
    };
    await mount(input);
    expect(jumpForWarning(input, "NY_W2_LOCAL_WITHHOLDING_CONFLICT").getAttribute("data-testid")).toBe("json-inspector-text");
  });

  it("a W-2 state that differs from residence jumps to where part-year states are added", async () => {
    const input: TaxReturnInputDraft = { ...BASE, w2s: [{ ...W2, state: "VA", box17StateWithheldCents: 100_000 }] };
    await mount(input);
    const target = jumpForWarning(input, "STATE_W2_STATE_MISMATCH");
    expect(target.textContent).toContain("Add state");
  });
});
