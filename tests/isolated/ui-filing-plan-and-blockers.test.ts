import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stateFilingPortalsFor } from "../../src/export/state-filing-portals.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { EFileGuide } from "../../src/ui/review/EFileGuide.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { TransferSheetTable } from "../../src/ui/review/TransferSheetTable.js";
import {
  FORM_8958_ANCHOR,
  NYC_FULL_YEAR_RESIDENT_ANCHOR,
  ROUNDING_MODE_ANCHOR,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";
import { ReturnResultsHarness } from "../helpers/return-results-harness.js";

let activeDom: { root: Root; window: Window } | null = null;

afterEach(() => {
  if (!activeDom) return;
  act(() => activeDom!.root.unmount());
  activeDom.window.close();
  activeDom = null;
  vi.unstubAllGlobals();
});

async function setupDom() {
  const window = new Window({ url: "https://taxharness.example/" });
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "HTMLDetailsElement",
    "Element",
    "Node",
    "Text",
    "Event",
    "CustomEvent",
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of keys) vi.stubGlobal(key, key === "window" ? window : Reflect.get(window, key));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  activeDom = { root, window };
  return { container, root, window };
}

function baseInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NC",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        box1WagesCents: 9_000_000,
        box2FedWithheldCents: 1_200_000,
        state: "NC",
        box16StateWagesCents: 9_000_000,
        box17StateWithheldCents: 300_000,
      },
    ],
    ...overrides,
  };
}

function centsInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return baseInput({ roundingMode: "cents", ...overrides });
}

function nyLocalInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return baseInput({
    state: "NY",
    w2s: [
      {
        id: "w-ny",
        owner: "primary",
        employer: "NY Co",
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 800_000,
        state: "NY",
        box16StateWagesCents: 6_000_000,
        box17StateWithheldCents: 100_000,
        box19NycWithheldCents: 50_000,
      },
    ],
    ...overrides,
  });
}

function mfsCommunityInput(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return baseInput({
    filingStatus: "mfs",
    state: "TX",
    w2s: [
      {
        id: "w-tx",
        owner: "primary",
        employer: "Acme West",
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 800_000,
        state: "TX",
        box16StateWagesCents: 6_000_000,
        box17StateWithheldCents: 0,
      },
    ],
    ...overrides,
  });
}

