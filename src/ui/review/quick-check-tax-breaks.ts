import { useEffect, useMemo, useState } from "react";
import { discoverEligibleTaxBreaksCore, type EligibleTaxBreak } from "../../mcp/core/tax-break-discovery-core.js";
import { type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../tax/core/schemas.js";
import type { analyzeReturnGaps } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { type FilingStateCode, hasStateModuleLoader, loadStateModule, resolveRegisteredStateModule } from "../../tax/states/client.js";

type DeductionOpportunity = ReturnType<typeof analyzeReturnGaps>["opportunities"][number];

import {
  FORM_5695_ANCHOR,
  HSA_FORM_8889_ANCHOR,
  JSON_ONLY_FIELD_ANCHOR,
  NON_ITEMIZER_CHARITABLE_ANCHOR,
  SC_OTHER_SUBTRACTIONS_ANCHOR,
  SCHEDULE_A_ANCHOR,
  SCHEDULE_C_ANCHOR,
} from "../shared/review-anchor-registry.js";

const STATIC_BREAK_ANCHORS: Readonly<Record<string, string>> = {
  eitc: JSON_ONLY_FIELD_ANCHOR,
  savers_credit: "review-section-breaks-saversCredit",
  child_dependent_care_credit: "review-section-obbb",
  education_credits: JSON_ONLY_FIELD_ANCHOR,
  traditional_ira: "review-section-breaks-iraDeduction",
  hsa_contribution: HSA_FORM_8889_ANCHOR,
  student_loan_interest: "review-section-breaks-studentLoanInterest",
  educator_expenses: "review-section-breaks-educatorExpenses",
  se_retirement: "review-section-breaks-seRetirement",
  se_health_insurance: "review-section-breaks-seHealthInsurance",
  home_office: SCHEDULE_C_ANCHOR,
  qcd: JSON_ONLY_FIELD_ANCHOR,
  residential_energy_credits: FORM_5695_ANCHOR,
  obbb_tips: "review-section-obbb",
  obbb_overtime: "review-section-obbb",
  obbb_senior: "review-section-obbb",
  obbb_auto_loan_interest: "review-section-obbb",
  nj_property_tax_benefit: SCHEDULE_A_ANCHOR,
  wi_school_property_tax_credit: SCHEDULE_A_ANCHOR,
  sc_529_deduction: SC_OTHER_SUBTRACTIONS_ANCHOR,
};

interface DraftTaxBreaksResult {
  evaluated: boolean;
  breaks: EligibleTaxBreak[];
}

interface TaxBreakGroup {
  id: "obbb" | "federal" | "state";
  label: string;
  breaks: readonly EligibleTaxBreak[];
}

export function useTaxBreakDiscovery(input: TaxReturnInputDraft, result: TaxCalculationResult | null): DraftTaxBreaksResult {
  const [loadedVersion, setLoadedVersion] = useState(0);
  useEffect(() => {
    const codes = new Set<FilingStateCode>();
    const primary: StateCode = input.state ?? "none";
    if (primary !== "none" && hasStateModuleLoader(primary) && !resolveRegisteredStateModule(primary)) {
      codes.add(primary);
    }
    for (const entry of input.partYearStates ?? []) {
      if (hasStateModuleLoader(entry.state) && !resolveRegisteredStateModule(entry.state)) {
        codes.add(entry.state);
      }
    }
    if (codes.size === 0) return;
    let active = true;
    void Promise.all([...codes].map((code) => loadStateModule(code))).then(() => {
      if (active) setLoadedVersion((v) => v + 1);
    });
    return () => {
      active = false;
    };
  }, [input.state, input.partYearStates]);
  return useMemo(() => {
    if (loadedVersion < 0) return { evaluated: false, breaks: [] };
    return discoverDraftTaxBreaks(input, result);
  }, [input, result, loadedVersion]);
}

function discoverDraftTaxBreaks(input: TaxReturnInputDraft, result: TaxCalculationResult | null): DraftTaxBreaksResult {
  if (!result) return { evaluated: false, breaks: [] };
  const parsed = TaxReturnInputSchema.safeParse(input);
  if (!parsed.success) return { evaluated: false, breaks: [] };
  return { evaluated: true, breaks: discoverEligibleTaxBreaksCore(parsed.data, result) };
}

export function taxBreakReviewAnchor(entry: Pick<EligibleTaxBreak, "id">, taxYear: TaxYear): string {
  if (entry.id === "obbb_non_itemizer_charitable") {
    return taxYear >= 2026 ? NON_ITEMIZER_CHARITABLE_ANCHOR : "review-section-obbb";
  }
  if (entry.id === "mn_charitable_subtraction") {
    return taxYear >= 2026 ? NON_ITEMIZER_CHARITABLE_ANCHOR : JSON_ONLY_FIELD_ANCHOR;
  }
  return STATIC_BREAK_ANCHORS[entry.id] ?? JSON_ONLY_FIELD_ANCHOR;
}

export function deduplicateOpportunities(
  opportunities: readonly DeductionOpportunity[],
  discovery: DraftTaxBreaksResult,
  input: TaxReturnInputDraft,
  result: TaxCalculationResult | null,
): DeductionOpportunity[] {
  if (!discovery.evaluated || !result) return [...opportunities];
  const breakIds = new Set(discovery.breaks.map((entry) => entry.id));
  const hasObbbBreak = discovery.breaks.some((entry) => entry.id.startsWith("obbb_"));
  const hasBox10Care = (input.w2s ?? []).some((w2) => (w2.box10DependentCareBenefitsCents ?? 0) > 0);
  const hasAppliedSenior = (result.federal.obbbDeductions?.seniorDeductionCents ?? 0) > 0;
  return opportunities.filter((opp) => {
    if (opp.status === "entered") return true;
    switch (opp.id) {
      case "student_loan":
        return !breakIds.has("student_loan_interest");
      case "hsa_ira":
        return !breakIds.has("hsa_contribution") && !breakIds.has("traditional_ira");
      case "care":
        return !breakIds.has("child_dependent_care_credit") && hasBox10Care;
      case "obbb":
        return !hasObbbBreak && hasAppliedSenior;
      default:
        return true;
    }
  });
}

export function groupEligibleTaxBreaks(breaks: readonly EligibleTaxBreak[]): TaxBreakGroup[] {
  const obbb: EligibleTaxBreak[] = [];
  const federal: EligibleTaxBreak[] = [];
  const state: EligibleTaxBreak[] = [];
  for (const entry of breaks) {
    if (entry.id.startsWith("obbb_")) obbb.push(entry);
    else if (entry.scope === "federal") federal.push(entry);
    else state.push(entry);
  }
  const groups: TaxBreakGroup[] = [];
  if (obbb.length > 0) groups.push({ id: "obbb", label: "2025+ OBBB Deductions", breaks: obbb });
  if (federal.length > 0) groups.push({ id: "federal", label: "Federal Tax Breaks", breaks: federal });
  if (state.length > 0) groups.push({ id: "state", label: "State Tax Breaks", breaks: state });
  return groups;
}
