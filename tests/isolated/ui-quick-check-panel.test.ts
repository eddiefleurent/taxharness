import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { PriorYearReturnSummary } from "../../src/tax/prior-return-summary.js";
import { QuickCheckPanel, type QuickCheckPanelProps } from "../../src/ui/review/QuickCheckPanel.js";
import { openSectionAndFocus, readPrior1040TextFiles } from "../../src/ui/upload/prior-return-ui.js";

interface Mounted {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const mounted: Mounted[] = [];

async function mount(el: ReactElement): Promise<Mounted> {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLDetailsElement: win.HTMLDetailsElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    File: win.File,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const entry = { win, container, root };
  mounted.push(entry);
  await act(async () => root.render(el));
  return entry;
}

afterEach(async () => {
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
  if (!found) throw new Error(`Button "${text}" not found`);
  return found;
}

function makeProps(overrides: Partial<QuickCheckPanelProps> = {}): QuickCheckPanelProps {
  const input: TaxReturnInputDraft = overrides.input ?? {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: 9_000_000,
        box2FedWithheldCents: 1_200_000,
        state: "CA",
        box16StateWagesCents: 9_000_000,
        box17StateWithheldCents: 400_000,
      },
    ],
  };
  const result = overrides.result === undefined ? calculateReturn({ ...input, state: "none" }) : overrides.result;
  return {
    input,
    result,
    priorSummary: null,
    onChange: () => undefined,
    onOptionsChange: () => undefined,
    onJumpToReview: () => undefined,
    onContinueToSheet: () => undefined,
    onAddMissingFiles: () => undefined,
    ...overrides,
  };
}

