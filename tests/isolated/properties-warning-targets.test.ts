import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { findAnchorElement } from "../../src/ui/shared/anchor-focus.js";
import { jumpToAnchor, REVIEW_JUMP_MISSED_EVENT, warningAnchor } from "../../src/ui/shared/review-targets.js";

let activeWindow: Window | null = null;
let activeRoot: Root | null = null;

async function mountInspector(input: TaxReturnInputDraft) {
  const win = new Window({ url: "http://localhost/" });
  activeWindow = win;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("HTMLDetailsElement", win.HTMLDetailsElement);
  vi.stubGlobal("CustomEvent", win.CustomEvent);
  Object.defineProperty(win, "setTimeout", { value: globalThis.setTimeout, configurable: true });
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(container as unknown as Element);
  activeRoot = root;
  act(() => {
    root.render(
      createElement(
        "div",
        null,
        createElement(ReturnBar, {
          taxYear: input.taxYear,
          filingStatus: input.filingStatus ?? "single",
          state: input.state ?? "none",
          roundingMode: input.roundingMode ?? "wholeDollar",
          loading: false,
          hasReturn: true,
          exportMode: "ready",
          busy: null,
          onOptionsChange: () => undefined,
          onExport: () => undefined,
          onExport8949: () => undefined,
        }),
        createElement(QuickEditInspector, { input, result: null, onChange: () => undefined }),
      ),
    );
  });
  return { root, window: win };
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  activeWindow?.close();
  activeWindow = null;
  vi.unstubAllGlobals();
});

const BASE_W2 = { id: "w1", owner: "primary" as const, employer: "Acme Corp", box1WagesCents: 8_000_000, box2FedWithheldCents: 1_200_000 };

const RENDER_DRAFT: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "wholeDollar",
  state: "CA",
  partYearStates: [{ state: "NY", residency: "part_year", stateSourceIncomeCents: 500_000 }],
  w2s: [BASE_W2],
  hsa: { coverage: "self" },
  form8606: { nondeductibleBasisCents: 900_000 },
  form1099Qs: [{ owner: "primary", box1GrossDistributionCents: 100_000, box2EarningsCents: 60_000, box3BasisCents: 60_000 }],
  scheduleCBusinesses: [{ id: "biz-1", owner: "primary", businessName: "Studio", grossReceiptsCents: 500_000 }],
  scheduleEProperties: [{ id: "prop-1", address: "123 Main St", fairRentalDays: 300, personalUseDays: 100, rentsReceivedCents: 2_000_000 }],
  form2210: { priorYearTaxCents: 1_000_000, quarterlyEstimatedPaymentsCents: [50_000, 50_000, 50_000, 50_000] },
};

interface WarningTargetCase {
  readonly label: string;
  readonly code: string;
  readonly expectedAnchor: string;
  readonly jsonBacked?: boolean;
  readonly summaryFieldsetTestId?: string;
  readonly expectedContainedId?: string;
  readonly input: TaxReturnInputDraft;
}