describe("review queue readiness blockers and one-click cents fix", () => {
  it("adds deduped readiness reasons as blocking items with actionable anchors", () => {
    const cents = centsInput();
    const centsResult = calculateReturn(cents);
    const centsReadiness = filingReadiness(cents, centsResult);
    const centsQueue = buildReviewQueue({
      input: cents,
      result: centsResult,
      readiness: centsReadiness,
      openFindings: [],
      audit: [],
      importWarnings: [],
    });
    const centsItem = centsQueue.items.find((item) => item.code === "CENTS_ESTIMATE");
    expect(centsItem?.category).toBe("blocking");
    expect(centsItem?.anchor).toBe(ROUNDING_MODE_ANCHOR);
    expect(warningAnchor("CENTS_ESTIMATE", cents)).toBe(ROUNDING_MODE_ANCHOR);
    expect(centsQueue.summary.blocking).toBeGreaterThanOrEqual(1);

    const ny = nyLocalInput();
    const nyResult = calculateReturn(ny);
    const nyReadiness = filingReadiness(ny, nyResult);
    const nyQueue = buildReviewQueue({
      input: ny,
      result: nyResult,
      readiness: nyReadiness,
      openFindings: [],
      audit: [],
      importWarnings: [],
    });
    const nyItems = nyQueue.items.filter((item) => item.code === "NY_LOCAL_WITHHOLDING_UNSUPPORTED");
    expect(nyItems).toHaveLength(1);
    expect(nyItems[0]?.category).toBe("blocking");
    expect(nyItems[0]?.message).toBe(nyReadiness.reasons.find((reason) => reason.code === "NY_LOCAL_WITHHOLDING_UNSUPPORTED")?.message);
    expect(nyItems[0]?.anchor).toBe(NYC_FULL_YEAR_RESIDENT_ANCHOR);
    expect(warningAnchor("NY_LOCAL_WITHHOLDING_UNSUPPORTED", ny)).toBe(NYC_FULL_YEAR_RESIDENT_ANCHOR);
    expect(nyQueue.summary.blocking).toBeGreaterThanOrEqual(nyReadiness.reasons.length);

    const disability = baseInput({
      w2s: [],
      form1099Rs: [
        {
          id: "r-dis",
          payer: "Disability Pension Trust",
          box1GrossDistributionCents: 1_650_000,
          box2aTaxableAmountCents: 1_650_000,
          box7DistributionCode: "3",
          iraSepSimple: false,
        },
      ],
    });
    const disabilityResult = calculateReturn(disability);
    const disabilityReadiness = filingReadiness(disability, disabilityResult);
    const disabilityQueue = buildReviewQueue({
      input: disability,
      result: disabilityResult,
      readiness: disabilityReadiness,
      openFindings: [],
      audit: [],
      importWarnings: [],
    });
    const disabilityItems = disabilityQueue.items.filter((item) => item.code === "DISABILITY_PENSION_REVIEW");
    expect(disabilityItems).toHaveLength(1);
    expect(disabilityItems[0]?.category).toBe("blocking");
    expect(disabilityItems[0]?.message).toBe(
      disabilityReadiness.reasons.find((reason) => reason.code === "DISABILITY_PENSION_REVIEW")?.message,
    );
    expect(disabilityQueue.summary.blocking).toBeGreaterThanOrEqual(disabilityReadiness.reasons.length);

    const mfs = mfsCommunityInput();
    const mfsResult = calculateReturn(mfs);
    const mfsQueue = buildReviewQueue({
      input: mfs,
      result: mfsResult,
      readiness: filingReadiness(mfs, mfsResult),
      openFindings: [],
      audit: [],
      importWarnings: [],
    });
    const form8958 = mfsQueue.items.find((item) => item.code === "COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
    expect(form8958?.category).toBe("blocking");
    expect(form8958?.anchor).toBe(FORM_8958_ANCHOR);

    const md = baseInput({
      state: "MD",
      w2s: [
        {
          id: "w-md",
          owner: "primary",
          employer: "MD Co",
          box1WagesCents: 6_000_000,
          box2FedWithheldCents: 800_000,
          state: "MD",
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 300_000,
        },
      ],
    });
    const mdResult = calculateReturn(md);
    const mdReadiness = filingReadiness(md, mdResult);
    const mdQueue = buildReviewQueue({
      input: md,
      result: mdResult,
      readiness: mdReadiness,
      openFindings: [],
      audit: [],
      importWarnings: [],
    });
    const mdItems = mdQueue.items.filter((item) => item.code === "MD_LOCAL_INCOME_TAX_NOT_INCLUDED");
    expect(mdItems).toHaveLength(1);
    expect(mdItems[0]?.category).toBe("blocking");
    expect(mdItems[0]?.message).toBe(mdReadiness.reasons.find((reason) => reason.code === "MD_LOCAL_INCOME_TAX_NOT_INCLUDED")?.message);
    expect(mdQueue.summary.blocking).toBeGreaterThanOrEqual(mdReadiness.reasons.length);
  });

  it("provides a working Switch to Whole dollars action in the blocker banner and review queue", async () => {
    const { root } = await setupDom();
    const onOptionsChange = vi.fn();
    const input = centsInput();
    const result = calculateReturn(input);
    const readiness = filingReadiness(input, result);
    act(() => {
      root.render(
        createElement(ReturnResultsHarness, {
          tab: "review",
          onTabChange: () => undefined,
          taxInput: input,
          result,
          readiness,
          reviewVersion: 0,
          openFindings: [],
          audit: [],
          importWarnings: [],
          totalCostUsd: 0,
          transferLines: [],
          onJump: () => undefined,
          onChange: () => undefined,
          onOptionsChange,
          onAddMissingFiles: () => undefined,
          onConfirmFinding: () => undefined,
          onAudit: () => undefined,
        }),
      );
    });

    const bannerButton = document.querySelector('[data-testid="switch-to-whole-dollars"]') as HTMLButtonElement | null;
    expect(bannerButton).not.toBeNull();
    expect(bannerButton?.textContent).toContain("Switch to Whole dollars");
    act(() => {
      bannerButton!.click();
    });
    expect(onOptionsChange).toHaveBeenLastCalledWith({ roundingMode: "wholeDollar" });

    const toggle = document.querySelector('[data-testid="review-queue-toggle"]') as HTMLButtonElement | null;
    act(() => {
      toggle!.click();
    });
    const railButton = document.querySelector('[data-testid="review-queue-switch-whole-dollars"]') as HTMLButtonElement | null;
    expect(railButton).not.toBeNull();
    act(() => {
      railButton!.click();
    });
    expect(onOptionsChange).toHaveBeenCalledTimes(2);
    expect(onOptionsChange).toHaveBeenLastCalledWith({ roundingMode: "wholeDollar" });
  });
});

describe("Step 4 filing plan cards and portal links", () => {
  it("renders dynamic provider eligibility, state portals, Direct Pay, mailing address, attachments, and PII reminder", () => {
    const input = baseInput({
      partYearStates: [
        { state: "NC", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "CA", residency: "part_year", apportionmentRatio: 0.5 },
      ],
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 12_000_000,
          box2FedWithheldCents: 2_000_000,
          state: "NC",
          box16StateWagesCents: 6_000_000,
          box17StateWithheldCents: 200_000,
        },
      ],
    });
    const result = calculateReturn(input);
    const markup = renderToStaticMarkup(createElement(EFileGuide, { input, result, readiness: filingReadiness(input, result) }));
    expect(markup).toContain('data-testid="filing-plan"');
    for (const id of ["freetaxusa", "cashapp", "olt", "ffff", "paper", "txf"]) {
      expect(markup).toContain(`data-testid="filing-option-${id}"`);
    }
    expect(markup).toContain("FreeTaxUSA");
    expect(markup).toContain("Cash App Taxes");
    expect(markup).toContain("OLT (OnLine Taxes)");
    expect(markup).toContain("IRS Free File Fillable Forms");
    expect(markup).toContain("Paper Filing (TaxHarness PDF Packet)");
    expect(markup).toContain("TXF Investment Import");
    expect(markup).toContain("$15.99 per state");
    expect(markup).toContain("Not eligible");
    expect(markup).not.toContain("check fees");
    expect(markup).not.toContain("check eligibility");
    for (const portal of stateFilingPortalsFor(["NC", "CA"])) {
      expect(markup).toContain(portal.efileUrl);
      expect(markup).toContain(portal.paymentUrl);
      expect(markup).toContain(`data-testid="state-portal-${portal.code}"`);
      expect(markup).toContain(`aria-label="${portal.code} e-file portal (${portal.stateName} official site)"`);
      expect(markup).toContain(`aria-label="Pay ${portal.code} tax (${portal.stateName} official payment portal)"`);
    }
    expect(markup).toContain("https://www.irs.gov/payments/direct-pay");
    expect(markup).toContain("Austin, TX 73301-0002");
    expect(markup).toContain("Charlotte, NC 28201-1214");
    expect(markup).toContain("W-2 Copy B");
    expect(markup).toContain('data-testid="hand-fill-pii"');
    expect(markup).toContain("Social Security Number(s)");
    expect(markup).not.toContain("TXF has no W-2 record");
    expect(markup).not.toContain("Enter W-2s manually");
    expect(markup).toContain("For this return, the file carries W-2.");
    expect(markup).not.toContain("1099-NEC");
    expect(markup).not.toContain("Schedule A");
  });

  it("memoizes buildFilingPlan across File tab clicks and renders wizard-plan-fallback when it throws", async () => {
    const { root } = await setupDom();
    const input = baseInput();
    const result = calculateReturn(input);
    const lines = buildFilingTransferSheet(result);
    const parseSpy = vi.spyOn(TaxReturnInputSchema, "parse");
    try {
      act(() => {
        root.render(createElement(TransferSheetTable, { lines, input, result }));
      });
      expect(parseSpy).toHaveBeenCalledTimes(1);
      const controls = [
        document.querySelector('input[aria-label^="Mark "]') as HTMLElement | null,
        document.querySelector('[data-testid="hide-zero-lines"]') as HTMLElement | null,
        document.querySelectorAll('[data-testid="sheet-form-filter"]')[1] as HTMLElement | undefined,
        document.querySelector('[data-testid="sheet-view-wizard"]') as HTMLElement | null,
        document.getElementById("efile-tab-cashapp") as HTMLElement | null,
      ];
      for (const control of controls) {
        expect(control).not.toBeNull();
        act(() => control!.click());
      }
      expect(parseSpy).toHaveBeenCalledTimes(1);
      act(() => {
        root.render(createElement(TransferSheetTable, { lines, input: { ...input }, result }));
      });
      expect(parseSpy).toHaveBeenCalledTimes(2);
      parseSpy.mockImplementation(() => {
        throw new Error("invalid draft");
      });
      act(() => {
        root.render(createElement(TransferSheetTable, { lines, input: { ...input }, result }));
      });
      expect(document.querySelector('[data-testid="wizard-plan-fallback"]')).not.toBeNull();
    } finally {
      parseSpy.mockRestore();
    }
  });
});