describe("QuickCheckPanel", () => {
  it("renders basics, offers 1-click inferred state switch, and jumps to dependents or multi-state", async () => {
    const onOptionsChange = vi.fn();
    const onJumpToReview = vi.fn();
    const m = await mount(createElement(QuickCheckPanel, makeProps({ onOptionsChange, onJumpToReview })));

    const basics = m.container.querySelector('[data-testid="quick-check-basics"]');
    expect(basics?.textContent).toContain("2025");
    expect(basics?.textContent).toContain("Single");
    expect(basics?.textContent).toContain("Federal only");

    await act(async () => {
      buttonByText(m.container, "Use detected state (CA)").click();
    });
    expect(onOptionsChange).toHaveBeenCalledWith({ state: "CA" });

    await act(async () => {
      buttonByText(m.container, "Manage dependents").click();
    });
    expect(onJumpToReview).toHaveBeenCalledWith("review-section-dependents");

    const multiInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "CA",
      w2s: [
        { id: "w1", owner: "primary", employer: "A", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000, state: "CA" },
        { id: "w2", owner: "spouse", employer: "B", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000, state: "NY" },
      ],
    };
    await act(async () => m.root.render(createElement(QuickCheckPanel, makeProps({ input: multiInput, onJumpToReview }))));
    expect(m.container.textContent).toContain("Detected states: CA, NY");
    await act(async () => {
      buttonByText(m.container, "Configure multi-state").click();
    });
    expect(onJumpToReview).toHaveBeenCalledWith("review-section-multistate");
  });

  it("renders Box 10, $0-basis, and prior-year missing payer clues with review jumps", async () => {
    const onJumpToReview = vi.fn();
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 2_500_000,
          box10DependentCareBenefitsCents: 500_000,
          state: "NC",
        },
      ],
      capitalLots: [
        {
          id: "lot1",
          source: "1099-b",
          broker: "Fidelity",
          description: "ACME RSU",
          term: "short",
          covered: false,
          proceedsCents: 2_000_000,
          costBasisCents: 0,
          washSaleDisallowedCents: 0,
        },
      ],
    };
    const priorSummary: PriorYearReturnSummary = {
      source: "form_1040_text",
      priorTaxYear: 2024,
      shortTermLossCarryforwardCents: 0,
      longTermLossCarryforwardCents: 0,
      qbiLossCarryforwardCents: 0,
      charitableCarryoverCents: 0,
      detectedPayers: ["Charles Schwab"],
      hadBrokerage: true,
      hadBankInterest: true,
      hadSideGig: false,
      hadRetirement: false,
    };

    const m = await mount(createElement(QuickCheckPanel, makeProps({ input, priorSummary, onJumpToReview })));
    const radar = m.container.querySelector('[data-testid="quick-check-radar"]');
    expect(radar?.textContent).toContain("Dependent Care FSA benefits reported without care expenses");
    expect(radar?.textContent).toContain("1 stock sale lot(s) with $0 cost basis");
    expect(radar?.textContent).toContain("Prior-year payers not yet on this return");
    expect(radar?.textContent).toContain("Charles Schwab");

    const reviewButtons = [...(radar?.querySelectorAll("button") ?? [])].filter((b) => b.textContent?.trim() === "Review");
    expect(reviewButtons).toHaveLength(2);
    await act(async () => reviewButtons[0]!.click());
    await act(async () => reviewButtons[1]!.click());
    expect(onJumpToReview).toHaveBeenNthCalledWith(1, "review-section-obbb");
    expect(onJumpToReview).toHaveBeenNthCalledWith(2, "review-group-capitalLots");
  });

  it("renders all 6 radar tiles with present/missing badges, Had last year, and Remind me toggle", async () => {
    const onAddMissingFiles = vi.fn();
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      form1099Divs: [
        {
          id: "d1",
          payer: "Vanguard",
          box1aOrdinaryDividendsCents: 10_000,
          box1bQualifiedDividendsCents: 8_000,
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          box7ForeignTaxPaidCents: 0,
          exemptInterestDividendsCents: 0,
        },
      ],
    };
    const priorSummary: PriorYearReturnSummary = {
      source: "form_1040_text",
      shortTermLossCarryforwardCents: 0,
      longTermLossCarryforwardCents: 0,
      qbiLossCarryforwardCents: 0,
      charitableCarryoverCents: 0,
      detectedPayers: [],
      hadBrokerage: true,
      hadBankInterest: true,
      hadSideGig: false,
      hadRetirement: false,
    };

    const m = await mount(createElement(QuickCheckPanel, makeProps({ input, priorSummary, onAddMissingFiles })));
    const tiles = m.container.querySelectorAll('[data-testid^="radar-tile-"]');
    expect(tiles).toHaveLength(6);

    const brokerageTile = m.container.querySelector('[data-testid="radar-tile-brokerage"]');
    expect(brokerageTile?.textContent).toContain("Imported (1)");

    const bankTile = m.container.querySelector('[data-testid="radar-tile-bank_interest"]');
    expect(bankTile?.textContent).toContain("Had last year");

    const remindBtn = [...(bankTile?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.includes("Remind me"));
    if (!remindBtn) throw new Error("Remind me button missing");
    expect(remindBtn.getAttribute("aria-pressed")).toBe("false");
    await act(async () => remindBtn.click());
    expect(remindBtn.getAttribute("aria-pressed")).toBe("true");
    expect(bankTile?.textContent).toContain("Deferred");

    const fileInput = m.container.querySelector('input[type="file"][aria-label="Add missing documents"]');
    if (!(fileInput instanceof m.win.HTMLInputElement)) throw new Error("Missing file input");
    const dropped = new m.win.File(["pdf"], "1099-int.pdf", { type: "application/pdf" });
    Object.defineProperty(fileInput, "files", { configurable: true, value: [dropped] });
    await act(async () => {
      fileInput.dispatchEvent(new m.win.Event("change", { bubbles: true }));
    });
    expect(onAddMissingFiles).toHaveBeenCalledWith([dropped]);
  });

  it("shows itemized gap, AGI-gated opportunities, and continue-to-sheet CTA", async () => {
    const onJumpToReview = vi.fn();
    const onContinueToSheet = vi.fn();
    const lowAgiInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000 }],
      scheduleA: {
        stateAndLocalTaxesCents: 400_000,
        mortgageInterestCents: 500_000,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
      },
    };
    const m = await mount(createElement(QuickCheckPanel, makeProps({ input: lowAgiInput, onJumpToReview, onContinueToSheet })));

    const gap = m.container.querySelector('[data-testid="quick-check-itemized-gap"]');
    expect(gap?.textContent).toContain("below the standard deduction");
    expect(m.container.textContent).toContain("Student Loan Interest Deduction");
    expect(m.container.textContent).toContain("2025+ OBBB Deductions");

    const highAgiInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 50_000_000, box2FedWithheldCents: 10_000_000 }],
    };
    await act(async () =>
      m.root.render(createElement(QuickCheckPanel, makeProps({ input: highAgiInput, onJumpToReview, onContinueToSheet }))),
    );
    expect(m.container.textContent).not.toContain("Student Loan Interest Deduction");
    expect(m.container.textContent).not.toContain("Child Tax Credit & Dependents");

    await act(async () => {
      const continueBtn = m.container.querySelector('[data-testid="quick-check-continue"]');
      if (!(continueBtn instanceof m.win.HTMLButtonElement)) throw new Error("Continue button missing");
      continueBtn.click();
    });
    expect(onContinueToSheet).toHaveBeenCalledTimes(1);
  });

  it("jumps from HSA clue and HSA/IRA, student loan, and itemized opportunities to their exact review anchors", async () => {
    const onJumpToReview = vi.fn();
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Co",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 600_000,
          box12: [{ code: "W", amountCents: 300_000 }],
        },
      ],
      scheduleA: {
        stateAndLocalTaxesCents: 400_000,
        mortgageInterestCents: 500_000,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
      },
    };
    const m = await mount(createElement(QuickCheckPanel, makeProps({ input, onJumpToReview })));

    const clueItem = [...m.container.querySelectorAll<HTMLElement>("li")].find((li) =>
      li.textContent?.includes("Employer HSA contribution detected"),
    );
    if (!clueItem) throw new Error("HSA clue missing");
    await act(async () => buttonByText(clueItem, "Review").click());
    expect(onJumpToReview).toHaveBeenLastCalledWith("review-group-form1099SAs");

    const cases: readonly (readonly [string, string])[] = [
      ["HSA & IRA Contributions", "review-section-breaks-iraDeduction"],
      ["Student Loan Interest Deduction", "review-section-breaks-studentLoanInterest"],
      ["Schedule A Itemized Deductions", "review-section-obbb-scheduleA"],
    ];
    for (const [title, expectedAnchor] of cases) {
      const oppItem = [...m.container.querySelectorAll<HTMLElement>("li.opportunity-item")].find((li) => li.textContent?.includes(title));
      if (!oppItem) throw new Error(`Opportunity "${title}" missing`);
      await act(async () => buttonByText(oppItem, "Open").click());
      expect(onJumpToReview).toHaveBeenLastCalledWith(expectedAnchor);
    }
  });
});