const CASES: readonly WarningTargetCase[] = [
  {
    label: "Schedule E rental + personal days exceed calendar year",
    code: "SCHEDULE_E_DAYS_EXCEED_YEAR",
    expectedAnchor: "review-section-business-rentals-scheduleEProperties",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [BASE_W2],
      scheduleEProperties: [
        { id: "prop-1", address: "123 Main St", fairRentalDays: 300, personalUseDays: 100, rentsReceivedCents: 2_000_000 },
      ],
    },
  },
  {
    label: "Form 1099-Q box 2 + box 3 mismatch",
    code: "FORM_1099Q_BOX_SUM_MISMATCH",
    expectedAnchor: "review-section-household-education-form1099Qs",
    summaryFieldsetTestId: "household-form-1099q",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [BASE_W2],
      form1099Qs: [{ owner: "primary", box1GrossDistributionCents: 100_000, box2EarningsCents: 60_000, box3BasisCents: 60_000 }],
    },
  },
  {
    label: "Form 2210 estimated payments mismatch",
    code: "FORM_2210_ESTIMATED_PAYMENTS_MISMATCH",
    expectedAnchor: "review-section-advanced-forms-form2210ScheduleAI",
    jsonBacked: true,
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [BASE_W2],
      fedEstimatedPaymentsCents: 400_000,
      form2210: { priorYearTaxCents: 1_000_000, quarterlyEstimatedPaymentsCents: [50_000, 50_000, 50_000, 50_000] },
    },
  },
  {
    label: "Schedule C 1099-NEC and net profit combined",
    code: "SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED",
    expectedAnchor: "review-section-business-rentals-scheduleCBusinesses",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      scheduleCNetProfitCents: 500_000,
      form1099Necs: [{ id: "nec-1", payer: "Client A", owner: "primary", box1NonemployeeCompensationCents: 300_000 }],
    },
  },
  {
    label: "Schedule C businesses and scalar net profit combined",
    code: "SCHEDULE_C_BUSINESSES_AND_SCALAR_COMBINED",
    expectedAnchor: "review-section-business-rentals-scheduleCBusinesses",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      scheduleCNetProfitCents: 500_000,
      scheduleCBusinesses: [{ id: "biz-1", owner: "primary", businessName: "Studio", grossReceiptsCents: 400_000 }],
    },
  },
  {
    label: "Schedule C phone first line review",
    code: "SCHEDULE_C_PHONE_FIRST_LINE_REVIEW",
    expectedAnchor: "review-section-business-rentals-scheduleCBusinesses",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      scheduleCBusinesses: [
        {
          id: "biz-1",
          owner: "primary",
          businessName: "Studio",
          grossReceiptsCents: 500_000,
          phoneInternet: {
            isSecondDedicatedLine: false,
            phoneAnnualCents: 120_000,
            phoneBusinessUsePercent: 50,
            internetAnnualCents: 0,
            internetBusinessUsePercent: 0,
          },
        },
      ],
    },
  },
  {
    label: "Schedule C 1099-MISC and net profit combined",
    code: "SCHEDULE_C_MISC_AND_NET_PROFIT_COMBINED",
    expectedAnchor: "review-section-business-rentals-scheduleCBusinesses",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      scheduleCNetProfitCents: 500_000,
      form1099Miscs: [
        { id: "misc-1", payer: "Clinic", owner: "primary", box6MedicalHealthCarePaymentsCents: 200_000, box6SubjectToSeTax: true },
      ],
    },
  },
  {
    label: "Form 8606 Line 1 exceeds IRA annual limit",
    code: "FORM_8606_LINE1_EXCEEDS_IRA_LIMIT",
    expectedAnchor: "review-section-tech-form8606",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      primaryAge: 35,
      w2s: [BASE_W2],
      form8606: { nondeductibleBasisCents: 900_000 },
    },
  },
  {
    label: "State omitted from partYearStates",
    code: "STATE_NOT_IN_PART_YEAR_STATES",
    expectedAnchor: "review-section-multistate",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "CA",
      partYearStates: [{ state: "NY", residency: "part_year", stateSourceIncomeCents: 500_000 }],
      w2s: [{ ...BASE_W2, state: "CA", box16StateWagesCents: 8_000_000, box17StateWithheldCents: 400_000 }],
    },
  },
  {
    label: "Form 4137 parallel tip inputs overlap",
    code: "PARALLEL_INPUT_OVERLAP_REVIEW",
    expectedAnchor: "review-section-advanced-forms-form4137",
    jsonBacked: true,
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [BASE_W2],
      form4137: {
        cashTipsReceivedCents: 50_000,
        tipsReportedToEmployerCents: 0,
        tipsUnder20MonthlyCents: 0,
        allocatedTipsCents: 0,
        employers: [{ employerName: "Bistro", cashTipsReceivedCents: 50_000, tipsReportedToEmployerCents: 0 }],
      },
    },
  },
  {
    label: "Form 2441 parallel dependent care inputs overlap stays on obbb",
    code: "PARALLEL_INPUT_OVERLAP_REVIEW",
    expectedAnchor: "review-section-obbb",
    expectedContainedId: "deductions-employerDependentCareBenefitsCents",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      employerDependentCareBenefitsCents: 100_000,
      w2s: [{ ...BASE_W2, box10DependentCareBenefitsCents: 100_000 }],
    },
  },
  {
    label: "W-2 Code W HSA coverage missing",
    code: "W2_CODE_W_HSA_COVERAGE_MISSING",
    expectedAnchor: "review-section-breaks-hsa",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ ...BASE_W2, box12: [{ code: "W", amountCents: 200_000 }] }],
    },
  },
  {
    label: "Schedule F business loss limitation required",
    code: "BUSINESS_LOSS_LIMITATION_REQUIRED",
    expectedAnchor: "review-section-json-fields",
    jsonBacked: true,
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [BASE_W2],
      scheduleF: {
        raisedProductsSalesCents: 1_000_000,
        otherFarmExpensesCents: 4_000_000,
        materialParticipation: false,
        allInvestmentAtRisk: true,
      },
    },
  },
  {
    label: "Schedule C business loss limitation stays on business-rentals",
    code: "BUSINESS_LOSS_LIMITATION_REQUIRED",
    expectedAnchor: "review-section-business-rentals",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [BASE_W2],
      scheduleCBusinesses: [
        { id: "c1", owner: "primary", grossReceiptsCents: 1_000_000, officeExpenseCents: 3_000_000, materialParticipation: false },
      ],
    },
  },
  {
    label: "Schedule C 1099-NEC unmatched business link routes to JSON inspector",
    code: "SCHEDULE_C_NEC_LINK_UNMATCHED",
    expectedAnchor: "review-section-json-fields",
    jsonBacked: true,
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Necs: [
        {
          id: "nec-unmatched",
          payer: "Client B",
          owner: "primary",
          box1NonemployeeCompensationCents: 250_000,
          scheduleCBusinessId: "missing-biz",
        },
      ],
    },
  },
  {
    label: "Form 1099-MISC Box 6 SE tax review routes to JSON inspector",
    code: "FORM_1099_MISC_BOX6_SE_TAX_REVIEW",
    expectedAnchor: "review-section-json-fields",
    jsonBacked: true,
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Miscs: [{ id: "misc-b6", payer: "Clinic", owner: "primary", box6MedicalHealthCarePaymentsCents: 200_000 }],
    },
  },
  {
    label: "HSA Medicare enrollment unconfirmed routes to HSA section",
    code: "HSA_MEDICARE_ENROLLMENT_UNCONFIRMED",
    expectedAnchor: "review-section-breaks-hsa",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      primaryAge: 67,
      w2s: [BASE_W2],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 1_800_000 }],
      hsa: { coverage: "self", directContributionsCents: 100_000 },
    },
  },
  {
    label: "HSA age 55+ flag contradiction routes to HSA section",
    code: "AGE_FLAG_CONTRADICTS_RETURN_AGE",
    expectedAnchor: "review-section-breaks-hsa",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      primaryAge: 45,
      w2s: [BASE_W2],
      hsa: { coverage: "self", age55OrOlder: true, directContributionsCents: 100_000 },
    },
  },
  {
    label: "IRA age flag contradiction routes to IRA deduction section",
    code: "AGE_FLAG_CONTRADICTS_RETURN_AGE",
    expectedAnchor: "review-section-breaks-iraDeduction",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      primaryAge: 40,
      w2s: [BASE_W2],
      iraDeduction: { primary: { traditionalContributionCents: 300_000, age50OrOlder: true } },
    },
  },
  {
    label: "QCD age 70.5+ flag contradiction routes to JSON inspector",
    code: "AGE_FLAG_CONTRADICTS_RETURN_AGE",
    expectedAnchor: "review-section-json-fields",
    jsonBacked: true,
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      primaryAge: 65,
      w2s: [BASE_W2],
      qcd: { primary: { distributionCents: 100_000, age70HalfOrOlder: true } },
    },
  },
  {
    label: "Passive disposition section 469(g) routes to Form 8582 section",
    code: "PASSIVE_DISPOSITION_SECTION_469G",
    expectedAnchor: "review-section-advanced-forms-form8582",
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [BASE_W2],
      disposedAllPassiveActivities: true,
    },
  },
  {
    label: "Form 8829 business sqft exceeds home routes to JSON inspector",
    code: "FORM_8829_BUSINESS_SQFT_EXCEEDS_HOME",
    expectedAnchor: "review-section-json-fields",
    jsonBacked: true,
    input: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [BASE_W2],
      scheduleCBusinesses: [
        {
          id: "biz-ho",
          owner: "primary",
          businessName: "Studio",
          grossReceiptsCents: 500_000,
          homeBusinessSquareFeet: 600,
          homeTotalSquareFeet: 400,
        },
      ],
    },
  },
];

