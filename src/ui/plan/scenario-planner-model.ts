import type { StateCode, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { ScenarioSpec } from "../../tax/scenario-plan.js";
import { type FilingStateCode, hasStateModuleLoader, resolveRegisteredStateModule } from "../../tax/states/client.js";

export interface PlannerDraftState {
  rothAmountCents: number;
  rothOwner: "primary" | "spouse";
  retirementAmountCents: number;
  retirementAccountType: "401k" | "ira";
  retirementOwner: "primary" | "spouse";
  hsaAmountCents: number;
  hsaCoverage: "self" | "family";
  hsaOwner: "primary" | "spouse";
  capGainAmountCents: number;
  capGainTerm: "long" | "short";
  capGainOwner: "primary" | "spouse" | "joint";
  charityAmountCents: number;
}

export const OWNER_OPTIONS = [
  { value: "primary", label: "Primary" },
  { value: "spouse", label: "Spouse" },
] as const;

export const LOT_OWNER_OPTIONS = [
  { value: "primary", label: "Primary" },
  { value: "spouse", label: "Spouse" },
  { value: "joint", label: "Joint" },
] as const;

export const ACCOUNT_OPTIONS = [
  { value: "401k", label: "Pre-tax 401(k)" },
  { value: "ira", label: "Traditional IRA" },
] as const;

export const COVERAGE_OPTIONS = [
  { value: "self", label: "Self-only" },
  { value: "family", label: "Family" },
] as const;

export const TERM_OPTIONS = [
  { value: "long", label: "Long-term (LTCG)" },
  { value: "short", label: "Short-term (STCG)" },
] as const;

export function defaultPlannerDraft(input: TaxReturnInputDraft, overrides?: Partial<PlannerDraftState>): PlannerDraftState {
  const hasPrimaryW2 = (input.w2s ?? []).some((w) => (w.owner ?? "primary") === "primary" && (w.box1WagesCents ?? 0) > 0);
  const defaultCoverage = input.hsa?.coverage ?? (input.filingStatus === "mfj" ? "family" : "self");
  return {
    rothAmountCents: 1_000_000,
    rothOwner: "primary",
    retirementAmountCents: 500_000,
    retirementAccountType: hasPrimaryW2 ? "401k" : "ira",
    retirementOwner: "primary",
    hsaAmountCents: 400_000,
    hsaCoverage: defaultCoverage,
    hsaOwner: "primary",
    capGainAmountCents: 1_000_000,
    capGainTerm: "long",
    capGainOwner: "primary",
    charityAmountCents: 500_000,
    ...overrides,
  };
}

export function buildPlannerScenarios(input: TaxReturnInputDraft, draft: PlannerDraftState): ScenarioSpec[] {
  const isJoint = input.filingStatus === "mfj";
  const targetFilingStatus = input.filingStatus === "mfs" ? "mfj" : "mfs";
  return [
    { id: "roth", kind: "roth_conversion", amountCents: draft.rothAmountCents, ...(isJoint ? { owner: draft.rothOwner } : {}) },
    {
      id: "retirement",
      kind: "traditional_401k_or_ira",
      amountCents: draft.retirementAmountCents,
      accountType: draft.retirementAccountType,
      ...(isJoint ? { owner: draft.retirementOwner } : {}),
    },
    {
      id: "hsa",
      kind: "hsa_contribution",
      amountCents: draft.hsaAmountCents,
      coverage: draft.hsaCoverage,
      ...(isJoint ? { owner: draft.hsaOwner } : {}),
    },
    {
      id: "capgain",
      kind: "capital_gain_harvest",
      amountCents: draft.capGainAmountCents,
      term: draft.capGainTerm,
      ...(isJoint ? { owner: draft.capGainOwner } : {}),
    },
    { id: "charity", kind: "charitable_gift", amountCents: draft.charityAmountCents },
    { id: "filing_status", kind: "filing_status_compare", targetFilingStatus },
  ];
}

export function missingStateModules(input: TaxReturnInputDraft): FilingStateCode[] {
  const missing: FilingStateCode[] = [];
  const seen = new Set<FilingStateCode>();
  const check = (code: StateCode | undefined) => {
    if (!code || code === "none" || seen.has(code) || !hasStateModuleLoader(code)) return;
    if (resolveRegisteredStateModule(code) !== undefined) return;
    seen.add(code);
    missing.push(code);
  };
  check(input.state);
  for (const entry of input.partYearStates ?? []) check(entry.state);
  return missing;
}
