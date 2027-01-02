import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageAuditRecord, RecordSources } from "../../src/pipeline/ingest.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { FEDERAL_WARNING_READINESS_POLICY } from "../../src/tax/core/warning-readiness-policy-federal.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { NextActionBar } from "../../src/ui/review/NextActionBar.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import type { ReviewQueueItem } from "../../src/ui/review/review-queue.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";
import {
  FORM_1116_ANCHOR,
  fieldAnchorId,
  JSON_ONLY_FIELD_ANCHOR,
  jumpToAnchor,
  MFS_LIVED_APART_ANCHOR,
  recordAnchorId,
  SCHEDULE_A_ANCHOR,
  UNREAD_PAGES_ANCHOR,
  WA_CAPITAL_GAINS_CONFIRMED_ANCHOR,
  WA_MFS_STANDARD_DEDUCTION_ANCHOR,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";
import { openSectionAndFocus } from "../../src/ui/upload/prior-return-ui.js";
import type { WorkspaceTab } from "../../src/ui/workbench/workspace-context.js";
import { ReturnResultsHarness } from "../helpers/return-results-harness.js";

const KNOWN_ENGINE_WARNING_CODES = [
  "ADOPTION_CARRYFORWARD_2025_REFUNDABLE_REVIEW",
  "ADOPTION_CARRYFORWARD_EXPIRED",
  "ADOPTION_CARRYFORWARD_INVALID_ORIGIN_YEAR",
  "ADOPTION_CREDIT_CARRYFORWARD",
  "ADOPTION_CREDIT_MFS_NOT_COMPUTED",
  "AL_OVERTIME_EXEMPTION_NOT_COMPUTED",
  "AL_OVERTIME_MFJ_CAP_ESTIMATE",
  "AL_PART_YEAR_DUAL_RETURN_CHECK",
  "AL_SCHEDULE_A_PRIOR_YEAR_SE_TAX",
  "AMT_FORM_6251_TRIGGERED",
  "AR_ADDITIONAL_CREDIT_2026_ESTIMATE",
  "AR_LOW_INCOME_TABLE_2026_ESTIMATE",
  "AR_LOW_INCOME_TABLE_ALL_SOURCES_REVIEW",
  "AR_TAX_TABLES_2026_ESTIMATE",
  "CA_CALEITC_YCTC_2026_ESTIMATE",
  "CAPITAL_LOT_DATE_ORDER",
  "CAPITAL_LOT_INVALID_DATE",
  "CENTS_ESTIMATE",
  "COMMUNITY_PROPERTY_FORM_8958_REQUIRED",
  "CROSS_ACCOUNT_WASH_SALE_POSSIBLE",
  "CO_SENIOR_HOUSING_CREDIT_REVIEW",
  "CT_PART_YEAR_PROP_TAX_NOT_MODELED",
  "CT_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK",
  "DC_CHILDLESS_EITC_2026_ESTIMATE",
  "DC_NONRESIDENT_NOT_TAXABLE",
  "DC_STANDARD_DEDUCTION_2026_ESTIMATE",
  "DE_PART_YEAR_CREDITS_RESIDENT_ONLY",
  "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER",
  "DE_PYNR_SEPARATE_TAX_ELECTION",
  "DIV_QUALIFIED_EXCEEDS_ORDINARY",
  "DIV_SECTION_199A_EXCEEDS_ORDINARY",
  "DIV_TREASURY_EXCEEDS_ORDINARY",
  "EARNED_INCOME_CREDIT_REVIEW",
  "EDUCATOR_EXPENSES_POSSIBLE",
  "EXCESS_SOCIAL_SECURITY_UNCONFIRMED",
  "EXTRACTION_FAILED",
  "FORM_1040_AGE_65_BOXES",
  "FORM_1040_DEPENDENT_CONTINUATION",
  "FORM_1040_DEPENDENT_DETAILS",
  "FORM_1099R_EARLY_DISTRIBUTION_PENALTY",
  "FORM_1099_DA_DUPLICATE_DISPOSAL",
  "FORM_1099_DA_MISSING_BASIS",
  "FORM_1099_DA_PROCEEDS_MISMATCH",
  "FORM_1099_STATE_MISSING",
  "FORM_1116_ATTACHMENT_REQUIRED",
  "FORM_2210_ANNUAL_TOTALS_ONLY",
  "FORM_2210_BOX_E_ALLOCATION_ESTIMATE",
  "FORM_2210_DATED_PENALTY",
  "FORM_2210_PAYMENT_DATES_REQUIRED",
  "FORM_2210_PENALTY_UNRESOLVED",
  "FORM_2210_SAFE_HARBOR_MISSED",
  "FORM_2210_UNDERPAYMENT_REVIEW",
  "FORM_2210_WITHHOLDING_MISMATCH",
  "FORM_2441_BENEFITS_REQUIRED",
  "FORM_2441_MFS_INELIGIBLE",
  "FORM_2441_NO_QUALIFYING_PERSONS",
  "FORM_2441_OVERLAPPING_DEEMED_MONTHS",
  "FORM_2441_QUALIFYING_PERSON_AGE_UNCONFIRMED",
  "FORM_2441_TAXABLE_EMPLOYER_BENEFITS",
  "FORM_5329_PART_VII_HSA",
  "FORM_6251_ISO_REQUIRED",
  "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
  "FORM_8582_REQUIRED",
  "FORM_8839_ADOPTION_CREDIT",
  "FORM_8839_REFUNDABLE_ADOPTION_CREDIT",
  "FORM_8863_AOTC_STUDENT_INELIGIBLE",
  "FORM_8863_DETAILS_INCOMPLETE",
  "FORM_8863_MFS_INELIGIBLE",
  "FORM_8889_HSA_DETAILS",
  "FORM_8959_LINE_25C",
  "FORM_8962_DETAILS_INCOMPLETE",
  "FORM_8962_MFS_INELIGIBLE",
  "FORM_8962_PART_IV_V_UNSUPPORTED",
  "FORM_8995_REQUIRED",
  "FTC_FORM_1116_CARRYFORWARD",
  "FTC_FORM_1116_GENERAL_CARRYFORWARD",
  "FTC_FORM_1116_QDCG_ADJUSTMENT",
  "FTC_FORM_1116_REGULAR_TAX_CAP",
  "FTC_FORM_1116_REQUIRED",
  "GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI",
  "GA_MIXED_AGE_RETIREMENT_EXCLUSION_REVIEW",
  "HI_CDCC_QUALIFYING_PERSONS_REQUIRED",
  "HI_PART_YEAR_LTCG_SOURCE_REVIEW",
  "HSA_EXCESS_CONTRIBUTION",
  "IA_MFS_ALTERNATE_TAX_COMBINED_INCOME",
  "ID_CTC_RESIDENCY_DAYS_REQUIRED",
  "ID_GROCERY_RESIDENCY_MONTHS_ESTIMATED",
  "ID_GROCERY_RESIDENCY_MONTHS_REQUIRED",
  "ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE",
  "IL_CHILD_TAX_CREDIT_UNDER_12",
  "IN_ADDITIONAL_DEPENDENT_CHILD_EXEMPTION_NOT_INCLUDED",
  "IN_COUNTY_INCOME_TAX_NOT_INCLUDED",
  "IN_ELDERLY_CREDIT_REVIEW",
  "IN_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK",
  "IRA_SPOUSE_IGNORED_NON_JOINT",
  "IRA_WORKPLACE_PLAN_CONFLICT",
  "KY_MFS_FAMILY_SIZE_COMBINED_MGI",
  "LUMP_SUM_ADJUSTMENTS_TO_INCOME",
  "LUMP_SUM_ITEMIZED_DEDUCTIONS",
  "MA_CFTC_DEPENDENT_AGE_UNKNOWN",
  "MA_PART_A_GAIN_PRORATED_ESTIMATE",
  "MA_RESIDENCY_DAYS_REQUIRED",
  "MA_SENIOR_CIRCUIT_BREAKER_REVIEW",
  "MD_CAPITAL_GAINS_SURTAX_REVIEW",
  "MD_CAP_GAIN_SURTAX_PRORATED_ESTIMATE",
  "MD_CDCC_AGI_CAP_2026_ESTIMATE",
  "MD_LOCAL_INCOME_TAX_NOT_INCLUDED",
  "MD_SPOUSE_INCOME_ALLOCATION_REVIEW",
  "MEDICAID_WAIVER_REVIEW",
  "ME_PROPERTY_TAX_FAIRNESS_CREDIT_REVIEW",
  "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK",
  "MFS_SPOUSE_ITEMIZING_CHECK",
  "MI_SENIOR_DEDUCTION_BIRTH_YEAR",
  "MI_SENIOR_INVESTMENT_CAP_2026_ESTIMATE",
  "MN_NIIT_APPORTIONMENT_REVIEW",
  "MN_OLDER_CHILD_WFC_REVIEW",
  "MORTGAGE_BALANCE_SPLIT_AMBIGUOUS_REVIEW",
  "MORTGAGE_MIXED_GRANDFATHERED_DEBT_REVIEW",
  "MO_COMBINED_SPOUSE_ESTIMATE",
  "MO_LOCAL_EARNINGS_TAX",
  "MO_PROPERTY_TAX_CREDIT_REVIEW",
  "MO_SOCIAL_SECURITY_AGE_OR_DISABILITY_CHECK",
  "MS_PART_YEAR_ITEMIZED_ESTIMATE",
  "MS_SPOUSE_INCOME_ALLOCATION_REVIEW",
  "MT_ELDERLY_HOMEOWNER_RENTER_CREDIT_REVIEW",
  "MT_PART_YEAR_LTCG_RATIO_REVIEW",
  "MT_SCHEDULE_III_BREAKDOWN_REVIEW",
  "MULTI_STATE_APPORTIONMENT_UNSUPPORTED",
  "NC_MFS_MORTGAGE_PROPERTY_CAP_REVIEW",
  "NH_INTEREST_DIVIDENDS_TAX",
  "NJ_MUNI_BOND_STATE_REVIEW",
  "NJ_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK",
  "NJ_RESIDENCY_MONTHS_REQUIRED",
  "NM_BUSINESS_CAPITAL_GAINS_REVIEW",
  "NM_LICTR_MGI_NONTAXABLE_INCOME_REVIEW",
  "NY_HOUSEHOLD_CREDIT_DEPENDENT_CHECK",
  "NY_IT214_2026_ESTIMATE",
  "NY_LOCAL_INCOME_TAX_NOT_INCLUDED",
  "NY_MFS_HOUSEHOLD_COMBINED_AGI",
  "NY_IT214_PRE_2025_MANUAL",
  "NY_STAR_CREDIT_NOT_ON_RETURN",
  "OBBB_MFS_INELIGIBLE",
  "OH_LOCAL_INCOME_TAX",
  "OH_SCHEDULE_E_REVIEW",
  "OK_FORM_538S_HOUSEHOLD_INCOME_REVIEW",
  "OR_KIDS_CREDIT_2026_ESTIMATE",
  "OR_LOCAL_TAX_NOT_INCLUDED",
  "OR_MULTNOMAH_PFA_2026_RATE_REVIEW",
  "OR_RETIREMENT_INCOME_CREDIT_REVIEW",
  "OR_WFHDC_2026_ESTIMATE",
  "PASSIVE_DISPOSITION_SECTION_469G",
  "PASSIVE_LOSS_LIMITED_FORM_8582",
  "PA_LOCAL_EIT_NOT_INCLUDED",
  "PA_MUNI_BOND_STATE_REVIEW",
  "PA_RECIPROCITY_REVIEW",
  "QBI_AGGREGATION_DUPLICATE_ID",
  "QBI_AGGREGATION_DUPLICATE_TRADE",
  "QBI_AGGREGATION_IGNORED",
  "QBI_AGGREGATION_SSTB_REJECTED",
  "QCD_SPOUSE_IGNORED_NON_JOINT",
  "RI_PENSION_FRA_REVIEW",
  "RI_PROPERTY_TAX_RELIEF_REVIEW",
  "RI_SOCIAL_SECURITY_FRA_REVIEW",
  "RI_SOCIAL_SECURITY_RECIPIENT_REVIEW",
  "SAVERS_CREDIT_POSSIBLE",
  "SCHEDULE_1A_LINE_13B",
  "SCHEDULE_1_LINE_11",
  "SCHEDULE_1_LINE_21",
  "SCHEDULE_2_LINE_17",
  "SCHEDULE_2_LINE_23",
  "SCHEDULE_3_LINE_20",
  "SCHEDULE_3_LINE_31",
  "SCHEDULE_8812_IDENTITY",
  "SCHEDULE_8812_TEMPLATE_MISSING",
  "SCHEDULE_8812_UNCOLLECTED_FICA",
  "SCHEDULE_EIC_CHILD_DETAILS_INCOMPLETE",
  "SCHEDULE_B_FOREIGN_REVIEW",
  "SCHEDULE_C_REQUIRED",
  "SCHEDULE_D_RATE_GAIN_REVIEW",
  "SCHEDULE_E_REQUIRED",
  "SC_PART_YEAR_SUBTRACTION_SOURCING_REVIEW",
  "SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY",
  "SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN",
  "SPOUSE_FORM_8606_ON_NON_JOINT_RETURN",
  "SPOUSE_HSA_ON_NON_JOINT_RETURN",
  "SPOUSE_INCOME_ON_NON_JOINT_RETURN",
  "STATE_APPORTIONMENT_ESTIMATE",
  "STATE_APPORTIONMENT_INCOMPLETE",
  "STATE_APPORTIONMENT_RATIO_TOTAL",
  "STATE_APPORTIONMENT_RATIO_UNVERIFIED",
  "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED",
  "STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE",
  "STATE_PART_YEAR_CREDIT_PRORATION",
  "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW",
  "STATE_RECIPROCITY_REVIEW",
  "STATE_REVERSE_CREDIT_REVIEW",
  "STATE_W2_STATE_MISMATCH",
  "STATE_WITHHOLDING_NO_INCOME_TAX",
  "STUDENT_LOAN_INTEREST_MFS_DISALLOWED",
  "STUDENT_LOAN_INTEREST_POSSIBLE",
  "UT_RETIREMENT_CREDIT_BIRTH_YEAR_REVIEW",
  "VA_MFS_LITC_FAMILY_AGI",
  "VA_RESIDENCY_DAYS_REQUIRED",
  "W2_FED_WITHHOLDING_EXCEEDS_WAGES",
  "W2_OWNER_UNCONFIRMED",
  "W2_STATE_MISSING",
  "W2_STATE_WITHHOLDING_WITHOUT_STATE",
  "WASH_SALE_EXCEEDS_LOSS",
  "WA_CAPITAL_GAINS_EXCISE_TAX",
  "WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED",
  "WI_1NPR_SUBTRACTION_SOURCING_REVIEW",
  "WI_CDCC_FULL_YEAR_ONLY",
  "WI_EITC_FULL_YEAR_ONLY",
  "WI_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK",
  "WI_RETIREMENT_EXCLUSION_OTHER_STATE_CREDIT",
  "WV_PROPERTY_TAX_RELIEF_REVIEW",
] as const;

let activeDom: { root: Root; window: Window } | null = null;

afterEach(() => {
  vi.useRealTimers();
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
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of keys) vi.stubGlobal(key, key === "window" ? window : Reflect.get(window, key));
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  activeDom = { root, window };
  return { container, root, window };
}

describe("Structured warning targets and fallback registry", () => {
  it("resolves every known engine warning and invariant code to a non-empty review anchor", () => {
    const inputWithUnread: TaxReturnInputDraft = { ...SAMPLE_2025_INPUT, unreadPages: [{ document: 1, page: 1, reason: "invalid_json" }] };
    const missing: string[] = [];
    for (const code of KNOWN_ENGINE_WARNING_CODES) {
      const anchor = warningAnchor(code, inputWithUnread);
      if (!anchor || anchor.trim().length === 0) missing.push(code);
    }
    expect(missing).toEqual([]);
  });

  it("populates structured targets on high-frequency guards and invariants", () => {
    const input: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      w2s: (SAMPLE_2025_INPUT.w2s ?? []).map((w2, index) =>
        index === 0 ? { ...w2, state: "", box17StateWithheldCents: 420_000, box2FedWithheldCents: w2.box1WagesCents + 100 } : w2,
      ),
      form1099Divs: [
        {
          id: "div-1",
          payer: "Vanguard",
          box1aOrdinaryDividendsCents: 100_000,
          box1bQualifiedDividendsCents: 150_000,
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          section199aDividendsCents: 0,
          box7ForeignTaxPaidCents: 80_000,
          exemptInterestDividendsCents: 0,
          box13SpecifiedPrivateActivityBondInterestCents: 0,
          usTreasuryDividendCents: 0,
        },
      ],
      form2210: { priorYearTaxCents: 400_000, priorYearAgiCents: 10_000_000 },
      unreadPages: [{ document: 1, page: 2, reason: "invalid_json" }],
    };
    const result = calculateReturn(input);
    const w2FedInv = result.invariants.find((item) => item.code === "W2_FED_WITHHOLDING_EXCEEDS_WAGES");
    expect(w2FedInv?.target).toEqual({ group: "w2s", index: 0, field: "box2FedWithheldCents" });
    expect(warningAnchor(w2FedInv!.code, input, w2FedInv!.target)).toBe(fieldAnchorId("w2s", 0, "box2FedWithheldCents"));

    const divInv = result.invariants.find((item) => item.code === "DIV_QUALIFIED_EXCEEDS_ORDINARY");
    expect(divInv?.target).toEqual({ group: "form1099Divs", index: 0, field: "box1bQualifiedDividendsCents" });

    const ftcInv = result.invariants.find((item) => item.code === "FTC_FORM_1116_REQUIRED");
    expect(ftcInv?.target).toEqual({ group: "form1099Divs", index: 0, field: "box7ForeignTaxPaidCents" });

    const stateWarn = result.warnings.find((item) => item.code === "W2_STATE_MISSING");
    expect(stateWarn?.target).toEqual({ group: "w2s", index: 0, field: "state" });
    expect(warningAnchor(stateWarn!.code, input, stateWarn!.target)).toBe(recordAnchorId("w2s", 0));

    const underwithheld = calculateReturn({ ...input, w2s: (input.w2s ?? []).map((w2) => ({ ...w2, box2FedWithheldCents: 0 })) });
    const f2210Warn = underwithheld.warnings.find((item) => item.code === "FORM_2210_ANNUAL_TOTALS_ONLY");
    expect(f2210Warn?.target).toEqual({ section: "review-section-tech" });

    const unreadWarn = result.warnings.find((item) => item.code === "EXTRACTION_FAILED");
    expect(unreadWarn?.target).toEqual({ section: UNREAD_PAGES_ANCHOR });
  });

  it("routes updated warning codes and prefixes to their matching review anchors", () => {
    const expected: readonly (readonly [string, string])[] = [
      ["MFS_SOCIAL_SECURITY_LIVED_APART_CHECK", MFS_LIVED_APART_ANCHOR],
      ["LUMP_SUM_ADJUSTMENTS_TO_INCOME", "review-section-breaks"],
      ["LUMP_SUM_ITEMIZED_DEDUCTIONS", SCHEDULE_A_ANCHOR],
      ["SCHEDULE_1_LINE_11", "review-section-breaks-educatorExpenses"],
      ["SCHEDULE_1_LINE_16_SE_RETIREMENT", "review-section-breaks-seRetirement"],
      ["SCHEDULE_1_LINE_20", "review-section-breaks-iraDeduction"],
      ["SCHEDULE_1_LINE_21", "review-section-breaks-studentLoanInterest"],
      ["FTC_OTHER_CHECK", FORM_1116_ANCHOR],
      ["SCHEDULE_1_OTHER", "review-section-breaks"],
      ["SCHEDULE_2_LINE_17", "review-section-tech"],
      ["SCHEDULE_2_LINE_23", "review-section-breaks"],
      ["SCHEDULE_3_LINE_20", "review-section-breaks"],
      ["SCHEDULE_3_LINE_31", "review-section-dependents"],
      ["TERRITORY_EXCLUSION_MAGI_CONFLICT", JSON_ONLY_FIELD_ANCHOR],
      ["TERRITORY_EXCLUSION_SOURCE_UNCONFIRMED", "review-section-advanced-forms"],
      ["FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION", "review-section-breaks-form4562"],
      ["FORM_4562_FUTURE_CODE", "review-section-breaks-form4562"],
      ["FORM_6252_INSTALLMENT_LOSS_INELIGIBLE", "review-section-breaks-form6252"],
      ["FORM_6252_FUTURE_CODE", "review-section-breaks-form6252"],
      ["FORM_8606_MISSING_BALANCE_FOR_SAME_YEAR_BASIS", "review-section-tech-form8606"],
      ["FORM_8606_FUTURE_CODE", "review-section-tech-form8606"],
      ["FORM_8824_NON_REAL_PROPERTY_INELIGIBLE", "review-section-breaks-form8824"],
      ["FORM_8824_FUTURE_CODE", "review-section-breaks-form8824"],
      ["SPOUSE_FORM_5329_ON_NON_JOINT_RETURN", JSON_ONLY_FIELD_ANCHOR],
      ["SUPPORTING_FORM_EXPORT_INCOMPLETE:8915-F", "review-section-tech"],
      ["SUPPORTING_FORM_EXPORT_INCOMPLETE:8853-C", "review-section-breaks"],
      ["SUPPORTING_FORM_EXPORT_INCOMPLETE:8283", SCHEDULE_A_ANCHOR],
      ["WA_CAPITAL_GAINS_EXCISE_TAX", WA_CAPITAL_GAINS_CONFIRMED_ANCHOR],
      ["WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED", WA_MFS_STANDARD_DEDUCTION_ANCHOR],
    ];
    expect(WA_MFS_STANDARD_DEDUCTION_ANCHOR).not.toBe(WA_CAPITAL_GAINS_CONFIRMED_ANCHOR);
    for (const [code, anchor] of expected) expect(warningAnchor(code, SAMPLE_2025_INPUT)).toBe(anchor);
  });

  it("contract: every blocking federal warning in FEDERAL_WARNING_READINESS_POLICY resolves to a non-empty review anchor", () => {
    const inputWithUnread: TaxReturnInputDraft = { ...SAMPLE_2025_INPUT, unreadPages: [{ document: 1, page: 1, reason: "invalid_json" }] };
    const missing: string[] = [];
    for (const [code, policy] of Object.entries(FEDERAL_WARNING_READINESS_POLICY)) {
      if (policy.disposition !== "blocking") continue;
      const anchor = warningAnchor(code, inputWithUnread);
      if (!anchor || anchor.trim().length === 0) missing.push(code);
    }
    expect(missing).toEqual([]);
  });
});