describe("Live tax warning target routing properties", () => {
  it("routes all 12 fixed warnings and multi-context siblings to rendered controls or JSON inspector without missed jumps", async () => {
    vi.useFakeTimers();
    const { window } = await mountInspector(RENDER_DRAFT);

    const missed: string[] = [];
    window.addEventListener(REVIEW_JUMP_MISSED_EVENT, (event) => {
      const detail = (event as unknown as { detail?: { anchor?: string } }).detail;
      missed.push(String(detail?.anchor ?? ""));
    });

    const jsonTextarea = window.document.getElementById("json-inspector-text");
    const jsonInspectorSection = window.document.getElementById("json-inspector");
    expect(jsonTextarea?.tagName).toBe("TEXTAREA");
    expect(jsonInspectorSection).not.toBeNull();

    for (const scenario of CASES) {
      const result = calculateReturn(scenario.input);
      const warning = result.warnings.find((entry) => entry.code === scenario.code);
      expect(warning?.code, scenario.label).toBe(scenario.code);

      const resolved = warningAnchor(scenario.code, scenario.input, warning?.target);
      expect(resolved, scenario.label).toBe(scenario.expectedAnchor);

      const anchorEl = findAnchorElement(resolved ?? "");
      expect(anchorEl, scenario.label).not.toBeNull();

      act(() => {
        expect(jumpToAnchor(resolved ?? ""), scenario.label).toBe(true);
      });

      if (scenario.jsonBacked) {
        expect(window.document.activeElement, scenario.label).toBe(jsonTextarea);
        expect(jsonInspectorSection?.classList.contains("review-target-highlight"), scenario.label).toBe(true);
      } else if (scenario.summaryFieldsetTestId) {
        expect(anchorEl?.getAttribute("data-testid"), scenario.label).toBe(scenario.summaryFieldsetTestId);
        expect(window.document.activeElement, scenario.label).toBe(anchorEl);
        expect(anchorEl?.classList.contains("review-target-highlight"), scenario.label).toBe(true);
      } else {
        expect(anchorEl?.querySelector("input, select, textarea, button"), scenario.label).not.toBeNull();
        if (scenario.expectedContainedId) {
          expect(anchorEl?.querySelector(`#${scenario.expectedContainedId}`), scenario.label).not.toBeNull();
        }
        expect(anchorEl?.classList.contains("review-target-highlight"), scenario.label).toBe(true);
      }
    }

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(missed).toEqual([]);
  });

  it("resolves W2_CODE_W_HSA_COVERAGE_MISSING to review-section-breaks-hsa both with and without an explicit target", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ ...BASE_W2, box12: [{ code: "W", amountCents: 200_000 }] }],
    };
    const warning = calculateReturn(input).warnings.find((entry) => entry.code === "W2_CODE_W_HSA_COVERAGE_MISSING");
    expect(warning?.target).toEqual({ section: "review-section-breaks-hsa" });
    expect(warningAnchor("W2_CODE_W_HSA_COVERAGE_MISSING", input, warning?.target)).toBe("review-section-breaks-hsa");
    expect(warningAnchor("W2_CODE_W_HSA_COVERAGE_MISSING", input)).toBe("review-section-breaks-hsa");
  });
});