describe("readPrior1040TextFiles and openSectionAndFocus", () => {
  it("separates a prior-year 1040 markdown file from a normal text file without any LLM call", async () => {
    const prior1040 = new File(
      [
        [
          "# Form 1040 — U.S. Individual Income Tax Return (2024)",
          "Filing Status: [x] Married Filing Jointly",
          "Line 11 Adjusted Gross Income: $185,000.00",
          "Line 24 Total Tax: $24,500.00",
          "Brokerage: Fidelity",
        ].join("\n"),
      ],
      "2024-return.md",
      { type: "text/markdown" },
    );
    const notesTxt = new File(["Just some personal notes for my CPA."], "notes.txt", { type: "text/plain" });
    const w2Pdf = new File(["%PDF-1.4"], "w2.pdf", { type: "application/pdf" });

    const res = await readPrior1040TextFiles([prior1040, notesTxt, w2Pdf]);
    expect(res.matched).not.toBeNull();
    expect(res.matched?.priorTaxYear).toBe(2024);
    expect(res.matched?.agiCents).toBe(18_500_000);
    expect(res.matched?.totalTaxCents).toBe(2_450_000);
    expect(res.matched?.detectedPayers).toEqual(["Fidelity"]);
    expect(res.status?.kind).toBe("success");
    expect(res.remaining.map((f) => f.name)).toEqual(["notes.txt", "w2.pdf"]);
  });

  it("names an oversized text file without reading it and still queues an importable one", async () => {
    const unread = (name: string) => {
      const file = new File([new Uint8Array(2 * 1024 * 1024 + 1)], name, { type: "text/plain" });
      Object.defineProperty(file, "text", { value: () => Promise.reject(new Error("read")) });
      return file;
    };
    const res = await readPrior1040TextFiles([unread("2024-return.txt"), unread("broker.csv")]);
    expect(res.matched).toBeNull();
    expect(res.status?.kind).toBe("error");
    expect(res.status?.message).toContain("2024-return.txt");
    expect(res.status?.message).toContain("2 MB");
    expect(res.remaining.map((f) => f.name)).toEqual(["broker.csv"]);
  });

  it("opens collapsed details sections when focusing an anchor", async () => {
    const m = await mount(
      createElement(
        "details",
        { id: "review-section-dependents" },
        createElement("summary", null, "Dependents"),
        createElement("div", { id: "nested-target", tabIndex: -1 }, "Body"),
      ),
    );
    const details = m.container.querySelector("#review-section-dependents");
    if (!(details instanceof m.win.HTMLDetailsElement)) throw new Error("Details missing");
    expect(details.open).toBe(false);
    expect(openSectionAndFocus("nested-target")).toBe(true);
    expect(details.open).toBe(true);
    expect(openSectionAndFocus("does-not-exist")).toBe(false);
  });
});