describe("Unified Review Queue interactive workflow", () => {
  it("switches from 4. File to 2. Review, focuses the W-2 quick edit row, and clears items as they are fixed", async () => {
    const { container, root, window } = await setupDom();

    const initialInput: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      state: "NC",
      w2s: (SAMPLE_2025_INPUT.w2s ?? []).map((w2, index) =>
        index === 0
          ? { ...w2, state: "", box17StateWithheldCents: 420_000, ownerUncertain: true, box2FedWithheldCents: w2.box1WagesCents + 100 }
          : w2,
      ),
    };

    const sources: RecordSources = { w2s: { 0: { uploadIndex: 1, physicalPage: 1 } }, form1099Ints: {}, form1099Divs: {}, capitalLots: {} };
    const pdfs = new Map([[1, { name: "w2.pdf", url: "blob:w2" }]]);
    const audit: PageAuditRecord[] = [];
    const confirmedOwners: string[] = [];
    let latest = initialInput;

    function Harness() {
      const [tab, setTab] = useState<WorkspaceTab>("file");
      const [taxInput, setTaxInput] = useState<TaxReturnInputDraft>(initialInput);
      latest = taxInput;
      const result = calculateReturn(taxInput);
      const readiness = filingReadiness(taxInput, result);
      const openFindings = reviewFindingsForW2s(taxInput.w2s, audit, sources);
      return createElement(ReturnResultsHarness, {
        tab,
        onTabChange: setTab,
        taxInput,
        result,
        readiness,
        reviewVersion: 0,
        openFindings,
        audit,
        importWarnings: [],
        records: sources,
        pdfs,
        totalCostUsd: 0,
        transferLines: [],
        onJump: (anchor) => {
          setTab("review");
          openSectionAndFocus(anchor);
        },
        onChange: setTaxInput,
        onOptionsChange: () => undefined,
        onAddMissingFiles: () => undefined,
        onConfirmFinding: () => undefined,
        onAudit: (action) => {
          if (action.confirmedW2Ids) confirmedOwners.push(...action.confirmedW2Ids);
        },
      });
    }

    act(() => {
      root.render(createElement(Harness));
    });

    const bar = container.querySelector('[data-testid="next-action-bar"]');
    expect(bar?.textContent).toContain("Draft");
    expect(bar?.textContent).toContain("Fix now");

    const ctaBtn = container.querySelector<HTMLButtonElement>('[data-testid="next-action-cta"]');
    if (!ctaBtn) throw new Error("missing next-action CTA");
    act(() => {
      ctaBtn.click();
    });

    const rail = container.querySelector('[data-testid="review-queue-rail"]');
    if (!rail) throw new Error("missing review queue rail");
    expect(rail.textContent).toContain("Review Queue · 1 of");
    expect(rail.textContent).toContain("Open w2.pdf, page 1");
    expect(rail.textContent).toContain("Confirm as primary");

    const rowId = recordAnchorId("w2s", 0);
    const deadline = performance.now() + 15_000;
    while (!window.document.getElementById(rowId) && performance.now() < deadline) {
      await act(async () => void (await new Promise((r) => setTimeout(r, 15))));
    }
    const row = window.document.getElementById(rowId);
    if (!row) throw new Error("quick edit W-2 row never rendered");
    expect(container.querySelector('[data-testid="quick-edit-inspector"]')).not.toBeNull();
    act(() => {
      openSectionAndFocus(rowId);
    });
    expect(window.document.activeElement).toBe(row);
    expect(row.classList.contains("review-target-highlight")).toBe(true);

    const wagesCents = initialInput.w2s?.[0]?.box1WagesCents ?? 0;
    const box2Input = [...row.querySelectorAll("input")].find((input) =>
      window.document.getElementById(input.getAttribute("aria-labelledby") ?? "")?.textContent?.includes("Box 2"),
    );
    if (!box2Input) throw new Error("missing Box 2 quick edit input");
    expect(rail.querySelector('[data-notice-code="W2_FED_WITHHOLDING_EXCEEDS_WAGES"]')).not.toBeNull();
    const beforeQueueCount = rail.querySelectorAll(".review-queue-item").length;
    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    vi.useFakeTimers();
    try {
      act(() => {
        nativeSetter?.call(box2Input, (wagesCents / 100).toFixed(2));
        box2Input.dispatchEvent(new window.Event("input", { bubbles: true }));
        box2Input.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      act(() => {
        box2Input.blur();
      });
      await act(async () => {
        vi.advanceTimersByTime(450);
      });
    } finally {
      vi.useRealTimers();
    }

    expect(latest.w2s?.[0]?.box2FedWithheldCents).toBe(wagesCents);
    expect(rail.querySelector('[data-notice-code="W2_FED_WITHHOLDING_EXCEEDS_WAGES"]')).toBeNull();
    const afterQueueCount = rail.querySelectorAll(".review-queue-item").length;
    expect(afterQueueCount).toBeLessThan(beforeQueueCount);
    const confirmPrimary = [...rail.querySelectorAll("button")].find((btn) => btn.textContent === "Confirm as primary");
    if (!confirmPrimary) throw new Error("missing Confirm as primary");
    act(() => {
      confirmPrimary.click();
    });
    expect(confirmedOwners).toHaveLength(1);
    expect(rail.querySelectorAll(".review-queue-item").length).toBeLessThan(afterQueueCount);
    expect(rail.textContent).not.toContain("Confirm as primary");
  });
});

describe("Review queue accessibility and honest jump targets", () => {
  const item: ReviewQueueItem = {
    id: "warning-W2_STATE_MISSING-0",
    category: "notice",
    severityLabel: "Notice",
    code: "W2_STATE_MISSING",
    scope: "Federal, NC",
    message: "Enter a valid Box 15 jurisdiction for each W-2 with state withholding.",
    anchor: fieldAnchorId("w2s", 0, "state"),
  };
  const nextActionBar = () =>
    createElement(NextActionBar, {
      queueItems: [item],
      readiness: null,
      queuedFileCount: 0,
      clueCount: 0,
      isReviewTab: false,
      railOpen: false,
      onAction: () => undefined,
      onToggleGuidedReview: () => undefined,
    });

  it("announces the queue counts and gives each action a form-scoped accessible name", async () => {
    const { container, root } = await setupDom();
    act(() => {
      root.render(
        createElement(
          "div",
          null,
          nextActionBar(),
          createElement(ReviewQueueRail, {
            items: [item],
            activeIndex: 0,
            onSelect: () => undefined,
            onPrevious: () => undefined,
            onNext: () => undefined,
            onConfirmFinding: () => undefined,
            onConfirmW2Owner: () => undefined,
          }),
        ),
      );
    });

    const status = container.querySelector('[data-testid="next-action-headline"][role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toContain("1 notice to review");

    expect(container.querySelector(".review-queue-scope")?.textContent).toBe("Federal, NC");
    const fix = container.querySelector('[data-testid="review-queue-fix-0"]');
    expect(fix?.getAttribute("aria-label")).toContain("Federal, NC");
    expect(fix?.getAttribute("aria-label")).toContain("Enter a valid Box 15 jurisdiction");
  });

  it("surfaces a missing jump target instead of silently doing nothing", async () => {
    vi.useFakeTimers();
    const { container, root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });
    act(() => {
      root.render(nextActionBar());
    });
    act(() => {
      expect(jumpToAnchor("review-field-ghost-0-missing")).toBe(false);
    });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    const notice = container.querySelector('[data-testid="review-queue-jump-status"]');
    expect(notice).not.toBeNull();
    expect(notice?.getAttribute("role")).toBe("alert");
    expect(notice?.textContent).toContain("stays in the queue");
  });
});
