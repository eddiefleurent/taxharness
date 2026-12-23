import { useState } from "react";
import type { FilingStatus, RoundingMode, StateCode, TaxYear } from "../../tax/core/schemas.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import type { DraftReturn } from "./draft-store.js";

type IncomeChecklistId =
  "w2" | "bank_interest" | "brokerage" | "side_gig" | "retirement_hsa" | "social_security" | "crypto" | "home_education";

interface IncomeChecklistItem {
  id: IncomeChecklistId;
  label: string;
}

export const INCOME_CHECKLIST_ITEMS: readonly IncomeChecklistItem[] = [
  { id: "w2", label: "W-2 wages" },
  { id: "bank_interest", label: "Bank interest · 1099-INT" },
  { id: "brokerage", label: "Brokerage · 1099-DIV / 1099-B" },
  { id: "side_gig", label: "Self-employment · Schedule C / 1099-NEC / MISC" },
  { id: "retirement_hsa", label: "Retirement & HSA · 1099-R / SA" },
  { id: "social_security", label: "Social Security · SSA-1099" },
  { id: "crypto", label: "Crypto · CSV / 1099-DA" },
  { id: "home_education", label: "Home & education · 1098" },
];

interface SetupProfile {
  taxYear: TaxYear;
  filingStatus: FilingStatus | null;
  state: StateCode | null;
  roundingMode: RoundingMode;
  qualifyingSurvivingSpouse?: boolean;
}

const INITIAL_SETUP_PROFILE: SetupProfile = { taxYear: 2025, filingStatus: null, state: null, roundingMode: "wholeDollar" };

export const SAMPLE_DEFAULT_OPTIONS: ReturnOptions = { taxYear: 2025, filingStatus: "mfj", state: "OH", roundingMode: "wholeDollar" };

function normalizeSetupProfile(profile: SetupProfile): SetupProfile {
  if (profile.filingStatus === "mfj" && profile.qualifyingSurvivingSpouse === true) return profile;
  if (profile.qualifyingSurvivingSpouse === undefined) return profile;
  const next: SetupProfile = { ...profile };
  delete next.qualifyingSurvivingSpouse;
  return next;
}

function isConfirmedProfile(profile: SetupProfile): profile is ReturnOptions {
  return profile.filingStatus !== null && profile.state !== null;
}

export function sampleOptionsFrom(profile: SetupProfile): ReturnOptions {
  const filingStatus = profile.filingStatus ?? SAMPLE_DEFAULT_OPTIONS.filingStatus;
  return {
    taxYear: profile.taxYear,
    filingStatus,
    state: profile.state ?? SAMPLE_DEFAULT_OPTIONS.state,
    roundingMode: profile.roundingMode,
    ...(filingStatus === "mfj" && profile.qualifyingSurvivingSpouse === true ? { qualifyingSurvivingSpouse: true } : {}),
  };
}

export function fallbackPriorOptions(profile: SetupProfile): ReturnOptions {
  const filingStatus = profile.filingStatus ?? "mfj";
  return {
    taxYear: profile.taxYear,
    filingStatus,
    state: profile.state ?? "none",
    roundingMode: profile.roundingMode,
    ...(filingStatus === "mfj" && profile.qualifyingSurvivingSpouse === true ? { qualifyingSurvivingSpouse: true } : {}),
  };
}

export function useSetupProfile(restored: DraftReturn | null, startWithSample: boolean) {
  const [profile, setProfile] = useState<SetupProfile>(
    () => restored?.options ?? (startWithSample ? SAMPLE_DEFAULT_OPTIONS : INITIAL_SETUP_PROFILE),
  );
  const [confirmed, setConfirmed] = useState(() => Boolean(restored || startWithSample));
  const [dismissed, setDismissed] = useState(false);
  const confirmedOptions = isConfirmedProfile(profile) ? profile : null;

  return {
    profile,
    confirmed,
    dismissed,
    confirmedOptions,
    patch: (change: Partial<SetupProfile>) => setProfile((current) => normalizeSetupProfile({ ...current, ...change })),
    confirm: () => {
      if (isConfirmedProfile(profile)) setConfirmed(true);
    },
    confirmWith: (next: ReturnOptions) => {
      setProfile(normalizeSetupProfile(next));
      setConfirmed(true);
    },
    skip: () => setDismissed(true),
    reset: () => {
      setProfile(INITIAL_SETUP_PROFILE);
      setConfirmed(false);
      setDismissed(false);
    },
  };
}
